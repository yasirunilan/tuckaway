import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { imageUnits } from "@/lib/limits/requests";
import { cameraJpeg } from "@/lib/worker/enrichers/image-samples";

import { clientWithJar, cookieHeader, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, PNG, type TestUser } from "./helpers";
import { openStoredImage, SEALED_LABEL, sealImage } from "./sealed-files";
import { totp } from "./totp";

// Pictures through the app (USE-130, decision 118, threats 206 and 208). A
// signed download link for the items bucket opened storage's signed
// resumable upload route on storage-api v1.48, so one token could keep tens
// of MB that no limit counted (QA's probe10 on PR #119, round 3). Now:
//
//   * no session can sign a download link for the items bucket: the storage
//     policy items_files_no_download_links refuses the read storage makes
//     before it signs;
//   * the app shows pictures through GET /api/items/[id]/image, which counts
//     image units and reads the item with the session, reads the file with
//     the service key since USE-133 (threat 239), and types by the bytes.
//   * since USE-183 (threats 258 and 259) the route counts the file from
//     storage's own record of it before it asks storage, and asks for no
//     more than it counted: a refusal or a 304 asks storage nothing. A spy
//     on fetch (watchStorage) sees each read the route makes.
//
// Every test runs as two accounts: A is the owner, B the other account, and
// every refusal has a positive case beside it.
//
// Since USE-140 a stored picture is sealed with its account's key, bound to
// its item, and the route opens it before it looks at it. The pictures served
// here are stored that way, and so is the seed's own picture
// (tests/db/helpers.ts) since USE-143. Plain bytes stored round the app under
// the sealed label (threat 217) are shown as unreadable.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// For the capture token made in one test, and since USE-133 for the image route's own read.
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const sql = postgres(local.dbUrl, { max: 4, onnotice: () => {} });

const { proxy } = await import("@/proxy");
const { GET: imageRoute } = await import("@/app/api/items/[id]/image/route");
const { createToken } = await import("@/lib/tokens/manage");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const UNKNOWN = "00000000-0000-4000-8000-00000000dead";
const NOT_FOUND = { error: "not_found", message: "There is nothing at this address." };
const b64 = (text: string) => Buffer.from(text).toString("base64");

let a: SessionUser;
let b: SessionUser;
/** A's and B's own sealed pictures, a PNG each, kept for the whole file. */
let aPicture: string;
let aPath: string;
let bPicture: string;
let max: number;
/** Ballast rows planted by the test that is running, removed after it. */
const ballast: string[] = [];
/** Items and files a test added, removed after it. */
const added: { user: TestUser; itemId: string; path: string }[] = [];

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("picture-a"), createUserWithData("picture-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
  const [row] = await sql`select files_bytes_max from private.account_limits()`;
  max = Number(row.files_bytes_max);
  ({ itemId: aPicture, path: aPath } = await storedImage(a, PNG));
  bPicture = (await storedImage(b, PNG)).itemId;
  // Kept for the whole file, not removed after the first test.
  added.length = 0;
}, 60_000);

beforeEach(async () => {
  await sql`delete from private.request_counts where user_id in (${a.id}, ${b.id})`;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await sql.begin(async (tx) => {
    await tx`select set_config('storage.allow_delete_query', 'true', true)`;
    await tx`delete from storage.objects where bucket_id = 'items' and name = any(${ballast})`;
  });
  ballast.length = 0;
  for (const { user, itemId, path } of added.splice(0)) {
    await admin.from("items").delete().eq("id", itemId).eq("user_id", user.id);
    await admin.storage.from("items").remove([path]);
  }
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

/** The space `user`'s files use, as the database sums it. */
const used = async (user: TestUser) => Number((await sql`select private.folder_bytes(${user.id}::uuid, null) as n`)[0].n);

/** Make `user`'s space used exactly `total` bytes, with one ballast row that has no bytes behind it. */
async function standAt(user: TestUser, total: number) {
  const now = await used(user);
  if (total > now) {
    const name = `${user.id}/${randomUUID()}.png`;
    await sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${name}, ${sql.json({ size: total - now, mimetype: SEALED_LABEL })})`;
    ballast.push(name);
  }
  expect(await used(user)).toBe(total);
}

/**
 * An image item of `user`'s whose file holds `bytes` sealed with the
 * account's key for the item, as the app stores it (USE-140), written with
 * the service key; or `bytes` as they are with `plain`, under the same label:
 * the one way left round the app since USE-143 (threat 217).
 */
async function storedImage(user: TestUser, bytes: Uint8Array, extension = "png", { plain = false }: { plain?: boolean } = {}) {
  const itemId = randomUUID();
  const path = `${user.id}/${itemId}.${extension}`;
  const stored = plain ? bytes : await sealImage(user.id, itemId, bytes);
  const upload = await admin.storage.from("items").upload(path, stored, { contentType: SEALED_LABEL });
  if (upload.error) throw new Error(`store: ${upload.error.message}`);
  const item = await admin.from("items").insert({ id: itemId, user_id: user.id, kind: "image", status: "ready", file_path: path, skip_ai: true });
  if (item.error) throw new Error(`store: ${item.error.message}`);
  added.push({ user, itemId, path });
  return { itemId, path };
}

type AskOptions = { headers?: Record<string, string>; skipProxy?: boolean };

/** One picture request as the browser's <img> sends it: through the proxy, then the route. */
async function picture(user: SessionUser | null, id: string, options: AskOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, "sec-fetch-site": "same-origin", "sec-fetch-dest": "image", ...options.headers };
  if (user) headers.cookie = cookieHeader(user.jar);
  const request = new NextRequest(`${SITE}/api/items/${id}/image`, { headers });
  if (!options.skipProxy) {
    const gate = await proxy(request);
    if (gate.headers.get("x-middleware-next") !== "1") return gate;
  }
  return withJar(user?.jar, () => imageRoute(request, { params: Promise.resolve({ id }) }), headers);
}

async function whole(response: Response) {
  return { status: response.status, body: Buffer.from(await response.arrayBuffer()), headers: [...response.headers].sort() };
}

/** Start a resumable upload through storage's signed route with `token` as the signature, as QA's probe10 did. */
async function openResumable(token: string, path: string, length: number) {
  const response = await fetch(`${local.url}/storage/v1/upload/resumable/sign`, {
    method: "POST",
    headers: {
      apikey: local.anonKey,
      "x-signature": token,
      "tus-resumable": "1.0.0",
      "upload-length": String(length),
      "upload-metadata": `bucketName ${b64("items")},objectName ${b64(path)},contentType ${b64(SEALED_LABEL)}`,
    },
  });
  await response.arrayBuffer();
  return { status: response.status, location: response.headers.get("location") };
}

const counted = async (user: TestUser) =>
  (await sql<{ minute_count: number; day_count: number }[]>`select minute_count, day_count from private.request_counts where user_id = ${user.id} and kind = 'image'`)[0] ?? null;
/** What counts against `user`'s image allowance: units of files sent, and the worker's reads. */
const sent = async (user: TestUser) =>
  (await sql<{ month_units: string; month_read_bytes: string }[]>`select month_units::text, month_read_bytes::text from private.request_counts where user_id = ${user.id} and kind = 'image'`)[0] ?? null;

/** Storage's own record of the file at `path`: its size and its ETag. */
async function record(path: string) {
  const [row] = await sql<{ size: number; etag: string | null }[]>`select (metadata ->> 'size')::int as size, metadata ->> 'eTag' as etag from storage.objects where bucket_id = 'items' and name = ${path}`;
  return row;
}

/** An ETag without W/ and its quotes, as take_image_file compares them. */
const bare = (tag: string | null) => (tag === null ? null : tag.replace(/^W\//, "").replace(/^"|"$/g, ""));

type StorageRead = { range: string | null; conditions: string[]; status: number; contentRange: string | null; contentLength: string | null };

/**
 * The route's reads of files from storage while a test runs (USE-183): a spy
 * on fetch that records each request for a file of the items bucket, with
 * storage's answer, and lets every request through. `before` runs before a
 * read is sent.
 */
function watchStorage(before?: () => Promise<void>): StorageRead[] {
  const original = globalThis.fetch;
  const reads: StorageRead[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes("/storage/v1/object/authenticated/items/")) return original(input, init);
    await before?.();
    const headers = new Headers(init?.headers);
    const response = await original(input, init);
    reads.push({
      range: headers.get("range"),
      conditions: ["if-none-match", "if-match", "if-range", "if-modified-since", "if-unmodified-since"].filter((name) => headers.has(name)),
      status: response.status,
      contentRange: response.headers.get("content-range"),
      contentLength: response.headers.get("content-length"),
    });
    return response;
  });
  return reads;
}

describe("QA's probe10: no session can sign a download link for the items bucket (threat 206)", () => {
  it("refuses A's own session a link to A's own file, one or many, so the signed resumable route never opens", async () => {
    const own = `${a.id}/${randomUUID()}.png`;
    expect((await a.client.storage.from("items").upload(own, PNG, { contentType: SEALED_LABEL })).error).toBeNull();
    added.push({ user: a, itemId: randomUUID(), path: own });

    const one = await a.client.storage.from("items").createSignedUrl(own, 600);
    expect(one.data?.signedUrl ?? null).toBeNull();
    expect(one.error).not.toBeNull();
    const many = await a.client.storage.from("items").createSignedUrls([own], 600);
    expect((many.data ?? []).some((entry) => entry.signedUrl)).toBe(false);

    // What probe10 did with the link's token. No link, no upload.
    const token = one.data?.signedUrl ? new URL(one.data.signedUrl).searchParams.get("token") : null;
    const opened = await openResumable(token ?? "no-link-was-signed", own, 9 * 1024 * 1024);
    expect(opened.status).not.toBe(201);
    expect(opened.location).toBeNull();

    // The file is there and is A's: its owner still looks it up with the
    // session, and it holds what was uploaded (read with the service key: no
    // session downloads straight from storage since USE-133).
    expect((await a.client.storage.from("items").info(own)).error).toBeNull();
    const read = await admin.storage.from("items").download(own);
    expect(Buffer.from(await read.data!.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("refuses it with A at the limit too, and refuses B a link to A's file", async () => {
    await standAt(a, max);
    for (const [client, path] of [
      [a.client, a.filePath],
      [b.client, a.filePath],
      [b.client, b.filePath],
    ] as const) {
      const one = await client.storage.from("items").createSignedUrl(path, 600);
      expect(one.data?.signedUrl ?? null).toBeNull();
      const opened = await openResumable(one.data?.signedUrl ? new URL(one.data.signedUrl).searchParams.get("token")! : "no-link-was-signed", path, 9 * 1024 * 1024);
      expect(opened.status).not.toBe(201);
      expect(opened.location).toBeNull();
    }
  });

  it("leaves a session's look-up, listing, upload and removal of its own files as they were, and refuses its own download since USE-133", async () => {
    const bucket = a.client.storage.from("items");
    // USE-133, threat 239: only the app's image route and the worker read a file's bytes.
    expect((await bucket.download(a.filePath)).error).not.toBeNull();
    expect((await bucket.info(a.filePath)).error).toBeNull();
    expect(((await bucket.list(a.id)).data ?? []).map((file) => file.name)).toContain(a.filePath.split("/")[1]);
    const extra = `${a.id}/${randomUUID()}.png`;
    expect((await bucket.upload(extra, PNG, { contentType: SEALED_LABEL })).error).toBeNull();
    expect((await bucket.remove([extra])).data).toHaveLength(1);
    // The raw read the image route made before USE-133, with the session's own token, now gets no file.
    const raw = await fetch(`${local.url}/storage/v1/object/authenticated/items/${a.filePath}`, { headers: { apikey: local.anonKey, authorization: `Bearer ${(await a.client.auth.getSession()).data.session!.access_token}` } });
    expect(raw.status).not.toBe(200);
    expect(Buffer.from(await raw.arrayBuffer()).includes(PNG)).toBe(false);
    // And B still reads none of A's, nor looks it up.
    expect((await b.client.storage.from("items").download(a.filePath)).data).toBeNull();
    expect((await b.client.storage.from("items").info(a.filePath)).error).not.toBeNull();
  });

  it("does not hold back the service key, which the worker reads with", async () => {
    const read = await admin.storage.from("items").download(a.filePath);
    // The seed's file is sealed (USE-143): what it holds is the seed's picture.
    expect((await openStoredImage(a.id, a.imageItemId, Buffer.from(await read.data!.arrayBuffer()))).equals(PNG)).toBe(true);
    expect((await admin.storage.from("items").info(a.filePath)).error).toBeNull();
  });

  it("is the policy named in the migration, restrictive, for select by signed-in sessions", async () => {
    const [policy] = await sql`select permissive, roles::text[] as roles, cmd from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'items_files_no_download_links'`;
    expect(policy).toMatchObject({ permissive: "RESTRICTIVE", roles: ["authenticated"], cmd: "SELECT" });
  });
});

describe("GET /api/items/[id]/image across accounts", () => {
  it("serves A's picture to A, with the headers that keep it a private picture", async () => {
    const response = await picture(a, aPicture);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; img-src 'self'; sandbox");
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("answers B's session for A's item exactly as an id that never existed, with no bytes, ETag or not", async () => {
    const reference = await whole(await picture(b, UNKNOWN));
    expect(reference.status).toBe(404);
    expect(JSON.parse(reference.body.toString())).toEqual(NOT_FOUND);
    const etag = (await picture(a, aPicture)).headers.get("etag")!;
    expect(etag).toMatch(/^"/);
    for (const headers of [{}, { "if-none-match": etag }] as Record<string, string>[]) {
      const reply = await whole(await picture(b, aPicture, { headers }));
      expect(reply).toEqual(reference);
      expect(reply.body.includes(PNG)).toBe(false);
    }
    // And B's own is served, so the refusal is about whose it is.
    expect((await picture(b, bPicture)).status).toBe(200);
  });

  it("answers the browser's copy 304 with no bytes while the file is unchanged", async () => {
    const first = await picture(a, aPicture);
    const etag = first.headers.get("etag")!;
    await first.arrayBuffer();
    const again = await picture(a, aPicture, { headers: { "if-none-match": etag } });
    expect(again.status).toBe(304);
    expect(again.headers.get("etag")).toBe(etag);
    expect((await again.arrayBuffer()).byteLength).toBe(0);
  });

  it("refuses a signed-out request at the proxy and at the route", async () => {
    for (const skipProxy of [false, true]) {
      const response = await picture(null, aPicture, { skipProxy });
      expect(response.status).toBe(401);
      expect(Buffer.from(await response.arrayBuffer()).includes(PNG)).toBe(false);
    }
  });

  it("refuses a capture token, even beside the owner's own session cookie", async () => {
    const issued = await withJar(a.jar, () => createToken(a.id, "picture probe"));
    if (!issued.ok) throw new Error(`token: ${issued.error}`);
    // Through the proxy, a token alone is a signed-out caller; past it, the route refuses the scheme.
    const alone = await picture(null, aPicture, { headers: { authorization: `Bearer ${issued.token}` } });
    expect(alone.status).toBe(401);
    const beside = await picture(a, aPicture, { skipProxy: true, headers: { authorization: `Bearer ${issued.token}` } });
    expect(beside.status).toBe(401);
    expect(Buffer.from(await beside.arrayBuffer()).includes(PNG)).toBe(false);
    await admin.from("capture_tokens").delete().eq("user_id", a.id).eq("label", "picture probe");
  });
});

describe("sessions that may not read", () => {
  it("refuses a session that has been ended, with no bytes", async () => {
    const ended = await signIn(a);
    expect((await picture(ended, aPicture)).status).toBe(200);
    // That one session ends, as "Sign out everywhere" ends each of them.
    const sessionId = (await clientWithJar(ended.jar).auth.getClaims()).data?.claims.session_id;
    expect(sessionId).toEqual(expect.any(String));
    await sql`delete from auth.sessions where id = ${String(sessionId)}::uuid`;
    for (const skipProxy of [false, true]) {
      const response = await picture(ended, aPicture, { skipProxy });
      expect(response.status).toBe(401);
      expect(Buffer.from(await response.arrayBuffer()).includes(PNG)).toBe(false);
    }
    // A's other session still reads, so the refusal is about the ended one.
    expect((await picture(a, aPicture)).status).toBe(200);
  });

  it("refuses a session that has given only the email code on an account with an authenticator app", async () => {
    const user = await signIn(await createUserWithData("picture-app"));
    try {
      await parkQueuedJobs(user);
      const userPicture = (await storedImage(user, PNG)).itemId;
      const client = clientWithJar(user.jar);
      const enrolled = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
      if (enrolled.error) throw enrolled.error;
      const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
      if (verified.error) throw verified.error;
      // The session that passed the app's code reads its picture.
      expect((await picture(user, userPicture)).status).toBe(200);
      // A new sign-in with the email code alone does not.
      const halfway = await signIn(user);
      for (const skipProxy of [false, true]) {
        const response = await picture(halfway, userPicture, { skipProxy });
        expect(response.status).toBe(401);
        expect(Buffer.from(await response.arrayBuffer()).includes(PNG)).toBe(false);
      }
    } finally {
      await deleteUser(user);
    }
  });
});

describe("what the route sends: the opened bytes decide, never storage's label (threat 208)", () => {
  it("never sends a page sealed as a picture: the not-found reply, as JSON, with none of its bytes", async () => {
    const page = Buffer.from("<!doctype html><html><body><script>document.title='SENTINEL-208'</script></body></html>");
    const { itemId } = await storedImage(a, page);
    const reference = await whole(await picture(a, UNKNOWN));
    const response = await picture(a, itemId);
    expect(response.headers.get("content-type")).toContain("application/json");
    const reply = await whole(response);
    expect(reply).toEqual(reference);
    expect(reply.body.toString()).not.toContain("SENTINEL-208");
  });

  it("sends a JPEG at a .jpg path as a JPEG, byte for byte, and never one at a .png path (USE-140)", async () => {
    const jpeg = cameraJpeg({ marker: "image-route" });
    const right = await storedImage(a, jpeg, "jpg");
    const response = await picture(a, right.itemId);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("content-length")).toBe(String(jpeg.length));
    expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(jpeg))).toBe(true);

    const reference = await whole(await picture(a, UNKNOWN));
    const wrong = await storedImage(a, jpeg, "png");
    expect(await whole(await picture(a, wrong.itemId))).toEqual(reference);
    const pngAsJpeg = await storedImage(a, PNG, "jpg");
    expect(await whole(await picture(a, pngAsJpeg.itemId))).toEqual(reference);
  });

  it("answers a picture stored plain under the sealed label, round the app, 404 unreadable with none of its bytes, while a sealed one is served", async () => {
    const plain = await storedImage(a, PNG, "png", { plain: true });
    const response = await picture(a, plain.itemId);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = Buffer.from(await response.arrayBuffer());
    expect(JSON.parse(body.toString())).toEqual({ error: "unreadable", message: "This image can't be read." });
    expect(body.includes(PNG.subarray(0, 8))).toBe(false);
    // The seed's own picture is sealed since USE-143, and served.
    expect((await picture(a, a.imageItemId)).status).toBe(200);
    const served = await picture(a, aPicture);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("refuses a page, a frame or a script asking for the picture, and another site", async () => {
    for (const destination of ["document", "iframe", "script", "style"]) expect((await picture(a, aPicture, { headers: { "sec-fetch-dest": destination } })).status, destination).toBe(403);
    expect((await picture(a, aPicture, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await picture(a, aPicture, { headers: { "sec-fetch-dest": "empty" } })).status).toBe(200);
  });
});

describe("image units (USE-130, threat 207)", () => {
  it("counts a picture of about 1 MB as 4 units, a small one as 1, and a 304 as 1: units of what storage holds, sealed", async () => {
    const bytes = Buffer.alloc(1_000_000);
    PNG.copy(bytes);
    const { itemId } = await storedImage(a, bytes);
    const big = await picture(a, itemId);
    expect(big.status).toBe(200);
    await big.arrayBuffer();
    expect(await counted(a)).toMatchObject({ day_count: 4 });
    const small = await picture(a, aPicture);
    const etag = small.headers.get("etag")!;
    await small.arrayBuffer();
    expect(await counted(a)).toMatchObject({ day_count: 5 });
    expect((await picture(a, aPicture, { headers: { "if-none-match": etag } })).status).toBe(304);
    expect(await counted(a)).toMatchObject({ day_count: 6 });
    // B's count is its own.
    expect(await counted(b)).toBeNull();
  });

  it("answers 429 with Retry-After and no picture once A's units pass the limit, while B is served", async () => {
    vi.stubEnv("REQUEST_LIMIT_IMAGE", "5/100");
    const bytes = Buffer.alloc(1_000_000);
    PNG.copy(bytes);
    const { itemId } = await storedImage(a, bytes);
    // 4 units: within 5.
    const first = await picture(a, itemId);
    expect(first.status).toBe(200);
    await first.arrayBuffer();
    // 1 more unit is let in, then its 3 extra pass the limit.
    const second = await picture(a, itemId);
    expect(second.status).toBe(429);
    expect(Number(second.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = Buffer.from(await second.arrayBuffer());
    expect(body.includes(PNG)).toBe(false);
    expect(JSON.parse(body.toString())).toMatchObject({ error: "slow_down" });
    const refused = await picture(a, aPicture);
    expect(refused.status).toBe(429);
    // B is not held back by A's count.
    expect((await picture(b, bPicture)).status).toBe(200);
  });

  it("counts ten requests sent at once one after the other", async () => {
    const replies = await Promise.all(Array.from({ length: 10 }, () => picture(a, aPicture)));
    for (const reply of replies) {
      expect(reply.status).toBe(200);
      await reply.arrayBuffer();
    }
    expect(await counted(a)).toMatchObject({ minute_count: 10, day_count: 10 });
  });
});

// USE-166 (threat 240): each account's image allowance. Only a reply that
// carries a file counts against it, in the units it was sent in; a 304
// counts in the rate alone. At the allowance the route's first count
// refuses, so neither the item nor the file is read. The allowance itself
// is not changed here (tests/db/data-budget.test.ts, which runs alone, does
// that): A's own row is set at it.
describe("the image allowance (USE-166)", () => {
  const allowance = async () => Number((await sql`select account_budget_mb::bigint * 1000000 as bytes from private.capacity`)[0].bytes);

  it("counts a picture's units as sent and a 304's not at all, and B's count is its own", async () => {
    const bytes = Buffer.alloc(1_000_000);
    PNG.copy(bytes);
    const { itemId } = await storedImage(a, bytes);
    const big = await picture(a, itemId);
    expect(big.status).toBe(200);
    await big.arrayBuffer();
    expect(await sent(a)).toEqual({ month_units: "4", month_read_bytes: "0" });
    const small = await picture(a, aPicture);
    const etag = small.headers.get("etag")!;
    await small.arrayBuffer();
    expect(await sent(a)).toEqual({ month_units: "5", month_read_bytes: "0" });
    const used = (await a.client.rpc("data_budget_for_me")).data[0].used_bytes;
    expect(used).toBe(5 * 262_144);

    expect((await picture(a, aPicture, { headers: { "if-none-match": etag } })).status).toBe(304);
    // The rate still counts the revalidation; the allowance does not.
    expect(await counted(a)).toMatchObject({ day_count: 6 });
    expect(await sent(a)).toEqual({ month_units: "5", month_read_bytes: "0" });
    expect((await a.client.rpc("data_budget_for_me")).data[0].used_bytes).toBe(used);
    expect(await sent(b)).toBeNull();
  });

  it("answers 429 data_budget with the time and no bytes once A is at its allowance, reading nothing, while B is served", async () => {
    // A's row, at its allowance exactly.
    expect((await picture(a, aPicture)).status).toBe(200);
    await sql`update private.request_counts set month_units = 0, month_read_bytes = ${await allowance()} where user_id = ${a.id} and kind = 'image'`;
    const before = await counted(a);

    const reads = watchStorage();
    const refused = await picture(a, aPicture);
    expect(refused.status).toBe(429);
    expect(reads).toEqual([]);
    expect(refused.headers.get("cache-control")).toBe("private, no-store");
    expect(refused.headers.get("content-type")).toMatch(/^application\/json/);
    expect(refused.headers.get("etag")).toBeNull();
    const retryAfter = Number(refused.headers.get("retry-after"));
    const body = Buffer.from(await refused.arrayBuffer());
    expect(body.includes(PNG)).toBe(false);
    const answer = JSON.parse(body.toString());
    expect(answer).toEqual({
      error: "data_budget",
      message: "This account's image allowance for this month is reached. Images can be loaded again after the time in resetsAt.",
      resetsAt: expect.any(String),
    });
    const [{ turnover }] = await sql`select private.capacity_turnover_after((now() at time zone 'utc')::date) as turnover`;
    expect(Date.parse(answer.resetsAt)).toBe(new Date(turnover).getTime());
    expect(Math.abs(retryAfter - (Date.parse(answer.resetsAt) - Date.now()) / 1000)).toBeLessThan(5);
    // The refusal used the rate, and added nothing to the allowance.
    expect((await counted(a))!.day_count).toBe(before!.day_count + 1);
    expect(await sent(a)).toEqual({ month_units: "0", month_read_bytes: String(await allowance()) });

    // B, asking for A's item, is answered as for an id that never existed, on B's own row.
    expect((await picture(b, aPicture)).status).toBe(404);
    const served = await picture(b, bPicture);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer()).includes(PNG)).toBe(true);
    expect((await sent(b))?.month_units).toBe("1");
  });
});

describe("a picture is counted before storage is asked for it (USE-183, threats 258 and 259)", () => {
  it("asks storage for the stored size and no more, with no condition, and answers with storage's own ETag, counted from the record", async () => {
    const reads = watchStorage();
    const response = await picture(a, aPicture);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
    const stored = await record(aPath);
    expect(reads).toEqual([{ range: `bytes=0-${stored.size - 1}`, conditions: [], status: 206, contentRange: `bytes 0-${stored.size - 1}/${stored.size}`, contentLength: String(stored.size) }]);
    expect(bare(response.headers.get("etag"))).toBe(bare(stored.etag));
    expect(await sent(a)).toEqual({ month_units: String(imageUnits(stored.size)), month_read_bytes: "0" });
  });

  it("answers a revalidation of the stored file 304 from the database's record, strong or weak, with the stored file's own ETag, asking storage nothing and counting nothing sent", async () => {
    const first = await picture(a, aPicture);
    const etag = first.headers.get("etag")!;
    await first.arrayBuffer();
    const before = await sent(a);
    const reads = watchStorage();
    for (const tag of [`"${bare(etag)}"`, `W/"${bare(etag)}"`]) {
      const again = await picture(a, aPicture, { headers: { "if-none-match": tag } });
      expect(again.status, tag).toBe(304);
      // The tag the 200 carried, the stored file's, not the form the browser sent (RFC 9110).
      expect(again.headers.get("etag"), tag).toBe(etag);
      expect((await again.arrayBuffer()).byteLength).toBe(0);
    }
    expect(reads).toEqual([]);
    expect(await sent(a)).toEqual(before);
    // Another file's tag is a read, and counted.
    const other = await picture(a, aPicture, { headers: { "if-none-match": '"0000"' } });
    expect(other.status).toBe(200);
    await other.arrayBuffer();
    expect(reads).toHaveLength(1);
  });

  it("answers 429 when the file's own count passes the limit, asking storage nothing and counting nothing sent, while B is served", async () => {
    vi.stubEnv("REQUEST_LIMIT_IMAGE", "2/100");
    const bytes = Buffer.alloc(1_000_000);
    PNG.copy(bytes);
    const { itemId } = await storedImage(a, bytes);
    const reads = watchStorage();
    const refused = await picture(a, itemId);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = Buffer.from(await refused.arrayBuffer());
    expect(JSON.parse(body.toString())).toMatchObject({ error: "slow_down" });
    expect(reads).toEqual([]);
    // The first count's unit and the file's other 3: the rate counts them all, the allowance none.
    expect(await counted(a)).toMatchObject({ minute_count: 4, day_count: 4 });
    expect(await sent(a)).toEqual({ month_units: "0", month_read_bytes: "0" });
    expect((await picture(b, bPicture)).status).toBe(200);
    expect(reads).toHaveLength(1);
  });

  it("answers B for A's picture as for no picture, asking storage nothing and leaving A's row as it was", async () => {
    const own = await picture(a, aPicture);
    const etag = own.headers.get("etag")!;
    await own.arrayBuffer();
    const before = { counted: await counted(a), sent: await sent(a) };
    const reads = watchStorage();
    for (const headers of [{}, { "if-none-match": etag }] as Record<string, string>[]) {
      const reply = await picture(b, aPicture, { headers });
      expect(reply.status).toBe(404);
      expect(Buffer.from(await reply.arrayBuffer()).includes(PNG)).toBe(false);
    }
    expect(reads).toEqual([]);
    expect({ counted: await counted(a), sent: await sent(a) }).toEqual(before);
  });

  // Threat 258: the file is replaced by a larger one between its count and
  // its read. Storage is asked for the counted bytes, says the file is larger,
  // and the route lets the answer go and sends nothing. The count stays.
  it("answers 500 with no picture when the file grew between its count and its read, taking no more than was counted, and keeps the count", async () => {
    const { itemId, path } = await storedImage(a, PNG);
    const countedSize = (await record(path)).size;
    const larger = Buffer.alloc(600_000);
    PNG.copy(larger);
    const swapped = await sealImage(a.id, itemId, larger);
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
    let swaps = 0;
    const reads = watchStorage(async () => {
      if (swaps++ > 0) return;
      const replaced = await admin.storage.from("items").upload(path, swapped, { contentType: SEALED_LABEL, upsert: true });
      if (replaced.error) throw new Error(`swap: ${replaced.error.message}`);
    });

    const response = await picture(a, itemId);
    expect(response.status).toBe(500);
    const body = Buffer.from(await response.arrayBuffer());
    expect(JSON.parse(body.toString())).toMatchObject({ error: "server_error" });
    expect(body.includes(PNG.subarray(0, 8))).toBe(false);
    const size = (await record(path)).size;
    expect(size).toBe(swapped.length);
    expect(reads).toEqual([{ range: `bytes=0-${countedSize - 1}`, conditions: [], status: 206, contentRange: `bytes 0-${countedSize - 1}/${size}`, contentLength: String(countedSize) }]);
    const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged).toContainEqual(expect.objectContaining({ event: "image", outcome: "file_changed" }));
    expect(logged.filter((line) => line.outcome === "file_changed")[0]).not.toHaveProperty("itemId");
    expect(await sent(a)).toEqual({ month_units: String(imageUnits(countedSize)), month_read_bytes: "0" });

    // Asked again, the larger file is counted as it now is, and served.
    const again = await picture(a, itemId);
    expect(again.status).toBe(200);
    expect(Buffer.from(await again.arrayBuffer()).equals(larger)).toBe(true);
    expect(await sent(a)).toEqual({ month_units: String(imageUnits(countedSize) + imageUnits(size)), month_read_bytes: "0" });
  });
});

describe("take_image_request", () => {
  it("counts only the signed-in account's own image units, from 1 to 40", async () => {
    const asked = await a.client.rpc("take_image_request", { p_units: 3, p_per_minute: 100, p_per_day: 100 });
    expect(asked.error).toBeNull();
    expect(asked.data).toMatchObject({ allowed: true, retry_after_seconds: 0 });
    expect(await counted(a)).toMatchObject({ day_count: 3 });
    expect(await counted(b)).toBeNull();
    for (const units of [0, 41, -1]) {
      const wrong = await a.client.rpc("take_image_request", { p_units: units, p_per_minute: 100, p_per_day: 100 });
      expect(wrong.error?.code, String(units)).toBe("22023");
    }
    expect(await counted(a)).toMatchObject({ day_count: 3 });
  });

  it("is not for a signed-out caller, and the count's own function is for no API role", async () => {
    expect((await anon.rpc("take_image_request", { p_units: 1, p_per_minute: 100, p_per_day: 100 })).error).not.toBeNull();
    const [grants] = await sql`select
      has_function_privilege('authenticated', 'private.count_request_units(uuid, text, integer, integer, integer)', 'execute') as authenticated,
      has_function_privilege('anon', 'private.count_request_units(uuid, text, integer, integer, integer)', 'execute') as anon,
      has_function_privilege('anon', 'public.take_image_request(integer, integer, integer)', 'execute') as anon_take,
      has_function_privilege('authenticated', 'public.take_image_request(integer, integer, integer)', 'execute') as authenticated_take`;
    expect(grants).toEqual({ authenticated: false, anon: false, anon_take: false, authenticated_take: true });
  });

  it("leaves the other kinds counting one at a time, as before", async () => {
    expect((await a.client.rpc("take_request", { p_kind: "search", p_per_minute: 100, p_per_day: 100 })).error).toBeNull();
    const [row] = await sql`select day_count from private.request_counts where user_id = ${a.id} and kind = 'search'`;
    expect(row.day_count).toBe(1);
  });
});
