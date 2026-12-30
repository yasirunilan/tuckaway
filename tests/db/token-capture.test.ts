import { createHash, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { cookieOptions } from "@/lib/supabase/cookie-options";
import { JPEG_SAMPLE, WEBP_LOSSLESS_SAMPLE } from "@/lib/worker/enrichers/image-samples";

import { claimsFor, madeUpToken, sessionCookieLine, storedSession } from "../made-up-signing-keys";

import { cookieHeader, PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { differentImages, expectOneStored, holdUploads, mixedImages } from "./held-uploads";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, PNG, type TestUser } from "./helpers";
import { openedItemRow } from "./opened";
import { SEALED_SHAPE, tokenSaveArgs } from "./queue-helpers";
import { openStoredImage, SEALED_LABEL } from "./sealed-files";

// Saving with a capture token: the real route handlers, behind the real
// proxy, against the local database and storage. A token request carries an
// `Authorization` header and nothing else: no cookie and no Origin, as a
// device sends it. Issuing and revoking are in `tokens.test.ts`.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
// The read routes wait for a request scope with `connection()`. A handler
// called from a test has none; `home.test.ts` stands in for it the same way.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const { proxy } = await import("@/proxy");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { handleUpload } = await import("@/lib/capture/handlers");
const { captureDeps } = await import("@/lib/capture/deps");
const { createToken, revokeToken } = await import("@/lib/tokens/manage");
const { generateToken } = await import("@/lib/tokens/format");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const ROUTES = { "/api/capture": captureRoute, "/api/capture/upload": uploadRoute } as const;
const UNAUTHORIZED = '401 {"error":"unauthorized","message":"Sign in first."}';
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** A real image of each type the upload takes. */
const IMAGES: Readonly<Record<string, Uint8Array>> = { "image/png": PNG, "image/jpeg": JPEG_SAMPLE, "image/webp": WEBP_LOSSLESS_SAMPLE };

type Issued = { id: string; token: string };

// User A holds the token in the cross-account tests. User B is the victim.
let a: SessionUser;
let b: SessionUser;
let tokenA: Issued;
let tokenB: Issued;
let logged: string[];
let spies: ReturnType<typeof vi.spyOn>[];

async function issue(user: SessionUser, label = "phone"): Promise<Issued> {
  const result = await withJar(user.jar, () => createToken(user.id, label));
  if (!result.ok) throw new Error(`issue: ${result.error}`);
  return result;
}

async function revoke(user: SessionUser, id: string) {
  const result = await withJar(user.jar, () => revokeToken(user.id, id));
  if (!result.ok) throw new Error(`revoke: ${result.error}`);
}

type SendOptions = {
  /** Sent as `Authorization: Bearer <token>`. */
  token?: string;
  /** A browser session sent along: its cookies and the app's own Origin. */
  session?: SessionUser;
  headers?: Record<string, string | null>;
  skipProxy?: boolean;
  /** Called in place of the route handler, behind the same proxy. */
  via?: (request: NextRequest) => Promise<Response>;
};

/** One request the way the app receives it: through the proxy, then the route handler. */
async function send(routePath: keyof typeof ROUTES, body: unknown, options: SendOptions & { query?: string; raw?: BodyInit } = {}): Promise<Response> {
  const headers = new Headers({ host: HOST, "content-type": "application/json" });
  if (options.token !== undefined) headers.set("authorization", `Bearer ${options.token}`);
  if (options.session) {
    headers.set("cookie", cookieHeader(options.session.jar));
    headers.set("origin", SITE);
  }
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const request = new NextRequest(`${SITE}${routePath}${options.query ?? ""}`, { method: "POST", headers, body: options.raw ?? JSON.stringify(body) });

  if (!options.skipProxy) {
    const gate = await proxy(request);
    if (gate.headers.get("x-middleware-next") !== "1") return gate;
  }
  return withJar(options.session?.jar, () => (options.via ?? ROUTES[routePath])(request));
}

const capture = (body: unknown, options?: SendOptions) => send("/api/capture", body, options);
/**
 * An image's upload to the app (USE-101), described as `{ contentType, size,
 * id, ... }`: the id and any other field go in the address, the type is the
 * header, and the body is the image (PNG when `size` is its length, else
 * `size` bytes). Since USE-101 the app stores the bytes itself and hands out
 * no upload link.
 */
const reserve = (description: Record<string, unknown>, options: SendOptions = {}) => {
  const { contentType, size, ...rest } = description;
  const query = new URLSearchParams(Object.entries(rest).map(([name, value]) => [name, String(value)])).toString();
  // The PNG itself, or that many bytes that start as a PNG does: the upload checks the signature (USE-140).
  const bytes = size === PNG.byteLength ? PNG : typeof size === "number" && size > 0 ? Buffer.concat([PNG.subarray(0, Math.min(8, size)), Buffer.alloc(Math.max(0, size - 8))]) : new Uint8Array(0);
  return send("/api/capture/upload", null, {
    ...options,
    query: query ? `?${query}` : "",
    raw: bytes as BodyInit,
    headers: { "content-type": String(contentType), ...options.headers },
  });
};
/** One image to the upload route at `id`, as a phone sends it with `token`. */
const sendImage = (token: string, id: string, contentType: string, bytes: Uint8Array, via?: SendOptions["via"]) =>
  send("/api/capture/upload", null, { token, query: `?id=${id}`, raw: bytes as BodyInit, headers: { "content-type": contentType }, via });
const show = async (response: Response) => `${response.status} ${await response.text()}`;

type ItemRow = {
  id: string;
  user_id: string;
  kind: string;
  status: string;
  source_url: string | null;
  file_path: string | null;
  user_note: string | null;
  skip_ai: boolean;
  capture_token_id: string | null;
};
// Sealed only since USE-143; read back opened, under the readable names.
const ITEM_COLUMNS = "id, user_id, kind, status, source_url_sealed, file_path, user_note_sealed, skip_ai, capture_token_id";

/** A row as stored: its link and note sealed. */
type StoredRow = Omit<ItemRow, "source_url" | "user_note"> & { source_url_sealed: string | null; user_note_sealed: string | null };

/** A stored row with its link and note opened; null where none is stored. */
async function openRow(row: StoredRow): Promise<ItemRow> {
  // The sealed columns come back opened under the readable names, and gone.
  const opened = (await openedItemRow(row)) as unknown as ItemRow;
  return { ...opened, source_url: opened.source_url ?? null, user_note: opened.user_note ?? null };
}

/** The items a test added, opened: everything except the two each user starts with. */
async function added(user: TestUser): Promise<ItemRow[]> {
  const { data, error } = await admin.from("items").select(ITEM_COLUMNS).eq("user_id", user.id).order("created_at");
  if (error) throw new Error(`items: ${error.message}`);
  return Promise.all((data as StoredRow[]).filter((item) => item.id !== user.itemId && item.id !== user.imageItemId).map(openRow));
}

async function itemById(id: string): Promise<ItemRow | null> {
  const { data, error } = await admin.from("items").select(ITEM_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(`item: ${error.message}`);
  return data && openRow(data as StoredRow);
}

async function jobsFor(itemId: string): Promise<{ status: string; kind: string; user_id: string }[]> {
  const { data, error } = await admin.from("jobs").select("status, kind, user_id").eq("item_id", itemId);
  if (error) throw new Error(`jobs: ${error.message}`);
  return data;
}

async function capturesToday(user: TestUser): Promise<number> {
  const { data, error } = await admin.from("usage").select("captures").eq("user_id", user.id);
  if (error) throw new Error(`usage: ${error.message}`);
  return data.reduce((sum, row) => sum + row.captures, 0);
}

async function filesOf(user: TestUser): Promise<string[]> {
  const { data, error } = await admin.storage.from("items").list(user.id, { limit: 1000 });
  if (error) throw new Error(`files: ${error.message}`);
  return data.map((file) => `${user.id}/${file.name}`).sort();
}

async function lastUsed(tokenId: string): Promise<string | null> {
  const { data, error } = await admin.from("capture_tokens").select("last_used_at").eq("id", tokenId).single();
  if (error) throw new Error(`token: ${error.message}`);
  return data.last_used_at;
}

/** Everything a user owns, as text, to prove that nothing of theirs changed. */
async function snapshot(user: TestUser): Promise<string> {
  const tables: Record<string, unknown> = { files: await filesOf(user) };
  for (const table of ["items", "item_content", "item_embeddings", "jobs", "usage", "capture_tokens"] as const) {
    const order = table === "usage" ? "day" : table === "item_content" || table === "item_embeddings" ? "item_id" : "id";
    const { data, error } = await admin.from(table).select("*").eq("user_id", user.id).order(order);
    if (error) throw new Error(`snapshot ${table}: ${error.message}`);
    tables[table] = data;
  }
  return JSON.stringify(tables);
}


async function cleanUp(user: SessionUser | undefined) {
  if (!user) return;
  // Deleting an item removes its job with it, so no queued work is left behind.
  const stray = (await added(user)).map((item) => item.id);
  if (stray.length > 0) await admin.from("items").delete().in("id", stray).eq("user_id", user.id);
  const files = (await filesOf(user)).filter((file) => file !== user.filePath);
  if (files.length > 0) await admin.storage.from("items").remove(files);
  // Tokens a test made for itself. The two shared ones are made again if a test revoked them.
  await admin.from("capture_tokens").delete().eq("user_id", user.id).not("id", "in", `(${[user.tokenId, tokenA?.id, tokenB?.id].filter(Boolean).join(",")})`);
}

beforeAll(async () => {
  const [alice, bob] = await Promise.all([createUserWithData("token-alice"), createUserWithData("token-bob")]);
  await parkQueuedJobs(alice, bob);
  [a, b] = await Promise.all([signIn(alice), signIn(bob)]);
  [tokenA, tokenB] = await Promise.all([issue(a, "alice's phone"), issue(b, "bob's phone")]);
});

beforeEach(() => {
  logged = [];
  spies = (["log", "error", "warn", "info", "debug"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => void logged.push(parts.map(String).join(" "))),
  );
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  delete process.env.CAPTURE_TOKEN_DAILY_CAP;
  await Promise.all([cleanUp(a), cleanUp(b)]);
  // Every test starts under the default ceiling, 50 a day since USE-117, with
  // none of it used: together the tests make more captures than that.
  await sql`update public.usage set captures = 0 where user_id in (${a.id}, ${b.id})`;
});

afterAll(async () => {
  await Promise.all([cleanUp(a), cleanUp(b)]);
  // The seeded items still have queued jobs; deleting the users removes them, and the tokens.
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

describe("saving with a token", () => {
  it("saves a link for the token's owner, pending, with one queued job and one counted capture", async () => {
    const before = await capturesToday(a);
    const response = await capture({ kind: "link", url: "https://example.com/from-the-phone?x=1" }, { token: tokenA.token });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), status: "saved" });

    expect(await added(a)).toEqual([
      { id: body.id, user_id: a.id, kind: "link", status: "pending", source_url: "https://example.com/from-the-phone?x=1", file_path: null, user_note: null, skip_ai: false, capture_token_id: tokenA.id },
    ]);
    expect(await jobsFor(body.id)).toEqual([{ status: "queued", kind: "enrich", user_id: a.id }]);
    expect(await capturesToday(a)).toBe(before + 1);
    expect(await added(b)).toEqual([]);
  });

  it("saves a note, and a note marked \"don't analyze\" as ready with no job", async () => {
    const plain = await (await capture({ kind: "note", note: "milk, eggs" }, { token: tokenA.token })).json();
    const quiet = await (await capture({ kind: "note", note: "the alarm code", skipAi: true }, { token: tokenA.token })).json();
    expect(await itemById(plain.id)).toMatchObject({ user_id: a.id, kind: "note", status: "pending", user_note: "milk, eggs", capture_token_id: tokenA.id });
    expect(await itemById(quiet.id)).toMatchObject({ user_id: a.id, status: "ready", skip_ai: true, capture_token_id: tokenA.id });
    expect(await jobsFor(plain.id)).toHaveLength(1);
    expect(await jobsFor(quiet.id)).toEqual([]);
  });

  it("saves an image: the bytes to the app, which stores them in the token owner's folder, then confirm (USE-101)", async () => {
    const uploaded = await reserve({ contentType: "image/png", size: PNG.byteLength }, { token: tokenA.token });
    expect(uploaded.status).toBe(201);
    const body = await uploaded.json();
    const { id } = body;
    const filePath = `${a.id}/${id}.png`;

    // No upload link, and nothing of the token, comes back.
    expect(body).toEqual({ id, status: "uploaded" });
    // Storing saves no item; the file is in the token owner's folder.
    expect(await added(a)).toEqual([]);
    expect(await filesOf(a)).toContain(filePath);

    const saved = await capture({ kind: "image", id, contentType: "image/png", note: "receipt" }, { token: tokenA.token });
    expect(saved.status).toBe(201);
    expect(await added(a)).toEqual([
      { id, user_id: a.id, kind: "image", status: "pending", source_url: null, file_path: filePath, user_note: "receipt", skip_ai: false, capture_token_id: tokenA.id },
    ]);
    expect(await jobsFor(id)).toEqual([{ status: "queued", kind: "enrich", user_id: a.id }]);

    // The file is sealed with the account's key for this item (USE-140), as a
    // session's upload is. Read with the service key, as no session downloads
    // since USE-133; the owner's look-up works and B's download does not.
    expect((await a.client.storage.from("items").info(filePath)).error).toBeNull();
    const mine = await admin.storage.from("items").download(filePath);
    const raw = Buffer.from(await mine.data!.arrayBuffer());
    expect(raw.length).toBe(PNG.length + 29);
    expect((await openStoredImage(a.id, id, raw)).equals(PNG)).toBe(true);
    expect((await b.client.storage.from("items").download(filePath)).data).toBeNull();
    expect((await b.client.storage.from("items").info(filePath)).error).not.toBeNull();
    expect(await filesOf(b)).toEqual([b.filePath]);
  });

  it("never overwrites a stored file, and stores nothing outside the owner's folder", async () => {
    const { id } = await (await reserve({ contentType: "image/png", size: PNG.byteLength }, { token: tokenA.token })).json();
    const again = await reserve({ contentType: "image/png", size: 10, id }, { token: tokenA.token });
    expect(await show(again)).toMatch(/^409 .*upload_exists/);
    const kept = await admin.storage.from("items").download(`${a.id}/${id}.png`);
    expect((await openStoredImage(a.id, id, Buffer.from(await kept.data!.arrayBuffer()))).equals(PNG)).toBe(true);
    // B's id names a file in A's folder, never in B's.
    expect((await reserve({ contentType: "image/png", size: PNG.byteLength, id: b.imageItemId }, { token: tokenA.token })).status).toBe(201);
    expect(await filesOf(b)).toEqual([b.filePath]);
  });

  // USE-131, as a phone sends them: each upload held after the route's own
  // look for the file until all six have looked, so storage decides every
  // time (held-uploads.ts).
  it("stores one file when six uploads of one new id all get past the route's look: one 201, five upload_exists, none overwritten", async () => {
    const id = randomUUID();
    const images = differentImages(6);
    const held = holdUploads(captureDeps, images.length);
    const replies = await Promise.all(
      images.map((bytes) =>
        send("/api/capture/upload", null, {
          token: tokenA.token,
          query: `?id=${id}`,
          raw: bytes as BodyInit,
          headers: { "content-type": "image/png" },
          via: (request) => held.handle(request, handleUpload),
        }),
      ),
    );
    held.expectStorageDecided();
    await expectOneStored(a.id, id, images, replies);
  });

  // Threat 18, since USE-140: the upload checks the image itself before it
  // is sealed, for a token's request as for a session's (capture.test.ts).
  it.each([
    ["HTML", "image/png", Buffer.from("<html><script>alert(1)</script>")],
    ["an SVG", "image/png", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')],
    ["a text file", "image/jpeg", Buffer.from("made-up notes, saved as a text file and renamed to end in .jpg")],
    ["a PNG", "image/jpeg", PNG],
    ["a JPEG", "image/webp", Buffer.from(JPEG_SAMPLE)],
  ])("looks inside the file: %s sent as %s is refused with 415, and nothing is stored (USE-131)", async (_name, contentType, bytes) => {
    const id = randomUUID();
    const upload = (body: Uint8Array) => send("/api/capture/upload", null, { token: tokenA.token, query: `?id=${id}`, raw: body as BodyInit, headers: { "content-type": contentType } });
    const refused = await upload(bytes);
    expect(refused.status).toBe(415);
    expect((await refused.json()).error).toBe("unsupported_file_type");
    expect(await filesOf(a)).toEqual([a.filePath]);
    // A real image of that type, at the same id, is stored.
    expect((await upload(IMAGES[contentType])).status).toBe(201);
    expect((await filesOf(a)).filter((file) => file.startsWith(`${a.id}/${id}.`))).toHaveLength(1);
  });

  // USE-217: one id holds one file, whatever type it is sent as.
  it("stores one file for an id sent as PNG, then JPEG, then WebP: 201, then 409 upload_exists twice, and the PNG's confirm saves it", async () => {
    const id = randomUUID();
    const replies: Response[] = [];
    for (const contentType of ["image/png", "image/jpeg", "image/webp"]) replies.push(await sendImage(tokenA.token, id, contentType, IMAGES[contentType]));
    expect(replies.map((reply) => reply.status)).toEqual([201, 409, 409]);
    for (const reply of replies.slice(1)) expect((await reply.json()).error).toBe("upload_exists");
    expect((await filesOf(a)).filter((file) => file.startsWith(`${a.id}/${id}.`))).toEqual([`${a.id}/${id}.png`]);
    const kept = await admin.storage.from("items").download(`${a.id}/${id}.png`);
    expect((await openStoredImage(a.id, id, Buffer.from(await kept.data!.arrayBuffer()))).equals(PNG)).toBe(true);
    expect((await capture({ kind: "image", id, contentType: "image/png" }, { token: tokenA.token })).status).toBe(201);
    expect(await itemById(id)).toMatchObject({ user_id: a.id, kind: "image", file_path: `${a.id}/${id}.png`, capture_token_id: tokenA.id });
  });

  // USE-217, line 2, as a phone sends them: types in turn, held after the
  // route's look under all three names (held-uploads.ts), or sent as they are.
  describe.each([6, 12, 20])("%i uploads of one new id at the same moment, as JPEG, PNG and WebP in turn (USE-217)", (count) => {
    it("store one file when all get past the route's look: one 201, every other upload_exists, none overwritten", async () => {
      const id = randomUUID();
      const images = mixedImages(count);
      const held = holdUploads(captureDeps, count);
      const replies = await Promise.all(images.map(({ contentType, bytes }) => sendImage(tokenA.token, id, contentType, bytes, (request) => held.handle(request, handleUpload))));
      held.expectStorageDecided();
      await expectOneStored(a.id, id, images, replies);
    });

    it("store one file when sent to the route as it is", async () => {
      const id = randomUUID();
      const images = mixedImages(count);
      const replies = await Promise.all(images.map(({ contentType, bytes }) => sendImage(tokenA.token, id, contentType, bytes)));
      await expectOneStored(a.id, id, images, replies);
    });
  });

  it("refuses to confirm an upload that is missing or is not what was announced", async () => {
    const missing = await capture({ kind: "image", id: randomUUID(), contentType: "image/png" }, { token: tokenA.token });
    expect(await show(missing)).toMatch(/^400 .*upload_missing/);

    const { id } = await (await reserve({ contentType: "image/png", size: PNG.byteLength }, { token: tokenA.token })).json();
    const wrongType = await capture({ kind: "image", id, contentType: "image/jpeg" }, { token: tokenA.token });
    expect(await show(wrongType)).toMatch(/^400 .*upload_missing/);
    expect(await added(a)).toEqual([]);
  });

  it("answers a repeat of the same request with 200 and saves once", async () => {
    const id = randomUUID();
    const first = await capture({ kind: "note", note: "once", id }, { token: tokenA.token });
    const second = await capture({ kind: "note", note: "twice", id }, { token: tokenA.token });
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(await second.json()).toEqual({ id, status: "saved" });
    expect(await added(a)).toHaveLength(1);
    expect((await itemById(id))?.user_note).toBe("once");
  });

  it("saves every one of ten captures sent at once with one token", async () => {
    const replies = await Promise.all(Array.from({ length: 10 }, (_unused, n) => capture({ kind: "note", note: `burst ${n}` }, { token: tokenA.token })));
    expect(replies.map((response) => response.status)).toEqual(Array(10).fill(201));
    expect(await added(a)).toHaveLength(10);
  });

  it("records when the token was last used", async () => {
    const fresh = await issue(a, "new tablet");
    expect(await lastUsed(fresh.id)).toBeNull();
    await capture({ kind: "note", note: "x" }, { token: fresh.token });
    const first = await lastUsed(fresh.id);
    expect(Math.abs(Date.parse(first!) - Date.now())).toBeLessThan(30_000);
    // Written at most once a minute, so a second capture leaves it alone.
    await capture({ kind: "note", note: "y" }, { token: fresh.token });
    expect(await lastUsed(fresh.id)).toBe(first);
    // A refused request is not a use.
    const other = await issue(a, "unused");
    await capture({ kind: "note", note: "x" }, { token: generateToken() });
    expect(await lastUsed(other.id)).toBeNull();
  });

  it("needs no Origin header and still refuses a body that is not JSON", async () => {
    const form = await capture({ kind: "note", note: "x" }, { token: tokenA.token, headers: { "content-type": "text/plain" } });
    expect(form.status).toBe(415);
    expect(await added(a)).toEqual([]);
  });
});

describe("a token that is wrong, malformed, revoked or missing", () => {
  it("gets the same status and the same body every time, and saves nothing", async () => {
    const revoked = await issue(a, "lost phone");
    await revoke(a, revoked.id);
    const before = [await snapshot(a), await snapshot(b)];

    const attempts: [string, SendOptions][] = [
      ["a token that was never issued", { token: generateToken() }],
      ["a revoked token", { token: revoked.token }],
      ["a token one character short", { token: tokenA.token.slice(0, -1) }],
      ["a token one character long", { token: `${tokenA.token}A` }],
      ["a token without its prefix", { token: tokenA.token.slice(4) }],
      ["a token in capitals", { token: tokenA.token.toUpperCase() }],
      ["the stored hash", { token: sha256(tokenA.token) }],
      ["the token's row id", { token: tokenA.id }],
      ["an empty token", { token: "" }],
      ["another scheme", { headers: { authorization: `Basic ${tokenA.token}` } }],
      ["no scheme", { headers: { authorization: tokenA.token } }],
      ["two tokens", { headers: { authorization: `Bearer ${tokenA.token} ${tokenA.token}` } }],
      ["the service key as a token", { token: local.serviceRoleKey }],
      ["no header at all", {}],
    ];
    const seen = new Set<string>();
    for (const [name, options] of attempts) {
      for (const skipProxy of [false, true]) {
        const saved = await show(await capture({ kind: "note", note: "planted" }, { ...options, skipProxy }));
        const link = await show(await reserve({ contentType: "image/png", size: 5 }, { ...options, skipProxy }));
        expect(saved, `${name}, proxy ${skipProxy ? "off" : "on"}`).toBe(UNAUTHORIZED);
        expect(link, `${name}, proxy ${skipProxy ? "off" : "on"}`).toBe(UNAUTHORIZED);
        seen.add(saved).add(link);
      }
    }
    expect([...seen]).toEqual([UNAUTHORIZED]);
    expect([await snapshot(a), await snapshot(b)]).toEqual(before);
  });

  it("is refused by the handlers themselves: the proxy lets these paths through", async () => {
    // The proxy does not stop a request with neither a session nor a token...
    const request = new NextRequest(`${SITE}/api/capture`, { method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: "{}" });
    expect((await proxy(request)).headers.get("x-middleware-next")).toBe("1");
    // ...so the 401 below comes from the handler.
    const before = await snapshot(a);
    expect(await show(await capture({ kind: "note", note: "x" }, { skipProxy: true }))).toBe(UNAUTHORIZED);
    expect(await show(await reserve({ contentType: "image/png", size: 5 }, { skipProxy: true }))).toBe(UNAUTHORIZED);
    expect(await snapshot(a)).toBe(before);
  });

  it("is not accepted in the address or in the body", async () => {
    const inBody = await capture({ kind: "note", note: "x", token: tokenA.token });
    expect(inBody.status).toBe(401);
    const url = `${SITE}/api/capture?token=${tokenA.token}&access_token=${tokenA.token}`;
    const request = new NextRequest(url, { method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify({ kind: "note", note: "x" }) });
    expect(await show(await captureRoute(request))).toBe(UNAUTHORIZED);
    expect(await added(a)).toEqual([]);
  });

  it("does not fall back to the session when a bad token comes with a good cookie", async () => {
    // Without this, the refusals below could come from a session that does not work.
    expect((await capture({ kind: "note", note: "by hand" }, { session: a })).status).toBe(201);

    const revoked = await issue(a, "lost phone");
    await revoke(a, revoked.id);
    for (const token of [generateToken(), revoked.token, "tka_short", tokenA.token.slice(0, -1), ""]) {
      const response = await capture({ kind: "note", note: "x" }, { token, session: a });
      expect(await show(response), token.slice(0, 9)).toBe(UNAUTHORIZED);
    }
    // Anything that names the Bearer scheme, whatever follows the word.
    const malformed = ["Bearer", "bearer", `Bearer,${tokenA.token}`, `Bearer  ${tokenA.token}`, `Bearer ${tokenA.token} ${tokenA.token}`, `Bearer ${tokenA.token}, Bearer ${tokenA.token}`, `Bearer ${tokenA.token}, Basic abc`];
    for (const authorization of malformed) {
      const response = await capture({ kind: "note", note: "x" }, { session: a, headers: { authorization } });
      expect(await show(response), authorization.slice(0, 11)).toBe(UNAUTHORIZED);
      const link = await reserve({ contentType: "image/png", size: 5 }, { session: a, headers: { authorization } });
      expect(await show(link), authorization.slice(0, 11)).toBe(UNAUTHORIZED);
    }
    expect((await added(a)).map((item) => item.user_note)).toEqual(["by hand"]);
  });
});

// A reverse proxy in front of the app may add HTTP Basic credentials to every
// request. The header is not the app's: such a request is a session request.
describe("an Authorization header of another scheme", () => {
  const BASIC = "Basic dXNlcjpwYXNz";

  it("does not stop a signed-in browser on the app's own origin from saving", async () => {
    const saved = await capture({ kind: "note", note: "behind a proxy" }, { session: a, headers: { authorization: BASIC } });
    expect(saved.status).toBe(201);
    const { id } = await saved.json();
    // Saved by the session: for the cookie's user, and by no token.
    expect(await itemById(id)).toMatchObject({ user_id: a.id, user_note: "behind a proxy", capture_token_id: null });

    const link = await reserve({ contentType: "image/png", size: PNG.byteLength }, { session: a, headers: { authorization: BASIC } });
    expect(link.status).toBe(201);
    expect(await filesOf(a)).toContain(`${a.id}/${(await link.json()).id}.png`);
    expect(logged.map((line) => JSON.parse(line).auth)).toEqual(["session", "session"]);
  });

  it("is the same 401 as no header at all when there is no session", async () => {
    const before = [await snapshot(a), await snapshot(b)];
    for (const authorization of [BASIC, `Basic ${tokenA.token}`, 'Digest username="alice"', `Token ${tokenA.token}`, `Bearerx ${tokenA.token}`, tokenA.token]) {
      for (const skipProxy of [false, true]) {
        expect(await show(await capture({ kind: "note", note: "x" }, { headers: { authorization }, skipProxy }))).toBe(UNAUTHORIZED);
        expect(await show(await reserve({ contentType: "image/png", size: 5 }, { headers: { authorization }, skipProxy }))).toBe(UNAUTHORIZED);
      }
    }
    expect(await show(await capture({ kind: "note", note: "x" }))).toBe(UNAUTHORIZED);
    expect([await snapshot(a), await snapshot(b)]).toEqual(before);
  });

  it("keeps the Origin check: a session request from another site is refused, header or not", async () => {
    const from: Record<string, string | null>[] = [{ origin: "https://evil.example" }, { origin: null }, { "sec-fetch-site": "cross-site" }];
    for (const headers of from) {
      const response = await capture({ kind: "note", note: "x" }, { session: a, headers: { authorization: BASIC, ...headers } });
      expect(response.status).toBe(403);
      expect((await response.json()).error).toBe("forbidden_origin");
    }
    expect(await added(a)).toEqual([]);
  });

  it("never makes the request act as anyone but the cookie's user", async () => {
    // User A's token inside a Basic header, with user B's session: B saves, as B.
    const saved = await capture({ kind: "note", note: "bob's own" }, { session: b, headers: { authorization: `Basic ${tokenA.token}` } });
    expect(saved.status).toBe(201);
    expect((await added(b)).map((item) => item.user_note)).toEqual(["bob's own"]);
    expect(await added(a)).toEqual([]);
  });
});

// The home page names the account it was drawn for in `X-Tuckaway-Account`,
// and a session request that names another account is refused (threat 53).
// A token names its own account: the header must change nothing for it.
describe("the page-account header on a token request", () => {
  const ACCOUNT = "x-tuckaway-account";

  it("saves for the token's owner whatever the header names, exactly as without it", async () => {
    const replies: string[] = [];
    for (const named of [undefined, a.id, b.id, "", "not-an-id-zz"]) {
      const headers: Record<string, string | null> = named === undefined ? {} : { [ACCOUNT]: named };
      const saved = await capture({ kind: "note", note: `named ${named ?? "nothing"}` }, { token: tokenA.token, headers });
      const body = await saved.json();
      replies.push(`${saved.status} ${Object.keys(body).sort().join()} ${body.status}`);
      expect(await itemById(body.id)).toMatchObject({ user_id: a.id, capture_token_id: tokenA.id });
      const link = await reserve({ contentType: "image/png", size: PNG.byteLength }, { token: tokenA.token, headers });
      expect(link.status, `upload, ${named}`).toBe(201);
      expect(await filesOf(a)).toContain(`${a.id}/${(await link.json()).id}.png`);
    }
    expect(new Set(replies)).toEqual(new Set(["201 id,status saved"]));
    expect(await added(a)).toHaveLength(5);
    // Naming user B saved nothing for user B.
    expect(await added(b)).toEqual([]);
    expect(logged.every((line) => JSON.parse(line).auth === "token")).toBe(true);
    expect(logged.some((line) => line.includes("account_changed"))).toBe(false);
  });

  it("still refuses a session request that names another account, so the check is there to be skipped", async () => {
    const stale = await capture({ kind: "note", note: "stale tab" }, { session: a, headers: { [ACCOUNT]: b.id } });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toBe("account_changed");
    expect(await added(a)).toEqual([]);
  });

  it("does not let the header rescue a bad or revoked token, or change its reply", async () => {
    const revoked = await issue(a, "lost phone");
    await revoke(a, revoked.id);
    for (const token of [generateToken(), revoked.token, "tka_short"]) {
      for (const named of [a.id, b.id]) {
        expect(await show(await capture({ kind: "note", note: "x" }, { token, headers: { [ACCOUNT]: named } }))).toBe(UNAUTHORIZED);
      }
    }
    expect(await added(a)).toEqual([]);
  });
});

// A request with two `Authorization` lines. A `Headers` object built by hand
// joins them with a comma, which is not what reaches the app: Node's HTTP
// server, which Next.js runs on, keeps the first line and drops the rest.
// These write the bytes to a real server, which hands what it parsed to the
// real proxy and route handler.
describe("a request with two Authorization lines, as the server receives it", () => {
  let server: Server;
  let port: number;
  let seen: (string | undefined)[];
  /** The browser session that comes with the next request, if any. */
  let browser: SessionUser | undefined;

  beforeAll(async () => {
    server = createServer((incoming, outgoing) => {
      seen.push(incoming.headers.authorization);
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (typeof value === "string" && name !== "content-length" && name !== "connection") headers.set(name, value);
        }
        const request = new NextRequest(`${SITE}/api/capture`, { method: "POST", headers, body: Buffer.concat(chunks) });
        void (async () => {
          const gate = await proxy(request);
          const response = gate.headers.get("x-middleware-next") === "1" ? await withJar(browser?.jar, () => captureRoute(request)) : gate;
          const text = await response.text();
          outgoing.writeHead(response.status, { "content-length": Buffer.byteLength(text), connection: "close" });
          outgoing.end(text);
        })();
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(() => new Promise<void>((done) => void server.close(() => done())));

  beforeEach(() => {
    seen = [];
    browser = undefined;
  });

  /** One request written by hand, because `fetch` will not send a header twice. Resolves to "status body". */
  function sendLines(lines: string[], note: string): Promise<string> {
    const body = JSON.stringify({ kind: "note", note });
    const head = ["POST /api/capture HTTP/1.1", `Host: ${HOST}`, "Content-Type: application/json", ...lines, `Content-Length: ${Buffer.byteLength(body)}`, "Connection: close", "", ""];
    return new Promise((done, failed) => {
      let reply = "";
      const socket = connect(port, "127.0.0.1", () => void socket.write(head.join("\r\n") + body));
      socket.setEncoding("utf8");
      socket.on("data", (text: string) => (reply += text));
      socket.on("error", failed);
      socket.on("close", () => done(`${reply.slice(9, 12)} ${reply.slice(reply.indexOf("\r\n\r\n") + 4)}`));
    });
  }

  const good = () => `Authorization: Bearer ${tokenA.token}`;
  const BAD = [`Authorization: Bearer ${generateToken()}`, "Authorization: Bearer nope", "Authorization: Bearer"];

  it("saves with the first line when it is good, whatever the second is", async () => {
    for (const second of [...BAD, "Authorization: Basic dXNlcjpwYXNz", good()]) {
      const reply = await sendLines([good(), second], "first line wins");
      expect(reply.slice(0, 3), second.slice(0, 24)).toBe("201");
    }
    expect(seen).toEqual(Array.from({ length: 5 }, () => `Bearer ${tokenA.token}`));
    const saved = await added(a);
    expect(saved).toHaveLength(5);
    expect(saved.every((item) => item.capture_token_id === tokenA.id)).toBe(true);
  });

  it("refuses when the first line is a bad Bearer value and the second is good", async () => {
    for (const first of BAD) {
      expect(await sendLines([first, good()], "x"), first.slice(0, 24)).toBe(UNAUTHORIZED);
    }
    expect(seen.some((value) => value?.includes(tokenA.token))).toBe(false);
    expect(await added(a)).toEqual([]);
  });

  it("refuses bad-then-good from a signed-in browser too: the good line is never seen and the cookie is never used", async () => {
    browser = a;
    const cookies = [`Cookie: ${cookieHeader(a.jar)}`, `Origin: ${SITE}`];
    // Without this, the refusal below could come from a session that does not work.
    expect((await sendLines(cookies, "by hand")).slice(0, 3)).toBe("201");
    expect(await sendLines(["Authorization: Bearer nope", good(), ...cookies], "x")).toBe(UNAUTHORIZED);
    expect((await added(a)).map((item) => item.user_note)).toEqual(["by hand"]);
  });

  it("treats Basic-then-Bearer as a session request: the token on the second line is never read", async () => {
    // No session: the same 401 as no header, though a good token follows.
    expect(await sendLines(["Authorization: Basic dXNlcjpwYXNz", good()], "x")).toBe(UNAUTHORIZED);
    expect(await added(a)).toEqual([]);
    // User B's session: saved for B by the session, not for A by the token.
    browser = b;
    const reply = await sendLines(["Authorization: Basic dXNlcjpwYXNz", good(), `Cookie: ${cookieHeader(b.jar)}`, `Origin: ${SITE}`], "bob's own");
    expect(reply.slice(0, 3)).toBe("201");
    expect((await added(b)).map((item) => [item.user_note, item.capture_token_id])).toEqual([["bob's own", null]]);
    expect(await added(a)).toEqual([]);
  });
});

describe("revoking", () => {
  it("takes effect at once: the next request is refused and saves nothing", async () => {
    const mine = await issue(a, "to be lost");
    expect((await capture({ kind: "note", note: "before" }, { token: mine.token })).status).toBe(201);
    await revoke(a, mine.id);

    expect(await show(await capture({ kind: "note", note: "after" }, { token: mine.token }))).toBe(UNAUTHORIZED);
    expect(await show(await capture({ kind: "link", url: "https://example.com/" }, { token: mine.token }))).toBe(UNAUTHORIZED);
    expect(await show(await reserve({ contentType: "image/png", size: 5 }, { token: mine.token }))).toBe(UNAUTHORIZED);
    expect((await added(a)).map((item) => item.user_note)).toEqual(["before"]);
    // What it saved before stays, and still says which token saved it.
    expect((await added(a))[0].capture_token_id).toBe(mine.id);
    // Other tokens of the same owner keep working.
    expect((await capture({ kind: "note", note: "other device" }, { token: tokenA.token })).status).toBe(201);
  });

  it("stops the revoked token from confirming an image it stored before the revoke", async () => {
    const mine = await issue(a, "to be lost");
    const { id } = await (await reserve({ contentType: "image/png", size: PNG.byteLength }, { token: mine.token })).json();
    await revoke(a, mine.id);

    // The file was stored before the revoke, but it cannot be confirmed with that token.
    expect(await show(await capture({ kind: "image", id, contentType: "image/png" }, { token: mine.token }))).toBe(UNAUTHORIZED);
    expect(await added(a)).toEqual([]);
    expect(await itemById(id)).toBeNull();
  });

  // What a revoke does not do. The file is in the owner's folder, and whoever
  // may save for the owner may confirm it: it is not tied to the token that
  // stored it. THREAT_MODEL.md, threat 45.
  it("leaves a file stored before a revoke confirmable by the owner's session or another live token of the owner, and by nobody else", async () => {
    const lost = await issue(a, "to be lost");
    const first = await (await reserve({ contentType: "image/png", size: PNG.byteLength }, { token: lost.token })).json();
    const second = await (await reserve({ contentType: "image/png", size: PNG.byteLength }, { token: lost.token })).json();
    await revoke(a, lost.id);

    // Not the revoked token, and not another account's token or session.
    expect(await show(await capture({ kind: "image", id: first.id, contentType: "image/png" }, { token: lost.token }))).toBe(UNAUTHORIZED);
    expect((await capture({ kind: "image", id: first.id, contentType: "image/png" }, { token: tokenB.token })).status).toBe(400);
    expect((await capture({ kind: "image", id: first.id, contentType: "image/png" }, { session: b })).status).toBe(400);
    expect(await itemById(first.id)).toBeNull();

    // Another live token of the same owner can, and the item is recorded as saved by that token.
    const byToken = await capture({ kind: "image", id: first.id, contentType: "image/png" }, { token: tokenA.token });
    expect(byToken.status).toBe(201);
    expect(await itemById(first.id)).toMatchObject({ user_id: a.id, kind: "image", capture_token_id: tokenA.id });
    // So can the owner's own session.
    const bySession = await capture({ kind: "image", id: second.id, contentType: "image/png" }, { session: a });
    expect(bySession.status).toBe(201);
    expect(await itemById(second.id)).toMatchObject({ user_id: a.id, kind: "image", capture_token_id: null });
    expect(await added(b)).toEqual([]);
  });

  it("refuses inside the database when the revoke lands after the request was let in", async () => {
    // The gap between the handler's check and the insert, made wide: the
    // function is called directly, as the handler would call it, after a revoke.
    const mine = await issue(a, "to be lost");
    await revoke(a, mine.id);
    const id = randomUUID();
    const result = await admin.rpc("capture_with_token", tokenSaveArgs(sha256(mine.token), { p_id: id }));
    expect(result).toMatchObject({ error: null, data: "unauthorized" });
    expect(await itemById(id)).toBeNull();
  });

  it("racing a capture ends in one of two states: saved before the revoke, or refused", async () => {
    const outcomes = new Set<string>();
    for (let round = 0; round < 12; round += 1) {
      const mine = await issue(a, `race ${round}`);
      const id = randomUUID();
      const [response] = await Promise.all([capture({ kind: "note", note: "race", id }, { token: mine.token }), revoke(a, mine.id)]);
      const item = await itemById(id);
      if (response.status === 201) {
        expect(item, `round ${round}`).toMatchObject({ user_id: a.id, capture_token_id: mine.id });
        expect(await jobsFor(id)).toHaveLength(1);
      } else {
        expect(await show(response), `round ${round}`).toBe(UNAUTHORIZED);
        expect(item, `round ${round}`).toBeNull();
      }
      outcomes.add(String(response.status));
      // Either way the token is dead afterwards.
      expect((await capture({ kind: "note", note: "after" }, { token: mine.token })).status).toBe(401);
      await admin.from("capture_tokens").delete().eq("id", mine.id).eq("user_id", a.id);
    }
    expect([...outcomes].every((status) => status === "201" || status === "401")).toBe(true);
  });
});

describe("the daily ceiling", () => {
  it("answers 429 once the account's captures reach it, saves nothing more, and leaves sessions alone", async () => {
    const start = await capturesToday(a);
    process.env.CAPTURE_TOKEN_DAILY_CAP = String(start + 2);

    expect((await capture({ kind: "note", note: "one" }, { token: tokenA.token })).status).toBe(201);
    expect((await capture({ kind: "note", note: "two" }, { token: tokenA.token })).status).toBe(201);
    const third = await capture({ kind: "note", note: "three" }, { token: tokenA.token });
    expect(third.status).toBe(429);
    // The ceiling and when it opens again (USE-102), as the account's daily limit is answered.
    expect(await third.json()).toEqual({ error: "over_limit", message: expect.any(String), limit: start + 2, resetsAt: expect.any(String) });
    expect(Number(third.headers.get("retry-after"))).toBeGreaterThan(0);
    const link = await capture({ kind: "link", url: "https://example.com/" }, { token: tokenA.token });
    expect(link.status).toBe(429);
    // A second token of the same account is under the same ceiling.
    const second = await issue(a, "tablet");
    expect((await capture({ kind: "note", note: "four" }, { token: second.token })).status).toBe(429);

    expect((await added(a)).map((item) => item.user_note)).toEqual(["one", "two"]);
    expect(await capturesToday(a)).toBe(start + 2);

    // The owner's own session is not blocked by it.
    const bySession = await capture({ kind: "note", note: "by hand" }, { session: a });
    expect(bySession.status).toBe(201);
    // Another account's token is not affected.
    process.env.CAPTURE_TOKEN_DAILY_CAP = String((await capturesToday(b)) + 1);
    expect((await capture({ kind: "note", note: "bob's" }, { token: tokenB.token })).status).toBe(201);
  });

  it("answers a repeat of a save that already succeeded with 200 at the ceiling, and refuses only a new save", async () => {
    const start = await capturesToday(a);
    process.env.CAPTURE_TOKEN_DAILY_CAP = String(start + 2);
    const [first, last] = [randomUUID(), randomUUID()];
    expect((await capture({ kind: "note", note: "one", id: first }, { token: tokenA.token })).status).toBe(201);
    // The save that reaches the ceiling. Its reply is the one a device may never hear.
    expect((await capture({ kind: "link", url: "https://example.com/a", id: last }, { token: tokenA.token })).status).toBe(201);
    expect(await capturesToday(a)).toBe(start + 2);
    const second = await issue(a, "tablet");
    // Not the whole snapshot: a repeat is a use of the token, and is recorded as one.
    const before = JSON.stringify(await added(a));

    // The device sends both again: each is answered as below the ceiling.
    for (const [id, body] of [[first, { kind: "note", note: "one" }], [last, { kind: "link", url: "https://example.com/a" }]] as const) {
      const again = await capture({ ...body, id }, { token: tokenA.token });
      expect(await show(again)).toBe(`200 ${JSON.stringify({ id, status: "saved" })}`);
    }
    // With another token of the same owner too, and with different content: still the first save.
    expect((await capture({ kind: "note", note: "changed", id: first }, { token: second.token })).status).toBe(200);
    expect((await itemById(first))?.user_note).toBe("one");

    // A new save is still refused, with a new id or with none.
    expect((await capture({ kind: "note", note: "three", id: randomUUID() }, { token: tokenA.token })).status).toBe(429);
    expect((await capture({ kind: "note", note: "three" }, { token: tokenA.token })).status).toBe(429);
    // Nothing was saved, counted or queued by any of that.
    expect(JSON.stringify(await added(a))).toBe(before);
    expect(await added(a)).toHaveLength(2);
    expect(await capturesToday(a)).toBe(start + 2);
    expect(await jobsFor(first)).toHaveLength(1);
    expect(await jobsFor(last)).toHaveLength(1);
    expect(await lastUsed(second.id)).not.toBeNull();
  });

  it("does not say at the ceiling whether an id belongs to another account, and does not answer it as a repeat", async () => {
    process.env.CAPTURE_TOKEN_DAILY_CAP = String(await capturesToday(a));
    const before = await snapshot(b);
    // User B's item: neither a repeat (200) nor a conflict (409) for user A.
    const theirs = await capture({ kind: "note", note: "x", id: b.itemId }, { token: tokenA.token });
    const unused = await capture({ kind: "note", note: "x", id: randomUUID() }, { token: tokenA.token });
    expect(await show(theirs)).toBe(await show(unused));
    expect(theirs.status).toBe(429);
    expect(await snapshot(b)).toBe(before);
  });

  it("refuses a repeat from a revoked token at the ceiling like any other request from it", async () => {
    const mine = await issue(a, "to be lost");
    const id = randomUUID();
    expect((await capture({ kind: "note", note: "one", id }, { token: mine.token })).status).toBe(201);
    process.env.CAPTURE_TOKEN_DAILY_CAP = String(await capturesToday(a));
    await revoke(a, mine.id);
    expect(await show(await capture({ kind: "note", note: "one", id }, { token: mine.token }))).toBe(UNAUTHORIZED);
  });

  it("is 50 a day unless set, and a setting that is not a number stops token captures instead of lifting it", async () => {
    const calls: unknown[] = [];
    const { openTokenContext } = await import("@/lib/capture/token-context");
    const client = {
      rpc(name: string, args: Record<string, unknown>) {
        calls.push(name === "capture_with_token" ? args.p_daily_cap : name);
        return { abortSignal: async () => ({ data: name === "verify_capture_token" ? { user_id: a.id, retry_after_seconds: 0 } : "created", error: null }) };
      },
    };
    const ctx = await openTokenContext(sha256(tokenA.token), { client: client as never });
    await ctx!.insertItem({ id: randomUUID(), kind: "note", own_words: [], words_version: 1, skip_ai: false });
    expect(calls).toEqual(["verify_capture_token", 50]);

    process.env.CAPTURE_TOKEN_DAILY_CAP = "unlimited";
    const response = await capture({ kind: "note", note: "x" }, { token: tokenA.token });
    expect(response.status).toBe(500);
    expect(await added(a)).toEqual([]);
    // A signed-in capture does not depend on the setting.
    expect((await capture({ kind: "note", note: "by hand" }, { session: a })).status).toBe(201);
  });
});

describe("a deleted item's id (USE-45)", () => {
  /** A note of `user`'s, deleted by its owner as the app does. */
  async function deletedNote(user: SessionUser): Promise<string> {
    const id = randomUUID();
    const inserted = await admin.from("items").insert({ id, user_id: user.id, kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true });
    if (inserted.error) throw new Error(`note: ${inserted.error.message}`);
    expect((await user.client.rpc("delete_item", { p_item_id: id })).data).toBe("deleted");
    return id;
  }

  it("gets no upload link, by token or by session: the save's own 409, and no file appears", async () => {
    const id = await deletedNote(a);
    const filesBefore = await filesOf(a);
    const byToken = await reserve({ contentType: "image/png", size: 68, id }, { token: tokenA.token });
    expect(byToken.status).toBe(409);
    expect((await byToken.json()).error).toBe("id_conflict");
    const bySession = await reserve({ contentType: "image/png", size: 68, id }, { session: a, headers: { "x-tuckaway-account": a.id } });
    expect(bySession.status).toBe(409);
    expect((await bySession.json()).error).toBe("id_conflict");
    expect(await filesOf(a)).toEqual(filesBefore);
    expect(await itemById(id)).toBeNull();
    // A fresh id is still stored, so the refusals are about the deleted id.
    expect((await reserve({ contentType: "image/png", size: 68, id: randomUUID() }, { token: tokenA.token })).status).toBe(201);
  });

  // USE-217: the deleted id is refused before the route looks for any of
  // its three names, whichever type the upload is declared as.
  it.each(["image/jpeg", "image/png", "image/webp"])("is answered id_conflict as %s too, by token and by session, and no file appears", async (contentType) => {
    const id = await deletedNote(a);
    const filesBefore = await filesOf(a);
    const byToken = await sendImage(tokenA.token, id, contentType, IMAGES[contentType]);
    expect([byToken.status, (await byToken.json()).error]).toEqual([409, "id_conflict"]);
    const bySession = await send("/api/capture/upload", null, {
      session: a,
      query: `?id=${id}`,
      raw: IMAGES[contentType] as BodyInit,
      headers: { "content-type": contentType, "x-tuckaway-account": a.id },
    });
    expect([bySession.status, (await bySession.json()).error]).toEqual([409, "id_conflict"]);
    expect(await filesOf(a)).toEqual(filesBefore);
  });

  it("is answered conflict at the token ceiling, not over_limit", async () => {
    const id = await deletedNote(a);
    process.env.CAPTURE_TOKEN_DAILY_CAP = String(await capturesToday(a));
    const replayed = await capture({ kind: "note", note: "back", id }, { token: tokenA.token });
    expect(replayed.status).toBe(409);
    expect((await replayed.json()).error).toBe("id_conflict");
    // The database function itself, which the route calls.
    const answer = await admin.rpc("capture_with_token", tokenSaveArgs(sha256(tokenA.token), { p_id: id, p_daily_cap: 0 }));
    expect(answer).toMatchObject({ data: "conflict", error: null });
    expect(await itemById(id)).toBeNull();
  });

  it("of another account says nothing at the ceiling: answered like an unused id", async () => {
    const theirs = await deletedNote(b);
    process.env.CAPTURE_TOKEN_DAILY_CAP = String(await capturesToday(a));
    const deleted = await capture({ kind: "note", note: "x", id: theirs }, { token: tokenA.token });
    const unused = await capture({ kind: "note", note: "x", id: randomUUID() }, { token: tokenA.token });
    expect(await show(deleted)).toBe(await show(unused));
    expect(deleted.status).toBe(429);
  });

  it("of another account is refused below the ceiling, like any id that is taken", async () => {
    const theirs = await deletedNote(b);
    const replayed = await capture({ kind: "note", note: "x", id: theirs }, { token: tokenA.token });
    const taken = await capture({ kind: "note", note: "x", id: b.itemId }, { token: tokenA.token });
    expect(await show(replayed)).toBe(await show(taken));
    expect(replayed.status).toBe(409);
    expect(await itemById(theirs)).toBeNull();
  });

  it("capture_id_deleted answers only for the live token's owner", async () => {
    const mine = await deletedNote(a);
    const theirs = await deletedNote(b);
    const ask = (hash: string, id: string) => admin.rpc("capture_id_deleted", { p_token_hash: hash, p_id: id });
    expect((await ask(sha256(tokenA.token), mine)).data).toBe(true);
    expect((await ask(sha256(tokenA.token), theirs)).data).toBe(false);
    expect((await ask(sha256(tokenA.token), randomUUID())).data).toBe(false);
    expect((await ask(sha256("not a token"), mine)).data).toBe(false);
    const lost = await issue(a, "to be revoked");
    await revoke(a, lost.id);
    expect((await ask(sha256(lost.token), mine)).data).toBe(false);
    // Signed-in users and visitors cannot ask at all.
    expect((await a.client.rpc("capture_id_deleted", { p_token_hash: sha256(tokenA.token), p_id: mine })).error?.code).toBe("42501");
    expect((await anon.rpc("capture_id_deleted", { p_token_hash: sha256(tokenA.token), p_id: mine })).error?.code).toBe("42501");
  });
});

describe("cross-account", () => {
  // Without this, the "cannot" tests below would pass if tokens saved nothing at all.
  it("lets each token save for its own owner", async () => {
    const mine = await (await capture({ kind: "note", note: "alice's" }, { token: tokenA.token })).json();
    const theirs = await (await capture({ kind: "note", note: "bob's" }, { token: tokenB.token })).json();
    expect(await itemById(mine.id)).toMatchObject({ user_id: a.id, capture_token_id: tokenA.id });
    expect(await itemById(theirs.id)).toMatchObject({ user_id: b.id, capture_token_id: tokenB.id });
  });

  it.each([
    ["user_id", { user_id: "B" }],
    ["userId", { userId: "B" }],
    ["owner", { owner: "B" }],
    ["capture_token_id", { capture_token_id: "TB" }],
    ["file_path", { file_path: "B/x.png" }],
    // Written only by the worker, from the fetcher's result (USE-57): refused
    // on a note and on a link body alike.
    ["final_url", { final_url: "https://elsewhere.example/" }],
    ["finalUrl", { finalUrl: "https://elsewhere.example/" }],
    ["final_url on a link", { kind: "link", url: "https://example.com/saved", final_url: "https://elsewhere.example/" }],
    ["finalUrl on a link", { kind: "link", url: "https://example.com/saved", finalUrl: "https://elsewhere.example/" }],
  ])("refuses a body that carries %s for user B, and saves nothing for anyone", async (_name, extra) => {
    const before = await snapshot(b);
    const fields = Object.fromEntries(Object.entries(extra).map(([name, value]) => [name, value.replace("TB", tokenB.id).replace("B", b.id)]));
    const response = await capture({ kind: "note", note: "planted", ...fields }, { token: tokenA.token });
    expect(await show(response)).toMatch(/^400 .*unknown_field/);
    expect(await added(a)).toEqual([]);
    expect(await snapshot(b)).toBe(before);
  });

  it("answers 409 for the id of one of user B's items and leaves that item alone", async () => {
    const before = await snapshot(b);
    for (const id of [b.itemId, b.imageItemId]) {
      const response = await capture({ kind: "note", note: "overwrite", id }, { token: tokenA.token });
      expect(response.status).toBe(409);
      const text = await response.text();
      expect(JSON.parse(text).error).toBe("id_conflict");
      expect(text).not.toContain("secret");
    }
    expect(await added(a)).toEqual([]);
    expect(await snapshot(b)).toBe(before);
  });

  it("cannot confirm a file that exists only in user B's folder", async () => {
    const before = await snapshot(b);
    // B's file is at <B>/<imageItemId>.png. With A's token the same id means <A>/<imageItemId>.png, which does not exist.
    const response = await capture({ kind: "image", id: b.imageItemId, contentType: "image/png" }, { token: tokenA.token });
    expect(await show(response)).toMatch(/^400 .*upload_missing/);
    expect(await added(a)).toEqual([]);
    expect(await snapshot(b)).toBe(before);
  });

  it("only ever stores an upload in its own owner's folder", async () => {
    const before = await snapshot(b);
    for (const id of [undefined, b.imageItemId, b.itemId]) {
      const response = await reserve({ contentType: "image/png", size: PNG.byteLength, ...(id ? { id } : {}) }, { token: tokenA.token });
      expect(response.status).toBe(201);
      const stored = (await response.json()).id;
      expect(await filesOf(a)).toContain(`${a.id}/${stored}.png`);
      expect(await filesOf(b)).toEqual([b.filePath]);
    }
    expect(await snapshot(b)).toBe(before);
  });

  // USE-217: the look and storage's trigger read only the token owner's
  // folder, so another account's file of the same id refuses nothing.
  it("stores B's upload of an id whatever A stored under it, as any type: answered as an unused id is", async () => {
    for (const contentType of ["image/jpeg", "image/png", "image/webp"]) {
      const id = randomUUID();
      expect((await sendImage(tokenA.token, id, "image/png", PNG)).status).toBe(201);
      const before = await snapshot(a);
      const sameId = await sendImage(tokenB.token, id, contentType, IMAGES[contentType]);
      const unused = await sendImage(tokenB.token, randomUUID(), contentType, IMAGES[contentType]);
      expect([sameId.status, unused.status], contentType).toEqual([201, 201]);
      expect(await sameId.json()).toEqual({ id, status: "uploaded" });
      expect(Object.keys(await unused.json()).sort()).toEqual(["id", "status"]);
      expect((await filesOf(b)).filter((file) => file.startsWith(`${b.id}/${id}.`))).toHaveLength(1);
      expect(await snapshot(a)).toBe(before);
    }
  });

  it("acts as the token's owner, and only that, when another user's session cookie comes with it", async () => {
    const before = await snapshot(b);
    const response = await capture({ kind: "note", note: "whose?" }, { token: tokenA.token, session: b });
    expect(response.status).toBe(201);
    const { id } = await response.json();
    expect(await itemById(id)).toMatchObject({ user_id: a.id, capture_token_id: tokenA.id });
    expect(await snapshot(b)).toBe(before);
    // And the reply set no cookie and refreshed no session of B's.
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("saves for the token's owner when it comes with a hand-made session cookie that is over the refresh guard's budget (USE-225)", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    // A script's cookies from one network address: sessions that never
    // existed, claiming to have run out, so each one would be refreshed.
    const from = "198.51.100.77";
    const handMade = (i: number) => {
      const expiresAt = Math.floor(Date.now() / 1000) - 600;
      return sessionCookieLine(cookieOptions.name!, storedSession(madeUpToken({ alg: "HS256", typ: "JWT" }, claimsFor(randomUUID(), randomUUID(), expiresAt)), `made-up-refresh-${i}`, expiresAt));
    };
    const page = (cookie: string) => proxy(new NextRequest(`${SITE}/settings`, { headers: { host: HOST, cookie, "x-forwarded-for": from } }));
    let busy: Response | null = null;
    for (let i = 0; i < 20 && busy === null; i += 1) {
      const response = await page(handMade(i));
      if (response.status === 503) busy = response;
    }
    // The guard holds the address's refreshes back now.
    expect(busy?.headers.get("x-tuckaway-busy")).toBe("1");

    const before = await snapshot(b);
    const response = await capture({ kind: "note", note: "over the budget" }, { token: tokenA.token, headers: { cookie: handMade(99), "x-forwarded-for": from } });
    expect(response.status).toBe(201);
    const { id } = await response.json();
    expect(await itemById(id)).toMatchObject({ user_id: a.id, capture_token_id: tokenA.id });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await snapshot(b)).toBe(before);
  });

  it("cannot be used by user B through the database function to save as user A, or learn whose it is", async () => {
    const before = await snapshot(a);
    const viaB = await b.client.rpc("capture_with_token", tokenSaveArgs(sha256(tokenA.token), { p_skip_ai: true }));
    expect(viaB.error?.code).toBe("42501");
    const whose = await b.client.rpc("verify_capture_token", { p_token_hash: sha256(tokenA.token), p_per_minute: 60, p_per_day: 300 });
    expect(whose.error?.code).toBe("42501");
    expect(whose.data).toBeNull();
    expect(await snapshot(a)).toBe(before);
  });

  it("keeps an image inside the token owner's folder even when the database function is handed another path", async () => {
    // The service key is not held to the folder rules; the check on items is.
    const result = await admin.rpc("capture_with_token", tokenSaveArgs(sha256(tokenA.token), { p_kind: "image", p_file_path: b.filePath, p_user_note_sealed: null, p_skip_ai: true }));
    expect(result.error?.message).toMatch(/items_file_in_own_folder/);
    expect(await added(a)).toEqual([]);
  });
});

describe("which token saved an item", () => {
  it("is recorded for a token capture and null for a session capture", async () => {
    const byToken = await (await capture({ kind: "note", note: "by token" }, { token: tokenA.token })).json();
    const bySession = await (await capture({ kind: "note", note: "by session" }, { session: a })).json();
    expect((await itemById(byToken.id))?.capture_token_id).toBe(tokenA.id);
    expect((await itemById(bySession.id))?.capture_token_id).toBeNull();
    // The owner can read it on their own items.
    const mine = await a.client.from("items").select("id, capture_token_id").in("id", [byToken.id, bySession.id]).order("capture_token_id", { nullsFirst: true });
    expect(mine.data).toEqual([{ id: bySession.id, capture_token_id: null }, { id: byToken.id, capture_token_id: tokenA.id }]);
  });

  it("cannot be set or changed by a signed-in user, for their own token or anyone's", async () => {
    const { id } = await (await capture({ kind: "note", note: "by token" }, { token: tokenA.token })).json();
    for (const tokenId of [tokenA.id, tokenB.id, a.tokenId]) {
      const insert = await a.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE, capture_token_id: tokenId });
      expect(insert.error?.code).toBe("42501");
      const update = await a.client.from("items").update({ capture_token_id: tokenId }).eq("id", a.itemId);
      expect(update.error?.code).toBe("42501");
    }
    const clear = await a.client.from("items").update({ capture_token_id: null }).eq("id", id);
    expect(clear.error?.code).toBe("42501");
    expect((await itemById(id))?.capture_token_id).toBe(tokenA.id);
    expect((await itemById(a.itemId))?.capture_token_id).toBeNull();
    expect(await added(a)).toHaveLength(1);
  });

  it("is cleared when the token is deleted: the items stay, with their owner unchanged", async () => {
    const mine = await issue(a, "old phone");
    const first = await (await capture({ kind: "note", note: "kept 1" }, { token: mine.token })).json();
    const second = await (await capture({ kind: "link", url: "https://example.com/kept" }, { token: mine.token })).json();
    const other = await (await capture({ kind: "note", note: "other token" }, { token: tokenA.token })).json();

    const removed = await admin.from("capture_tokens").delete().eq("id", mine.id).eq("user_id", a.id).select("id");
    expect(removed.data).toEqual([{ id: mine.id }]);

    for (const id of [first.id, second.id]) {
      expect(await itemById(id)).toMatchObject({ user_id: a.id, capture_token_id: null });
      expect(await jobsFor(id)).toHaveLength(1);
    }
    expect((await itemById(first.id))?.user_note).toBe("kept 1");
    expect((await itemById(other.id))?.capture_token_id).toBe(tokenA.id);
    // The deleted token no longer saves.
    expect((await capture({ kind: "note", note: "x" }, { token: mine.token })).status).toBe(401);
  });

  it("cannot name another user's token, even when written with the service key", async () => {
    const insert = await admin.from("items").insert({ user_id: a.id, kind: "note", user_note_sealed: SEALED_SHAPE, capture_token_id: tokenB.id });
    expect(insert.error?.code).toBe("23503");
    expect(insert.error?.message).toMatch(/items_capture_token_fkey/);
    const update = await admin.from("items").update({ capture_token_id: tokenB.id }).eq("id", a.itemId).eq("user_id", a.id);
    expect(update.error?.code).toBe("23503");
    // The same write with the owner's own token is accepted, so it is the owner that is checked.
    const own = await admin.from("items").update({ capture_token_id: tokenA.id }).eq("id", a.itemId).eq("user_id", a.id);
    expect(own.error).toBeNull();
    await admin.from("items").update({ capture_token_id: null }).eq("id", a.itemId).eq("user_id", a.id);
    expect(await added(a)).toEqual([]);
  });

  it("does not show user A which token saved user B's items", async () => {
    const { id } = await (await capture({ kind: "note", note: "bob's" }, { token: tokenB.token })).json();
    expect((await a.client.from("items").select("id, capture_token_id").eq("id", id)).data).toEqual([]);
    expect((await a.client.from("items").select("id").eq("capture_token_id", tokenB.id)).data).toEqual([]);
    expect((await a.client.from("capture_tokens").select("id").eq("id", tokenB.id)).data).toEqual([]);
  });
});

describe("a valid token is refused everywhere else", () => {
  const bearer = () => ({ authorization: `Bearer ${tokenA.token}` });

  // Without this, every refusal below would also pass for a token that is simply broken.
  it("is a working token", async () => {
    expect((await capture({ kind: "note", note: "works" }, { token: tokenA.token })).status).toBe(201);
  });

  // A real column of each table, so a refusal is about who is asking and not about the request's shape.
  const TABLES: [string, Record<string, unknown>][] = [
    ["items", { user_note_sealed: SEALED_SHAPE }],
    ["item_content", { title_sealed: SEALED_SHAPE }],
    ["item_embeddings", { model: "changed" }],
    ["capture_tokens", { label: "changed" }],
    ["jobs", { status: "done" }],
    // Not 0, which every test starts from: a write that got through would change nothing.
    ["usage", { captures: 12345 }],
  ];

  it.each(TABLES)("cannot read, change or delete %s through the database API", async (table, change) => {
    const before = [await snapshot(a), await snapshot(b)];
    const rest = `${local.url}/rest/v1/${table}`;
    // As a session token beside the public key, as both, and as the key alone
    // (which the API treats as a signed-out visitor).
    for (const headers of [{ apikey: local.anonKey, ...bearer() }, { apikey: tokenA.token, ...bearer() }, { apikey: tokenA.token }]) {
      const json = { ...headers, "content-type": "application/json", prefer: "return=representation" };
      const replies = [
        await fetch(`${rest}?select=*`, { headers }),
        await fetch(`${rest}?user_id=eq.${a.id}`, { method: "PATCH", headers: json, body: JSON.stringify(change) }),
        await fetch(`${rest}?user_id=eq.${a.id}`, { method: "DELETE", headers: json }),
        await fetch(rest, { method: "POST", headers: json, body: JSON.stringify(change) }),
      ];
      for (const response of replies) {
        expect(response.status).toBe(401);
        expect(await response.text()).not.toContain(a.id);
      }
    }
    expect([await snapshot(a), await snapshot(b)]).toEqual(before);
  });

  it("cannot call a database function through the API", async () => {
    const response = await fetch(`${local.url}/rest/v1/rpc/verify_capture_token`, {
      method: "POST",
      headers: { apikey: local.anonKey, ...bearer(), "content-type": "application/json" },
      body: JSON.stringify({ p_token_hash: sha256(tokenA.token), p_per_minute: 60, p_per_day: 300 }),
    });
    expect(response.status).toBe(401);
  });

  it("cannot download, list, overwrite or delete files in its owner's folder", async () => {
    const storage = `${local.url}/storage/v1`;
    // The file as stored, sealed (USE-143): no reply may carry it.
    const stored = Buffer.from(await (await admin.storage.from("items").download(a.filePath)).data!.arrayBuffer());
    for (const headers of [{ apikey: local.anonKey, ...bearer() }, { apikey: tokenA.token, ...bearer() }]) {
      const replies = [
        await fetch(`${storage}/object/items/${a.filePath}`, { headers }),
        await fetch(`${storage}/object/authenticated/items/${a.filePath}`, { headers }),
        await fetch(`${storage}/object/public/items/${a.filePath}`, { headers }),
        await fetch(`${storage}/object/info/items/${a.filePath}`, { headers }),
        await fetch(`${storage}/object/list/items`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ prefix: a.id }) }),
        await fetch(`${storage}/object/sign/items/${a.filePath}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ expiresIn: 60 }) }),
        await fetch(`${storage}/object/upload/sign/items/${a.id}/${randomUUID()}.png`, { method: "POST", headers }),
        // With the one label the bucket takes (USE-143), so a refusal is about who is asking.
        await fetch(`${storage}/object/items/${a.id}/${randomUUID()}.png`, { method: "POST", headers: { ...headers, "content-type": SEALED_LABEL }, body: PNG as BodyInit }),
        await fetch(`${storage}/object/items/${a.filePath}`, { method: "PUT", headers: { ...headers, "content-type": SEALED_LABEL }, body: PNG as BodyInit }),
        await fetch(`${storage}/object/items/${a.filePath}`, { method: "DELETE", headers }),
      ];
      for (const response of replies) {
        expect(response.ok, response.url).toBe(false);
        expect(response.status, response.url).toBeGreaterThanOrEqual(400);
        const bytes = Buffer.from(await response.arrayBuffer());
        expect(bytes.includes(PNG) || bytes.includes(stored), response.url).toBe(false);
        expect(bytes.toString("utf8"), response.url).not.toContain(path.basename(a.filePath));
      }
    }
    expect(await filesOf(a)).toEqual([a.filePath]);
    const still = await admin.storage.from("items").download(a.filePath);
    // Stored sealed since USE-143: it still opens to the same picture.
    expect((await openStoredImage(a.id, a.imageItemId, Buffer.from(await still.data!.arrayBuffer()))).equals(PNG)).toBe(true);
  });

  it("is not a session for the sign-in service", async () => {
    for (const route of ["user", "logout", "factors"]) {
      const response = await fetch(`${local.url}/auth/v1/${route}`, { method: route === "user" ? "GET" : "POST", headers: { apikey: local.anonKey, ...bearer() } });
      expect(response.ok, route).toBe(false);
    }
  });

  // Built from the files under src/app/api/, so a route added later is covered
  // without editing this test.
  const apiRoot = fileURLToPath(new URL("../../src/app/api", import.meta.url));
  const routeFiles = readdirSync(apiRoot, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /^route\.(ts|tsx|js|mjs)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
  const routePathOf = (file: string) =>
    "/api/" +
    path
      .relative(apiRoot, path.dirname(file))
      .split(path.sep)
      .filter((part) => part && !/^\(.*\)$/.test(part))
      // A dynamic segment gets a real id of the owner's, the most useful thing to try.
      .map((part) => (/^\[.*\]$/.test(part) ? a.itemId : part))
      .join("/");
  const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
  const CAPTURE_ROUTES = ["/api/capture", "/api/capture/upload"];

  it("finds the app's route handlers", () => {
    const found = routeFiles.map((file) => path.relative(apiRoot, path.dirname(file)).split(path.sep).join("/"));
    expect(found).toEqual(expect.arrayContaining(["capture", "capture/upload", "worker/run", "items", "session", "search"]));
  });

  // The two routes that read for a session. Named here as well as found by
  // the walk below, so that removing a file cannot make this pass.
  it.each(["/api/items", "/api/session"])("cannot read through GET %s: refused by the proxy, and by the route itself, with or without the account header", async (routePath) => {
    const file = routeFiles.find((found) => routePathOf(found) === routePath);
    expect(file, routePath).toBeDefined();
    const { GET } = (await import(/* @vite-ignore */ file!)) as { GET: (request: Request) => Promise<Response> };
    const replies: string[] = [];
    for (const account of [undefined, a.id, b.id]) {
      const headers = { host: HOST, ...bearer(), ...(account ? { "x-tuckaway-account": account } : {}) };
      const gate = await proxy(new NextRequest(`${SITE}${routePath}`, { method: "GET", headers }));
      expect(gate.headers.get("x-middleware-next"), `proxy, ${routePath}`).not.toBe("1");
      replies.push(await show(gate));
      // Past the proxy, as if it were not there: the route wants a session too.
      const direct = await withJar(undefined, () => GET(new NextRequest(`${SITE}${routePath}`, { method: "GET", headers })));
      replies.push(await show(direct));
    }
    expect(new Set(replies)).toEqual(new Set([UNAUTHORIZED]));
    // And the same routes do answer the owner's session, so the refusals above mean something.
    const own = await withJar(a.jar, () => GET(new NextRequest(`${SITE}${routePath}`, { method: "GET", headers: { host: HOST, cookie: cookieHeader(a.jar), "x-tuckaway-account": a.id } })));
    expect([200, 204]).toContain(own.status);
  });

  // Search reads everything its owner saved, so it is named here as well as
  // found by the walk below. A token must not search (USE-20).
  it("cannot search through POST /api/search: refused by the proxy, and by the route itself, with or without the account header", async () => {
    const { POST } = await import("@/app/api/search/route");
    const post = (headers: Record<string, string>) =>
      new NextRequest(`${SITE}/api/search`, { method: "POST", headers: { host: HOST, origin: SITE, "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers }, body: JSON.stringify({ q: "seed" }) });
    const replies: string[] = [];
    for (const account of [undefined, a.id, b.id]) {
      const headers = { ...bearer(), ...(account ? { "x-tuckaway-account": account } : {}) };
      const gate = await proxy(post(headers));
      expect(gate.headers.get("x-middleware-next"), "proxy").not.toBe("1");
      replies.push(await show(gate));
      // Past the proxy, as if it were not there: the route wants a session too.
      replies.push(await show(await withJar(undefined, () => POST(post(headers)))));
    }
    expect(new Set(replies)).toEqual(new Set([UNAUTHORIZED]));
    // The same request with the owner's session is answered, so the refusals above mean something.
    // No embedding model for this one search, so nothing is counted for it either.
    const model = process.env.AI_EMBED_PROVIDER;
    delete process.env.AI_EMBED_PROVIDER;
    const own = await withJar(a.jar, () => POST(post({ cookie: cookieHeader(a.jar), "x-tuckaway-account": a.id })));
    if (model !== undefined) process.env.AI_EMBED_PROVIDER = model;
    expect(own.status).toBe(200);
    expect((await own.json()).owner).toBe(a.id);
    // And the token did not count a search against anyone.
    const counted = await admin.from("usage").select("search_embeddings").in("user_id", [a.id, b.id]);
    expect((counted.data ?? []).every((row) => row.search_embeddings === 0)).toBe(true);
  });

  it("is refused by every app route handler except the two capture routes, the worker route included", async () => {
    const before = [await snapshot(a), await snapshot(b)];
    let tried = 0;
    for (const file of routeFiles) {
      const routePath = routePathOf(file);
      if (CAPTURE_ROUTES.includes(routePath)) continue;
      const handlers = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
      for (const method of METHODS) {
        const handler = handlers[method];
        if (typeof handler !== "function") continue;
        const withBody = method !== "GET" && method !== "HEAD";
        const request = new NextRequest(`${SITE}${routePath}`, {
          method,
          headers: { host: HOST, ...bearer(), ...(withBody ? { "content-type": "application/json" } : {}) },
          body: withBody ? JSON.stringify({ kind: "note", note: "planted" }) : undefined,
        });
        const gate = await proxy(request);
        const response: Response =
          gate.headers.get("x-middleware-next") === "1"
            ? await withJar(undefined, () => (handler as (request: Request, context: unknown) => Promise<Response>)(request, { params: Promise.resolve({ id: a.itemId }) }))
            : gate;
        tried += 1;
        expect([401, 403, 404, 405], `${method} ${routePath} answered ${response.status}`).toContain(response.status);
        const text = await response.text();
        expect(text, `${method} ${routePath}`).not.toContain(a.id);
        expect(text, `${method} ${routePath}`).not.toContain("secret");
      }
    }
    // The worker route answers GET and POST.
    expect(tried).toBeGreaterThanOrEqual(2);
    expect([await snapshot(a), await snapshot(b)]).toEqual(before);
  });

  // Each capture route also answers GET since USE-172 (decision 209): the
  // warm-up, which is handed no request, so nothing a token sends reaches it.
  // What it answers a real token, and that it neither counts the token's use
  // nor marks it used, is checked against the built app, because it waits for
  // a real request (tests/built/warm-up.test.ts).
  it("can only save through the two capture routes: POST, and the warm-up's GET, which is handed nothing", async () => {
    const found = routeFiles.filter((file) => CAPTURE_ROUTES.includes(routePathOf(file)));
    expect(found.map(routePathOf).sort()).toEqual(CAPTURE_ROUTES);
    for (const file of found) {
      const handlers = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
      expect(METHODS.filter((method) => typeof handlers[method] === "function"), file).toEqual(["GET", "POST"]);
      expect((handlers.GET as () => Promise<Response>).length, file).toBe(0);
    }
  });

  it.each(["/", "/settings", "/items", `/items/x`, "/api", "/api/items", "/api/capture/x", "/api/tokens", "/sign-in/x"])(
    "is turned away by the proxy from %s like any signed-out caller",
    async (routePath) => {
      const request = new NextRequest(`${SITE}${routePath}`, { headers: { host: HOST, ...bearer() } });
      const response = await proxy(request);
      expect(response.headers.get("x-middleware-next")).toBeNull();
      if (routePath.startsWith("/api")) expect(await show(response)).toBe(UNAUTHORIZED);
      else expect(response.headers.get("location")).toContain("/sign-in");
    },
  );

  it("cannot manage tokens: the server functions want a session, not a token", async () => {
    // A token request carries no cookie, so this is what those functions see.
    expect(await withJar(undefined, () => revokeToken(a.id, tokenA.id))).toEqual({ ok: false, error: "signed_out" });
    // And beside the owner's own valid cookie, a token is refused before the session is looked at.
    const bearer = { ...PAGE_HEADERS, authorization: `Bearer ${tokenA.token}` };
    expect(await withJar(a.jar, () => revokeToken(a.id, tokenA.id), bearer)).toEqual({ ok: false, error: "forbidden" });
    expect((await admin.from("capture_tokens").select("revoked_at").eq("id", tokenA.id).single()).data?.revoked_at).toBeNull();
  });
});

describe("logs", () => {
  it("never hold a token, a hash or an Authorization header, whatever the outcome", async () => {
    const revoked = await issue(a, "lost");
    await revoke(a, revoked.id);
    const stray = generateToken();
    const { id } = await (await reserve({ contentType: "image/png", size: PNG.byteLength }, { token: tokenA.token })).json();
    const replies = [
      await capture({ kind: "image", id, contentType: "image/png" }, { token: tokenA.token }),
      await capture({ kind: "link", url: "https://example.com/" }, { token: tokenA.token }),
      await capture({ kind: "note", note: "x", id: b.itemId }, { token: tokenA.token }),
      await capture({ kind: "note", note: "" }, { token: tokenA.token }),
      await capture({ kind: "note", note: "x" }, { token: stray }),
      await capture({ kind: "note", note: "x" }, { token: revoked.token }),
      await capture({ kind: "note", note: "x" }, { token: `${tokenA.token}!` }),
      await reserve({ contentType: "image/gif", size: 5 }, { token: tokenA.token }),
    ];
    process.env.CAPTURE_TOKEN_DAILY_CAP = "0";
    replies.push(await capture({ kind: "note", note: "x" }, { token: tokenA.token }));
    process.env.CAPTURE_TOKEN_DAILY_CAP = "many";
    replies.push(await capture({ kind: "note", note: "x" }, { token: tokenA.token }));
    // The GIF upload is refused as 415 since USE-101: the type is the request's own Content-Type.
    expect(replies.map((response) => response.status)).toEqual([201, 201, 409, 400, 401, 401, 401, 415, 429, 500]);

    const texts = await Promise.all(replies.map(async (response) => `${[...response.headers].join(" ")} ${await response.text()}`));
    // The bad setting is named once per process, in fixed text, so it is here
    // only if no earlier test set one. It is checked for secrets below like
    // every other line, then set aside: it is not a request.
    const fixed = logged.filter((line) => line.startsWith("CAPTURE_TOKEN_DAILY_CAP "));
    expect(fixed.length).toBeLessThanOrEqual(1);
    for (const line of fixed) expect(line).not.toContain("many");
    const requests = logged.filter((line) => !fixed.includes(line));
    // One line per request, the upload at the top included.
    expect(requests).toHaveLength(11);
    const secrets = [tokenA.token, revoked.token, stray].flatMap((token) => [token, token.slice(4), sha256(token)]);
    for (const text of [...texts, ...logged]) {
      for (const secret of [...secrets, "tka_", "Bearer", "authorization"]) expect(text).not.toContain(secret);
      // Nor who the owner is.
      expect(text).not.toContain(a.id);
    }
    expect(requests.map((line) => JSON.parse(line).auth)).toEqual(["token", "token", "token", "token", "token", undefined, undefined, undefined, "token", "token", undefined]);
  });
});
