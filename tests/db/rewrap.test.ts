import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createAiAdapterFromConfig } from "@/lib/ai/adapter";
import { readAiConfig } from "@/lib/ai/config";
import { fakeEmbedding } from "@/lib/ai/fake";
import { effectiveTags } from "@/lib/items/corrections";
import { headWords, ownWords, textWords } from "@/lib/search/fingerprints";
import { TOKENIZER_VERSION } from "@/lib/search/words";
import { generateToken, hashToken } from "@/lib/tokens/format";
import { createWorkerLogger } from "@/lib/worker/log";
import type { RewrapQueue } from "@/lib/worker/queue";

import { makeContentKey } from "../../scripts/content-key.mjs";
import { setMainKey, withMainKey, wrongNextKeys, type MainKeySettings } from "../content-key-env";
import { madeUpAccountKey, scrambleVector, sealContent, sealTags, wrapAccountKey, type TestAccountKey } from "../sealed";
import { cookieHeader, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createAccount, deleteAccount, PNG, signInWithCode, type TestUser } from "./helpers";
import { NOTES_ONLY } from "./queue-helpers";

// Replacing the main key (USE-142, decision 141, threats 212 and 236): the
// three service-role functions and the scheduled run's lane against the local
// stack, and every way an account's key is used while rows are under either
// main key, and after the switch.
//
// The file's own made-up main keys, k41 (the main key) and k42 (the next
// one), made here in memory, never the run's k0: the lane lists every row
// under the main key on the stack, and k0 rows of other files' accounts, under
// their own made-up keys, would fill its list. The file runs alone
// (tests/db/stack-alone.json), so no other file adds rows meanwhile, and
// only this file uses these two ids.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// The token path, the image route and the lane's queue use it.
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;
delete process.env.EXPORT_WEEKLY_IMAGE_CAP;
delete process.env.AI_EMBED_PROVIDER;

const MAIN = makeContentKey("k41");
const NEXT = makeContentKey("k42");
const ONLY_MAIN: MainKeySettings = { key: MAIN.key, check: MAIN.check };
const BOTH: MainKeySettings = { ...ONLY_MAIN, nextKey: NEXT.key, nextCheck: NEXT.check };
const SWITCHED: MainKeySettings = { key: NEXT.key, check: NEXT.check };
setMainKey(ONLY_MAIN);

const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

const { proxy } = await import("@/proxy");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { GET: listRoute } = await import("@/app/api/items/route");
const { GET: detailRoute } = await import("@/app/api/items/[id]/route");
const { GET: imageRoute } = await import("@/app/api/items/[id]/image/route");
const { POST: searchRoute } = await import("@/app/api/search/route");
const { GET: planRoute } = await import("@/app/api/export/route");
const { GET: exportItemsRoute } = await import("@/app/api/export/items/route");
const { bytesForDatabase, openAccountKey, rewrapAccountKey } = await import("@/lib/crypto");
const { createQueue } = await import("@/lib/worker/queue");
const { runRewrapLane } = await import("@/lib/worker/rewrap");
const { runWorker } = await import("@/lib/worker/run");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const ACCOUNT = "x-tuckaway-account";
const MODEL = "fake/embed-v2";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------------------
// Accounts and their rows
// ---------------------------------------------------------------------------

type Account = { id: string; session: SessionUser; client: SupabaseClient; key: TestAccountKey; token: string };
const made: string[] = [];

/** An account with its key stored under the main key that is set now, a session, a Data API client and a capture token. */
async function account(name: string, { keyed = true }: { keyed?: boolean } = {}): Promise<Account> {
  const email = `rewrap-${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  made.push(id);
  const key = madeUpAccountKey(id);
  if (keyed) await plantKeyRow(id, wrapAccountKey(key));
  const token = generateToken();
  await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${id}, ${hashToken(token)}, ${`${name} phone`})`;
  return { id, session: await signIn({ id } as TestUser), client: await signInWithCode(email), key, token };
}

/** A key row, written as the database owner, as an old instance of the app would have made it. */
async function plantKeyRow(userId: string, row: { kekId: string; wrapped: Buffer }) {
  await sql`insert into public.account_keys (user_id, kek_id, wrapped) values (${userId}, ${row.kekId}, ${row.wrapped})`;
}

type KeyRow = { kek_id: string; wrapped: Buffer; created_at: Date };

async function keyRow(userId: string): Promise<KeyRow | null> {
  const [row] = await sql<KeyRow[]>`select kek_id, wrapped, created_at from public.account_keys where user_id = ${userId}`;
  return row ? { ...row } : null;
}

const rowOf = (row: KeyRow) => ({ kekId: row.kek_id, wrapped: row.wrapped });

/** Every key row of this file's two ids, as text: to compare the table before and after. */
async function theseRows(): Promise<string> {
  const rows = await sql`select user_id, kek_id, encode(wrapped, 'hex') as wrapped, created_at from public.account_keys where kek_id in ('k41', 'k42') order by user_id`;
  return JSON.stringify(rows);
}

const LINK = {
  url: "https://example.com/made-up/page",
  finalUrl: "https://www.example.com/made-up/landed",
  note: "A made-up note about a pelican",
  title: "A made-up page title",
  summary: "A made-up summary of the page.",
  type: "article",
  tags: ["made-up", "page"],
  text: "Made-up text from the page.",
  ownerTitle: "My own made-up title",
  added: ["mine"],
  removed: ["page"],
};

/**
 * One account's items as the app stores them: a link with every field sealed,
 * its words as fingerprints and a scrambled vector; a note; and a picture,
 * its file sealed in storage. Saved "don't analyze", so no job is queued.
 */
async function plantLibrary(owner: Account): Promise<{ link: string; note: string; image: string }> {
  const app = openAccountKey(owner.id, wrapAccountKey(owner.key));
  const link = randomUUID();
  const note = randomUUID();
  const image = randomUUID();
  const seal = (field: string, id: string, value: string) => sealContent(owner.key, field, id, value);
  const tags = (field: string, id: string, value: string[]) => sealTags(owner.key, field, id, value);
  const vector = (meaning: string) => `[${scrambleVector(owner.key, fakeEmbedding(meaning)).join(",")}]`;
  const path = `${owner.id}/${image}.png`;
  const uploaded = await admin.storage.from("items").upload(path, sealContent(owner.key, "storage.items", image, PNG), { contentType: "application/octet-stream" });
  if (uploaded.error) throw new Error(`upload: ${uploaded.error.message}`);
  await sql.begin(async (tx) => {
    await tx`insert into public.items ${tx({
      id: link,
      user_id: owner.id,
      kind: "link",
      skip_ai: true,
      source_url_sealed: seal("items.source_url", link, LINK.url),
      final_url_sealed: seal("items.final_url", link, LINK.finalUrl),
      user_note_sealed: seal("items.user_note", link, LINK.note),
      own_words: ownWords(app, { note: LINK.note, sourceUrl: LINK.url, finalUrl: LINK.finalUrl }),
      words_version: TOKENIZER_VERSION,
    })}`;
    await tx`insert into public.item_content ${tx({
      item_id: link,
      user_id: owner.id,
      model: "fake/describe-v1",
      title_sealed: seal("item_content.title", link, LINK.title),
      summary_sealed: seal("item_content.summary", link, LINK.summary),
      item_type_sealed: seal("item_content.item_type", link, LINK.type),
      tags_sealed: tags("item_content.tags", link, LINK.tags),
      extracted_text_sealed: seal("item_content.extracted_text", link, LINK.text),
      owner_title_sealed: seal("item_content.owner_title", link, LINK.ownerTitle),
      owner_tags_added_sealed: tags("item_content.owner_tags_added", link, LINK.added),
      owner_tags_removed_sealed: tags("item_content.owner_tags_removed", link, LINK.removed),
      owner_changed_at: new Date(),
      head_words: headWords(app, { title: LINK.ownerTitle, summary: LINK.summary, tags: effectiveTags(LINK.tags, LINK.added, LINK.removed) }),
      text_words: textWords(app, LINK.text),
      words_version: TOKENIZER_VERSION,
    })}`;
    await tx`insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding)
             values (${link}, ${owner.id}, ${MODEL}, 64, ${vector("quokka lantern")}::extensions.vector)`;
    await tx`insert into public.items ${tx({
      id: note,
      user_id: owner.id,
      kind: "note",
      skip_ai: true,
      user_note_sealed: seal("items.user_note", note, "A made-up note to keep"),
      own_words: ownWords(app, { note: "A made-up note to keep", sourceUrl: null, finalUrl: null }),
      words_version: TOKENIZER_VERSION,
    })}`;
    await tx`insert into public.items (id, user_id, kind, file_path, skip_ai) values (${image}, ${owner.id}, 'image', ${path}, true)`;
  });
  return { link, note, image };
}

/** Everything stored of an account's content, as text, its files' bytes included: to compare before and after, byte for byte. */
async function storedContent(userId: string): Promise<string> {
  const [rows] = await sql`
    select
      (select coalesce(json_agg(i::text order by i.id), '[]') from public.items i where i.user_id = ${userId}) as items,
      (select coalesce(json_agg(c::text order by c.item_id), '[]') from public.item_content c where c.user_id = ${userId}) as content,
      (select coalesce(json_agg(e::text order by e.item_id), '[]') from public.item_embeddings e where e.user_id = ${userId}) as vectors,
      (select coalesce(json_agg(json_build_array(o.name, o.metadata, o.user_metadata, o.created_at, o.updated_at, o.version) order by o.name), '[]')
         from storage.objects o where o.bucket_id = 'items' and o.name like ${`${userId}/%`}) as files`;
  const files: string[] = [];
  for (const [name] of rows.files as [string][]) {
    const { data, error } = await admin.storage.from("items").download(name);
    if (error || !data) throw new Error(`download: ${error?.message}`);
    files.push(createHash("sha256").update(Buffer.from(await data.arrayBuffer())).digest("hex"));
  }
  expect(files.length).toBeGreaterThan(0);
  expect((rows.content as string[]).length).toBeGreaterThan(0);
  expect((rows.vectors as string[]).length).toBeGreaterThan(0);
  return JSON.stringify({ ...rows, fileBytes: files });
}

// ---------------------------------------------------------------------------
// Requests, as the app receives them
// ---------------------------------------------------------------------------

type Handler = (request: NextRequest, context: never) => Promise<Response>;

/** One request through the proxy, then the route handler, from the page drawn for `user`. */
async function send(user: Account, method: string, path: string, handler: Handler, options: { id?: string; body?: string } = {}): Promise<Response> {
  const headers = new Headers({ host: HOST, "sec-fetch-site": "same-origin", [ACCOUNT]: user.id, cookie: cookieHeader(user.session.jar) });
  if (method !== "GET") {
    headers.set("origin", SITE);
    headers.set("content-type", "application/json");
  }
  const request = new NextRequest(`${SITE}${path}`, { method, headers, body: options.body });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  const context = { params: Promise.resolve({ id: options.id }) } as never;
  return withJar(user.session.jar, () => handler(request, context), Object.fromEntries(headers));
}

/** A request with a capture token, as a phone sends it. */
async function tokenPost(user: Account, path: string, handler: (request: NextRequest) => Promise<Response>, body: BodyInit, type = "application/json"): Promise<Response> {
  const headers = new Headers({ host: HOST, "content-type": type, authorization: `Bearer ${user.token}` });
  const request = new NextRequest(`${SITE}${path}`, { method: "POST", headers, body });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  return withJar(undefined, () => handler(request));
}

const tokenSave = (user: Account, note: string) => tokenPost(user, "/api/capture", captureRoute, JSON.stringify({ id: randomUUID(), kind: "note", note }));

const sessionSave = (user: Account, note: string) =>
  send(user, "POST", "/api/capture", captureRoute as Handler, { body: JSON.stringify({ id: randomUUID(), kind: "note", note, skipAi: true }) });

async function okJson(response: Response) {
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return JSON.parse(text);
}

/** What the account sees: home's list, each item's page, search by word and by meaning, the export and the picture. */
async function reads(user: Account, ids: { link: string; note: string; image: string }): Promise<string> {
  const list = (await okJson(await send(user, "GET", "/api/items", listRoute as Handler))).items;
  const details = [];
  for (const id of [ids.link, ids.note, ids.image]) details.push((await okJson(await send(user, "GET", `/api/items/${id}`, detailRoute as Handler, { id }))).item);
  const search = async (q: string) => (await okJson(await send(user, "POST", "/api/search", searchRoute as Handler, { body: JSON.stringify({ q }) }))).items;
  const byWord = await search("pelican");
  process.env.AI_EMBED_PROVIDER = "fake";
  const byMeaning = await search("quokka lantern");
  delete process.env.AI_EMBED_PROVIDER;
  const { asOf } = await okJson(await send(user, "GET", "/api/export", planRoute as Handler));
  const exported = (await okJson(await send(user, "GET", `/api/export/items?asOf=${encodeURIComponent(asOf)}`, exportItemsRoute as Handler))).items;
  const picture = await send(user, "GET", `/api/items/${ids.image}/image`, imageRoute as Handler, { id: ids.image });
  expect(picture.status).toBe(200);
  const pictureBytes = Buffer.from(await picture.arrayBuffer());
  expect(pictureBytes.equals(PNG)).toBe(true);
  // What the app showed, not whether it could: every item opened.
  expect(list.map((item: { unreadable: boolean }) => item.unreadable)).toEqual([false, false, false]);
  expect(details.find((item: { id: string }) => item.id === ids.link)).toMatchObject({ title: LINK.ownerTitle, note: LINK.note });
  expect(byWord.map((item: { id: string }) => item.id)).toEqual([ids.link]);
  expect(byMeaning.map((item: { id: string }) => item.id)).toContain(ids.link);
  expect(exported).toHaveLength(3);
  return JSON.stringify({ list, details, byWord, byMeaning, exported, picture: pictureBytes.toString("hex") });
}

// ---------------------------------------------------------------------------
// The lane
// ---------------------------------------------------------------------------

let lines: string[] = [];

/** One run of the lane, with the service key's queue, or `queue` in its place. */
function runLane(queue: RewrapQueue = createQueue(admin), limit?: number) {
  return runRewrapLane({ queue, log: createWorkerLogger((line) => void lines.push(line)), now: Date.now }, { open: () => true, limit });
}

/** Runs of the lane until it says nothing is left. */
async function runLaneToEnd(): Promise<number> {
  let moved = 0;
  for (let run = 0; run < 10; run += 1) {
    const counts = await runLane();
    moved += counts.rewrapped;
    if (!counts.more) return moved;
  }
  throw new Error("the lane did not finish in 10 runs");
}

const rpcError = (result: { error: { code?: string } | null }) => result.error?.code ?? null;

let logged: string[];
beforeEach(() => {
  lines = [];
  logged = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => void logged.push(parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" ")));
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  setMainKey(ONLY_MAIN);
  delete process.env.AI_EMBED_PROVIDER;
});

beforeAll(async () => {
  // Rows of an earlier run of this file that stopped before its clean-up:
  // they are under keys made for that run, which no longer exist.
  await sql`delete from public.account_keys where kek_id in ('k41', 'k42')`;
});

afterAll(async () => {
  for (const id of made) await deleteAccount(id);
  await sql.end();
});

// ---------------------------------------------------------------------------

describe("who may call the three functions", () => {
  it("is the service role only: no visitor and no signed-in account, its own row included", async () => {
    const owner = await account("callers");
    const row = (await keyRow(owner.id))!;
    const args = {
      account_keys_to_rewrap: { p_kek_id: "k41", p_limit: 10 },
      account_key_for_rewrap: { p_user_id: owner.id },
      rewrap_account_key: { p_user_id: owner.id, p_old_kek_id: "k41", p_old_wrapped: bytesForDatabase(row.wrapped), p_new_kek_id: "k42", p_new_wrapped: bytesForDatabase(randomBytes(61).fill(1, 0, 1)) },
    };
    for (const [fn, fnArgs] of Object.entries(args)) {
      for (const [who, client] of [["a visitor", anon], ["the account itself", owner.client]] as const) {
        expect(rpcError(await client.rpc(fn, fnArgs)), `${fn} by ${who}`).toBe("42501");
      }
    }
    expect(await keyRow(owner.id)).toEqual(row);
    // The service role can, so the refusals above were about who called.
    const listed = await admin.rpc("account_keys_to_rewrap", args.account_keys_to_rewrap);
    expect(listed.error).toBeNull();
    expect(listed.data).toContain(owner.id);
    const read = await admin.rpc("account_key_for_rewrap", args.account_key_for_rewrap);
    expect(read).toMatchObject({ error: null, data: [{ kek_id: "k41", wrapped: bytesForDatabase(row.wrapped) }] });
  });

  it("refuses arguments out of their range", async () => {
    for (const [fn, args] of [
      ["account_keys_to_rewrap", { p_kek_id: "k41", p_limit: 0 }],
      ["account_keys_to_rewrap", { p_kek_id: "k41", p_limit: 101 }],
      ["account_keys_to_rewrap", { p_kek_id: "k01", p_limit: 10 }],
      ["account_keys_to_rewrap", { p_kek_id: null, p_limit: 10 }],
      ["account_key_for_rewrap", { p_user_id: null }],
    ] as const) {
      expect(rpcError(await admin.rpc(fn, args)), `${fn} ${JSON.stringify(args)}`).toBe("22023");
    }
  });
});

describe("the compare-and-set, rewrap_account_key", () => {
  let owner: Account;
  let before: KeyRow;
  let next: { kekId: string; wrapped: Buffer };

  beforeAll(async () => {
    owner = await account("cas");
    before = (await keyRow(owner.id))!;
    next = await withMainKey(BOTH, () => rewrapAccountKey(owner.id, rowOf(before)));
  });

  const call = (change: Record<string, unknown> = {}) =>
    admin.rpc("rewrap_account_key", {
      p_user_id: owner.id,
      p_old_kek_id: before.kek_id,
      p_old_wrapped: bytesForDatabase(before.wrapped),
      p_new_kek_id: next.kekId,
      p_new_wrapped: bytesForDatabase(next.wrapped),
      ...change,
    });

  it("changes nothing when the old bytes or id are not the row's", async () => {
    const other = Buffer.from(before.wrapped);
    other[40] ^= 1;
    expect(await call({ p_old_wrapped: bytesForDatabase(other) })).toMatchObject({ error: null, data: false });
    expect(await call({ p_old_kek_id: "k40" })).toMatchObject({ error: null, data: false });
    expect(await keyRow(owner.id)).toEqual(before);
  });

  it("refuses the same id for old and new, and any missing value", async () => {
    expect(rpcError(await call({ p_new_kek_id: "k41" }))).toBe("22023");
    for (const name of ["p_user_id", "p_old_kek_id", "p_old_wrapped", "p_new_kek_id", "p_new_wrapped"]) expect(rpcError(await call({ [name]: null })), name).toBe("22023");
    expect(await keyRow(owner.id)).toEqual(before);
  });

  it("refuses a new value of the wrong shape, or an id not in its form, with the table's checks", async () => {
    const hex = bytesForDatabase(next.wrapped).slice(2);
    for (const [name, change] of [
      ["60 bytes", { p_new_wrapped: `\\x${hex.slice(0, -2)}` }],
      ["62 bytes", { p_new_wrapped: `\\x${hex}00` }],
      ["a first byte of 2", { p_new_wrapped: `\\x02${hex.slice(2)}` }],
      ["an id with a leading zero", { p_new_kek_id: "k042" }],
      ["an id of four digits", { p_new_kek_id: "k1000" }],
    ] as const) {
      expect(rpcError(await call(change)), name).toBe("23514");
    }
    expect(await keyRow(owner.id)).toEqual(before);
  });

  it("gives false for an account deleted meanwhile", async () => {
    const gone = await account("cas-gone");
    const row = (await keyRow(gone.id))!;
    const moved = await withMainKey(BOTH, () => rewrapAccountKey(gone.id, rowOf(row)));
    await deleteAccount(gone.id);
    const result = await admin.rpc("rewrap_account_key", {
      p_user_id: gone.id,
      p_old_kek_id: row.kek_id,
      p_old_wrapped: bytesForDatabase(row.wrapped),
      p_new_kek_id: moved.kekId,
      p_new_wrapped: bytesForDatabase(moved.wrapped),
    });
    expect(result).toMatchObject({ error: null, data: false });
    expect(await keyRow(gone.id)).toBeNull();
  });

  it("replaces the row when it still holds what was read, keeping its creation time, and only once", async () => {
    expect(await call()).toMatchObject({ error: null, data: true });
    const after = (await keyRow(owner.id))!;
    expect(after).toEqual({ kek_id: "k42", wrapped: next.wrapped, created_at: before.created_at });
    expect(await call()).toMatchObject({ error: null, data: false });
    await withMainKey(BOTH, () => expect(openAccountKey(owner.id, rowOf(after)).userId).toBe(owner.id));
  });
});

describe("across accounts", () => {
  it("rewrapping one account leaves another's row byte for byte, and another's bytes named for it change nothing", async () => {
    const [a, b] = await Promise.all([account("cross-a"), account("cross-b")]);
    const [aRow, bRow] = [(await keyRow(a.id))!, (await keyRow(b.id))!];
    // B's row, rewrapped properly for B, offered as A's: the old bytes are not A's.
    const bMoved = await withMainKey(BOTH, () => rewrapAccountKey(b.id, rowOf(bRow)));
    const asA = await admin.rpc("rewrap_account_key", {
      p_user_id: a.id,
      p_old_kek_id: "k41",
      p_old_wrapped: bytesForDatabase(bRow.wrapped),
      p_new_kek_id: "k42",
      p_new_wrapped: bytesForDatabase(bMoved.wrapped),
    });
    expect(asA).toMatchObject({ error: null, data: false });
    expect([await keyRow(a.id), await keyRow(b.id)]).toEqual([aRow, bRow]);
    // A moved for A: B untouched.
    const aMoved = await withMainKey(BOTH, () => rewrapAccountKey(a.id, rowOf(aRow)));
    const own = await admin.rpc("rewrap_account_key", {
      p_user_id: a.id,
      p_old_kek_id: "k41",
      p_old_wrapped: bytesForDatabase(aRow.wrapped),
      p_new_kek_id: "k42",
      p_new_wrapped: bytesForDatabase(aMoved.wrapped),
    });
    expect(own).toMatchObject({ error: null, data: true });
    expect(await keyRow(b.id)).toEqual(bRow);
    expect((await keyRow(a.id))?.kek_id).toBe("k42");
  });

  it("lists ids only, of rows under the id it is given, oldest first", async () => {
    const listed = await admin.rpc("account_keys_to_rewrap", { p_kek_id: "k41", p_limit: 100 });
    expect(listed.error).toBeNull();
    const ids = listed.data as unknown[];
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(id).toMatch(UUID);
    const [{ expected }] = await sql`select coalesce(json_agg(user_id order by created_at, user_id), '[]') as expected from public.account_keys where kek_id = 'k41'`;
    expect(ids).toEqual((expected as string[]).slice(0, 100));
    const underNext = await sql`select user_id from public.account_keys where kek_id = 'k42'`;
    expect(underNext.length).toBeGreaterThan(0);
    for (const { user_id } of underNext) expect(ids).not.toContain(user_id);
  });
});

describe("the lane, with the content of two accounts", () => {
  let a: Account;
  let b: Account;
  let aIds: { link: string; note: string; image: string };
  let bIds: { link: string; note: string; image: string };

  beforeAll(async () => {
    [a, b] = await Promise.all([account("lane-a"), account("lane-b")]);
    aIds = await plantLibrary(a);
    bIds = await plantLibrary(b);
  });

  it("moves every key to the next main key, and no item, fingerprint, vector or file changes; every read gives the same, before the switch and after it", async () => {
    const stored = { a: await storedContent(a.id), b: await storedContent(b.id) };
    const seen = { a: await reads(a, aIds), b: await reads(b, bIds) };
    const keys = { a: (await keyRow(a.id))!, b: (await keyRow(b.id))! };

    await withMainKey(BOTH, async () => {
      expect(await runLaneToEnd()).toBeGreaterThanOrEqual(2);
      const [{ left }] = await sql`select count(*)::int as left from public.account_keys where kek_id = 'k41'`;
      expect(left).toBe(0);
      for (const [name, user] of [["a", a], ["b", b]] as const) {
        const now = (await keyRow(user.id))!;
        expect(now.kek_id).toBe("k42");
        expect(now.wrapped.equals(keys[name].wrapped)).toBe(false);
        expect(now.created_at).toEqual(keys[name].created_at);
        expect(await storedContent(user.id)).toBe(stored[name]);
      }
      expect(await reads(a, aIds)).toBe(seen.a);
      expect(await reads(b, bIds)).toBe(seen.b);
    });
    // The one log line of each run: counts, never an account or a key.
    const rewrapLines = lines.map((line) => JSON.parse(line)).filter((line) => line.event === "rewrap");
    expect(rewrapLines.length).toBeGreaterThan(0);
    for (const line of lines) for (const secret of [a.id, b.id, MAIN.key.slice(3), NEXT.key.slice(3)]) expect(line).not.toContain(secret);

    // After the switch: the next key is the main key, and there is no next key.
    await withMainKey(SWITCHED, async () => {
      expect(await reads(a, aIds)).toBe(seen.a);
      expect(await reads(b, bIds)).toBe(seen.b);
      expect((await sessionSave(a, "a note after the switch")).status).toBe(201);
      expect(await runLane()).toEqual({ rewrapped: 0, skipped: 0, more: false });
    });
    expect(await storedContent(b.id)).toBe(stored.b);
  });
});

describe("a change stopped halfway", () => {
  it("leaves every account readable by a session, a token's save and a worker job, and running it again finishes the job", async () => {
    const users = await Promise.all([account("half-1"), account("half-2"), account("half-3")]);
    await withMainKey(BOTH, async () => {
      // The second write fails, as a database that stops answering would.
      const real = createQueue(admin);
      let writes = 0;
      const failing: RewrapQueue = {
        accountKeysToRewrap: (kekId, limit) => real.accountKeysToRewrap(kekId, limit),
        accountKeyForRewrap: (userId) => real.accountKeyForRewrap(userId),
        rewrapAccountKey: async (userId, old, next) => {
          writes += 1;
          if (writes === 2) throw new Error("queue rewrap_write failed");
          return real.rewrapAccountKey(userId, old, next);
        },
      };
      const first = await runLane(failing);
      expect(first.skipped).toBe(1);
      const ids = new Set<string>();
      for (const user of users) ids.add((await keyRow(user.id))!.kek_id);
      expect(ids).toEqual(new Set(["k41", "k42"]));

      for (const user of users) {
        expect((await send(user, "GET", "/api/items", listRoute as Handler)).status).toBe(200);
        expect((await sessionSave(user, `a session note of ${user.id.slice(0, 4)}`)).status).toBe(201);
        expect((await tokenSave(user, "a token note to describe")).status).toBe(201);
      }
      // The token's notes were queued for describing: the worker opens each account's key for its job.
      const result = await runWorker({
        queue: createQueue(admin),
        createAi: () => createAiAdapterFromConfig(readAiConfig({ AI_DESCRIBE_PROVIDER: "fake" })),
        readBudget: () => FAR_CEILINGS,
        now: Date.now,
        log: createWorkerLogger(() => {}),
        enrichers: NOTES_ONLY,
      });
      // Other accounts' work on the stack may end otherwise; these accounts' jobs are what is checked.
      expect(["ok", "ai_config"]).toContain(result.status);
      for (const user of users) {
        const [{ waiting }] = await sql`select count(*)::int as waiting from public.items where user_id = ${user.id} and status <> 'ready'`;
        expect(waiting, user.id).toBe(0);
        const [{ described }] = await sql`select count(*)::int as described from public.item_content where user_id = ${user.id} and title_sealed is not null`;
        expect(described, user.id).toBe(1);
      }

      await runLaneToEnd();
      for (const user of users) expect((await keyRow(user.id))?.kek_id).toBe("k42");
      for (const user of users) expect((await okJson(await send(user, "GET", "/api/items", listRoute as Handler))).items.every((item: { unreadable: boolean }) => !item.unreadable)).toBe(true);
    });
  });

  it("changes nothing when it stops between the read and the write", async () => {
    const user = await account("half-read");
    const before = await theseRows();
    await withMainKey(BOTH, async () => {
      const real = createQueue(admin);
      const counts = await runLane({ ...real, accountKeysToRewrap: real.accountKeysToRewrap, accountKeyForRewrap: real.accountKeyForRewrap, rewrapAccountKey: async () => {
        throw new Error("queue rewrap_write failed");
      } });
      expect(counts.rewrapped).toBe(0);
    });
    expect(await theseRows()).toBe(before);
    expect((await keyRow(user.id))?.kek_id).toBe("k41");
    await withMainKey(BOTH, () => runLaneToEnd());
    expect((await keyRow(user.id))?.kek_id).toBe("k42");
  });
});

describe("a wrong next key", () => {
  it.each(wrongNextKeys(ONLY_MAIN))("stops everything before any key is rewrapped: $name ($code)", async ({ code, settings }) => {
    const [user, fresh] = await Promise.all([account(`wrong-${code}`), account(`wrong-${code}-fresh`, { keyed: false })]);
    const before = await theseRows();
    await withMainKey(settings, async () => {
      expect(await runLane()).toEqual({ rewrapped: 0, skipped: 0, more: false });
      expect(lines).toEqual([]);
      // The made-up key's case runs as production, whose sessions the test's cookies do not match.
      if (code !== "next_made_up_key") {
        for (const who of [user, fresh]) {
          expect((await sessionSave(who, "a note that is refused")).status).toBe(500);
          expect((await tokenSave(who, "a note that is refused")).status).toBe(500);
        }
      }
    });
    expect(await theseRows()).toBe(before);
    expect(await keyRow(fresh.id)).toBeNull();
    expect(logged.filter((line) => line.startsWith("content_key refused:")).every((line) => line.startsWith(`content_key refused: ${code}.`))).toBe(true);
  });
});

describe("meanwhile", () => {
  it("an account made while the lane runs is under the next key and is never listed; a row an old instance makes later is moved by the next run", async () => {
    const newcomer = await account("newcomer", { keyed: false });
    await withMainKey(BOTH, async () => {
      expect((await sessionSave(newcomer, "a first note")).status).toBe(201);
      expect((await keyRow(newcomer.id))?.kek_id).toBe("k42");
      const listed = await admin.rpc("account_keys_to_rewrap", { p_kek_id: "k41", p_limit: 100 });
      expect(listed.data).not.toContain(newcomer.id);
      await runLaneToEnd();
    });
    // An instance deployed before the next key was set makes a key under the main key.
    const late = await account("late");
    expect((await keyRow(late.id))?.kek_id).toBe("k41");
    await withMainKey(BOTH, async () => {
      expect(await runLane()).toMatchObject({ rewrapped: 1, skipped: 0 });
    });
    expect((await keyRow(late.id))?.kek_id).toBe("k42");
  });

  it("an account deleted between the read and the write gives false, and the lane goes on", async () => {
    const [doomed, kept] = await Promise.all([account("doomed"), account("kept")]);
    await withMainKey(BOTH, async () => {
      const real = createQueue(admin);
      const counts = await runLane({
        accountKeysToRewrap: (kekId, limit) => real.accountKeysToRewrap(kekId, limit),
        accountKeyForRewrap: async (userId) => {
          const row = await real.accountKeyForRewrap(userId);
          if (userId === doomed.id) await deleteAccount(doomed.id);
          return row;
        },
        rewrapAccountKey: (userId, old, next) => real.rewrapAccountKey(userId, old, next),
      });
      expect(counts).toEqual({ rewrapped: 1, skipped: 1, more: false });
    });
    expect(await keyRow(doomed.id)).toBeNull();
    expect((await keyRow(kept.id))?.kek_id).toBe("k42");
  });
});

describe("after the switch", () => {
  it("a row left under the old key does not open: the save says account_key, which health check 36 guards against", async () => {
    const left = await account("left-behind");
    await withMainKey(SWITCHED, async () => {
      expect((await sessionSave(left, "a note under the old key")).status).toBe(500);
      const capture = logged.filter((line) => line.includes('"source":"capture"')).map((line) => JSON.parse(line));
      expect(capture.at(-1)).toMatchObject({ outcome: "account_key" });
      // Nothing moves it: there is no next key.
      expect(await runLane()).toEqual({ rewrapped: 0, skipped: 0, more: false });
    });
    expect((await keyRow(left.id))?.kek_id).toBe("k41");
    // Set back as the next key beside the old one as main, the lane brings it forward (README, restoring an older backup).
    await withMainKey(BOTH, () => runLaneToEnd());
    await withMainKey(SWITCHED, async () => {
      expect((await sessionSave(left, "a note under the new key")).status).toBe(201);
    });
  });
});

// ---------------------------------------------------------------------------
// README, "Replacing the main key", step 3: a row that never opens
// ---------------------------------------------------------------------------

const README = readFileSync(join(process.cwd(), "README.md"), "utf8").split("\n");

/** Each SQL block of a README section, its lines trimmed and joined, as the owner pastes it. */
function sqlBlocks(heading: string): string[] {
  const start = README.indexOf(heading);
  if (start < 0) throw new Error(`The README has no heading ${heading}.`);
  const blocks: string[] = [];
  let fenced = false;
  let block: string[] | null = null;
  for (const line of README.slice(start + 1)) {
    const fence = /^\s*```(\S*)\s*$/.exec(line);
    if (!fenced && /^#{1,3} /.test(line)) break;
    if (fence && !fenced) {
      fenced = true;
      block = fence[1] === "sql" ? [] : null;
    } else if (fence) {
      if (block) blocks.push(block.map((part) => part.trim()).join("\n"));
      fenced = false;
      block = null;
    } else if (block) {
      block.push(line);
    }
  }
  return blocks;
}

// QA found the first form of the delete checked items only, and removed the
// key of an account whose unconfirmed picture was still stored sealed with it
// (USE-142, QA round 2). These run the README's own two statements, and pin
// the places the statements must check.
describe("README step 3: removing a row under the old key that never opens", () => {
  const blocks = sqlBlocks("### Replacing the main key");
  const lists = blocks.filter((block) => block.startsWith("select k.user_id"));
  const deletes = blocks.filter((block) => block.startsWith("delete from account_keys"));

  it("prints one list and one delete, the delete naming the account in one place", () => {
    expect(lists).toHaveLength(1);
    expect(deletes).toHaveLength(1);
    expect(deletes[0].split("'<the user_id>'")).toHaveLength(2);
  });

  it("deletes only a row whose account has nothing under its key: not one with an item, one with an unconfirmed picture, or one under another id", async () => {
    const plain = async (name: string) => {
      const id = await createAccount(`rewrap-readme-${name}-${randomUUID()}@example.test`);
      made.push(id);
      return id;
    };
    const [nothing, withItem, elsewhere] = await Promise.all([plain("nothing"), plain("item"), plain("elsewhere")]);
    // QA's case: a picture uploaded through the app under a key that opened,
    // its save not confirmed yet, and then the account's row replaced.
    const uploader = await account("readme-file");
    const withFile = uploader.id;
    const picture = randomUUID();
    expect((await tokenPost(uploader, `/api/capture/upload?id=${picture}`, uploadRoute, PNG as BodyInit, "image/png")).status).toBe(201);
    const uploaderRow = (await keyRow(withFile))!;
    expect(uploaderRow.kek_id).toBe("k41");
    const ours = [nothing, withItem, withFile, elsewhere];
    const doesNotOpen = () => Buffer.concat([Buffer.from([1]), randomBytes(60)]);

    const ROLLED_BACK = new Error("rolled back on purpose");
    const run = sql.begin(async (tx) => {
      // Rows that open with no key: one an account stored as its own first
      // key, or one the service key replaced (threats 212 and 236).
      for (const [id, kekId] of [[nothing, "k1"], [withItem, "k1"], [elsewhere, "k2"]] as const) {
        await tx`insert into public.account_keys (user_id, kek_id, wrapped) values (${id}, ${kekId}, ${doesNotOpen()})`;
      }
      await tx`update public.account_keys set kek_id = 'k1', wrapped = ${doesNotOpen()} where user_id = ${withFile}`;
      const note = randomUUID();
      await tx`insert into public.items (id, user_id, kind, skip_ai, user_note_sealed)
               values (${note}, ${withItem}, 'note', true, ${sealContent(madeUpAccountKey(withItem), "items.user_note", note, "A made-up note")})`;

      const listed = [...(await tx.unsafe(lists[0]))].filter((row) => ours.includes(row.user_id));
      const seen = Object.fromEntries(listed.map((row) => [row.user_id, { items: Number(row.items), files: Number(row.files), nothingEncrypted: row.nothing_encrypted }]));
      expect(seen).toEqual({
        [nothing]: { items: 0, files: 0, nothingEncrypted: true },
        [withItem]: { items: 1, files: 0, nothingEncrypted: false },
        [withFile]: { items: 0, files: 1, nothingEncrypted: false },
      });

      const remove = async (id: string) => (await tx.unsafe(deletes[0].replace("'<the user_id>'", `'${id}'`))).count;
      expect(await remove(withItem)).toBe(0);
      expect(await remove(withFile)).toBe(0);
      expect(await remove(elsewhere)).toBe(0);
      expect(await remove(nothing)).toBe(1);
      const left = await tx`select user_id, kek_id from public.account_keys where user_id in ${tx(ours)}`;
      expect(Object.fromEntries(left.map((row) => [row.user_id, row.kek_id]))).toEqual({ [withItem]: "k1", [withFile]: "k1", [elsewhere]: "k2" });
      throw ROLLED_BACK;
    });
    // A failed check inside is thrown as itself; only the planned error means it ran to the end.
    const outcome = await run.then(
      () => new Error("the transaction was not rolled back"),
      (error: unknown) => error,
    );
    if (outcome !== ROLLED_BACK) throw outcome;

    // Rolled back: the planted rows are gone, and the uploader's own row is
    // back as it was. With the key the picture was sealed with, its save is
    // confirmed and it opens: what the delete must not have taken.
    for (const id of [nothing, withItem, elsewhere]) expect(await keyRow(id)).toBeNull();
    expect(await keyRow(withFile)).toEqual(uploaderRow);
    const confirmed = await tokenPost(uploader, "/api/capture", captureRoute, JSON.stringify({ id: picture, kind: "image", contentType: "image/png" }));
    expect(confirmed.status).toBe(201);
    const shown = await send(uploader, "GET", `/api/items/${picture}/image`, imageRoute as Handler, { id: picture });
    expect(shown.status).toBe(200);
    expect(Buffer.from(await shown.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("checks every place that holds data under an account's key: items, what cannot exist without them, and the account's folder in the one bucket", async () => {
    // Sealed values (bytea), vectors scrambled with the key and word
    // fingerprints made with it, in the app's own schemas. A table added
    // here needs its own clause in both statements, unless its rows cannot
    // exist without an item of the same account.
    const holding = await sql`
      select distinct c.relname::text as table, a.attname::text as column
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
      join pg_type t on t.oid = a.atttypid
      where n.nspname in ('public', 'private', 'guard') and c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped
        and (t.typname in ('bytea', 'vector') or (t.typname = '_int4' and a.attname like '%words'))
      order by 1, 2`;
    // Byte columns that hold nothing under any key, named one by one so a
    // new column is still caught: the backup's record of each object it
    // stored keeps two SHA-256 hashes, of the rows it read and of the
    // age-encrypted file it uploaded (USE-47, threat 248).
    const NOT_UNDER_A_KEY = ["backup_objects.content_sha256", "backup_objects.fingerprint"];
    expect(holding.filter((row) => NOT_UNDER_A_KEY.includes(`${row.table}.${row.column}`)).map((row) => `${row.table}.${row.column}`)).toEqual(NOT_UNDER_A_KEY);
    const keyed = holding.filter((row) => !NOT_UNDER_A_KEY.includes(`${row.table}.${row.column}`)).map((row) => row.table);
    expect([...new Set(keyed)]).toEqual(["account_keys", "item_content", "item_embeddings", "items"]);
    const tied = await sql`
      select c.relname::text as table, p.relname::text as parent, k.confdeltype as on_delete,
             (select array_agg(a.attname::text order by a.attname) from pg_attribute a where a.attrelid = k.conrelid and a.attnum = any (k.conkey)) as columns
      from pg_constraint k
      join pg_class c on c.oid = k.conrelid
      join pg_class p on p.oid = k.confrelid
      where k.contype = 'f' and c.relnamespace = 'public'::regnamespace and c.relname in ('item_content', 'item_embeddings')
      order by 1`;
    expect(tied.map((row) => ({ ...row }))).toEqual([
      { table: "item_content", parent: "items", on_delete: "c", columns: ["item_id", "user_id"] },
      { table: "item_embeddings", parent: "items", on_delete: "c", columns: ["item_id", "user_id"] },
    ]);
    // Files: the one bucket, and every name the app writes is in the account's own folder.
    expect((await sql`select id from storage.buckets order by id`).map((row) => row.id)).toEqual(["items"]);
    const [{ names }] = await sql`select with_check as names from pg_policies where schemaname = 'storage' and policyname = 'items_files_app_names'`;
    expect(names).toContain("[0-9a-f]{12}/[0-9a-f]{8}");
    for (const statement of [lists[0], deletes[0]]) {
      expect(statement).toContain("not exists (select 1 from items i where i.user_id = k.user_id)");
      expect(statement).toContain("not exists (select 1 from storage.objects o where o.bucket_id = 'items' and o.name like k.user_id::text || '/%')");
    }
  });
});
