import { describe, expect, it } from "vitest";

import { recordImageRequests } from "@/lib/limits/requests-testing";
import type { OwnImage } from "@/lib/storage/read-own-image";

import { FILE } from "../../../tests/storage-path-cases";
import { fakeSupabase, ID, OTHER, storedRow, USER, type FakeOptions } from "./detail-testing";
import { handleItemImage, handleItemImageHead, IMAGE_MAX_AGE_SECONDS, MAX_IMAGE_BYTES, type ImageDeps } from "./image-handler";

const ORIGIN = "https://tuckaway.example";
const PATH = `${USER}/${FILE}`;
const ETAG = '"a71e249086ead21c0daca1cbd69a4ec0"';
const NOT_FOUND = { error: "not_found", message: "There is nothing at this address." };
// A whole 1x1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const JPEG_HEAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0]);
const WEBP_HEAD = new Uint8Array([...Buffer.from("RIFF"), 20, 0, 0, 0, ...Buffer.from("WEBPVP8 ")]);
const HTML = Buffer.from("<!doctype html><script>alert(document.cookie)</script>");

const imageRow = (change: Record<string, unknown> = {}) => storedRow({ kind: "image", source_url: null, file_path: PATH, ...change });

/** A body that hands out `chunks` one at a time, and says whether it was let go. */
function body(...chunks: Uint8Array[]) {
  const state = { cancelled: false, pulled: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks[state.pulled++];
      if (next) controller.enqueue(next);
      else controller.close();
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

type Setup = FakeOptions & { signedIn?: boolean; read?: OwnImage | (() => OwnImage); verdicts?: Parameters<typeof recordImageRequests>[0] };

function setup(options: Setup = {}) {
  const { supabase, calls } = fakeSupabase({ rows: options.rows ?? [imageRow()] });
  const events: string[] = [];
  const lines: string[] = [];
  const counted = recordImageRequests(options.verdicts, events);
  const asked: { path: string; ifNoneMatch: string | null }[] = [];
  let clock = 1000;
  const deps: ImageDeps = {
    authenticate: async () => (options.signedIn === false ? null : { userId: USER, supabase }),
    takeImage: counted.take,
    readImage: async (_who, path, ifNoneMatch) => {
      events.push("read_image");
      asked.push({ path, ifNoneMatch });
      const read = options.read ?? { status: 200, etag: ETAG, length: PNG.byteLength, body: body(PNG).stream };
      return typeof read === "function" ? read() : read;
    },
    log: (line) => lines.push(line),
    now: () => (clock += 5),
  };
  return { deps, calls, events, lines, units: counted.units, asked };
}

function ask(deps: ImageDeps, options: { id?: unknown; query?: string; headers?: Record<string, string> } = {}): Promise<Response> {
  const id = "id" in options ? options.id : ID;
  const request = new Request(`${ORIGIN}/api/items/${ID}/image${options.query ?? ""}`, { headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "image", ...options.headers } });
  return handleItemImage(request, id, deps);
}

async function whole(response: Response) {
  return { status: response.status, body: await response.text(), headers: [...response.headers].sort() };
}

describe("GET /api/items/[id]/image (USE-130)", () => {
  it("counts one unit, reads the item with the session, then its file, and sends the bytes typed by the bytes", async () => {
    const { deps, events, units, asked, calls, lines } = setup({ read: { status: 200, etag: ETAG, length: PNG.byteLength, body: body(PNG.subarray(0, 5), PNG.subarray(5)).stream } });
    const response = await ask(deps);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
    expect(events).toEqual(["take_image_request", "read_image"]);
    expect(units).toEqual([1]);
    expect(calls.filters).toEqual([`id=${ID}`, `user_id=${USER}`]);
    expect(asked).toEqual([{ path: PATH, ifNoneMatch: null }]);
    expect(calls.storage).toEqual([]);
    // A picture shown is not worth a log line.
    expect(lines).toEqual([]);
  });

  it("sends the headers that keep the bytes a private picture and never a page", async () => {
    const { deps } = setup();
    const response = await ask(deps);
    expect(Object.fromEntries(response.headers)).toEqual({
      "cache-control": `private, max-age=${IMAGE_MAX_AGE_SECONDS}`,
      "content-length": String(PNG.byteLength),
      "content-security-policy": "default-src 'none'; img-src 'self'; sandbox",
      "content-type": "image/png",
      "cross-origin-resource-policy": "same-origin",
      etag: ETAG,
      "x-content-type-options": "nosniff",
    });
    expect(IMAGE_MAX_AGE_SECONDS).toBe(86_400);
  });

  it.each([
    ["a JPEG", JPEG_HEAD, "image/jpeg"],
    ["a WebP", WEBP_HEAD, "image/webp"],
  ])("types %s by its bytes, whatever its path says", async (_what, bytes, type) => {
    const { deps } = setup({ read: { status: 200, etag: null, length: bytes.byteLength, body: body(bytes).stream } });
    const response = await ask(deps);
    expect(response.headers.get("content-type")).toBe(type);
    expect(response.headers.get("etag")).toBeNull();
  });

  it("reads past a first chunk too short to tell the type", async () => {
    const { deps } = setup({ read: { status: 200, etag: ETAG, length: PNG.byteLength, body: body(PNG.subarray(0, 3), PNG.subarray(3, 9), PNG.subarray(9)).stream } });
    const response = await ask(deps);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("never sends a file that is not a picture: the not-found reply, as JSON, and the file is let go", async () => {
    const reference = await whole(await ask(setup({ rows: [] }).deps));
    // More of the file waits behind the first chunk, as for a large one.
    const file = body(HTML, HTML, HTML);
    const { deps, lines } = setup({ read: { status: 200, etag: ETAG, length: HTML.byteLength * 3, body: file.stream } });
    const response = await ask(deps);
    const got = await whole(response);
    expect(got).toEqual(reference);
    expect(got.body).not.toContain("script");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(file.state.cancelled).toBe(true);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "image", itemId: ID, kind: "image", outcome: "not_an_image" });
  });

  it("answers the browser's copy 304 with its ETag and the same caching, and no body", async () => {
    const { deps, asked } = setup({ read: { status: 304, etag: ETAG } });
    const response = await ask(deps, { headers: { "if-none-match": ETAG } });
    expect(response.status).toBe(304);
    expect(response.headers.get("etag")).toBe(ETAG);
    expect(response.headers.get("cache-control")).toBe(`private, max-age=${IMAGE_MAX_AGE_SECONDS}`);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe("");
    expect(asked).toEqual([{ path: PATH, ifNoneMatch: ETAG }]);
  });

  it("never sends more than the length storage declared", async () => {
    const { deps } = setup({ read: { status: 200, etag: ETAG, length: PNG.byteLength, body: body(PNG, new Uint8Array(1000)).stream } });
    expect((await (await ask(deps)).arrayBuffer()).byteLength).toBe(PNG.byteLength);
  });

  it("ends the reply in an error when the file is shorter than declared, so no cut picture is kept as whole", async () => {
    const { deps } = setup({ read: { status: 200, etag: ETAG, length: PNG.byteLength + 100, body: body(PNG).stream } });
    const response = await ask(deps);
    expect(response.status).toBe(200);
    await expect(response.arrayBuffer()).rejects.toThrow();
  });

  it("answers 500 for a file larger than the bucket allows, and lets it go", async () => {
    const file = body(PNG);
    const { deps, units } = setup({ read: { status: 200, etag: ETAG, length: MAX_IMAGE_BYTES + 1, body: file.stream } });
    expect((await ask(deps)).status).toBe(500);
    expect(file.state.cancelled).toBe(true);
    expect(units).toEqual([1]);
  });

  it.each([
    [262_144, [1]],
    [262_145, [1, 1]],
    [1_048_576, [1, 3]],
    [10 * 1024 * 1024, [1, 39]],
  ])("counts a file of %i bytes in 256 KiB units: %j", async (length, expected) => {
    const bytes = new Uint8Array(length);
    bytes.set(PNG);
    const { deps, units } = setup({ read: { status: 200, etag: ETAG, length, body: body(bytes).stream } });
    const response = await ask(deps);
    expect(response.status).toBe(200);
    await response.arrayBuffer();
    expect(units).toEqual(expected);
  });

  it("answers 429 with Retry-After over the limit, and reads nothing", async () => {
    const { deps, events, lines } = setup({ verdicts: [{ outcome: "slow_down", retryAfter: 48 }] });
    const response = await ask(deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("48");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ error: "slow_down", retryAfter: 48 });
    expect(events).toEqual(["take_image_request"]);
    expect(JSON.parse(lines[0]).outcome).toBe("slow_down");
  });

  it("answers 429 and lets the file go when a larger file's extra units pass the limit", async () => {
    const bytes = new Uint8Array(600_000);
    bytes.set(PNG);
    const file = body(bytes);
    const { deps, units } = setup({ verdicts: [{ outcome: "allowed" }, { outcome: "slow_down", retryAfter: 30 }], read: { status: 200, etag: ETAG, length: bytes.byteLength, body: file.stream } });
    const response = await ask(deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(Buffer.from(await response.arrayBuffer()).includes(PNG)).toBe(false);
    expect(units).toEqual([1, 2]);
    expect(file.state.cancelled).toBe(true);
  });

  it("answers signed out when the database refused the session at the count", async () => {
    const { deps, events } = setup({ verdicts: [{ outcome: "signed_out" }] });
    expect((await ask(deps)).status).toBe(401);
    expect(events).toEqual(["take_image_request"]);
  });

  it("answers 401 with no session, and counts and reads nothing", async () => {
    const { deps, events, calls } = setup({ signedIn: false });
    const response = await ask(deps);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    expect(events).toEqual([]);
    expect(calls.reads).toBe(0);
  });

  it("refuses a capture token's Bearer header before the session is looked at", async () => {
    const { deps, events, calls } = setup();
    let looked = false;
    const authenticate = deps.authenticate;
    deps.authenticate = async () => ((looked = true), authenticate());
    const response = await ask(deps, { headers: { authorization: "Bearer tka_0000000000000000000000000000000000000000000" } });
    expect(response.status).toBe(401);
    expect(looked).toBe(false);
    expect(events).toEqual([]);
    expect(calls.reads).toBe(0);
  });

  it.each(["cross-site", "same-site", "none"])("refuses a request from another site (%s), before counting", async (site) => {
    const { deps, events } = setup();
    const response = await ask(deps, { headers: { "sec-fetch-site": site } });
    expect(response.status).toBe(403);
    expect(events).toEqual([]);
  });

  it.each(["document", "iframe", "frame", "embed", "object", "script", "style", "worker", "sharedworker", "serviceworker", "audio", "video", "track", "font", "manifest", "report", "xslt"])(
    "refuses a request made for a %s, before counting",
    async (destination) => {
      const { deps, events } = setup();
      const response = await ask(deps, { headers: { "sec-fetch-dest": destination } });
      expect(response.status).toBe(403);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(events).toEqual([]);
    },
  );

  it("serves the page's own <img>, its own fetch, and a request that names no destination", async () => {
    for (const headers of [{ "sec-fetch-dest": "image" }, { "sec-fetch-dest": "empty" }, {}] as Record<string, string>[]) {
      const { deps } = setup();
      const request = new Request(`${ORIGIN}/api/items/${ID}/image`, { headers });
      expect((await handleItemImage(request, ID, deps)).status, JSON.stringify(headers)).toBe(200);
    }
  });

  it("refuses a page drawn for another account, before counting", async () => {
    const { deps, events } = setup();
    const response = await ask(deps, { headers: { "x-tuckaway-account": OTHER } });
    expect(response.status).toBe(409);
    expect(events).toEqual([]);
  });

  it.each(["?size=small", `?path=${OTHER}/${FILE}`, `?user_id=${OTHER}`, "?x", "?="])("refuses a parameter (%s), before counting", async (query) => {
    const { deps, events } = setup();
    const response = await ask(deps, { query });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("unknown_parameter");
    expect(events).toEqual([]);
  });

  it("gives one reply, the same in status, body and headers, for every item with no picture behind it", async () => {
    const reference = await whole(await ask(setup({ rows: [] }).deps));
    expect(reference.status).toBe(404);
    expect(JSON.parse(reference.body)).toEqual(NOT_FOUND);
    expect(reference.headers).toContainEqual(["cache-control", "private, no-store"]);
    const cases: Setup[] = [
      { rows: [storedRow({ kind: "note" })] },
      { rows: [storedRow({ kind: "link", file_path: PATH })] },
      { rows: [imageRow({ file_path: null })] },
      { rows: [imageRow({ file_path: `${OTHER}/${FILE}` })] },
      { rows: [imageRow({ file_path: `${USER}/photo.png` })] },
      { read: "missing" },
      { read: "refused" },
    ];
    for (const options of cases) {
      const { deps } = setup(options);
      expect(await whole(await ask(deps)), JSON.stringify(options.rows ?? options.read)).toEqual(reference);
    }
    for (const id of [OTHER, "NOT-AN-ID", ID.toUpperCase(), undefined, 7]) {
      const { deps } = setup({ rows: [] });
      expect(await whole(await ask(deps, { id })), String(id)).toEqual(reference);
    }
  });

  it("asks storage nothing for an item whose path is not the caller's own picture", async () => {
    for (const path of [`${OTHER}/${FILE}`, `${USER}/../${OTHER}/${FILE}`, `${USER}/sub/${FILE}`]) {
      const { deps, asked } = setup({ rows: [imageRow({ file_path: path })] });
      expect((await ask(deps)).status).toBe(404);
      expect(asked).toEqual([]);
    }
  });

  it("answers 500 with a fixed message when storage or the database fails, and logs nothing of either", async () => {
    for (const options of [{ read: "failed" as const }, { rows: new Error("row holds secret-note-text") }, { read: () => { throw new Error(`storage failed for ${PATH}`); } }]) {
      const { deps, lines } = setup(options);
      const response = await ask(deps);
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const text = await response.text();
      expect(JSON.parse(text).error).toBe("server_error");
      expect(text + lines.join()).not.toMatch(/secret|storage failed/);
      expect(lines.join()).not.toContain(FILE);
    }
  });

  it("logs ids and outcomes only, never the path, the ETag, the size or the request's own text", async () => {
    const lines: string[] = [];
    for (const options of [{ read: "missing" as const }, { rows: [] }, { verdicts: [{ outcome: "slow_down" as const, retryAfter: 9 }] }]) {
      const made = setup(options);
      await ask(made.deps, { id: "REQUEST-TEXT-SECRET", headers: { "if-none-match": ETAG } });
      await ask(made.deps, { headers: { "if-none-match": ETAG } });
      lines.push(...made.lines);
    }
    for (const line of lines) expect(Object.keys(JSON.parse(line)).every((key) => ["source", "event", "itemId", "kind", "outcome", "ms"].includes(key))).toBe(true);
    const all = lines.join("\n");
    expect(all).not.toMatch(/SECRET|a71e2490|png|\d{3,}\b(?!,)/);
    expect(all).not.toContain(USER);
    expect(all).not.toContain(FILE);
  });
});

describe("HEAD /api/items/[id]/image", () => {
  it("answers 405, naming GET, so no file is read to send none of it", () => {
    const response = handleItemImageHead();
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });
});
