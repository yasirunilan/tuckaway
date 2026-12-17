import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

import type { AiAdapter, DescribeInput } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { AiCallError } from "@/lib/ai/errors";
import { probeInput } from "@/lib/ai/probe";
import { newWrappedCandidate, openAccountKey, sealFile } from "@/lib/crypto";
import { cleanOne } from "@/lib/worker/cleanup";
import { enrichImage } from "@/lib/worker/enrichers/image";
import { checkImage, cleanStoredImage } from "@/lib/worker/enrichers/image-bytes";
import { cameraJpeg, cameraPng, cameraWebp, fakeProfile, iccSegments, JPEG_HEADER_BYTES, JPEG_SAMPLE, makeAnimatedPng, makeAnimatedWebp, NOT_IMAGES, pngChunk, redrawnWebp, webpChunk } from "@/lib/worker/enrichers/image-samples";
import { enrichNote } from "@/lib/worker/enrichers/note";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue, QueueError, type ClaimedCleanup, type CleanupQueue } from "@/lib/worker/queue";
import { runWorker, type WorkerDeps } from "@/lib/worker/run";

import { withMainKey, wrongMainKeys } from "../content-key-env";
import { A as PATH_OWNER, REFUSED_PATHS } from "../storage-path-cases";
import { cookieHeader, PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, sealedItem, type TestUser } from "./helpers";
import { openStoredImage, SEALED_LABEL, sealImage } from "./sealed-files";

// The clean-up of stored images (USE-58): the queue table and its two
// functions, the insert trigger, and the worker's clean-up against the local
// database and file storage. The images are made up in code; nothing here is
// a real photo, place or device.
//
// A is the owner. B is the other account: in every cross-account test, B has
// rows and files that could change, and something of A's really is cleaned,
// so no test passes on an empty database.
//
// Since USE-140 every file is stored sealed with its account's key, bound to
// its item, as the app stores it: the clean-up opens it, cleans it, and
// writes the clean copy back sealed. What a test checks of a picture is the
// file opened with the tests' own copy of the format (./sealed-files.ts).
//
// A claim takes clean-ups from the whole table. Every row this file does not
// claim on purpose is parked (made due in a year), and every item a test adds
// is deleted after it, with its row.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
// A capture would start a worker run after its reply; these tests run their own.
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { proxy } = await import("@/proxy");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { DELETE: deleteRoute } = await import("@/app/api/items/[id]/route");
const { createToken } = await import("@/lib/tokens/manage");

// The database's owner, for storage.objects, which no API role reads.
const sql = postgres(local.dbUrl, { max: 3, onnotice: () => {} });
const realFetch = globalThis.fetch;

const MARKER = `PRIVATE-${randomUUID()}`;
const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const EXTENSION = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
type Label = keyof typeof EXTENSION;

let a: SessionUser;
let b: SessionUser;
let tokenA: string;
let addedItems: string[] = [];
let addedFiles: string[] = [];

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("cleanup-alice"), createUserWithData("cleanup-bob")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
  await parkCleanups(a, b);
  const issued = await withJar(a.jar, () => createToken(a.id, "alice's phone"));
  if (!issued.ok) throw new Error(`token: ${issued.error}`);
  tokenA = issued.token;
}, 60_000);

afterEach(async () => {
  if (addedItems.length > 0) {
    const { error } = await admin.from("items").delete().in("id", addedItems);
    if (error) throw new Error(`delete items: ${error.message}`);
  }
  if (addedFiles.length > 0) await admin.storage.from("items").remove(addedFiles);
  addedItems = [];
  addedFiles = [];
  await parkCleanups(a, b);
  // The day's count of new items (USE-102): the file saves far more than 50 items a day for each account.
  await sql`update public.usage set captures = 0, imported = 0 where user_id in (${a.id}, ${b.id})`;
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type CleanupRow = {
  item_id: string;
  user_id: string;
  status: string;
  priority: number;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_at: string | null;
  lock_token: string | null;
  last_error: string | null;
};

async function rowOf(itemId: string): Promise<CleanupRow | null> {
  const { data, error } = await admin.from("image_cleanups").select("*").eq("item_id", itemId).maybeSingle();
  if (error) throw new Error(`clean-up row: ${error.message}`);
  return data as CleanupRow | null;
}

/** Make every queued clean-up of these users due in a year, so a claim reaches only what a test makes due. */
async function parkCleanups(...users: TestUser[]) {
  const later = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  const { error } = await admin.from("image_cleanups").update({ run_after: later }).in("user_id", users.map((user) => user.id)).eq("status", "queued");
  if (error) throw new Error(`park clean-ups: ${error.message}`);
}

/** Take one row's lease by hand, as a claim does: running, a fresh token, its attempt counted. */
async function lease(itemId: string): Promise<ClaimedCleanup> {
  const row = await rowOf(itemId);
  if (!row) throw new Error("no clean-up row");
  const lockToken = randomUUID();
  const { error } = await admin
    .from("image_cleanups")
    .update({ status: "running", locked_at: new Date().toISOString(), lock_token: lockToken, attempts: row.attempts + 1 })
    .eq("item_id", itemId);
  if (error) throw new Error(`lease: ${error.message}`);
  return { itemId, userId: row.user_id, lockToken, attempts: row.attempts + 1 };
}

function track(itemId: string, path: string) {
  addedItems.push(itemId);
  addedFiles.push(path);
}

/**
 * Store a file and save an image item for it, as a direct database API client
 * could: with the service key (`by: "service"`), or with the owner's own
 * session (`by: "owner"`). The bytes can be anything, sealed with the
 * account's key for the item as the app stores them (USE-140), at the path
 * `label` names; `plain` stores them as they are under the sealed label, the
 * one way left round the app since USE-143 (threat 217).
 * `stored`: the bytes storage holds.
 */
async function storeImage(
  user: SessionUser,
  bytes: Uint8Array,
  { label = "image/png", skipAi = false, by = "service", plain = false }: { label?: Label; skipAi?: boolean; by?: "service" | "owner"; plain?: boolean } = {},
): Promise<{ itemId: string; path: string; stored: Buffer }> {
  const itemId: string = randomUUID();
  const path = `${user.id}/${itemId}.${EXTENSION[label]}`;
  const client = by === "owner" ? user.client : admin;
  const stored = plain ? Buffer.from(bytes) : await sealImage(user.id, itemId, bytes);
  const uploaded = await client.storage.from("items").upload(path, stored, { contentType: SEALED_LABEL });
  if (uploaded.error) throw new Error(`upload: ${uploaded.error.message}`);
  const inserted = by === "owner" ? await user.client.from("items").insert({ id: itemId, kind: "image", file_path: path, skip_ai: skipAi }) : await admin.from("items").insert({ id: itemId, user_id: user.id, kind: "image", file_path: path, skip_ai: skipAi });
  if (inserted.error) throw new Error(`item: ${inserted.error.message}`);
  track(itemId, path);
  return { itemId, path, stored };
}

/** A row the owner's session inserts: its link and note sealed with the account's key (USE-143). A session names no `user_id`: it is not granted. */
async function ownRow(user: SessionUser, row: Record<string, unknown>): Promise<Record<string, unknown>> {
  const sealed = await sealedItem({ user_id: user.id, ...row });
  delete sealed.user_id;
  return sealed;
}

type Who = { token: string; user: SessionUser } | { session: SessionUser };
const ROUTES = { "/api/capture": captureRoute, "/api/capture/upload": uploadRoute } as const;

/** One request the way the app receives it: through the proxy, then the route. */
async function send(path: keyof typeof ROUTES, body: unknown, who: Who, image?: { bytes: Uint8Array; label: Label }): Promise<Response> {
  // An image's upload (USE-101) carries its bytes, with its own type.
  const headers = new Headers({ host: HOST, "content-type": image ? image.label : "application/json" });
  if ("token" in who) headers.set("authorization", `Bearer ${who.token}`);
  else {
    headers.set("cookie", cookieHeader(who.session.jar));
    headers.set("origin", SITE);
  }
  const request = new NextRequest(`${SITE}${path}`, { method: "POST", headers, body: image ? (Buffer.from(image.bytes) as BodyInit) : JSON.stringify(body) });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  return withJar("session" in who ? who.session.jar : undefined, () => ROUTES[path](request));
}

/** Save an image as a client does: its bytes to the app, which stores them (USE-101), then confirm. */
async function capture(bytes: Uint8Array, label: Label, who: Who) {
  const uploaded = await send("/api/capture/upload", null, who, { bytes, label });
  if (uploaded.status !== 201) throw new Error(`upload: ${uploaded.status} ${await uploaded.text()}`);
  const { id } = await uploaded.json();
  const owner = "token" in who ? who.user : who.session;
  const path = `${owner.id}/${id}.${EXTENSION[label]}`;
  addedFiles.push(path);
  const saved = await send("/api/capture", { kind: "image", id, contentType: label }, who);
  if (saved.status !== 201) throw new Error(`capture: ${saved.status} ${await saved.text()}`);
  addedItems.push(id);
  return { itemId: id as string, path };
}

/** The stored bytes at `path`, or null when there is no file. */
async function storedAt(path: string): Promise<Buffer | null> {
  const { data, error } = await admin.storage.from("items").download(path);
  if (error) return null;
  return Buffer.from(await data.arrayBuffer());
}

/** The picture inside the stored file of `image`, opened with its owner's key for its item. Throws when there is none, or it does not open. */
async function openedAt(image: { itemId: string; path: string }): Promise<Buffer> {
  const stored = await storedAt(image.path);
  if (!stored) throw new Error("no file");
  return openStoredImage(image.path.split("/")[0], image.itemId, stored);
}

/** A sealed file the app's own way, with a made-up key, for a write that must be refused before storage. */
const madeUpSealed = (userId: string, bytes: Uint8Array) => sealFile(openAccountKey(userId, newWrappedCandidate(userId)), randomUUID(), bytes);

/** Storage's own record of a file: its id, version, owner, type and cache setting. */
async function objectOf(path: string) {
  const [row] = await sql`
    select id, version, owner_id, metadata->>'mimetype' as type, metadata->>'cacheControl' as cache
      from storage.objects where bucket_id = 'items' and name = ${path}`;
  return row ?? null;
}

/** Every row and file an account owns, as text, to prove that nothing of theirs changed. */
async function snapshot(user: TestUser): Promise<string> {
  return JSON.stringify({
    items: await sql`select * from public.items where user_id = ${user.id} order by id`,
    item_content: await sql`select * from public.item_content where user_id = ${user.id} order by item_id`,
    jobs: await sql`select * from public.jobs where user_id = ${user.id} order by id`,
    usage: await sql`select * from public.usage where user_id = ${user.id} order by day`,
    image_cleanups: await sql`select * from public.image_cleanups where user_id = ${user.id} order by item_id`,
    files: await sql`select name, version from storage.objects where bucket_id = 'items' and name like ${`${user.id}/%`} order by name`,
  });
}

/** One item's row, its description, jobs and the owner's counters, as text. */
async function itemState(itemId: string, user: TestUser): Promise<string> {
  return JSON.stringify({
    item: await sql`select * from public.items where id = ${itemId}`,
    content: await sql`select * from public.item_content where item_id = ${itemId}`,
    jobs: await sql`select * from public.jobs where item_id = ${itemId} order by id`,
    usage: await sql`select * from public.usage where user_id = ${user.id} order by day`,
  });
}

/** A service-key client that records the path of every request it makes to file storage. */
function spiedQueue() {
  const storagePaths: string[] = [];
  const client = createClient(local.url, local.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/storage/")) storagePaths.push(`${init?.method ?? "GET"} ${decodeURIComponent(new URL(url).pathname)}`);
        return realFetch(input, init);
      },
    },
  });
  return { queue: createQueue(client), storagePaths };
}

function cleanupDeps(queue: CleanupQueue = createQueue(admin)) {
  const lines: Record<string, unknown>[] = [];
  return { deps: { queue, log: createWorkerLogger((line) => lines.push(JSON.parse(line))), now: Date.now }, lines };
}

/** The clean copy `cleanStoredImage` makes of `bytes`. */
function cleanCopy(bytes: Uint8Array): Buffer {
  const result = cleanStoredImage(bytes);
  if (result.status !== "ok") throw new Error(`does not clean: ${result.status}`);
  return Buffer.from(result.data);
}

/** A model stand-in that records every call. */
function recordingAi() {
  const calls: string[] = [];
  const ai: AiAdapter = {
    async describe(input) {
      calls.push(input.kind);
      return { status: "ok", model: "test/describe", inputTokens: 1, outputTokens: 1, description: { title: "T", summary: "S", itemType: "note", tags: [], extractedText: "" } };
    },
    async embed() {
      calls.push("embed");
      return null;
    },
  };
  return { ai, calls };
}

/** One worker run with the clean-up lane, on the real queue. `enrichers` none by default: only the lane works. */
function runWithLane(options: Partial<WorkerDeps> = {}) {
  const queue = createQueue(admin);
  const lines: Record<string, unknown>[] = [];
  return runWorker(
    {
      queue,
      cleanups: queue,
      createAi: () => recordingAi().ai,
      readBudget: () => FAR_CEILINGS,
      now: Date.now,
      log: createWorkerLogger((line) => lines.push(JSON.parse(line))),
      enrichers: {},
      ...options,
    },
    { runConcurrency: 1 },
  ).then((result) => ({ result, lines }));
}

const finish = (claim: ClaimedCleanup, filePath: string | null, code: string | null = null, retryable = false) =>
  admin.rpc("finish_image_cleanup", { p_item_id: claim.itemId, p_user_id: claim.userId, p_lock_token: claim.lockToken, p_file_path: filePath, p_error_code: code, p_retryable: retryable });

// ---------------------------------------------------------------------------
// Who can reach the queue (rule 1, threats 7, 8 and 135)
// ---------------------------------------------------------------------------

describe("the clean-up queue, as seen through the database API", () => {
  it.each([
    ["a signed-out visitor", () => anon],
    ["the owner", () => a.client],
    ["another account", () => b.client],
  ])("refuses %s every read, write and call", async (_name, client) => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }));
    const before = await rowOf(image.itemId);
    expect(before).toMatchObject({ user_id: a.id, status: "queued" });

    const c = client();
    expect((await c.from("image_cleanups").select("*")).error).not.toBeNull();
    expect((await c.from("image_cleanups").insert({ item_id: image.itemId, user_id: a.id })).error).not.toBeNull();
    expect((await c.from("image_cleanups").update({ status: "done" }).eq("item_id", image.itemId)).error).not.toBeNull();
    expect((await c.from("image_cleanups").delete().eq("item_id", image.itemId)).error).not.toBeNull();
    expect((await c.rpc("claim_image_cleanups", { p_limit: 1, p_visibility_seconds: 300 })).error).not.toBeNull();
    expect((await c.rpc("finish_image_cleanup", { p_item_id: image.itemId, p_user_id: a.id, p_lock_token: randomUUID(), p_file_path: image.path, p_error_code: null, p_retryable: false })).error).not.toBeNull();
    expect(await rowOf(image.itemId)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// Every image gets exactly one row
// ---------------------------------------------------------------------------

describe("an image saved by any route", () => {
  const itemsOf = async (user: TestUser) => (await sql`select id, kind from public.items where user_id = ${user.id}`).map((row) => ({ id: row.id as string, kind: row.kind as string }));

  it("gets one clean-up row, due now and ahead of stored backlog, from the session and token routes and a direct insert", async () => {
    const bySession = await capture(cameraJpeg({ marker: MARKER }), "image/jpeg", { session: a });
    const byToken = await capture(cameraJpeg({ marker: MARKER }), "image/jpeg", { token: tokenA, user: a });
    const direct = await storeImage(a, cameraPng({ marker: MARKER }), { by: "owner" });
    for (const { itemId } of [bySession, byToken, direct]) {
      const row = await rowOf(itemId);
      expect(row).toMatchObject({ user_id: a.id, status: "queued", priority: 0, attempts: 0, max_attempts: 5, last_error: null, lock_token: null });
      expect(new Date(row!.run_after).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    }
  });

  it("gets its row whether or not it is analyzed: marked at save, or by the owner's setting", async () => {
    const marked = await storeImage(a, cameraPng({ marker: MARKER }), { by: "owner", skipAi: true });
    expect(await rowOf(marked.itemId)).toMatchObject({ status: "queued", priority: 0 });
    expect((await admin.from("jobs").select("id").eq("item_id", marked.itemId)).data).toEqual([]);

    const on = await a.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" });
    expect(on.error).toBeNull();
    try {
      const bySetting = await capture(cameraPng({ marker: MARKER }), "image/png", { token: tokenA, user: a });
      expect((await sql`select skip_ai from public.items where id = ${bySetting.itemId}`)[0].skip_ai).toBe(true);
      expect(await rowOf(bySetting.itemId)).toMatchObject({ status: "queued", priority: 0 });
    } finally {
      await a.client.from("user_settings").upsert({ skip_ai_by_default: false }, { onConflict: "user_id" });
    }
  });

  it("from an import waits behind new saves", async () => {
    const batch = randomUUID();
    expect((await a.client.from("imports").insert({ id: batch })).error).toBeNull();
    const id = randomUUID();
    const inserted = await a.client.from("items").insert({ id, kind: "image", file_path: `${a.id}/${id}.png`, import_id: batch });
    expect(inserted.error).toBeNull();
    addedItems.push(id);
    expect(await rowOf(id)).toMatchObject({ user_id: a.id, status: "queued", priority: 1 });
  });

  it("is the only kind that gets one, and gets exactly one", async () => {
    const note = await a.client.from("items").insert(await ownRow(a, { kind: "note", user_note: "no picture here" })).select("id").single();
    const link = await a.client.from("items").insert(await ownRow(a, { kind: "link", source_url: "https://example.com/no-picture" })).select("id").single();
    addedItems.push(note.data!.id, link.data!.id);
    await storeImage(a, cameraPng({ marker: MARKER }));
    const rows = await sql`select item_id, user_id from public.image_cleanups where user_id = ${a.id}`;
    const images = (await itemsOf(a)).filter((item) => item.kind === "image").map((item) => item.id).sort();
    expect(rows.map((row) => row.item_id).sort()).toEqual(images);
    expect(rows.every((row) => row.user_id === a.id)).toBe(true);
    expect(await rowOf(note.data!.id)).toBeNull();
    expect(await rowOf(link.data!.id)).toBeNull();
  });

  it("loses its row with the item", async () => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }), { by: "owner" });
    expect(await rowOf(image.itemId)).not.toBeNull();
    expect((await a.client.storage.from("items").remove([image.path])).error).toBeNull();
    expect((await a.client.rpc("delete_item", { p_item_id: image.itemId })).data).toBe("deleted");
    expect(await rowOf(image.itemId)).toBeNull();
  });
});

describe("saving with a capture token (threat 14)", () => {
  it("still only looks the file up when the save is confirmed: no download and no write, and the stored file waits for the clean-up", async () => {
    const original = cameraJpeg({ marker: MARKER });
    const who = { token: tokenA, user: a };
    const uploaded = await send("/api/capture/upload", null, who, { bytes: original, label: "image/jpeg" });
    expect(uploaded.status).toBe(201);
    const { id } = await uploaded.json();
    const path = `${a.id}/${id}.jpg`;
    addedFiles.push(path);
    // Stored sealed (USE-140): it opens to exactly what was sent, and nothing of it is plain.
    const raw = (await storedAt(path))!;
    expect(raw.toString("latin1")).not.toContain(MARKER);
    expect((await openStoredImage(a.id, id, raw)).equals(Buffer.from(original))).toBe(true);

    const storage: string[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/storage/v1/")) storage.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return realFetch(input, init);
    });
    try {
      expect((await send("/api/capture", { kind: "image", id, contentType: "image/jpeg" }, who)).status).toBe(201);
    } finally {
      vi.unstubAllGlobals();
    }
    addedItems.push(id);
    expect(storage).toEqual([`GET /storage/v1/object/info/items/${path}`]);
    expect((await storedAt(path))!.equals(raw)).toBe(true);
    expect(await rowOf(id)).toMatchObject({ status: "queued", priority: 0 });
  });
});

// ---------------------------------------------------------------------------
// Cross-account: finishing, claiming and the item (threat 135)
// ---------------------------------------------------------------------------

describe("finishing a clean-up", () => {
  it("is stale for another user's id, another token, or a lease that expired and was taken again, and changes nothing of either account", async () => {
    const mine = await storeImage(a, cameraPng({ marker: MARKER }));
    await storeImage(b, cameraPng({ marker: MARKER }));
    await parkCleanups(b);
    const claim = await lease(mine.itemId);
    const [beforeA, beforeB] = [await snapshot(a), await snapshot(b)];

    expect((await admin.rpc("finish_image_cleanup", { p_item_id: mine.itemId, p_user_id: b.id, p_lock_token: claim.lockToken, p_file_path: mine.path, p_error_code: null, p_retryable: false })).data).toBe("stale");
    expect((await finish({ ...claim, lockToken: randomUUID() }, mine.path)).data).toBe("stale");
    expect([await snapshot(a), await snapshot(b)]).toEqual([beforeA, beforeB]);

    // The lease expires, a claim takes it again with a new token: the old one writes nothing.
    await admin.from("image_cleanups").update({ locked_at: new Date(Date.now() - 10 * 60_000).toISOString() }).eq("item_id", mine.itemId);
    const again = await admin.rpc("claim_image_cleanups", { p_limit: 1, p_visibility_seconds: 300 });
    expect(again.data).toEqual([{ item_id: mine.itemId, user_id: a.id, lock_token: expect.any(String), attempts: 2 }]);
    const afterClaim = await snapshot(a);
    expect((await finish(claim, mine.path)).data).toBe("stale");
    expect(await snapshot(a)).toBe(afterClaim);
    expect(await snapshot(b)).toBe(beforeB);

    // The current lease does finish it.
    expect((await finish({ ...claim, lockToken: again.data![0].lock_token, attempts: 2 }, mine.path)).data).toBe("done");
    expect(await rowOf(mine.itemId)).toMatchObject({ status: "done", lock_token: null, locked_at: null, last_error: null, attempts: 2 });
  });

  it("answers gone only for the owner's own deleted item whose path no item of theirs still names", async () => {
    const mine = await storeImage(a, cameraPng({ marker: MARKER }), { by: "owner" });
    const theirs = await storeImage(b, cameraPng({ marker: MARKER }), { by: "owner" });
    const mineClaim = await lease(mine.itemId);
    const theirClaim = await lease(theirs.itemId);
    for (const [user, image] of [[a, mine], [b, theirs]] as const) {
      expect((await user.client.storage.from("items").remove([image.path])).error).toBeNull();
      expect((await user.client.rpc("delete_item", { p_item_id: image.itemId })).data).toBe("deleted");
    }
    // A naming B's deleted item: the deletion is not A's.
    expect((await finish({ ...theirClaim, userId: a.id }, theirs.path)).data).toBe("stale");
    // B's own, and A's own.
    expect((await finish(theirClaim, theirs.path)).data).toBe("gone");
    expect((await finish(mineClaim, mine.path)).data).toBe("gone");
    // An item that was never there.
    expect((await finish({ ...mineClaim, itemId: randomUUID() }, mine.path)).data).toBe("stale");
  });

  it("is stale, and the clean-up removes nothing, when another item of the owner still names the deleted item's file", async () => {
    const deleted = await storeImage(a, cameraPng({ marker: MARKER }), { by: "owner" });
    const claim = await lease(deleted.itemId);
    expect((await a.client.storage.from("items").remove([deleted.path])).error).toBeNull();
    expect((await a.client.rpc("delete_item", { p_item_id: deleted.itemId })).data).toBe("deleted");
    // Another item of A's names the same path, with a file there again.
    const sharing = randomUUID();
    expect((await admin.from("items").insert({ id: sharing, user_id: a.id, kind: "image", file_path: deleted.path })).error).toBeNull();
    addedItems.push(sharing);
    expect((await admin.storage.from("items").upload(deleted.path, await sealImage(a.id, sharing, cameraPng({ marker: MARKER })), { contentType: SEALED_LABEL })).error).toBeNull();

    expect((await finish(claim, deleted.path)).data).toBe("stale");
    // The worker itself cannot load the deleted item, so it knows no path and
    // wrote nothing: the database answers gone, and nothing is removed.
    const { deps } = cleanupDeps();
    expect(await cleanOne(claim, deps, 60_000)).toBe("gone");
    expect(await storedAt(deleted.path)).not.toBeNull();
  });

  it.each([
    ["done", null, false],
    ["retry", "file_unreadable", true],
    ["failed", "not_an_image", false],
  ] as const)("never changes the item, its description, jobs or counters, ending %s", async (outcome, code, retryable) => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }));
    const claim = await lease(image.itemId);
    const before = await itemState(image.itemId, a);
    expect((await finish(claim, image.path, code, retryable)).data).toBe(outcome);
    expect(await itemState(image.itemId, a)).toBe(before);
    expect(await rowOf(image.itemId)).toMatchObject({ status: outcome === "retry" ? "queued" : outcome, last_error: code });
  });

  it("waits as fail_job does before a retry, and fails after the last attempt", async () => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }));
    for (let attempt = 1; attempt <= 5; attempt++) {
      const claim = await lease(image.itemId);
      const started = Date.now();
      const answer = (await finish(claim, image.path, "file_unreadable", true)).data;
      if (attempt < 5) {
        expect(answer).toBe("retry");
        const wait = new Date((await rowOf(image.itemId))!.run_after).getTime() - started;
        const base = Math.min(30_000 * 4 ** (attempt - 1), 3_600_000);
        expect(wait).toBeGreaterThanOrEqual(base * 0.8 - 2000);
        expect(wait).toBeLessThanOrEqual(base * 1.2 + 2000);
      } else {
        expect(answer).toBe("failed");
      }
    }
    expect(await rowOf(image.itemId)).toMatchObject({ status: "failed", attempts: 5, last_error: "file_unreadable", lock_token: null });
  });
});

describe("claiming clean-ups", () => {
  it("hands each row out with its own user, and writes nothing to items, jobs or usage", async () => {
    const mine = await storeImage(a, cameraPng({ marker: MARKER }));
    const theirs = await storeImage(b, cameraPng({ marker: MARKER }));
    const others = async () =>
      JSON.stringify(
        await sql`select (select json_agg(i order by i.id) from public.items i where i.user_id in (${a.id}, ${b.id})) as items,
                         (select json_agg(j order by j.id) from public.jobs j where j.user_id in (${a.id}, ${b.id})) as jobs,
                         (select json_agg(u order by u.user_id, u.day) from public.usage u where u.user_id in (${a.id}, ${b.id})) as usage`,
      );
    const before = await others();
    const claimed = await admin.rpc("claim_image_cleanups", { p_limit: 10, p_visibility_seconds: 300 });
    expect(claimed.error).toBeNull();
    const ours = (claimed.data as { item_id: string; user_id: string }[]).filter((row) => [mine.itemId, theirs.itemId].includes(row.item_id));
    expect(ours.map((row) => [row.item_id, row.user_id]).sort()).toEqual([[mine.itemId, a.id], [theirs.itemId, b.id]].sort());
    expect(await others()).toBe(before);
  });

  it("takes a new save before another account's stored backlog, and each account's first before anyone's second", async () => {
    const claimOne = async () => ((await admin.rpc("claim_image_cleanups", { p_limit: 1, p_visibility_seconds: 300 })).data as { item_id: string }[])[0]?.item_id;
    const backlog = [await storeImage(b, cameraPng({ marker: MARKER })), await storeImage(b, cameraPng({ marker: MARKER }))];
    const long = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    // Stored before the migration, as the database's owner marks them. The service role cannot set a priority.
    await sql`update public.image_cleanups set priority = 1, run_after = ${long} where item_id in ${sql(backlog.map((image) => image.itemId))}`;
    const fresh = await storeImage(a, cameraPng({ marker: MARKER }));
    expect(await claimOne()).toBe(fresh.itemId);

    // A's two, waiting longer, against B's one new save, in one claim of two:
    // each account's first, never A's second before B's first.
    const more = [await storeImage(a, cameraPng({ marker: MARKER })), await storeImage(a, cameraPng({ marker: MARKER }))];
    const single = await storeImage(b, cameraPng({ marker: MARKER }));
    await sql`update public.image_cleanups set run_after = ${long} where item_id in ${sql(more.map((image) => image.itemId))}`;
    const pair = ((await admin.rpc("claim_image_cleanups", { p_limit: 2, p_visibility_seconds: 300 })).data as { item_id: string }[]).map((row) => row.item_id);
    expect(pair).toHaveLength(2);
    expect(pair).toContain(single.itemId);
    expect(pair.filter((id) => more.some((image) => image.itemId === id))).toHaveLength(1);
    // Then A's second, and only then B's stored backlog.
    expect(await claimOne()).toBe(more.find((image) => !pair.includes(image.itemId))!.itemId);
    expect(new Set([await claimOne(), await claimOne()])).toEqual(new Set(backlog.map((image) => image.itemId)));
  });

  it("takes an expired lease again with its attempt counted, and fails it after the last attempt without touching the item", async () => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }));
    const before = await itemState(image.itemId, a);
    for (let attempt = 1; attempt <= 5; attempt++) {
      await sql`update public.image_cleanups set status = 'running', attempts = ${attempt}, locked_at = now() - interval '10 minutes', lock_token = gen_random_uuid() where item_id = ${image.itemId}`;
      const claimed = (await admin.rpc("claim_image_cleanups", { p_limit: 1, p_visibility_seconds: 300 })).data as { item_id: string; attempts: number }[];
      if (attempt < 5) expect(claimed).toEqual([expect.objectContaining({ item_id: image.itemId, attempts: attempt + 1 })]);
      else expect(claimed.filter((row) => row.item_id === image.itemId)).toEqual([]);
    }
    expect(await rowOf(image.itemId)).toMatchObject({ status: "failed", last_error: "timed_out", lock_token: null });
    expect(await itemState(image.itemId, a)).toBe(before);
  });

  it.each([
    ["no limit", { p_limit: null, p_visibility_seconds: 300 }],
    ["a limit of 0", { p_limit: 0, p_visibility_seconds: 300 }],
    ["a limit of 11", { p_limit: 11, p_visibility_seconds: 300 }],
    ["a visibility of 0", { p_limit: 1, p_visibility_seconds: 0 }],
  ])("refuses %s with 22023", async (_name, args) => {
    expect((await admin.rpc("claim_image_cleanups", args)).error?.code).toBe("22023");
  });
});

// ---------------------------------------------------------------------------
// Cross-account in storage (threats 4, 6 and 135)
// ---------------------------------------------------------------------------

describe("a clean-up's storage calls", () => {
  it.each(REFUSED_PATHS)("refuse %s for a read, a look-up, a write and a removal, and storage is asked nothing", async (_name, path) => {
    const { queue, storagePaths } = spiedQueue();
    const claim: ClaimedCleanup = { itemId: randomUUID(), userId: PATH_OWNER, lockToken: randomUUID(), attempts: 1 };
    expect(await queue.readFile(claim, path, { maxBytes: 1000 })).toEqual({ status: "refused" });
    expect(await queue.fileInfo(claim, path)).toEqual({ status: "refused" });
    expect(await queue.replaceFile(claim, path, madeUpSealed(PATH_OWNER, Uint8Array.of(1)), { cacheControl: "max-age=3600" })).toBe("refused");
    expect(await queue.removeFile(claim, path)).toBe("refused");
    expect(storagePaths).toEqual([]);
  });

  it("refuse each account's claim the other account's real file, and leave it as it was", async () => {
    const mine = await storeImage(a, cameraPng({ marker: MARKER }));
    const theirs = await storeImage(b, cameraPng({ marker: MARKER }));
    const { queue, storagePaths } = spiedQueue();
    for (const [claimant, other] of [[a, theirs], [b, mine]] as const) {
      const claim: ClaimedCleanup = { itemId: randomUUID(), userId: claimant.id, lockToken: randomUUID(), attempts: 1 };
      expect(await queue.fileInfo(claim, other.path)).toEqual({ status: "refused" });
      expect(await queue.replaceFile(claim, other.path, madeUpSealed(claimant.id, cleanCopy(cameraPng({ marker: MARKER }))), { cacheControl: "max-age=3600" })).toBe("refused");
      expect(await queue.removeFile(claim, other.path)).toBe("refused");
    }
    expect(storagePaths).toEqual([]);
    for (const image of [mine, theirs]) {
      expect((await storedAt(image.path))!.equals(image.stored)).toBe(true);
      expect((await openedAt(image)).toString("latin1")).toContain(MARKER);
    }
  });

  it("of A's image read, write and look up in A's folder only, and every row and file of B stays as it was", async () => {
    const image = await capture(cameraJpeg({ marker: MARKER }), "image/jpeg", { token: tokenA, user: a });
    await storeImage(b, cameraJpeg({ marker: MARKER }), { label: "image/jpeg" });
    await parkCleanups(b);
    const beforeB = await snapshot(b);
    const { queue, storagePaths } = spiedQueue();
    const { deps } = cleanupDeps(queue);
    expect(await cleanOne(await lease(image.itemId), deps, 60_000)).toBe("cleaned");
    expect(storagePaths.length).toBeGreaterThanOrEqual(4);
    for (const request of storagePaths) expect(request).toContain(`/items/${a.id}/`);
    expect(await snapshot(b)).toBe(beforeB);
  });
});

// ---------------------------------------------------------------------------
// Cleaning real files
// ---------------------------------------------------------------------------

describe("a stored photo, after one worker run", () => {
  it("saved as a JPEG with a capture token: no location, time, device, comment or thumbnail is left, the picture and profile are byte for byte, and the item is as it was", async () => {
    const profile = fakeProfile("Display P3");
    const original = cameraJpeg({ marker: MARKER, orientation: 6, profile });
    const image = await capture(original, "image/jpeg", { token: tokenA, user: a });
    const item = await itemState(image.itemId, a);
    const object = await objectOf(image.path);

    const { result, lines } = await runWithLane();
    expect(result).toMatchObject({ status: "ok", cleaned: 1, cleanupFailed: 0 });

    // Written back sealed (USE-140): nothing of the picture is plain in storage.
    const raw = (await storedAt(image.path))!;
    expect(raw[0]).toBe(0x01);
    expect(raw.length).toBe(cleanCopy(original).length + 29);
    expect(raw.includes(cleanCopy(original).subarray(0, 64))).toBe(false);
    const stored = await openedAt(image);
    expect(stored.equals(cleanCopy(original))).toBe(true);
    expect(stored.toString("latin1")).not.toContain(MARKER);
    // Of EXIF only the orientation, in the fixed block after the plain JFIF header; then the profile; then the sample's own tables, frame and scan.
    const orientation = Buffer.from(["ffe10022", "457869660000", "4d4d002a00000008", "0001", "0112", "0003", "00000001", "00060000", "00000000"].join(""), "hex");
    expect(stored.subarray(JPEG_HEADER_BYTES, JPEG_HEADER_BYTES + 36).equals(orientation)).toBe(true);
    expect(stored.subarray(JPEG_HEADER_BYTES + 36, JPEG_HEADER_BYTES + 36 + iccSegments(profile)[0].length).equals(Buffer.from(iccSegments(profile)[0]))).toBe(true);
    expect(stored.subarray(stored.length - (JPEG_SAMPLE.length - JPEG_HEADER_BYTES)).equals(Buffer.from(JPEG_SAMPLE.subarray(JPEG_HEADER_BYTES)))).toBe(true);

    expect(await rowOf(image.itemId)).toMatchObject({ status: "done", attempts: 1, last_error: null, lock_token: null });
    expect(await itemState(image.itemId, a)).toBe(item);
    // The same object, a new version, and the sealed label and cache setting it had.
    const after = await objectOf(image.path);
    expect(object.type).toBe(SEALED_LABEL);
    expect(after).toMatchObject({ id: object.id, type: SEALED_LABEL, cache: object.cache });
    expect(after.version).not.toBe(object.version);
    expect(lines.find((line) => line.event === "image_cleanup")).toEqual({ source: "worker", event: "image_cleanup", itemId: image.itemId, outcome: "cleaned", attempt: 1, ms: expect.any(Number) });
  });

  it.each([
    ["a PNG", () => cameraPng({ marker: MARKER }), "image/png"],
    ["a WebP", () => cameraWebp({ marker: MARKER }), "image/webp"],
    ["an animated PNG", () => makeAnimatedPng({ frames: 3, extra: [pngChunk("tEXt", `Comment\0${MARKER}`)] }), "image/png"],
    ["an animated WebP", () => makeAnimatedWebp({ frames: 3, inFrame: [webpChunk("EXIF", MARKER)] }), "image/webp"],
  ] as const)("saved as %s: stored as its clean copy, every frame and colour chunk kept", async (_name, make, label) => {
    const original = make();
    const image = await storeImage(a, original, { label });
    const { deps } = cleanupDeps();
    const outcome = await cleanOne(await lease(image.itemId), deps, 60_000);
    const stored = await openedAt(image);
    expect(stored.equals(cleanCopy(original))).toBe(true);
    expect(stored.toString("latin1")).not.toContain(MARKER);
    expect(outcome).toBe(stored.equals(Buffer.from(original)) ? "already_clean" : "cleaned");
    // What a model is sent is the same before and after.
    const model = (bytes: Uint8Array) => {
      const checked = checkImage(bytes);
      return checked.status === "ok" ? Buffer.from(checked.data).toString("hex") : checked.status;
    };
    expect(model(stored)).toBe(model(original));
    expect((await objectOf(image.path)).type).toBe(SEALED_LABEL);
  });

  it("keeps the sealed label, whatever the bytes inside are (USE-140)", async () => {
    const image = await storeImage(a, cameraJpeg({ marker: MARKER }), { label: "image/png" });
    const { deps } = cleanupDeps();
    expect(await cleanOne(await lease(image.itemId), deps, 60_000)).toBe("cleaned");
    expect((await objectOf(image.path)).type).toBe(SEALED_LABEL);
    expect((await openedAt(image)).toString("latin1")).not.toContain(MARKER);
  });

  it("leaves a picture stored plain under the sealed label, round the app (threat 217), byte for byte, and fails it for good as unreadable", async () => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }), { plain: true });
    const before = await objectOf(image.path);
    const { deps, lines } = cleanupDeps();
    expect(await cleanOne(await lease(image.itemId), deps, 60_000)).toBe("failed");
    expect(await rowOf(image.itemId)).toMatchObject({ status: "failed", last_error: "unreadable" });
    expect(await objectOf(image.path)).toEqual(before);
    expect((await storedAt(image.path))!.equals(image.stored)).toBe(true);
    expect(lines[0]).toMatchObject({ outcome: "failed", errorCode: "unreadable" });
  });

  it("drawn again by the app's own pages is clean already: nothing is written, and storage's version stays", async () => {
    const image = await storeImage(a, redrawnWebp(), { label: "image/webp", by: "owner" });
    const before = await objectOf(image.path);
    const { deps, lines } = cleanupDeps();
    expect(await cleanOne(await lease(image.itemId), deps, 60_000)).toBe("already_clean");
    expect(await objectOf(image.path)).toEqual(before);
    expect(await rowOf(image.itemId)).toMatchObject({ status: "done" });
    expect(lines[0]).toMatchObject({ outcome: "already_clean" });
  });

  it.each(Object.entries(NOT_IMAGES).filter(([name]) => name !== "empty"))("named as a PNG but %s: never changed, and failed for good", async (_name, bytes) => {
    const image = await storeImage(a, bytes);
    const before = await objectOf(image.path);
    const { deps } = cleanupDeps();
    expect(await cleanOne(await lease(image.itemId), deps, 60_000)).toBe("failed");
    expect(await rowOf(image.itemId)).toMatchObject({ status: "failed", last_error: "not_an_image" });
    expect(await objectOf(image.path)).toEqual(before);
    expect((await storedAt(image.path))!.equals(image.stored)).toBe(true);
  });

  it("deleted from storage before the clean-up: failed with file_missing, and nothing is written", async () => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }));
    await admin.storage.from("items").remove([image.path]);
    const { deps } = cleanupDeps();
    expect(await cleanOne(await lease(image.itemId), deps, 60_000)).toBe("failed");
    expect(await rowOf(image.itemId)).toMatchObject({ status: "failed", last_error: "file_missing" });
    expect(await storedAt(image.path)).toBeNull();
  });

  it("is tried again when storage fails, then failed after the fifth attempt, and the file is always the original or the clean copy", async () => {
    const original = cameraPng({ marker: MARKER });
    const image = await storeImage(a, original);
    const real = createQueue(admin);
    // The first two attempts cannot read; the next two write and are told the write failed, the second after it landed; the fifth cannot write.
    let attempt = 0;
    const queue: CleanupQueue = {
      ...real,
      readFile: (owner, path, options) => (attempt <= 2 ? Promise.reject(new QueueError("read_file")) : real.readFile(owner, path, options)),
      replaceFile: async (owner, path, data, recorded) => {
        if (attempt === 4) await real.replaceFile(owner, path, data, recorded);
        throw new QueueError("replace_file");
      },
    };
    const { deps } = cleanupDeps(queue);
    const outcomes: string[] = [];
    for (attempt = 1; attempt <= 5; attempt++) {
      outcomes.push(await cleanOne(await lease(image.itemId), deps, 60_000));
      const stored = await openedAt(image);
      expect(stored.equals(Buffer.from(original)) || stored.equals(cleanCopy(original))).toBe(true);
    }
    // The fifth found the copy written by the fourth already clean.
    expect(outcomes).toEqual(["retry", "retry", "retry", "retry", "already_clean"]);
    expect(await rowOf(image.itemId)).toMatchObject({ status: "done", attempts: 5 });
    expect((await openedAt(image)).equals(cleanCopy(original))).toBe(true);

    // A file that can never be read fails after five.
    const stuck = await storeImage(a, original);
    const broken: CleanupQueue = { ...real, readFile: () => Promise.reject(new QueueError("read_file")) };
    for (let count = 1; count <= 5; count++) await cleanOne(await lease(stuck.itemId), cleanupDeps(broken).deps, 60_000);
    expect(await rowOf(stuck.itemId)).toMatchObject({ status: "failed", attempts: 5, last_error: "file_unreadable" });
    expect((await storedAt(stuck.path))!.equals(stuck.stored)).toBe(true);
  });

  it("writes nothing over a file the owner replaced while it was read, and cleans the new one next time", async () => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }), { by: "owner" });
    const replacement = cameraPng({ marker: `${MARKER}-again`, seed: Uint8Array.of(9, 9, 9) });
    const real = createQueue(admin);
    let looks = 0;
    const queue: CleanupQueue = {
      ...real,
      async fileInfo(owner, path) {
        // Just before the second look: the owner's session deletes the file and saves another at the same path.
        if (++looks === 2) {
          expect((await a.client.storage.from("items").remove([path])).error).toBeNull();
          expect((await a.client.storage.from("items").upload(path, await sealImage(a.id, image.itemId, replacement), { contentType: SEALED_LABEL })).error).toBeNull();
        }
        return real.fileInfo(owner, path);
      },
    };
    expect(await cleanOne(await lease(image.itemId), cleanupDeps(queue).deps, 60_000)).toBe("retry");
    expect(await rowOf(image.itemId)).toMatchObject({ status: "queued", last_error: "file_changed" });
    expect((await openedAt(image)).equals(Buffer.from(replacement))).toBe(true);

    expect(await cleanOne(await lease(image.itemId), cleanupDeps().deps, 60_000)).toBe("cleaned");
    expect((await openedAt(image)).equals(cleanCopy(replacement))).toBe(true);
  });

  it("can still be listed, read and deleted by its owner, and still not by another account", async () => {
    // Saved with the owner's own session. The folder rules decide who reaches
    // the file by its path, never by storage's owner column, so a write with
    // the service key cannot change who may.
    const image = await storeImage(a, cameraPng({ marker: MARKER }), { by: "owner" });
    const name = image.path.split("/")[1];
    // No download link is signed since USE-130, and no session downloads since
    // USE-133: the owner looks the file up with the session.
    const before = await a.client.storage.from("items").info(image.path);
    expect(before.error).toBeNull();

    expect(await cleanOne(await lease(image.itemId), cleanupDeps().deps, 60_000)).toBe("cleaned");
    const clean = cleanCopy(cameraPng({ marker: MARKER }));

    expect(((await a.client.storage.from("items").list(a.id)).data ?? []).map((file) => file.name)).toContain(name);
    // The file after the clean-up is the clean copy, sealed (read with the
    // service key, as the image route does since USE-133).
    expect((await a.client.storage.from("items").info(image.path)).error).toBeNull();
    const read = await admin.storage.from("items").download(image.path);
    expect((await openStoredImage(a.id, image.itemId, Buffer.from(await read.data!.arrayBuffer()))).equals(clean)).toBe(true);
    expect(((await b.client.storage.from("items").list(a.id)).data ?? []).map((file) => file.name)).not.toContain(name);
    expect((await b.client.storage.from("items").createSignedUrl(image.path, 60)).error).not.toBeNull();
    expect((await b.client.storage.from("items").download(image.path)).data).toBeNull();
    expect((await b.client.storage.from("items").info(image.path)).error).not.toBeNull();
    await b.client.storage.from("items").remove([image.path]);
    expect(await storedAt(image.path)).not.toBeNull();
    expect((await a.client.storage.from("items").remove([image.path])).data).toHaveLength(1);
    expect(await storedAt(image.path)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The owner's delete during a clean-up (threat 136)
// ---------------------------------------------------------------------------

describe("a clean-up racing the owner's delete", () => {
  /** The owner deletes the item as the item page does: the route, with their session. */
  const ownerDeletes = async (itemId: string) => {
    const request = new Request(`http://localhost:3000/api/items/${itemId}`, {
      method: "DELETE",
      headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": a.id },
      body: "{}",
    });
    const response = await withJar(a.jar, () => deleteRoute(request, { params: Promise.resolve({ id: itemId }) }));
    return response.status;
  };
  const leftOf = async (image: { itemId: string; path: string }) => ({
    item: (await sql`select id from public.items where id = ${image.itemId}`).length,
    row: await rowOf(image.itemId),
    file: await storedAt(image.path),
  });

  it("leaves nothing when the delete lands between the read and the last look", async () => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }), { by: "owner" });
    const real = createQueue(admin);
    const queue: CleanupQueue = {
      ...real,
      async readFile(owner, path, options) {
        const file = await real.readFile(owner, path, options);
        expect(await ownerDeletes(image.itemId)).toBe(200);
        return file;
      },
    };
    expect(await cleanOne(await lease(image.itemId), cleanupDeps(queue).deps, 60_000)).toBe("gone");
    expect(await leftOf(image)).toEqual({ item: 0, row: null, file: null });
  });

  it("removes the file its write put back when the delete lands between the last look and the write", async () => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }), { by: "owner" });
    const real = createQueue(admin);
    let written = false;
    const queue: CleanupQueue = {
      ...real,
      async replaceFile(owner, path, data, recorded) {
        expect(await ownerDeletes(image.itemId)).toBe(200);
        const answer = await real.replaceFile(owner, path, data, recorded);
        written = (await storedAt(path)) !== null;
        return answer;
      },
    };
    expect(await cleanOne(await lease(image.itemId), cleanupDeps(queue).deps, 60_000)).toBe("gone");
    // The write really did put the file back, and the clean-up took it away again.
    expect(written).toBe(true);
    expect(await leftOf(image)).toEqual({ item: 0, row: null, file: null });
  });

  it("makes the delete say the item is still saved when the write lands between its two steps, and the next delete finishes it", async () => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }), { by: "owner" });
    const real = createQueue(admin);
    const queue: CleanupQueue = {
      ...real,
      async replaceFile(owner, path, data, recorded) {
        // The delete's first step: the owner's session removes the file.
        expect((await a.client.storage.from("items").remove([path])).error).toBeNull();
        return real.replaceFile(owner, path, data, recorded);
      },
    };
    expect(await cleanOne(await lease(image.itemId), cleanupDeps(queue).deps, 60_000)).toBe("cleaned");
    // Its second step: the database sees the file again and deletes nothing.
    expect((await a.client.rpc("delete_item", { p_item_id: image.itemId })).data).toBe("file_present");
    expect((await leftOf(image)).item).toBe(1);
    // Deleting again, as the page offers, finishes it.
    expect(await ownerDeletes(image.itemId)).toBe(200);
    expect(await leftOf(image)).toEqual({ item: 0, row: null, file: null });
  });
});

// ---------------------------------------------------------------------------
// The lane in a run, whatever the AI's state (threat 27)
// ---------------------------------------------------------------------------

describe("a run's clean-up lane", () => {
  const IMAGES_AND_NOTES = { image: enrichImage, note: enrichNote };

  it("cleans an image marked don't analyze, and no model is called for it", async () => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }), { skipAi: true });
    const { ai, calls } = recordingAi();
    const { result } = await runWithLane({ createAi: () => ai, enrichers: IMAGES_AND_NOTES });
    expect(result).toMatchObject({ cleaned: 1 });
    expect(calls).toEqual([]);
    expect((await openedAt(image)).toString("latin1")).not.toContain(MARKER);
    expect(await rowOf(image.itemId)).toMatchObject({ status: "done" });
  });

  it.each([
    [
      "the AI settings cannot be read",
      {
        createAi: () => {
          throw new Error("AI_DESCRIBE_API_KEY is not set.");
        },
      },
      "ai_config",
    ],
    [
      "the ceiling's settings cannot be read",
      {
        readBudget: () => {
          throw new Error("no ceiling");
        },
      },
      "ai_config",
    ],
  ] as const)("cleans when %s, and the run still ends %s", async (_name, change, status) => {
    const image = await storeImage(a, cameraPng({ marker: MARKER }));
    const { result } = await runWithLane(change);
    expect(result).toMatchObject({ status, claimed: 0, cleaned: 1 });
    expect((await openedAt(image)).toString("latin1")).not.toContain(MARKER);
  });

  it.each([
    ["a wrong setting", new AiCallError({ kind: "config", setting: "key" }), "ai_config"],
    ["a busy provider", new AiCallError({ kind: "busy", retryAfterMs: 1000 }), "ai_busy"],
  ])("cleans when the rounds stop for %s, and calls no model for the image", async (_name, failure, status) => {
    const note = await a.client.from("items").insert(await ownRow(a, { kind: "note", user_note: "a note that meets the provider" })).select("id").single();
    addedItems.push(note.data!.id);
    const image = await storeImage(a, cameraPng({ marker: MARKER }), { skipAi: true });
    const sent: DescribeInput[] = [];
    const ai: AiAdapter = {
      async describe(input) {
        sent.push(input);
        throw failure;
      },
      async embed() {
        return null;
      },
    };
    const { result } = await runWithLane({ createAi: () => ai, enrichers: IMAGES_AND_NOTES });
    expect(result).toMatchObject({ status, cleaned: 1 });
    expect(sent.some((input) => input.kind === "text")).toBe(true);
    // Since USE-52 a wrong setting sends a settings probe of each input type,
    // and the image probe sends a picture of its own. The stored image, which
    // is not to be analyzed, is never sent.
    const probe = probeInput("image");
    if (probe.kind !== "image") throw new Error("the image probe sends a picture");
    for (const input of sent) if (input.kind === "image") expect(Buffer.from(input.data).equals(Buffer.from(probe.data))).toBe(true);
    expect((await openedAt(image)).toString("latin1")).not.toContain(MARKER);
  });

  it("cleans when the owner's daily AI ceiling is reached, and calls no model", async () => {
    const note = await a.client.from("items").insert(await ownRow(a, { kind: "note", user_note: "over the ceiling" })).select("id").single();
    addedItems.push(note.data!.id);
    const image = await storeImage(a, cameraPng({ marker: MARKER }));
    const { ai, calls } = recordingAi();
    const { result } = await runWithLane({ createAi: () => ai, enrichers: IMAGES_AND_NOTES, readBudget: () => ({ ...FAR_CEILINGS, userCeilingUsd: 0 }) });
    expect(result).toMatchObject({ cleaned: 1 });
    expect(calls).toEqual([]);
    expect((await openedAt(image)).toString("latin1")).not.toContain(MARKER);
  });
});

// ---------------------------------------------------------------------------
// Sealed files (USE-140)
// ---------------------------------------------------------------------------

describe("the items bucket keeps no earlier version of a file", () => {
  // With storage's object versioning on, a replaced or deleted file's bytes
  // would be kept, so the clean-up's write-over would leave the original
  // behind. The USE-140 migration refuses to run unless it is off; this pins
  // it off on the local stack, as the hosted check found it (DISABLED).
  it("has versioning off for items, and one object per name after a write-over", async () => {
    const [bucket] = await sql`select versioning_status::text as status from storage.buckets where id = 'items'`;
    expect(bucket.status).toBe("DISABLED");
    const image = await storeImage(a, cameraJpeg({ marker: MARKER }), { label: "image/jpeg" });
    expect(await cleanOne(await lease(image.itemId), cleanupDeps().deps, 60_000)).toBe("cleaned");
    const rows = await sql`select version from storage.objects where bucket_id = 'items' and name = ${image.path}`;
    expect(rows).toHaveLength(1);
  });
});

describe("a clean-up with a wrong main key", () => {
  it.each(wrongMainKeys().map(({ name, settings }) => [name, settings] as const))("claims nothing with %s: the row and the file stay byte for byte, and the right key then cleans it", async (_name, settings) => {
    const image = await storeImage(a, cameraJpeg({ marker: MARKER }), { label: "image/jpeg" });
    const [before] = await sql`select * from public.image_cleanups where item_id = ${image.itemId}`;
    const object = await objectOf(image.path);
    const { result } = await withMainKey(settings, () => runWithLane());
    expect(result).toMatchObject({ status: "content_key", claimed: 0, cleaned: 0, cleanupFailed: 0 });
    const [after] = await sql`select * from public.image_cleanups where item_id = ${image.itemId}`;
    expect(after).toEqual(before);
    expect(await objectOf(image.path)).toEqual(object);
    // With the run's own key, the same image is cleaned.
    const { result: right } = await runWithLane();
    expect(right).toMatchObject({ cleaned: 1 });
    expect((await openedAt(image)).toString("latin1")).not.toContain(MARKER);
  });
});
