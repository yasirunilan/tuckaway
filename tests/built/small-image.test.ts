import { randomUUID } from "node:crypto";
import { request } from "node:http";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { CAMERA_LATITUDE, CAMERA_TIMES, cameraJpeg, cameraWebp, makeExtendedWebp, WEBP_SAMPLE } from "@/lib/worker/enrichers/image-samples";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, PNG, sealedFor } from "../db/helpers";
import { openStoredSmallImage, SEALED_LABEL, sealImage } from "../db/sealed-files";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The small copy's endpoint, POST /api/items/[id]/small-image, through the
// real server (USE-115, decision 165, threats 250 to 252): the browser sends
// the copy it made after a save, or after the item page showed the picture,
// and the server checks it, takes its metadata out, seals it for its own
// field and records it. The server here runs with the run's made-up main key,
// so the stored copy opens here with tests/db/sealed-files.ts, and with the
// secret key, so the image route can then serve it. The order of the checks
// and every answer's code are in src/lib/items/small-image-handler.test.ts;
// the cross-account cases are in tests/db/small-images.test.ts.
// Needs `pnpm build` (against the local stack) and the local Supabase stack.

const local = inject("supabase");
let app: BuiltApp;
let owner: SessionUser;
let other: SessionUser;
const MARKER = "MADE-UP-USE-115-BUILT-MARKER";

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer };

function send(pathname: string, options: { method?: string; headers?: Record<string, string>; body?: Uint8Array } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const base = new URL(app.base);
    const headers: Record<string, string> = { ...options.headers };
    if (options.body) headers["content-length"] = String(options.body.byteLength);
    const req = request({ host: base.hostname, port: base.port, path: pathname, method: options.method ?? "GET", headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end(options.body ? Buffer.from(options.body) : undefined);
  });
}

/** The headers the app's own page sends with `user`'s session. */
const asPage = (user: SessionUser, extra: Record<string, string> = {}) => ({
  cookie: cookieHeader(user.jar),
  origin: app.base,
  "sec-fetch-site": "same-origin",
  "x-tuckaway-account": user.id,
  ...extra,
});

/** The small copy as the browser sends it. */
const sendSmall = (id: string, bytes: Uint8Array, headers: Record<string, string>) =>
  send(`/api/items/${id}/small-image`, { method: "POST", body: bytes, headers: { "content-type": "image/webp", ...headers } });

const json = (reply: Reply) => JSON.parse(reply.body.toString("utf8"));
const smallName = (user: SessionUser, id: string, extension = "webp") => `${user.id}/${id}.small.${extension}`;
const storedAt = async (name: string): Promise<Buffer | null> => {
  const { data } = await admin.storage.from("items").download(name);
  return data ? Buffer.from(await data.arrayBuffer()) : null;
};
const smallFilePath = async (id: string) => (await admin.from("items").select("small_file_path").eq("id", id).single()).data?.small_file_path ?? null;

/** An image item of `user`'s, its original stored sealed, as a confirmed save leaves it. */
async function picture(user: SessionUser): Promise<string> {
  const id = randomUUID();
  const original = `${user.id}/${id}.png`;
  expect((await admin.storage.from("items").upload(original, await sealImage(user.id, id, PNG), { contentType: SEALED_LABEL })).error).toBeNull();
  expect((await admin.from("items").insert({ id, user_id: user.id, kind: "image", status: "ready", file_path: original, skip_ai: true })).error).toBeNull();
  return id;
}

/** A note of `user`'s. */
async function note(user: SessionUser): Promise<string> {
  const id = randomUUID();
  const sealed = await sealedFor(user.id, "items.user_note", id, "a made-up note");
  expect((await admin.from("items").insert({ id, user_id: user.id, kind: "note", status: "ready", user_note_sealed: sealed, skip_ai: true })).error).toBeNull();
  return id;
}

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  owner = await signIn(await createUserWithData("built-small-owner"), { secure: true });
  other = await signIn(await createUserWithData("built-small-other"), { secure: true });
  await parkQueuedJobs(owner, other);
}, 60_000);

afterAll(async () => {
  await deleteUser(owner);
  await deleteUser(other);
  await app?.stop();
});

describe("POST /api/items/[id]/small-image on the built app (USE-115)", () => {
  it("refuses a request from another site with 403, and a capture token's Bearer header beside the session with 401, storing nothing", async () => {
    const id = await picture(owner);
    const crossSite = await sendSmall(id, WEBP_SAMPLE, asPage(owner, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
    expect(crossSite.status).toBe(403);
    expect(json(crossSite).error).toBe("forbidden_origin");
    const bearer = await sendSmall(id, WEBP_SAMPLE, asPage(owner, { authorization: "Bearer made-up-capture-token" }));
    expect(bearer.status).toBe(401);
    for (const reply of [crossSite, bearer]) expect(reply.headers["cache-control"]).toBe("private, no-store");
    expect(await storedAt(smallName(owner, id))).toBeNull();
    expect(await smallFilePath(id)).toBeNull();
  });

  it("answers 409 to a page drawn for another account, storing nothing", async () => {
    const id = await picture(owner);
    const reply = await sendSmall(id, WEBP_SAMPLE, asPage(owner, { "x-tuckaway-account": other.id }));
    expect(reply.status).toBe(409);
    expect(await storedAt(smallName(owner, id))).toBeNull();
  });

  it("answers 404 for another account's item and for a note or a link, storing nothing in either folder", async () => {
    const id = await picture(owner);
    const theirs = await sendSmall(id, WEBP_SAMPLE, asPage(other));
    expect(theirs.status).toBe(404);
    expect(json(theirs).error).toBe("not_found");
    for (const name of [smallName(owner, id), smallName(other, id)]) expect(await storedAt(name)).toBeNull();
    expect(await smallFilePath(id)).toBeNull();

    // The owner's own note and link: not pictures, so they have no small copy.
    for (const itemId of [await note(owner), owner.itemId]) {
      const reply = await sendSmall(itemId, WEBP_SAMPLE, asPage(owner));
      expect(reply.status).toBe(404);
      expect(json(reply).error).toBe("not_found");
      expect(await storedAt(smallName(owner, itemId))).toBeNull();
    }
  });

  it("answers 415 for a PNG, 413 for 61,441 bytes and 422 for a picture 401 pixels wide, storing nothing", async () => {
    const id = await picture(owner);
    const png = await sendSmall(id, PNG, asPage(owner, { "content-type": "image/png" }));
    expect(png.status).toBe(415);
    const big = await sendSmall(id, new Uint8Array(61_441), asPage(owner));
    expect(big.status).toBe(413);
    expect(json(big).error).toBe("body_too_large");
    const wide = await sendSmall(id, makeExtendedWebp({ width: 401, height: 8 }), asPage(owner));
    expect(wide.status).toBe(422);
    expect(json(wide).error).toBe("not_a_small_image");
    for (const extension of ["webp", "jpg", "png"]) expect(await storedAt(smallName(owner, id, extension))).toBeNull();
    expect(await smallFilePath(id)).toBeNull();
  });

  it.each([
    ["a camera JPEG", "image/jpeg", "jpg", () => cameraJpeg({ marker: MARKER, trailing: false })],
    ["a camera WebP", "image/webp", "webp", () => cameraWebp({ marker: MARKER, trailing: false })],
  ])("stores %s sealed for its own field, with its location, time and device (EXIF), XMP and comments taken out", async (_what, type, extension, make) => {
    const id = await picture(owner);
    const sent = Buffer.from(make());
    for (const part of [MARKER, ...CAMERA_TIMES, "xmpmeta", "51,30.43N"]) expect(sent.includes(Buffer.from(part)), part).toBe(true);
    const reply = await sendSmall(id, sent, asPage(owner, { "content-type": type }));
    expect(reply.status).toBe(201);
    expect(json(reply)).toEqual({ result: "attached" });
    expect(await smallFilePath(id)).toBe(smallName(owner, id, extension));
    const stored = (await storedAt(smallName(owner, id, extension)))!;
    expect(stored.includes(Buffer.from(MARKER))).toBe(false);
    const opened = await openStoredSmallImage(owner.id, id, stored);
    expect(opened.includes(Buffer.from(MARKER))).toBe(false);
    // The make, model, serial, datum, thumbnail, XMP and comments all carry the marker. Only the
    // orientation is kept of the EXIF (cleanStoredImage's list, threats 48, 134 and 252).
    for (const part of [...CAMERA_TIMES, "xmpmeta", "51,30.43N", "ns.adobe.com"]) expect(opened.includes(Buffer.from(part)), part).toBe(false);
    expect(opened.includes(Buffer.from(CAMERA_LATITUDE))).toBe(false);
    expect(opened.byteLength).toBeLessThan(sent.byteLength);
    expect((await admin.storage.from("items").info(smallName(owner, id, extension))).data?.contentType).toBe(SEALED_LABEL);
  });

  it("answers a second copy for the same item 409 exists, and keeps the first", async () => {
    const id = await picture(owner);
    expect((await sendSmall(id, WEBP_SAMPLE, asPage(owner))).status).toBe(201);
    const first = await storedAt(smallName(owner, id));
    const again = await sendSmall(id, cameraWebp({ marker: MARKER, trailing: false }), asPage(owner));
    expect(again.status).toBe(409);
    expect(json(again).error).toBe("exists");
    expect((await storedAt(smallName(owner, id)))!.equals(first!)).toBe(true);
  });

  it("answers 201 after a save through the app, and the home list's row then asks for ?size=small, which the image route serves", async () => {
    // Saved as the add button saves a picture: the upload, then the confirm.
    const id = randomUUID();
    const uploaded = await send(`/api/capture/upload?id=${id}`, { method: "POST", body: PNG, headers: { ...asPage(owner), "content-type": "image/png" } });
    expect(uploaded.status).toBe(201);
    const confirmed = await send("/api/capture", {
      method: "POST",
      body: Buffer.from(JSON.stringify({ kind: "image", id, contentType: "image/png", skipAi: true })),
      headers: { ...asPage(owner), "content-type": "application/json" },
    });
    expect(confirmed.status).toBe(201);

    const rowOf = async () => {
      const listed = await send("/api/items", { headers: asPage(owner) });
      expect(listed.status).toBe(200);
      return (json(listed).items as { id: string; thumbUrl: string | null }[]).find((row) => row.id === id);
    };
    // Before the copy: the placeholder, never the original's address.
    expect((await rowOf())?.thumbUrl).toBeNull();

    const reply = await sendSmall(id, WEBP_SAMPLE, asPage(owner));
    expect(reply.status).toBe(201);
    expect((await rowOf())?.thumbUrl).toBe(`/api/items/${id}/image?size=small`);

    const shown = await send(`/api/items/${id}/image?size=small`, { headers: { cookie: cookieHeader(owner.jar), "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" } });
    expect(shown.status).toBe(200);
    expect(shown.headers["content-type"]).toBe("image/webp");
    expect(shown.body.equals(Buffer.from(WEBP_SAMPLE))).toBe(true);
  });
});

describe("GET /api/items/[id]/image?size=small, as Next.js hands the address over (USE-115)", () => {
  const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
  afterAll(() => sql.end());

  // QA on PR #161, finding 4: Next.js tidies the address before the route
  // sees it, so `?size=small&` and `?size=%73mall` arrive as `?size=small`:
  // the same request, for the same session's own copy, counted the same.
  it("serves ?size=small& and ?size=%73mall as ?size=small, for the caller's own copy only, and refuses ?size=smal and ?size=small&x=1 with 400", async () => {
    const id = await picture(owner);
    expect((await sendSmall(id, WEBP_SAMPLE, asPage(owner))).status).toBe(201);
    const stored = (await storedAt(smallName(owner, id)))!.length;
    // The small copies' own count, which only take_small_image_file writes.
    // The whole allowance would also take the worker's reads of the picture
    // saved through the app above, which can land at any moment.
    const sentBytes = async () =>
      Number((await sql`select coalesce(month_sent_bytes, 0)::text as n from private.request_counts where user_id = ${owner.id} and kind = 'image'`)[0]?.n ?? 0);
    const ask = (user: SessionUser, query: string) =>
      send(`/api/items/${id}/image${query}`, { headers: { cookie: cookieHeader(user.jar), "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" } });

    const before = await sentBytes();
    const plain = await ask(owner, "?size=small");
    expect(plain.status).toBe(200);
    expect(plain.body.equals(Buffer.from(WEBP_SAMPLE))).toBe(true);
    for (const query of ["?size=small&", "?size=%73mall"]) {
      const reply = await ask(owner, query);
      expect(reply.status, query).toBe(200);
      expect(reply.headers["content-type"], query).toBe("image/webp");
      expect(reply.body.equals(plain.body), query).toBe(true);
      expect((await ask(other, query)).status, `${query}, another account`).toBe(404);
    }
    // Each was counted as ?size=small is: the stored copy's length.
    expect(await sentBytes()).toBe(before + 3 * stored);

    for (const query of ["?size=smal", "?size=small&x=1"]) {
      const reply = await ask(owner, query);
      expect(reply.status, query).toBe(400);
      expect(json(reply).error, query).toBe("unknown_parameter");
    }
  });

  // Decision 173 for small copies (arch110's addendum on USE-115): the copy
  // is counted from storage's own record before storage is asked, and a
  // revalidation with its ETag is answered from that record, at no cost.
  it("counts exactly the copy's stored length for its first request, and answers a revalidation with its ETag 304 without growing month_sent_bytes", async () => {
    const id = await picture(owner);
    expect((await sendSmall(id, WEBP_SAMPLE, asPage(owner))).status).toBe(201);
    const stored = (await storedAt(smallName(owner, id)))!.length;
    const sentBytes = async () =>
      Number((await sql`select coalesce(month_sent_bytes, 0)::text as n from private.request_counts where user_id = ${owner.id} and kind = 'image'`)[0]?.n ?? 0);
    const ask = (headers: Record<string, string> = {}) =>
      send(`/api/items/${id}/image?size=small`, { headers: { cookie: cookieHeader(owner.jar), "sec-fetch-site": "same-origin", "sec-fetch-dest": "image", ...headers } });

    const before = await sentBytes();
    const first = await ask();
    expect(first.status).toBe(200);
    expect(first.body.equals(Buffer.from(WEBP_SAMPLE))).toBe(true);
    expect(await sentBytes()).toBe(before + stored);
    const etag = first.headers.etag;
    expect(typeof etag === "string" && /^"[^"]+"$/.test(etag)).toBe(true);
    for (const tag of [String(etag), `W/${String(etag)}`]) {
      const again = await ask({ "if-none-match": tag });
      expect(again.status, tag).toBe(304);
      expect(again.body.byteLength, tag).toBe(0);
      expect(again.headers.etag, tag).toBe(etag);
    }
    expect(await sentBytes()).toBe(before + stored);
  });
});
