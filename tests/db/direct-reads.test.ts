import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import type { SealedFile } from "@/lib/crypto";

import { cookieHeader, signIn, withJar, type SessionUser } from "./app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, PNG } from "./helpers";
import { openStoredImage, SEALED_LABEL, sealImage } from "./sealed-files";

// Image reads go only through the app (USE-133, decision 144, threat 239). A
// signed-in session used to be able to download its own files straight from
// storage, as often as it liked, and every download was egress from the
// shared free plan that no limit saw. Now the restrictive select policy
// items_files_no_direct_reads lets a session see a row of the items bucket
// only while storage runs an upload, a look-up, a listing or a removal, and
// the app's image route reads with the service key, after the session's own
// count and item read.
//
// The reproduction and the operation-by-operation check fail when the policy
// is dropped (tried on a private stack on 17 December 2026: those two fail,
// the rest pass); QA drops it once, on a private stack only, and records
// that. The other tests are the controls and the app's own uses, which must
// pass with the policy and without it. Each refusal has a positive case
// beside it, so none can pass on an empty bucket or a dead session.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// The image route's read (src/lib/storage/read-own-image.ts, CLAUDE.md rule 2).
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

const { GET: imageRoute } = await import("@/app/api/items/[id]/image/route");
const { storageSteps } = await import("@/lib/capture/context");
const { readStoredFiles } = await import("@/lib/export/read");
const { readOwnImage } = await import("@/lib/storage/read-own-image");

const SITE = "https://tuckaway.example";

/** The operations a session may run on the items bucket, as the migration lists them. */
const ALLOWED = [
  "storage.object.upload",
  "object.get_authenticated_info",
  "object.head_authenticated_info",
  "storage.object.info_authenticated",
  "storage.object.list",
  "storage.object.delete_many",
];
/** Operations that send a file, or that the app never runs with a session, and one storage may add later. */
const REFUSED = [
  "storage.object.get_authenticated",
  "storage.render.image_authenticated",
  "storage.s3.object.get",
  "storage.object.copy",
  "storage.object.move",
  "storage.object.sign",
  "storage.object.list_v2",
  "storage.object.delete",
  "storage.tus.upload.create",
  "some.future.op",
  "",
];

let a: SessionUser;
let b: SessionUser;
/** A's seeded file as storage holds it: sealed, so not the picture's own bytes. */
let aStored: Buffer;
/** Files a test added, removed after the file's tests. */
const added: string[] = [];

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("direct-a"), createUserWithData("direct-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
  const stored = await admin.storage.from("items").download(a.filePath);
  if (stored.error) throw new Error(`seed file: ${stored.error.message}`);
  aStored = Buffer.from(await stored.data.arrayBuffer());
}, 60_000);

beforeEach(async () => {
  await sql`delete from private.request_counts where user_id in (${a.id}, ${b.id})`;
});

afterAll(async () => {
  if (added.length > 0) await admin.storage.from("items").remove(added);
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

const tokenOf = async (user: SessionUser) => (await user.client.auth.getSession()).data.session!.access_token;
const asSession = async (user: SessionUser) => ({ apikey: local.anonKey, authorization: `Bearer ${await tokenOf(user)}` });

/** A raw request to storage with `user`'s own session: what a script with the browser's token can send. */
async function raw(user: SessionUser, method: string, route: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${local.url}/storage/v1/${route}`, { method, headers: { ...(await asSession(user)), ...headers } });
  return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
}

/** The image route, as the page's <img> asks it. */
async function picture(user: SessionUser | null, id: string, headers: Record<string, string> = {}) {
  const all: Record<string, string> = { "sec-fetch-site": "same-origin", "sec-fetch-dest": "image", ...headers };
  if (user) all.cookie = cookieHeader(user.jar);
  return withJar(user?.jar, () => imageRoute(new NextRequest(`${SITE}/api/items/${id}/image`, { headers: all }), { params: Promise.resolve({ id }) }), all);
}

/** Whether `body` holds any of the stored file: its first 32 bytes are enough to tell. */
const holdsFile = (body: Buffer) => body.includes(aStored.subarray(0, 32));

describe("a session's direct download of its own file (the reproduction)", () => {
  it("gets no bytes by either GET route, by supabase-js, with an ETag, or as a transform", async () => {
    const etag = (await admin.storage.from("items").info(a.filePath)).data?.etag;
    expect(etag).toEqual(expect.any(String));
    const tries = {
      authenticated: await raw(a, "GET", `object/authenticated/items/${a.filePath}`),
      short: await raw(a, "GET", `object/items/${a.filePath}`),
      withEtag: await raw(a, "GET", `object/authenticated/items/${a.filePath}`, { "if-none-match": `"${String(etag).replace(/"/g, "")}"` }),
      transform: await raw(a, "GET", `render/image/authenticated/items/${a.filePath}?width=10`),
    };
    for (const [what, reply] of Object.entries(tries)) {
      expect([200, 304], what).not.toContain(reply.status);
      expect(holdsFile(reply.body), what).toBe(false);
    }
    // Storage's own "not found", before a byte is sent.
    expect(tries.authenticated.body.toString()).toMatch(/not.?found/i);
    const client = await a.client.storage.from("items").download(a.filePath);
    expect(client.data).toBeNull();
    expect(client.error).not.toBeNull();
  });

  it("is refused by this policy alone: the file is there, the session is live and its own, and it looks the file up, lists it and asks for its headers", async () => {
    // The file exists, and is A's.
    expect((await openStoredImage(a.id, a.imageItemId, aStored)).equals(PNG)).toBe(true);
    // The folder rule and the session guard let A in.
    const info = await a.client.storage.from("items").info(a.filePath);
    expect(info.error).toBeNull();
    expect(info.data?.size).toBe(aStored.length);
    expect(((await a.client.storage.from("items").list(a.id)).data ?? []).map((file) => `${a.id}/${file.name}`)).toContain(a.filePath);
    // HEAD on the download route: headers only, no body.
    const head = await fetch(`${local.url}/storage/v1/object/authenticated/items/${a.filePath}`, { method: "HEAD", headers: await asSession(a) });
    expect(head.status).toBe(200);
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  it("is still refused to B, by the folder rule, for every use", async () => {
    const bucket = b.client.storage.from("items");
    expect((await bucket.download(a.filePath)).data).toBeNull();
    expect((await bucket.info(a.filePath)).error).not.toBeNull();
    expect((await bucket.list(a.id)).data ?? []).toEqual([]);
    expect((await bucket.remove([a.filePath])).data ?? []).toEqual([]);
    expect((await raw(b, "HEAD", `object/authenticated/items/${a.filePath}`)).status).not.toBe(200);
    // A's file is still there after B's removal.
    expect((await admin.storage.from("items").info(a.filePath)).error).toBeNull();
  });
});

describe("the policy, operation by operation, at the SQL level", () => {
  /**
   * How many rows of storage.objects `user`'s session sees for `name` while
   * storage runs `operation`, as storage sets it. In a transaction that is
   * always rolled back: `setup` may add a bucket, a row and a policy of its own.
   */
  async function seen(user: SessionUser, name: string, operations: string[], setup?: (tx: postgres.TransactionSql) => Promise<void>): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    const ROLLBACK = new Error("rollback");
    await sql
      .begin(async (tx) => {
        if (setup) await setup(tx);
        const [session] = await tx`select id from auth.sessions where user_id = ${user.id} order by created_at desc limit 1`;
        await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.id, role: "authenticated", session_id: session.id, aal: "aal1" })}, true)`;
        await tx`set local role authenticated`;
        for (const operation of operations) {
          await tx`select set_config('storage.operation', ${operation}, true)`;
          const [row] = await tx`select count(*)::int as n from storage.objects where name = ${name}`;
          counts[operation] = row.n;
        }
        throw ROLLBACK;
      })
      .catch((error) => {
        if (error !== ROLLBACK) throw error;
      });
    return counts;
  }

  it("shows A's own row for the six allowed operations only", async () => {
    const counts = await seen(a, a.filePath, [...ALLOWED, ...REFUSED]);
    expect(counts).toEqual(Object.fromEntries([...ALLOWED.map((op) => [op, 1]), ...REFUSED.map((op) => [op, 0])]));
  });

  it("shows B none of A's rows, for any operation", async () => {
    const counts = await seen(b, a.filePath, [...ALLOWED, ...REFUSED]);
    expect(Object.values(counts).every((n) => n === 0)).toBe(true);
    expect(Object.keys(counts)).toHaveLength(ALLOWED.length + REFUSED.length);
  });

  it("leaves other buckets alone: an unlisted operation still sees a row there", async () => {
    const bucket = `direct-reads-${randomUUID()}`;
    const name = `${a.id}/${randomUUID()}.png`;
    const counts = await seen(a, name, ["storage.object.get_authenticated", "some.future.op", ""], async (tx) => {
      await tx`insert into storage.buckets (id, name, public) values (${bucket}, ${bucket}, false)`;
      await tx`insert into storage.objects (bucket_id, name, metadata) values (${bucket}, ${name}, ${tx.json({ size: 1 })})`;
      // The items bucket's own policies give nothing outside it, so a throwaway one does.
      await tx.unsafe(`create policy direct_reads_probe on storage.objects for select to authenticated using (bucket_id = '${bucket}')`);
    });
    expect(counts).toEqual({ "storage.object.get_authenticated": 1, "some.future.op": 1, "": 1 });
  });
});

describe("the app's own uses of A's files still work", () => {
  it("capture stores and looks up with the session, the export lists, and deleting removes the file and the item, with the space count following", async () => {
    const bytesBefore = Number((await sql`select private.folder_bytes(${a.id}::uuid, null) as n`)[0].n);
    const steps = storageSteps(a.client, 5000);
    const itemId = randomUUID();
    const path = `${a.id}/${itemId}.png`;
    // Sealed as the upload route seals it (USE-140).
    const sealed = (await sealImage(a.id, itemId, PNG)) as unknown as SealedFile;
    expect(await steps.storeFile(path, sealed)).toBe("stored");
    added.push(path);
    expect(await steps.fileInfo(path)).toEqual({ size: sealed.length, contentType: SEALED_LABEL });
    expect(Number((await sql`select private.folder_bytes(${a.id}::uuid, null) as n`)[0].n)).toBe(bytesBefore + sealed.length);

    expect((await readStoredFiles(a.client, a.id)).map((file) => file.path)).toEqual(expect.arrayContaining([a.filePath, path]));

    // As the item delete does it: the file first, then the row.
    const inserted = await admin.from("items").insert({ id: itemId, user_id: a.id, kind: "image", status: "ready", file_path: path, skip_ai: true });
    expect(inserted.error).toBeNull();
    const removed = await a.client.storage.from("items").remove([path]);
    expect(removed.data).toHaveLength(1);
    expect((await a.client.rpc("delete_item", { p_item_id: itemId })).error).toBeNull();
    expect((await admin.from("items").select("id").eq("id", itemId)).data).toEqual([]);
    expect((await admin.storage.from("items").info(path)).error).not.toBeNull();
    expect(Number((await sql`select private.folder_bytes(${a.id}::uuid, null) as n`)[0].n)).toBe(bytesBefore);
  });

  it("the orphan sweep still lists a file that no item names, with the owner's rights", async () => {
    const path = `${a.id}/${randomUUID()}.png`;
    expect((await a.client.storage.from("items").upload(path, await sealImage(a.id, randomUUID(), PNG), { contentType: SEALED_LABEL })).error).toBeNull();
    added.push(path);
    await sql`update storage.objects set created_at = now() - interval '2 days' where bucket_id = 'items' and name = ${path}`;
    const listed = await admin.rpc("list_orphan_files", { p_user_id: a.id, p_after: null, p_limit: 100 });
    expect(listed.error).toBeNull();
    expect(listed.data).toContain(path);
    expect(listed.data).not.toContain(a.filePath);
  });
});

describe("the image route still serves A's picture, reading with the service key", () => {
  it("sends A the picture, byte for byte, and its copy a 304", async () => {
    const first = await picture(a, a.imageItemId);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(Buffer.from(await first.arrayBuffer()).equals(PNG)).toBe(true);
    const again = await picture(a, a.imageItemId, { "if-none-match": etag });
    expect(again.status).toBe(304);
    expect((await again.arrayBuffer()).byteLength).toBe(0);
  });

  it("gives B and a signed-out caller nothing of A's", async () => {
    const other = await picture(b, a.imageItemId);
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual({ error: "not_found", message: "There is nothing at this address." });
    const signedOut = await picture(null, a.imageItemId);
    expect(signedOut.status).toBe(401);
    expect(Buffer.from(await signedOut.arrayBuffer()).includes(PNG)).toBe(false);
    // B's own is served, so the refusal is about whose it is.
    expect((await picture(b, b.imageItemId)).status).toBe(200);
  });
});

describe("the service-key read cannot be pointed at another account's file", () => {
  it("refuses B's path for A before storage is asked", async () => {
    let asked = 0;
    const fetcher = (async () => {
      asked += 1;
      return new Response(null, { status: 500 });
    }) as typeof fetch;
    expect(await readOwnImage({ storageUrl: local.url, userId: a.id, path: b.filePath, ifNoneMatch: null, fetcher })).toBe("refused");
    expect(asked).toBe(0);
  });

  it("answers A 404 unreadable, with none of the bytes, when storage holds B's file at A's path", async () => {
    const itemId = randomUUID();
    const path = `${a.id}/${itemId}.png`;
    // B's picture, sealed for B's item with B's key, planted at A's path.
    const planted = await admin.storage.from("items").upload(path, await sealImage(b.id, b.imageItemId, PNG), { contentType: SEALED_LABEL });
    expect(planted.error).toBeNull();
    added.push(path);
    const inserted = await admin.from("items").insert({ id: itemId, user_id: a.id, kind: "image", status: "ready", file_path: path, skip_ai: true });
    expect(inserted.error).toBeNull();
    try {
      const reply = await picture(a, itemId);
      expect(reply.status).toBe(404);
      expect(reply.headers.get("content-type")).toContain("application/json");
      const body = Buffer.from(await reply.arrayBuffer());
      expect(JSON.parse(body.toString())).toEqual({ error: "unreadable", message: "This image can't be read." });
      expect(body.includes(PNG.subarray(0, 8))).toBe(false);
    } finally {
      await admin.from("items").delete().eq("id", itemId).eq("user_id", a.id);
    }
  });
});
