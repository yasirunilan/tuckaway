import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { startGoogle } from "./google-return";
import { admin, blockedBy, createUserWithData, deleteUser, emptyFolder, parkQueuedJobs, PNG, signInWithCode, waiterOf, type TestUser } from "./helpers";
import { completeArgs, completeIn, SEALED_SHAPE, tokenSaveArgs } from "./queue-helpers";
import { SEALED_LABEL } from "./sealed-files";

// Every kind of record an account can add has an upper bound (USE-395,
// decision 239; threats 60, 205, 206 and 294). A signed-in person can reach
// the database API, storage and the sign-in service without the app, so each
// bound is tried that way as well: one at a time, many in one request where
// the way takes many, and at the same moment. What is checked is how many
// rows are left, not only the answer.
//
// B stands at the bounds in the cases that look for a mix-up between
// accounts. "Planted" rows are written by the database's owner, whom the
// import bound doesn't hold, so that a test doesn't need hundreds of requests.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { POST: createImportRoute } = await import("@/app/api/imports/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { DELETE: deleteRoute } = await import("@/app/api/items/[id]/route");
const { createToken, listTokens, revokeToken } = await import("@/lib/tokens/manage");

/** Used revoked tokens an account keeps, import records with nothing saved, and files. */
const TOKENS_KEPT = 20;
const ACTIVE_TOKENS = 10;
const IMPORTS = 100;
const FILES = 1200;
const FILE_DETAILS = 4096;
const ACCOUNT_DETAILS = 16384;
const PAGE_TEXT = 104_857_600;

const sql = postgres(local.dbUrl, { max: 4, onnotice: () => {} });
// One connection each, for a transaction held open while another call runs.
const holder = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const other = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

let a: SessionUser;
let b: SessionUser;
/** Accounts a test made for itself. */
const made: TestUser[] = [];

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("bounds-a"), createUserWithData("bounds-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
}, 60_000);

/** Rows of files with no bytes behind them, planted by a test. */
async function removePlantedFiles(id: string) {
  await sql.begin(async (tx) => {
    await tx`select set_config('storage.allow_delete_query', 'true', true)`;
    await tx`delete from storage.objects where bucket_id = 'items' and starts_with(name, ${`${id}/planted-`})`;
  });
}

afterEach(async () => {
  for (const user of [a, b]) {
    await sql`delete from public.items where user_id = ${user.id} and id not in (${user.itemId}, ${user.imageItemId})`;
    await sql`delete from public.imports where user_id = ${user.id}`;
    await sql`delete from public.capture_tokens where user_id = ${user.id}`;
    await sql`delete from public.usage where user_id = ${user.id}`;
    await removePlantedFiles(user.id);
    const names = (await sql`select name from storage.objects where bucket_id = 'items' and starts_with(name, ${`${user.id}/`}) and name <> ${user.filePath}`).map((row) => row.name as string);
    if (names.length > 0) expect((await admin.storage.from("items").remove(names)).error).toBeNull();
  }
});

afterAll(async () => {
  await Promise.all([a, b, ...made].map(deleteUser));
  await Promise.all([sql.end(), holder.end(), other.end()]);
});

const count = async (table: "imports" | "capture_tokens", id: string) => Number((await sql`select count(*) as n from ${sql(`public.${table}`)} where user_id = ${id}`)[0].n);
const idsOf = async (table: "imports" | "capture_tokens", id: string) => (await sql`select id from ${sql(`public.${table}`)} where user_id = ${id}`).map((row) => row.id as string);
const hash = () => createHash("sha256").update(randomUUID()).digest("hex");
const codeOf = (error: unknown) => (error as { code?: string } | null)?.code;

/** A note of `user`'s that names a token or an import, written by the owner. An import's item is an image. */
async function itemNaming(on: postgres.Sql | postgres.TransactionSql, user: TestUser, link: { tokenId?: string; importId?: string }): Promise<string> {
  const id = randomUUID();
  if (link.importId) await on`insert into public.items (id, user_id, kind, file_path, import_id, skip_ai) values (${id}, ${user.id}, 'image', ${`${user.id}/${id}.png`}, ${link.importId}, true)`;
  else await on`insert into public.items (id, user_id, kind, user_note_sealed, capture_token_id, skip_ai) values (${id}, ${user.id}, 'note', ${SEALED_SHAPE}, ${link.tokenId!}, true)`;
  return id;
}

/** The claims of `user`'s own session, for a statement that runs as the database API runs theirs. */
async function claimsOf(user: TestUser): Promise<string> {
  const { data } = await user.client.auth.getSession();
  return Buffer.from(data.session!.access_token.split(".")[1], "base64url").toString();
}

type Held = { pid: number; done: Promise<string>; finish(): Promise<string> };

/** `run` in a transaction on `on`, held open after it until `finish()`, then committed. */
async function hold(on: postgres.Sql, run: (tx: postgres.TransactionSql) => Promise<unknown>): Promise<Held> {
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const { promise: pid, resolve: started, reject: failed } = Promise.withResolvers<number>();
  const done = on
    .begin(async (tx) => {
      const [{ pid: own }] = await tx`select pg_backend_pid() as pid`;
      await run(tx);
      started(own as number);
      await released;
      return "committed";
    })
    .catch((error: unknown) => (failed(error), `error:${codeOf(error)}`));
  return { pid: await pid, done, finish: () => (release(), done) };
}

/** `run` on `on`'s one connection: its process id, and its answer or its error's code. */
async function startOn(on: postgres.Sql, run: () => Promise<unknown>): Promise<{ pid: number; answer: Promise<string> }> {
  const [{ pid }] = await on`select pg_backend_pid() as pid`;
  return { pid: pid as number, answer: run().then(String, (error: unknown) => `error:${codeOf(error)}`) };
}

/** `write` in two transactions: the second starts when the first has written and not yet committed, and waits for it on an advisory lock. The second's answer, or its error's code, once the first has committed. */
async function secondOfTwo(what: string, write: (tx: postgres.TransactionSql) => Promise<unknown>): Promise<string> {
  const first = await hold(holder, write);
  const second = await startOn(other, () => other.begin(async (tx) => (await write(tx), "stored")));
  try {
    await blockedBy(sql, second.pid, first.pid, second.answer, { event: "advisory", what });
  } finally {
    expect(await first.finish()).toBe("committed");
  }
  return second.answer;
}

/** An account's deletion, as Settings and the owner's function run it. */
const deletion = (on: postgres.Sql, id: string) => async () => (await on`select private.delete_account_now(${id}::uuid) as answer`)[0].answer;

// ---------------------------------------------------------------------------
// Capture tokens (threat 60)
// ---------------------------------------------------------------------------

describe("revoked capture tokens", () => {
  /** `n` tokens of `user`'s, revoked a minute apart, the oldest first. */
  async function plantRevoked(user: { id: string }, n: number): Promise<string[]> {
    const rows = Array.from({ length: n }, (_, i) => ({ id: randomUUID(), user_id: user.id, token_hash: hash(), label: `old ${i}`, revoked_at: new Date(Date.now() - (n - i) * 60_000 - 3_600_000).toISOString() }));
    await sql`insert into public.capture_tokens ${sql(rows, "id", "user_id", "token_hash", "label", "revoked_at")}`;
    return rows.map((row) => row.id);
  }
  const issue = (user: SessionUser, label = "phone") => withJar(user.jar, () => createToken(user.id, label));
  const createDirectly = (user: { id: string }) => admin.rpc("create_capture_token", { p_user_id: user.id, p_token_hash: hash(), p_label: "phone" });

  it("made and revoked one after another in the app, 30 times: the new one and the 20 most recently revoked are left, and Settings lists them", async () => {
    await sql`delete from public.capture_tokens where user_id = ${a.id}`;
    const revoked: string[] = [];
    for (let i = 0; i < 30; i++) {
      const result = await issue(a);
      if (!result.ok) throw new Error(result.error);
      expect(await withJar(a.jar, () => revokeToken(a.id, result.id))).toEqual({ ok: true });
      revoked.push(result.id);
    }
    const last = await issue(a);
    if (!last.ok) throw new Error(last.error);
    const kept = [last.id, ...revoked.slice(-TOKENS_KEPT)].sort();
    expect((await idsOf("capture_tokens", a.id)).sort()).toEqual(kept);
    const listed = await withJar(a.jar, () => listTokens(a.id));
    expect(listed.ok && listed.tokens.map((token) => token.id).sort()).toEqual(kept);
  }, 60_000);

  it("made at the same moment while others are revoked straight through the database API, five times over: never more than 10 active and 20 revoked, and one more can be made after it", async () => {
    await plantRevoked(a, 60);
    for (let round = 0; round < 5; round++) {
      const active = (await sql`select id from public.capture_tokens where user_id = ${a.id} and revoked_at is null`).map((row) => row.id as string);
      const [created] = await Promise.all([
        Promise.all(Array.from({ length: 12 }, () => createDirectly(a))),
        ...active.map((id) => a.client.from("capture_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", id)),
      ]);
      // A create may meet a row another call holds, and then adds nothing.
      for (const { error } of created) expect([undefined, "55P03"]).toContain(codeOf(error));
      expect(await count("capture_tokens", a.id), `round ${round + 1}`).toBeLessThanOrEqual(ACTIVE_TOKENS + TOKENS_KEPT);
      // Every revoke may come after the creates, and all of these are then refused for the 10. None is left active for the next.
      await a.client.from("capture_tokens").update({ revoked_at: new Date().toISOString() }).is("revoked_at", null);
      expect((await createDirectly(a)).data, `round ${round + 1}`).toEqual(expect.any(String));
    }
  }, 60_000);

  it("keeps every active one, and an old one for as long as an item names it: the item still says which token saved it", async () => {
    const [unused, used, ...recent] = await plantRevoked(a, 2 + TOKENS_KEPT);
    const active = (await createDirectly(a)).data as string;
    // The create above took `unused` and `used` had nothing yet, so both are put back.
    await sql`delete from public.capture_tokens where id in (${unused}, ${used})`;
    await sql`insert into public.capture_tokens (id, user_id, token_hash, label, revoked_at) values
      (${unused}, ${a.id}, ${hash()}, 'unused', now() - interval '9 days'), (${used}, ${a.id}, ${hash()}, 'used', now() - interval '10 days')`;
    const item = await itemNaming(sql, a, { tokenId: used });

    const next = (await createDirectly(a)).data as string;
    expect((await idsOf("capture_tokens", a.id)).sort()).toEqual([active, next, used, ...recent].sort());
    expect((await a.client.from("items").select("capture_token_id").eq("id", item).single()).data).toEqual({ capture_token_id: used });

    // Its last item gone, the next create takes it.
    await sql`delete from public.items where id = ${item}`;
    const last = (await createDirectly(a)).data as string;
    expect((await idsOf("capture_tokens", a.id)).sort()).toEqual([active, next, last, ...recent].sort());
  });

  it("a token that saves today still names itself on the item, and one refused at 10 active removes nothing", async () => {
    await plantRevoked(a, 25);
    await sql`insert into public.capture_tokens ${sql(Array.from({ length: ACTIVE_TOKENS - 1 }, () => ({ user_id: a.id, token_hash: hash(), label: "active" })))}`;
    const token = hash();
    // The tenth active one: past it nothing is made, so nothing is removed.
    await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${a.id}, ${token}, 'tenth')`;
    expect(await issue(a)).toEqual({ ok: false, error: "too_many_tokens" });
    expect(await count("capture_tokens", a.id)).toBe(25 + ACTIVE_TOKENS);
    const saved = await admin.rpc("capture_with_token", tokenSaveArgs(token));
    expect(saved.data).toBe("created");
    // Room again once one is revoked, as before.
    const [{ id }] = await sql`select id from public.capture_tokens where user_id = ${a.id} and revoked_at is null and token_hash <> ${token} limit 1`;
    expect(await withJar(a.jar, () => revokeToken(a.id, id as string))).toEqual({ ok: true });
    expect(await issue(a)).toMatchObject({ ok: true });
    expect(await count("capture_tokens", a.id)).toBe(ACTIVE_TOKENS + TOKENS_KEPT);
  });

  it("removes only the account's own: B's 40 revoked tokens stay as A makes one, and A's as B makes one", async () => {
    const theirs = await plantRevoked(b, 40);
    const mine = await plantRevoked(a, 40);
    expect((await createDirectly(a)).error).toBeNull();
    expect((await idsOf("capture_tokens", b.id)).sort()).toEqual([...theirs].sort());
    expect(await count("capture_tokens", a.id)).toBe(1 + TOKENS_KEPT);
    expect((await createDirectly(b)).error).toBeNull();
    expect(await count("capture_tokens", b.id)).toBe(1 + TOKENS_KEPT);
    expect((await idsOf("capture_tokens", a.id)).filter((id) => mine.includes(id))).toHaveLength(TOKENS_KEPT);
  });

  it("while something else holds an old one, a create fails at once and adds nothing; afterwards it works", async () => {
    const [oldest] = await plantRevoked(a, 1 + TOKENS_KEPT);
    const held = await hold(holder, (tx) => tx`select 1 from public.capture_tokens where id = ${oldest} for update`);
    try {
      expect(codeOf((await createDirectly(a)).error)).toBe("55P03");
      expect(await issue(a)).toEqual({ ok: false, error: "failed" });
      expect(await count("capture_tokens", a.id)).toBe(1 + TOKENS_KEPT);
    } finally {
      await held.finish();
    }
    expect(await issue(a)).toMatchObject({ ok: true });
    expect(await idsOf("capture_tokens", a.id)).not.toContain(oldest);
  });

  it("an item that comes to name an old token between the create's read and its lock keeps the token and its name", async () => {
    const [oldest] = await plantRevoked(a, 1 + TOKENS_KEPT);
    // The function as it is, with a stop before the lock, on this one transaction, which is rolled back.
    const KEY = 395_001;
    const rolledBack = new Error("roll back");
    await holder`select pg_advisory_lock(${KEY})`;
    const [{ pid }] = await other`select pg_backend_pid() as pid`;
    const run = other
      .begin(async (tx) => {
        const [{ def }] = await tx`select pg_get_functiondef('public.create_capture_token(uuid, text, text)'::regprocedure) as def`;
        const marker = "select pg_catalog.array_agg(l.id) into v_locked";
        expect((def as string).split(marker)).toHaveLength(2);
        await tx.unsafe((def as string).replace(marker, `perform pg_catalog.pg_advisory_xact_lock(${KEY});\n  ${marker}`));
        await tx`select public.create_capture_token(${a.id}::uuid, ${hash()}, 'phone')`;
        const rows = await tx`select id from public.capture_tokens where id = ${oldest}`;
        const items = await tx`select capture_token_id from public.items where user_id = ${a.id} and capture_token_id is not null`;
        throw Object.assign(rolledBack, { rows: rows.length, names: items.map((row) => row.capture_token_id) });
      })
      .catch((error: unknown) => error);
    try {
      const [{ pid: holding }] = await holder`select pg_backend_pid() as pid`;
      await blockedBy(sql, pid as number, holding as number, run, { event: "advisory", what: "the create" });
      await itemNaming(sql, a, { tokenId: oldest });
    } finally {
      await holder`select pg_advisory_unlock(${KEY})`;
    }
    expect(await run).toBe(rolledBack);
    expect(rolledBack).toMatchObject({ rows: 1, names: [oldest] });
  });
});

// ---------------------------------------------------------------------------
// Import records (threat 205)
// ---------------------------------------------------------------------------

describe("import records", () => {
  const plantImports = async (user: { id: string }, n: number, age = "1 hour"): Promise<string[]> =>
    (await sql`insert into public.imports (user_id, skip_ai, created_at) select ${user.id}::uuid, true, now() - ${age}::interval from generate_series(1, ${n}) returning id`).map((row) => row.id as string);
  /** Straight to the database API with the account's own session. */
  const startDirectly = (user: TestUser, n = 1) => user.client.from("imports").insert(Array.from({ length: n }, () => ({ id: randomUUID(), skip_ai: true })));
  const startInApp = (user: SessionUser, id: string = randomUUID()) =>
    withJar(user.jar, () =>
      createImportRoute(
        new Request("http://localhost:3000/api/imports", { method: "POST", headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": user.id }, body: JSON.stringify({ id, skipAi: true }) }),
      ),
    );

  it("one at a time: the hundredth starts, and the next is refused, in the app and through the database API", async () => {
    await plantImports(a, IMPORTS - 1);
    expect((await startInApp(a)).status).toBe(201);
    const refused = await startInApp(a);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "import_limit", message: expect.any(String) });
    const direct = await startDirectly(a);
    expect(direct.error).toMatchObject({ code: "TI006", message: "too many imports started", details: String(IMPORTS) });
    expect(await count("imports", a.id)).toBe(IMPORTS);
  });

  it("many in one request: refused whole past the bound, and exactly a hundred fit", async () => {
    expect(codeOf((await startDirectly(a, 3000)).error)).toBe("TI006");
    expect(await count("imports", a.id)).toBe(0);
    expect((await startDirectly(a, IMPORTS)).error).toBeNull();
    expect(await count("imports", a.id)).toBe(IMPORTS);
  });

  it("at the same moment: room for five and twelve sent, one or three in a request, never leaves more than a hundred", async () => {
    await plantImports(a, IMPORTS - 5);
    const single = await Promise.all(Array.from({ length: 12 }, () => startDirectly(a)));
    expect(single.filter(({ error }) => error === null)).toHaveLength(5);
    expect(await count("imports", a.id)).toBe(IMPORTS);

    await sql`delete from public.imports where user_id = ${a.id}`;
    await plantImports(a, IMPORTS - 5);
    const threes = await Promise.all(Array.from({ length: 12 }, () => startDirectly(a, 3)));
    expect(threes.filter(({ error }) => error === null)).toHaveLength(1);
    expect(await count("imports", a.id)).toBe(IMPORTS - 2);
  });

  it("one that starts while another is on its way waits for it, and is refused when that one was the hundredth", async () => {
    await plantImports(a, IMPORTS - 1);
    const claims = await claimsOf(a);
    const second = await secondOfTwo("the second import", async (tx) => {
      await tx`select set_config('request.jwt.claims', ${claims}, true)`;
      await tx`set local role authenticated`;
      await tx`insert into public.imports (id, skip_ai) values (${randomUUID()}, true)`;
    });
    expect(second).toBe("error:TI006");
    expect(await count("imports", a.id)).toBe(IMPORTS);
  });

  it("a hundred without an item don't count the ones an item names, however old, and one 7 days old stays", async () => {
    const [named] = await plantImports(a, 1, "400 days");
    const item = await itemNaming(sql, a, { importId: named });
    const old = await plantImports(a, 30, "8 days 1 minute");
    const week = await plantImports(a, IMPORTS - 1, "7 days 23 hours");
    // The 30 old ones go as the next starts, which makes a hundred. One more doesn't fit.
    expect((await startInApp(a)).status).toBe(201);
    const left = await idsOf("imports", a.id);
    expect(left).toHaveLength(1 + IMPORTS);
    expect(left).toEqual(expect.arrayContaining([named, ...week]));
    expect(left.filter((id) => old.includes(id))).toEqual([]);
    expect((await a.client.from("items").select("import_id").eq("id", item).single()).data).toEqual({ import_id: named });
    expect((await startInApp(a)).status).toBe(429);
  });

  it("a repeat of an import that is there still answers as before at the bound, and adds nothing", async () => {
    const [first] = await plantImports(a, IMPORTS);
    const repeat = await startInApp(a, first);
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ id: first, skipAi: true });
    // Another account's id is refused like a new one, so the answer says nothing of it.
    const [theirs] = await plantImports(b, 1);
    expect((await startInApp(a, theirs)).status).toBe(429);
    expect(await count("imports", a.id)).toBe(IMPORTS);
  });

  it("counts and removes only the account's own: B at the bound, with old ones too, changes nothing for A, and A nothing of B's", async () => {
    const theirs = [...(await plantImports(b, IMPORTS)), ...(await plantImports(b, 10, "20 days"))];
    expect((await startInApp(a)).status).toBe(201);
    expect((await startDirectly(a, IMPORTS - 1)).error).toBeNull();
    expect((await idsOf("imports", b.id)).sort()).toEqual(theirs.sort());
    expect(codeOf((await startDirectly(b)).error)).toBe("TI006");
    expect(await count("imports", a.id)).toBe(IMPORTS);
  });

  it("holds the database API's calls only: the owner's own inserts, as a restore's, pass", async () => {
    await plantImports(a, IMPORTS + 200);
    expect(await count("imports", a.id)).toBe(IMPORTS + 200);
    // What is there already is never removed for being too much, and nothing more is added.
    expect((await startInApp(a)).status).toBe(429);
    expect(await count("imports", a.id)).toBe(IMPORTS + 200);
  });

  it("a save into an old import that isn't finished keeps the import, and its item keeps the name", async () => {
    const [old] = await plantImports(a, 1, "20 days");
    let item = "";
    const saving = await hold(holder, async (tx) => (item = await itemNaming(tx, a, { importId: old })));
    try {
      expect((await startInApp(a)).status).toBe(201);
    } finally {
      expect(await saving.finish()).toBe("committed");
    }
    expect(await idsOf("imports", a.id)).toContain(old);
    expect((await a.client.from("items").select("import_id").eq("id", item).single()).data).toEqual({ import_id: old });
  });

  it("a save that finishes between the read of the old imports and their lock keeps its import too", async () => {
    const [old] = await plantImports(a, 1, "20 days");
    const KEY = 395_002;
    const claims = await claimsOf(a);
    const rolledBack = new Error("roll back");
    await holder`select pg_advisory_lock(${KEY})`;
    const [{ pid }] = await other`select pg_backend_pid() as pid`;
    const run = other
      .begin(async (tx) => {
        const [{ def }] = await tx`select pg_get_functiondef('private.imports_before_insert()'::regprocedure) as def`;
        const marker = "and m.created_at < pg_catalog.now() - c_unnamed_age";
        expect((def as string).split(marker)).toHaveLength(2);
        // Waits inside the statement, after it has fixed what it sees.
        await tx.unsafe((def as string).replace(marker, `${marker} and (select pg_catalog.pg_advisory_xact_lock(${KEY})::text) is not null`));
        await tx`select set_config('request.jwt.claims', ${claims}, true)`;
        await tx`set local role authenticated`;
        await tx`insert into public.imports (id, skip_ai) values (${randomUUID()}, true)`;
        await tx`reset role`;
        const rows = await tx`select id from public.imports where id = ${old}`;
        const items = await tx`select import_id from public.items where user_id = ${a.id} and import_id is not null`;
        throw Object.assign(rolledBack, { rows: rows.length, names: items.map((row) => row.import_id) });
      })
      .catch((error: unknown) => error);
    try {
      const [{ pid: holding }] = await holder`select pg_backend_pid() as pid`;
      await blockedBy(sql, pid as number, holding as number, run, { event: "advisory", what: "the import" });
      await itemNaming(sql, a, { importId: old });
    } finally {
      await holder`select pg_advisory_unlock(${KEY})`;
    }
    expect(await run).toBe(rolledBack);
    expect(rolledBack).toMatchObject({ rows: 1, names: [old] });
  });
});

// ---------------------------------------------------------------------------
// Files, and the details sent with one (threat 206)
// ---------------------------------------------------------------------------

const filesOf = async (id: string) => Number((await sql`select private.folder_files(${id}::uuid, null) as n`)[0].n);
const stored = async (name: string) => (await sql`select 1 from storage.objects where bucket_id = 'items' and name = ${name}`).length === 1;

/** Plants files of one byte each until the account holds `total`. */
async function standAtFiles(user: { id: string }, total: number) {
  const missing = total - (await filesOf(user.id));
  await sql`insert into storage.objects (bucket_id, name, metadata)
            select 'items', ${user.id} || '/planted-' || gen_random_uuid()::text || '.webp', ${sql.json({ size: 1, mimetype: SEALED_LABEL })} from generate_series(1, ${missing})`;
  expect(await filesOf(user.id)).toBe(total);
}

/** The local gateway answers a request on a connection that storage closed after a refusal with 502; one more try is a new connection. */
async function once502<T extends { error: unknown }>(call: () => Promise<T>): Promise<T> {
  const first = await call();
  return String((first.error as { statusCode?: unknown } | null)?.statusCode) === "502" ? call() : first;
}

/** Straight to storage with the account's own session, without the app. */
async function sendFile(user: TestUser, { size = 1, name = `${user.id}/${randomUUID()}.png`, ...options }: { size?: number; name?: string; metadata?: Record<string, unknown>; cacheControl?: string } = {}) {
  const { error } = await once502(() => user.client.storage.from("items").upload(name, new Blob([new Uint8Array(size).fill(7)], { type: SEALED_LABEL }), { contentType: SEALED_LABEL, ...options }));
  return { name, error };
}

/** Storage's answer to the trigger's refusal: a database error naming the code. */
const refusedWith = (error: unknown, code: string) => expect(String((error as { message?: unknown } | null)?.message)).toContain(code);

describe("the number of files", () => {
  it("is two for each item the account may hold, and 200 more", async () => {
    const [{ items_max }] = await sql`select items_max from private.account_limits()`;
    expect(Number(items_max) * 2 + 200).toBe(FILES);
  });

  // USE-416: how many files the account has, and the space they use, are read
  // from its own folder alone, whatever Postgres's figures say of the table at
  // that moment. Each state is made on a new copy of storage's table with its
  // indexes: 4,000 files of other accounts and 7 of this one, with the figures
  // taken before, or never, or after.
  type Probe = { others: (n: number, bucket?: string) => Promise<unknown>; own: (n: number) => Promise<unknown>; empty: () => Promise<unknown>; figures: () => Promise<unknown>; fill: () => Promise<unknown> };
  const FIGURES: Record<string, (probe: Probe) => Promise<unknown>> = {
    "nothing yet": ({ fill }) => fill(),
    "no rows": async ({ others, empty, figures, fill }) => [await others(300), await empty(), await figures(), await fill()],
    "one file": async ({ others, figures, fill }) => [await others(1), await figures(), await fill()],
    "only another bucket's files": async ({ others, figures, empty, fill }) => [await others(300, "other"), await figures(), await empty(), await fill()],
    "mostly another bucket's files": async ({ others, figures, fill }) => [await others(5000, "other"), await others(1), await figures(), await fill()],
    "the account's full folder, emptied since": async ({ own, figures, empty, fill }) => [await own(FILES), await figures(), await empty(), await fill()],
    "what is there now": async ({ fill, figures }) => [await fill(), await figures()],
  };

  describe.each(["folder_bytes", "folder_files"])("private.%s reads only the account's own folder", (name) => {
    it.each(Object.entries(FIGURES))("when the figures say: %s", async (_state, make) => {
      // The function's own query and settings, taken from the catalog so this
      // cannot drift from them.
      const [{ source, config }] = await sql<{ source: string; config: string[] }[]>`select prosrc as source, proconfig::text[] as config from pg_proc where oid = ${`private.${name}(uuid, text)`}::regprocedure`;
      expect(source.match(/storage\.objects/g)).toHaveLength(1);
      const query = source.replace("storage.objects", "pg_temp.files_probe");
      const prepared = `folder_probe_${randomUUID().replaceAll("-", "")}`;
      class RolledBack {
        constructor(readonly plans: Record<string, string>) {}
      }
      const outcome = await sql
        .begin(async (tx) => {
          await tx`create temporary table files_probe (like storage.objects including defaults including indexes) on commit drop`;
          const others = (n: number, bucket = "items") => tx`insert into files_probe (bucket_id, name) select ${bucket}, gen_random_uuid()::text || '/' || gen_random_uuid()::text || '.png' from generate_series(1, ${n})`;
          const own = (n: number) => tx`insert into files_probe (bucket_id, name) select 'items', ${a.id} || '/' || gen_random_uuid()::text || '.png' from generate_series(1, ${n})`;
          await make({ others, own, empty: () => tx`delete from files_probe`, figures: () => tx`analyze files_probe`, fill: async () => [await others(4000), await own(7)] });
          for (const setting of config.filter((one) => !one.startsWith("search_path="))) await tx`select set_config(${setting.split("=")[0]}, ${setting.split("=")[1]}, true)`;
          const planOf = async (statement: string) => (await tx.unsafe(`explain (analyze, costs off, timing off, summary off) ${statement}`)).map((row) => row["QUERY PLAN"] as string).join("\n");
          // Postgres 17 plans the function before it knows whose folder it is,
          // and Postgres 18 with the account's id. Both have to be right.
          await tx`set local plan_cache_mode = force_generic_plan`;
          await tx.unsafe(`prepare ${prepared}(uuid, text) as ${query.replaceAll("p_user_id", "$1").replaceAll("p_except", "$2")}`);
          const without = await planOf(`execute ${prepared}('${a.id}', null)`);
          await tx.unsafe(`deallocate ${prepared}`);
          throw new RolledBack({ "planned without the id": without, "planned with the id": await planOf(query.replaceAll("p_user_id", `'${a.id}'::uuid`).replaceAll("p_except", "null::text")) });
        })
        .catch((error: unknown) => error);
      expect(outcome).toBeInstanceOf(RolledBack);
      for (const [how, plan] of Object.entries((outcome as RolledBack).plans)) {
        // The folder's bounds are the index's own condition, its seven files
        // are found, and no other account's file is read and thrown away.
        expect(plan, how).toMatch(/Index Cond: .*name\S* >= .*name\S* < /);
        expect(plan, how).toMatch(/Scan .*\(actual rows=7(\.0+)? loops=1\)/);
        expect(plan, how).not.toMatch(/Seq Scan|Rows Removed by/);
      }
    });
  });

  it("one at a time: the last one fits, and the next is refused and not kept, with a byte or with none, by the session and by the service key", async () => {
    await standAtFiles(a, FILES - 1);
    expect((await sendFile(a)).error).toBeNull();
    for (const size of [1, 0]) {
      const over = await sendFile(a, { size });
      refusedWith(over.error, "TS003");
      expect(await stored(over.name)).toBe(false);
    }
    const byKey = await once502(() => admin.storage.from("items").upload(`${a.id}/${randomUUID()}.png`, Buffer.from([7]), { contentType: SEALED_LABEL }));
    refusedWith(byKey.error, "TS003");
    expect(await filesOf(a.id)).toBe(FILES);
  });

  it.each([
    ["of one byte", 1],
    ["with nothing in them", 0],
  ])("at the same moment: room for three and twelve sent %s, exactly three kept, twice over", async (_name, size) => {
    for (let round = 0; round < 2; round++) {
      await standAtFiles(a, FILES - 3);
      const results = await Promise.all(Array.from({ length: 12 }, () => sendFile(a, { size })));
      const kept = results.filter(({ error }) => error === null).map(({ name }) => name);
      expect(kept, `round ${round + 1}`).toHaveLength(3);
      expect(await filesOf(a.id)).toBe(FILES);
      expect((await admin.storage.from("items").remove(kept)).error).toBeNull();
    }
  });

  it.each([
    ["with a byte in it", 1],
    ["with nothing in it", 0],
  ])("one %s that is sent while another is on its way waits for it, and is refused when that one was the last to fit", async (_name, size) => {
    await standAtFiles(a, FILES - 1);
    const second = await secondOfTwo(
      "the second file",
      (tx) => tx`insert into storage.objects (bucket_id, name, metadata) values ('items', ${`${a.id}/planted-${randomUUID()}.webp`}, ${sql.json({ size, mimetype: SEALED_LABEL })})`,
    );
    expect(second).toBe("error:TS003");
    expect(await filesOf(a.id)).toBe(FILES);
  });

  it("the app shows an upload past it as a failed save, and stores nothing", async () => {
    await standAtFiles(a, FILES);
    const id = randomUUID();
    const response = await withJar(a.jar, () =>
      uploadRoute(new Request(`http://localhost:3000/api/capture/upload?id=${id}`, { method: "POST", headers: { ...PAGE_HEADERS, "content-type": "image/png", "x-tuckaway-account": a.id }, body: new Uint8Array(PNG) })),
    );
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await response.text()).not.toMatch(/TS003|too many files/);
    expect(await stored(`${a.id}/${id}.png`)).toBe(false);
  });

  it("at the bound a file can still be replaced under its own name and moved within the folder, and removing one makes room", async () => {
    const { name, error } = await sendFile(a, { size: 40 });
    expect(error).toBeNull();
    await standAtFiles(a, FILES);
    expect((await once502(() => admin.storage.from("items").update(name, Buffer.alloc(41, 8), { contentType: SEALED_LABEL }))).error).toBeNull();
    const moved = `${a.id}/${randomUUID()}.png`;
    expect((await admin.storage.from("items").move(name, moved)).error).toBeNull();
    expect(await filesOf(a.id)).toBe(FILES);
    expect((await admin.storage.from("items").remove([moved])).error).toBeNull();
    expect((await sendFile(a)).error).toBeNull();
    refusedWith((await sendFile(a)).error, "TS003");
  });

  it("a second file for an item id at the bound is still answered as one that is there", async () => {
    const id = randomUUID();
    expect((await sendFile(a, { name: `${a.id}/${id}.png` })).error).toBeNull();
    await standAtFiles(a, FILES);
    const second = await sendFile(a, { name: `${a.id}/${id}.jpg` });
    expect(second.error).toMatchObject({ message: "The resource already exists" });
  });

  it("counts only the account's own: B at the bound changes nothing for A", async () => {
    await standAtFiles(b, FILES);
    expect((await sendFile(a)).error).toBeNull();
    refusedWith((await sendFile(b)).error, "TS003");
    expect(await filesOf(b.id)).toBe(FILES);
  });

  it("a row with no metadata, which storage never writes, is held to it too", async () => {
    await standAtFiles(a, FILES);
    const refused = await sql`insert into storage.objects (bucket_id, name) values ('items', ${`${a.id}/planted-bare.webp`})`.catch((error: unknown) => error);
    expect(codeOf(refused)).toBe("TS003");
  });
});

describe("the details sent with a file", () => {
  it.each([
    ["details of the sender's own, 1 KB past it", { metadata: { x: "a".repeat(FILE_DETAILS + 1024) } }],
    ["details of the sender's own, 500 KB", { metadata: { x: "a".repeat(500 * 1024) } }],
    ["mostly a cache time of 3,000 digits", { cacheControl: "1".repeat(3000), metadata: { x: "a".repeat(1200) } }],
    ["the two together", { cacheControl: "1".repeat(2200), metadata: { x: "a".repeat(2200) } }],
  ])("refuses %s, and keeps nothing", async (_name, options) => {
    const { name, error } = await sendFile(a, options);
    refusedWith(error, "TS003");
    expect(await stored(name)).toBe(false);
  });

  it("takes a file with small details, and the app's own files have none", async () => {
    const { name, error } = await sendFile(a, { metadata: { x: "a".repeat(1024) } });
    expect(error).toBeNull();
    const [row] = await sql`select octet_length(metadata::text) as own, user_metadata from storage.objects where bucket_id = 'items' and name = ${name}`;
    // Storage's own part is far from the bound.
    expect(Number(row.own)).toBeLessThan(1024);
    expect(row.user_metadata).toMatchObject({ x: "a".repeat(1024) });
    const [mine] = await sql`select octet_length(metadata::text) + coalesce(octet_length(user_metadata::text), 0) as all from storage.objects where bucket_id = 'items' and name = ${a.filePath}`;
    expect(Number(mine.all)).toBeLessThan(1024);
  });

  it("refuses at the same moment and past it alike: ten at once keep nothing", async () => {
    const before = await filesOf(a.id);
    const results = await Promise.all(Array.from({ length: 10 }, () => sendFile(a, { metadata: { x: "a".repeat(FILE_DETAILS + 1) } })));
    for (const { error } of results) refusedWith(error, "TS003");
    expect(await filesOf(a.id)).toBe(before);
  });

  it("lets a row that held more before be written as long as it doesn't grow", async () => {
    const name = `${a.id}/planted-large.webp`;
    const large = { x: "a".repeat(20_000) };
    await sql.begin(async (tx) => {
      // As a file stored before the rule: no trigger runs.
      await tx`set local session_replication_role = replica`;
      await tx`insert into storage.objects (bucket_id, name, metadata, user_metadata) values ('items', ${name}, ${tx.json({ size: 5, mimetype: SEALED_LABEL })}, ${tx.json(large)})`;
    });
    const set = (value: Record<string, string>) => sql`update storage.objects set user_metadata = ${sql.json(value)} where bucket_id = 'items' and name = ${name}`.then(() => null, codeOf);
    expect(await sql`update storage.objects set metadata = ${sql.json({ size: 5, mimetype: SEALED_LABEL })} where bucket_id = 'items' and name = ${name}`.then(() => null, codeOf)).toBeNull();
    expect(await set({ x: "a".repeat(20_001) })).toBe("TS003");
    expect(await set({ x: "a".repeat(19_000) })).toBeNull();
    expect(await set({})).toBeNull();
    expect(await set({ x: "a".repeat(FILE_DETAILS) })).toBe("TS003");
  });
});

// ---------------------------------------------------------------------------
// The account's own details, session renewals and code checks (threat 294)
// ---------------------------------------------------------------------------

describe("the details an account keeps about itself in the sign-in service", () => {
  const detailsOf = async (id: string) => (await sql`select raw_user_meta_data as details, octet_length(raw_user_meta_data::text) as size from auth.users where id = ${id}`)[0] as { details: Record<string, unknown>; size: number };

  /** An account of its own: what it keeps can't be taken back through the service. */
  async function person(name: string): Promise<TestUser & { email: string }> {
    const user = await createUserWithData(name);
    made.push(user);
    await parkQueuedJobs(user);
    const [{ email }] = await sql`select email from auth.users where id = ${user.id}`;
    return { ...user, email: email as string };
  }

  it("one at a time: small ones are kept, and one that would pass 16 KB is refused and changes nothing", async () => {
    const user = await person("details-one");
    for (const key of ["one", "two", "three"]) expect((await user.client.auth.updateUser({ data: { [key]: "a".repeat(5000) } })).error).toBeNull();
    const before = await detailsOf(user.id);
    expect(before.size).toBeGreaterThan(15_000);
    const refused = await user.client.auth.updateUser({ data: { four: "a".repeat(5000) } });
    expect(refused.error?.status).toBe(500);
    expect(JSON.stringify(refused.error)).not.toContain("aaaa");
    expect(await detailsOf(user.id)).toEqual(before);
    expect((await user.client.auth.updateUser({ data: { large: "a".repeat(900_000) } })).error?.status).toBe(500);
    expect(await detailsOf(user.id)).toEqual(before);
  });

  it("at the same moment: ten of 5 KB each never leave more than 16 KB", async () => {
    const user = await person("details-ten");
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => user.client.auth.updateUser({ data: { [`k${i}`]: "a".repeat(5000) } })));
    expect(results.some(({ error }) => error === null)).toBe(true);
    expect((await detailsOf(user.id)).size).toBeLessThanOrEqual(ACCOUNT_DETAILS);
  });

  it.each([
    ["at the bound", ACCOUNT_DETAILS],
    ["over it since before the rule", 60_000],
  ])("an account %s signs in, renews its session, and can make them smaller but not larger", async (_name, size) => {
    const user = await person("details-large");
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      const own = (await tx`select octet_length((raw_user_meta_data || '{"x": ""}'::jsonb)::text) as n from auth.users where id = ${user.id}`)[0].n as number;
      await tx`update auth.users set raw_user_meta_data = raw_user_meta_data || jsonb_build_object('x', repeat('a', ${size - own})) where id = ${user.id}`;
    });
    expect((await detailsOf(user.id)).size).toBe(size);
    const again = await signInWithCode(user.email);
    expect((await again.auth.refreshSession()).error).toBeNull();
    // With the session from before: a new one's token carries the details, and a request with that much in its header is refused on the way.
    expect((await user.client.auth.updateUser({ data: { y: "a" } })).error?.status).toBe(500);
    expect((await detailsOf(user.id)).size).toBe(size);
    // A little smaller first, which is stored also while it is still over 16 KB.
    expect((await user.client.auth.updateUser({ data: { x: "a".repeat(size - 2000) } })).error).toBeNull();
    expect((await detailsOf(user.id)).size).toBeLessThan(size);
    expect((await user.client.auth.updateUser({ data: { x: "a" } })).error).toBeNull();
    expect((await user.client.auth.updateUser({ data: { y: "a" } })).error).toBeNull();
    expect((await detailsOf(user.id)).details).toMatchObject({ x: "a", y: "a" });
    expect((await user.client.auth.refreshSession()).error).toBeNull();
  });
});

describe("the scheduled run's clean-up of session renewals, code checks, unfinished sign-ins and browser names", () => {
  const HUGE = 9_000_000_000_000_000;
  /** What the 15-minute run calls, with limits nothing here can reach. */
  const run = (on: postgres.Sql | postgres.TransactionSql = sql) => on`select closed from public.check_capacity(80, ${HUGE}::bigint, ${HUGE}::bigint, ${HUGE}::bigint, 25)`;
  const recordsOf = async (sessionId: string) => (await sql`select id::text, revoked, token from auth.refresh_tokens t where session_id = ${sessionId} order by t.id`).map((row) => ({ ...row })) as { id: string; revoked: boolean; token: string }[];
  const sessionOf = async (client: TestUser["client"]) => JSON.parse(Buffer.from((await client.auth.getSession()).data.session!.access_token.split(".")[1], "base64url").toString()).session_id as string;
  const again = async (user: TestUser) => signInWithCode((await sql`select email from auth.users where id = ${user.id}`)[0].email as string);
  /** The records as if they had been replaced, or for one in use made, `age` ago. */
  const age = (ids: string[], by: string) => sql`update auth.refresh_tokens set updated_at = now() - ${by}::interval, created_at = now() - ${by}::interval where id = any (${ids}::bigint[])`;
  /** Sign-ins that were started and not finished, one for each of `hours` ago, naming the account or none. */
  const unfinished = (userId: string | null, ...hours: number[]) => sql`
    insert into auth.flow_state (id, user_id, provider_type, authentication_method, auth_code, code_challenge_method, code_challenge, created_at, updated_at)
    select gen_random_uuid(), ${userId}::uuid, 'email', 'magiclink', gen_random_uuid()::text, 's256', 'bounds-' || gen_random_uuid()::text, now() - make_interval(hours => h), now() - make_interval(hours => h) from unnest(${hours}::int[]) h`;
  /** The hours of those that are left, for each account they name. */
  const unfinishedLeft = async () =>
    (await sql`select user_id, round(extract(epoch from now() - created_at) / 3600)::int as hours from auth.flow_state where starts_with(code_challenge, 'bounds-') order by user_id nulls first, hours`).map((row) => [row.user_id, row.hours]);
  /** One session as it is stored: `version` changes with every write to its row. */
  const storedSession = async (id: string) => ({ ...(await sql`select user_agent as "browser", xmin::text || '/' || ctid::text as "version" from auth.sessions where id = ${id}`)[0] }) as { browser: string; version: string };
  const nameBrowser = (id: string, name: string) => sql`update auth.sessions set user_agent = ${name} where id = ${id}`;
  const renewWith = (token: string) => createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } }).auth.refreshSession({ refresh_token: token });

  it("after 30 renewals, those replaced over a day ago go, and one replaced 23 hours ago still ends the session when it is used again", async () => {
    const [mine, second] = [await again(a), await again(a)];
    const [session, other, theirs] = [await sessionOf(mine), await sessionOf(second), await sessionOf(b.client)];
    for (let i = 0; i < 30; i++) expect((await mine.auth.refreshSession()).error).toBeNull();
    for (let i = 0; i < 3; i++) for (const client of [second, b.client]) expect((await client.auth.refreshSession()).error).toBeNull();
    const records = await recordsOf(session);
    expect(records).toHaveLength(31);
    expect(records.filter((row) => row.revoked)).toHaveLength(30);
    await age(records.slice(0, 10).map((row) => row.id), "25 hours");
    await age(records.slice(10, 30).map((row) => row.id), "23 hours");
    const [before, beforeB] = [await recordsOf(other), await recordsOf(theirs)];

    expect(await run()).toHaveLength(1);
    expect(await recordsOf(session)).toEqual(records.slice(10));
    // Another session of the account, and another account, keep theirs.
    expect(await recordsOf(other)).toEqual(before);
    expect(await recordsOf(theirs)).toEqual(beforeB);

    // As a stolen session is found out: the device's older record ends both.
    const stolen = await renewWith(records[10].token);
    expect(stolen.error?.code).toBe("refresh_token_already_used");
    const ended = await recordsOf(session);
    expect(ended.filter((row) => !row.revoked)).toEqual([]);
    // The service takes a replaced record again for 10 seconds, so these are made older.
    await age(ended.slice(-1).map((row) => row.id), "1 minute");
    expect((await mine.auth.refreshSession()).error).not.toBeNull();
    expect((await second.auth.refreshSession()).error).toBeNull();
  }, 60_000);

  it("takes each session's old ones for its own alone: a session with one replaced record keeps it, whatever another one holds", async () => {
    const [mine, theirs] = [await again(a), await again(b)];
    const [session, other] = [await sessionOf(mine), await sessionOf(theirs)];
    for (let i = 0; i < 4; i++) expect((await mine.auth.refreshSession()).error).toBeNull();
    expect((await theirs.auth.refreshSession()).error).toBeNull();
    for (const id of [session, other]) await age((await recordsOf(id)).map((row) => row.id), "40 days");
    const [before, beforeB] = [await recordsOf(session), await recordsOf(other)];
    await run();
    // The newest replaced one and the one in use, however old.
    expect(await recordsOf(session)).toEqual(before.slice(-2));
    expect(await recordsOf(other)).toEqual(beforeB);
    for (const client of [mine, theirs]) expect((await client.auth.refreshSession()).error).toBeNull();
  });

  it("a device whose last answer was lost 3 days ago still renews, and stays signed in", async () => {
    const client = await again(a);
    const session = await sessionOf(client);
    for (let i = 0; i < 5; i++) expect((await client.auth.refreshSession()).error).toBeNull();
    const held = (await client.auth.getSession()).data.session!.refresh_token;
    // The answer to this one never reached the device.
    expect((await renewWith(held)).error).toBeNull();
    await age((await recordsOf(session)).map((row) => row.id), "3 days");
    await run();
    expect((await recordsOf(session)).map((row) => row.revoked)).toEqual([true, false]);
    const back = await renewWith(held);
    expect(back.error).toBeNull();
    expect((await renewWith(back.data.session!.refresh_token)).error).toBeNull();
  });

  it("two replaced records sent in turn, 60 times, leave records that nothing uses: after a day the 20 newest of them stay, and the session still renews", async () => {
    const [client, second] = [await again(a), await again(a)];
    const [session, other] = [await sessionOf(client), await sessionOf(second)];
    const zero = (await client.auth.getSession()).data.session!.refresh_token;
    for (let i = 0; i < 2; i++) expect((await client.auth.refreshSession()).error).toBeNull();
    const [first, one, two] = await recordsOf(session);
    expect([first.token, first.revoked, one.revoked, two.revoked]).toEqual([zero, true, true, false]);
    // The service takes a replaced record again for 10 seconds. A minute more, so a slow computer changes nothing.
    await age([first.id, one.id], "-1 minute");
    for (let i = 0; i < 60; i++) expect((await renewWith([first, one][i % 2].token)).error, `renewal ${i + 1}`).toBeNull();
    const unused = (await recordsOf(session)).filter((row) => !row.revoked);
    expect(unused.length).toBeGreaterThan(40);

    await age([first.id, one.id, ...unused.slice(10).map((row) => row.id)], "25 hours");
    await age(unused.slice(0, 10).map((row) => row.id), "23 hours");
    await age((await recordsOf(other)).map((row) => row.id), "40 days");
    const before = await recordsOf(other);
    await run();
    // The newest replaced one, the ten not a day old, and the 20 newest.
    expect((await recordsOf(session)).map((row) => row.id)).toEqual([one, ...unused.slice(0, 10), ...unused.slice(-20)].map((row) => row.id));
    // Another session's one record in use stays, whatever this one holds.
    expect(await recordsOf(other)).toEqual(before);
    await age(unused.slice(0, 10).map((row) => row.id), "25 hours");
    await run();
    expect((await recordsOf(session)).map((row) => row.id)).toEqual([one, ...unused.slice(-20)].map((row) => row.id));
    for (const row of [unused.at(-20)!, unused.at(-1)!]) expect((await renewWith(row.token)).error).toBeNull();
    expect((await second.auth.refreshSession()).error).toBeNull();
  }, 60_000);

  it("two renewals of one record at the same moment, then 3 days away: what each was given still renews", async () => {
    const client = await again(a);
    const session = await sessionOf(client);
    const held = (await client.auth.getSession()).data.session!.refresh_token;
    const given = await Promise.all([renewWith(held), renewWith(held)]);
    expect(given.map(({ error }) => error)).toEqual([null, null]);
    await age((await recordsOf(session)).map((row) => row.id), "3 days");
    await run();
    for (const { data } of given) expect((await renewWith(data.session!.refresh_token)).error).toBeNull();
  });

  it("removes checks of an app's code after a day, and keeps the newer ones", async () => {
    const factors = [randomUUID(), randomUUID()];
    try {
      for (const [i, user] of [a, b].entries()) {
        await sql`insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values (${factors[i]}, ${user.id}, 'bounds', 'totp', 'unverified', now(), now(), 'JBSWY3DPEHPK3PXP')`;
        await sql`insert into auth.mfa_challenges (id, factor_id, created_at, ip_address) select gen_random_uuid(), ${factors[i]}::uuid, now() - make_interval(hours => h), '127.0.0.1' from unnest(array[1, 23, 25, 72]) h`;
      }
      await run();
      const left = await sql`select factor_id, round(extract(epoch from now() - created_at) / 3600)::int as hours from auth.mfa_challenges where factor_id = any (${factors}::uuid[]) order by factor_id, hours`;
      expect(left.map((row) => ({ ...row }))).toEqual([...factors].sort().flatMap((factor_id) => [{ factor_id, hours: 1 }, { factor_id, hours: 23 }]));
    } finally {
      await sql`delete from auth.mfa_factors where id = any (${factors}::uuid[])`;
    }
  });

  it("removes sign-ins that were started and not finished after a day, whichever account they name, and keeps the newer ones", async () => {
    try {
      for (const id of [a.id, b.id, null]) await unfinished(id, 1, 23, 25, 72);
      expect(await unfinishedLeft()).toHaveLength(12);
      await run();
      expect(await unfinishedLeft()).toEqual([null, ...[a.id, b.id].sort()].flatMap((id) => [[id, 1], [id, 23]]));
    } finally {
      await sql`delete from auth.flow_state where starts_with(code_challenge, 'bounds-')`;
    }
  });

  it("a sign-in that was started and not finished goes after a day, and not before", async () => {
    const challenge = `asked-${randomUUID()}-${randomUUID()}`;
    const rows = () => sql`select user_id from auth.flow_state where code_challenge = ${challenge}`;
    const [{ email }] = await sql`select email from auth.users where id = ${a.id}`;
    try {
      const response = await fetch(`${local.url}/auth/v1/otp`, {
        method: "POST",
        headers: { apikey: local.anonKey, "content-type": "application/json" },
        body: JSON.stringify({ email, create_user: false, code_challenge: challenge, code_challenge_method: "s256" }),
      });
      expect([200, 429]).toContain(response.status);
      expect((await rows()).map((row) => row.user_id)).toEqual([a.id]);
      await run();
      expect(await rows()).toHaveLength(1);
      await sql`update auth.flow_state set created_at = now() - interval '25 hours' where code_challenge = ${challenge}`;
      await run();
      expect(await rows()).toHaveLength(0);
    } finally {
      await sql`delete from auth.flow_state where code_challenge = ${challenge}`;
    }
  });

  it("leaves a Google sign-in that was started a moment ago", async () => {
    const id = await startGoogle(sql);
    try {
      await run();
      expect(await sql`select 1 from auth.flow_state where id = ${id}`).toHaveLength(1);
    } finally {
      await sql`delete from auth.flow_state where id = ${id}`;
    }
  });

  it("cuts a session's browser name of 6,000 characters to 500, and the session still renews", async () => {
    const client = await again(a);
    const session = await sessionOf(client);
    const name = "Browser/".repeat(750);
    const renewed = await fetch(`${local.url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: local.anonKey, "content-type": "application/json", "user-agent": name },
      body: JSON.stringify({ refresh_token: (await client.auth.getSession()).data.session!.refresh_token }),
    });
    expect(renewed.status).toBe(200);
    expect((await storedSession(session)).browser).toBe(name);
    await run();
    expect((await storedSession(session)).browser).toBe(name.slice(0, 500));
    const next = await renewWith((await renewed.json()).refresh_token);
    expect(next.error).toBeNull();
    expect(next.data.user?.id).toBe(a.id);
  });

  it("cuts a browser name from 2,001 bytes on, once, and writes no session with a shorter one, whichever account it is", async () => {
    const sessions: string[] = [];
    for (const user of [a, a, a, b]) sessions.push(await sessionOf(await again(user)));
    const [longest, over, wide, other] = sessions;
    await nameBrowser(longest, "x".repeat(2000));
    await nameBrowser(over, "x".repeat(2001));
    // 4 bytes a character, so 500 of them are 2,000 bytes.
    await nameBrowser(wide, "\u{1f310}".repeat(501));
    const before = await Promise.all([longest, other].map(storedSession));
    expect(before[1].browser.length).toBeGreaterThan(0);
    await run();
    expect(await Promise.all([longest, other].map(storedSession))).toEqual(before);
    const cut = await Promise.all([over, wide].map(storedSession));
    expect(cut.map((row) => row.browser)).toEqual(["x".repeat(500), "\u{1f310}".repeat(500)]);
    await run();
    expect(await Promise.all([over, wide].map(storedSession))).toEqual(cut);
  });

  it("is what the upgrade note counts: something before a run, and nothing after it", async () => {
    const lines = readFileSync(fileURLToPath(new URL("../../docs/UPGRADE_NOTES.md", import.meta.url)), "utf8").split("\n").map((line) => line.trim());
    const [query, ...more] = lines.filter((line) => line.startsWith("select (select count(*) from auth.refresh_tokens t where t.session_id is not null"));
    expect(more).toEqual([]);
    const counts = async () => (await sql.begin("read only", (tx) => tx.unsafe(query))).map((row) => [Number(row.renewals), Number(row.checks), Number(row.sign_ins)])[0];
    const factor = randomUUID();
    try {
      const client = await again(a);
      const session = await sessionOf(client);
      for (let i = 0; i < 3; i++) expect((await client.auth.refreshSession()).error).toBeNull();
      await sql`insert into auth.refresh_tokens (instance_id, token, user_id, revoked, session_id) select '00000000-0000-0000-0000-000000000000', 'planted-' || gen_random_uuid()::text, ${a.id}, false, ${session}::uuid from generate_series(1, 25)`;
      await age((await recordsOf(session)).map((row) => row.id), "26 hours");
      await sql`insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values (${factor}, ${a.id}, 'bounds', 'totp', 'unverified', now(), now(), 'JBSWY3DPEHPK3PXP')`;
      await sql`insert into auth.mfa_challenges (id, factor_id, created_at, ip_address) values (gen_random_uuid(), ${factor}, now() - interval '26 hours', '127.0.0.1')`;
      await unfinished(null, 26);
      const [renewals, checks, signIns] = await counts();
      // Two of the three replaced ones, and 6 of the 26 not used: the 20 newest stay.
      expect(renewals).toBeGreaterThanOrEqual(8);
      expect(checks).toBeGreaterThanOrEqual(1);
      expect(signIns).toBeGreaterThanOrEqual(1);
      await run();
      expect(await counts()).toEqual([0, 0, 0]);
    } finally {
      await sql`delete from auth.flow_state where starts_with(code_challenge, 'bounds-')`;
      await sql`delete from auth.mfa_factors where id = ${factor}`;
    }
  });

  it("skips a record that something else holds without waiting, and the next run takes it", async () => {
    const client = await again(a);
    const session = await sessionOf(client);
    for (let i = 0; i < 4; i++) expect((await client.auth.refreshSession()).error).toBeNull();
    const records = await recordsOf(session);
    await age(records.map((row) => row.id), "2 days");
    await unfinished(a.id, 30, 40);
    const other = await sessionOf(await again(a));
    for (const id of [session, other]) await nameBrowser(id, "x".repeat(3000));
    const names = async () => (await Promise.all([session, other].map(storedSession))).map((row) => row.browser.length);
    const held = await hold(holder, async (tx) => {
      await tx`select 1 from auth.refresh_tokens where id = ${records[1].id} for update`;
      await tx`select 1 from auth.flow_state where starts_with(code_challenge, 'bounds-') and created_at > now() - interval '35 hours' for update`;
      await tx`select 1 from auth.sessions where id = ${session} for update`;
    });
    try {
      expect(await run()).toHaveLength(1);
      expect(await recordsOf(session)).toEqual([records[1], ...records.slice(-2)]);
      expect(await unfinishedLeft()).toEqual([[a.id, 30]]);
      expect(await names()).toEqual([3000, 500]);
    } finally {
      await held.finish();
    }
    await run();
    expect(await recordsOf(session)).toEqual(records.slice(-2));
    expect(await unfinishedLeft()).toEqual([]);
    expect(await names()).toEqual([500, 500]);
  });

  it.each([
    ["auth.refresh_tokens", "delete", { renewals: 5, signIns: 0, browser: 500 }],
    ["auth.flow_state", "delete", { renewals: 2, signIns: 1, browser: 500 }],
    ["auth.sessions", "update", { renewals: 2, signIns: 0, browser: 3000 }],
  ])("when %s refuses every %s, the capacity check answers as before, and the other clean-ups still do their part", async (table, write, kept) => {
    const client = await again(a);
    const session = await sessionOf(client);
    for (let i = 0; i < 4; i++) expect((await client.auth.refreshSession()).error).toBeNull();
    await age((await recordsOf(session)).map((row) => row.id), "2 days");
    await unfinished(a.id, 30);
    await nameBrowser(session, "x".repeat(3000));
    const before = await recordsOf(session);
    const answers = (on: postgres.Sql | postgres.TransactionSql) => on`select closed, storage_percent, egress_percent from public.check_capacity(80, ${HUGE}::bigint, ${HUGE}::bigint, ${HUGE}::bigint, 25)`;
    const rolledBack = new Error("roll back");
    let answer: unknown;
    let left: unknown;
    await expect(
      sql.begin(async (tx) => {
        // The rows of this test alone, so the refusal doesn't depend on what else is old.
        await tx`create function pg_temp.refuse_write() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`;
        await tx.unsafe(`create trigger refuse_write before ${write} on ${table} for each row execute function pg_temp.refuse_write()`);
        answer = [...(await answers(tx))];
        const [row] = await tx`select (select count(*)::int from auth.refresh_tokens where session_id = ${session}) as "renewals", (select count(*)::int from auth.flow_state where starts_with(code_challenge, 'bounds-')) as "signIns",
                                     (select length(user_agent) from auth.sessions where id = ${session}) as "browser"`;
        left = { ...row };
        throw rolledBack;
      }),
    ).rejects.toBe(rolledBack);
    expect(left).toEqual(kept);
    expect(answer).toEqual([...(await answers(sql))]);
    expect(await recordsOf(session)).toEqual(before.slice(-2));
    expect(await unfinishedLeft()).toEqual([]);
    expect((await storedSession(session)).browser).toHaveLength(500);
  });

  it.each([
    ["auth.mfa_challenges", { renewals: 5, signIns: 1, browser: 3000 }],
    ["auth.flow_state", { renewals: 2, signIns: 1, browser: 3000 }],
    ["auth.sessions", { renewals: 2, signIns: 0, browser: 3000 }],
  ])("when it runs out of time at %s, the capacity check is recorded and answers, and the next run does the rest", async (table, kept) => {
    const client = await again(a);
    const session = await sessionOf(client);
    for (let i = 0; i < 4; i++) expect((await client.auth.refreshSession()).error).toBeNull();
    await age((await recordsOf(session)).map((row) => row.id), "2 days");
    await unfinished(a.id, 30);
    await nameBrowser(session, "x".repeat(3000));
    const left = async () => ({ renewals: (await recordsOf(session)).length, signIns: (await unfinishedLeft()).length, browser: (await storedSession(session)).browser.length });
    const checkedAt = async () => (await sql`select checked_at::text as at from private.capacity`)[0].at as string;
    const before = await checkedAt();
    const held = await hold(holder, (tx) => tx.unsafe(`lock table ${table} in exclusive mode`));
    let answer: unknown;
    try {
      answer = await sql.begin(async (tx) => {
        await tx`set local statement_timeout = '2s'`;
        return [...(await run(tx))];
      });
      expect(await checkedAt()).not.toBe(before);
      expect(await left()).toEqual(kept);
    } finally {
      await held.finish();
    }
    expect(answer).toEqual([...(await run())]);
    expect(await left()).toEqual({ renewals: 2, signIns: 0, browser: 500 });
  });

  it("has the rights it needs on its four tables, and the upgrade note's query says so", async () => {
    const rights = await sql`select t, has_table_privilege('postgres', t, 'DELETE') as removes, has_table_privilege('postgres', t, 'UPDATE') as locks from unnest(array['auth.refresh_tokens', 'auth.mfa_challenges', 'auth.flow_state', 'auth.sessions']) t`;
    expect(rights.map((row) => [row.t, row.removes, row.locks])).toEqual([["auth.refresh_tokens", true, true], ["auth.mfa_challenges", true, true], ["auth.flow_state", true, true], ["auth.sessions", true, true]]);
    const lines = readFileSync(fileURLToPath(new URL("../../docs/UPGRADE_NOTES.md", import.meta.url)), "utf8").split("\n").map((line) => line.trim());
    const [query, ...more] = lines.filter((line) => line.startsWith("select bool_and(has_table_privilege('postgres', t, 'DELETE')"));
    expect(more).toEqual([]);
    expect((await sql.unsafe(query)).map((row) => ({ ...row }))).toEqual([{ clean_up: true }]);
  });

  it("plans without nested loops, in its own transaction only", async () => {
    const setting = async (on: postgres.Sql | postgres.TransactionSql) => (await on`select current_setting('enable_nestloop') as now, pg_backend_pid() as connection`)[0];
    const { connection } = await setting(other);
    const inside = await other.begin(async (tx) => {
      expect((await setting(tx)).now).toBe("on");
      await run(tx);
      return setting(tx);
    });
    expect({ ...inside }).toEqual({ now: "off", connection });
    expect({ ...(await setting(other)) }).toEqual({ now: "on", connection });
  });

  it("sets that after the check is recorded and before the first record goes", async () => {
    const [{ source }] = await sql`select regexp_replace(prosrc, '--[^\n]*', '', 'g') as source from pg_proc where oid = 'public.check_capacity(integer, bigint, bigint, bigint, integer)'::regprocedure`;
    const at = ["update private.capacity", "set_config('enable_nestloop', 'off', true)", "delete from auth.refresh_tokens"].map((part) => (source as string).indexOf(part));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((one, another) => one - another));
  });
});

// ---------------------------------------------------------------------------
// Page text (threat 205)
// ---------------------------------------------------------------------------

describe("the page text an account holds", () => {
  type Content = { title: boolean; text: number | null; words: number[] | null; head: number[] | null; version: number | null; updated: Date };

  const bytesOf = async (id: string) =>
    Number((await sql`select coalesce(sum(coalesce(octet_length(extracted_text_sealed), 0) + coalesce(pg_column_size(text_words), 0)), 0) as n from public.item_content where user_id = ${id}`)[0].n);
  const contentOf = async (itemId: string) =>
    (await sql`select title_sealed is not null as title, octet_length(extracted_text_sealed) as text, text_words as words, head_words as head, words_version as version, updated_at as updated from public.item_content where item_id = ${itemId}`)[0] as unknown as Content | undefined;
  /** A sealed text of `size` bytes, in the form the database API takes. No key opens it. */
  const text = (size: number) => `\\x01${"00".repeat(size - 1)}`;

  /** Notes of `user`'s with page text, until the account holds `total` bytes of it. */
  async function standAtText(user: { id: string }, total: number) {
    // The largest one item takes. Its zeros take little room on this disk; what counts is their number.
    const most = 800_029;
    for (;;) {
      const missing = total - (await bytesOf(user.id));
      if (missing === 0) return;
      expect(missing).toBeGreaterThanOrEqual(29);
      const rows = Math.max(1, Math.floor(missing / most) - 1);
      const size = missing > most ? (missing - most < 29 ? missing - 29 : most) : missing;
      await sql`with made as (insert into public.items (user_id, kind, user_note_sealed, skip_ai) select ${user.id}::uuid, 'note', ${SEALED_SHAPE}, true from generate_series(1, ${rows}) returning id, user_id)
                insert into public.item_content (item_id, user_id, extracted_text_sealed) select id, user_id, decode('01' || repeat('00', ${size - 1}::int), 'hex') from made`;
      await sql`delete from public.jobs where user_id = ${user.id} and status = 'queued'`;
    }
  }

  /** A note of `user`'s with its reading under way, as a worker holds it. */
  async function reading(user: { id: string }, itemId?: string) {
    const id = itemId ?? ((await sql`insert into public.items (user_id, kind, user_note_sealed) values (${user.id}, 'note', ${SEALED_SHAPE}) returning id`)[0].id as string);
    const lock = randomUUID();
    const [job] = await sql`update public.jobs set status = 'running', locked_at = now(), lock_token = ${lock}, attempts = 1 where item_id = ${id} and kind = 'enrich' returning id`;
    return { itemId: id, job: { job_id: job.id as string, user_id: user.id, lock_token: lock } };
  }
  const complete = (job: Awaited<ReturnType<typeof reading>>["job"], change: Record<string, unknown> = {}) => admin.rpc("complete_enrich_job", completeArgs(job, { p_head_words: [11, 12], p_own_words: [13], ...change }));

  it("fits to the last byte, and one byte more is left out: the item is ready, with its title, and is found by it", async () => {
    await standAtText(a, PAGE_TEXT - 1000);
    const words = [21, 22, 23];
    const wordBytes = Number((await sql`select pg_column_size(${words}::int4[]) as n`)[0].n);

    const over = await reading(a);
    expect((await complete(over.job, { p_extracted_text_sealed: text(1001 - wordBytes), p_text_words: words })).data).toBe("done");
    expect(await contentOf(over.itemId)).toMatchObject({ title: true, text: null, words: null, head: [11, 12] });
    expect((await sql`select status, own_words from public.items where id = ${over.itemId}`)[0]).toMatchObject({ status: "ready", own_words: [13] });
    expect(await bytesOf(a.id)).toBe(PAGE_TEXT - 1000);
    const found = async (word: number) => {
      const { data, error } = await a.client.rpc("search_sealed_items", { p_title: [word, word], p_about: [word, word], p_text: [word, word], p_note: [word, word], p_link: [word, word], p_embedding: null, p_embedding_model: null, p_min_similarity: 0.3, p_strong_similarity: null, p_limit: 51 });
      expect(error).toBeNull();
      return (data as { id: string }[]).map((row) => row.id);
    };
    expect(await found(12)).toContain(over.itemId);
    expect(await found(22)).not.toContain(over.itemId);

    const fits = await reading(a);
    expect((await complete(fits.job, { p_extracted_text_sealed: text(1000 - wordBytes), p_text_words: words })).data).toBe("done");
    expect(await contentOf(fits.itemId)).toMatchObject({ title: true, text: 1000 - wordBytes, words });
    // The length of so short a list is stored in 1 byte. It was sent in 4.
    expect(await bytesOf(a.id)).toBe(PAGE_TEXT - 3);
    expect(await found(22)).toContain(fits.itemId);
  }, 60_000);

  it.each([
    ["at the bound", PAGE_TEXT],
    ["over it since before the rule", PAGE_TEXT + 5000],
  ])("%s, reading an item again never takes its text away: a longer one is left out, a shorter one is stored", async (_name, total) => {
    const mine = await reading(a);
    expect((await complete(mine.job, { p_extracted_text_sealed: text(500), p_text_words: [21, 22] })).data).toBe("done");
    await standAtText(a, total);
    await sql`update public.item_content set words_version = 1 where item_id = ${mine.itemId}`;
    const before = (await contentOf(mine.itemId))!;

    const longer = await reading(a, mine.itemId);
    expect((await complete(longer.job, { p_extracted_text_sealed: text(5000), p_text_words: [31], p_head_words: [41] })).data).toBe("done");
    const kept = (await contentOf(mine.itemId))!;
    // The title and its words are the new ones; the text's words keep the version they were made by.
    expect(kept).toMatchObject({ title: true, text: 500, words: [21, 22], head: [41], version: 1 });
    expect(kept.updated.getTime()).toBeGreaterThan(before.updated.getTime());

    const shorter = await reading(a, mine.itemId);
    expect((await complete(shorter.job, { p_extracted_text_sealed: text(400), p_text_words: [31, 32] })).data).toBe("done");
    expect(await contentOf(mine.itemId)).toMatchObject({ text: 400, words: [31, 32] });
    // A page with no text any more is stored without one, as before.
    const none = await reading(a, mine.itemId);
    expect((await complete(none.job, { p_extracted_text_sealed: null, p_text_words: [] })).data).toBe("done");
    expect(await contentOf(mine.itemId)).toMatchObject({ title: true, text: null });
  }, 60_000);

  it("counts only the account's own: B at the bound changes nothing for A", async () => {
    await standAtText(b, PAGE_TEXT);
    const [mine, theirs] = [await reading(a), await reading(b)];
    for (const { job } of [mine, theirs]) expect((await complete(job, { p_extracted_text_sealed: text(3000), p_text_words: [21] })).data).toBe("done");
    expect(await contentOf(mine.itemId)).toMatchObject({ text: 3000, words: [21] });
    expect(await contentOf(theirs.itemId)).toMatchObject({ title: true, text: null, words: null });
    expect(await bytesOf(b.id)).toBe(PAGE_TEXT);
  }, 60_000);

  it("two that finish at the same moment pass it by one item at most, and the next is left out", async () => {
    await standAtText(a, PAGE_TEXT - 3000);
    const [one, two, three] = [await reading(a), await reading(a), await reading(a)];
    const change = { p_extracted_text_sealed: text(2900), p_text_words: [21] };
    const held = await hold(holder, async (tx) => expect(await completeIn(tx, completeArgs(one.job, change))).toBe("done"));
    // It has compared the account's text already when it waits for the day's count.
    const second = Promise.resolve(complete(two.job, change));
    try {
      await waiterOf(sql, held.pid, second, "authenticator");
    } finally {
      expect(await held.finish()).toBe("committed");
    }
    expect((await second).data).toBe("done");
    expect(await contentOf(one.itemId)).toMatchObject({ text: 2900 });
    expect(await contentOf(two.itemId)).toMatchObject({ text: 2900 });
    expect(await bytesOf(a.id)).toBeLessThanOrEqual(PAGE_TEXT + 2900);
    expect((await complete(three.job, change)).data).toBe("done");
    expect(await contentOf(three.itemId)).toMatchObject({ title: true, text: null });
  }, 60_000);
});

// ---------------------------------------------------------------------------
// With an account's deletion and a stop (threat 92)
// ---------------------------------------------------------------------------

describe("as the account is deleted or stopped", () => {
  type Full = TestUser & { email: string };

  /** An account with old rows of every kind to remove. */
  async function full(name: string): Promise<Full> {
    const user = await createUserWithData(name);
    made.push(user);
    await parkQueuedJobs(user);
    const [{ email }] = await sql`select email from auth.users where id = ${user.id}`;
    await sql`insert into public.capture_tokens (user_id, token_hash, label, revoked_at)
              select ${user.id}::uuid, encode(sha256(gen_random_uuid()::text::bytea), 'hex'), 'old', now() - interval '1 day' - make_interval(secs => i) from generate_series(1, 40) i`;
    await sql`insert into public.imports (user_id, skip_ai, created_at) select ${user.id}::uuid, true, now() - interval '20 days' from generate_series(1, 40)`;
    const session = JSON.parse(await claimsOf(user)).session_id as string;
    await sql`insert into auth.refresh_tokens (instance_id, token, user_id, revoked, created_at, updated_at, session_id)
              select '00000000-0000-0000-0000-000000000000', 'made-up-' || gen_random_uuid()::text, ${user.id}, true, now() - interval '3 days', now() - interval '3 days', ${session}::uuid from generate_series(1, 40)`;
    return { ...user, email: email as string };
  }
  const create = (user: Full) => admin.rpc("create_capture_token", { p_user_id: user.id, p_token_hash: hash(), p_label: "phone" });
  const start = (user: Full) => user.client.from("imports").insert({ id: randomUUID(), skip_ai: true });
  const renew = (user: Full) => user.client.auth.refreshSession();
  /** The 15-minute run's check, which clears old renewals. */
  const run = () => admin.rpc("check_capacity", { p_share: 80, p_db_limit: 9_000_000_000_000_000, p_storage_limit: 9_000_000_000_000_000, p_egress_limit: 9_000_000_000_000_000, p_other_percent: 25 });

  async function expectNothingLeft(user: Full) {
    for (const table of ["public.capture_tokens", "public.imports", "public.items", "auth.refresh_tokens"]) {
      expect(Number((await sql`select count(*) as n from ${sql(table)} where user_id::text = ${user.id}`)[0].n), table).toBe(0);
    }
    await emptyFolder(user.id);
  }

  it("a deletion that holds the tokens and waits: a create fails at once, an import waits and then finds no account, and the deletion ends `deleted`", async () => {
    const user = await full("bounds-held-deletion");
    const held = await hold(holder, (tx) => tx`select pg_advisory_xact_lock(hashtext('tuckaway.ai_admit_job'))`);
    let importing: Promise<{ error: unknown }> | undefined;
    const deleting = await startOn(other, deletion(other, user.id));
    try {
      await blockedBy(sql, deleting.pid, held.pid, deleting.answer, { what: "the deletion" });
      expect(codeOf((await create(user)).error)).toBe("55P03");
      importing = Promise.resolve(start(user)).then(({ error }) => ({ error }));
      // It waits for the deletion's lock on the account, holding nothing.
      const waiting = async () => Number((await sql`select count(*) as n from pg_stat_activity where ${deleting.pid}::int = any(pg_blocking_pids(pid))`)[0].n);
      await vi.waitFor(async () => expect(await waiting()).toBe(1), { timeout: 5000, interval: 25 });
    } finally {
      await held.finish();
    }
    expect(await deleting.answer).toBe("deleted");
    expect((await importing!).error).not.toBeNull();
    expect(codeOf((await importing!).error)).not.toBe("40P01");
    await expectNothingLeft(user);
  });

  it("a create, then an import, held open after they removed old rows: the deletion waits for each, and leaves nothing", async () => {
    const byToken = await full("bounds-held-create");
    const creating = await hold(holder, async (tx) => {
      await tx`set local role service_role`;
      await tx`select public.create_capture_token(${byToken.id}::uuid, ${hash()}, 'phone')`;
    });
    const first = await startOn(other, deletion(other, byToken.id));
    try {
      await blockedBy(sql, first.pid, creating.pid, first.answer, { what: "the deletion" });
    } finally {
      expect(await creating.finish()).toBe("committed");
    }
    expect(await first.answer).toBe("deleted");
    await expectNothingLeft(byToken);

    const byImport = await full("bounds-held-import");
    const claims = await claimsOf(byImport);
    const starting = await hold(holder, async (tx) => {
      await tx`select set_config('request.jwt.claims', ${claims}, true)`;
      await tx`set local role authenticated`;
      await tx`insert into public.imports (id, skip_ai) values (${randomUUID()}, true)`;
    });
    const second = await startOn(other, deletion(other, byImport.id));
    try {
      await blockedBy(sql, second.pid, starting.pid, second.answer, { what: "the deletion" });
    } finally {
      expect(await starting.finish()).toBe("committed");
    }
    expect(await second.answer).toBe("deleted");
    await expectNothingLeft(byImport);
  });

  it("all at the same moment, 12 times: the deletion always ends `deleted`, nothing is left, and never a deadlock", async () => {
    for (let round = 0; round < 12; round++) {
      const user = await full(`bounds-race-${round}`);
      const calls = [create(user), start(user), renew(user), create(user), start(user), run()];
      if (round % 3 > 0) await new Promise((resolve) => setTimeout(resolve, (round % 3) * 4));
      const [answer, ...results] = await Promise.all([deletion(sql, user.id)(), ...calls]);
      expect(answer, `round ${round + 1}`).toBe("deleted");
      for (const { error } of results) expect(JSON.stringify(error ?? ""), `round ${round + 1}`).not.toMatch(/40P01|deadlock/);
      await expectNothingLeft(user);
    }
  }, 120_000);

  it("a stop at the same moment, 8 times: it always finishes, and never a deadlock", async () => {
    for (let round = 0; round < 8; round++) {
      const user = await full(`bounds-stop-${round}`);
      const calls = [create(user), start(user), renew(user), run()];
      const [stopped, ...results] = await Promise.all([sql`select sessions_ended from private.stop_account(${user.email})`, ...calls]);
      expect(stopped, `round ${round + 1}`).toHaveLength(1);
      for (const { error } of results) expect(JSON.stringify(error ?? ""), `round ${round + 1}`).not.toMatch(/40P01|deadlock/);
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Normal use at the limits people can meet
// ---------------------------------------------------------------------------

describe("an account with 500 pictures, their small copies and 10 active tokens", () => {
  it("still imports, saves after deleting one, makes a token after revoking one, and has a picture cleaned", async () => {
    const full = await signIn(await createUserWithData("bounds-full"));
    made.push(full);
    // 499 more pictures beside the one it starts with, each with its small copy, and no link or note.
    await sql`delete from public.items where id = ${full.itemId}`;
    await sql`with made as (select gen_random_uuid() as id from generate_series(1, 499))
              insert into public.items (id, user_id, kind, file_path, small_file_path, skip_ai)
              select id, ${full.id}::uuid, 'image', ${full.id} || '/' || id || '.png', ${full.id} || '/' || id || '.small.webp', true from made`;
    await sql`update public.items set small_file_path = ${`${full.id}/${full.imageItemId}.small.webp`} where id = ${full.imageItemId}`;
    await sql`insert into storage.objects (bucket_id, name, metadata)
              select 'items', name, ${sql.json({ size: 100, mimetype: SEALED_LABEL })}
                from public.items i cross join lateral (values (i.file_path), (i.small_file_path)) f(name)
               where i.user_id = ${full.id} and f.name <> ${full.filePath}`;
    // Clean-ups of files with no bytes, which no run should take.
    await sql`delete from public.image_cleanups where user_id = ${full.id}`;
    await sql`delete from public.usage where user_id = ${full.id}`;
    await parkQueuedJobs(full);
    expect(await filesOf(full.id)).toBe(1000);
    const limits = await full.client.rpc("my_limits").single();
    expect(limits.data).toMatchObject({ items: 500, items_max: 500 });

    const page = (path: string, body: BodyInit | null, type: string, method = "POST") => new Request(`http://localhost:3000${path}`, { method, headers: { ...PAGE_HEADERS, "content-type": type, "x-tuckaway-account": full.id }, body });
    const started = randomUUID();
    expect((await withJar(full.jar, () => createImportRoute(page("/api/imports", JSON.stringify({ id: started }), "application/json")))).status).toBe(201);

    // Full, so a new picture is refused for the 500; once one is deleted it is saved.
    const save = async () => {
      const id = randomUUID();
      const uploaded = await withJar(full.jar, () => uploadRoute(page(`/api/capture/upload?id=${id}`, new Uint8Array(PNG), "image/png")));
      expect(uploaded.status).toBe(201);
      return withJar(full.jar, () => captureRoute(page("/api/capture", JSON.stringify({ id, kind: "image", contentType: "image/png", importId: started }), "application/json")));
    };
    const refused = await save();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: "item_limit" });
    expect((await withJar(full.jar, () => deleteRoute(page(`/api/items/${full.imageItemId}`, "{}", "application/json", "DELETE"), { params: Promise.resolve({ id: full.imageItemId }) }))).status).toBeLessThan(300);
    const saved = await save();
    expect(saved.status, await saved.clone().text()).toBe(201);

    // 10 active tokens, the one it starts with among them.
    for (let i = 1; i < ACTIVE_TOKENS; i++) expect(await withJar(full.jar, () => createToken(full.id, `phone ${i}`))).toMatchObject({ ok: true });
    expect(await withJar(full.jar, () => createToken(full.id, "eleventh"))).toEqual({ ok: false, error: "too_many_tokens" });
    expect(await withJar(full.jar, () => revokeToken(full.id, full.tokenId))).toEqual({ ok: true });
    expect(await withJar(full.jar, () => createToken(full.id, "tenth again"))).toMatchObject({ ok: true });

    // The clean copy replaces a stored picture under its own name.
    const [{ file_path }] = await sql`select file_path from public.items where user_id = ${full.id} and import_id = ${started}`;
    expect((await once502(() => admin.storage.from("items").update(file_path as string, Buffer.alloc(PNG.length, 7), { contentType: SEALED_LABEL }))).error).toBeNull();
  }, 60_000);
});

// ---------------------------------------------------------------------------
// The functions themselves
// ---------------------------------------------------------------------------

describe("the functions behind the bounds", () => {
  it("run with an empty search path, and no API role can run any of them but the token function's service role", async () => {
    const rows = await sql`
      select n.nspname || '.' || p.proname as name, p.prosecdef as definer, p.proconfig as config,
             array(select r from unnest(array['anon', 'authenticated', 'service_role', 'supabase_auth_admin']) r where has_function_privilege(r, p.oid, 'execute') order by r) as may
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private')
         and p.proname in ('create_capture_token', 'imports_before_insert', 'import_limit_lock_key', 'folder_bytes', 'folder_files', 'file_limit_check', 'account_details_bounded')
       order by 1`;
    const pinned = ['search_path=""'];
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { name: "private.account_details_bounded", definer: false, config: pinned, may: ["supabase_auth_admin"] },
      { name: "private.file_limit_check", definer: true, config: pinned, may: [] },
      { name: "private.folder_bytes", definer: true, config: [...pinned, "enable_sort=off"], may: [] },
      { name: "private.folder_files", definer: true, config: [...pinned, "enable_sort=off"], may: [] },
      { name: "private.import_limit_lock_key", definer: false, config: pinned, may: [] },
      { name: "private.imports_before_insert", definer: true, config: pinned, may: [] },
      { name: "public.create_capture_token", definer: false, config: pinned, may: ["service_role"] },
    ]);
  });
});
