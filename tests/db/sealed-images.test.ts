import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { downloadImage } from "@/lib/export/client";
import { cleanOne } from "@/lib/worker/cleanup";
import { enrichImage } from "@/lib/worker/enrichers/image";
import { cameraJpeg, cameraPng, makePng } from "@/lib/worker/enrichers/image-samples";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue, type ClaimedCleanup } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { openContent } from "../sealed";
import { cookieHeader, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";
import { fileKeyOf, openStoredImage, SEALED_LABEL, SEALED_OVERHEAD } from "./sealed-files";

// Saved images stored sealed (USE-140, decision 134, threats 6, 18, 48, 134,
// 206, 208 and 217). Every new image is sealed by the app before storage
// sees it, with its account's key, bound to `storage.items`, the account and
// the item, and labelled application/octet-stream. The image route, the
// worker and the export open it; a file that won't open is "can't be read"
// for its owner, and nothing of it is ever sent.
//
// A is the owner, B the other account. Every refusal has a positive case
// beside it: B's own picture still shows, A's other picture still shows.
// Every picture is made up in code.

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
const { GET: imageRoute } = await import("@/app/api/items/[id]/image/route");
const { createToken } = await import("@/lib/tokens/manage");

// The database's owner: for storage.objects, account keys and the migration's guard.
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const MARKER = `PRIVATE-${randomUUID()}`;
const EXTENSION = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
type Label = keyof typeof EXTENSION;
type Who = { session: SessionUser } | { token: string; user: SessionUser };

let a: SessionUser;
let b: SessionUser;
let tokenA: string;

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("sealed-images-a"), createUserWithData("sealed-images-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
  const issued = await withJar(a.jar, () => createToken(a.id, "sealed images"));
  if (!issued.ok) throw new Error(`token: ${issued.error}`);
  tokenA = issued.token;
}, 60_000);

afterEach(async () => {
  // Each test's jobs and clean-ups wait, so no later run claims them by surprise.
  await parkQueuedJobs(a, b);
  const later = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  await admin.from("image_cleanups").update({ run_after: later }).in("user_id", [a.id, b.id]).eq("status", "queued");
  await sql`update public.usage set captures = 0, imported = 0 where user_id in (${a.id}, ${b.id})`;
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ownerOf = (who: Who) => ("token" in who ? who.user : who.session);

/** One capture request the way the app receives it: through the proxy, then the route. */
async function send(path: "/api/capture" | "/api/capture/upload", who: Who, body: { json?: unknown; image?: { bytes: Uint8Array; label: Label }; query?: string }) {
  const headers = new Headers({ host: HOST, "content-type": body.image ? body.image.label : "application/json" });
  if ("token" in who) headers.set("authorization", `Bearer ${who.token}`);
  else {
    headers.set("cookie", cookieHeader(who.session.jar));
    headers.set("origin", SITE);
  }
  const request = new NextRequest(`${SITE}${path}${body.query ?? ""}`, {
    method: "POST",
    headers,
    body: body.image ? (Buffer.from(body.image.bytes) as BodyInit) : JSON.stringify(body.json),
  });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  const route = path === "/api/capture" ? captureRoute : uploadRoute;
  return withJar("session" in who ? who.session.jar : undefined, () => route(request));
}

/** Save an image as a client does: its bytes to the app, then the confirm. */
async function save(who: Who, bytes: Uint8Array, label: Label, extra: Record<string, unknown> = {}) {
  const uploaded = await send("/api/capture/upload", who, { image: { bytes, label } });
  if (uploaded.status !== 201) throw new Error(`upload: ${uploaded.status} ${await uploaded.text()}`);
  const { id } = (await uploaded.json()) as { id: string };
  const saved = await send("/api/capture", who, { json: { kind: "image", id, contentType: label, ...extra } });
  if (saved.status !== 201) throw new Error(`capture: ${saved.status} ${await saved.text()}`);
  return { itemId: id, path: `${ownerOf(who).id}/${id}.${EXTENSION[label]}` };
}

/** What storage holds at `path`. */
async function raw(path: string): Promise<Buffer> {
  const { data, error } = await admin.storage.from("items").download(path);
  if (error) throw new Error(`download: ${error.message}`);
  return Buffer.from(await data.arrayBuffer());
}

/** Storage's own record of a file: its label and size. */
async function recorded(path: string) {
  const [row] = await sql`select metadata->>'mimetype' as type, (metadata->>'size')::int as size from storage.objects where bucket_id = 'items' and name = ${path}`;
  return row ? { type: row.type as string, size: row.size as number } : null;
}

/** One picture request as the page's own fetch makes it, with `user`'s session. */
function picture(user: SessionUser, id: string): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty", cookie: cookieHeader(user.jar) };
  const request = new NextRequest(`${SITE}/api/items/${id}/image`, { headers });
  return withJar(user.jar, () => imageRoute(request, { params: Promise.resolve({ id }) }), headers);
}

/** Write `bytes` over the file at `path` with the service key, as a person with the Storage browser could. */
async function overwrite(path: string, bytes: Uint8Array) {
  const { error } = await admin.storage.from("items").update(path, bytes, { contentType: SEALED_LABEL });
  if (error) throw new Error(`overwrite: ${error.message}`);
}

/** Take a clean-up's lease by hand, as a claim does. */
async function lease(itemId: string): Promise<ClaimedCleanup> {
  const lockToken = randomUUID();
  const [row] = await sql`update public.image_cleanups set status = 'running', locked_at = now(), lock_token = ${lockToken}, attempts = attempts + 1
                           where item_id = ${itemId} returning user_id, attempts`;
  return { itemId, userId: row.user_id as string, lockToken, attempts: row.attempts as number };
}

/** A model stand-in that records every call. */
function recordingAi() {
  const calls: string[] = [];
  const ai: AiAdapter = {
    async describe(input) {
      calls.push(input.kind);
      return { status: "ok", model: "test/describe", inputTokens: 1, outputTokens: 1, description: { title: "T", summary: "S", itemType: "image", tags: [], extractedText: "" } };
    },
    async embed() {
      calls.push("embed");
      return null;
    },
  };
  return { ai, calls };
}

/** One worker run that describes images only, with no clean-up lane. */
function describeRun(ai: AiAdapter) {
  return runWorker({ queue: createQueue(admin), createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger(() => {}), enrichers: { image: enrichImage } }, { runConcurrency: 1 });
}

// ---------------------------------------------------------------------------
// Every way of saving seals
// ---------------------------------------------------------------------------

describe("an image saved by every way the app takes one", () => {
  // The add button, Android share and the screenshot import are the page's
  // own requests with the session (the import's confirm names its import); a
  // capture token is the shortcut's.
  const ways: [name: string, who: () => Who, extra: () => Promise<Record<string, unknown>>][] = [
    ["the add button or Android share, with the session", () => ({ session: a }), async () => ({})],
    [
      "the screenshot import, with the session",
      () => ({ session: a }),
      async () => {
        const importId = randomUUID();
        expect((await a.client.from("imports").insert({ id: importId })).error).toBeNull();
        return { importId };
      },
    ],
    ["a capture token", () => ({ token: tokenA, user: a }), async () => ({})],
  ];

  it.each(ways)("is stored sealed for %s: unreadable bytes in storage, the picture byte for byte through the app", async (_name, who, extra) => {
    const image = cameraJpeg({ marker: MARKER });
    const saved = await save(who(), image, "image/jpeg", await extra());
    const stored = await raw(saved.path);
    // What the Storage browser gives: no marker, no JPEG header, 29 bytes more, the sealed label.
    expect(stored[0]).toBe(0x01);
    expect(stored.length).toBe(image.length + SEALED_OVERHEAD);
    expect(stored.toString("latin1")).not.toContain(MARKER);
    expect(stored.includes(Buffer.from(image.subarray(0, 32)))).toBe(false);
    expect(await recorded(saved.path)).toEqual({ type: SEALED_LABEL, size: image.length + SEALED_OVERHEAD });
    // It opens with A's own key, for this item, to the picture exactly.
    expect((await openStoredImage(a.id, saved.itemId, stored)).equals(Buffer.from(image))).toBe(true);
    // And for nothing else: not another item of A's, not B's key.
    const key = await fileKeyOf(a.id);
    expect(() => openContent(key, "storage.items", randomUUID(), stored)).toThrow();
    expect(() => openContent(key, "items.user_note", saved.itemId, stored)).toThrow();
    expect(() => openContent(key, "storage.items", saved.itemId, stored)).not.toThrow();
    await expect(openStoredImage(b.id, saved.itemId, stored)).rejects.toThrow();
    // The owner sees it as before: the route opens it and sends the picture.
    const response = await picture(a, saved.itemId);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("content-length")).toBe(String(image.length));
    expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(image))).toBe(true);
  });

  it("is exported readable: the export's download through the route gives the picture's clean copy", async () => {
    const image = cameraPng({ marker: MARKER });
    const saved = await save({ session: a }, image, "image/png");
    const size = (await recorded(saved.path))!.size;
    const got = await downloadImage(() => picture(a, saved.itemId), `/api/items/${saved.itemId}/image`, size);
    if (typeof got === "string" || "slowDown" in got || "dataBudget" in got || "sessionBusy" in got) throw new Error(JSON.stringify(got));
    const kept = Buffer.from(await got.blob.arrayBuffer());
    expect(kept.toString("latin1")).not.toContain(MARKER);
    expect(got.sniffed.extension).toBe("png");
  });
});

// ---------------------------------------------------------------------------
// Cross-account: a file copied from B's folder into A's
// ---------------------------------------------------------------------------

describe("a file copied from account B's folder over account A's picture (the issue's cross-account test)", () => {
  it("shows A that the item can't be read, never B's picture, everywhere it is read, and leaves B's own as it was", async () => {
    const theirs = cameraPng({ marker: `B-${MARKER}` });
    const bImage = await save({ session: b }, theirs, "image/png");
    const aImage = await save({ session: a }, makePng(), "image/png");
    // Someone with the Storage browser copies B's file over A's.
    const copied = await raw(bImage.path);
    await overwrite(aImage.path, copied);
    expect((await raw(aImage.path)).equals(copied)).toBe(true);
    const leakedBy = (body: Buffer) => body.includes(Buffer.from(theirs.subarray(0, 32))) || body.toString("latin1").includes(`B-${MARKER}`);

    // The route: 404 unreadable, with nothing of B's picture.
    const response = await picture(a, aImage.itemId);
    expect(response.status).toBe(404);
    const body = Buffer.from(await response.arrayBuffer());
    expect(JSON.parse(body.toString())).toEqual({ error: "unreadable", message: "This image can't be read." });
    expect(leakedBy(body)).toBe(false);

    // The export: the download fails, so the picture is listed as missing.
    const size = (await recorded(aImage.path))!.size;
    expect(await downloadImage(() => picture(a, aImage.itemId), `/api/items/${aImage.itemId}/image`, size)).toBe("failed");

    // The describe job: failed for good as unreadable, and no model was asked.
    // Only A's job is due: B's own picture's job waits.
    await parkQueuedJobs(a, b);
    await sql`update public.jobs set run_after = now() where item_id = ${aImage.itemId} and status = 'queued'`;
    const { ai, calls } = recordingAi();
    await describeRun(ai);
    const [job] = await sql`select status, last_error from public.jobs where item_id = ${aImage.itemId}`;
    expect(job).toEqual({ status: "failed", last_error: "unreadable" });
    expect(calls).toEqual([]);

    // The clean-up: failed for good as unreadable, and the file left byte for byte.
    const outcome = await cleanOne(await lease(aImage.itemId), { queue: createQueue(admin), log: createWorkerLogger(() => {}), now: Date.now }, 60_000);
    expect(outcome).toBe("failed");
    const [cleanup] = await sql`select status, last_error from public.image_cleanups where item_id = ${aImage.itemId}`;
    expect(cleanup).toEqual({ status: "failed", last_error: "unreadable" });
    expect((await raw(aImage.path)).equals(copied)).toBe(true);

    // B's own picture still shows to B, byte for byte.
    const own = await picture(b, bImage.itemId);
    expect(own.status).toBe(200);
    expect(Buffer.from(await own.arrayBuffer()).equals(Buffer.from(theirs))).toBe(true);
  });

  it("within one account: item X's file copied over item Y's can't be read for Y, while X still shows", async () => {
    const x = await save({ session: a }, cameraJpeg({ marker: `X-${MARKER}` }), "image/jpeg");
    const y = await save({ session: a }, cameraJpeg({ marker: `Y-${MARKER}` }), "image/jpeg");
    await overwrite(y.path, await raw(x.path));
    const response = await picture(a, y.itemId);
    expect(response.status).toBe(404);
    const body = Buffer.from(await response.arrayBuffer());
    expect(JSON.parse(body.toString()).error).toBe("unreadable");
    expect(body.toString("latin1")).not.toContain(`X-${MARKER}`);
    const shown = await picture(a, x.itemId);
    expect(shown.status).toBe(200);
    expect(Buffer.from(await shown.arrayBuffer()).toString("latin1")).toContain(`X-${MARKER}`);
  });
});

// ---------------------------------------------------------------------------
// The clean-up's key: cleanup_account_key
// ---------------------------------------------------------------------------

describe("cleanup_account_key (rule 2)", () => {
  const ask = (itemId: string, userId: string, lockToken: string) => admin.rpc("cleanup_account_key", { p_item_id: itemId, p_user_id: userId, p_lock_token: lockToken });
  const keyRow = async (userId: string) => {
    const [row] = await sql`select kek_id, '\\x' || encode(wrapped, 'hex') as wrapped from public.account_keys where user_id = ${userId}`;
    return row ? { kek_id: row.kek_id as string, wrapped: row.wrapped as string } : null;
  };

  it("answers the account's own key for its running claim, and nothing for any other ask", async () => {
    const mine = await save({ session: a }, makePng(), "image/png");
    const theirs = await save({ session: b }, makePng(), "image/png");
    const claim = await lease(mine.itemId);
    const theirClaim = await lease(theirs.itemId);
    // The positive case: A's claim gets A's own row.
    const right = await ask(claim.itemId, claim.userId, claim.lockToken);
    expect(right.error).toBeNull();
    expect(right.data).toEqual([await keyRow(a.id)]);
    expect(right.data).not.toEqual([await keyRow(b.id)]);

    for (const [name, itemId, userId, lockToken] of [
      ["another lock token", claim.itemId, claim.userId, randomUUID()],
      ["another user", claim.itemId, b.id, claim.lockToken],
      ["another item", theirs.itemId, a.id, claim.lockToken],
      ["B's claim asked with A's id", theirs.itemId, a.id, theirClaim.lockToken],
      ["an item that does not exist", randomUUID(), a.id, claim.lockToken],
    ] as const) {
      const answer = await ask(itemId, userId, lockToken);
      expect(answer.error, name).toBeNull();
      expect(answer.data, name).toEqual([]);
    }

    // A claim that is not running: queued, done or failed.
    for (const status of ["queued", "done", "failed"] as const) {
      await sql`update public.image_cleanups set status = ${status}, locked_at = null, lock_token = case when ${status} = 'queued' then null else lock_token end where item_id = ${claim.itemId}`;
      expect((await ask(claim.itemId, claim.userId, claim.lockToken)).data, status).toEqual([]);
      await sql`update public.image_cleanups set status = 'running', locked_at = now(), lock_token = ${claim.lockToken} where item_id = ${claim.itemId}`;
    }
    expect((await ask(claim.itemId, claim.userId, claim.lockToken)).data).toEqual([await keyRow(a.id)]);
  });

  it("never makes a key: a running claim of an account with no key gets nothing, and still has none", async () => {
    const keyless = await createUserWithData("sealed-images-keyless");
    try {
      await parkQueuedJobs(keyless);
      // The seed stores its content sealed since USE-143, which takes a key:
      // it is removed here, for an account that has none.
      await sql`delete from public.account_keys where user_id = ${keyless.id}`;
      expect(await keyRow(keyless.id)).toBeNull();
      const claim = await lease(keyless.imageItemId);
      const answer = await ask(claim.itemId, claim.userId, claim.lockToken);
      expect(answer.error).toBeNull();
      expect(answer.data).toEqual([]);
      expect(await keyRow(keyless.id)).toBeNull();
    } finally {
      await deleteUser(keyless as TestUser);
    }
  });

  it("can be called by the service role only", async () => {
    const mine = await save({ session: a }, makePng(), "image/png");
    const claim = await lease(mine.itemId);
    for (const client of [anon, a.client, b.client]) expect((await client.rpc("cleanup_account_key", { p_item_id: claim.itemId, p_user_id: claim.userId, p_lock_token: claim.lockToken })).error).not.toBeNull();
    const [grants] = await sql`select
      has_function_privilege('anon', 'public.cleanup_account_key(uuid, uuid, uuid)', 'execute') as anon,
      has_function_privilege('authenticated', 'public.cleanup_account_key(uuid, uuid, uuid)', 'execute') as authenticated,
      has_function_privilege('service_role', 'public.cleanup_account_key(uuid, uuid, uuid)', 'execute') as service_role`;
    expect(grants).toEqual({ anon: false, authenticated: false, service_role: true });
  });
});

// ---------------------------------------------------------------------------
// The migration
// ---------------------------------------------------------------------------

describe("the USE-140 migration", () => {
  const migration = readFileSync(new URL("../../supabase/migrations/20261216090000_sealed_images.sql", import.meta.url), "utf8");
  // The guard: the migration's first block, run as it is written.
  const guard = /^do \$\$\n[\s\S]*?\n\$\$;/m.exec(migration)?.[0];

  it("keeps versioning off; since USE-143 the bucket takes the sealed label only", async () => {
    const [bucket] = await sql`select allowed_mime_types::text[] as types, versioning_status::text as versioning from storage.buckets where id = 'items'`;
    expect(bucket.types).toEqual([SEALED_LABEL]);
    expect(bucket.versioning).toBe("DISABLED");
  });

  it.each(["image/jpeg", "image/png", "image/webp"])("refuses an upload labelled %s by the owner's session and by the service key, and stores nothing (USE-143)", async (label) => {
    for (const [who, client] of [
      ["session", a.client],
      ["service key", admin],
    ] as const) {
      const name = `${randomUUID()}.png`;
      const refused = await client.storage.from("items").upload(`${a.id}/${name}`, makePng(), { contentType: label });
      expect(refused.error, who).not.toBeNull();
      expect(String((refused.error as { statusCode?: unknown }).statusCode), who).toBe("415");
      expect(((await admin.storage.from("items").list(a.id, { search: name })).data ?? []).map((entry) => entry.name), who).toEqual([]);
      // The same bytes under the sealed label are taken: the label is what is refused.
      const taken = await client.storage.from("items").upload(`${a.id}/${name}`, makePng(), { contentType: SEALED_LABEL });
      expect(taken.error, who).toBeNull();
      expect((await admin.storage.from("items").remove([`${a.id}/${name}`])).error, who).toBeNull();
    }
  });

  it("refuses A's session an upload into B's folder under the sealed label, and stores nothing, while B's own goes in (USE-143)", async () => {
    const name = `${randomUUID()}.png`;
    const into = `${b.id}/${name}`;
    const refused = await a.client.storage.from("items").upload(into, makePng(), { contentType: SEALED_LABEL });
    expect(refused.error).not.toBeNull();
    expect(((await admin.storage.from("items").list(b.id, { search: name })).data ?? []).map((entry) => entry.name)).toEqual([]);
    expect((await b.client.storage.from("items").upload(into, makePng(), { contentType: SEALED_LABEL })).error).toBeNull();
    expect(((await admin.storage.from("items").list(b.id, { search: name })).data ?? []).map((entry) => entry.name)).toEqual([name]);
    expect((await admin.storage.from("items").remove([into])).error).toBeNull();
  });

  it("passes the guard with versioning off, the value hosted storage reported, and refuses to run with it on or paused", async () => {
    expect(guard).toContain("versioning_status");
    expect(guard).toContain("is distinct from 'DISABLED'");
    // Off, as here and as hosted storage reported it on 16 December 2026.
    await sql.unsafe(guard!);
    for (const status of ["ENABLED", "SUSPENDED"]) {
      // In a transaction that is always rolled back: storage refuses ever to turn versioning off again.
      const refused = await sql
        .begin(async (tx) => {
          if (status === "SUSPENDED") await tx`update storage.buckets set versioning_status = 'ENABLED' where id = 'items'`;
          await tx`update storage.buckets set versioning_status = ${status} where id = 'items'`;
          await tx.unsafe(guard!);
          throw new Error("the guard let it through");
        })
        .catch((error: unknown) => error as Error);
      expect(refused.message, status).toContain("the items bucket keeps earlier versions of files; see USE-140");
    }
    const [after] = await sql`select versioning_status::text as versioning from storage.buckets where id = 'items'`;
    expect(after.versioning).toBe("DISABLED");
  });

  it("names a missing items bucket as missing, not as one that keeps earlier versions", async () => {
    // Rolled back like the cases above: the bucket and its files come back as they were.
    const refused = await sql
      .begin(async (tx) => {
        await tx`select set_config('storage.allow_delete_query', 'true', true)`;
        await tx`delete from storage.objects where bucket_id = 'items'`;
        const gone = await tx`delete from storage.buckets where id = 'items' returning id`;
        expect(gone).toHaveLength(1);
        await tx.unsafe(guard!);
        throw new Error("the guard let it through");
      })
      .catch((error: unknown) => error as Error);
    expect(refused.message).toContain("the items bucket is missing; see USE-140");
    expect(refused.message).not.toContain("keeps earlier versions");
    const [bucket] = await sql`select versioning_status::text as versioning from storage.buckets where id = 'items'`;
    expect(bucket.versioning).toBe("DISABLED");
  });
});
