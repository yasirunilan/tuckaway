import { createHash, createHmac, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { cleanOne } from "@/lib/worker/cleanup";
import { cleanStoredImage } from "@/lib/worker/enrichers/image-bytes";
import { WEBP_LOSSLESS_SAMPLE, webpChunk, webpFile } from "@/lib/worker/enrichers/image-samples";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue } from "@/lib/worker/queue";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { differentImages, expectOneStored, holdUploads, mixedImages, repeatWhileStoring, type SentImage } from "./held-uploads";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, PNG, type TestUser } from "./helpers";
import { SEALED_SHAPE } from "./queue-helpers";
import { openStoredImage, SEALED_LABEL, SEALED_OVERHEAD, sealImage } from "./sealed-files";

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
//
// Since USE-140 the app stores an image sealed, 29 bytes longer than it is
// (SEALED_OVERHEAD): the limit counts what is stored, and the 4 MB cap is the
// image itself.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { DELETE: deleteRoute } = await import("@/app/api/items/[id]/route");
const { handleUpload } = await import("@/lib/capture/handlers");
const { captureDeps } = await import("@/lib/capture/deps");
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
  await sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${name}, ${sql.json({ size, mimetype: SEALED_LABEL })})`;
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

/** `size` bytes that start as a PNG does: the upload route checks the image's signature (USE-140). */
function pngBody(size: number): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(size);
  body.set(PNG.subarray(0, Math.min(8, size)));
  return body;
}

/** An image's bytes to the app's upload route with `user`'s session, as the add sheet sends them (USE-101). */
function imageRequest(user: TestUser, size: number, id: string = randomUUID()): Request {
  return new Request(`http://localhost:3000/api/capture/upload?id=${id}`, {
    method: "POST",
    headers: { ...PAGE_HEADERS, "content-type": "image/png", "x-tuckaway-account": user.id },
    body: pngBody(size),
  });
}

/** An upload through the app, as the add sheet makes it: its path, status and reply. */
async function appUpload(user: SessionUser, size: number, id: string = randomUUID()) {
  const response = await withJar(user.jar, () => uploadRoute(imageRequest(user, size, id)));
  return { path: `${user.id}/${id}.png`, status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** An upload straight to storage with `user`'s own session, without the app. */
const directUpload = (user: TestUser, size: number, path = newPath(user)) =>
  once502(() => user.client.storage.from("items").upload(path, bytes(size), { contentType: SEALED_LABEL })).then((result) => ({ path, error: result.error }));

const rowExists = async (path: string) => (await sql`select 1 from storage.objects where bucket_id = 'items' and name = ${path}`).length === 1;

/** Storage's answer to the trigger's refusal: a database error naming TS001. */
const refusedForSpace = (error: unknown) => expect(String((error as { message?: unknown } | null)?.message)).toContain("TS001");


describe("the limit itself", () => {
  it("is the owner's decided 25 MB, which is 25 x 1024 x 1024 bytes, held in the database", () => {
    expect(max).toBe(25 * 1024 * 1024);
  });
});

describe("uploads at the limit", () => {
  it("refuses A's upload through the app past the limit, keeping nothing, while B uploads", async () => {
    await standAt(a, max - 1000);
    const over = await appUpload(a, 1001);
    expect(over.status).toBe(429);
    expect(over.body).toMatchObject({ error: "storage_full", limitBytes: max });
    expect(await rowExists(over.path)).toBe(false);
    expect(await used(a)).toBe(max - 1000);

    // Positive cases: exactly filling the space, once sealed, is allowed, and B is untouched by A.
    const exact = await appUpload(a, 1000 - SEALED_OVERHEAD);
    expect(exact.status).toBe(201);
    expect(await used(a)).toBe(max);
    expect((await appUpload(b, 1000)).status).toBe(201);
  });

  it("refuses a direct upload with A's own session past the limit", async () => {
    await standAt(a, max - 10);
    const over = await directUpload(a, 11);
    refusedForSpace(over.error);
    expect(await rowExists(over.path)).toBe(false);
    expect((await directUpload(a, 10)).error).toBeNull();
    expect(await used(a)).toBe(max);
  });

  it("counts a file the service key stores in A's folder (a capture token's upload) for A only, and refuses it past the limit", async () => {
    await standAt(a, max - 100);
    const before = await used(b);
    expect((await once502(() => admin.storage.from("items").upload(newPath(a), bytes(100), { contentType: SEALED_LABEL }))).error).toBeNull();
    expect(await used(a)).toBe(max);
    expect(await used(b)).toBe(before);
    refusedForSpace((await once502(() => admin.storage.from("items").upload(newPath(a), bytes(1), { contentType: SEALED_LABEL }))).error);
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

  it("store no more than the limit through the app: each sees room, two are kept, the rest are told storage_full", async () => {
    const size = 200 * 1024;
    await standAt(a, max - 2 * (size + SEALED_OVERHEAD));
    const results = await Promise.all(Array.from({ length: 5 }, () => appUpload(a, size)));
    expect(results.filter((result) => result.status === 201)).toHaveLength(2);
    for (const refused of results.filter((result) => result.status !== 201)) {
      expect(refused.status).toBe(429);
      expect(refused.body).toMatchObject({ error: "storage_full" });
      expect(await rowExists(refused.path)).toBe(false);
    }
    expect(await used(a)).toBe(max);
  });
});

describe("a repeat of one upload sent while the first is being stored, with room for one copy (USE-131)", () => {
  // QA's finding on #185: a retry sent while its first try was still being
  // stored. The repeat gets past the route's look for the file before the
  // first try's file is stored. The space it reads after that, or storage's
  // trigger, counts that file, and there is no room for a second copy. The
  // repeat would add nothing, so the route answers it 409 upload_exists, and
  // the client confirms the item. storage_full would be final: no item would
  // be made, and the sweep would remove the stored file a day later. The
  // order is held, never timed (held-uploads.ts).
  const images = differentImages(2);
  const copy = images[0].length + SEALED_OVERHEAD;
  let token: string;

  beforeAll(async () => {
    const issued = await withJar(a.jar, () => createToken(a.id, "repeat"));
    if (!issued.ok) throw new Error(`issue: ${issued.error}`);
    token = issued.token;
  });

  /** `image` at `id` to the app's upload route, with A's session or A's capture token. */
  const requestFor = (by: "session" | "token", id: string, image: Buffer): Request =>
    new Request(`http://localhost:3000/api/capture/upload?id=${id}`, {
      method: "POST",
      headers:
        by === "session"
          ? { ...PAGE_HEADERS, "content-type": "image/png", "x-tuckaway-account": a.id }
          : { host: "localhost:3000", "content-type": "image/png", authorization: `Bearer ${token}` },
      body: new Uint8Array(image),
    });

  it.each([
    { by: "session", gap: "look", step: "look for the file" },
    { by: "session", gap: "space", step: "read of the space" },
    { by: "token", gap: "look", step: "look for the file" },
    { by: "token", gap: "space", step: "read of the space" },
  ] as const)("by $by: a repeat held after its $step until the first is stored gets 409 upload_exists, never storage_full", async ({ by, gap }) => {
    // Room for one copy, and half of another.
    await standAt(a, max - copy - Math.floor(copy / 2));
    const id = randomUUID();
    const order = repeatWhileStoring(captureDeps, gap);
    const run = (call: () => Promise<Response>) => (by === "session" ? withJar(a.jar, call) : call());
    const replies = await Promise.all([
      run(() => order.first(requestFor(by, id, images[0]), handleUpload)),
      run(() => order.second(requestFor(by, id, images[1]), handleUpload)),
    ]);
    order.expectOrderKept();
    expect(replies.map((reply) => reply.status)).toEqual([201, 409]);
    await expectOneStored(a.id, id, images, replies);
    // One copy was added, and no more.
    expect(await used(a)).toBe(max - Math.floor(copy / 2));
  });
});

// ---------------------------------------------------------------------------
// One file per item id, whatever its type (USE-217, decision 200). The trigger
// that holds the space also refuses a new file at one of an id's three names,
// <owner>/<item id>.<jpg|png|webp>, while another of them is stored, under the
// same lock and before the sum. Storage answers that 409, as for a second file
// of the same name.
// ---------------------------------------------------------------------------

describe("one file per item id, whatever its type (USE-217)", () => {
  const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
  let token: string;

  beforeAll(async () => {
    const issued = await withJar(a.jar, () => createToken(a.id, "one file per id"));
    if (!issued.ok) throw new Error(`issue: ${issued.error}`);
    token = issued.token;
  });

  /** The names stored for `id` in `user`'s folder, from the database. */
  const namesFor = async (user: TestUser, id: string) =>
    (await sql`select name from storage.objects where bucket_id = 'items' and starts_with(name, ${`${user.id}/${id}.`}) order by name`).map((row) => row.name as string);

  /** The status storage answered a refused upload with. */
  const statusOf = (error: unknown) => String((error as { statusCode?: unknown } | null)?.statusCode);

  /** `image` at `id` to the app's upload route, with A's session or A's capture token. */
  const requestFor = (by: "session" | "token", id: string, image: SentImage): Request =>
    new Request(`http://localhost:3000/api/capture/upload?id=${id}`, {
      method: "POST",
      headers:
        by === "session"
          ? { ...PAGE_HEADERS, "content-type": image.contentType, "x-tuckaway-account": a.id }
          : { host: "localhost:3000", "content-type": image.contentType, authorization: `Bearer ${token}` },
      body: new Uint8Array(image.bytes),
    });
  const run = (by: "session" | "token", call: () => Promise<Response>) => (by === "session" ? withJar(a.jar, call) : call());

  it.each([
    ["A's own session", () => a.client],
    ["the service key", () => admin],
  ])("refuses a second name for an id straight through storage with %s, with 409, keeping no row and taking no space", async (_who, client) => {
    const id = randomUUID();
    const png = `${a.id}/${id}.png`;
    const store = (path: string) => once502(() => client().storage.from("items").upload(path, bytes(4000), { contentType: SEALED_LABEL }));
    expect((await store(png)).error).toBeNull();
    const start = await used(a);
    for (const other of [`${a.id}/${id}.jpg`, `${a.id}/${id}.webp`]) {
      const refused = await store(other);
      expect(statusOf(refused.error), JSON.stringify(refused.error)).toBe("409");
      expect(await rowExists(other)).toBe(false);
    }
    // The same name again is storage's own 409, as before USE-217.
    expect(statusOf((await store(png)).error)).toBe("409");
    expect(await namesFor(a, id)).toEqual([png]);
    expect(await used(a)).toBe(start);
    // Positive case: a new id takes its file, as any type.
    expect((await store(`${a.id}/${randomUUID()}.jpg`)).error).toBeNull();
  });

  it("reads only the uploader's own folder: A's file of an id never refuses B's, and B's own second name is refused", async () => {
    const id = randomUUID();
    expect((await directUpload(a, 100, `${a.id}/${id}.png`)).error).toBeNull();
    expect((await directUpload(b, 100, `${b.id}/${id}.jpg`)).error).toBeNull();
    expect(statusOf((await directUpload(b, 100, `${b.id}/${id}.webp`)).error)).toBe("409");
    expect(await namesFor(a, id)).toEqual([`${a.id}/${id}.png`]);
    expect(await namesFor(b, id)).toEqual([`${b.id}/${id}.jpg`]);
  });

  it("still lets the clean copy replace a file at the limit, at +0 and +1 byte, while another name of its id is stored, and refuses a third name", async () => {
    const id = randomUUID();
    const path = `${a.id}/${id}.png`;
    expect((await directUpload(a, 4000, path)).error).toBeNull();
    // A second name for the id, as one stored before USE-217 can have: a row
    // that records no size, which the trigger lets in without its checks.
    await sql`insert into storage.objects (bucket_id, name) values ('items', ${`${a.id}/${id}.jpg`})`;
    ballast.push(`${a.id}/${id}.jpg`);
    await standAt(a, max);
    const replace = (size: number) => once502(() => admin.storage.from("items").update(path, bytes(size), { contentType: SEALED_LABEL })).then((result) => result.error);
    expect(await replace(4000)).toBeNull();
    expect(await replace(4001)).toBeNull();
    expect(await used(a)).toBe(max + 1);
    const third = await once502(() => admin.storage.from("items").upload(`${a.id}/${id}.webp`, bytes(10), { contentType: SEALED_LABEL }));
    expect(statusOf(third.error)).toBe("409");
    expect(await rowExists(`${a.id}/${id}.webp`)).toBe(false);
  });

  it("lets a file move to another name of its own id, and refuses a move onto an id that has a file", async () => {
    const [id, other] = [randomUUID(), randomUUID()];
    expect((await directUpload(a, 100, `${a.id}/${id}.png`)).error).toBeNull();
    expect((await directUpload(a, 100, `${a.id}/${other}.png`)).error).toBeNull();
    // Storage's own move, with the service key: the app never moves a file.
    const move = (from: string, to: string) => once502(() => admin.storage.from("items").move(from, to)).then((result) => result.error);
    expect(await move(`${a.id}/${id}.png`, `${a.id}/${id}.jpg`)).toBeNull();
    expect(await namesFor(a, id)).toEqual([`${a.id}/${id}.jpg`]);
    expect(statusOf(await move(`${a.id}/${id}.jpg`, `${a.id}/${other}.webp`))).toBe("409");
    expect(await namesFor(a, id)).toEqual([`${a.id}/${id}.jpg`]);
    expect(await namesFor(a, other)).toEqual([`${a.id}/${other}.png`]);
  });

  it.each(["session", "token"] as const)(
    "by %s, with room for one copy: uploads of one id as JPEG, PNG and WebP at once store one, the rest are told upload_exists, never storage_full, and the space counts one copy",
    async (by) => {
      const images = mixedImages(6, 4096);
      await standAt(a, max - (4096 + SEALED_OVERHEAD));
      const id = randomUUID();
      const held = holdUploads(captureDeps, images.length);
      const replies = await Promise.all(images.map((image) => run(by, () => held.handle(requestFor(by, id, image), handleUpload))));
      await expectOneStored(a.id, id, images, replies);
      expect(await used(a)).toBe(max);
      const mine = await a.client.rpc("my_limits");
      expect(Number(mine.data[0].files_bytes)).toBe(max);
      const space = await admin.rpc("capture_token_space", { p_token_hash: sha256(token) });
      expect(Number(space.data[0].files_bytes)).toBe(max);
    },
  );

  it.each([
    { by: "session", gap: "look", step: "look for the file" },
    { by: "session", gap: "space", step: "read of the space" },
    { by: "token", gap: "look", step: "look for the file" },
    { by: "token", gap: "space", step: "read of the space" },
  ] as const)("by $by: a repeat as another type, held after its $step until the first is stored, gets 409 upload_exists, never storage_full", async ({ by, gap }) => {
    // The first as a JPEG, the repeat as a PNG. Room for one copy, and half of another.
    const images = mixedImages(2, 4096);
    const copy = 4096 + SEALED_OVERHEAD;
    await standAt(a, max - copy - Math.floor(copy / 2));
    const id = randomUUID();
    const order = repeatWhileStoring(captureDeps, gap);
    const replies = await Promise.all([
      run(by, () => order.first(requestFor(by, id, images[0]), handleUpload)),
      run(by, () => order.second(requestFor(by, id, images[1]), handleUpload)),
    ]);
    order.expectOrderKept();
    expect(replies.map((reply) => reply.status)).toEqual([201, 409]);
    await expectOneStored(a.id, id, images, replies);
    expect(await used(a)).toBe(max - Math.floor(copy / 2));
  });

  it("keeps file_limit_check a function with its owner's rights and an empty search path, which no API role can call", async () => {
    const [check] = await sql`
      select p.prosecdef as definer, p.proconfig as config,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role
        from pg_proc p where p.oid = 'private.file_limit_check()'::regprocedure`;
    expect({ ...check }).toEqual({ definer: true, config: ['search_path=""'], anon: false, authenticated: false, service_role: false });
  });
});

// A write into another account's folder, by a signed-in person or by a
// caller who isn't signed in, is refused by the folder policy. Its answer,
// status and body, is the same whatever that folder holds and however full it
// is (USE-217). Answers are compared with each other, never printed. Each
// test also shows the rule it is about still holding for the folder's owner,
// so it cannot pass because the rule is off. Every other writer is still held
// to both rules in another account's folder: the service key, and the
// database's own roles.
describe("a write into another account's folder (USE-217)", () => {
  const writers = [
    ["A's session", async () => (await a.client.auth.getSession()).data.session!.access_token],
    ["a caller who isn't signed in", async () => local.anonKey],
  ] as const;
  const kinds = ["plain", "upsert"] as const;

  /** Storage's answer to `bearer` writing `size` bytes at `name`, straight to storage, plain or as an upsert: its status and its body. */
  async function writeAs(bearer: string, name: string, size: number, kind: (typeof kinds)[number]) {
    const send = () =>
      fetch(`${local.url}/storage/v1/object/items/${name}`, {
        method: "POST",
        headers: { apikey: local.anonKey, authorization: `Bearer ${bearer}`, "content-type": SEALED_LABEL, ...(kind === "upsert" ? { "x-upsert": "true" } : {}) },
        body: new Uint8Array(bytes(size)),
      });
    // The local gateway can answer 502 on a connection storage closed after a refusal; one more try is a new connection.
    let response = await send();
    if (response.status === 502) response = await send();
    return { status: response.status, body: await response.text() };
  }

  /** The status storage puts in its body, which for a row-level security refusal is "403" on an HTTP 400. */
  const statusInBody = (body: string) => {
    try {
      return String((JSON.parse(body) as { statusCode?: unknown }).statusCode);
    } catch {
      return "";
    }
  };

  /** Each kind of write got one answer every time, and it is the folder policy's refusal, without printing any. */
  function expectOneRefusal(answers: Record<(typeof kinds)[number], { status: number; body: string }[]>) {
    for (const kind of kinds) {
      expect(answers[kind].length).toBeGreaterThan(0);
      expect(new Set(answers[kind].map((answer) => JSON.stringify(answer))).size === 1, `${kind}: one answer`).toBe(true);
      expect(statusInBody(answers[kind][0].body) === "403", `${kind}: the folder policy's refusal`).toBe(true);
    }
  }

  const storedOf = async (names: string[]) => (await sql`select name from storage.objects where bucket_id = 'items' and name = any(${names}) order by name`).map((row) => row.name as string);

  it.each(writers)(
    "by %s, plain and as an upsert, gets one refusal whatever B's folder holds: an id with a file, as another type and as the same name, and an unused id",
    async (_who, bearerOf) => {
      const bearer = await bearerOf();
      const [x, y] = [randomUUID(), randomUUID()];
      const names = [`${b.id}/${x}.jpg`, `${b.id}/${x}.webp`, `${b.id}/${x}.png`, `${b.id}/${y}.jpg`];
      const answers = { plain: [] as { status: number; body: string }[], upsert: [] as { status: number; body: string }[] };
      const sendAll = async () => {
        for (const name of names) for (const kind of kinds) answers[kind].push(await writeAs(bearer, name, 100, kind));
      };
      await sendAll();
      // B stores X as a PNG, and the same writes are sent again.
      expect((await directUpload(b, 100, `${b.id}/${x}.png`)).error).toBeNull();
      await sendAll();
      expectOneRefusal(answers);
      // Nothing stored but B's own file, which B's own second name can't join.
      expect((await directUpload(b, 100, `${b.id}/${x}.jpg`)).error).toMatchObject({ statusCode: "409" });
      expect(await storedOf(names)).toEqual([`${b.id}/${x}.png`]);
    },
  );

  it.each(writers)("by %s, plain and as an upsert, gets one refusal whatever space B's folder uses, at a size that fits and at one that doesn't", async (_who, bearerOf) => {
    const bearer = await bearerOf();
    const names: string[] = [];
    const answers = { plain: [] as { status: number; body: string }[], upsert: [] as { status: number; body: string }[] };
    const sendAll = async () => {
      for (const size of [10, 100]) {
        for (const kind of kinds) {
          const name = `${b.id}/${randomUUID()}.png`;
          names.push(name);
          answers[kind].push(await writeAs(bearer, name, size, kind));
        }
      }
    };
    // B with room to spare, then B 50 bytes from its limit: 10 bytes fit there, and 100 don't.
    await sendAll();
    await standAt(b, max - 50);
    await sendAll();
    expectOneRefusal(answers);
    expect(await storedOf(names)).toEqual([]);
    expect(await used(b)).toBe(max - 50);
    // B's own uploads are still held to the limit: 10 bytes fit, and 100 more don't.
    expect((await directUpload(b, 10)).error).toBeNull();
    refusedForSpace((await directUpload(b, 100)).error);
  });

  it("the service key writing into B's folder is still held to the one-file rule and to the 25 MB", async () => {
    const x = randomUUID();
    const store = (name: string, size: number) => once502(() => admin.storage.from("items").upload(name, bytes(size), { contentType: SEALED_LABEL })).then((result) => result.error);
    expect(await store(`${b.id}/${x}.png`, 100)).toBeNull();
    expect(await store(`${b.id}/${x}.jpg`, 100)).toMatchObject({ statusCode: "409" });
    await standAt(b, max - 50);
    refusedForSpace(await store(`${b.id}/${randomUUID()}.png`, 100));
    expect(await store(`${b.id}/${randomUUID()}.png`, 10)).toBeNull();
    expect(await rowExists(`${b.id}/${x}.jpg`)).toBe(false);
    expect(await used(b)).toBe(max - 40);
  });

  it("a sized row the database owner writes straight into B's folder, with no claims and no role set, is still held to the one-file rule and to the 25 MB", async () => {
    const [who] = await sql`select current_setting('role') as role, auth.jwt() as claims`;
    expect({ ...who }).toEqual({ role: "none", claims: null });
    const x = randomUUID();
    const insert = (name: string, size: number) => {
      // Removed after the test, should the row be kept.
      ballast.push(name);
      return sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${name}, ${sql.json({ size, mimetype: SEALED_LABEL })})`;
    };
    expect((await directUpload(b, 100, `${b.id}/${x}.png`)).error).toBeNull();
    await expect(insert(`${b.id}/${x}.jpg`, 100)).rejects.toMatchObject({ code: "23505" });
    await standAt(b, max - 50);
    await expect(insert(`${b.id}/${randomUUID()}.png`, 100)).rejects.toMatchObject({ code: "TS001" });
    await insert(`${b.id}/${randomUUID()}.png`, 10);
    expect(await rowExists(`${b.id}/${x}.jpg`)).toBe(false);
    expect(await used(b)).toBe(max - 40);
  });

  // The folder policy refuses such a write without it taking that folder's
  // lock. With the owner's lock held elsewhere, the write is answered at once;
  // the owner's own write, held the same way, waits, so the lock is taken.
  it("by A's session and by a caller who isn't signed in, is answered without waiting on B's lock, while A's own write waits for A's", async () => {
    /** Holds `owner`'s file-limit lock in a transaction of its own until the returned function is called. */
    const holdLock = async (owner: string) => {
      let release!: () => void;
      let ready!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      const held = new Promise<void>((resolve) => (ready = resolve));
      const done = sql.begin(async (tx) => {
        await tx`select pg_catalog.pg_advisory_xact_lock(private.file_limit_lock_key(${owner}::uuid))`;
        ready();
        await released;
      });
      await held;
      return async () => {
        release();
        await done;
      };
    };
    /** `{ done: true, value }` if `work` settles within `ms`, else `{ done: false }`; the work goes on either way. */
    const within = <T,>(work: Promise<T>, ms: number) =>
      Promise.race([work.then((value) => ({ done: true as const, value })), new Promise<{ done: false }>((resolve) => setTimeout(() => resolve({ done: false }), ms))]);

    const id = randomUUID();
    const names = [`${b.id}/${id}.jpg`, `${b.id}/${id}.png`];
    const freeB = await holdLock(b.id);
    const answers = [];
    try {
      for (const [index, [, bearer]] of writers.entries()) answers.push(await within(writeAs(await bearer(), names[index], 100, "plain"), 4000));
    } finally {
      // Always released, so a failure never leaves storage waiting.
      await freeB();
    }
    for (const answer of answers) expect(answer.done && statusInBody(answer.value.body) === "403").toBe(true);
    expect(await storedOf(names)).toEqual([]);

    const freeA = await holdLock(a.id);
    const own = directUpload(a, 100, `${a.id}/${id}.png`);
    let ownEarly;
    try {
      ownEarly = await within(own, 2000);
    } finally {
      await freeA();
    }
    expect(ownEarly.done).toBe(false);
    const ownLater = await within(own, 10_000);
    expect(ownLater.done && ownLater.value.error).toBeNull();
    expect(await rowExists(`${a.id}/${id}.png`)).toBe(true);
  }, 60_000);

  // Storage writes a file's last row under a role of its own, so no upload
  // through storage shows what the trigger does with a signed-in person's
  // write into their own folder. A row written straight in, as that role and
  // with the session's own claims, does.
  it("a sized row a session writes straight into its own folder, as its role and with its claims, is still held to the one-file rule and to the 25 MB", async () => {
    const token = (await a.client.auth.getSession()).data.session!.access_token;
    const claims = Buffer.from(token.split(".")[1], "base64url").toString();
    const insert = (name: string, size: number) => {
      // Removed after the test, should the row be kept.
      ballast.push(name);
      return sql.begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${claims}, true)`;
        await tx`set local role authenticated`;
        const [who] = await tx`select current_setting('role') as role, auth.uid()::text as uid`;
        expect({ ...who }).toEqual({ role: "authenticated", uid: a.id });
        await tx`insert into storage.objects (bucket_id, name, metadata) values ('items', ${name}, ${tx.json({ size, mimetype: SEALED_LABEL })})`;
      });
    };
    // The same way into B's folder meets the folder policy, so the claims and the role are the ones it reads.
    await expect(insert(`${b.id}/${randomUUID()}.png`, 100)).rejects.toMatchObject({ code: "42501" });
    const x = randomUUID();
    await insert(`${a.id}/${x}.png`, 100);
    expect(await rowExists(`${a.id}/${x}.png`)).toBe(true);
    await expect(insert(`${a.id}/${x}.jpg`, 100)).rejects.toMatchObject({ code: "23505" });
    await standAt(a, max - 50);
    await expect(insert(`${a.id}/${randomUUID()}.png`, 100)).rejects.toMatchObject({ code: "TS001" });
    await insert(`${a.id}/${randomUUID()}.png`, 10);
    expect(await rowExists(`${a.id}/${x}.jpg`)).toBe(false);
    expect(await used(a)).toBe(max - 40);
  });
});

describe("what counts", () => {
  it("counts an upload that is never confirmed, and frees it once it is removed", async () => {
    const start = await used(a);
    const unconfirmed = await appUpload(a, 5000);
    expect(unconfirmed.status).toBe(201);
    // No item names it, and it counts.
    expect((await sql`select 1 from public.items where file_path = ${unconfirmed.path}`).length).toBe(0);
    // Counted as stored: sealed, 29 bytes longer (USE-140).
    expect(await used(a)).toBe(start + 5000 + SEALED_OVERHEAD);
    const { data } = await a.client.rpc("my_limits");
    expect(Number(data[0].files_bytes)).toBe(start + 5000 + SEALED_OVERHEAD);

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
    // The file is stored sealed (USE-140), so it held the image and the sealing's bytes.
    expect(await used(a)).toBe(start - PNG.length - SEALED_OVERHEAD);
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
      "upload-metadata": `bucketName ${b64(bucket)},objectName ${b64(path)},contentType ${b64(SEALED_LABEL)}`,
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
    headers: { ...headers, "content-type": SEALED_LABEL, authorization: `AWS4-HMAC-SHA256 Credential=stub/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` },
    body: method === "PUT" ? new Uint8Array(body) : undefined,
  });
  return { status: response.status, body: await response.text() };
}

const multipartRows = async (user: TestUser) => Number((await sql`select count(*) as n from storage.s3_multipart_uploads where bucket_id = 'items' and starts_with(key, ${`${user.id}/`})`)[0].n);

/** Start a resumable upload through an upload link's signed route, as QA's probe did (PR #119, round 2). */
async function tusSignedCreate(token: string, path: string, length: number) {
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
  return { status: response.status, body: await response.text() };
}

describe("upload links, which open storage's signed resumable route (decision 116)", () => {
  // QA's probe on PR #119, round 2: a link signed with a session, or with the
  // service key as the token path's was, let a resumable upload keep about
  // 41 MB of unfinished parts that no limit counted. No link is signed now.
  it.each([
    ["A's own session", () => a.client],
    ["the service key", () => admin],
  ])("refuses to sign an upload link for the items bucket with %s, so the signed resumable route never opens", async (_who, client) => {
    const path = newPath(a);
    const signed = await once502(() => client().storage.from("items").createSignedUploadUrl(path));
    expect(signed.error).not.toBeNull();
    expect(String(signed.error?.message)).toContain("TS002");
    // Had a link been signed, this is what it would have opened: an
    // unfinished upload outside every limit.
    const started = await tusSignedCreate(signed.data?.token ?? "no-link-was-signed", path, 9 * 1024 * 1024);
    expect(started.status).not.toBe(201);
    expect(await rowExists(path)).toBe(false);
  });

  it("still lets the service key sign a link for another bucket, so the refusal above is the items bucket's own", async () => {
    const bucket = `sign-probe-${randomUUID().slice(0, 8)}`;
    expect((await admin.storage.createBucket(bucket, { public: false })).error).toBeNull();
    try {
      expect((await admin.storage.from(bucket).createSignedUploadUrl(`probe/${randomUUID()}.png`)).error).toBeNull();
    } finally {
      await admin.storage.emptyBucket(bucket);
      await admin.storage.deleteBucket(bucket);
    }
  });
});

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

  // Until USE-133 a single S3 upload with a session was taken, and counted
  // like any other. Since then items_files_no_direct_reads lets a session see
  // a row of the bucket only for the app's own operations, and an S3 upload
  // (`storage.s3.upload`) is not one of them: storage's insert returns no row,
  // so the upload is refused and nothing is stored. The multipart test above
  // shows the signing is accepted: its refusal is the database's TS002.
  it("refuses a single S3 upload with the same signing since USE-133, storing nothing", async () => {
    const before = await used(a);
    const key = newPath(a);
    const put = await s3(a, "PUT", key, {}, bytes(3000));
    expect(put.status, put.body).toBe(403);
    expect(put.body).toMatch(/row-level security/i);
    expect(put.body).not.toContain("SignatureDoesNotMatch");
    expect(await rowExists(key)).toBe(false);
    expect(await used(a)).toBe(before);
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
      once502(() => admin.storage.from("items").update(path, bytes(size), { contentType: SEALED_LABEL })).then((result) => result.error);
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
    const grown = await once502(() => admin.storage.from("items").update(path, bytes(4500), { contentType: SEALED_LABEL }));
    expect(grown.error).toBeNull();
    expect(await used(a)).toBe(max);
  });

  it("still lets the clean-up write a sealed WebP's copy that gained its padding byte, at the limit (USE-140)", async () => {
    // A WebP whose last chunk is odd and lacks its padding byte: its clean copy is one byte longer.
    const odd = webpFile(webpChunk("VP8L", WEBP_LOSSLESS_SAMPLE.subarray(20, 47)));
    const original = Uint8Array.from(odd.subarray(0, odd.length - 1));
    Buffer.from(original.buffer).writeUInt32LE(original.length - 8, 4);
    const cleaned = cleanStoredImage(original);
    if (cleaned.status !== "ok") throw new Error("the sample must clean");
    expect(cleaned.data.length).toBe(original.length + 1);

    const itemId = randomUUID();
    const path = `${a.id}/${itemId}.webp`;
    expect((await admin.storage.from("items").upload(path, await sealImage(a.id, itemId, original), { contentType: SEALED_LABEL })).error).toBeNull();
    expect((await admin.from("items").insert({ id: itemId, user_id: a.id, kind: "image", file_path: path, skip_ai: true })).error).toBeNull();
    try {
      await standAt(a, max);
      const lockToken = randomUUID();
      await sql`update public.image_cleanups set status = 'running', locked_at = now(), lock_token = ${lockToken}, attempts = attempts + 1 where item_id = ${itemId}`;
      const lines: string[] = [];
      const outcome = await cleanOne({ itemId, userId: a.id, lockToken, attempts: 1 }, { queue: createQueue(admin), log: createWorkerLogger((line) => lines.push(line)), now: Date.now }, 60_000);
      expect(outcome, lines.join("\n")).toBe("cleaned");
      expect(await used(a)).toBe(max + 1);
      const stored = Buffer.from(await (await admin.storage.from("items").download(path)).data!.arrayBuffer());
      expect(stored.length).toBe(original.length + 1 + SEALED_OVERHEAD);
      expect((await openStoredImage(a.id, itemId, stored)).equals(Buffer.from(cleaned.data))).toBe(true);
    } finally {
      await sql`delete from public.items where id = ${itemId}`;
    }
  });

  it("does not let a user replace a file: there is no update policy, whatever the space", async () => {
    const path = newPath(a);
    expect((await directUpload(a, 100, path)).error).toBeNull();
    const result = await a.client.storage.from("items").update(path, bytes(100), { contentType: SEALED_LABEL });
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

describe("the app's upload route", () => {
  it("answers A's session 429 storage_full with the limit and stores nothing, while B stores", async () => {
    await standAt(a, max - 100);
    const over = await appUpload(a, 101);
    expect(over.status).toBe(429);
    expect(over.body).toEqual({
      error: "storage_full",
      message: "There isn't enough space left in this account for this image. Delete images in Tuckaway to make room. Links and notes can still be saved.",
      limitBytes: max,
    });
    expect(await rowExists(over.path)).toBe(false);
    // An image that exactly fits once sealed is stored.
    expect((await appUpload(a, 100 - SEALED_OVERHEAD)).status).toBe(201);
    expect(await used(a)).toBe(max);
    expect((await appUpload(b, 101)).status).toBe(201);
  });

  it("counts the sealed size: an image that fits by 1 to 29 bytes is refused before storage, and one that fits sealed is stored (USE-140)", async () => {
    const n = 1000;
    // The image itself fits, with 28 bytes to spare; sealed, it is one byte over.
    await standAt(a, max - (n + SEALED_OVERHEAD - 1));
    const over = await appUpload(a, n);
    expect(over.status).toBe(429);
    expect(over.body).toMatchObject({ error: "storage_full", limitBytes: max });
    expect(await rowExists(over.path)).toBe(false);
    // One byte smaller fits exactly, sealed.
    const fits = await appUpload(a, n - 1);
    expect(fits.status).toBe(201);
    expect(await used(a)).toBe(max);
    const [row] = await sql`select (metadata->>'size')::int as size, metadata->>'mimetype' as type from storage.objects where bucket_id = 'items' and name = ${fits.path}`;
    expect(row).toEqual({ size: n - 1 + SEALED_OVERHEAD, type: SEALED_LABEL });
  });

  it("answers storage_full, not a server error, for an account already at its limit", async () => {
    await standAt(a, max);
    const response = await appUpload(a, 8);
    expect(response.status).toBe(429);
    expect(response.body.error).toBe("storage_full");
  });

  it("refuses an image over 4 MB before storing anything, by session and by token", async () => {
    const over = await appUpload(a, 4 * 1024 * 1024 + 1);
    expect(over.status).toBe(413);
    expect(over.body.error).toBe("file_too_large");
    expect(await rowExists(over.path)).toBe(false);
    expect((await appUpload(a, 4 * 1024 * 1024)).status).toBe(201);
  });

  it("takes an image of exactly 4 MB, stores it 29 bytes longer, and saves it when it is confirmed (USE-140)", async () => {
    const id = randomUUID();
    const image = pngBody(4 * 1024 * 1024);
    image.set(Buffer.from("MADE-UP-MARKER"), 100);
    const response = await withJar(a.jar, () =>
      uploadRoute(new Request(`http://localhost:3000/api/capture/upload?id=${id}`, { method: "POST", headers: { ...PAGE_HEADERS, "content-type": "image/png", "x-tuckaway-account": a.id }, body: image })),
    );
    expect(response.status).toBe(201);
    const path = `${a.id}/${id}.png`;
    const [row] = await sql`select (metadata->>'size')::int as size, metadata->>'mimetype' as type from storage.objects where bucket_id = 'items' and name = ${path}`;
    expect(row).toEqual({ size: 4 * 1024 * 1024 + SEALED_OVERHEAD, type: SEALED_LABEL });
    const stored = Buffer.from(await (await admin.storage.from("items").download(path)).data!.arrayBuffer());
    expect(stored.includes(Buffer.from("MADE-UP-MARKER"))).toBe(false);
    expect((await openStoredImage(a.id, id, stored)).equals(Buffer.from(image))).toBe(true);
    const confirmed = await withJar(a.jar, () =>
      captureRoute(
        new Request("http://localhost:3000/api/capture", {
          method: "POST",
          headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": a.id },
          body: JSON.stringify({ kind: "image", id, contentType: "image/png", skipAi: true }),
        }),
      ),
    );
    expect(confirmed.status).toBe(201);
    await sql`delete from public.items where id = ${id}`;
  });

  it("answers a real capture token the same way, storing in its own owner's folder only", async () => {
    const issued = await withJar(a.jar, () => createToken(a.id, "space"));
    if (!issued.ok) throw new Error(`issue: ${issued.error}`);
    const ask = (size: number, id: string = randomUUID()) =>
      uploadRoute(
        new Request(`http://localhost:3000/api/capture/upload?id=${id}`, {
          method: "POST",
          headers: { host: "localhost:3000", "content-type": "image/png", authorization: `Bearer ${issued.token}` },
          body: pngBody(size),
        }),
      );
    await standAt(b, max);
    const id = randomUUID();
    const first = await ask(2048, id);
    expect(first.status).toBe(201);
    expect(await rowExists(`${a.id}/${id}.png`)).toBe(true);
    expect(await rowExists(`${b.id}/${id}.png`)).toBe(false);
    await standAt(a, max - 2047);
    const response = await ask(2048);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "storage_full", limitBytes: max });
    const tooBig = await ask(4 * 1024 * 1024 + 1);
    expect(tooBig.status).toBe(413);
  });

  it("still saves a link or a note for an account whose space is full", async () => {
    await standAt(a, max);
    const response = await appUpload(a, 8);
    expect(response.status).toBe(429);
    const id = randomUUID();
    const { error } = await a.client.from("items").insert({ id, kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true });
    expect(error).toBeNull();
    await sql`delete from public.items where id = ${id}`;
  });
});
