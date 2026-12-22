import { describe, expect, it } from "vitest";

import { newWrappedCandidate, openAccountKey, sealFile, sealSmallFile } from "@/lib/crypto";
import { SMALL_IMAGE_STORED_MAX_BYTES } from "@/lib/images/small-size";
import { RequestCountError, type ImageFileVerdict, type SmallImageFileVerdict } from "@/lib/limits/requests";
import { recordImageFiles, recordImageRequests, recordSmallImageFiles } from "@/lib/limits/requests-testing";
import type { OwnImage } from "@/lib/storage/read-own-image";

import { FILE } from "../../../tests/storage-path-cases";
import { fakeSupabase, ID, OTHER, storedRow, USER, type FakeOptions } from "./detail-testing";
import { handleItemImage, handleItemImageHead, IMAGE_MAX_AGE_SECONDS, SMALL_QUERY, type ImageDeps } from "./image-handler";
import type { KeyAnswer } from "./sealed-read";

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

// The account's own made-up key, and another account's (USE-140).
const KEY = openAccountKey(USER, newWrappedCandidate(USER));
const OTHER_KEY = openAccountKey(OTHER, newWrappedCandidate(OTHER));
/** `bytes` as storage holds them since USE-140: sealed with the account's key, bound to the item. */
const sealed = (bytes: Uint8Array, key = KEY, itemId = ID) => sealFile(key, itemId, bytes);
const SEALED_PNG = sealed(PNG);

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

/** The route's first count: one rate unit, nothing sent (USE-166). */
const FIRST = { rate: 1, sent: 0 };

type StoredFile = Exclude<OwnImage, string>;
/** Storage's answer to the ranged read: the whole of `file` (USE-183). */
const stored = (file: Uint8Array, change: Partial<StoredFile> = {}): StoredFile => ({ etag: ETAG, length: file.byteLength, body: body(file).stream, rangeIgnored: false, ...change });

type Setup = FakeOptions & {
  signedIn?: boolean;
  read?: OwnImage | (() => OwnImage);
  verdicts?: Parameters<typeof recordImageRequests>[0];
  /** The file count's answers (USE-183). By default it covers the file `read` gives, at its own length. */
  file?: ImageFileVerdict[];
  /** The small copy's count's answers (USE-115), the same way. */
  small?: SmallImageFileVerdict[];
  key?: KeyAnswer | (() => never);
};

function setup(options: Setup = {}) {
  const { supabase, calls } = fakeSupabase({ rows: options.rows ?? [imageRow()] });
  const events: string[] = [];
  const lines: string[] = [];
  const counted = recordImageRequests(options.verdicts, events);
  const length = typeof options.read === "object" ? options.read.length : SEALED_PNG.byteLength;
  const files = recordImageFiles(options.file ?? [{ outcome: "allowed", bytes: length }], events);
  const smallFiles = recordSmallImageFiles(options.small ?? [{ outcome: "allowed", bytes: length }], events);
  const asked: { path: string; bytes: number }[] = [];
  let clock = 1000;
  const deps: ImageDeps = {
    authenticate: async () => (options.signedIn === false ? null : { userId: USER, supabase }),
    takeImage: counted.take,
    takeImageFile: files.take,
    takeSmallImageFile: smallFiles.take,
    readImage: async (_who, path, bytes) => {
      events.push("read_image");
      asked.push({ path, bytes });
      const read = options.read ?? stored(SEALED_PNG);
      return typeof read === "function" ? read() : read;
    },
    accountKey: async (who) => {
      events.push("account_key");
      expect(who.userId).toBe(USER);
      const key = options.key ?? KEY;
      return typeof key === "function" ? key() : key;
    },
    log: (line) => lines.push(line),
    now: () => (clock += 5),
  };
  return { deps, calls, events, lines, units: counted.units, files: files.asked, smallFiles: smallFiles.asked, asked };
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
  it("counts one unit, reads the item with the session, counts its file, reads no more than was counted, opens it with the account's key, and sends the picture typed by its bytes", async () => {
    const { deps, events, units, files, asked, calls, lines } = setup({ read: stored(SEALED_PNG, { body: body(SEALED_PNG.subarray(0, 5), SEALED_PNG.subarray(5)).stream }) });
    const response = await ask(deps);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
    expect(events).toEqual(["take_image_units", "take_image_file", "read_image", "account_key"]);
    // The file's own units are the database's to count (USE-183): the route makes no count after the read.
    expect(units).toEqual([FIRST]);
    expect(files).toEqual([{ itemId: ID, ifNoneMatch: null }]);
    expect(calls.filters).toEqual([`id=${ID}`, `user_id=${USER}`]);
    expect(asked).toEqual([{ path: PATH, bytes: SEALED_PNG.byteLength }]);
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
    ["a JPEG", JPEG_HEAD, "jpg", "image/jpeg"],
    ["a WebP", WEBP_HEAD, "webp", "image/webp"],
  ])("types %s by its opened bytes, at a path that names the same type", async (_what, bytes, extension, type) => {
    const file = sealed(bytes);
    const { deps } = setup({ rows: [imageRow({ file_path: `${USER}/${ID}.${extension}` })], read: stored(file, { etag: null }) });
    const response = await ask(deps);
    expect(response.headers.get("content-type")).toBe(type);
    expect(response.headers.get("etag")).toBeNull();
    expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
  });

  it("reads the whole file, in as many chunks as it comes, before it opens it", async () => {
    const chunks = [SEALED_PNG.subarray(0, 3), SEALED_PNG.subarray(3, 9), SEALED_PNG.subarray(9, 40), SEALED_PNG.subarray(40)];
    const { deps } = setup({ read: stored(SEALED_PNG, { body: body(...chunks).stream }) });
    const response = await ask(deps);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it.each([
    ["HTML", HTML],
    ["an SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
  ])("never sends %s that opens: the not-found reply, as JSON, and nothing of it", async (_what, bytes) => {
    const reference = await whole(await ask(setup({ rows: [] }).deps));
    const file = sealed(bytes);
    const { deps, lines } = setup({ read: stored(file) });
    const response = await ask(deps);
    const got = await whole(response);
    expect(got).toEqual(reference);
    expect(got.body).not.toContain("script");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(JSON.parse(lines[0])).toMatchObject({ event: "image", itemId: ID, kind: "image", outcome: "not_an_image" });
  });

  it.each([
    ["a PNG at a .jpg path", PNG, "jpg"],
    ["a JPEG at a .png path", JPEG_HEAD, "png"],
    ["a WebP at a .jpg path", WEBP_HEAD, "jpg"],
  ])("never sends %s: the type its bytes have must be the one its path names", async (_what, bytes, extension) => {
    const reference = await whole(await ask(setup({ rows: [] }).deps));
    const file = sealed(bytes);
    const { deps, lines } = setup({ rows: [imageRow({ file_path: `${USER}/${ID}.${extension}` })], read: stored(file) });
    expect(await whole(await ask(deps))).toEqual(reference);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "image", itemId: ID, outcome: "not_an_image" });
  });

  describe("a file that won't open (USE-140)", () => {
    const UNREADABLE = { error: "unreadable", message: "This image can't be read." };
    const plainPng = new Uint8Array(PNG);
    it.each([
      ["sealed for another item", () => sealed(PNG, KEY, OTHER)],
      ["sealed with another account's key", () => sealed(PNG, OTHER_KEY)],
      ["stored as a plain picture, as before USE-140", () => plainPng],
      ["changed after it was sealed", () => Buffer.concat([SEALED_PNG.subarray(0, -1), Buffer.of(SEALED_PNG.at(-1)! ^ 1)])],
      ["cut short to its first bytes", () => SEALED_PNG.subarray(0, 28)],
    ])("is answered 404 unreadable when it is %s, with nothing of the file, and one line for each log", async (_what, make) => {
      const file = make();
      const { deps, lines } = setup({ read: stored(file) });
      const response = await ask(deps);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("content-type")).toContain("application/json");
      const text = await response.text();
      expect(JSON.parse(text)).toEqual(UNREADABLE);
      expect(text).not.toContain("PNG");
      expect(lines.map((line) => JSON.parse(line))).toEqual([
        { source: "content", event: "unreadable", itemId: ID, code: "unreadable" },
        { source: "items", event: "image", itemId: ID, kind: "image", outcome: "unreadable", ms: expect.any(Number) },
      ]);
    });

    it.each(["account_key", "content_key"] as const)("is answered 404 unreadable when the key answers %s, after the whole file is read", async (code) => {
      const { deps, lines, events } = setup({ key: code });
      const response = await ask(deps);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(UNREADABLE);
      expect(events).toEqual(["take_image_units", "take_image_file", "read_image", "account_key"]);
      expect(JSON.parse(lines[0])).toEqual({ source: "content", event: "unreadable", itemId: ID, code });
    });

    it("answers 500 when the key can't be read at all, and sends nothing", async () => {
      const { deps } = setup({
        key: () => {
          throw new Error("key store said: secret");
        },
      });
      const response = await ask(deps);
      expect(response.status).toBe(500);
      expect((await response.json()).error).toBe("server_error");
    });
  });

  // USE-183: the database answers a revalidation from storage's own record
  // of the file, so storage is not asked for it. The 304 carries the tag a
  // 200 would, the stored file's, whatever form the browser sent it in
  // (RFC 9110, 15.4.5).
  it("answers the browser's copy 304 with the stored file's ETag and the same caching, and no body, and asks storage nothing and reads no key", async () => {
    for (const tag of [ETAG, `W/${ETAG}`]) {
      const { deps, asked, events, files } = setup({ file: [{ outcome: "not_modified", etag: ETAG }] });
      const response = await ask(deps, { headers: { "if-none-match": tag } });
      expect(response.status).toBe(304);
      expect(response.headers.get("etag"), tag).toBe(ETAG);
      expect(response.headers.get("cache-control")).toBe(`private, max-age=${IMAGE_MAX_AGE_SECONDS}`);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await response.text()).toBe("");
      expect(files).toEqual([{ itemId: ID, ifNoneMatch: tag }]);
      expect(asked).toEqual([]);
      expect(events).toEqual(["take_image_units", "take_image_file"]);
    }
  });

  // USE-166, the owner's decision 2: a revalidation sends no file, so it
  // makes the first count alone, which uses the rate and nothing of the
  // image allowance; the file's count answers it with nothing more counted.
  it("gives a 304 the stored tag as it is stored, and only when it is one checked ETag: storage's record is not trusted", async () => {
    for (const [stored, sent] of [
      [`W/${ETAG}`, `W/${ETAG}`],
      ["unquoted", null],
      ['"a"\r\nset-cookie: b=c', null],
      [`"${"a".repeat(201)}"`, null],
    ] as const) {
      const { deps } = setup({ file: [{ outcome: "not_modified", etag: stored }] });
      const response = await ask(deps, { headers: { "if-none-match": ETAG } });
      expect(response.status, stored).toBe(304);
      expect(response.headers.get("etag"), stored).toBe(sent);
      expect(response.headers.get("set-cookie"), stored).toBeNull();
    }
  });

  it("makes one count of its own for a 304, with no sent units", async () => {
    const { deps, units } = setup({ file: [{ outcome: "not_modified", etag: ETAG }] });
    expect((await ask(deps, { headers: { "if-none-match": ETAG } })).status).toBe(304);
    expect(units).toEqual([FIRST]);
  });

  it("passes the file's count one checked ETag, and nothing else the browser sent", async () => {
    for (const [sent, passed] of [
      [ETAG, ETAG],
      [`W/${ETAG}`, `W/${ETAG}`],
      [undefined, null],
      ["*", null],
      [`${ETAG}, "b"`, null],
      ["unquoted", null],
      [`"${"a".repeat(201)}"`, null],
    ] as const) {
      const { deps, files } = setup();
      expect((await ask(deps, { headers: sent === undefined ? {} : { "if-none-match": sent } })).status).toBe(200);
      expect(files, String(sent)).toEqual([{ itemId: ID, ifNoneMatch: passed }]);
    }
  });

  it("answers 500, sending nothing, when the file runs past the length storage declared", async () => {
    const { deps, events } = setup({ read: stored(SEALED_PNG, { body: body(SEALED_PNG, new Uint8Array(1000)).stream }) });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("server_error");
    expect(events).not.toContain("account_key");
  });

  it("answers 500, sending nothing, when the file is shorter than declared, so no cut picture is ever sent", async () => {
    const { deps, events } = setup({ read: stored(SEALED_PNG, { length: SEALED_PNG.byteLength + 100 }) });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("server_error");
    expect(events).not.toContain("account_key");
  });

  it("sends not one byte before the whole file has come and opened", async () => {
    // Storage hands over the first part, then waits: the route must not answer yet.
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        pulls++;
        if (pulls === 1) controller.enqueue(SEALED_PNG.subarray(0, 40));
        else if (pulls === 2) {
          await waiting;
          controller.enqueue(SEALED_PNG.subarray(40));
        } else controller.close();
      },
    });
    const { deps } = setup({ read: stored(SEALED_PNG, { body: stream }) });
    let answered = false;
    const reply = ask(deps).then((response) => ((answered = true), response));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answered).toBe(false);
    release();
    const response = await reply;
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("answers 500 for a file storage records outside the bucket's limit, and asks storage nothing", async () => {
    const { deps, asked, events, lines } = setup({ file: [{ outcome: "unusable" }] });
    expect((await ask(deps)).status).toBe(500);
    expect(asked).toEqual([]);
    expect(events).toEqual(["take_image_units", "take_image_file"]);
    expect(JSON.parse(lines[0])).toMatchObject({ itemId: ID, kind: "image", outcome: "too_large" });
  });

  it.each([262_144, 262_145, 1_048_576, 10 * 1024 * 1024])("asks storage for no more than the %i bytes the file's count covered, and serves them", async (length) => {
    const bytes = new Uint8Array(length - 29);
    bytes.set(PNG);
    const file = sealed(bytes);
    const { deps, asked, units } = setup({ read: stored(file) });
    const response = await ask(deps);
    expect(response.status).toBe(200);
    await response.arrayBuffer();
    expect(asked).toEqual([{ path: PATH, bytes: length }]);
    expect(units).toEqual([FIRST]);
  });

  it("serves a file smaller than was counted, at its own length", async () => {
    const { deps, asked } = setup({ file: [{ outcome: "allowed", bytes: SEALED_PNG.byteLength + 1000 }] });
    const response = await ask(deps);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
    expect(asked).toEqual([{ path: PATH, bytes: SEALED_PNG.byteLength + 1000 }]);
  });

  // USE-183, threat 258: a file that grew after its count is never taken.
  // The log says how storage answered, not which picture.
  it("answers 500 when storage holds a larger file than was counted, and logs a code alone", async () => {
    const { deps, events, lines } = setup({ read: "changed" });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("server_error");
    expect(events).toEqual(["take_image_units", "take_image_file", "read_image"]);
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "items", event: "image", outcome: "file_changed", ms: expect.any(Number) }]);
  });

  it("answers 500 and lets the body go when a read is longer than was counted, whatever the read said", async () => {
    const file = body(SEALED_PNG);
    const { deps, events, lines } = setup({ read: stored(SEALED_PNG, { body: file.stream }), file: [{ outcome: "allowed", bytes: SEALED_PNG.byteLength - 1 }] });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect(file.state.cancelled).toBe(true);
    expect(events).not.toContain("account_key");
    expect(JSON.parse(lines[0])).toEqual({ source: "items", event: "image", outcome: "file_changed", ms: expect.any(Number) });
  });

  it("serves the picture when storage sent the whole file and not the range, and logs that it did, with no id", async () => {
    const { deps, lines } = setup({ read: stored(SEALED_PNG, { rangeIgnored: true }) });
    const response = await ask(deps);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "items", event: "image", outcome: "range_ignored", ms: expect.any(Number) }]);
  });

  it("answers 429 with Retry-After over the limit, and reads nothing", async () => {
    const { deps, events, lines } = setup({ verdicts: [{ outcome: "slow_down", retryAfter: 48 }] });
    const response = await ask(deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("48");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ error: "slow_down", retryAfter: 48 });
    expect(events).toEqual(["take_image_units"]);
    expect(JSON.parse(lines[0]).outcome).toBe("slow_down");
  });

  // USE-183: the file's own count comes before storage is asked for it, so a
  // refusal there reads nothing. Before, storage had started to send the
  // file by the time its count refused it.
  it("answers 429 with Retry-After when the file's own count passes the limit, and asks storage nothing", async () => {
    const { deps, events, files, asked, lines } = setup({ file: [{ outcome: "slow_down", retryAfter: 30 }] });
    const response = await ask(deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ error: "slow_down", retryAfter: 30 });
    expect(events).toEqual(["take_image_units", "take_image_file"]);
    expect(files).toEqual([{ itemId: ID, ifNoneMatch: null }]);
    expect(asked).toEqual([]);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "image", itemId: ID, kind: "image", outcome: "slow_down" });
  });

  it("answers 429 data_budget when the file's own count finds the allowance reached, and asks storage nothing", async () => {
    const resetsAt = "2027-01-24T00:00:00.000Z";
    const { deps, events, asked, lines } = setup({ file: [{ outcome: "data_budget", retryAfter: 600, resetsAt }] });
    const response = await ask(deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("600");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ error: "data_budget", resetsAt });
    expect(events).toEqual(["take_image_units", "take_image_file"]);
    expect(asked).toEqual([]);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "image", itemId: ID, outcome: "data_budget" });
  });

  it("answers signed out when the database refused the session at the file's count, and asks storage nothing", async () => {
    const { deps, events, asked } = setup({ file: [{ outcome: "signed_out" }] });
    expect((await ask(deps)).status).toBe(401);
    expect(events).toEqual(["take_image_units", "take_image_file"]);
    expect(asked).toEqual([]);
  });

  it("answers a failed or late file count as it answers a failed first count, and asks storage nothing", async () => {
    const first = setup();
    first.deps.takeImage = async () => {
      throw new RequestCountError();
    };
    const reference = await whole(await ask(first.deps));
    expect(reference.status).toBe(500);
    for (const failure of [new RequestCountError(), new Error("database said: secret-note-text")]) {
      const { deps, events, asked, lines } = setup();
      deps.takeImageFile = async () => {
        events.push("take_image_file");
        throw failure;
      };
      expect(await whole(await ask(deps))).toEqual(reference);
      expect(events).toEqual(["take_image_units", "take_image_file"]);
      expect(asked).toEqual([]);
      expect(lines.join()).not.toContain("secret");
    }
  });

  // USE-166: the account is at its image allowance.
  it("answers 429 data_budget with Retry-After and the time, never cached, and reads neither the item nor the file", async () => {
    const resetsAt = "2027-01-24T00:00:00.000Z";
    const { deps, events, lines, calls, asked } = setup({ verdicts: [{ outcome: "data_budget", retryAfter: 86_400, resetsAt }] });
    const response = await ask(deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("86400");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await response.json()).toEqual({
      error: "data_budget",
      message: "This account's image allowance for this month is reached. Images can be loaded again after the time in resetsAt.",
      resetsAt,
    });
    expect(events).toEqual(["take_image_units"]);
    expect(calls.reads).toBe(0);
    expect(asked).toEqual([]);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "image", outcome: "data_budget" });
  });

  it("answers signed out when the database refused the session at the count", async () => {
    const { deps, events } = setup({ verdicts: [{ outcome: "signed_out" }] });
    expect((await ask(deps)).status).toBe(401);
    expect(events).toEqual(["take_image_units"]);
  });

  // USE-133: the file is read with the service key, so the session's count
  // and the session's item read are what tie that read to one account. USE-166
  // puts its per-account budget into the count and relies on this order.
  it("reads no file, and not the item, when the count turns the request away", async () => {
    for (const verdict of [
      { outcome: "slow_down" as const, retryAfter: 5 },
      { outcome: "signed_out" as const },
      { outcome: "data_budget" as const, retryAfter: 5, resetsAt: "2027-01-24T00:00:00.000Z" },
    ]) {
      const { deps, asked, files, calls } = setup({ verdicts: [verdict] });
      expect((await ask(deps)).status).not.toBe(200);
      expect(calls.reads, verdict.outcome).toBe(0);
      expect(files, verdict.outcome).toEqual([]);
      expect(asked, verdict.outcome).toEqual([]);
    }
  });

  it("reads no file when the session's own item read finds nothing, or fails", async () => {
    for (const rows of [[], new Error("database down")]) {
      const { deps, asked, files, events, calls } = setup({ rows });
      expect((await ask(deps)).status).toBe(rows instanceof Error ? 500 : 404);
      expect(calls.reads).toBe(1);
      expect(events).toEqual(["take_image_units"]);
      expect(files).toEqual([]);
      expect(asked).toEqual([]);
    }
  });

  it("counts before it reads the item, reads the item before it counts the file, and counts the file, with the session, before it asks storage", async () => {
    const order: string[] = [];
    const { deps, calls } = setup();
    const session = (await deps.authenticate())!.supabase;
    const take = deps.takeImage;
    const takeFile = deps.takeImageFile;
    const read = deps.readImage;
    deps.takeImage = async (supabase, units) => {
      order.push(`count, item reads ${calls.reads}`);
      return take(supabase, units);
    };
    deps.takeImageFile = async (supabase, itemId, ifNoneMatch) => {
      order.push(`file count, item reads ${calls.reads}, ${supabase === session ? "own client" : "another client"}`);
      return takeFile(supabase, itemId, ifNoneMatch);
    };
    deps.readImage = async (who, path, bytes) => {
      order.push(`file, item reads ${calls.reads}`);
      return read(who, path, bytes);
    };
    expect((await ask(deps)).status).toBe(200);
    expect(order).toEqual(["count, item reads 0", "file count, item reads 1, own client", "file, item reads 1"]);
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

  // USE-115: `?size=small` alone is accepted, exactly as written.
  it.each(["?size=big", "?size=Small", "?SIZE=small", "?size=small&x=1", "?x=1&size=small", "?size=small&size=small", "?size=", "?size", `?path=${OTHER}/${FILE}`, `?user_id=${OTHER}`, "?x", "?="])(
    "refuses a parameter (%s), before counting",
    async (query) => {
    const { deps, events } = setup();
    const response = await ask(deps, { query });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("unknown_parameter");
    expect(events).toEqual([]);
    },
  );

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
      { file: [{ outcome: "missing" }] },
      { read: "missing" },
      { read: "refused" },
    ];
    for (const options of cases) {
      const { deps } = setup(options);
      expect(await whole(await ask(deps)), JSON.stringify(options.rows ?? options.file ?? options.read)).toEqual(reference);
    }
    for (const id of [OTHER, "NOT-AN-ID", ID.toUpperCase(), undefined, 7]) {
      const { deps } = setup({ rows: [] });
      expect(await whole(await ask(deps, { id })), String(id)).toEqual(reference);
    }
  });

  it("asks storage nothing for an item whose path is not the caller's own picture", async () => {
    for (const path of [`${OTHER}/${FILE}`, `${USER}/../${OTHER}/${FILE}`, `${USER}/sub/${FILE}`]) {
      const { deps, asked, files } = setup({ rows: [imageRow({ file_path: path })] });
      expect((await ask(deps)).status).toBe(404);
      expect(files).toEqual([]);
      expect(asked).toEqual([]);
    }
  });

  it("answers 500 with a fixed message when storage or the database fails, and logs nothing of either", async () => {
    for (const options of [{ read: "failed" as const }, { read: "changed" as const }, { rows: new Error("row holds secret-note-text") }, { read: () => { throw new Error(`storage failed for ${PATH}`); } }]) {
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
    for (const options of [
      { read: "missing" as const },
      { read: "changed" as const },
      { read: () => stored(SEALED_PNG, { rangeIgnored: true }) },
      { rows: [] },
      { verdicts: [{ outcome: "slow_down" as const, retryAfter: 9 }] },
      { file: [{ outcome: "slow_down" as const, retryAfter: 9 }] },
      { file: [{ outcome: "unusable" as const }] },
    ] satisfies Setup[]) {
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

describe("GET /api/items/[id]/image?size=small (USE-115)", () => {
  const SMALL_PATH = `${USER}/${ID}.small.webp`;
  // A small WebP as the browser draws it, sealed for its own field.
  const SMALL_WEBP = Buffer.concat([Buffer.from(WEBP_HEAD), Buffer.alloc(200, 7)]);
  const sealedSmall = (bytes: Uint8Array, key = KEY, itemId = ID) => sealSmallFile(key, itemId, bytes);
  const SEALED_SMALL = sealedSmall(SMALL_WEBP);
  const smallRow = (change: Record<string, unknown> = {}) => imageRow({ small_file_path: SMALL_PATH, ...change });
  const askSmall = (deps: ImageDeps, options: { headers?: Record<string, string> } = {}) => ask(deps, { query: SMALL_QUERY, ...options });

  it("counts one unit first, reads the item, counts only its small copy by its stored length before storage is asked, reads no more than was counted, opens it for its own field and sends it", async () => {
    const { deps, events, units, files, smallFiles, asked, lines, calls } = setup({ rows: [smallRow()], read: stored(SEALED_SMALL) });
    const response = await askSmall(deps);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(SMALL_WEBP)).toBe(true);
    expect(events).toEqual(["take_image_units", "take_small_image_file", "read_image", "account_key"]);
    // One rate unit, nothing sent in 256 KiB units: the copy's own count takes its real size instead.
    expect(units).toEqual([FIRST]);
    expect(smallFiles).toEqual([{ itemId: ID, ifNoneMatch: null }]);
    expect(files).toEqual([]);
    expect(asked).toEqual([{ path: SMALL_PATH, bytes: SEALED_SMALL.byteLength }]);
    expect(calls.columns.join()).toContain("small_file_path");
    expect(lines).toEqual([]);
  });

  it("sends it with the original's headers: private for a day, its ETag, nosniff, the sandboxing policy and same-origin", async () => {
    const { deps } = setup({ rows: [smallRow()], read: stored(SEALED_SMALL) });
    const response = await askSmall(deps);
    expect(Object.fromEntries(response.headers)).toEqual({
      "cache-control": `private, max-age=${IMAGE_MAX_AGE_SECONDS}`,
      "content-length": String(SMALL_WEBP.byteLength),
      "content-security-policy": "default-src 'none'; img-src 'self'; sandbox",
      "content-type": "image/webp",
      "cross-origin-resource-policy": "same-origin",
      etag: ETAG,
      "x-content-type-options": "nosniff",
    });
  });

  it("sends a JPEG small copy at its .small.jpg name", async () => {
    const jpeg = Buffer.concat([Buffer.from(JPEG_HEAD), Buffer.alloc(100, 1)]);
    const { deps, asked } = setup({ rows: [smallRow({ small_file_path: `${USER}/${ID}.small.jpg` })], read: stored(sealedSmall(jpeg)) });
    const response = await askSmall(deps);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await response.arrayBuffer()).equals(jpeg)).toBe(true);
    expect(asked[0].path).toBe(`${USER}/${ID}.small.jpg`);
  });

  // Threat 250: no small copy, no picture. Never the original instead.
  it.each([
    ["an image item with no small copy", { small_file_path: null }],
    ["a row that does not say", {}],
    ["another item's small copy", { small_file_path: `${USER}/${OTHER}.small.webp` }],
    ["the item's small copy in another folder", { small_file_path: `${OTHER}/${ID}.small.webp` }],
    ["the original's own path", { small_file_path: PATH }],
    ["a small PNG", { small_file_path: `${USER}/${ID}.small.png` }],
    ["a climb", { small_file_path: `${USER}/../${OTHER}/${ID}.small.webp` }],
  ])("answers 404 not_found for %s, counting nothing more and reading no file", async (_what, change) => {
    const reference = await whole(await ask(setup({ rows: [] }).deps));
    const { deps, asked, events, units, lines } = setup({ rows: [imageRow(change)] });
    expect(await whole(await askSmall(deps))).toEqual(reference);
    expect(asked).toEqual([]);
    expect(events).toEqual(["take_image_units"]);
    expect(units).toEqual([FIRST]);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "image", itemId: ID, kind: "image", outcome: "no_small_copy" });
  });

  it("answers a note or a link with the same 404, counting nothing more and reading nothing", async () => {
    for (const row of [storedRow({ kind: "note" }), storedRow({ kind: "link", file_path: PATH })]) {
      const { deps, asked, events } = setup({ rows: [row] });
      expect((await askSmall(deps)).status).toBe(404);
      expect(asked).toEqual([]);
      expect(events).toEqual(["take_image_units"]);
    }
  });

  it("never counts or reads the small copy for the original's own address", async () => {
    const { deps, asked, files, smallFiles } = setup({ rows: [smallRow()] });
    expect((await ask(deps)).status).toBe(200);
    expect(asked).toEqual([{ path: PATH, bytes: SEALED_PNG.byteLength }]);
    expect(files).toEqual([{ itemId: ID, ifNoneMatch: null }]);
    expect(smallFiles).toEqual([]);
  });

  it("counts the copy with the session after the item is read and before storage is asked", async () => {
    const order: string[] = [];
    const { deps, calls } = setup({ rows: [smallRow()], read: stored(SEALED_SMALL) });
    const session = (await deps.authenticate())!.supabase;
    const take = deps.takeImage;
    const takeSmall = deps.takeSmallImageFile;
    const read = deps.readImage;
    deps.takeImage = async (supabase, units) => {
      order.push(`count, item reads ${calls.reads}`);
      return take(supabase, units);
    };
    deps.takeSmallImageFile = async (supabase, itemId, ifNoneMatch) => {
      order.push(`small count, item reads ${calls.reads}, ${supabase === session ? "own client" : "another client"}`);
      return takeSmall(supabase, itemId, ifNoneMatch);
    };
    deps.readImage = async (who, path, bytes) => {
      order.push(`file, item reads ${calls.reads}`);
      return read(who, path, bytes);
    };
    expect((await askSmall(deps)).status).toBe(200);
    expect(order).toEqual(["count, item reads 0", "small count, item reads 1, own client", "file, item reads 1"]);
  });

  // Decision 173 for small copies: a revalidation is answered from storage's
  // record, so it reaches neither storage nor the key, and adds nothing to
  // the allowance.
  it("answers the browser's copy 304 with the stored copy's ETag and the same caching, and no body, and asks storage nothing and reads no key", async () => {
    for (const tag of [ETAG, `W/${ETAG}`]) {
      const { deps, asked, events, units, smallFiles } = setup({ rows: [smallRow()], small: [{ outcome: "not_modified", etag: ETAG }] });
      const response = await askSmall(deps, { headers: { "if-none-match": tag } });
      expect(response.status).toBe(304);
      expect(response.headers.get("etag"), tag).toBe(ETAG);
      expect(response.headers.get("cache-control")).toBe(`private, max-age=${IMAGE_MAX_AGE_SECONDS}`);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await response.text()).toBe("");
      expect(smallFiles).toEqual([{ itemId: ID, ifNoneMatch: tag }]);
      expect(units).toEqual([FIRST]);
      expect(asked).toEqual([]);
      expect(events).toEqual(["take_image_units", "take_small_image_file"]);
    }
  });

  it("passes the copy's count one checked ETag, and nothing else the browser sent", async () => {
    for (const [sent, passed] of [
      [ETAG, ETAG],
      [undefined, null],
      ["*", null],
      [`${ETAG}, "b"`, null],
      [`"${"a".repeat(201)}"`, null],
    ] as const) {
      const { deps, smallFiles } = setup({ rows: [smallRow()], read: stored(SEALED_SMALL) });
      expect((await askSmall(deps, { headers: sent === undefined ? {} : { "if-none-match": sent } })).status).toBe(200);
      expect(smallFiles, String(sent)).toEqual([{ itemId: ID, ifNoneMatch: passed }]);
    }
  });

  it("reads a copy counted at 61,469 bytes, and answers 500 too_large, asking storage nothing, for one storage records outside 30 to 61,469", async () => {
    const largest = sealedSmall(Buffer.concat([Buffer.from(WEBP_HEAD), Buffer.alloc(SMALL_IMAGE_STORED_MAX_BYTES - 29 - WEBP_HEAD.byteLength)]));
    expect(largest.byteLength).toBe(61_469);
    const fits = setup({ rows: [smallRow()], read: stored(largest) });
    expect((await askSmall(fits.deps)).status).toBe(200);
    expect(fits.asked).toEqual([{ path: SMALL_PATH, bytes: 61_469 }]);

    const over = setup({ rows: [smallRow()], small: [{ outcome: "unusable" }] });
    const response = await askSmall(over.deps);
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("server_error");
    expect(over.asked).toEqual([]);
    expect(over.events).toEqual(["take_image_units", "take_small_image_file"]);
    expect(JSON.parse(over.lines[0])).toMatchObject({ itemId: ID, kind: "image", outcome: "too_large" });
  });

  it("answers 404 not_found, asking storage nothing, when storage holds no copy at the recorded name", async () => {
    const reference = await whole(await ask(setup({ rows: [] }).deps));
    const { deps, asked, lines } = setup({ rows: [smallRow()], small: [{ outcome: "missing" }] });
    expect(await whole(await askSmall(deps))).toEqual(reference);
    expect(asked).toEqual([]);
    expect(JSON.parse(lines[0])).toMatchObject({ itemId: ID, outcome: "file_missing" });
  });

  it("answers 429 data_budget when the copy's count finds the allowance reached, and asks storage nothing", async () => {
    const resetsAt = "2027-01-24T00:00:00.000Z";
    const { deps, events, asked, lines } = setup({ rows: [smallRow()], small: [{ outcome: "data_budget", retryAfter: 600, resetsAt }] });
    const response = await askSmall(deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("600");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ error: "data_budget", resetsAt });
    expect(events).toEqual(["take_image_units", "take_small_image_file"]);
    expect(asked).toEqual([]);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "image", itemId: ID, outcome: "data_budget" });
  });

  it("answers signed out when the database refused the session at the copy's count, and asks storage nothing", async () => {
    const { deps, asked } = setup({ rows: [smallRow()], small: [{ outcome: "signed_out" }] });
    expect((await askSmall(deps)).status).toBe(401);
    expect(asked).toEqual([]);
  });

  it("answers a failed or late count of the copy as it answers a failed first count, and asks storage nothing", async () => {
    const first = setup({ rows: [smallRow()] });
    first.deps.takeImage = async () => {
      throw new RequestCountError();
    };
    const reference = await whole(await askSmall(first.deps));
    expect(reference.status).toBe(500);
    for (const failure of [new RequestCountError(), new Error("count said: secret")]) {
      const { deps, events, asked, lines } = setup({ rows: [smallRow()] });
      deps.takeSmallImageFile = async () => {
        events.push("take_small_image_file");
        throw failure;
      };
      expect(await whole(await askSmall(deps))).toEqual(reference);
      expect(events).toEqual(["take_image_units", "take_small_image_file"]);
      expect(asked).toEqual([]);
      expect(lines.join()).not.toContain("secret");
    }
  });

  // Threat 258 for small copies: a copy that grew after its count is never taken.
  it("answers 500 when storage holds a larger copy than was counted, and logs a code alone", async () => {
    const { deps, events, lines } = setup({ rows: [smallRow()], read: "changed" });
    expect((await askSmall(deps)).status).toBe(500);
    expect(events).toEqual(["take_image_units", "take_small_image_file", "read_image"]);
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "items", event: "image", outcome: "file_changed", ms: expect.any(Number) }]);
  });

  it("answers 500 and lets the body go when a read is longer than was counted, whatever the read said", async () => {
    const file = body(SEALED_SMALL);
    const { deps, events } = setup({ rows: [smallRow()], read: stored(SEALED_SMALL, { body: file.stream }), small: [{ outcome: "allowed", bytes: SEALED_SMALL.byteLength - 1 }] });
    expect((await askSmall(deps)).status).toBe(500);
    expect(file.state.cancelled).toBe(true);
    expect(events).not.toContain("account_key");
  });

  it("reads nothing, the item included, when the first count turns the request away", async () => {
    for (const verdict of [
      { outcome: "slow_down" as const, retryAfter: 5 },
      { outcome: "data_budget" as const, retryAfter: 5, resetsAt: "2027-01-24T00:00:00.000Z" },
    ]) {
      const { deps, asked, calls, smallFiles } = setup({ rows: [smallRow()], verdicts: [verdict] });
      expect((await askSmall(deps)).status).toBe(429);
      expect(calls.reads).toBe(0);
      expect(asked).toEqual([]);
      expect(smallFiles).toEqual([]);
    }
  });

  // Threat 251: anything but the item's own copy, sealed for its own field, won't open.
  describe("a small copy that won't open", () => {
    const UNREADABLE = { error: "unreadable", message: "This image can't be read." };
    it.each([
      ["the original's own sealed bytes", () => sealFile(KEY, ID, SMALL_WEBP)],
      ["another item's small copy", () => sealedSmall(SMALL_WEBP, KEY, OTHER)],
      ["another account's small copy", () => sealedSmall(SMALL_WEBP, OTHER_KEY)],
      ["a plain picture", () => SMALL_WEBP],
    ])("is answered 404 unreadable when it is %s, with not one byte of it", async (_what, make) => {
      const file = make();
      const { deps, lines } = setup({ rows: [smallRow()], read: stored(file) });
      const response = await askSmall(deps);
      expect(response.status).toBe(404);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual(UNREADABLE);
      expect(text).not.toContain("WEBP");
      expect(lines.map((line) => JSON.parse(line))).toEqual([
        { source: "content", event: "unreadable", itemId: ID, code: "unreadable" },
        { source: "items", event: "image", itemId: ID, kind: "image", outcome: "unreadable", ms: expect.any(Number) },
      ]);
    });
  });

  it.each([
    ["a PNG at a .small.webp name", PNG, "webp"],
    ["a PNG at a .small.jpg name", PNG, "jpg"],
    ["a WebP at a .small.jpg name", SMALL_WEBP, "jpg"],
    ["HTML", HTML, "webp"],
  ])("never sends %s: a small copy is a JPEG or a WebP, of the type its name says", async (_what, bytes, extension) => {
    const reference = await whole(await ask(setup({ rows: [] }).deps));
    const { deps, lines } = setup({ rows: [smallRow({ small_file_path: `${USER}/${ID}.small.${extension}` })], read: stored(sealedSmall(bytes)) });
    expect(await whole(await askSmall(deps))).toEqual(reference);
    expect(JSON.parse(lines[0])).toMatchObject({ outcome: "not_an_image" });
  });
});

describe("HEAD /api/items/[id]/image", () => {
  it("answers 405, naming GET, so no file is read to send none of it", () => {
    const response = handleItemImageHead();
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });
});
