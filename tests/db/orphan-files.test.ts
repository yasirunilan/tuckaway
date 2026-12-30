import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { isInOwnFolder } from "@/lib/storage-path";
import { WEBP_SAMPLE } from "@/lib/worker/enrichers/image-samples";
import { createWorkerLogger } from "@/lib/worker/log";
import { ORPHAN_LIMITS, runOrphanLane, type OrphanCaps } from "@/lib/worker/orphans";
import { createQueue, type OrphanQueue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { A, B, FILE, REFUSED_PATHS } from "../storage-path-cases";
import { cookieHeader, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createAccount, createUserWithData, deleteAccount, parkQueuedJobs, PNG, signInWithCode, type TestUser } from "./helpers";
import { SEALED_LABEL, sealImage, sealSmallImage } from "./sealed-files";

// The sweep of uploaded files that never became items (USE-28), and the
// confirm deadline that makes it safe, against the local database and file
// storage. One test or group per line of the issue's "Done when".
//
// A is the owner whose old unconfirmed upload goes. B is the other account:
// in every cross-account test B has an old unconfirmed upload, an old
// confirmed file and a young upload, and something of A's really is removed,
// so no test passes on an empty bucket.
//
// Files are aged by moving `storage.objects.created_at` back, as the database
// owner. The sweep's list of accounts reaches every account on the stack, so
// this file runs alone (tests/db/stack-alone.json), and every sweep here is
// held to this file's own accounts: it never removes another test's or a
// developer's files on a shared stack.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
// A capture would start a worker run after its reply; nothing here wants one.
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { proxy } = await import("@/proxy");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { createToken } = await import("@/lib/tokens/manage");

const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });
const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

let a: SessionUser;
let b: SessionUser;
let tokenA: string;
const others: string[] = [];
/** Accounts deleted with their folders kept, for the tests of USE-89; their files are removed at the end. */
const deleted: string[] = [];

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("orphans-alice"), createUserWithData("orphans-bob")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
  const issued = await withJar(a.jar, () => createToken(a.id, "alice's phone"));
  if (!issued.ok) throw new Error(`token: ${issued.error}`);
  tokenA = issued.token;
}, 60_000);

afterEach(async () => {
  // Every file and item a test added; each account's seed item and its file stay.
  for (const user of [a, b]) {
    const { error } = await admin.from("items").delete().eq("user_id", user.id).not("id", "in", `(${user.itemId},${user.imageItemId})`);
    if (error) throw new Error(`delete items: ${error.message}`);
    const names = (await namesIn(user.id)).filter((name) => name !== user.filePath);
    await removeEverywhere(names);
  }
  await parkQueuedJobs(a, b);
});

afterAll(async () => {
  for (const id of [a.id, b.id, ...deleted]) await removeEverywhere(await namesIn(id));
  await Promise.all([deleteAccount(a.id), deleteAccount(b.id), ...others.map((id) => deleteAccount(id))]);
  await sql.end();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Every name the bucket holds in this folder, straight from the database. */
async function namesIn(userId: string): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`select name from storage.objects where bucket_id = 'items' and starts_with(name, ${`${userId}/`}) order by name collate "C"`;
  return rows.map((row) => row.name);
}

async function stored(path: string): Promise<boolean> {
  const [row] = await sql<{ n: number }[]>`select count(*)::int as n from storage.objects where bucket_id = 'items' and name = ${path}`;
  return row.n === 1;
}

/**
 * Remove files through the Storage API, and any row the API cannot reach
 * (one planted with a name storage would refuse) through the database, as
 * the database owner, for cleaning up only.
 */
async function removeEverywhere(names: string[]) {
  if (names.length === 0) return;
  const appNames = names.filter((name) => /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(png|jpg|webp)$/.test(name));
  if (appNames.length > 0) await admin.storage.from("items").remove(appNames);
  await sql.begin(async (tx) => {
    await tx`select set_config('storage.allow_delete_query', 'true', true)`;
    await tx`delete from storage.objects where bucket_id = 'items' and name = any(${names})`;
  });
}

/** A file in the user's folder, uploaded by the user's own session, sealed and labelled as the app stores it (USE-140). */
async function upload(user: TestUser, id: string = randomUUID()): Promise<string> {
  const path = `${user.id}/${id}.png`;
  const { error } = await user.client.storage.from("items").upload(path, await sealImage(user.id, id, PNG), { contentType: SEALED_LABEL });
  if (error) throw new Error(`upload: ${error.message}`);
  return path;
}

/** Make the file look as if it was uploaded this long ago, by the database's clock. */
async function age(path: string, interval: string) {
  const rows = await sql`update storage.objects set created_at = now() - ${interval}::interval where bucket_id = 'items' and name = ${path} returning name`;
  if (rows.length !== 1) throw new Error("age: no such file");
}

/**
 * The real queue, with its list of accounts held to `users`, live or deleted.
 * The listing and the removal are the real ones.
 */
function scopedQueue(users: { id: string }[], overrides: Partial<OrphanQueue> = {}): OrphanQueue {
  const real = createQueue(admin);
  const ids = new Set(users.map((user) => user.id));
  return {
    orphanOwners: async (limit) => (await real.orphanOwners(50)).filter((id) => ids.has(id)).slice(0, limit),
    listOrphans: real.listOrphans,
    removeFiles: real.removeFiles,
    ...overrides,
  };
}

async function sweep(queue: OrphanQueue, caps?: OrphanCaps) {
  const counts = { orphansRemoved: 0, orphansNotRemoved: 0 };
  const lines: string[] = [];
  await runOrphanLane({ queue, log: createWorkerLogger((line) => void lines.push(line)), now: Date.now }, { open: () => true, caps }, counts);
  return { counts, lines };
}

type Who = { token: string } | { session: SessionUser };
const ROUTES = { "/api/capture": captureRoute, "/api/capture/upload": uploadRoute } as const;

/** One request the way the app receives it: through the proxy, then the route. */
async function send(path: keyof typeof ROUTES, body: unknown, who: Who, image?: { id: string; bytes: Uint8Array }): Promise<Response> {
  // An image's upload (USE-101) carries its bytes, its type and its id.
  const headers = new Headers({ host: HOST, "content-type": image ? "image/png" : "application/json" });
  if ("token" in who) headers.set("authorization", `Bearer ${who.token}`);
  else {
    headers.set("cookie", cookieHeader(who.session.jar));
    headers.set("origin", SITE);
  }
  const url = image ? `${SITE}${path}?id=${image.id}` : `${SITE}${path}`;
  const request = new NextRequest(url, { method: "POST", headers, body: image ? (Buffer.from(image.bytes) as BodyInit) : JSON.stringify(body) });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  return withJar("session" in who ? who.session.jar : undefined, () => ROUTES[path](request));
}

const confirm = (id: string, who: Who) => send("/api/capture", { kind: "image", id, contentType: "image/png" }, who);

/** Everything the database holds for one item id: the item, its jobs, its clean-up row. */
async function traces(id: string) {
  const [row] = await sql<{ items: number; jobs: number; cleanups: number }[]>`
    select (select count(*)::int from public.items where id = ${id}) as items,
           (select count(*)::int from public.jobs where item_id = ${id}) as jobs,
           (select count(*)::int from public.image_cleanups where item_id = ${id}) as cleanups`;
  return { ...row };
}

async function usageOf(user: TestUser) {
  const rows = await sql<{ captures: number; imported: number }[]>`select coalesce(sum(captures), 0)::int as captures, coalesce(sum(imported), 0)::int as imported from public.usage where user_id = ${user.id}`;
  return { ...rows[0] };
}

/** One account's rows a sweep must never change, field by field. */
async function snapshot(user: TestUser) {
  const items = await sql`select id, kind, status, file_path, user_note_sealed, skip_ai, updated_at from public.items where user_id = ${user.id} order by id`;
  return { items: items.map((row) => ({ ...row })), files: await namesIn(user.id) };
}

// ---------------------------------------------------------------------------
// Done when 1: a file in the items bucket that is older than 24 hours and
// has no item pointing at it is deleted by a scheduled run.
// ---------------------------------------------------------------------------

describe("an old file with no item", () => {
  it("is removed by a worker run with the sweep on, and storage no longer has it", async () => {
    const path = await upload(a);
    await age(path, "25 hours");

    const result = await runWorker({
      queue: createQueue(admin),
      orphans: scopedQueue([a]),
      // No kind of item to handle: this run claims no job and makes no AI call.
      enrichers: {},
      createAi: () => ({}) as AiAdapter,
      readBudget: () => FAR_CEILINGS,
      now: Date.now,
      log: () => {},
    });

    expect(result).toMatchObject({ status: "ok", claimed: 0, orphansRemoved: 1, orphansNotRemoved: 0 });
    expect(await stored(path)).toBe(false);
    expect((await admin.storage.from("items").download(path)).error).not.toBeNull();
    // The account's confirmed file is still there.
    expect(await stored(a.filePath)).toBe(true);
  });

  it("is not removed by a run that was not given the sweep, as after a capture", async () => {
    const path = await upload(a);
    await age(path, "25 hours");
    const result = await runWorker({ queue: createQueue(admin), enrichers: {}, createAi: () => ({}) as AiAdapter, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {} });
    expect(result).toMatchObject({ orphansRemoved: 0 });
    expect(await stored(path)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Done when 2: a file that an item points at is never deleted, whatever its age.
// ---------------------------------------------------------------------------

describe("a file an item points at", () => {
  it("is kept at 30 days old, while an old file beside it with no item goes", async () => {
    await age(a.filePath, "30 days");
    const orphan = await upload(a);
    await age(orphan, "30 days");

    const { counts } = await sweep(scopedQueue([a]));

    expect(counts.orphansRemoved).toBe(1);
    expect(await stored(orphan)).toBe(false);
    expect(await stored(a.filePath)).toBe(true);
  });

  it("is kept when it was saved at 22 hours old and is then 48 hours old", async () => {
    const id = randomUUID();
    const path = await upload(a, id);
    await age(path, "22 hours");
    expect((await confirm(id, { session: a })).status).toBe(201);
    await age(path, "48 hours");

    const { counts } = await sweep(scopedQueue([a]));

    expect(counts).toEqual({ orphansRemoved: 0, orphansNotRemoved: 0 });
    expect(await stored(path)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Done when 3: a file younger than 24 hours is never deleted, so an upload
// still waiting for its confirm step is safe.
// ---------------------------------------------------------------------------

describe("a file younger than 24 hours", () => {
  it("is kept at 1 hour and at 23 hours 55 minutes, while one at 24 hours 5 minutes goes", async () => {
    const [young, nearly, old] = await Promise.all([upload(a), upload(a), upload(a)]);
    await age(young, "1 hour");
    await age(nearly, "23 hours 55 minutes");
    await age(old, "24 hours 5 minutes");

    const { counts } = await sweep(scopedQueue([a]));

    expect(counts.orphansRemoved).toBe(1);
    expect(await stored(old)).toBe(false);
    expect(await stored(young)).toBe(true);
    expect(await stored(nearly)).toBe(true);
  });

  it("is kept when it was just uploaded", async () => {
    const path = await upload(a);
    await sweep(scopedQueue([a]));
    expect(await stored(path)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The confirm deadline: what makes the 24-hour rule safe. An item may name a
// stored file only within 23 hours of its upload, by every route.
// ---------------------------------------------------------------------------

describe("the confirm deadline", () => {
  it("refuses a session's confirm of a file uploaded 23.5 hours ago with 409 upload_expired, and saves nothing", async () => {
    const id = randomUUID();
    const path = await upload(a, id);
    await age(path, "23 hours 30 minutes");
    const before = await usageOf(a);

    const response = await confirm(id, { session: a });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "upload_expired", message: "This upload is too old to save. Start again with a new id." });
    expect(await traces(id)).toEqual({ items: 0, jobs: 0, cleanups: 0 });
    expect(await usageOf(a)).toEqual(before);
    expect(await stored(path)).toBe(true);
  });

  it("refuses a capture token's confirm the same way, and saves nothing", async () => {
    const id = randomUUID();
    const path = await upload(a, id);
    await age(path, "23 hours 30 minutes");
    const before = await usageOf(a);

    const response = await confirm(id, { token: tokenA });

    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("upload_expired");
    expect(await traces(id)).toEqual({ items: 0, jobs: 0, cleanups: 0 });
    expect(await usageOf(a)).toEqual(before);
  });

  it("refuses an insert made directly through the database API, by the owner and with the service key", async () => {
    const id = randomUUID();
    const path = await upload(a, id);
    await age(path, "23 hours 30 minutes");

    const own = await a.client.from("items").insert({ id, kind: "image", file_path: path });
    const service = await admin.from("items").insert({ id, user_id: a.id, kind: "image", file_path: path });

    expect(own.error?.code).toBe("TI002");
    expect(service.error?.code).toBe("TI002");
    expect(await traces(id)).toEqual({ items: 0, jobs: 0, cleanups: 0 });
  });

  it("lets a confirm through at 22 hours, by session and by token", async () => {
    const [bySession, byToken] = [randomUUID(), randomUUID()];
    await age(await upload(a, bySession), "22 hours");
    await age(await upload(a, byToken), "22 hours");

    expect((await confirm(bySession, { session: a })).status).toBe(201);
    expect((await confirm(byToken, { token: tokenA })).status).toBe(201);
    expect((await traces(bySession)).items).toBe(1);
    expect((await traces(byToken)).items).toBe(1);
  });

  it("still answers a repeat of a confirm already saved as a repeat, however old the file", async () => {
    const id = randomUUID();
    const path = await upload(a, id);
    expect((await confirm(id, { session: a })).status).toBe(201);
    await age(path, "3 days");
    expect((await confirm(id, { session: a })).status).toBe(200);
    expect((await confirm(id, { token: tokenA })).status).toBe(200);
  });

  it("lets the same id be uploaded and saved again once the sweep has removed the expired upload", async () => {
    const id = randomUUID();
    const path = await upload(a, id);
    await age(path, "25 hours");
    expect((await confirm(id, { session: a })).status).toBe(409);
    // While the old file is there, a new upload for the same id is answered upload_exists.
    expect((await send("/api/capture/upload", null, { session: a }, { id, bytes: PNG })).status).toBe(409);

    await sweep(scopedQueue([a]));
    expect(await stored(path)).toBe(false);

    expect((await send("/api/capture/upload", null, { session: a }, { id, bytes: PNG })).status).toBe(201);
    expect((await confirm(id, { session: a })).status).toBe(201);
    expect(await traces(id)).toEqual({ items: 1, jobs: 1, cleanups: 1 });
  });
});

// ---------------------------------------------------------------------------
// Done when 4: the run works per user. It only compares a user's files with
// that user's items.
// ---------------------------------------------------------------------------

describe("one account at a time", () => {
  /** An old unconfirmed upload, an old confirmed file and a young upload. */
  async function threeFiles(user: SessionUser) {
    await age(user.filePath, "30 days");
    const orphan = await upload(user);
    await age(orphan, "3 days");
    const young = await upload(user);
    await age(young, "2 hours");
    return { orphan, young, confirmed: user.filePath };
  }

  it("lists only A's own old unconfirmed upload for A, and only B's for B", async () => {
    const filesA = await threeFiles(a);
    const filesB = await threeFiles(b);

    const { data: listedA, error } = await admin.rpc("list_orphan_files", { p_user_id: a.id, p_after: null, p_limit: 100 });
    const { data: listedB } = await admin.rpc("list_orphan_files", { p_user_id: b.id, p_after: null, p_limit: 100 });

    expect(error).toBeNull();
    expect(listedA).toEqual([filesA.orphan]);
    expect(listedB).toEqual([filesB.orphan]);
  });

  it("names both accounts as having something to sweep, oldest first, and ids only", async () => {
    // Older than anything a shared stack holds, so the limit cannot cut them off.
    const orphanA = await upload(a);
    await age(orphanA, "1000 days");
    const orphanB = await upload(b);
    await age(orphanB, "999 days");

    const { data, error } = await admin.rpc("orphan_file_owners", { p_limit: 50 });

    expect(error).toBeNull();
    const mine = (data as string[]).filter((id) => id === a.id || id === b.id);
    expect(mine).toEqual([a.id, b.id]);
    expect((data as unknown[]).every((id) => typeof id === "string" && UUID.test(id) && id.length === 36)).toBe(true);
  });

  it("removes A's old unconfirmed upload and leaves every file and item of B's as it was", async () => {
    const filesA = await threeFiles(a);
    await threeFiles(b);
    const beforeB = await snapshot(b);

    const { counts } = await sweep(scopedQueue([a]));

    expect(counts).toEqual({ orphansRemoved: 1, orphansNotRemoved: 0 });
    expect(await stored(filesA.orphan)).toBe(false);
    expect(await stored(filesA.young)).toBe(true);
    expect(await stored(filesA.confirmed)).toBe(true);
    expect(await snapshot(b)).toEqual(beforeB);
    expect(beforeB.files).toHaveLength(3);
  });

  it("refuses to remove B's file when asked to for A, and asks storage nothing", async () => {
    const orphanB = await upload(b);
    await age(orphanB, "3 days");
    const asked: string[] = [];
    const real = createQueue(admin);

    expect(await real.removeFiles({ userId: a.id }, [orphanB])).toEqual({ removed: 0, refused: 1 });
    // A listing for A that names B's file anyway, as a broken database
    // would: the sweep passes it over.
    const broken = scopedQueue([a], {
      listOrphans: async (_owner, after) => (after === null ? [orphanB] : []),
      removeFiles: async (owner, paths) => {
        asked.push(...paths);
        return real.removeFiles(owner, paths);
      },
    });
    const orphanA = await upload(a);
    await age(orphanA, "3 days");
    await sweep(broken);

    expect(asked).toEqual([]);
    expect(await stored(orphanB)).toBe(true);
  });

  it("refuses both functions to visitors and to signed-in users", async () => {
    const orphanA = await upload(a);
    await age(orphanA, "3 days");
    for (const client of [anon, a.client]) {
      const owners = await client.rpc("orphan_file_owners", { p_limit: 50 });
      const listed = await client.rpc("list_orphan_files", { p_user_id: a.id, p_after: null, p_limit: 100 });
      expect(owners.error).not.toBeNull();
      expect(owners.data).toBeNull();
      expect(listed.error).not.toBeNull();
      expect(listed.data).toBeNull();
    }
    // The service role may: the refusals above are about who asks.
    expect((await admin.rpc("list_orphan_files", { p_user_id: a.id, p_after: null, p_limit: 100 })).data).toEqual([orphanA]);
  });

  it.each([
    ["owners", "orphan_file_owners", { p_limit: 0 }],
    ["owners", "orphan_file_owners", { p_limit: 51 }],
    ["owners", "orphan_file_owners", { p_limit: null }],
    ["files", "list_orphan_files", { p_user_id: null, p_after: null, p_limit: 10 }],
    ["files", "list_orphan_files", { p_user_id: randomUUID(), p_after: null, p_limit: 0 }],
    ["files", "list_orphan_files", { p_user_id: randomUUID(), p_after: null, p_limit: 101 }],
  ])("refuses a bad argument to the %s list", async (_what, fn, args) => {
    const { error } = await admin.rpc(fn, args);
    expect(error?.code).toBe("22023");
  });
});

// ---------------------------------------------------------------------------
// USE-89: the folders of deleted accounts are swept like any other. The
// account id is the folder's name; nothing is read from auth.users.
// ---------------------------------------------------------------------------

describe("the folders of deleted accounts", () => {
  /**
   * An account made and then deleted with its folder kept, holding one file
   * of each age, stored with the service key while the account lived.
   */
  async function deletedFolder(ages: string[]): Promise<{ id: string; paths: string[] }> {
    const id = await createAccount(`orphans-deleted-${randomUUID()}@example.test`);
    deleted.push(id);
    const paths: string[] = [];
    for (const interval of ages) {
      const path = `${id}/${randomUUID()}.png`;
      const { error } = await admin.storage.from("items").upload(path, PNG, { contentType: SEALED_LABEL });
      if (error) throw new Error(`upload: ${error.message}`);
      await age(path, interval);
      paths.push(path);
    }
    await deleteAccount(id, { keepFiles: true });
    return { id, paths: paths.sort() };
  }

  const listed = async (id: string) => (await admin.rpc("list_orphan_files", { p_user_id: id, p_after: null, p_limit: 100 })).data as string[];
  const owners = async () => {
    const { data, error } = await admin.rpc("orphan_file_owners", { p_limit: 50 });
    expect(error).toBeNull();
    return data as string[];
  };
  const isAccount = async (id: string) => (await sql`select 1 from auth.users where id = ${id}`).length === 1;

  // USE-115: a small copy its item records is in use while the item is there,
  // and is swept with a deleted account's folder like its original.
  it("names a deleted account whose folder holds an item's original and small copy, and not while the item records them (USE-115)", async () => {
    const email = `orphans-small-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    others.push(id);
    deleted.push(id);
    const client = await signInWithCode(email);
    const itemId = randomUUID();
    const path = `${id}/${itemId}.png`;
    const small = `${id}/${itemId}.small.webp`;
    expect((await admin.storage.from("items").upload(path, await sealImage(id, itemId, PNG), { contentType: SEALED_LABEL })).error).toBeNull();
    expect((await admin.from("items").insert({ id: itemId, user_id: id, kind: "image", status: "ready", file_path: path, skip_ai: true })).error).toBeNull();
    expect((await client.storage.from("items").upload(small, await sealSmallImage(id, itemId, WEBP_SAMPLE), { contentType: SEALED_LABEL })).error).toBeNull();
    expect((await client.rpc("attach_small_image", { p_item_id: itemId, p_extension: "webp" })).data).toBe("attached");
    // Older than anything a shared stack holds, so the limit cannot cut the account off.
    await age(path, "1000 days");
    await age(small, "1000 days");
    expect(await listed(id)).toEqual([]);
    expect(await owners()).not.toContain(id);

    await deleteAccount(id, { keepFiles: true });
    expect(await listed(id)).toEqual([path, small]);
    expect(await owners()).toContain(id);
  });

  it("sweeps a deleted account's folder: its item's file and its old upload go, and a young upload goes once it is 24 hours old", async () => {
    const d = await createUserWithData("orphans-deleted");
    others.push(d.id);
    deleted.push(d.id);
    await parkQueuedJobs(d);
    const orphan = await upload(d);
    const young = await upload(d);
    await age(d.filePath, "1000 days");
    await age(orphan, "1000 days");
    await age(young, "1 hour");
    // While the account lives, its item names its file.
    expect(await listed(d.id)).toEqual([orphan]);

    await deleteAccount(d.id, { keepFiles: true });
    expect(await isAccount(d.id)).toBe(false);

    expect(await owners()).toContain(d.id);
    expect(await listed(d.id)).toEqual([d.filePath, orphan].sort());
    const { counts } = await sweep(scopedQueue([d]));
    expect(counts).toEqual({ orphansRemoved: 2, orphansNotRemoved: 0 });
    expect(await stored(d.filePath)).toBe(false);
    expect(await stored(orphan)).toBe(false);
    expect(await stored(young)).toBe(true);

    await age(young, "24 hours 5 minutes");
    expect((await sweep(scopedQueue([d]))).counts).toEqual({ orphansRemoved: 1, orphansNotRemoved: 0 });
    expect(await namesIn(d.id)).toEqual([]);
  });

  // Done when 3: deleting account A never touches B's files. Run both ways.
  it.each([
    ["the first", 0],
    ["the second", 1],
  ])("deleting %s of two accounts never touches the other's files, and every call names one account's own folder", async (_which, goneIndex) => {
    const pair = await Promise.all([createUserWithData("orphans-pair-x"), createUserWithData("orphans-pair-y")]);
    others.push(...pair.map((user) => user.id));
    deleted.push(...pair.map((user) => user.id));
    await parkQueuedJobs(...pair);
    const files = new Map<string, { orphan: string; young: string; confirmed: string }>();
    for (const user of pair) {
      await age(user.filePath, "1000 days");
      const orphan = await upload(user);
      await age(orphan, "1000 days");
      const young = await upload(user);
      await age(young, "2 hours");
      files.set(user.id, { orphan, young, confirmed: user.filePath });
    }
    const gone = pair[goneIndex];
    const kept = pair[1 - goneIndex];
    const keptFiles = files.get(kept.id)!;
    const keptItems = (await snapshot(kept)).items;
    const bytesOf = async (path: string) => Buffer.from(await (await admin.storage.from("items").download(path)).data!.arrayBuffer());
    const keptBytes = new Map([[keptFiles.confirmed, await bytesOf(keptFiles.confirmed)], [keptFiles.young, await bytesOf(keptFiles.young)]]);

    await deleteAccount(gone.id, { keepFiles: true });

    const real = createQueue(admin);
    const calls: { owner: string; names: string[] }[] = [];
    const recording = scopedQueue(pair, {
      listOrphans: async (owner, after, limit) => {
        const names = await real.listOrphans(owner, after, limit);
        calls.push({ owner: owner.userId, names });
        return names;
      },
      removeFiles: async (owner, paths) => {
        calls.push({ owner: owner.userId, names: [...paths] });
        return real.removeFiles(owner, paths);
      },
    });
    for (let run = 0; run < 5 && (await listed(gone.id)).length > 0; run++) await sweep(recording);

    // The deleted account's folder holds only its young upload.
    expect(await namesIn(gone.id)).toEqual([files.get(gone.id)!.young]);
    // The live account keeps its item's file and its young upload, byte for
    // byte, and its items as they were; its old unconfirmed upload goes, as
    // USE-28 says.
    expect(await namesIn(kept.id)).toEqual([keptFiles.confirmed, keptFiles.young].sort());
    for (const path of [keptFiles.confirmed, keptFiles.young]) expect((await bytesOf(path)).equals(keptBytes.get(path)!)).toBe(true);
    expect((await snapshot(kept)).items).toEqual(keptItems);
    // Every listing and every removal named one account and only that
    // account's own folder, and the deleted account's files were really sent.
    expect(calls.filter((call) => call.owner === gone.id && call.names.length > 0).length).toBeGreaterThan(0);
    for (const call of calls) {
      expect([gone.id, kept.id]).toContain(call.owner);
      expect(call.names.every((name) => name.startsWith(`${call.owner}/`))).toBe(true);
    }
  }, 60_000);

  it("lists nothing that climbs out of a deleted folder, and the lane sends storage nothing of B's when told to for it", async () => {
    const d = await deletedFolder(["3 days"]);
    const planted = [`${d.id}/../${b.filePath}`, `${d.id}0/x.png`, `${d.id}-x/x.png`, `${d.id}//x.png`];
    await sql`insert into storage.objects (bucket_id, name, created_at)
              select 'items', name, now() - interval '3 days' from unnest(${planted}::text[]) as name`;
    try {
      expect(await listed(d.id)).toEqual(d.paths);

      // A listing for D that names B's file anyway, as a broken database would.
      const real = createQueue(admin);
      const asked: string[] = [];
      expect(await real.removeFiles({ userId: d.id }, [b.filePath])).toEqual({ removed: 0, refused: 1 });
      await sweep(
        scopedQueue([{ id: d.id }], {
          listOrphans: async (_owner, after) => (after === null ? [b.filePath] : []),
          removeFiles: async (owner, paths) => {
            asked.push(...paths);
            return real.removeFiles(owner, paths);
          },
        }),
      );
      expect(asked).toEqual([]);

      const { counts } = await sweep(scopedQueue([{ id: d.id }]));
      expect(counts).toEqual({ orphansRemoved: 1, orphansNotRemoved: 0 });
      expect(await stored(d.paths[0])).toBe(false);
      expect(await stored(b.filePath)).toBe(true);
      for (const name of planted) expect(await stored(name)).toBe(true);
    } finally {
      await removeEverywhere(planted);
    }
  });

  it("names no folder that is not a lower-case account id, and does not fail on one", async () => {
    // A folder no account ever had, in forms other than the canonical one.
    const ghost = randomUUID();
    const planted = [
      "NOT-A-UUID/x.png",
      "not-a-uuid/x.png",
      `${ghost.toUpperCase()}/x.png`,
      `${ghost.replaceAll("-", "")}/x.png`,
      `{${ghost}}/x.png`,
      ghost,
      `orphans-root-${randomUUID()}.png`,
    ];
    const orphanA = await upload(a);
    try {
      // Older than A's upload, so a list that counted them would put them first.
      await sql`insert into storage.objects (bucket_id, name, created_at)
                select 'items', name, now() - interval '1000 days' from unnest(${planted}::text[]) as name`;
      await age(orphanA, "999 days");

      const named = await owners();

      expect(named).toContain(a.id);
      expect(named).not.toContain(ghost);
      await sweep(scopedQueue([a]));
      expect(await stored(orphanA)).toBe(false);
      for (const name of planted) expect(await stored(name)).toBe(true);
    } finally {
      await removeEverywhere(planted);
    }
  });

  it("does not wait on an account deletion in progress, and a deletion does not wait on it (threat 92)", async () => {
    const id = await createAccount(`orphans-locks-${randomUUID()}@example.test`);
    others.push(id);
    deleted.push(id);
    const path = `${id}/${randomUUID()}.png`;
    expect((await admin.storage.from("items").upload(path, PNG, { contentType: SEALED_LABEL })).error).toBeNull();
    await age(path, "1000 days");
    const other = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
    class RolledBack {}
    try {
      // A deletion holds its locks, uncommitted, while the sweep's two reads run.
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => (finish = resolve));
      let holding!: () => void;
      const held = new Promise<void>((resolve) => (holding = resolve));
      const deletion = other
        .begin(async (tx) => {
          await tx`delete from auth.users where id = ${id}`;
          holding();
          await finished;
          throw new RolledBack();
        })
        .catch((error: unknown) => error);
      await held;
      const reads = await sql
        .begin(async (tx) => {
          await tx`set local lock_timeout = '1s'`;
          await tx`set local statement_timeout = '2s'`;
          const named = await tx<{ id: string }[]>`select f as id from public.orphan_file_owners(50) f`;
          const files = await tx<{ name: string }[]>`select f as name from public.list_orphan_files(${id}::uuid, null, 100) f`;
          return { named: named.map((row) => row.id), files: files.map((row) => row.name) };
        })
        .catch((error: unknown) => error);
      finish();
      expect(await deletion).toBeInstanceOf(RolledBack);
      expect(reads).toEqual({ named: expect.arrayContaining([id]), files: [path] });
      expect(await isAccount(id)).toBe(true);

      // The reverse: the sweep's reads open in a repeatable-read transaction
      // while the account is deleted through the admin API.
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let reading!: () => void;
      const read = new Promise<void>((resolve) => (reading = resolve));
      const reader = other
        .begin("isolation level repeatable read", async (tx) => {
          await tx`select f from public.orphan_file_owners(50) f`;
          await tx`select f from public.list_orphan_files(${id}::uuid, null, 100) f`;
          reading();
          await released;
        })
        .catch((error: unknown) => error);
      await read;
      // A deletion that waited for the reads can't end while they are open, so this can't pass wrongly; one that doesn't wait takes far less than 10 s.
      const timedOut = Symbol("timed out");
      const outcome = await Promise.race([deleteAccount(id, { keepFiles: true }), new Promise((resolve) => setTimeout(resolve, 10_000, timedOut))]);
      release();
      expect(await reader).toBeUndefined();
      expect(outcome).not.toBe(timedOut);
      expect(await isAccount(id)).toBe(false);
      expect(await stored(path)).toBe(true);
    } finally {
      await other.end();
    }
  }, 30_000);

  it("names a deleted folder whose only file is 24 hours 5 minutes old, and not one whose only file is 23 hours 55 minutes old", async () => {
    const young = await deletedFolder(["23 hours 55 minutes"]);
    const old = await deletedFolder(["24 hours 5 minutes"]);

    const named = await owners();

    // Well short of the limit, so the young folder is missing because of its
    // file's age and not because the list was cut short.
    expect(named.length).toBeLessThan(40);
    expect(named).toContain(old.id);
    expect(named).not.toContain(young.id);
    expect(await listed(young.id)).toEqual([]);
  });

  it("removes at most its caps from a deleted folder in a run, goes on in the next, and logs counts only", async () => {
    const caps = { owners: 20, filesPerOwner: 3, filesPerRun: 500, pageSize: 2 };
    const d = await deletedFolder(Array.from({ length: caps.filesPerOwner + 1 }, () => "3 days"));

    const first = await sweep(scopedQueue([{ id: d.id }]), caps);
    const second = await sweep(scopedQueue([{ id: d.id }]), caps);
    const third = await sweep(scopedQueue([{ id: d.id }]), caps);

    expect([first, second, third].map((run) => run.counts.orphansRemoved)).toEqual([3, 1, 0]);
    expect(await namesIn(d.id)).toEqual([]);
    expect(first.lines).toHaveLength(1);
    expect(first.lines[0]).not.toMatch(UUID);
    expect(first.lines[0]).not.toContain(".png");
    expect(JSON.parse(first.lines[0])).toEqual({ source: "worker", event: "orphan_sweep", outcome: "ok", removed: 3, notRemoved: 0, skipped: 0, owners: 1, ms: expect.any(Number) });
  });
});

// ---------------------------------------------------------------------------
// Done when 5: the run cannot be started by an outsider (the route's secret,
// src/app/api/worker/run/route.test.ts), ends within a fixed time
// (src/lib/worker/orphans.test.ts, run.test.ts), and continues where it
// stopped on the next run.
// ---------------------------------------------------------------------------

describe("bounds and resuming", () => {
  it("removes at most its caps in a run, and the next runs go on where it stopped", async () => {
    const paths = await Promise.all(Array.from({ length: 5 }, () => upload(a)));
    for (const path of paths) await age(path, "3 days");
    const caps = { owners: 1, filesPerOwner: 2, filesPerRun: 500, pageSize: 50 };

    const removed = [];
    for (let run = 0; run < 4; run++) removed.push((await sweep(scopedQueue([a]), caps)).counts.orphansRemoved);

    expect(removed).toEqual([2, 2, 1, 0]);
    for (const path of paths) expect(await stored(path)).toBe(false);
  });

  it("never lists a name the path rule refuses, and goes on past a removal that fails", async () => {
    // Stored directly, as no upload could store it now: a name with a
    // percent escape, which the worker's path rule refuses.
    const refused = `${a.id}/%2e%2e.png`;
    await sql`insert into storage.objects (bucket_id, name, created_at) values ('items', ${refused}, now() - interval '3 days')`;
    const paths = await Promise.all(Array.from({ length: 3 }, () => upload(a)));
    for (const path of paths) await age(path, "3 days");
    const real = createQueue(admin);
    let removals = 0;
    const flaky = scopedQueue([a], {
      removeFiles: async (owner, list) => {
        if (++removals === 1) throw new Error("storage is down");
        return real.removeFiles(owner, list);
      },
    });

    const { counts, lines } = await sweep(flaky, { owners: 20, filesPerOwner: 200, filesPerRun: 500, pageSize: 1 });

    const sorted = [...paths].sort();
    // "%" would sort first, but the database never lists it (USE-90), so the
    // lane has nothing to skip: the first removal fails, and the two after it go.
    expect(counts).toEqual({ orphansRemoved: 2, orphansNotRemoved: 1 });
    expect(await stored(sorted[0])).toBe(true);
    expect(await stored(sorted[1])).toBe(false);
    expect(await stored(sorted[2])).toBe(false);
    expect(await stored(refused)).toBe(true);
    expect(JSON.parse(lines[0])).toMatchObject({ skipped: 0, removed: 2, notRemoved: 1 });
    expect((await admin.rpc("list_orphan_files", { p_user_id: a.id, p_after: null, p_limit: 100 })).data).toEqual([sorted[0]]);
  });
});

// ---------------------------------------------------------------------------
// USE-90: the sweep lists only names it can remove, so names stored before the
// names policy cannot crowd other accounts out; and the 24-hour limit of the
// list of accounts is pinned.
// ---------------------------------------------------------------------------

describe("the database's copy of the path rule", () => {
  /** Lengths in UTF-16 units, as the worker counts them. */
  const ofLength = (units: number, last: string) => `${A}/${"é".repeat(units - A.length - 1 - last.length)}${last}`;

  const cases: [name: string, path: string][] = [
    // Postgres text cannot hold a NUL, so that case is the unit test's alone.
    ...REFUSED_PATHS.filter(([, path]) => !path.includes("\0")),
    ["a query in a name", `${A}/what?.png`],
    ["a climb into another folder", `${A}/../${B}/x.png`],
    ["an empty part, again", `${A}//x.png`],
    ["the folder alone", A],
    ["the folder with a trailing slash", `${A}/`],
    ["a file", `${A}/${FILE}`],
    ["a nested file", `${A}/sub/${FILE}`],
    ["a name that starts with a dot", `${A}/.hidden.png`],
    ["two dots inside a name", `${A}/x..png`],
    ["a name that starts with two dots", `${A}/..x`],
    ["a space", `${A}/a b.png`],
    ["an accented letter", `${A}/café.png`],
    ...Array.from({ length: 0x7f }, (_, i): [string, string] => [`character ${i + 1}`, `${A}/a${String.fromCharCode(i + 1)}b.png`]),
    ["511 units ending in an emoji", ofLength(511, "😀")],
    ["512 units ending in an emoji", ofLength(512, "😀")],
    ["513 units ending in an emoji", ofLength(513, "😀")],
    ["512 units of emoji, fewer than 300 characters", `${A}/a${"😀".repeat(237)}`],
    ["513 units of emoji, fewer than 300 characters", `${A}/${"😀".repeat(238)}`],
    ["512 characters, none outside the Basic Multilingual Plane", ofLength(512, "")],
    ["513 characters, none outside the Basic Multilingual Plane", ofLength(513, "")],
  ];

  it("answers as the worker's rule does for every case", async () => {
    const answers: { name: string; sql: boolean; ts: boolean }[] = [];
    for (const [name, path] of cases) {
      const [row] = await sql<{ fits: boolean }[]>`select private.in_own_folder(${A}::uuid, ${path}) as fits`;
      answers.push({ name, sql: row.fits, ts: isInOwnFolder(A, path) });
    }

    expect(answers.filter((answer) => answer.sql !== answer.ts)).toEqual([]);
    // Neither an emptied list nor a rule that always answers the same can pass.
    expect(answers.length).toBeGreaterThan(150);
    expect(answers.some((answer) => answer.ts)).toBe(true);
    expect(answers.some((answer) => !answer.ts)).toBe(true);
    // The edges the length rule turns on.
    const ts = Object.fromEntries(answers.map((answer) => [answer.name, answer.ts]));
    expect([ts["512 units ending in an emoji"], ts["513 units ending in an emoji"], ts["513 units of emoji, fewer than 300 characters"]]).toEqual([true, false, false]);
  });

  it("refuses a missing user or a missing path", async () => {
    const [row] = await sql<{ user: boolean | null; path: boolean | null }[]>`
      select private.in_own_folder(null, ${`${A}/${FILE}`}) as user, private.in_own_folder(${A}::uuid, null) as path`;
    expect({ ...row }).toEqual({ user: false, path: false });
  });
});

describe("names the sweep can never remove", () => {
  /** A name the path rule refuses, in this account's folder, by the account's own id. */
  const UNREMOVABLE: ((id: string) => string)[] = [
    (id) => `${id}/what?.png`,
    (id) => `${id}/../x.png`,
    (id) => `${id}//x.png`,
    (id) => `${id}/%2e%2e.png`,
    (id) => `${id}/a\tb.png`,
    (id) => `${id}/`,
    (id) => id,
    (id) => `${id}/${"a".repeat(600)}.png`,
    (id) => `${id}/${"😀".repeat(238)}`,
  ];

  it.each([
    ["live", false],
    ["deleted", true],
  ])("do not keep another account's old upload from being swept, however many %s accounts hold them", async (_state, gone) => {
    // One more account than a run's places, made one at a time (USE-29).
    const crowd: string[] = [];
    for (let i = 0; i <= ORPHAN_LIMITS.owners; i++) {
      const id = await createAccount(`orphans-crowd-${i}-${randomUUID()}@example.test`);
      others.push(id);
      crowd.push(id);
    }
    // Deleted before their names are stored, as a folder left behind would be (USE-89).
    if (gone) for (const id of crowd) await deleteAccount(id, { keepFiles: true });
    // Stored directly, as nothing can store them now, and older than A's upload,
    // so that a list that counted them would put all of them first.
    const planted = crowd.flatMap((id, i) => [UNREMOVABLE[i % UNREMOVABLE.length](id), UNREMOVABLE[(i + 4) % UNREMOVABLE.length](id)]);
    const orphan = await upload(a);
    try {
      await sql`insert into storage.objects (bucket_id, name, created_at)
                select 'items', name, now() - interval '400 days' from unnest(${planted}::text[]) as name`;
      await age(orphan, "399 days");

      const { data: owners, error } = await admin.rpc("orphan_file_owners", { p_limit: ORPHAN_LIMITS.owners });
      expect(error).toBeNull();
      expect(owners).toContain(a.id);
      expect((owners as string[]).filter((id) => crowd.includes(id))).toEqual([]);
      for (const id of crowd) {
        expect((await admin.rpc("list_orphan_files", { p_user_id: id, p_after: null, p_limit: 100 })).data).toEqual([]);
      }

      // The real list of accounts with the lane's own limit, held to this
      // file's accounts afterwards, so the crowd competes for the same places.
      const real = createQueue(admin);
      const mine = new Set([a.id, ...crowd]);
      const { counts, lines } = await sweep({
        orphanOwners: async (limit) => (await real.orphanOwners(limit)).filter((id) => mine.has(id)),
        listOrphans: real.listOrphans,
        removeFiles: real.removeFiles,
      });

      expect(counts).toEqual({ orphansRemoved: 1, orphansNotRemoved: 0 });
      expect(JSON.parse(lines[0])).toMatchObject({ outcome: "ok", owners: 1, skipped: 0 });
      expect(await stored(orphan)).toBe(false);
      const [{ kept }] = await sql<{ kept: number }[]>`select count(*)::int as kept from storage.objects where bucket_id = 'items' and name = any(${planted}::text[])`;
      expect(kept).toBe(planted.length);
    } finally {
      await removeEverywhere(planted);
    }
  }, 60_000);
});

describe("the list of accounts' 24-hour limit", () => {
  it("names an account whose only upload is 24 hours 5 minutes old, and not one whose only upload is 23 hours 55 minutes old", async () => {
    const young = await upload(a);
    await age(young, "23 hours 55 minutes");
    const old = await upload(b);
    await age(old, "24 hours 5 minutes");

    const { data, error } = await admin.rpc("orphan_file_owners", { p_limit: 50 });

    expect(error).toBeNull();
    // Well short of the limit, so A is missing because of its upload's age
    // and not because the list was cut short.
    expect((data as string[]).length).toBeLessThan(40);
    expect(data).toContain(b.id);
    expect(data).not.toContain(a.id);
  });
});

// ---------------------------------------------------------------------------
// Done when 6: logs show how many files were removed, never file paths or names.
// ---------------------------------------------------------------------------

describe("the sweep's log", () => {
  it("is one line of counts, with no account, path or name", async () => {
    const paths = await Promise.all([upload(a), upload(b)]);
    for (const path of paths) await age(path, "3 days");

    const { lines } = await sweep(scopedQueue([a, b]));

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(UUID);
    expect(lines[0]).not.toContain(".png");
    expect(JSON.parse(lines[0])).toEqual({ source: "worker", event: "orphan_sweep", outcome: "ok", removed: 2, notRemoved: 0, skipped: 0, owners: 2, ms: expect.any(Number) });
  });
});

// ---------------------------------------------------------------------------
// Only the names the app makes can be stored, so every file is one the sweep
// can remove.
// ---------------------------------------------------------------------------

describe("names in the bucket", () => {
  it.each([
    ["a name that is not an id", (id: string) => `${id}/holiday.png`],
    ["a nested folder", (id: string) => `${id}/${randomUUID()}/${randomUUID()}.png`],
    ["an id in capitals", (id: string) => `${id}/${randomUUID().toUpperCase()}.png`],
    ["another extension", (id: string) => `${id}/${randomUUID()}.gif`],
    ["two extensions", (id: string) => `${id}/${randomUUID()}.png.png`],
  ])("refuses %s from a signed-in user, by upload and by upload link", async (_name, nameFor) => {
    const path = nameFor(a.id);
    const uploaded = await a.client.storage.from("items").upload(path, PNG, { contentType: SEALED_LABEL });
    const signed = await a.client.storage.from("items").createSignedUploadUrl(path);
    expect(uploaded.error).not.toBeNull();
    expect(signed.error).not.toBeNull();
    expect(await stored(path)).toBe(false);
  });

  it("accepts the app's own name for each of its three types", async () => {
    for (const extension of ["png", "jpg", "webp"]) {
      const path = `${a.id}/${randomUUID()}.${extension}`;
      expect((await a.client.storage.from("items").upload(path, PNG, { contentType: SEALED_LABEL })).error).toBeNull();
      expect(await stored(path)).toBe(true);
    }
  });

  it("is a restrictive rule for signed-in users' inserts", async () => {
    const [policy] = await sql`select permissive, cmd, roles::text[] as roles from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'items_files_app_names'`;
    expect({ ...policy }).toEqual({ permissive: "RESTRICTIVE", cmd: "INSERT", roles: ["authenticated"] });
  });
});

// ---------------------------------------------------------------------------
// The listing's folder condition is served by one of storage's own indexes.
// ---------------------------------------------------------------------------

describe("the listing's plan", () => {
  it("reads one folder through storage's name index, even with a plan made for any account", async () => {
    // The function's own query, taken from the catalog so this cannot drift
    // from it, with its arguments made parameters.
    const [{ source }] = await sql<{ source: string }[]>`select prosrc as source from pg_proc where proname = 'list_orphan_files' and pronamespace = 'public'::regnamespace`;
    const query = source.match(/return query\s+([\s\S]+?);\s*end;/)?.[1];
    expect(query).toBeDefined();
    const parameterised = query!
      .replaceAll("v_folder", "($1::uuid::text || '/')")
      .replaceAll("p_user_id", "$1::uuid")
      .replaceAll("p_after", "$2::text")
      .replaceAll("p_limit", "$3::integer");
    const name = `orphan_probe_${randomUUID().replaceAll("-", "")}`;

    // Planned against a bucket of 20,000 files in as many folders, as a
    // deployment might hold: on a nearly empty bucket any plan is cheap and
    // says nothing. The files and the column statistics are rolled back; the
    // table's row estimate, which analyze writes in place, stays raised on
    // this local stack until its next automatic analyze. The folders are in
    // capitals, so no account's: the upload check counts an account's files
    // for each row put into its folder, and here it would do so 20,000 times.
    class RolledBack {
      constructor(readonly plan: string) {}
    }
    const outcome = await sql
      .begin(async (tx) => {
        await tx`insert into storage.objects (bucket_id, name, created_at)
                 select 'items', upper(gen_random_uuid()::text) || '/' || gen_random_uuid()::text || '.png', now() - interval '2 days'
                   from generate_series(1, 20000)`;
        await tx`analyze storage.objects`;
        // A plan made once for any account, as a long-lived connection keeps.
        await tx`set local plan_cache_mode = force_generic_plan`;
        await tx.unsafe(`prepare ${name}(uuid, text, integer) as ${parameterised}`);
        const rows = await tx.unsafe(`explain execute ${name}('${a.id}', null, 50)`);
        await tx.unsafe(`deallocate ${name}`);
        throw new RolledBack(rows.map((row) => row["QUERY PLAN"] as string).join("\n"));
      })
      .catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(RolledBack);
    const plan = (outcome as RolledBack).plan;

    // The folder's bounds are the index's own condition, not a filter on a
    // read of the whole bucket. Storage-api v1.103.0 (Supabase CLI 3.5) adds
    // a second full index led by (bucket_id, name) for object versions,
    // objects_bucket_id_name_version_key, and the planner may take either:
    // their costs are all but equal.
    expect(plan).toMatch(/Index (Only )?Scan using (idx_objects_bucket_id_name|objects_bucket_id_name_version_key|name_prefix_search) on objects/);
    expect(plan).toMatch(/Index Cond: .*name\)::text >= .*name\)::text < /);
    expect(plan).not.toMatch(/Seq Scan on objects/);
  });
});
