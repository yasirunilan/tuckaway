import { createHash, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";
import { SEALED_SHAPE, tokenSaveArgs } from "./queue-helpers";

// The item limits (USE-102, threat 205): 500 items held and 50 new items a
// UTC day per account, for every way of saving, enforced by the items insert
// trigger. Every test runs as two accounts: what A does never counts for B.
// The numbers are read from the database, never assumed here.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: createImportRoute } = await import("@/app/api/imports/route");
const { createToken } = await import("@/lib/tokens/manage");

const sql = postgres(local.dbUrl, { max: 4, onnotice: () => {} });

let a: SessionUser;
let b: SessionUser;
let limits: { itemsMax: number; perDay: number };
/** A capture token for each account, with a hash this file knows. */
const tokens = new Map<string, { id: string; hash: string }>();

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const utcToday = () => new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("limits-a"), createUserWithData("limits-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
  const [row] = await sql`select items_max, items_per_day from private.account_limits()`;
  limits = { itemsMax: row.items_max, perDay: row.items_per_day };
  for (const user of [a, b]) {
    const hash = sha256(randomUUID());
    const { data, error } = await admin.from("capture_tokens").insert({ user_id: user.id, token_hash: hash, label: "limits" }).select("id").single();
    if (error) throw new Error(`token: ${error.message}`);
    tokens.set(user.id, { id: data.id, hash });
  }
});

afterEach(async () => {
  for (const user of [a, b]) {
    await admin.from("items").delete().eq("user_id", user.id).not("id", "in", `(${user.itemId},${user.imageItemId})`);
  }
  await sql`delete from public.usage where user_id in (${a.id}, ${b.id})`;
  await sql`delete from public.item_deletions where user_id in (${a.id}, ${b.id})`;
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

/**
 * Give `user` at least `total` items (the two every test account starts
 * with count), with today's count at `today`. The filler goes in with the
 * service key, which the limits do not bind, as "don't analyze" so it queues
 * no work; then today's count is set as wanted.
 */
async function standAt(user: TestUser, total: number, today = 0) {
  const { count } = await admin.from("items").select("id", { count: "exact", head: true }).eq("user_id", user.id);
  const missing = total - (count ?? 0);
  for (let done = 0; done < missing; done += 200) {
    const rows = Array.from({ length: Math.min(200, missing - done) }, () => ({ user_id: user.id, kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true }));
    const { error } = await admin.from("items").insert(rows);
    if (error) throw new Error(`filler: ${error.message}`);
  }
  await sql`delete from public.usage where user_id = ${user.id}`;
  if (today > 0) await sql`insert into public.usage (user_id, day, captures) values (${user.id}, ${utcToday()}::date, ${today})`;
}

const countItems = async (user: TestUser) => (await sql`select count(*)::int as n from public.items where user_id = ${user.id}`)[0].n as number;
const today = async (user: TestUser) =>
  ((await sql`select coalesce(sum(captures + imported), 0)::int as n from public.usage where user_id = ${user.id} and day = ${utcToday()}::date`)[0].n as number);
const leftovers = async (id: string) => {
  const [row] = await sql`select (select count(*) from public.jobs where item_id = ${id})::int as jobs, (select count(*) from public.image_cleanups where item_id = ${id})::int as cleanups`;
  return { ...row };
};

/** A note saved with the account's own session, straight through the database API. Its note is of the sealed shape: the limits never read it. */
const sessionInsert = (user: TestUser, extra: Record<string, unknown> = {}) => {
  const id = randomUUID();
  return user.client.from("items").insert({ id, kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true, ...extra }).then((result) => ({ id, error: result.error }));
};

/** A save with the account's capture token, as the token path makes it. */
const tokenSave = async (user: TestUser, options: { id?: string; cap?: number } = {}) => {
  const id = options.id ?? randomUUID();
  const { data, error } = await admin.rpc("capture_with_token", tokenSaveArgs(tokens.get(user.id)!.hash, { p_id: id, p_skip_ai: true, p_daily_cap: options.cap ?? 1000 }));
  if (error) throw new Error(`capture_with_token: ${error.message}`);
  return { id, answer: data as string };
};

function pageRequest(path: string, body: unknown, user: TestUser): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": user.id },
    body: JSON.stringify(body),
  });
}

/** A capture request carrying a capture token, as a Shortcut sends it: no cookie and no Origin. */
function tokenRequest(token: string, body: unknown): Request {
  return new Request("http://localhost:3000/api/capture", {
    method: "POST",
    headers: { host: "localhost:3000", "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

/** The next UTC midnight, as the endpoint writes it. */
function nextMidnight(): string {
  const at = new Date();
  at.setUTCHours(24, 0, 0, 0);
  return at.toISOString();
}

/** A new import of `user`'s, through the app. */
async function newImport(user: SessionUser): Promise<string> {
  const id = randomUUID();
  const response = await withJar(user.jar, () => createImportRoute(pageRequest("/api/imports", { id, skipAi: true }, user)));
  expect(response.status).toBe(201);
  return id;
}

/** An imported image inserted with the owner's own session. No file is needed for the trigger. */
const importInsert = (user: TestUser, importId: string) => {
  const id = randomUUID();
  return user.client
    .from("items")
    .insert({ id, kind: "image", file_path: `${user.id}/${id}.png`, import_id: importId })
    .then((result) => ({ id, error: result.error }));
};

/** A raw insert through the database API with the session's token and extra headers. */
async function rawInsert(user: TestUser, headers: Record<string, string>) {
  const session = (await user.client.auth.getSession()).data.session!;
  const id = randomUUID();
  const response = await fetch(`${local.url}/rest/v1/items`, {
    method: "POST",
    headers: { apikey: local.anonKey, authorization: `Bearer ${session.access_token}`, "content-type": "application/json", ...headers },
    body: JSON.stringify({ id, kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true }),
  });
  return { id, status: response.status, body: response.status >= 400 ? ((await response.json()) as { code?: string; details?: string }) : null };
}

describe("the limits themselves", () => {
  it("are the owner's decided numbers, held in the database", () => {
    expect(limits).toEqual({ itemsMax: 500, perDay: 50 });
  });
});

describe("the total: items held", () => {
  it("refuses A's next item at the limit through every way of saving, storing nothing, while B saves", async () => {
    await standAt(a, limits.itemsMax);
    const importId = await newImport(a);

    const session = await sessionInsert(a, { skip_ai: false });
    expect(session.error).toMatchObject({ code: "TI004", details: String(limits.itemsMax) });
    expect(await leftovers(session.id)).toEqual({ jobs: 0, cleanups: 0 });

    const imported = await importInsert(a, importId);
    expect(imported.error).toMatchObject({ code: "TI004" });
    expect(await leftovers(imported.id)).toEqual({ jobs: 0, cleanups: 0 });

    const token = await tokenSave(a);
    expect(token.answer).toBe("item_limit");

    expect(await countItems(a)).toBe(limits.itemsMax);
    // None of the refusals counted as a save today.
    expect(await today(a)).toBe(0);

    // Positive case: B is untouched by A's library.
    expect((await sessionInsert(b)).error).toBeNull();
    expect((await tokenSave(b)).answer).toBe("created");
  });

  it("does not hold back the service key's own inserts or the database owner's, which the app never makes", async () => {
    await standAt(a, limits.itemsMax, limits.perDay);
    expect((await admin.from("items").insert({ user_id: a.id, kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true })).error).toBeNull();
    await sql`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${a.id}, 'note', ${SEALED_SHAPE}, true)`;
    expect(await countItems(a)).toBe(limits.itemsMax + 2);
    // Counted in today's usage all the same, and the account itself is still refused.
    expect(await today(a)).toBe(limits.perDay + 2);
    expect((await sessionInsert(a)).error).toMatchObject({ code: "TI003" });
  });

  it("lets A save its last item, then refuses the one after", async () => {
    await standAt(a, limits.itemsMax - 1);
    expect((await sessionInsert(a)).error).toBeNull();
    expect((await sessionInsert(a)).error).toMatchObject({ code: "TI004" });
  });

  it("never counts B's items for A: B full, A one short, and A saves one", async () => {
    await standAt(b, limits.itemsMax);
    await standAt(a, limits.itemsMax - 1);
    expect((await sessionInsert(a)).error).toBeNull();
    expect((await sessionInsert(b)).error).toMatchObject({ code: "TI004" });
  });

  it("refuses a whole insert of several rows that would pass it, and saves none of them", async () => {
    await standAt(a, limits.itemsMax - 2);
    const rows = Array.from({ length: 3 }, () => ({ id: randomUUID(), kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true }));
    const { error } = await a.client.from("items").insert(rows);
    expect(error).toMatchObject({ code: "TI004" });
    expect(await countItems(a)).toBe(limits.itemsMax - 2);
  });

  it("frees room in the total at once when an item is deleted, but gives back no save for today", async () => {
    await standAt(a, limits.itemsMax - 1, 10);
    const saved = await sessionInsert(a);
    expect(saved.error).toBeNull();
    expect((await sessionInsert(a)).error).toMatchObject({ code: "TI004" });
    expect(await a.client.rpc("delete_item", { p_item_id: saved.id })).toMatchObject({ data: "deleted", error: null });
    expect(await today(a)).toBe(11);
    expect((await sessionInsert(a)).error).toBeNull();
    expect(await today(a)).toBe(12);
  });

  it("still answers a repeat at the limit as a repeat, not a refusal", async () => {
    await standAt(a, limits.itemsMax - 1);
    const first = await tokenSave(a);
    expect(first.answer).toBe("created");
    // The token's repeat: the first save stands.
    expect((await tokenSave(a, { id: first.id })).answer).toBe("duplicate");
    // A session's repeat fails on the id, which the app answers as saved.
    const again = await a.client.from("items").insert({ id: first.id, kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true });
    expect(again.error).toMatchObject({ code: "23505" });
  });
});

describe("today: new items a UTC day", () => {
  it("refuses A's next item at today's limit through every way of saving, while B saves", async () => {
    await standAt(a, 0, limits.perDay);
    const importId = await newImport(a);
    const session = await sessionInsert(a, { skip_ai: false });
    expect(session.error).toMatchObject({ code: "TI003", details: String(limits.perDay) });
    expect(await leftovers(session.id)).toEqual({ jobs: 0, cleanups: 0 });
    expect((await importInsert(a, importId)).error).toMatchObject({ code: "TI003" });
    expect((await tokenSave(a)).answer).toBe("daily_limit");
    expect(await today(a)).toBe(limits.perDay);
    expect(await countItems(a)).toBe(2);

    expect((await sessionInsert(b)).error).toBeNull();
  });

  it("counts imported images and saves alike", async () => {
    const importId = await newImport(a);
    // Since USE-189 an import's save is refused from the cap on, 40 of the
    // day's 50 (tests/db/import-cap.test.ts): the imported image goes in just
    // under it, and other saves fill the day.
    const [{ cap }] = await sql`select private.import_cap(${limits.perDay}) as cap`;
    await standAt(a, 0, cap - 1);
    expect((await importInsert(a, importId)).error).toBeNull();
    for (let n = cap; n < limits.perDay; n += 1) expect((await sessionInsert(a)).error).toBeNull();
    expect((await importInsert(a, importId)).error).toMatchObject({ code: "TI003" });
    expect((await sessionInsert(a)).error).toMatchObject({ code: "TI003" });
    const [row] = await sql`select captures, imported from public.usage where user_id = ${a.id} and day = ${utcToday()}::date`;
    expect({ ...row }).toEqual({ captures: limits.perDay - 1, imported: 1 });
  });

  it("still answers a token's repeat at today's limit as a repeat", async () => {
    await standAt(a, 0, limits.perDay - 1);
    const first = await tokenSave(a);
    expect(first.answer).toBe("created");
    expect((await tokenSave(a, { id: first.id })).answer).toBe("duplicate");
    expect((await tokenSave(a)).answer).toBe("daily_limit");
  });

  it("keeps a lower CAPTURE_TOKEN_DAILY_CAP first, for tokens only", async () => {
    await standAt(a, 0, 3);
    expect((await tokenSave(a, { cap: 3 })).answer).toBe("over_limit");
    expect((await sessionInsert(a)).error).toBeNull();
  });

  // A far time zone moves current_date a day either way for part of every
  // UTC day; with the two zones below, one of them always does.
  it.each(["Pacific/Kiritimati", "Etc/GMT+12"])("counts on the UTC day for a database API caller in %s", async (zone) => {
    await standAt(a, 0, limits.perDay - 1);
    expect((await rawInsert(a, { prefer: `timezone=${zone}` })).status).toBe(201);
    const refused = await rawInsert(a, { prefer: `timezone=${zone}` });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body?.code).toBe("TI003");
    expect(await today(a)).toBe(limits.perDay);
    // The token path reads the day's limit, and its own lower ceiling, on the UTC day too, whatever zone its connection is in.
    const farToken = (cap: number) =>
      fetch(`${local.url}/rest/v1/rpc/capture_with_token`, {
        method: "POST",
        headers: { apikey: local.serviceRoleKey, authorization: `Bearer ${local.serviceRoleKey}`, "content-type": "application/json", prefer: `timezone=${zone}` },
        body: JSON.stringify(tokenSaveArgs(tokens.get(a.id)!.hash, { p_skip_ai: true, p_daily_cap: cap })),
      }).then((response) => response.json());
    expect(await farToken(limits.perDay)).toBe("daily_limit");
    await standAt(a, 0, 10);
    expect(await farToken(10)).toBe("over_limit");
  });
});

describe("saves sent at the same moment", () => {
  it("lets exactly the room through: 10 session saves at once from 5 short of the total", async () => {
    await standAt(a, limits.itemsMax - 5);
    const results = await Promise.all(Array.from({ length: 10 }, () => sessionInsert(a)));
    expect(results.filter((result) => result.error === null)).toHaveLength(5);
    expect(results.filter((result) => result.error?.code === "TI004")).toHaveLength(5);
    expect(await countItems(a)).toBe(limits.itemsMax);
  });

  it("lets exactly the room through for tokens, and for tokens and sessions mixed, today", async () => {
    await standAt(a, 0, limits.perDay - 3);
    const tokenOnly = await Promise.all(Array.from({ length: 6 }, () => tokenSave(a)));
    expect(tokenOnly.filter((result) => result.answer === "created")).toHaveLength(3);
    expect(tokenOnly.filter((result) => result.answer === "daily_limit")).toHaveLength(3);

    await standAt(a, await countItems(a), limits.perDay - 4);
    const mixed = await Promise.all([...Array.from({ length: 4 }, () => tokenSave(a)), ...Array.from({ length: 4 }, () => sessionInsert(a).then((r) => ({ answer: r.error ? r.error.code : "created" })))]);
    expect(mixed.filter((result) => result.answer === "created")).toHaveLength(4);
    expect(await today(a)).toBe(limits.perDay);
  });

  // The usage row's lock already orders two saves of one account on the same
  // UTC day; the account's own lock is what orders two on either side of
  // midnight, which a test cannot stage. So this holds that every save takes
  // it, and holds it until its transaction ends. The transaction carries A's
  // claims, as PostgREST sets them for A's request, so that it can be held
  // open while the lock is looked at.
  it("takes the account's own lock in every save, held to the end of the transaction", async () => {
    await standAt(a, limits.itemsMax - 1);
    const claims = JSON.stringify({ role: "authenticated", sub: a.id });
    const held = sql`
      select count(*)::int as n from pg_catalog.pg_locks l
       where l.locktype = 'advisory' and l.objsubid = 1 and l.granted
         and l.classid = ((private.item_limit_lock_key(${a.id}::uuid) >> 32) & 4294967295)::bigint::oid
         and l.objid = (private.item_limit_lock_key(${a.id}::uuid) & 4294967295)::bigint::oid`;
    expect((await held)[0].n).toBe(0);
    await sql
      .begin(async (tx) => {
        await tx`select pg_catalog.set_config('request.jwt.claims', ${claims}, true)`;
        await tx`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${a.id}, 'note', ${SEALED_SHAPE}, true)`;
        const [{ n }] = await sql`
          select count(*)::int as n from pg_catalog.pg_locks l
           where l.locktype = 'advisory' and l.objsubid = 1 and l.granted
             and l.classid = ((private.item_limit_lock_key(${a.id}::uuid) >> 32) & 4294967295)::bigint::oid
             and l.objid = (private.item_limit_lock_key(${a.id}::uuid) & 4294967295)::bigint::oid`;
        expect(n).toBe(1);
        // At the limit now: a second insert in the same transaction is refused.
        await expect(tx`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${a.id}, 'note', ${SEALED_SHAPE}, true)`).rejects.toMatchObject({ code: "TI004" });
      })
      .catch((error: { code?: string }) => {
        if (error.code !== "TI004") throw error;
      });
    expect(await countItems(a)).toBe(limits.itemsMax - 1);
  });

  it("never holds B back while A's saves wait on A's lock", async () => {
    await standAt(a, limits.itemsMax - 1);
    const [aResults, bResult] = await Promise.all([Promise.all(Array.from({ length: 5 }, () => sessionInsert(a))), sessionInsert(b)]);
    expect(aResults.filter((result) => result.error === null)).toHaveLength(1);
    expect(bResult.error).toBeNull();
  });
});

describe("my_limits", () => {
  it("returns the caller's own numbers only", async () => {
    await standAt(a, 7, 3);
    await standAt(b, 2, 1);
    const { data, error } = await a.client.rpc("my_limits");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    // The space columns, filled since USE-101, are tested in tests/db/file-limit.test.ts.
    expect(data[0]).toMatchObject({ items: 7, items_max: limits.itemsMax, items_today: 3, items_per_day: limits.perDay, files_bytes: expect.any(Number), files_bytes_max: 26214400 });
    const resets = Date.parse(data[0].resets_at);
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    expect(resets).toBe(midnight.getTime());
    expect((await b.client.rpc("my_limits")).data[0]).toMatchObject({ items: 2, items_today: 1 });
  });

  it("gives nothing to a signed-out visitor or to the service role", async () => {
    expect((await anon.rpc("my_limits")).error).not.toBeNull();
    expect((await admin.rpc("my_limits")).error).not.toBeNull();
  });
});

describe("capture_token_limits", () => {
  it("answers for a live token's own owner, and for the service role only", async () => {
    const { data, error } = await admin.rpc("capture_token_limits", { p_token_hash: tokens.get(a.id)!.hash });
    expect(error).toBeNull();
    expect(data).toEqual([{ items_max: limits.itemsMax, items_per_day: limits.perDay }]);
    expect((await admin.rpc("capture_token_limits", { p_token_hash: sha256("no such token") })).data).toEqual([]);
    expect((await a.client.rpc("capture_token_limits", { p_token_hash: tokens.get(a.id)!.hash })).error).not.toBeNull();
    expect((await anon.rpc("capture_token_limits", { p_token_hash: tokens.get(a.id)!.hash })).error).not.toBeNull();
  });

  it("answers nothing for a revoked token", async () => {
    const hash = sha256(randomUUID());
    await admin.from("capture_tokens").insert({ user_id: a.id, token_hash: hash, label: "old", revoked_at: new Date().toISOString() });
    expect((await admin.rpc("capture_token_limits", { p_token_hash: hash })).data).toEqual([]);
  });
});

describe("the capture endpoint's answers", () => {
  it("answers a session at today's limit with 429 daily_limit, its number and the reset, and B with 201", async () => {
    await standAt(a, 0, limits.perDay);
    const response = await withJar(a.jar, () => captureRoute(pageRequest("/api/capture", { kind: "note", note: "one more", id: randomUUID() }, a)));
    expect(response.status).toBe(429);
    const body = await response.json();
    expect(body).toMatchObject({ error: "daily_limit", limit: limits.perDay });
    expect(Date.parse(body.resetsAt)).toBeGreaterThan(Date.now());
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    const fine = await withJar(b.jar, () => captureRoute(pageRequest("/api/capture", { kind: "note", note: "b's", id: randomUUID() }, b)));
    expect(fine.status).toBe(201);
  });

  // A real token through the real route, at the default CAPTURE_TOKEN_DAILY_CAP of 50, which equals the daily limit:
  // the account's limit is checked first, so the day's limit is named with its number and time.
  it("answers a real token at today's limit, with the default token ceiling, as daily_limit with its number and time", async () => {
    delete process.env.CAPTURE_TOKEN_DAILY_CAP;
    const issued = await withJar(a.jar, () => createToken(a.id, "default cap"));
    if (!issued.ok) throw new Error(`issue: ${issued.error}`);
    await standAt(a, 0, limits.perDay);
    const response = await captureRoute(tokenRequest(issued.token, { kind: "note", note: "from a shortcut" }));
    expect(response.status).toBe(429);
    const body = await response.json();
    expect(body).toEqual({
      error: "daily_limit",
      message: "This account has reached its daily limit of new items. Try again after the time in resetsAt.",
      limit: limits.perDay,
      resetsAt: nextMidnight(),
    });
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    // All 50 of today's being token captures makes no difference: the same answer at 49 + 1.
    await standAt(a, 0, limits.perDay - 1);
    expect((await captureRoute(tokenRequest(issued.token, { kind: "note", note: "the last one" }))).status).toBe(201);
    expect((await (await captureRoute(tokenRequest(issued.token, { kind: "note", note: "one more" }))).json()).error).toBe("daily_limit");
  });

  it("answers a real token at a lower token ceiling as over_limit, with that ceiling and the same time", async () => {
    process.env.CAPTURE_TOKEN_DAILY_CAP = "3";
    try {
      const issued = await withJar(a.jar, () => createToken(a.id, "low cap"));
      if (!issued.ok) throw new Error(`issue: ${issued.error}`);
      await standAt(a, 0, 3);
      const response = await captureRoute(tokenRequest(issued.token, { kind: "note", note: "from a shortcut" }));
      expect(response.status).toBe(429);
      expect(await response.json()).toEqual({
        error: "over_limit",
        message: "This account has reached today's limit for saving with a token. Try again after the time in resetsAt.",
        limit: 3,
        resetsAt: nextMidnight(),
      });
      expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
      // The account's own saves are not held back by the token's ceiling.
      expect((await sessionInsert(a)).error).toBeNull();
    } finally {
      delete process.env.CAPTURE_TOKEN_DAILY_CAP;
    }
  });

  it("answers a session with a full library with 429 item_limit and its number", async () => {
    await standAt(a, limits.itemsMax);
    const response = await withJar(a.jar, () => captureRoute(pageRequest("/api/capture", { kind: "link", url: "https://example.com/x", id: randomUUID() }, a)));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "item_limit", limit: limits.itemsMax });
    expect(response.headers.get("retry-after")).toBeNull();
  });
});
