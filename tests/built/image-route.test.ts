import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { DEFAULT_REQUEST_LIMITS, imageUnits } from "@/lib/limits/requests";
import { WEBP_SAMPLE, webpChunk, webpExtendedHeader, webpFile } from "@/lib/worker/enrichers/image-samples";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, PNG } from "../db/helpers";
import { fileKeyOf, openStoredImage, SEALED_LABEL, SEALED_OVERHEAD, sealImage, sealSmallImage } from "../db/sealed-files";
import { startBuiltApp, type BuiltApp } from "./start-app";
import { storageBytesSent } from "./storage-sent";

// The image route through the real server (USE-130, threat 208). The proxy
// sets its own policy, with a nonce, and `private, no-store` on every reply
// it handles; a handler that sets its own header is meant to keep it. Only
// the built app combines the two, so this is where a picture's reply is
// checked: it must carry the route's sandboxing policy and its day of
// private caching, not the page policy and no-store. And a picture's reply
// marks the browser, which the sign-in pages then empty of the site's cache
// in the background; no page or action reply asks for that (USE-173).
//
// Since USE-140 a picture is stored sealed with its account's key, and the
// route opens it before it sends a byte. The server here runs with the run's
// own made-up main key, so the account keys planted for these accounts open
// there; the uploads below go through the same server.
// Needs `pnpm build` (against the local stack) and the local Supabase stack.
//
// Since USE-183 a picture is counted before storage is asked for it, so a
// refused read costs storage nothing: measured here on the storage
// container's own counter (./storage-sent.ts).

const local = inject("supabase");
let BASE: string;
let app: BuiltApp;
const IMAGE_POLICY = "default-src 'none'; img-src 'self'; sandbox";
/** The image limit the server runs with, named so a test can stand an account just under it. */
const IMAGE_LIMIT = DEFAULT_REQUEST_LIMITS.image;

type Reply = { status: number; headers: Map<string, string[]>; body: Buffer };

/** One request, no redirects followed, every header line kept so a repeat is seen. */
function send(pathname: string, options: { method?: string; cookie?: string; headers?: Record<string, string>; body?: Buffer } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.cookie) headers.cookie = options.cookie;
    if (options.body) headers["content-length"] = String(options.body.byteLength);
    const base = new URL(BASE);
    const req = request({ host: base.hostname, port: base.port, path: pathname, method: options.method ?? "GET", headers }, (res) => {
      const lines = new Map<string, string[]>();
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        const name = res.rawHeaders[i].toLowerCase();
        lines.set(name, [...(lines.get(name) ?? []), res.rawHeaders[i + 1]]);
      }
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: lines, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

const one = (reply: Reply, name: string) => {
  const values = reply.headers.get(name) ?? [];
  expect(values, name).toHaveLength(1);
  return values[0];
};

let owner: SessionUser;
let other: SessionUser;

beforeAll(async () => {
  app = await startBuiltApp({
    CONTENT_KEY: process.env.CONTENT_KEY!,
    CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!,
    SUPABASE_SECRET_KEY: local.serviceRoleKey,
    REQUEST_LIMIT_IMAGE: `${IMAGE_LIMIT.perMinute}/${IMAGE_LIMIT.perDay}`,
  });
  BASE = app.base;
  owner = await signIn(await createUserWithData("built-picture-owner"), { secure: true });
  other = await signIn(await createUserWithData("built-picture-other"), { secure: true });
  await parkQueuedJobs(owner, other);
  // The owner's picture as the app stores it since USE-140: sealed for its item.
  const sealed = await admin.storage.from("items").update(owner.filePath, await sealImage(owner.id, owner.imageItemId, PNG), { contentType: SEALED_LABEL });
  if (sealed.error) throw new Error(`seal: ${sealed.error.message}`);
  // The other account has a key too; its own picture is replaced by plain bytes
  // under the sealed label, the one way left round the app (threat 217).
  await fileKeyOf(other.id);
  const plain = await admin.storage.from("items").update(other.filePath, PNG, { contentType: SEALED_LABEL });
  if (plain.error) throw new Error(`plain: ${plain.error.message}`);
}, 60_000);

afterAll(async () => {
  await deleteUser(owner);
  await deleteUser(other);
  await app?.stop();
});

const AS_IMAGE = { "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" };

describe("GET /api/items/[id]/image on the built app", () => {
  it("sends the owner's picture with its own headers, each once: the sandboxing policy, a day of private caching, nosniff and same-origin CORP", async () => {
    const reply = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    expect(reply.status).toBe(200);
    expect(reply.body.equals(PNG)).toBe(true);
    expect(one(reply, "content-type")).toBe("image/png");
    expect(one(reply, "content-security-policy")).toBe(IMAGE_POLICY);
    expect(one(reply, "cache-control")).toBe("private, max-age=86400");
    expect(one(reply, "x-content-type-options")).toBe("nosniff");
    expect(one(reply, "cross-origin-resource-policy")).toBe("same-origin");
    expect(one(reply, "etag")).toMatch(/^"[^"]+"$/);
    // The opened picture, never the sealed file: 29 bytes shorter than what storage holds.
    expect(reply.body.byteLength).toBe(PNG.byteLength);
    // The framing rule from next.config.ts is still there.
    expect(one(reply, "x-frame-options")).toBe("DENY");
  });

  it("answers the browser's copy 304, with the same caching and policy and no body", async () => {
    const first = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    const etag = one(first, "etag");
    const again = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: { ...AS_IMAGE, "if-none-match": etag } });
    expect(again.status).toBe(304);
    expect(again.body.byteLength).toBe(0);
    expect(one(again, "etag")).toBe(etag);
    expect(one(again, "cache-control")).toBe("private, max-age=86400");
    expect(one(again, "content-security-policy")).toBe(IMAGE_POLICY);
  });

  it("answers the other account, and a signed-out visitor, with JSON that is never cached and no bytes", async () => {
    for (const [cookie, status] of [
      [cookieHeader(other.jar), 404],
      [undefined, 401],
    ] as const) {
      const reply = await send(`/api/items/${owner.imageItemId}/image`, { cookie, headers: AS_IMAGE });
      expect(reply.status).toBe(status);
      expect(one(reply, "content-type")).toMatch(/^application\/json/);
      expect(one(reply, "cache-control")).toBe("private, no-store");
      expect(reply.body.includes(PNG)).toBe(false);
    }
  });

  it("answers HEAD 405, signed in, so no file is read to send none of it; and signed out, the proxy's 401", async () => {
    const signedIn = await send(`/api/items/${owner.imageItemId}/image`, { method: "HEAD", cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    expect(signedIn.status).toBe(405);
    expect(one(signedIn, "allow")).toBe("GET");
    expect((await send(`/api/items/${owner.imageItemId}/image`, { method: "HEAD" })).status).toBe(401);
  });

  // USE-166 (threat 240): a 304 costs the image allowance nothing, a picture
  // its units, and at the allowance the built route answers 429 data_budget
  // with the time and no bytes, while the other account is served.
  it("counts a picture against the image allowance and a 304 not at all, and refuses at the allowance with no bytes", async () => {
    const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
    try {
      const sent = async () => (await sql`select month_units::int as units from private.request_counts where user_id = ${owner.id} and kind = 'image'`)[0]?.units ?? 0;
      const before = await sent();
      const first = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
      expect(first.status).toBe(200);
      expect(await sent()).toBe(before + 1);
      const again = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: { ...AS_IMAGE, "if-none-match": one(first, "etag") } });
      expect(again.status).toBe(304);
      expect(await sent()).toBe(before + 1);

      await sql`update private.request_counts set month_read_bytes = (select account_budget_mb::bigint * 1000000 from private.capacity) where user_id = ${owner.id} and kind = 'image'`;
      const refused = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
      expect(refused.status).toBe(429);
      expect(one(refused, "content-type")).toMatch(/^application\/json/);
      expect(one(refused, "cache-control")).toBe("private, no-store");
      expect(Number(one(refused, "retry-after"))).toBeGreaterThan(0);
      expect(refused.body.includes(PNG)).toBe(false);
      expect(JSON.parse(refused.body.toString())).toMatchObject({ error: "data_budget", resetsAt: expect.any(String) });

      // The other account's own request is answered as before (its picture is plain bytes, so 404 unreadable): not the allowance.
      const others = await send(`/api/items/${other.imageItemId}/image`, { cookie: cookieHeader(other.jar), headers: AS_IMAGE });
      expect(others.status).toBe(404);
    } finally {
      await sql`update private.request_counts set month_read_bytes = 0 where user_id = ${owner.id} and kind = 'image'`;
      await sql.end();
    }
  });

  it("refuses a request made for a page", async () => {
    const reply = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "document" } });
    expect(reply.status).toBe(403);
    expect(reply.body.includes(PNG)).toBe(false);
  });
});

// USE-115 (decisions 165 and 166, threats 250 and 251): the home list and
// search ask only for an item's small copy, at `?size=small`. It is served
// with the picture's own headers, counts its stored length, and is never
// swapped for the original.
describe("GET /api/items/[id]/image?size=small on the built app (USE-115)", () => {
  const SMALL_MAX = 61_440;
  const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
  afterAll(() => sql.end());

  /** A WebP of exactly `size` bytes, its picture the sample's, with a chunk of padding no reader shows. */
  function webpOf(size: number): Buffer {
    const plain = webpFile(webpExtendedHeader(0, 16, 8), WEBP_SAMPLE.subarray(12));
    const padded = Buffer.from(webpFile(webpExtendedHeader(0, 16, 8), WEBP_SAMPLE.subarray(12), webpChunk("PADD", new Uint8Array(size - plain.length - 8))));
    expect(padded.length).toBe(size);
    return padded;
  }

  /** An image item of the owner's with its original stored sealed and a small copy of `bytes` stored and attached, as the endpoint leaves one. */
  async function withSmallCopy(bytes: Uint8Array): Promise<{ id: string; stored: number }> {
    const id = randomUUID();
    const original = `${owner.id}/${id}.png`;
    expect((await admin.storage.from("items").upload(original, await sealImage(owner.id, id, PNG), { contentType: SEALED_LABEL })).error).toBeNull();
    expect((await admin.from("items").insert({ id, user_id: owner.id, kind: "image", status: "ready", file_path: original, skip_ai: true })).error).toBeNull();
    const sealed = await sealSmallImage(owner.id, id, bytes);
    expect((await admin.storage.from("items").upload(`${owner.id}/${id}.small.webp`, sealed, { contentType: SEALED_LABEL })).error).toBeNull();
    expect((await owner.client.rpc("attach_small_image", { p_item_id: id, p_extension: "webp" })).data).toBe("attached");
    return { id, stored: sealed.length };
  }

  const used = async () => (await owner.client.rpc("data_budget_for_me")).data[0].used_bytes as number;
  const sentBytes = async () => Number((await sql`select coalesce(month_sent_bytes, 0)::text as n from private.request_counts where user_id = ${owner.id} and kind = 'image'`)[0]?.n ?? 0);

  it("sends the small copy with the picture's headers, each once, and the cache marker; a 304 is free", async () => {
    const { id, stored } = await withSmallCopy(WEBP_SAMPLE);
    const before = await used();
    const reply = await send(`/api/items/${id}/image?size=small`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    expect(reply.status).toBe(200);
    expect(reply.body.equals(Buffer.from(WEBP_SAMPLE))).toBe(true);
    expect(one(reply, "content-type")).toBe("image/webp");
    expect(one(reply, "content-security-policy")).toBe(IMAGE_POLICY);
    expect(one(reply, "cache-control")).toBe("private, max-age=86400");
    expect(one(reply, "x-content-type-options")).toBe("nosniff");
    expect(one(reply, "cross-origin-resource-policy")).toBe("same-origin");
    const etag = one(reply, "etag");
    expect(etag).toMatch(/^"[^"]+"$/);
    expect((reply.headers.get("set-cookie") ?? []).filter((line) => line.startsWith("__Host-tuckaway-pictures-cached=1"))).toHaveLength(1);
    // Its stored length in the allowance, not a unit of 262,144 bytes (decision 166).
    expect(await used()).toBe(before + stored);

    const again = await send(`/api/items/${id}/image?size=small`, { cookie: cookieHeader(owner.jar), headers: { ...AS_IMAGE, "if-none-match": etag } });
    expect(again.status).toBe(304);
    expect(again.body.byteLength).toBe(0);
    expect(one(again, "etag")).toBe(etag);
    expect(one(again, "content-security-policy")).toBe(IMAGE_POLICY);
    expect(await used()).toBe(before + stored);
  });

  it("answers any other query 400, as JSON that is never cached, with no bytes", async () => {
    const { id } = await withSmallCopy(WEBP_SAMPLE);
    for (const query of ["?size=Small", "?size=small&x=1", "?size=small&size=small", "?size=large", "?x=1", "?size="]) {
      const reply = await send(`/api/items/${id}/image${query}`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
      expect(reply.status, query).toBe(400);
      expect(one(reply, "content-type")).toMatch(/^application\/json/);
      expect(one(reply, "cache-control")).toBe("private, no-store");
      expect(JSON.parse(reply.body.toString()).error).toBe("unknown_parameter");
    }
  });

  it("answers 404 for a picture with no small copy, sending none of the original, which its own address still serves", async () => {
    const before = await sentBytes();
    const reply = await send(`/api/items/${owner.imageItemId}/image?size=small`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    expect(reply.status).toBe(404);
    expect(one(reply, "content-type")).toMatch(/^application\/json/);
    expect(one(reply, "cache-control")).toBe("private, no-store");
    expect(JSON.parse(reply.body.toString()).error).toBe("not_found");
    expect(reply.body.includes(PNG.subarray(0, 8))).toBe(false);
    expect(await sentBytes()).toBe(before);
    expect((await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE })).status).toBe(200);
  });

  it("answers another account 404 for the owner's small copy, with no bytes", async () => {
    const { id } = await withSmallCopy(WEBP_SAMPLE);
    const reply = await send(`/api/items/${id}/image?size=small`, { cookie: cookieHeader(other.jar), headers: AS_IMAGE });
    expect(reply.status).toBe(404);
    expect(reply.body.includes(Buffer.from(WEBP_SAMPLE.subarray(12, 40)))).toBe(false);
  });

  it("answers 500 for a stored small copy over the limit, sending and counting nothing", async () => {
    const { id } = await withSmallCopy(WEBP_SAMPLE);
    // Larger than the endpoint ever stores, put there round the app with the service key.
    // (A chunk's size is even, so the smallest file over the limit here is 2 bytes over.)
    const big = webpOf(SMALL_MAX + 2);
    expect((await admin.storage.from("items").update(`${owner.id}/${id}.small.webp`, await sealSmallImage(owner.id, id, big), { contentType: SEALED_LABEL })).error).toBeNull();
    const before = await sentBytes();
    const reply = await send(`/api/items/${id}/image?size=small`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    expect(reply.status).toBe(500);
    expect(one(reply, "content-type")).toMatch(/^application\/json/);
    expect(reply.body.includes(big.subarray(0, 12))).toBe(false);
    expect(await sentBytes()).toBe(before);
  });

  // "30 images under 2 MB" (USE-115): it holds by construction, as the
  // endpoint stores no copy over 61,440 bytes and the route sends none.
  it("sends 30 small copies at the limit in at most 1,843,200 bytes of pictures, under 2,000,000 with every header", async () => {
    const copies = await Promise.all(Array.from({ length: 30 }, () => withSmallCopy(webpOf(SMALL_MAX))));
    let pictures = 0;
    let whole = 0;
    for (const { id } of copies) {
      const reply = await send(`/api/items/${id}/image?size=small`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
      expect(reply.status).toBe(200);
      pictures += reply.body.byteLength;
      // HTTP/1.1 as sent here, uncompressed: the status line and each header line.
      whole += reply.body.byteLength + 17 + [...reply.headers].reduce((sum, [name, values]) => sum + values.reduce((line, value) => line + name.length + value.length + 4, 0), 0) + 2;
    }
    expect(pictures).toBe(30 * SMALL_MAX);
    expect(pictures).toBeLessThanOrEqual(1_843_200);
    expect(whole).toBeLessThan(2_000_000);
  });
});

// USE-183, threat 258. Before USE-183 the rest of a picture's units were
// counted once storage had started to send it, so a read the rate refused
// still took part of the file out of storage: QA measured 576 to 1,105 KiB
// for each such read, for pictures of 1 to 10 MiB (799 KiB for 4 MiB). The
// counter is the storage container's own: every byte storage sends the app
// crosses it.
describe("what storage sends the app (USE-183, threat 258)", () => {
  const FOUR_MIB = 4 * 1024 * 1024;
  const itemId = randomUUID();
  let filePath: string;
  let sql: postgres.Sql;
  const ask = () => send(`/api/items/${itemId}/image`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
  /** The owner's image count for today at `day`, with a new minute. */
  const standAt = (day: number) => sql`
    insert into private.request_counts as c (user_id, kind, minute_start, minute_count, day, day_count)
    values (${owner.id}, 'image', now(), 0, (now() at time zone 'utc')::date, ${day})
    on conflict (user_id, kind) do update set minute_start = excluded.minute_start, minute_count = 0, day = excluded.day, day_count = excluded.day_count`;

  beforeAll(async () => {
    sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
    const bytes = Buffer.alloc(FOUR_MIB);
    PNG.copy(bytes);
    filePath = `${owner.id}/${itemId}.png`;
    const upload = await admin.storage.from("items").upload(filePath, await sealImage(owner.id, itemId, bytes), { contentType: SEALED_LABEL });
    if (upload.error) throw new Error(`plant: ${upload.error.message}`);
    const item = await admin.from("items").insert({ id: itemId, user_id: owner.id, kind: "image", status: "ready", file_path: filePath, skip_ai: true });
    if (item.error) throw new Error(`plant: ${item.error.message}`);
  });

  afterAll(async () => {
    await admin.from("items").delete().eq("id", itemId);
    await admin.storage.from("items").remove([filePath]);
    await sql.end();
  });

  // Each records what it measured, for the pull request and QA (`--reporter=verbose` shows it).
  it("sends none of a picture whose own count is refused: ten refusals of a 4 MiB picture, under 512 KiB from storage in all", async ({ annotate }) => {
    // The first count's unit is let in; the file's other units then pass the day's limit.
    const rest = imageUnits(FOUR_MIB + SEALED_OVERHEAD) - 1;
    expect(IMAGE_LIMIT.perDay - 2 + 1 + rest).toBeGreaterThan(IMAGE_LIMIT.perDay);
    const before = storageBytesSent();
    for (let round = 0; round < 10; round++) {
      await standAt(IMAGE_LIMIT.perDay - 2);
      const reply = await ask();
      expect(reply.status, `round ${round}`).toBe(429);
      expect(JSON.parse(reply.body.toString())).toMatchObject({ error: "slow_down" });
    }
    const grown = storageBytesSent() - before;
    await annotate(`storage sent ${grown} bytes for ten refused reads`, "storage-bytes");
    expect(grown, `storage sent ${grown} bytes for ten refused reads`).toBeLessThan(512 * 1024);
  });

  it("sends the picture once, and no more, for a read that is let in", async ({ annotate }) => {
    await standAt(0);
    const before = storageBytesSent();
    const reply = await ask();
    expect(reply.status).toBe(200);
    expect(reply.body.byteLength).toBe(FOUR_MIB);
    const grown = storageBytesSent() - before;
    await annotate(`storage sent ${grown} bytes for one read of a file of ${FOUR_MIB + SEALED_OVERHEAD}`, "storage-bytes");
    expect(grown, `storage sent ${grown} bytes for one read of a file of ${FOUR_MIB + SEALED_OVERHEAD}`).toBeGreaterThanOrEqual(FOUR_MIB);
    expect(grown, `storage sent ${grown} bytes for one read of a file of ${FOUR_MIB + SEALED_OVERHEAD}`).toBeLessThan(FOUR_MIB + 512 * 1024);
  });
});

describe("sealed pictures on the built app (USE-140)", () => {
  const asPage = (user: SessionUser) => ({ cookie: cookieHeader(user.jar), origin: BASE, "sec-fetch-site": "same-origin", "x-tuckaway-account": user.id });

  it("stores an upload sealed, labelled as sealed, and the route then sends the picture byte for byte", async () => {
    const id = randomUUID();
    const marked = Buffer.concat([PNG, Buffer.from("MADE-UP-MARKER")]);
    const uploaded = await send(`/api/capture/upload?id=${id}`, { method: "POST", body: marked, headers: { ...asPage(owner), "content-type": "image/png" } });
    expect(uploaded.status).toBe(201);
    const path = `${owner.id}/${id}.png`;
    const stored = Buffer.from(await (await admin.storage.from("items").download(path)).data!.arrayBuffer());
    expect(stored.length).toBe(marked.length + SEALED_OVERHEAD);
    expect(stored.includes(Buffer.from("MADE-UP-MARKER"))).toBe(false);
    expect((await openStoredImage(owner.id, id, stored)).equals(marked)).toBe(true);
    expect((await admin.storage.from("items").info(path)).data?.contentType).toBe(SEALED_LABEL);

    const confirmed = await send("/api/capture", {
      method: "POST",
      body: Buffer.from(JSON.stringify({ kind: "image", id, contentType: "image/png", skipAi: true })),
      headers: { ...asPage(owner), "content-type": "application/json" },
    });
    expect(confirmed.status).toBe(201);
    const reply = await send(`/api/items/${id}/image`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    expect(reply.status).toBe(200);
    expect(one(reply, "content-type")).toBe("image/png");
    expect(reply.body.equals(marked)).toBe(true);
  });

  it("refuses an upload whose bytes are not the image it was sent as, with 415, and stores nothing", async () => {
    const id = randomUUID();
    const page = Buffer.from("<!doctype html><script>alert(1)</script>");
    const refused = await send(`/api/capture/upload?id=${id}`, { method: "POST", body: page, headers: { ...asPage(owner), "content-type": "image/png" } });
    expect(refused.status).toBe(415);
    expect(JSON.parse(refused.body.toString()).error).toBe("unsupported_file_type");
    expect((await admin.storage.from("items").info(`${owner.id}/${id}.png`)).error).not.toBeNull();
  });

  it("answers a picture stored plain under the sealed label, round the app, 404 unreadable as JSON that is never cached, with no bytes", async () => {
    const reply = await send(`/api/items/${other.imageItemId}/image`, { cookie: cookieHeader(other.jar), headers: AS_IMAGE });
    expect(reply.status).toBe(404);
    expect(one(reply, "content-type")).toMatch(/^application\/json/);
    expect(one(reply, "cache-control")).toBe("private, no-store");
    expect(JSON.parse(reply.body.toString())).toEqual({ error: "unreadable", message: "This image can't be read." });
    expect(reply.body.includes(PNG.subarray(0, 8))).toBe(false);
    // The content line goes to stdout, which start-app.ts does not keep; its
    // shape is tested in src/lib/items/image-handler.test.ts. The server's
    // error output holds no error from opening.
    expect(readFileSync(app.log, "utf8")).not.toMatch(/SealedValueError|EnvelopeError|sealed (content|value)/);
  });
});

// USE-173, threats 208 and 244. Chrome holds a reply that asks it to empty
// the cache until the clear is done, about 30 seconds in a long-used profile,
// so only the sign-in pages' background POST to the clear endpoint gets one.
// Next.js renders a server action's redirect by asking for the target page and
// copies that reply's headers onto the action's, so the action replies are
// checked here, on the real server, as well as the pages.
describe("the browser's cache of pictures (threats 208 and 244)", () => {
  const MARKER = "__Host-tuckaway-pictures-cached";
  const setCookies = (reply: Reply) => reply.headers.get("set-cookie") ?? [];
  const asPageFor = (cookie?: string) => ({ origin: BASE, "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) });

  type ServerFunction = { exportedName?: string };
  const manifest = JSON.parse(readFileSync(path.join(process.cwd(), ".next/server/server-reference-manifest.json"), "utf8")) as { node?: Record<string, ServerFunction> };
  const idOf = (name: string) => {
    const id = Object.entries(manifest.node ?? {}).find(([, entry]) => entry.exportedName === name)?.[0];
    expect(id, name).toBeDefined();
    return id!;
  };

  /** A server function called as the page calls it: its id in `Next-Action`, its arguments encoded as React encodes them. */
  function act(pathname: string, name: string, body: string | FormData, cookie: string) {
    return fetch(`${BASE}${pathname}`, {
      method: "POST",
      redirect: "manual",
      headers: { "next-action": idOf(name), accept: "text/x-component", origin: BASE, cookie },
      body,
    });
  }

  it("marks the browser on a picture's reply, __Host-, Secure, for 400 days on the whole site", async () => {
    const reply = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    expect(reply.status).toBe(200);
    const lines = setCookies(reply).filter((line) => line.startsWith(`${MARKER}=`));
    expect(lines).toHaveLength(1);
    const [pair, ...attributes] = lines[0].split(/;\s*/);
    expect(pair).toBe(`${MARKER}=1`);
    expect(attributes.map((part) => part.toLowerCase())).toEqual(expect.arrayContaining(["path=/", "max-age=34560000", "secure", "samesite=lax"]));
    expect(reply.headers.get("clear-site-data")).toBeUndefined();
  });

  it("does not mark a signed-out visitor's refused request", async () => {
    const reply = await send(`/api/items/${owner.imageItemId}/image`, { headers: AS_IMAGE });
    expect(reply.status).toBe(401);
    expect(setCookies(reply).filter((line) => line.includes("pictures-cached"))).toEqual([]);
  });

  it("does not ask on the signed-out sign-in pages, which are answered at once", async () => {
    for (const pathname of ["/sign-in", "/sign-in?signed_out=everywhere", "/sign-in?again=1", "/sign-in/create"]) {
      const reply = await send(pathname, { cookie: `${MARKER}=1` });
      expect(reply.status, pathname).toBe(200);
      expect(reply.headers.get("clear-site-data"), pathname).toBeUndefined();
    }
  });

  it("asks on the clear endpoint, for a POST from the app's own page with the marker", async () => {
    const reply = await send("/api/session/clear-cache", { method: "POST", headers: asPageFor(`${MARKER}=1`) });
    expect(reply.status).toBe(204);
    expect(one(reply, "clear-site-data")).toBe('"cache"');
    expect(one(reply, "cache-control")).toBe("private, no-store");
  });

  it("does not ask on the clear endpoint without the marker, from another site, or for a GET", async () => {
    const none = await send("/api/session/clear-cache", { method: "POST", headers: asPageFor() });
    expect(none.status).toBe(204);
    const crossSite = await send("/api/session/clear-cache", { method: "POST", headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site", cookie: `${MARKER}=1` } });
    expect(crossSite.status).toBe(403);
    const get = await send("/api/session/clear-cache", { headers: asPageFor(`${MARKER}=1`) });
    expect(get.status).toBe(405);
    for (const reply of [none, crossSite, get]) expect(reply.headers.get("clear-site-data")).toBeUndefined();
  });

  it("does not ask on the reply to the email-code check, which signs in", async () => {
    const email = (await admin.auth.admin.getUserById(owner.id)).data.user!.email!;
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const form = new FormData();
    form.append("_1_email", email);
    form.append("_1_code", link.data.properties!.email_otp);
    form.append("_1_next", "/");
    form.append("0", JSON.stringify([null, "$K1"]));
    const reply = await act("/sign-in", "verifyCode", form, `${MARKER}=1`);
    // Signed in, and sent home by the action's redirect.
    expect(reply.headers.get("x-action-redirect")).toMatch(/^\/;/);
    expect(reply.headers.getSetCookie().some((line) => line.startsWith("__Host-tuckaway-auth-token"))).toBe(true);
    expect(reply.headers.get("clear-site-data")).toBeNull();
  });

  it("does not ask on the replies to Sign out and Sign in again, which land signed out on sign-in", async () => {
    // Sessions of their own, so the owner's stays for the other tests.
    const leaving = await signIn(owner, { secure: true });
    // Sign out is a plain form post to its route (USE-162).
    const out = await send("/api/sign-out", { method: "POST", headers: asPageFor(`${cookieHeader(leaving.jar)}; ${MARKER}=1`) });
    expect(out.status).toBe(303);
    expect(one(out, "location")).toBe("/sign-in");
    expect(out.headers.get("clear-site-data")).toBeUndefined();

    const again = await signIn(owner, { secure: true });
    const form = new FormData();
    form.append("_1_next", "/");
    form.append("0", JSON.stringify(["$K1"]));
    const reply = await act("/delete-account", "signInAgain", form, `${cookieHeader(again.jar)}; ${MARKER}=1`);
    expect(reply.headers.get("x-action-redirect")).toMatch(/^\/sign-in\?again=1;/);
    expect(reply.headers.get("clear-site-data")).toBeNull();
  });
});
