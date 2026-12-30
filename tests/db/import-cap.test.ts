import { createHash, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, PNG, signInWithCode, type TestUser } from "./helpers";
import { SEALED_SHAPE, tokenSaveArgs } from "./queue-helpers";
import { storeSealedImage } from "./sealed-files";

// The import cap (USE-189, decision 172, threats 205 and 108): an imported
// image's save is refused once the day's new items, every way of saving
// counted, reach four fifths of the day's limit (40 of 50), so the last 10
// stay open to the add sheet, the share sheet and capture tokens. Checked in
// the items insert trigger after the day's limit and the library's, under
// the account's own lock. Every test runs as two accounts: what A does never
// counts for B. The numbers are read from the database, never assumed here.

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

const sql = postgres(local.dbUrl, { max: 6, onnotice: () => {} });

let a: SessionUser;
let b: SessionUser;
let limits: { itemsMax: number; perDay: number; cap: number };
/** The hash of a capture token of each account's, for the token path. */
const tokens = new Map<string, string>();

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const utcToday = () => new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("cap-a"), createUserWithData("cap-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
  const [row] = await sql`select l.items_max, l.items_per_day, private.import_cap(l.items_per_day) as import_cap from private.account_limits() l`;
  limits = { itemsMax: row.items_max, perDay: row.items_per_day, cap: row.import_cap };
  for (const user of [a, b]) {
    const hash = sha256(randomUUID());
    const { error } = await admin.from("capture_tokens").insert({ user_id: user.id, token_hash: hash, label: "cap" });
    if (error) throw new Error(`token: ${error.message}`);
    tokens.set(user.id, hash);
  }
  // The two items each account starts with went in with the service key, which counts them in the day.
  await sql`delete from public.usage where user_id in (${a.id}, ${b.id})`;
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

/** Set `user`'s day to `captures` other saves and `imported` imported images, with no items behind them. */
async function setDay(user: TestUser, captures: number, imported = 0) {
  await sql`delete from public.usage where user_id = ${user.id}`;
  if (captures + imported > 0) {
    await sql`insert into public.usage (user_id, day, captures, imported) values (${user.id}, ${utcToday()}::date, ${captures}, ${imported})`;
  }
}

/** Give `user` `total` items, the two every test account starts with counted. The filler goes in with the service key, as "don't analyze". */
async function fillLibrary(user: TestUser, total: number) {
  const missing = total - (await countItems(user));
  for (let done = 0; done < missing; done += 200) {
    const rows = Array.from({ length: Math.min(200, missing - done) }, () => ({ user_id: user.id, kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true }));
    const { error } = await admin.from("items").insert(rows);
    if (error) throw new Error(`filler: ${error.message}`);
  }
}

const countItems = async (user: TestUser) => (await sql`select count(*)::int as n from public.items where user_id = ${user.id}`)[0].n as number;
const day = async (user: TestUser) => {
  const [row] = await sql`
    select coalesce(sum(captures), 0)::int as captures, coalesce(sum(imported), 0)::int as imported
      from public.usage where user_id = ${user.id} and day = ${utcToday()}::date`;
  return { captures: row.captures as number, imported: row.imported as number };
};
const leftovers = async (id: string) => {
  const [row] = await sql`select (select count(*) from public.jobs where item_id = ${id})::int as jobs, (select count(*) from public.image_cleanups where item_id = ${id})::int as cleanups`;
  return { ...row };
};

/** How a save ended: `code` is null when it was saved, else the database's code or the token path's answer. */
type Save = { id: string; code: string | null; details: string | null };

/** One row inserted with `client`, a session of the account's own: the database API, as the app's pages save. */
function insert(client: SupabaseClient, row: Record<string, unknown> & { id: string }): Promise<Save> {
  return Promise.resolve(client.from("items").insert(row)).then(({ error }) => ({ id: row.id, code: error?.code ?? null, details: error?.details ?? null }));
}

/** The add sheet's save: a note. Its note is of the sealed shape: the limits never read it. */
const note = (user: TestUser) => insert(user.client, { id: randomUUID(), kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true });

/** The share sheet's save: an image that names no import. No file is needed for the trigger. */
const sharedImage = (user: TestUser) => {
  const id = randomUUID();
  return insert(user.client, { id, kind: "image", file_path: `${user.id}/${id}.png`, skip_ai: true });
};

/** An import's save: an image of `importId`, with the account's own session, or another tab or device of it. */
const imported = (user: TestUser, importId: string, client: SupabaseClient = user.client) => {
  const id = randomUUID();
  return insert(client, { id, kind: "image", file_path: `${user.id}/${id}.png`, import_id: importId });
};

/** A save with the account's capture token, as the token path makes it: never an import. */
const tokenSave = async (user: TestUser): Promise<Save> => {
  const id = randomUUID();
  const { data, error } = await admin.rpc("capture_with_token", tokenSaveArgs(tokens.get(user.id)!, { p_id: id, p_skip_ai: true, p_daily_cap: 1000 }));
  if (error) throw new Error(`capture_with_token: ${error.message}`);
  return { id, code: data === "created" ? null : String(data), details: null };
};

const savedCount = (saves: Save[]) => saves.filter((save) => save.code === null).length;

/** Another tab of `user`'s: a second client with the same session's token. */
async function anotherTab(user: TestUser): Promise<SupabaseClient> {
  const token = (await user.client.auth.getSession()).data.session?.access_token;
  if (!token) throw new Error("another tab: no session");
  return createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { authorization: `Bearer ${token}` } } });
}

/** Another device of `user`'s: a session of its own. */
async function anotherDevice(user: TestUser): Promise<SupabaseClient> {
  const email = (await admin.auth.admin.getUserById(user.id)).data.user?.email;
  if (!email) throw new Error("another device: no email");
  return signInWithCode(email);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Until a save of `user`'s waits on the account's own lock, held elsewhere. */
async function waitForLockWaiter(user: TestUser) {
  for (let tries = 0; tries <= 100; tries += 1) {
    const [{ n }] = await sql`
      select count(*)::int as n from pg_catalog.pg_locks l
       where l.locktype = 'advisory' and l.objsubid = 1 and not l.granted
         and l.classid = ((private.item_limit_lock_key(${user.id}::uuid) >> 32) & 4294967295)::bigint::oid
         and l.objid = (private.item_limit_lock_key(${user.id}::uuid) & 4294967295)::bigint::oid`;
    if (n === 1) return;
    await pause(50);
  }
  throw new Error("no save waited on the account's lock");
}

/** Until `atLeast` of the Data API's calls wait on a lock. */
async function waitForWaitingCalls(atLeast: number) {
  for (let tries = 0; tries <= 300; tries += 1) {
    const [{ n }] = await sql`select count(*)::int as n from pg_stat_activity where usename = 'authenticator' and wait_event_type = 'Lock'`;
    if (n >= atLeast) return;
    await pause(50);
  }
  throw new Error(`fewer than ${atLeast} calls waited on a lock`);
}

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

/** A new import of `user`'s, through the app. "Don't analyze" unless `skipAi` is false. */
async function newImport(user: SessionUser, skipAi = true): Promise<string> {
  const id = randomUUID();
  const response = await withJar(user.jar, () => createImportRoute(pageRequest("/api/imports", { id, skipAi }, user)));
  expect(response.status).toBe(201);
  return id;
}

describe("the cap itself", () => {
  it("is four fifths of the day's limit, rounded down: the owner's numbers, in the database", async () => {
    expect(limits).toEqual({ itemsMax: 500, perDay: 50, cap: 40 });
    const rows = await sql`select d, private.import_cap(d) as cap from unnest(array[50, 30, 100, 1, 0, -5, 2147483647]::integer[]) as d`;
    expect(rows.map((row) => [row.d, row.cap])).toEqual([
      [50, 40],
      [30, 24],
      [100, 80],
      [1, 0],
      [0, 0],
      [-5, 0],
      [2147483647, 1717986917],
    ]);
  });

  it("can't be called by any account, a visitor or the service key: only the database's own functions use it", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      const [{ allowed }] = await sql`select pg_catalog.has_function_privilege(${role}, 'private.import_cap(integer)', 'execute') as allowed`;
      expect(allowed, role).toBe(false);
    }
    const [{ owner }] = await sql`select pg_catalog.has_function_privilege('postgres', 'private.import_cap(integer)', 'execute') as owner`;
    expect(owner).toBe(true);
  });
});

describe("an import's saves", () => {
  it("stop at the cap: the next is refused with TI005 and the cap, and leaves no item, job, clean-up row or count behind", async () => {
    const quiet = await newImport(a);
    for (let n = 0; n < limits.cap; n += 1) expect(await imported(a, quiet)).toMatchObject({ code: null });
    // An import that is read: a save of it would have queued a job.
    const analyzed = await newImport(a, false);
    const refused = await imported(a, analyzed);
    expect(refused).toMatchObject({ code: "TI005", details: String(limits.cap) });
    expect(await leftovers(refused.id)).toEqual({ jobs: 0, cleanups: 0 });
    expect(await countItems(a)).toBe(2 + limits.cap);
    expect(await day(a)).toEqual({ captures: 0, imported: limits.cap });
    expect(await imported(a, quiet)).toMatchObject({ code: "TI005" });
  });

  it("leave the day's last 10 to the add sheet, the share sheet and tokens, which are refused only at the day's limit", async () => {
    const importId = await newImport(a);
    for (let n = 0; n < limits.cap; n += 1) expect(await imported(a, importId)).toMatchObject({ code: null });
    expect(await imported(a, importId)).toMatchObject({ code: "TI005" });
    const ways = [() => note(a), () => sharedImage(a), () => tokenSave(a)];
    for (let n = 0; n < limits.perDay - limits.cap; n += 1) expect(await ways[n % ways.length]()).toMatchObject({ code: null });
    expect(await day(a)).toEqual({ captures: limits.perDay - limits.cap, imported: limits.cap });
    expect(await note(a)).toMatchObject({ code: "TI003", details: String(limits.perDay) });
    expect(await sharedImage(a)).toMatchObject({ code: "TI003", details: String(limits.perDay) });
    expect(await tokenSave(a)).toMatchObject({ code: "daily_limit" });
    // A full day answers an import as it answers every save.
    expect(await imported(a, importId)).toMatchObject({ code: "TI003", details: String(limits.perDay) });
    expect(await countItems(a)).toBe(2 + limits.perDay);
  });

  it("count what was saved earlier today: after 12 other saves an import takes 28, and the day's last 10 stay open", async () => {
    for (let n = 0; n < 12; n += 1) expect(await note(a)).toMatchObject({ code: null });
    const importId = await newImport(a);
    const saves: Save[] = [];
    for (let n = 0; n < 30; n += 1) saves.push(await imported(a, importId));
    expect(saves.slice(0, limits.cap - 12).every((save) => save.code === null)).toBe(true);
    expect(saves.slice(limits.cap - 12).map((save) => save.code)).toEqual(["TI005", "TI005"]);
    for (let n = 0; n < limits.perDay - limits.cap; n += 1) expect(await note(a)).toMatchObject({ code: null });
    expect(await note(a)).toMatchObject({ code: "TI003" });
    expect(await day(a)).toEqual({ captures: 12 + limits.perDay - limits.cap, imported: limits.cap - 12 });
  });

  it("leave a day with no import as it was: every other way of saving uses all 50, and only an import's save is refused past the cap", async () => {
    const importId = await newImport(a);
    const ways = [() => note(a), () => sharedImage(a), () => tokenSave(a)];
    for (let n = 0; n < limits.perDay; n += 1) {
      expect(await ways[n % ways.length]()).toMatchObject({ code: null });
      // Refused, and not counted: the day still has no import.
      if (n === limits.cap + 2) expect(await imported(a, importId)).toMatchObject({ code: "TI005" });
    }
    expect(await day(a)).toEqual({ captures: limits.perDay, imported: 0 });
    expect(await note(a)).toMatchObject({ code: "TI003" });
    expect(await sharedImage(a)).toMatchObject({ code: "TI003" });
    expect(await tokenSave(a)).toMatchObject({ code: "daily_limit" });
  });

  it("are checked after the day's limit and the library's: the cap's code only from 40 to 49 with room in the library", async () => {
    const importId = await newImport(a);
    await setDay(a, limits.cap - 1);
    expect(await imported(a, importId)).toMatchObject({ code: null });
    await setDay(a, limits.cap);
    expect(await imported(a, importId)).toMatchObject({ code: "TI005", details: String(limits.cap) });
    await setDay(a, limits.perDay - 1);
    expect(await imported(a, importId)).toMatchObject({ code: "TI005", details: String(limits.cap) });
    await setDay(a, limits.perDay);
    expect(await imported(a, importId)).toMatchObject({ code: "TI003", details: String(limits.perDay) });
    await fillLibrary(a, limits.itemsMax);
    await setDay(a, 45);
    expect(await imported(a, importId)).toMatchObject({ code: "TI004", details: String(limits.itemsMax) });
  });

  it("refuse a whole insert of several imported images that would pass the cap, and save none of them", async () => {
    const importId = await newImport(a);
    await setDay(a, limits.cap - 2);
    const rows = Array.from({ length: 3 }, () => {
      const id = randomUUID();
      return { id, kind: "image", file_path: `${a.id}/${id}.png`, import_id: importId };
    });
    expect((await a.client.from("items").insert(rows)).error).toMatchObject({ code: "TI005" });
    expect(await countItems(a)).toBe(2);
    expect(await day(a)).toEqual({ captures: limits.cap - 2, imported: 0 });
    // Two of them fit.
    expect((await a.client.from("items").insert(rows.slice(0, 2))).error).toBeNull();
    expect(await day(a)).toEqual({ captures: limits.cap - 2, imported: 2 });
  });

  it("are not held back when the service key inserts them, which the app never does for an import, and still count", async () => {
    const importId = await newImport(a);
    await setDay(a, 0, limits.cap);
    const id = randomUUID();
    expect((await admin.from("items").insert({ id, user_id: a.id, kind: "image", file_path: `${a.id}/${id}.png`, import_id: importId })).error).toBeNull();
    expect(await day(a)).toEqual({ captures: 0, imported: limits.cap + 1 });
    expect(await imported(a, importId)).toMatchObject({ code: "TI005", details: String(limits.cap) });
  });

  // The cap is read under the account's own lock, which every save takes. A
  // save of A's held open on the same day would hold A's usage row, which the
  // trigger writes before it takes the lock, so the import's save would wait
  // on the row instead (tests/db/item-limits.test.ts says why the row orders
  // saves of one day and the lock those on either side of midnight). So the
  // transaction holds the lock alone, as a save across midnight would.
  it("wait on the account's own lock while another transaction holds it, then meet the cap", async () => {
    const importId = await newImport(a);
    await setDay(a, limits.cap);
    let save: Promise<Save> | undefined;
    await sql.begin(async (tx) => {
      await tx`select pg_catalog.pg_advisory_xact_lock(private.item_limit_lock_key(${a.id}::uuid))`;
      save = imported(a, importId);
      await waitForLockWaiter(a);
    });
    expect(await save).toMatchObject({ code: "TI005", details: String(limits.cap) });
    expect(await day(a)).toEqual({ captures: limits.cap, imported: 0 });
  });
});

describe("imports at the same moment", () => {
  it("two tabs of one import share one cap: exactly 40 of 60 saves sent at once, then the day's last 10 for other saves", async () => {
    const importId = await newImport(a);
    const tab = await anotherTab(a);
    const saves = await Promise.all(Array.from({ length: 60 }, (_, n) => imported(a, importId, n % 2 === 0 ? a.client : tab)));
    expect(savedCount(saves)).toBe(limits.cap);
    expect(saves.filter((save) => save.code === "TI005")).toHaveLength(60 - limits.cap);
    expect(await day(a)).toEqual({ captures: 0, imported: limits.cap });
    expect(await countItems(a)).toBe(2 + limits.cap);
    for (let n = 0; n < limits.perDay - limits.cap; n += 1) expect(await note(a)).toMatchObject({ code: null });
    expect(await note(a)).toMatchObject({ code: "TI003" });
  });

  it("two devices with an import each share one cap: exactly 40 of 60 saves sent at once", async () => {
    const [first, second] = [await newImport(a), await newImport(a)];
    const device = await anotherDevice(a);
    const saves = await Promise.all(Array.from({ length: 60 }, (_, n) => (n % 2 === 0 ? imported(a, first) : imported(a, second, device))));
    expect(savedCount(saves)).toBe(limits.cap);
    expect(saves.filter((save) => save.code === "TI005")).toHaveLength(60 - limits.cap);
    const [held] = await sql`select count(*)::int as n from public.items where user_id = ${a.id} and import_id in (${first}, ${second})`;
    expect(held.n).toBe(limits.cap);
    expect(await day(a)).toEqual({ captures: 0, imported: limits.cap });
  });

  // A's lock is held while every save is sent, the imported ones first, with
  // one more of them waiting than the cap lets in: without the cap the
  // imports, ahead in the line, would take more than 5. The first waits on
  // the lock and the others on the day's row behind it, as many as the Data
  // API has connections for. Each is an import of its own, as from many tabs: saves
  // of one import also wait on its row, which would put the others first.
  it("imports and other saves at once, from 35: the day ends at exactly 50, imports take at most 5, and only the day refuses other saves", async () => {
    const importIds = await Promise.all(Array.from({ length: 30 }, () => newImport(a)));
    await setDay(a, 35);
    let importSaves: Promise<Save[]> | undefined;
    let otherSaves: Promise<Save[]> | undefined;
    await sql.begin(async (tx) => {
      await tx`select pg_catalog.pg_advisory_xact_lock(private.item_limit_lock_key(${a.id}::uuid))`;
      importSaves = Promise.all(importIds.map((importId) => imported(a, importId)));
      await waitForLockWaiter(a);
      await waitForWaitingCalls(limits.cap - 35 + 1);
      otherSaves = Promise.all(Array.from({ length: 15 }, (_, n) => [() => tokenSave(a), () => note(a), () => sharedImage(a)][n % 3]()));
      // Too short only means fewer of these wait together: no line below depends on it.
      await pause(500);
    });
    const [imports, others] = [await importSaves!, await otherSaves!];
    const importsIn = savedCount(imports);
    expect(importsIn).toBeLessThanOrEqual(limits.cap - 35);
    expect(imports.filter((save) => save.code !== null).every((save) => save.code === "TI005" || save.code === "TI003")).toBe(true);
    expect(savedCount(others)).toBe(limits.perDay - 35 - importsIn);
    expect(others.filter((save) => save.code !== null).every((save) => save.code === "TI003" || save.code === "daily_limit")).toBe(true);
    expect(await day(a)).toEqual({ captures: limits.perDay - importsIn, imported: importsIn });
  });
});

describe("two accounts", () => {
  it("never count one account's saves for the other: A and B import 45 each at once, and each takes exactly 40", async () => {
    const [mine, theirs] = await Promise.all([newImport(a), newImport(b)]);
    const saves = await Promise.all(Array.from({ length: 90 }, (_, n) => (n % 2 === 0 ? imported(a, mine) : imported(b, theirs))));
    expect(savedCount(saves.filter((_, n) => n % 2 === 0))).toBe(limits.cap);
    expect(savedCount(saves.filter((_, n) => n % 2 === 1))).toBe(limits.cap);
    expect(await day(a)).toEqual({ captures: 0, imported: limits.cap });
    expect(await day(b)).toEqual({ captures: 0, imported: limits.cap });
  });

  it("A at the cap holds back neither B's import nor B's other saves, and each account's my_limits shows its own day", async () => {
    const mine = await newImport(a);
    await setDay(a, 0, limits.cap);
    expect(await imported(a, mine)).toMatchObject({ code: "TI005" });
    const theirs = await newImport(b);
    expect(await imported(b, theirs)).toMatchObject({ code: null });
    expect(await note(b)).toMatchObject({ code: null });
    expect(await tokenSave(b)).toMatchObject({ code: null });
    expect(await day(b)).toEqual({ captures: 2, imported: 1 });
    expect((await a.client.rpc("my_limits")).data[0]).toMatchObject({ items_today: limits.cap, items_per_day: limits.perDay, import_cap: limits.cap });
    expect((await b.client.rpc("my_limits")).data[0]).toMatchObject({ items_today: 3, items_per_day: limits.perDay, import_cap: limits.cap });
  });
});

describe("my_limits", () => {
  // Made again with the new column, so its grants were stated again: still only for signed-in users.
  it("carries the cap after the day's limit, for the caller only, and still answers no visitor or service role", async () => {
    await setDay(a, 7, 5);
    await setDay(b, 1);
    const mine = await a.client.rpc("my_limits");
    expect(mine.error).toBeNull();
    expect(mine.data).toHaveLength(1);
    expect(mine.data[0]).toMatchObject({ items_today: 12, items_per_day: limits.perDay, import_cap: limits.cap });
    expect((await b.client.rpc("my_limits")).data).toEqual([expect.objectContaining({ items_today: 1, import_cap: limits.cap })]);
    const [{ result }] = await sql`select pg_catalog.pg_get_function_result('public.my_limits()'::regprocedure) as result`;
    expect(result).toBe(
      "TABLE(items bigint, items_max integer, items_today integer, items_per_day integer, import_cap integer, files_bytes bigint, files_bytes_max bigint, resets_at timestamp with time zone)",
    );
    expect((await anon.rpc("my_limits")).error).not.toBeNull();
    expect((await admin.rpc("my_limits")).error).not.toBeNull();
    for (const [role, allowed] of [
      ["anon", false],
      ["authenticated", true],
      ["service_role", false],
    ] as const) {
      const [row] = await sql`select pg_catalog.has_function_privilege(${role}, 'public.my_limits()', 'execute') as allowed`;
      expect(row.allowed, role).toBe(allowed);
    }
  });
});

describe("a capture token", () => {
  it("can never save as an import, so its saves keep the day's last 10", async () => {
    const [{ args }] = await sql`
      select string_agg(pg_catalog.pg_get_function_identity_arguments(p.oid), ' | ') as args
        from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'capture_with_token'`;
    expect(args).toMatch(/p_token_hash/);
    expect(args).not.toMatch(/import/i);
    const importId = await newImport(a);
    await setDay(a, 5, limits.cap);
    expect(await imported(a, importId)).toMatchObject({ code: "TI005" });
    const saved = await tokenSave(a);
    expect(saved.code).toBeNull();
    expect((await sql`select import_id from public.items where id = ${saved.id}`)[0].import_id).toBeNull();
    expect(await day(a)).toEqual({ captures: 6, imported: limits.cap });
  });
});

describe("the capture endpoint", () => {
  it("answers an import's confirm at the cap with 429 import_cap, the cap, the reset and Retry-After; a repeat as saved; and other saves with 201", async () => {
    const importId = await newImport(a);
    await setDay(a, limits.cap - 1);
    const confirm = (id: string) => withJar(a.jar, () => captureRoute(pageRequest("/api/capture", { kind: "image", id, contentType: "image/png", importId }, a)));
    const [first, second] = [randomUUID(), randomUUID()];
    for (const id of [first, second]) await storeSealedImage(admin, `${a.id}/${id}.png`, a.id, id, PNG);

    expect((await confirm(first)).status).toBe(201);
    const refused = await confirm(second);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({
      error: "import_cap",
      message: "This import has reached the part of today's new items that imports can use. The rest of the day is kept for other saves. Try again after the time in resetsAt.",
      limit: limits.cap,
      resetsAt: nextMidnight(),
    });
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await admin.from("items").select("id").eq("id", second)).data).toEqual([]);

    // A repeat of the saved one is answered as saved, not refused.
    const again = await confirm(first);
    expect(again.status).toBe(200);
    expect((await again.json()).status).toBe("saved");

    // The day's last 10 are open to a link from the add sheet and a note from a token.
    const link = await withJar(a.jar, () => captureRoute(pageRequest("/api/capture", { kind: "link", url: "https://example.com/later", id: randomUUID() }, a)));
    expect(link.status).toBe(201);
    const issued = await withJar(a.jar, () => createToken(a.id, "cap"));
    if (!issued.ok) throw new Error(`issue: ${issued.error}`);
    expect((await captureRoute(tokenRequest(issued.token, { kind: "note", note: "from a shortcut" }))).status).toBe(201);
    expect(await day(a)).toEqual({ captures: limits.cap + 1, imported: 1 });
  });
});
