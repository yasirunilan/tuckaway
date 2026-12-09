import { createHash, createHmac, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, PNG, type TestUser } from "./helpers";

// The account's space for files (USE-101, threat 206): 25 MB per account,
// held by a trigger on storage.objects, the row storage writes for every file
// it keeps. Every test runs as two accounts: what A stores never counts for
// B. The limit is read from the database, never assumed here.
//
// To stand an account near its limit quickly, "ballast" rows are written
// straight into storage.objects as the database owner: rows with a recorded
// size and no bytes. The trigger sees them as it sees any file. They are
// removed the same way after each test. The files under test are real
// uploads, through the account's session, an upload link, or the service key.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { DELETE: deleteRoute } = await import("@/app/api/items/[id]/route");
const { createToken } = await import("@/lib/tokens/manage");

const sql = postgres(local.dbUrl, { max: 4, onnotice: () => {} });

let a: SessionUser;
let b: SessionUser;
let max: number;
/** Ballast rows planted by the test that is running, removed after it. */
const ballast: string[] = [];

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("space-a"), createUserWithData("space-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
  const [row] = await sql`select files_bytes_max from private.account_limits()`;
  max = Number(row.files_bytes_max);
}, 60_000);

afterEach(async () => {
  await sql.begin(async (tx) => {
    await tx`select set_config('storage.allow_delete_query', 'true', true)`;
    await tx`delete from storage.objects where bucket_id = 'items' and name = any(${ballast})`;
  });
  ballast.length = 0;
  // Every real file but the one each account starts with, which its image item names.
  for (const user of [a, b]) {
    const names = (await sql`select name from storage.objects where bucket_id = 'items' and starts_with(name, ${`${user.id}/`}) and name <> ${user.filePath}`).map(
      (row) => row.name as string,
    );
    if (names.length > 0) {
      const { error } = await admin.storage.from("items").remove(names);
      if (error) throw new Error(`clean up: ${error.message}`);
    }
  }
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

const bytes = (size: number) => Buffer.alloc(size, 7);
const newPath = (user: TestUser) => `${user.id}/${randomUUID()}.png`;

/** The space `user`'s files use, as the database sums it. */
const used = async (user: TestUser) => Number((await sql`select private.folder_bytes(${user.id}::uuid, null) as n`)[0].n);

/** Plant a row of `size` bytes in `name`'s folder, with no bytes behind it. */
async function plant(name: string, size: number) {
  await sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${name}, ${sql.json({ size, mimetype: "image/png" })})`;
  ballast.push(name);
}

/** Make `user`'s space used exactly `total` bytes, with one ballast row. */
async function standAt(user: TestUser, total: number) {
  const now = await used(user);
  if (total > now) await plant(newPath(user), total - now);
  expect(await used(user)).toBe(total);
}

/** The local gateway answers a request on a connection that storage closed after a refusal with 502; one more try is a new connection. */
async function once502<T extends { error: unknown }>(call: () => Promise<T>): Promise<T> {
  const first = await call();
  const status = (first.error as { statusCode?: unknown } | null)?.statusCode;
  return String(status) === "502" ? call() : first;
}

/** An upload through a link signed with `user`'s own session, as the app's add sheet makes it. */
async function linkUpload(user: TestUser, size: number, path = newPath(user)) {
  const signed = await once502(() => user.client.storage.from("items").createSignedUploadUrl(path));
  if (signed.error) return { path, error: signed.error, step: "sign" as const };
  const put = await once502(() => user.client.storage.from("items").uploadToSignedUrl(path, signed.data.token, bytes(size), { contentType: "image/png" }));
  return { path, error: put.error, step: "put" as const };
}

/** An upload straight to storage with `user`'s own session, without the app. */
const directUpload = (user: TestUser, size: number, path = newPath(user)) =>
  once502(() => user.client.storage.from("items").upload(path, bytes(size), { contentType: "image/png" })).then((result) => ({ path, error: result.error }));

const rowExists = async (path: string) => (await sql`select 1 from storage.objects where bucket_id = 'items' and name = ${path}`).length === 1;

/** Storage's answer to the trigger's refusal: a database error naming TS001. */
const refusedForSpace = (error: unknown) => expect(String((error as { message?: unknown } | null)?.message)).toContain("TS001");

function pageRequest(path: string, body: unknown, user: TestUser): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": user.id },
    body: JSON.stringify(body),
  });
}

describe("the limit itself", () => {
  it("is the owner's decided 25 MB, which is 25 x 1024 x 1024 bytes, held in the database", () => {
    expect(max).toBe(25 * 1024 * 1024);
  });
});

describe("uploads at the limit", () => {
  it("refuses A's upload link past the limit at storage, keeping no row, while B uploads", async () => {
    await standAt(a, max - 1000);
    const over = await linkUpload(a, 1001);
    expect(over.step).toBe("put");
    refusedForSpace(over.error);
    expect(await rowExists(over.path)).toBe(false);
    expect(await used(a)).toBe(max - 1000);

    // Positive cases: exactly filling the space is allowed, and B is untouched by A.
    const exact = await linkUpload(a, 1000);
    expect(exact.error).toBeNull();
    expect(await used(a)).toBe(max);
    const other = await linkUpload(b, 1000);
    expect(other.error).toBeNull();
  });

  it("refuses a direct upload with A's own session past the limit", async () => {
    await standAt(a, max - 10);
    const over = await directUpload(a, 11);
    refusedForSpace(over.error);
    expect(await rowExists(over.path)).toBe(false);
    expect((await directUpload(a, 10)).error).toBeNull();
    expect(await used(a)).toBe(max);
  });

  it("refuses to sign a link for an account already at its limit", async () => {
    await standAt(a, max);
    const signed = await once502(() => a.client.storage.from("items").createSignedUploadUrl(newPath(a)));
    refusedForSpace(signed.error);
    // B signs.
    expect((await b.client.storage.from("items").createSignedUploadUrl(newPath(b))).error).toBeNull();
  });

  it("refuses a file the service key uploads into A's folder (a capture token's link), counting it for A only", async () => {
    await standAt(a, max - 100);
    const before = await used(b);
    const path = newPath(a);
    const signed = await admin.storage.from("items").createSignedUploadUrl(path);
    expect(signed.error).toBeNull();
    const put = await admin.storage.from("items").uploadToSignedUrl(path, signed.data!.token, bytes(100), { contentType: "image/png" });
    expect(put.error).toBeNull();
    expect(await used(a)).toBe(max);
    expect(await used(b)).toBe(before);
    refusedForSpace((await once502(() => admin.storage.from("items").upload(newPath(a), bytes(1), { contentType: "image/png" }))).error);
  });

  it("never counts B's files for A: A near its limit, B at its limit, and A's upload still fits", async () => {
    await standAt(a, max - 1024);
    await standAt(b, max);
    expect((await directUpload(a, 1024)).error).toBeNull();
    refusedForSpace((await directUpload(b, 1)).error);
  });
});

describe("uploads sent at the same moment", () => {
  it("store no more than the limit through A's session: room for two, twelve sent, exactly two kept, three times over", async () => {
    // Small files, many at once and several rounds: without the lock, at
    // least one round keeps more than two (QA found five uploads in one round
    // missed it one time in three).
    const size = 20 * 1024;
    for (let round = 0; round < 3; round++) {
      await standAt(a, max - 2 * size);
      const results = await Promise.all(Array.from({ length: 12 }, () => directUpload(a, size)));
      const kept = results.filter((result) => result.error === null);
      expect(kept, `round ${round + 1}`).toHaveLength(2);
      for (const result of results.filter((result) => result.error !== null)) expect(await rowExists(result.path)).toBe(false);
      expect(await used(a)).toBe(max);
      // Room again for the next round.
      expect((await admin.storage.from("items").remove(kept.map((result) => result.path))).error).toBeNull();
    }
  });

  it("store no more than the limit through upload links signed beforehand", async () => {
    const size = 200 * 1024;
    await standAt(a, max - 2 * size);
    // All five links are signed while there is room, then the bytes are sent together.
    const links = await Promise.all(Array.from({ length: 5 }, async () => {
      const path = newPath(a);
      const signed = await a.client.storage.from("items").createSignedUploadUrl(path);
      if (signed.error) throw new Error(`sign: ${signed.error.message}`);
      return { path, token: signed.data.token };
    }));
    const results = await Promise.all(links.map((link) => a.client.storage.from("items").uploadToSignedUrl(link.path, link.token, bytes(size), { contentType: "image/png" })));
    expect(results.filter((result) => result.error === null)).toHaveLength(2);
    expect(await used(a)).toBe(max);
  });
});

describe("what counts", () => {
  it("counts an upload that is never confirmed, and frees it once it is removed", async () => {
    const start = await used(a);
    const unconfirmed = await linkUpload(a, 5000);
    expect(unconfirmed.error).toBeNull();
    // No item names it, and it counts.
    expect((await sql`select 1 from public.items where file_path = ${unconfirmed.path}`).length).toBe(0);
    expect(await used(a)).toBe(start + 5000);
    const { data } = await a.client.rpc("my_limits");
    expect(Number(data[0].files_bytes)).toBe(start + 5000);

    await standAt(a, max);
    refusedForSpace((await directUpload(a, 1)).error);
    // The sweep's removal, or the owner's, frees it at once.
    expect((await admin.storage.from("items").remove([unconfirmed.path])).error).toBeNull();
    expect((await directUpload(a, 5000)).error).toBeNull();
  });

  it("frees an item's space at once when the owner deletes it through the app", async () => {
    // The image item each account starts with, and its file.
    const start = await used(a);
    expect(await rowExists(a.filePath)).toBe(true);
    const request = new Request(`http://localhost:3000/api/items/${a.imageItemId}`, {
      method: "DELETE",
      headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": a.id },
      body: "{}",
    });
    const response = await withJar(a.jar, () => deleteRoute(request, { params: Promise.resolve({ id: a.imageItemId }) }));
    expect(response.status).toBe(200);
    expect(await used(a)).toBe(start - PNG.length);
  });

  it("lets in a row that records no size, and checks it when its size is set", async () => {
    await standAt(a, max);
    const name = newPath(a);
    // Adds nothing, so it is let in even at the limit, without the lock.
    await sql`insert into storage.objects (bucket_id, name) values ('items', ${name})`;
    ballast.push(name);
    expect(await used(a)).toBe(max);
    // Its size, once set, is checked like any upload's (2 bytes: a growth of 1 is the clean copy's allowance).
    const refused = await sql`update storage.objects set metadata = ${sql.json({ size: 2 })} where bucket_id = 'items' and name = ${name}`.catch((error: unknown) => error);
    expect((refused as { code?: string }).code).toBe("TS001");
    expect(await used(a)).toBe(max);
  });

  it("leaves names outside an account's folder alone", async () => {
    // Not a lower-case canonical account id: the folder policies and the sweep deal with these.
    for (const name of [`not-an-account/${randomUUID()}.png`, `${a.id.toUpperCase()}/${randomUUID()}.png`, `${a.id}.png`]) {
      await plant(name, max * 2);
    }
    // And A's own folder does not see them.
    expect(await used(a)).toBeLessThan(max);
  });
});

// ---------------------------------------------------------------------------
// Uploads in parts (QA on PR #119). Resumable (TUS) and S3 multipart uploads
// keep the bytes received so far outside storage.objects until they finish,
// so no sum sees them; the items bucket refuses both. Each refusal has a
// positive case beside it, so it cannot pass because the request was wrong.
// ---------------------------------------------------------------------------

const b64 = (text: string) => Buffer.from(text).toString("base64");
const accessToken = async (user: TestUser) => (await user.client.auth.getSession()).data.session!.access_token;

/** Start a resumable (TUS) upload, as a client of storage's /upload/resumable would. */
async function tusCreate(bearer: string, bucket: string, path: string, length: number) {
  const response = await fetch(`${local.url}/storage/v1/upload/resumable`, {
    method: "POST",
    headers: {
      apikey: local.anonKey,
      authorization: `Bearer ${bearer}`,
      "tus-resumable": "1.0.0",
      "upload-length": String(length),
      "upload-metadata": `bucketName ${b64(bucket)},objectName ${b64(path)},contentType ${b64("image/png")}`,
    },
  });
  return { status: response.status, location: response.headers.get("location"), body: await response.text() };
}

/** Send bytes to a resumable upload that was started. */
async function tusPatch(bearer: string, location: string, offset: number, chunk: Buffer) {
  const response = await fetch(location, {
    method: "PATCH",
    headers: { apikey: local.anonKey, authorization: `Bearer ${bearer}`, "tus-resumable": "1.0.0", "upload-offset": String(offset), "content-type": "application/offset+octet-stream" },
    body: new Uint8Array(chunk),
  });
  return { status: response.status, body: await response.text() };
}

const sha256hex = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();
const s3Encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * A request to storage's S3 protocol with the user's own session, signed
 * with AWS Signature Version 4 the way an S3 client signs it: the access key
 * `stub`, the publishable key as the secret and the session as the token.
 */
async function s3(user: TestUser, method: "POST" | "PUT", key: string, query: Record<string, string>, body: Buffer = Buffer.alloc(0)) {
  const url = new URL(`${local.url}/storage/v1/s3/items/${key}`);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  const amzDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": sha256hex(body),
    "x-amz-date": amzDate,
    "x-amz-security-token": await accessToken(user),
  };
  const names = Object.keys(headers).sort();
  const canonicalQuery = [...url.searchParams].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${s3Encode(k)}=${s3Encode(v)}`).join("&");
  const canonical = [method, url.pathname, canonicalQuery, names.map((name) => `${name}:${headers[name]}\n`).join(""), names.join(";"), headers["x-amz-content-sha256"]].join("\n");
  const scope = `${day}/local/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonical)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${local.anonKey}`, day), "local"), "s3"), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(toSign).digest("hex");
  const response = await fetch(url, {
    method,
    headers: { ...headers, "content-type": "image/png", authorization: `AWS4-HMAC-SHA256 Credential=stub/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` },
    body: method === "PUT" ? new Uint8Array(body) : undefined,
  });
  return { status: response.status, body: await response.text() };
}

const multipartRows = async (user: TestUser) => Number((await sql`select count(*) as n from storage.s3_multipart_uploads where bucket_id = 'items' and starts_with(key, ${`${user.id}/`})`)[0].n);

describe("uploads in parts, which storage keeps outside storage.objects until they finish", () => {
  it("refuses a resumable (TUS) upload into the items bucket at its start, with A's session and with the service key", async () => {
    const userTry = await tusCreate(await accessToken(a), "items", newPath(a), 9 * 1024 * 1024);
    expect(userTry.status).toBeGreaterThanOrEqual(400);
    expect(userTry.location).toBeNull();
    expect(userTry.body).toContain("TS002");
    const serviceTry = await tusCreate(local.serviceRoleKey, "items", newPath(a), 1024);
    expect(serviceTry.status).toBeGreaterThanOrEqual(400);
    expect(serviceTry.body).toContain("TS002");
  });

  it("still lets the same resumable upload into another bucket, so the refusal above is the items bucket's own", async () => {
    const bucket = `tus-probe-${randomUUID().slice(0, 8)}`;
    expect((await admin.storage.createBucket(bucket, { public: false })).error).toBeNull();
    try {
      const path = `probe/${randomUUID()}.png`;
      const started = await tusCreate(local.serviceRoleKey, bucket, path, 2048);
      expect(started.status).toBe(201);
      expect(started.location).not.toBeNull();
      const sent = await tusPatch(local.serviceRoleKey, started.location!, 0, bytes(2048));
      expect(sent.status).toBe(204);
      expect(await rowExists(path)).toBe(false);
      expect((await sql`select 1 from storage.objects where bucket_id = ${bucket} and name = ${path}`).length).toBe(1);
    } finally {
      await admin.storage.emptyBucket(bucket);
      await admin.storage.deleteBucket(bucket);
    }
  });

  it("refuses an S3 multipart upload into the items bucket with A's session before any part is stored", async () => {
    const key = newPath(a);
    const created = await s3(a, "POST", key, { uploads: "" });
    expect(created.status).toBeGreaterThanOrEqual(400);
    expect(created.body).toContain("TS002");
    expect(await multipartRows(a)).toBe(0);
  });

  it("still takes a single S3 upload with the same signing, counted like any other", async () => {
    const before = await used(a);
    const key = newPath(a);
    const put = await s3(a, "PUT", key, {}, bytes(3000));
    expect(put.status).toBe(200);
    expect(await rowExists(key)).toBe(true);
    expect(await used(a)).toBe(before + 3000);
    // And refused past the limit, as every single upload is.
    await standAt(a, max);
    const over = await s3(a, "PUT", newPath(a), {}, bytes(1));
    expect(over.status).toBeGreaterThanOrEqual(400);
    expect(over.body).toContain("TS001");
  });

  it("refuses the S3 protocol's record of a multipart upload into the items bucket, whatever the operation is named", async () => {
    // As the database owner, with no storage operation set: the table's own trigger refuses it.
    const insert = await sql`
      insert into storage.s3_multipart_uploads (id, bucket_id, key, version, upload_signature, owner_id)
      values (${randomUUID()}, 'items', ${newPath(a)}, '1', 'x', ${a.id})`.catch((error: unknown) => error);
    expect((insert as { code?: string }).code).toBe("TS002");
    expect(await multipartRows(a)).toBe(0);
  });
});

describe("the worker's clean copy, which replaces a file under the same name", () => {
  it("passes at the limit at the same size and at one byte more, and is refused at more than that", async () => {
    const path = newPath(a);
    expect((await directUpload(a, 4000, path)).error).toBeNull();
    await standAt(a, max);

    const replace = (size: number) =>
      once502(() => admin.storage.from("items").update(path, bytes(size), { contentType: "image/png" })).then((result) => result.error);
    expect(await replace(4000)).toBeNull();
    expect(await replace(4001)).toBeNull();
    expect(await used(a)).toBe(max + 1);
    // Two bytes more than the file it replaces: not a clean copy.
    refusedForSpace(await replace(4003));
    expect(await used(a)).toBe(max + 1);
    // Smaller always fits.
    expect(await replace(3000)).toBeNull();
    expect(await used(a)).toBe(max - 1000);
  });

  it("counts the file it replaces once, not twice: a larger copy fits when the space holds the growth", async () => {
    // Storage writes with INSERT ... ON CONFLICT DO UPDATE, whose BEFORE INSERT
    // trigger runs while the old row is still there. Counted with it, this
    // replacement would look 4,000 bytes larger than it is.
    const path = newPath(a);
    expect((await directUpload(a, 4000, path)).error).toBeNull();
    await standAt(a, max - 500);
    const grown = await once502(() => admin.storage.from("items").update(path, bytes(4500), { contentType: "image/png" }));
    expect(grown.error).toBeNull();
    expect(await used(a)).toBe(max);
  });

  it("does not let a user replace a file: there is no update policy, whatever the space", async () => {
    const path = newPath(a);
    expect((await directUpload(a, 100, path)).error).toBeNull();
    const result = await a.client.storage.from("items").update(path, bytes(100), { contentType: "image/png" });
    expect(result.error).not.toBeNull();
  });
});

describe("what a signed-in person reads", () => {
  it("my_limits gives the caller's own space and the limit only", async () => {
    await standAt(a, 3 * 1024 * 1024);
    const before = await used(b);
    const mine = await a.client.rpc("my_limits");
    expect(mine.error).toBeNull();
    expect(Number(mine.data[0].files_bytes)).toBe(3 * 1024 * 1024);
    expect(Number(mine.data[0].files_bytes_max)).toBe(max);
    const theirs = await b.client.rpc("my_limits");
    expect(Number(theirs.data[0].files_bytes)).toBe(before);
    // A visitor who has not signed in may not call it at all.
    expect((await anon.rpc("my_limits")).error).not.toBeNull();
  });
});

describe("capture_token_space", () => {
  const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

  it("gives the service role the token owner's own space, and nothing for a revoked or unknown token", async () => {
    await standAt(a, 2 * 1024 * 1024);
    const hash = sha256(randomUUID());
    const { data: token, error } = await admin.from("capture_tokens").insert({ user_id: a.id, token_hash: hash, label: "space" }).select("id").single();
    if (error) throw new Error(`token: ${error.message}`);
    const answer = await admin.rpc("capture_token_space", { p_token_hash: hash });
    expect(answer.data).toEqual([{ files_bytes: 2 * 1024 * 1024, files_bytes_max: max }]);

    expect((await admin.rpc("capture_token_space", { p_token_hash: sha256(randomUUID()) })).data).toEqual([]);
    await admin.from("capture_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", token.id);
    expect((await admin.rpc("capture_token_space", { p_token_hash: hash })).data).toEqual([]);
  });

  it("cannot be called by a signed-in person or a visitor", async () => {
    for (const client of [a.client, anon]) expect((await client.rpc("capture_token_space", { p_token_hash: "0".repeat(64) })).error).not.toBeNull();
  });
});

describe("the app's answer before any bytes are sent", () => {
  it("answers A's session 429 storage_full with the limit and gives no link, while B gets one", async () => {
    await standAt(a, max - 100);
    const response = await withJar(a.jar, () => uploadRoute(pageRequest("/api/capture/upload", { contentType: "image/png", size: 101 }, a)));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: "storage_full",
      message: "There isn't enough space left in this account for this image. Delete images in Tuckaway to make room. Links and notes can still be saved.",
      limitBytes: max,
    });
    // An image that exactly fits gets its link.
    expect((await withJar(a.jar, () => uploadRoute(pageRequest("/api/capture/upload", { contentType: "image/png", size: 100 }, a)))).status).toBe(200);
    expect((await withJar(b.jar, () => uploadRoute(pageRequest("/api/capture/upload", { contentType: "image/png", size: 101 }, b)))).status).toBe(200);
  });

  it("answers storage_full, not a server error, for an account already at its limit", async () => {
    await standAt(a, max);
    const response = await withJar(a.jar, () => uploadRoute(pageRequest("/api/capture/upload", { contentType: "image/png", size: 1 }, a)));
    expect(response.status).toBe(429);
    expect((await response.json()).error).toBe("storage_full");
  });

  it("answers a real capture token the same way, for its own owner only", async () => {
    const issued = await withJar(a.jar, () => createToken(a.id, "space"));
    if (!issued.ok) throw new Error(`issue: ${issued.error}`);
    const ask = () =>
      uploadRoute(
        new Request("http://localhost:3000/api/capture/upload", {
          method: "POST",
          headers: { host: "localhost:3000", "content-type": "application/json", authorization: `Bearer ${issued.token}` },
          body: JSON.stringify({ contentType: "image/png", size: 2048 }),
        }),
      );
    await standAt(b, max);
    expect((await ask()).status).toBe(200);
    await standAt(a, max - 2047);
    const response = await ask();
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "storage_full", limitBytes: max });
  });

  it("still saves a link or a note for an account whose space is full", async () => {
    await standAt(a, max);
    const response = await withJar(a.jar, () => uploadRoute(pageRequest("/api/capture/upload", { contentType: "image/png", size: 1 }, a)));
    expect(response.status).toBe(429);
    const { error } = await a.client.from("items").insert({ kind: "note", user_note: "still fits", skip_ai: true });
    expect(error).toBeNull();
    await sql`delete from public.items where user_id = ${a.id} and user_note = 'still fits'`;
  });
});
