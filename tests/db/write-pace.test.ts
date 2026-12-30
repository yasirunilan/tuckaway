import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { TOKENIZER_VERSION } from "@/lib/search/words";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, blockedBy, createAccount, createUserWithData, deleteAccount, parkQueuedJobs, PNG, signInWithCode, type TestUser } from "./helpers";
import { completeArgs, completeIn, SEALED_SHAPE, tokenSaveArgs } from "./queue-helpers";
import { SEALED_LABEL } from "./sealed-files";
import { totp } from "./totp";

// Every account's large writes have a pace limit (USE-398, decision 240;
// threat 295): 6 MB at once, then 100 KB a minute, counted in steps of 1 KB.
// A signed-in person can reach the database API and storage without the app, so
// every way is tried with direct requests: one record at a time, many in one
// request, and ten requests at the same moment. A write is counted by its
// size, whatever the request's answer.
//
// B is the other account in the cases that look for a mix-up. A test that
// needs an account at its limit moves its count there as the database's
// owner, so that it doesn't need thousands of requests.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { POST: importRoute } = await import("@/app/api/imports/route");
const { DELETE: deleteRoute, PATCH: editRoute } = await import("@/app/api/items/[id]/route");
const { getSkipAiByDefault, setSkipAiByDefault } = await import("@/lib/settings/manage");
const { createToken, revokeToken } = await import("@/lib/tokens/manage");

/** What an account may write at once, and what a revoked token may take past it, in steps of 1 KB. */
const AT_ONCE = 6144;
const SPARE = 1024;
const SHARED = 127;
const REFUSED = "TI007";
/**
 * The most room a step may take, in bytes. It rests on "less than 50 MB an
 * hour" in threat 295: with this number, everything one account sends in an
 * hour from one network address stays below that.
 */
const BYTES_A_STEP = 1_450;

const sql = postgres(local.dbUrl, { max: 4, onnotice: () => {} });
// One connection each, for a transaction held open while another call runs.
const holder = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const other = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const PACED_TABLES = ["public.items", "public.item_content", "public.imports", "public.capture_tokens", "public.user_settings", "public.account_keys", "public.jobs", "public.image_cleanups", "public.usage"];

let a: SessionUser;
let b: SessionUser;

beforeAll(async () => {
  // The database's own clean-up is off while these run, so that the room taken can be compared with the steps.
  for (const table of PACED_TABLES) await sql.unsafe(`alter table ${table} set (autovacuum_enabled = false)`);
  const [userA, userB] = [await createUserWithData("pace-a"), await createUserWithData("pace-b")];
  [a, b] = [await signIn(userA), await signIn(userB)];
  await parkQueuedJobs(a, b);
}, 60_000);

/** The account as it was made: one link, one picture, one active token, nothing counted. */
async function tidy(user: TestUser) {
  await sql`delete from public.items where user_id = ${user.id} and id not in (${user.itemId}, ${user.imageItemId})`;
  await sql`delete from public.imports where user_id = ${user.id}`;
  await sql`delete from public.capture_tokens where user_id = ${user.id} and id <> ${user.tokenId}`;
  await sql`update public.capture_tokens set label = 'phone' where id = ${user.tokenId}`;
  // A revoked token stays revoked, so its row is made again. Making one counts too, so not at the limit.
  await stand(user, 0);
  const [revoked] = await sql`delete from public.capture_tokens where id = ${user.tokenId} and revoked_at is not null returning token_hash`;
  if (revoked) await sql`insert into public.capture_tokens (id, user_id, token_hash, label) values (${user.tokenId}, ${user.id}, ${revoked.token_hash as string}, 'phone')`;
  await sql`delete from public.usage where user_id = ${user.id}`;
  await sql`delete from public.user_settings where user_id = ${user.id}`;
  const names = (await sql`select name from storage.objects where bucket_id = 'items' and starts_with(name, ${`${user.id}/`}) and name <> ${user.filePath}`).map((row) => row.name as string);
  if (names.length > 0) expect((await admin.storage.from("items").remove(names)).error).toBeNull();
  await stand(user, 0);
}

beforeEach(async () => {
  for (const user of [a, b]) await tidy(user);
});

afterAll(async () => {
  for (const table of PACED_TABLES) await sql.unsafe(`alter table ${table} reset (autovacuum_enabled)`);
  for (const user of [a, b]) if (user) await deleteAccount(user.id);
  await Promise.all([sql.end(), holder.end(), other.end()]);
});

// ---------------------------------------------------------------------------
// The count, read and moved as the database's owner
// ---------------------------------------------------------------------------

const PART = "68719476736";
const CLOCK = "floor(extract(epoch from clock_timestamp()) * 100 / 60)::bigint";
const markOf = (id: string) => `(1 + (hashtextextended('${id}', 398) & 33554431))`;

/** The counter the account uses, and how many steps past the clock its count stands: 0 when it is empty. */
async function counterOf(user: { id: string }): Promise<{ place: number; steps: number }> {
  const [row] = await sql.unsafe(`select c.place, (c.stands - n.clock)::int as steps from (select ${CLOCK} as clock) n, private.write_pace_counter('${user.id}', n.clock) c`);
  return { place: row.place as number, steps: row.steps as number };
}
const stepsOf = async (user: { id: string }) => (await counterOf(user)).steps;

/** Moves the account's count to `steps` past the clock. */
async function stand(user: { id: string }, steps: number) {
  const { place } = await counterOf(user);
  await sql.unsafe(`select setval('private.write_pace_${place}', ${place === SHARED ? "0" : markOf(user.id)} * ${PART} + ${CLOCK} + ${steps})`);
}
/** Every counter as it was made. */
const emptyCounters = () => sql`select setval(format('private.write_pace_%s', i)::regclass, 1, false) from generate_series(0, ${SHARED}) i`;

/** Past the limit by five minutes, so that nothing fits again while a test runs, and a token can still be revoked. */
const standAtLimit = (user: { id: string }) => stand(user, AT_ONCE + 500);

/** The room of every table a request can reach, with its indexes and long values. */
const filesSize = async () =>
  Number((await sql`select sum(pg_total_relation_size(c.oid))::bigint as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'r' and n.nspname in ('public', 'private', 'storage')`)[0].n);
/**
 * The room that rows take in each of those tables, with its indexes and long
 * values. Only the main part of each: the other parts are maps of the free
 * room, which the database's own clean-up adds when it first visits a table,
 * whatever anyone sends meanwhile.
 */
async function rowsSize(): Promise<Record<string, number>> {
  const rows = await sql`
    with tables as (select c.oid, n.nspname || '.' || c.relname as name, c.reltoastrelid as long_values from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'r' and n.nspname in ('public', 'private', 'storage')),
         parts as (select name, oid from tables
                   union all select name, long_values from tables where long_values <> 0
                   union all select name, i.indexrelid from tables join pg_index i on i.indrelid in (tables.oid, tables.long_values))
    select name, sum(pg_relation_size(oid, 'main'))::bigint as bytes from parts group by name`;
  return Object.fromEntries(rows.map((row) => [row.name as string, Number(row.bytes)]));
}
/** The tables whose rows take more room than before, and how much more, in bytes. */
async function grownSince(before: Record<string, number>): Promise<Record<string, number>> {
  const grown = Object.entries(await rowsSize()).map(([name, bytes]) => [name, bytes - (before[name] ?? 0)] as const);
  return Object.fromEntries(grown.filter(([, bytes]) => bytes > 0));
}
/**
 * How many rows were ever added, changed or deleted in each of those tables,
 * by Postgres's own count. A connection hands in its count within ten seconds,
 * so this waits for that first.
 */
async function rowsWritten(): Promise<Record<string, number>> {
  await new Promise((done) => setTimeout(done, 11_000));
  const rows = await sql`select schemaname || '.' || relname as name, n_tup_ins + n_tup_upd + n_tup_del as n from pg_stat_all_tables where schemaname in ('public', 'private', 'storage')`;
  return Object.fromEntries(rows.map((row) => [row.name as string, Number(row.n)]));
}
/** Gives back the room of deleted rows, so that what is written next can be measured. */
const compact = async () => {
  for (const table of PACED_TABLES) await sql.unsafe(`vacuum full ${table}`);
};

// ---------------------------------------------------------------------------
// Requests, sent straight to the database API and storage
// ---------------------------------------------------------------------------

const noise = (bytes: number) => `\\x01${randomBytes(bytes - 1).toString("hex")}`;
const numbers = (n: number) => Array.from({ length: n }, () => randomInt(-2_000_000_000, 2_000_000_000));
const codeOf = (error: unknown) => (error as { code?: string } | null)?.code;
const many = <T>(n: number, make: (index: number) => T) => Array.from({ length: n }, (_, index) => make(index));
/** Random letters, which a file's path may have too. */
const letters = (n: number) => randomBytes(n).toString("base64url").slice(0, n);

const small = (): Record<string, unknown> => ({ id: randomUUID(), kind: "note", user_note_sealed: noise(60), own_words: numbers(3), words_version: TOKENIZER_VERSION });
/** A link with an address and a note of 6,000 bytes each, a title and a few words. */
const medium = (): Record<string, unknown> => ({ id: randomUUID(), kind: "link", source_url_sealed: noise(6_000), user_note_sealed: noise(6_000), shared_title_sealed: noise(829), own_words: numbers(82), words_version: TOKENIZER_VERSION });
/** A link with every field a person can send at its cap. */
const largest = (): Record<string, unknown> => ({ id: randomUUID(), kind: "link", source_url_sealed: noise(8_221), user_note_sealed: noise(40_029), shared_title_sealed: noise(829), own_words: numbers(8_192), words_version: TOKENIZER_VERSION });

/** A picture whose path is as long as a path can be. */
const longPath = (user: { id: string }): Record<string, unknown> => ({ id: randomUUID(), kind: "image", file_path: `${user.id}/${letters(128 - 37)}` });
/** The same with an address and a note of 6,000 bytes each. */
const mediumPicture = (user: { id: string }): Record<string, unknown> => ({ ...longPath(user), source_url_sealed: noise(6_000), user_note_sealed: noise(6_000) });

const tokenOf = async (user: Pick<TestUser, "client">) => (await user.client.auth.getSession()).data.session!.access_token;

type Ask = { body?: unknown; prefer?: string; one?: boolean };
/** One request to the database API with the person's own session. `one`: the answer is to be exactly one row. */
async function rest(token: string, method: string, path: string, { body, prefer = path.startsWith("rpc/") ? "" : "return=minimal", one = false }: Ask = {}): Promise<string> {
  const response = await fetch(`${local.url}/rest/v1/${path}`, {
    method,
    headers: { apikey: local.anonKey, authorization: `Bearer ${token}`, "content-type": "application/json", prefer, ...(one ? { accept: "application/vnd.pgrst.object+json" } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (response.ok) return text.length > 0 && text.length < 40 ? text.replaceAll('"', "") : "ok";
  return ((JSON.parse(text) as { code?: string }).code ?? String(response.status)) as string;
}
/** At most no row may change, so the request ends in an error. */
const ALLOW_NONE = "return=minimal, handling=strict, max-affected=0";
const TOO_MANY = "PGRST124";
const NOT_ONE = "PGRST116";

const sendFile = async (user: TestUser, name = `${user.id}/${randomUUID()}.png`, metadata?: Record<string, unknown>) =>
  (await user.client.storage.from("items").upload(name, new Blob([Buffer.alloc(1, 7)], { type: SEALED_LABEL }), { contentType: SEALED_LABEL, metadata })).error;

/** An edit of the item's title and tags, straight to `correct_item`. */
async function correct(user: TestUser, token: string, item: string, { title = 60, tags = 60, words = 3 }: { title?: number; tags?: number; words?: number } = {}): Promise<string> {
  const [now] = await sql`select updated_at::text as u, owner_changed_at::text as o from public.item_content where item_id = ${item}`;
  return rest(token, "POST", "rpc/correct_item", {
    body: {
      p_item_id: item,
      p_owner_title_sealed: noise(title),
      p_owner_tags_added_sealed: noise(Math.min(tags, 1_690)),
      p_owner_tags_removed_sealed: noise(tags),
      p_head_words: numbers(words),
      p_words_version: TOKENIZER_VERSION,
      p_expected_updated_at: now?.u ?? null,
      p_expected_owner_changed_at: now?.o ?? null,
    },
  });
}
const LARGEST_EDIT = { title: 829, tags: 9_750, words: 8_192 };

/** `n` tokens of the account's, revoked unless `active`. */
async function plantTokens(user: { id: string }, n: number, active = false) {
  await sql`insert into public.capture_tokens (user_id, token_hash, label, revoked_at)
            select ${user.id}, encode(sha256(gen_random_uuid()::text::bytea), 'hex'), 'phone', ${active ? null : new Date().toISOString()}::timestamptz from generate_series(1, ${n})`;
}

/** `n` notes that wait to be read, each with its job, a year away. */
async function plantWaiting(user: TestUser, n: number) {
  await sql`insert into public.items (user_id, kind, user_note_sealed, own_words, words_version) select ${user.id}, 'note', ${SEALED_SHAPE}::text::bytea, '{}', ${TOKENIZER_VERSION} from generate_series(1, ${n})`;
  await parkQueuedJobs(user);
}

/** A token's hash that a save can name. */
async function liveToken(user: { id: string }): Promise<string> {
  const hash = createHash("sha256").update(randomUUID()).digest("hex");
  await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${user.id}, ${hash}, 'phone')`;
  return hash;
}
const tokenSave = async (hash: string, change: Record<string, unknown> = {}) => {
  const { data, error } = await admin.rpc("capture_with_token", tokenSaveArgs(hash, change));
  return error ? (error.code ?? "error") : (data as string);
};

type Way = {
  /** What every answer is, as long as the pace lets the request through. */
  answers: string;
  /** Steps one request counts as, at least. */
  steps: number;
  /** What the account needs first. */
  before?: () => Promise<unknown>;
  ask: (token: string, index: number) => Promise<string>;
};

/** Every way a signed-in person writes, with requests that succeed and ones that end in an error. */
const WAYS: Record<string, Way> = {
  "large saves": { answers: "ok", steps: 82, ask: (token) => rest(token, "POST", "items", { body: largest() }) },
  "small saves": { answers: "ok", steps: 2, ask: (token) => rest(token, "POST", "items", { body: small() }) },
  "small saves in one request, past the day's limit": { answers: "TI003", steps: 102, ask: (token) => rest(token, "POST", "items", { body: many(100, small) }) },
  "large saves in one request that ends in an error": { answers: NOT_ONE, steps: 820, ask: (token) => rest(token, "POST", "items?select=id", { body: many(10, largest), prefer: "return=representation", one: true }) },
  "small saves in one request that ends in an error": { answers: NOT_ONE, steps: 80, ask: (token) => rest(token, "POST", "items?select=id", { body: many(40, small), prefer: "return=representation", one: true }) },
  "medium saves in one request that ends in an error": { answers: NOT_ONE, steps: 700, ask: (token) => rest(token, "POST", "items?select=id", { body: many(50, medium), prefer: "return=representation", one: true }) },
  "pictures with the longest path in one request that ends in an error": { answers: NOT_ONE, steps: 40, ask: (token) => rest(token, "POST", "items?select=id", { body: many(20, () => longPath(a)), prefer: "return=representation", one: true }) },
  "medium pictures in one request that ends in an error": { answers: NOT_ONE, steps: 650, ask: (token) => rest(token, "POST", "items?select=id", { body: many(50, () => mediumPicture(a)), prefer: "return=representation", one: true }) },
  "one large save that ends in an error": { answers: "22P02", steps: 82, ask: (token) => rest(token, "POST", "items?select=kind::int", { body: largest(), prefer: "return=representation" }) },
  "import records past their limit": { answers: "TI006", steps: 101, ask: (token) => rest(token, "POST", "imports", { body: many(150, () => ({ id: randomUUID() })) }) },
  "import records in a request that ends in an error": { answers: NOT_ONE, steps: 90, ask: (token) => rest(token, "POST", "imports?select=id", { body: many(90, () => ({ id: randomUUID() })), prefer: "return=representation", one: true }) },
  "new names for revoked tokens": { answers: "ok", steps: 200, before: () => plantTokens(a, 200), ask: (token, index) => rest(token, "PATCH", "capture_tokens?revoked_at=not.is.null", { body: { label: `${index}`.padEnd(100, "x") } }) },
  "new names for revoked tokens in a request that ends in an error": { answers: TOO_MANY, steps: 200, before: () => plantTokens(a, 200), ask: (token, index) => rest(token, "PATCH", "capture_tokens?revoked_at=not.is.null", { body: { label: `${index}`.padEnd(100, "x") }, prefer: ALLOW_NONE }) },
  "active tokens revoked in a request that ends in an error": { answers: TOO_MANY, steps: 10, before: () => plantTokens(a, 9, true), ask: (token) => rest(token, "PATCH", "capture_tokens?revoked_at=is.null", { body: { revoked_at: new Date().toISOString() }, prefer: ALLOW_NONE }) },
  "\"Don't analyze\" switched on over waiting items and imports in a request that ends in an error": {
    answers: TOO_MANY,
    // Three for each item and one for each import.
    steps: 191,
    before: async () => {
      await plantWaiting(a, 50);
      await sql`insert into public.imports (id, user_id, skip_ai) select gen_random_uuid(), ${a.id}, false from generate_series(1, 40)`;
      await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${a.id}, false)`;
    },
    ask: (token) => rest(token, "PATCH", `user_settings?user_id=eq.${a.id}`, { body: { skip_ai_by_default: true }, prefer: ALLOW_NONE }),
  },
  "large edits of one item": { answers: "saved", steps: 46, ask: (token) => correct(a, token, a.itemId, LARGEST_EDIT) },
  "small edits of one item": { answers: "saved", steps: 3, ask: (token) => correct(a, token, a.itemId) },
  "large edits with a title that is too long": { answers: "invalid", steps: 35, ask: (token) => correct(a, token, a.itemId, { title: 830, words: 8_192 }) },
  "tiny files": { answers: "ok", steps: 4, ask: async () => ((await sendFile(a)) === null ? "ok" : "refused") },
};
/** Edits are sent one after another: each names the moment of the one before it. */
const ONE_AT_A_TIME = /edits/;

/** The answers to one request of an account at its limit, and to ten more at the same moment. */
const atLimit = async (name: string, way: Way, token: string) => [await way.ask(token, 0), ...(ONE_AT_A_TIME.test(name) ? [await way.ask(token, 1)] : await Promise.all(many(10, (index) => way.ask(token, index + 1))))];
const refusalOf = (name: string) => (name === "tiny files" ? "refused" : REFUSED);

describe("every way a person can write", () => {
  it.each(Object.entries(WAYS))("%s: counted by size", async (name, way) => {
    await way.before?.();
    const token = await tokenOf(a);
    await stand(a, 0);
    await compact();
    const [before, taken] = [await filesSize(), await stepsOf(a)];
    const requests = Math.min(40, Math.ceil(1_500 / way.steps));
    const answers: string[] = [];
    // One at a time, then ten at the same moment.
    const alone = ONE_AT_A_TIME.test(name) ? requests : Math.min(5, requests);
    for (let index = 0; index < alone; index++) answers.push(await way.ask(token, index));
    while (answers.length < requests) answers.push(...(await Promise.all(many(Math.min(10, requests - answers.length), (index) => way.ask(token, answers.length + index)))));

    const [grown, steps] = [(await filesSize()) - before, (await stepsOf(a)) - taken];
    expect(new Set(answers)).toEqual(new Set([way.answers]));
    // The clock goes on meanwhile, by 100 steps a minute.
    expect(steps).toBeGreaterThan(requests * way.steps - 20);
    // 200 KB for the last page of each table and index.
    expect(grown).toBeLessThanOrEqual(steps * BYTES_A_STEP + 200_000);
  }, 60_000);

  it.each(Object.entries(WAYS))("%s: refused at the limit, and nothing is written", async (name, way) => {
    await way.before?.();
    const token = await tokenOf(a);
    await compact();
    await stand(a, AT_ONCE + SPARE + 500);
    const before = { sizes: await rowsSize(), steps: await stepsOf(a) };
    expect(new Set(await atLimit(name, way, token))).toEqual(new Set([refusalOf(name)]));
    // A write refused for the pace isn't counted, so waiting always helps.
    expect(await stepsOf(a)).toBeLessThanOrEqual(before.steps);
    expect(await grownSince(before.sizes)).toEqual({});
  }, 60_000);

  // One small row can fit into room that a page still has, so the rows are counted too.
  it("every way, one after another: refused at the limit, and no row is written", async () => {
    for (const way of Object.values(WAYS)) await way.before?.();
    const token = await tokenOf(a);
    const before = await rowsWritten();
    await stand(a, AT_ONCE + SPARE + 500);
    for (const [name, way] of Object.entries(WAYS)) expect([name, new Set(await atLimit(name, way, token))]).toEqual([name, new Set([refusalOf(name)])]);
    const now = await rowsWritten();
    expect(Object.keys(now).filter((name) => now[name] !== before[name])).toEqual([]);
  }, 60_000);

  it("many large saves at the same moment: counted up to 6 MB, and refused from there", async () => {
    const token = await tokenOf(a);
    await compact();
    const before = await filesSize();
    const answers: string[] = [];
    for (let round = 0; round < 4; round++) answers.push(...(await Promise.all(many(10, () => rest(token, "POST", "items?select=id", { body: many(5, largest), prefer: "return=representation", one: true })))));
    expect(new Set(answers)).toEqual(new Set([NOT_ONE, REFUSED]));
    expect(answers.at(-1)).toBe(REFUSED);
    const steps = await stepsOf(a);
    expect(steps).toBeLessThanOrEqual(AT_ONCE);
    expect(steps).toBeGreaterThan(AT_ONCE - 200);
    const grown = (await filesSize()) - before;
    expect(grown).toBeGreaterThan(5_000_000);
    expect(grown).toBeLessThan(8_000_000);
  }, 60_000);

  it("the first content key of an account counts too, and can be made only once", async () => {
    const [key] = await sql`delete from public.account_keys where user_id = ${a.id} returning kek_id, wrapped`;
    try {
      const token = await tokenOf(a);
      const body = { p_kek_id: key.kek_id, p_wrapped: `\\x${(key.wrapped as Buffer).toString("hex")}` };
      const taken = await stepsOf(a);
      expect(await Promise.all(many(20, () => rest(token, "POST", "rpc/create_account_key?select=kek_id::int", { body })))).toEqual(many(20, () => "22P02"));
      expect((await stepsOf(a)) - taken).toBeGreaterThanOrEqual(18);
      expect(await sql`select 1 from public.account_keys where user_id = ${a.id}`).toHaveLength(0);
      await standAtLimit(a);
      expect(await rest(token, "POST", "rpc/create_account_key", { body })).toBe(REFUSED);
    } finally {
      await sql`insert into public.account_keys (user_id, kek_id, wrapped) values (${a.id}, ${key.kek_id}, ${key.wrapped}) on conflict do nothing`;
    }
  });

  it("a session can't delete a token's row: it revokes the token", async () => {
    const token = await tokenOf(a);
    expect(await rest(token, "DELETE", `capture_tokens?id=eq.${a.tokenId}`)).toBe("42501");
    expect(await sql`select 1 from public.capture_tokens where id = ${a.tokenId}`).toHaveLength(1);
  });
});

describe("a save with a capture token", () => {
  it("counts for its owner, small and large", async () => {
    const hash = await liveToken(a);
    await stand(a, 0);
    expect(await tokenSave(hash)).toBe("created");
    expect(await stepsOf(a)).toBeGreaterThanOrEqual(1);
    const taken = await stepsOf(a);
    const { source_url_sealed, user_note_sealed, own_words } = largest();
    expect(await tokenSave(hash, { p_kind: "link", p_source_url_sealed: source_url_sealed, p_user_note_sealed: user_note_sealed, p_own_words: own_words })).toBe("created");
    expect((await stepsOf(a)) - taken).toBeGreaterThanOrEqual(79);
    expect(await stepsOf(b)).toBe(0);
  });

  it("is refused at the owner's limit and stores nothing, and the token can still be revoked in the app", async () => {
    const issued = await withJar(a.jar, () => createToken(a.id, "phone"));
    if (!issued.ok) throw new Error(issued.error);
    const hash = createHash("sha256").update(issued.token).digest("hex");
    await standAtLimit(a);
    const id = randomUUID();
    expect(await tokenSave(hash, { p_id: id })).toBe(REFUSED);
    expect(await sql`select 1 from public.items where id = ${id}`).toHaveLength(0);
    expect(await withJar(a.jar, () => revokeToken(a.id, issued.id))).toEqual({ ok: true });
    expect(await tokenSave(hash)).toBe("unauthorized");
  });

  it("can never use the steps kept for revoking: saves stop at the limit, and 10 tokens are revoked one by one after them", async () => {
    await plantTokens(a, 8, true);
    const hash = await liveToken(a);
    await stand(a, AT_ONCE - 5);
    const answers: string[] = [];
    for (let i = 0; i < 6; i++) answers.push(await tokenSave(hash));
    expect(answers).toContain("created");
    expect(answers.at(-1)).toBe(REFUSED);
    expect(await stepsOf(a)).toBeLessThanOrEqual(AT_ONCE);
    const token = await tokenOf(a);
    const active = (await sql`select id from public.capture_tokens where user_id = ${a.id} and revoked_at is null`).map((row) => row.id as string);
    expect(active).toHaveLength(10);
    for (const id of active) expect(await rest(token, "PATCH", `capture_tokens?id=eq.${id}`, { body: { revoked_at: new Date().toISOString() } })).toBe("ok");
    expect(await sql`select 1 from public.capture_tokens where user_id = ${a.id} and revoked_at is null`).toHaveLength(0);
    // Only an active one: a revoked one is refused like any other change.
    expect(await rest(token, "PATCH", `capture_tokens?id=eq.${active[0]}`, { body: { revoked_at: new Date().toISOString() } })).toBe(REFUSED);
  });
});

describe("adding an authenticator app", () => {
  type App = { id: string; secret: string };
  let user: { id: string; email: string; client: SupabaseClient };

  /** A request to the sign-in service with this client's own session. */
  const ask = async (client: SupabaseClient, method: string, path: string, body?: unknown) =>
    fetch(`${local.url}/auth/v1/${path}`, {
      method,
      headers: { apikey: local.anonKey, authorization: `Bearer ${await tokenOf({ client })}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** Adds an app of this name: the app, or the status of the refusal. */
  async function add(client: SupabaseClient, name: string): Promise<App | number> {
    const response = await ask(client, "POST", "factors", { factor_type: "totp", friendly_name: name, issuer: "Tuckaway" });
    const answer = (await response.json()) as { id: string; totp?: { secret: string } };
    return response.ok ? { id: answer.id, secret: answer.totp!.secret } : response.status;
  }
  async function added(client: SupabaseClient, name: string): Promise<App> {
    const app = await add(client, name);
    if (typeof app === "number") throw new Error(`the app wasn't added: ${app}`);
    return app;
  }
  const remove = async (client: SupabaseClient, id: string) => (await ask(client, "DELETE", `factors/${id}`)).status;
  const confirm = async (client: SupabaseClient, app: App, steps = 0) => (await client.auth.mfa.challengeAndVerify({ factorId: app.id, code: totp(app.secret, Date.now(), steps) })).error;
  const stored = async () => (await sql`select id, status::text as status from auth.mfa_factors where user_id = ${user.id}`).map((row) => [row.id, row.status]);
  /** The name the app itself gives (src/lib/auth/second-step.ts). */
  const OWN_NAME = "Authenticator app";
  const longName = () => letters(2_600);
  /** Where the account's count stands. It is past the clock in these tests, so only a counted write moves it. */
  const standsAt = async (id: string) => Number((await sql.unsafe(`select c.stands::text as n from (select ${CLOCK} as clock) n, private.write_pace_counter('${id}', n.clock) c`))[0].n);

  beforeEach(async () => {
    const email = `pace-app-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    user = { id, email, client: await signInWithCode(email) };
  });
  afterEach(async () => {
    await deleteAccount(user.id);
  });

  it("counts by the length of its name, for its own account only. Removing one counts nothing", async () => {
    for (const each of [user, b]) await stand(each, 1_000);
    const others = await standsAt(b.id);
    for (const [name, steps] of [[OWN_NAME, 2], [longName(), 22]] as const) {
      const before = await standsAt(user.id);
      const app = await added(user.client, name);
      expect((await standsAt(user.id)) - before, `${name.length} characters`).toBe(steps);
      expect(await remove(user.client, app.id)).toBe(200);
      expect((await standsAt(user.id)) - before, `${name.length} characters, removed`).toBe(steps);
    }
    expect(await standsAt(b.id)).toBe(others);
  });

  it("is refused at the limit and leaves no row. An app that is there still signs in and can be removed, and adding works after the wait", async () => {
    const app = await added(user.client, OWN_NAME);
    expect(await confirm(user.client, app)).toBeNull();
    await standAtLimit(user);
    expect(await add(user.client, "Another app")).toBe(500);
    expect(await stored()).toEqual([[app.id, "verified"]]);

    const again = await signInWithCode(user.email);
    expect(await confirm(again, app, 1)).toBeNull();
    expect((await again.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel).toBe("aal2");
    // Removing it needs the account's other sessions signed out first (USE-49), as the app does.
    expect((await again.auth.signOut({ scope: "others" })).error).toBeNull();
    expect((await again.auth.mfa.unenroll({ factorId: app.id })).error).toBeNull();
    expect(await stored()).toEqual([]);

    // 100 steps a minute: room for two in a few seconds.
    await stand(user, AT_ONCE);
    const since = performance.now();
    await expect.poll(async () => typeof (await add(again, OWN_NAME)), { timeout: 15_000, interval: 50 }).toBe("object");
    console.info(`[wait] an app could be added again ${Math.round(performance.now() - since)} ms after the limit`);
    expect(await stored()).toHaveLength(1);
  }, 30_000);

  it("one that is there with a long name can be listed, confirmed and removed at the limit", async () => {
    const name = longName();
    const app = await added(user.client, name);
    await standAtLimit(user);
    expect((await user.client.auth.mfa.listFactors()).data?.all.map((factor) => [factor.id, factor.friendly_name])).toEqual([[app.id, name]]);
    expect(await confirm(user.client, app)).toBeNull();
    expect(await stored()).toEqual([[app.id, "verified"]]);
    expect((await user.client.auth.mfa.unenroll({ factorId: app.id })).error).toBeNull();
    expect(await stored()).toEqual([]);
  });

  it("many added one after another with long names: counted up to 6 MB, and refused from there", async () => {
    const name = () => letters(2_040);
    // What each counts as.
    const steps = 17;
    const size = async () => Number((await sql`select pg_total_relation_size('auth.mfa_factors') as n`)[0].n);
    const before = await size();
    const each = await Promise.all(
      many(8, async () => {
        for (let taken = 0; taken < 300; taken++) {
          const app = await add(user.client, name());
          if (typeof app === "number") return { taken, status: app };
          expect(await remove(user.client, app.id)).toBe(200);
        }
        return { taken: 300, status: 200 };
      }),
    );
    expect(new Set(each.map((one) => one.status))).toEqual(new Set([500]));
    // The clock goes on meanwhile, by 100 steps a minute.
    const taken = each.reduce((sum, one) => sum + one.taken, 0);
    expect(taken).toBeGreaterThanOrEqual(Math.floor(AT_ONCE / steps) - 1);
    expect(taken).toBeLessThan(AT_ONCE / steps + 25);
    expect((await size()) - before).toBeLessThanOrEqual(taken * steps * BYTES_A_STEP + 200_000);
    expect(await stored()).toEqual([]);
  }, 120_000);
});

describe("two accounts", () => {
  it("A at its limit: B saves, edits, uploads, imports, names a token and changes the setting as ever", async () => {
    await standAtLimit(a);
    const [mine, theirs] = [await tokenOf(a), await tokenOf(b)];
    expect(await rest(mine, "POST", "items", { body: small() })).toBe(REFUSED);
    expect(await Promise.all([rest(theirs, "POST", "items", { body: largest() }), rest(theirs, "POST", "items", { body: small() })])).toEqual(["ok", "ok"]);
    expect(await correct(b, theirs, b.itemId, LARGEST_EDIT)).toBe("saved");
    expect(await sendFile(b)).toBeNull();
    expect(await rest(theirs, "POST", "imports", { body: { id: randomUUID() } })).toBe("ok");
    expect(await rest(theirs, "POST", "user_settings", { body: { skip_ai_by_default: true } })).toBe("ok");
    expect((await withJar(b.jar, () => createToken(b.id, "phone"))).ok).toBe(true);
    expect(await rest(mine, "POST", "items", { body: small() })).toBe(REFUSED);
  });

  it("A can't add to B's count by naming B: in a file's folder, an item's id, a token's id or a row's account", async () => {
    await stand(b, 0);
    const token = await tokenOf(a);
    for (let i = 0; i < 5; i++) expect(await sendFile(a, `${b.id}/${randomUUID()}.png`)).not.toBeNull();
    expect(await correct(b, token, b.itemId, LARGEST_EDIT)).toBe("not_found");
    expect(await rest(token, "PATCH", `capture_tokens?id=eq.${b.tokenId}`, { body: { label: "mine" } })).toBe("ok");
    expect(await rest(token, "POST", "items", { body: { ...largest(), user_id: b.id } })).toBe("42501");
    expect(await rest(token, "POST", "user_settings", { body: { user_id: b.id, skip_ai_by_default: true } })).toBe("42501");
    // Even where the row could name them: the grant is there in this transaction only.
    const claims = JSON.stringify(JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()));
    const taken = await stepsOf(a);
    await expect(
      sql.begin(async (tx) => {
        await tx`grant insert (user_id) on public.items to authenticated`;
        await tx`select set_config('request.jwt.claims', ${claims}, true)`;
        await tx`set local role authenticated`;
        await tx`insert into public.items (id, user_id, kind, user_note_sealed, own_words, words_version) values (${randomUUID()}, ${b.id}, 'note', ${noise(40_000)}::text::bytea, '{}', ${TOKENIZER_VERSION})`;
      }),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await stepsOf(b)).toBe(0);
    expect(await stepsOf(a)).toBeGreaterThan(taken + 30);
    expect((await sql`select label from public.capture_tokens where id = ${b.tokenId}`)[0].label).toBe("phone");
  });

  it("A at its limit stays refused whatever other accounts do: an older one is deleted, one signs in for the first time, a new one signs up", async () => {
    const older = await createUserWithData("pace-older");
    const waiting = await createAccount(`pace-waiting-${randomUUID()}@example.test`);
    const made = [older.id, waiting];
    try {
      const user = await createUserWithData("pace-limit");
      made.push(user.id);
      const token = await tokenOf(user);
      const refused = async (after: string) => expect(await rest(token, "POST", "items", { body: small() }), after).toBe(REFUSED);
      // Each other account has written too.
      expect(await rest(await tokenOf(older), "POST", "items", { body: largest() })).toBe("ok");
      await standAtLimit(user);
      await refused("at first");
      await deleteAccount(older.id);
      await refused("an older account deleted");
      const [{ email }] = await sql`select email from auth.users where id = ${waiting}`;
      const first = await signInWithCode(email as string);
      await refused("an older account's first sign-in");
      expect(await rest((await first.auth.getSession()).data.session!.access_token, "POST", "items", { body: largest() })).toBe("ok");
      await refused("its first save");
      const newest = await createUserWithData("pace-newest");
      made.push(newest.id);
      expect(await rest(await tokenOf(newest), "POST", "items", { body: largest() })).toBe("ok");
      await refused("a new account's first save");
      // A new one starts with a count of its own.
      expect(await stepsOf(newest)).toBeLessThan(100);
    } finally {
      for (const id of made) await deleteAccount(id);
    }
  }, 30_000);
});

describe("what is never refused at the limit", () => {
  it("deleting an item, signing out, and signing out everywhere", async () => {
    const id = randomUUID();
    expect(await rest(await tokenOf(a), "POST", "items", { body: { ...small(), id } })).toBe("ok");
    await standAtLimit(a);
    const response = await withJar(a.jar, () => deleteRoute(new Request(`http://localhost:3000/api/items/${id}`, { method: "DELETE", headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": a.id }, body: "{}" }), { params: Promise.resolve({ id }) }));
    expect(response.status).toBeLessThan(300);
    expect(await sql`select 1 from public.items where id = ${id}`).toHaveLength(0);
    const [{ email }] = await sql`select email from auth.users where id = ${a.id}`;
    const again = await signInWithCode(email as string);
    expect((await again.auth.signOut({ scope: "local" })).error).toBeNull();
  });

  it("with the steps kept for revoking used up as well: signing out everywhere ends every session, and a token can be revoked after signing in again", async () => {
    const user = await createUserWithData("pace-everywhere");
    try {
      await stand(user, AT_ONCE + SPARE + 5);
      const revoke = async (client: TestUser["client"]) => codeOf((await client.from("capture_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", user.tokenId)).error);
      expect(await revoke(user.client)).toBe(REFUSED);
      const [{ email }] = await sql`select email from auth.users where id = ${user.id}`;
      const mine = await signInWithCode(email as string);
      expect((await mine.auth.signOut({ scope: "global" })).error).toBeNull();
      expect(await sql`select 1 from auth.sessions where user_id = ${user.id}`).toHaveLength(0);
      const again = await signInWithCode(email as string);
      // 100 steps a minute: room for one in a few seconds.
      await expect.poll(() => revoke(again), { timeout: 15_000, interval: 300 }).toBeUndefined();
      expect((await sql`select revoked_at from public.capture_tokens where id = ${user.tokenId}`)[0].revoked_at).not.toBeNull();
    } finally {
      await deleteAccount(user.id);
    }
  }, 30_000);

  it.each([
    ["with a settings row", true],
    ["without one, which its deletion makes first", false],
  ])("deleting the account, %s", async (_name, settings) => {
    const user = await createUserWithData("pace-leaving");
    try {
      if (settings) await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${user.id}, false)`;
      const [{ email }] = await sql`select email from auth.users where id = ${user.id}`;
      const fresh = await signInWithCode(email as string);
      await stand(user, AT_ONCE + SPARE + 500);
      expect(await rest((await fresh.auth.getSession()).data.session!.access_token, "POST", "items", { body: small() })).toBe(REFUSED);
      expect(await sql`select 1 from public.user_settings where user_id = ${user.id}`).toHaveLength(settings ? 1 : 0);
      expect(await fresh.rpc("delete_own_account")).toMatchObject({ data: "deleted", error: null });
      expect(await sql`select 1 from auth.users where id = ${user.id}`).toHaveLength(0);
    } finally {
      await deleteAccount(user.id);
    }
  });

  it("the reading and describing of an item that waits, the request counts, and an answer from \"Analyze this\"", async () => {
    await plantWaiting(a, 1);
    await standAtLimit(a);
    const [job] = await sql`select j.id, j.item_id from public.jobs j join public.items i on i.id = j.item_id where j.user_id = ${a.id} and j.status = 'queued' and i.kind = 'note'`;
    const lock = randomUUID();
    await sql`update public.jobs set status = 'running', locked_at = now(), lock_token = ${lock} where id = ${job.id}`;
    expect(await completeIn(sql, completeArgs({ job_id: job.id, user_id: a.id, lock_token: lock }, { p_extracted_text_sealed: noise(200_000), p_text_words: numbers(8_192) }))).toBe("done");
    expect((await sql`select octet_length(extracted_text_sealed) as n from public.item_content where item_id = ${job.item_id}`)[0].n).toBe(200_000);
    const token = await tokenOf(a);
    expect(await rest(token, "POST", "rpc/take_request", { body: { p_kind: "capture", p_per_minute: 1_000, p_per_day: 1_000 } })).not.toBe(REFUSED);
    expect(await rest(token, "POST", "rpc/analyze_item", { body: { p_item_id: a.itemId } })).not.toBe(REFUSED);
  });
});

describe("normal use", () => {
  it("two devices at once: 50 saves with every field at its cap, 40 pictures with their small copies and 20 of the largest edits are all taken", async () => {
    const [{ email }] = await sql`select email from auth.users where id = ${a.id}`;
    const second = await signInWithCode(email as string);
    const tokens = [await tokenOf(a), (await second.auth.getSession()).data.session!.access_token];
    await stand(a, 0);
    const answers: string[] = [];
    const saves = async (token: string) => {
      for (let i = 0; i < 25; i++) answers.push(await rest(token, "POST", "items", { body: largest() }));
    };
    await Promise.all(tokens.map(saves));
    answers.push(await rest(tokens[0], "POST", "imports", { body: { id: randomUUID() } }));
    // The picture and its small copy, as the app stores them.
    for (let i = 0; i < 40; i++) {
      const id = randomUUID();
      for (const name of [`${id}.png`, `${id}.small.webp`]) answers.push((await sendFile(a, `${a.id}/${name}`)) === null ? "ok" : "refused");
    }
    for (let i = 0; i < 20; i++) answers.push((await correct(a, tokens[1], a.itemId, LARGEST_EDIT)) === "saved" ? "ok" : "refused");
    expect(new Set(answers)).toEqual(new Set(["ok"]));
    expect(answers).toHaveLength(50 + 1 + 80 + 20);
    const steps = await stepsOf(a);
    // Room to spare, and most of it used: this is close to the most a person can send.
    expect(steps).toBeLessThan(AT_ONCE - 500);
    expect(steps).toBeGreaterThan(4_500);
  }, 60_000);

  it("an account at its limit may write again a moment later, as soon as there is room", async () => {
    const token = await tokenOf(a);
    await stand(a, AT_ONCE + 1);
    expect(await rest(token, "POST", "items", { body: small() })).toBe(REFUSED);
    // 100 steps a minute: room for the two steps of a small save in under two seconds.
    await expect.poll(() => rest(token, "POST", "items", { body: small() }), { timeout: 10_000, interval: 300 }).toBe("ok");
  }, 20_000);
});

describe("what the app answers at the limit", () => {
  /** One request from the app's own page. The body is made anew each time, so the same request can be sent again. */
  const ask = (route: (request: Request) => Promise<Response>, path: string, body: string | Uint8Array<ArrayBuffer>, method = "POST", type = "application/json") =>
    withJar(a.jar, () => route(new Request(`http://localhost:3000${path}`, { method, headers: { ...PAGE_HEADERS, "content-type": type, "x-tuckaway-account": a.id }, body })));
  const answerOf = async (response: Response) => [response.status, ((await response.json()) as { error?: string }).error, response.headers.get("retry-after")];
  const SLOW_DOWN = [429, "slow_down", "60"];
  const BUSY = [503, "session_busy", "60"];
  const save = (id: string, note = "saved at the limit") => ask(captureRoute, "/api/capture", JSON.stringify({ kind: "note", id, note }));

  it("a save and a picture: wait a minute. Nothing is stored, and the same request works after the wait", async () => {
    // An account's first save makes its key, so that is there before the limit is met.
    expect((await save(randomUUID())).status).toBe(201);
    const [note, picture] = [randomUUID(), randomUUID()];
    const requests: [string, () => Promise<Response>][] = [
      [note, () => save(note)],
      [picture, () => ask(uploadRoute, `/api/capture/upload?id=${picture}`, new Uint8Array(PNG), "POST", "image/png")],
    ];
    for (const [id, send] of requests) {
      await standAtLimit(a);
      expect(await answerOf(await send())).toEqual(SLOW_DOWN);
      expect(await sql`select 1 from public.items where id = ${id}`).toHaveLength(0);
      expect(await sql`select 1 from storage.objects where bucket_id = 'items' and starts_with(name, ${`${a.id}/${id}`})`).toHaveLength(0);
      await stand(a, 0);
      expect((await send()).status).toBe(201);
    }
    // The picture is there; its confirm meets the limit, and works after the wait.
    const confirm = () => ask(captureRoute, "/api/capture", JSON.stringify({ kind: "image", id: picture, contentType: "image/png" }));
    await standAtLimit(a);
    expect(await answerOf(await confirm())).toEqual(SLOW_DOWN);
    await stand(a, 0);
    expect((await confirm()).status).toBe(201);
  });

  it("an edit and the start of an import: busy. Nothing has changed, and the same request works after the wait", async () => {
    const [id, batch] = [randomUUID(), randomUUID()];
    expect((await save(id)).status).toBe(201);
    const edit = () => ask((request) => editRoute(request, { params: Promise.resolve({ id }) }), `/api/items/${id}`, JSON.stringify({ title: "A new title" }), "PATCH");
    const start = () => ask(importRoute, "/api/imports", JSON.stringify({ id: batch }));
    await standAtLimit(a);
    expect(await answerOf(await edit())).toEqual(BUSY);
    expect(await answerOf(await start())).toEqual(BUSY);
    expect(await sql`select 1 from public.item_content where item_id = ${id} and owner_title_sealed is not null`).toHaveLength(0);
    expect(await sql`select 1 from public.imports where id = ${batch}`).toHaveLength(0);
    await stand(a, 0);
    expect((await edit()).status).toBe(200);
    expect((await start()).status).toBe(201);
  });

  it("the setting and a token: busy, and a revoke only when its own steps are used up too. All three work after the wait", async () => {
    const change = () => withJar(a.jar, () => setSkipAiByDefault(a.id, true));
    const create = () => withJar(a.jar, () => createToken(a.id, "tablet"));
    const revoke = () => withJar(a.jar, () => revokeToken(a.id, a.tokenId));
    await stand(a, AT_ONCE + SPARE + 500);
    for (const send of [change, create, revoke]) expect(await send()).toEqual({ ok: false, error: "session_busy" });
    expect(await withJar(a.jar, () => getSkipAiByDefault(a.id))).toMatchObject({ ok: true, value: false });
    expect((await sql`select id, revoked_at from public.capture_tokens where user_id = ${a.id}`).map((row) => ({ ...row }))).toEqual([{ id: a.tokenId, revoked_at: null }]);
    await stand(a, 0);
    expect(await change()).toMatchObject({ ok: true, value: true });
    expect((await create()).ok).toBe(true);
    expect(await revoke()).toEqual({ ok: true });
  });
});

it("the upgrade note finds the counters, the triggers, and the right that is gone", async () => {
  const lines = readFileSync(fileURLToPath(new URL("../../docs/UPGRADE_NOTES.md", import.meta.url)), "utf8").split("\n").map((line) => line.trim());
  const [query, ...more] = lines.filter((line) => line.startsWith("select (select count(*) from pg_class where relnamespace = 'private'::regnamespace"));
  expect(more).toEqual([]);
  const rows = await sql.begin("read only", (tx) => tx.unsafe(query));
  expect(rows.map((row) => [Number(row.counters), Number(row.tables), row.deletes_tokens])).toEqual([[128, 7, false]]);
});

// ---------------------------------------------------------------------------
// The arithmetic, with the functions themselves
// ---------------------------------------------------------------------------

describe("the count of steps", () => {
  /** `take_write_pace` as the owner: null when it lets the write through, its code when not. */
  const take = (user: { id: string }, bytes: number, least = 1, spare = 0, on: postgres.Sql | postgres.TransactionSql = sql) =>
    on`select private.take_write_pace(${user.id}, ${bytes}, ${least}, ${spare})`.then(
      () => null,
      (error: { code?: string }) => error.code ?? "error",
    );
  /** Runs `check` again when the clock moved to its next step meanwhile, which it does every 0.6 seconds. */
  async function betweenSteps<T>(check: () => Promise<T>): Promise<T> {
    const clock = async () => (await sql.unsafe(`select ${CLOCK}::text as n`))[0].n as string;
    for (let round = 0; round < 20; round++) {
      const before = await clock();
      const result = await check();
      if ((await clock()) === before) return result;
    }
    throw new Error("the clock moved during every one of 20 tries");
  }

  it("starts from the clock: a counter never used, one last used long ago, and one with another account's mark", async () => {
    await emptyCounters();
    const { place } = await counterOf(a);
    const fresh = {
      "never used": () => emptyCounters(),
      "last used an hour ago": () => stand(a, -6_000),
      "another account's, at its limit": async () => (await emptyCounters(), await sql.unsafe(`select setval('private.write_pace_${place}', ${markOf(b.id)} * ${PART} + ${CLOCK} + ${AT_ONCE + 500})`)),
    };
    for (const [name, prepare] of Object.entries(fresh)) {
      const steps = await betweenSteps(async () => {
        await prepare();
        expect(await stepsOf(a), name).toBe(0);
        expect(await take(a, 0, 5), name).toBeNull();
        return stepsOf(a);
      });
      expect(steps, name).toBe(5);
    }
  });

  it("counts a step for each KB begun, and never fewer than the least", async () => {
    for (const [bytes, least, steps] of [[0, 1, 1], [1_023, 1, 1], [1_024, 1, 2], [80_000, 1, 79], [300, 2, 2], [4_096, 2, 5]]) {
      const taken = await betweenSteps(async () => {
        await stand(a, 100);
        expect(await take(a, bytes, least)).toBeNull();
        return (await stepsOf(a)) - 100;
      });
      expect(taken, `${bytes} bytes`).toBe(steps);
    }
  });

  it("refuses at the exact step: the last that fits is taken, one more isn't, and a refusal isn't counted", async () => {
    const answers = await betweenSteps(async () => {
      await stand(a, AT_ONCE - 10);
      return [await take(a, 0, 11), await stepsOf(a), await take(a, 0, 10), await stepsOf(a), await take(a, 0, 1), await stepsOf(a)];
    });
    expect(answers).toEqual([REFUSED, AT_ONCE - 10, null, AT_ONCE, REFUSED, AT_ONCE]);
  });

  it("lets a revoked token go 1,024 steps further, and no more", async () => {
    const answers = await betweenSteps(async () => {
      await stand(a, AT_ONCE + SPARE - 1);
      return [await take(a, 0), await take(a, 0, 1, SPARE), await take(a, 0, 1, SPARE), await stepsOf(a)];
    });
    expect(answers).toEqual([REFUSED, null, REFUSED, AT_ONCE + SPARE]);
  });

  it("stays counted when the request ends in an error", async () => {
    const ended = new Error("the request ended in an error");
    await expect(
      sql.begin(async (tx) => {
        expect(await take(a, 50 * 1_024, 1, 0, tx)).toBeNull();
        throw ended;
      }),
    ).rejects.toBe(ended);
    expect(await stepsOf(a)).toBeGreaterThanOrEqual(49);
  });

  it("is exact for forty at the same moment", async () => {
    await stand(a, 1_000);
    const before = await stepsOf(a);
    const connections = postgres(local.dbUrl, { max: 10, onnotice: () => {} });
    try {
      expect(new Set(await Promise.all(many(40, () => take(a, 0, 10, 0, connections))))).toEqual(new Set([null]));
    } finally {
      await connections.end();
    }
    const steps = (await stepsOf(a)) - before;
    expect(steps).toBeLessThanOrEqual(400);
    expect(steps).toBeGreaterThan(390);
  });

  it("keeps an account's counter while it has a count, and gives it to another once it is empty", async () => {
    await emptyCounters();
    const { place } = await counterOf(a);
    /** As many made-up accounts as there are counters, each with a count. */
    const fill = (except: number) =>
      sql.unsafe(`select setval(format('private.write_pace_%s', i)::regclass, (1 + 40000000 + i::bigint) * ${PART} + ${CLOCK} + 3000) from generate_series(0, ${SHARED - 1}) i where i <> ${except}`);
    try {
      await stand(a, 2_000);
      await fill(place);
      // A keeps its own. B finds none, and is counted on the shared one.
      expect((await counterOf(a)).place).toBe(place);
      expect(await stepsOf(a)).toBeGreaterThan(1_900);
      expect(await counterOf(b)).toEqual({ place: SHARED, steps: 0 });
      expect(await take(b, 0, 1_000)).toBeNull();
      expect(await stepsOf(b)).toBeGreaterThan(900);
      expect(await stepsOf(a)).toBeLessThanOrEqual(2_000);
      // Another account there is limited together with B.
      const third = { id: randomUUID() };
      expect(await stepsOf(third)).toBeGreaterThan(900);
      expect(await take(third, 0, 5_500)).toBe(REFUSED);
      expect(await take(third, 0, 5_000)).toBeNull();
      expect(await take(b, 0, 500)).toBe(REFUSED);
      expect(await take(a, 0, 500)).toBeNull();
      // One is empty again: B takes it, with a count of its own.
      await sql`select setval(${`private.write_pace_${(place + 5) % SHARED}`}::regclass, 1, false)`;
      expect(await take(b, 0, 500)).toBeNull();
      expect(await counterOf(b)).toMatchObject({ place: (place + 5) % SHARED });
      expect(await stepsOf(b)).toBeLessThanOrEqual(500);
    } finally {
      await emptyCounters();
    }
  });

  it("two accounts that begin at the same counter each keep a count of their own", async () => {
    await emptyCounters();
    const { place } = await counterOf(a);
    // An id whose look-up begins where A's does.
    let twin = { id: randomUUID() };
    while ((await counterOf(twin)).place !== place) twin = { id: randomUUID() };
    expect(await take(a, 0, 3_000)).toBeNull();
    expect(await take(twin, 0, 5_000)).toBeNull();
    expect((await counterOf(a)).place).toBe(place);
    expect((await counterOf(twin)).place).toBe((place + 1) % SHARED);
    expect(await take(a, 0, 3_000)).toBeNull();
    expect(await take(twin, 0, 3_000)).toBe(REFUSED);
    // The first one is empty again. The other account keeps the counter that holds its count.
    await sql`select setval(${`private.write_pace_${place}`}::regclass, 1, false)`;
    expect((await counterOf(twin)).place).toBe((place + 1) % SHARED);
    expect(await take(twin, 0, 3_000)).toBe(REFUSED);
    await emptyCounters();
  });
});

describe("how long the app says to wait", () => {
  const wait = async (user: TestUser) => (await user.client.rpc("write_pace_wait")).data as number;

  it("is 0 while there is room for 100 KB, the time until there is after that, and the caller's own only", async () => {
    await stand(a, AT_ONCE - 110);
    expect(await wait(a)).toBe(0);
    await stand(a, AT_ONCE);
    const seconds = await wait(a);
    expect(seconds).toBeGreaterThan(55);
    expect(seconds).toBeLessThanOrEqual(60);
    expect(await wait(b)).toBe(0);
  });

  it("is never 0 just after a refusal, for the largest save and the largest file details", async () => {
    await stand(a, AT_ONCE - 70);
    expect(await rest(await tokenOf(a), "POST", "items", { body: largest() })).toBe(REFUSED);
    expect(await wait(a)).toBeGreaterThan(0);
  });

  it("is closed to visitors and to the service key", async () => {
    expect((await anon.rpc("write_pace_wait")).error).not.toBeNull();
    expect((await admin.rpc("write_pace_wait")).error?.code).toBe("42501");
  });
});

// ---------------------------------------------------------------------------
// Locks (threat 92)
// ---------------------------------------------------------------------------

type Held = { pid: number; finish(): Promise<string> };

/** `run` as the person's own request on `on`, held open after it until `finish()`, then committed: "committed", or its error's code. */
async function holdAs(on: postgres.Sql, user: TestUser, run: (tx: postgres.TransactionSql) => Promise<unknown>): Promise<Held> {
  const claims = Buffer.from((await tokenOf(user)).split(".")[1], "base64url").toString();
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const { promise: pid, resolve: started, reject: failed } = Promise.withResolvers<number>();
  const done = on
    .begin(async (tx) => {
      const [{ pid: own }] = await tx`select pg_backend_pid() as pid`;
      await tx`select set_config('request.jwt.claims', ${claims}, true)`;
      await tx`set local role authenticated`;
      await run(tx);
      started(own as number);
      await released;
      return "committed";
    })
    .catch((error: { code?: string }) => (failed(error), `error:${error.code}`));
  return { pid: await pid, finish: () => (release(), done) };
}

const insertNote = (tx: postgres.TransactionSql | postgres.Sql) => tx`insert into public.items (id, kind, user_note_sealed, own_words, words_version) values (${randomUUID()}, 'note', ${SEALED_SHAPE}::text::bytea, '{}', ${TOKENIZER_VERSION})`;

describe("the count's lock", () => {
  it("is given back at once: while one save is still open, the account's next write is counted without waiting", async () => {
    const saving = await holdAs(holder, a, insertNote);
    try {
      const taken = await stepsOf(a);
      await sql.begin(async (tx) => {
        await tx`set local lock_timeout = '2s'`;
        await tx`select private.take_write_pace(${a.id}, 0, 10, 0)`;
        // One lock serves every counter, so another account's write must not wait either.
        await tx`select private.take_write_pace(${b.id}, 0, 10, 0)`;
      });
      expect(await stepsOf(a)).toBeGreaterThan(taken + 5);
    } finally {
      expect(await saving.finish()).toBe("committed");
    }
  });

  it("an edit of a waiting item at the same moment as \"Don't analyze\" is switched on: both finish", async () => {
    await plantWaiting(a, 1);
    const [{ id }] = await sql`select id from public.items where user_id = ${a.id} and status = 'pending' and kind = 'note'`;
    // As correct_item does: the item first, then the write that counts.
    const editing = await holdAs(holder, a, async (tx) => {
      await tx`reset role`;
      await tx`select 1 from public.items where id = ${id} for update`;
    });
    const [{ pid }] = await other`select pg_backend_pid() as pid`;
    const claims = Buffer.from((await tokenOf(a)).split(".")[1], "base64url").toString();
    const switching = other
      .begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${claims}, true)`;
        await tx`set local role authenticated`;
        await tx`insert into public.user_settings (skip_ai_by_default) values (true)`;
        return "committed";
      })
      .catch((error: { code?: string }) => `error:${error.code}`);
    await blockedBy(sql, pid as number, editing.pid, switching, { what: "the setting" });
    // The edit's own count, while the setting holds everything it took.
    await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '2s'`;
      await tx`select private.take_write_pace(${a.id}, 0, 1, 0)`;
    });
    expect(await editing.finish()).toBe("committed");
    expect(await switching).toBe("committed");
  });

  it.each([
    ["a save", insertNote],
    ["an upload", (tx: postgres.TransactionSql, id: string) => tx`insert into storage.objects (bucket_id, name, metadata) values ('items', ${`${id}/${randomUUID()}.png`}, ${tx.json({ size: 1, mimetype: SEALED_LABEL })})`],
    ["the setting", (tx: postgres.TransactionSql) => tx`insert into public.user_settings (skip_ai_by_default) values (true)`],
  ] as [string, (tx: postgres.TransactionSql, id: string) => Promise<unknown>][])("%s held open while the account is deleted: both end without a deadlock", async (_name, write) => {
    const user = await createUserWithData("pace-gone");
    try {
      await parkQueuedJobs(user);
      const writing = await holdAs(holder, user, (tx) => write(tx, user.id));
      const [{ pid }] = await other`select pg_backend_pid() as pid`;
      const deletion = other`select private.delete_account_now(${user.id}::uuid) as answer`.then(
        (rows) => rows[0].answer as string,
        (error: { code?: string }) => `error:${error.code}`,
      );
      // An upload holds none of the account's rows, so the deletion need not wait for it.
      const early = await Promise.race([deletion, blockedBy(sql, pid as number, writing.pid, deletion, { what: "the deletion" }).then(() => "waiting")]);
      expect(["waiting", "deleted"]).toContain(early);
      expect(await writing.finish()).toBe("committed");
      expect(await deletion).toBe("deleted");
      expect(await sql`select 1 from auth.users where id = ${user.id}`).toHaveLength(0);
    } finally {
      await deleteAccount(user.id);
    }
  }, 30_000);
});
