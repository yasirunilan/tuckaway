import { beforeEach, describe, expect, it, vi } from "vitest";

import { AccountKeyError, ContentKeyError, newWrappedCandidate, openAccountKey, openFile, openText, sealedFromDatabase, sealText, type AccountKey } from "@/lib/crypto";
import { RequestCountError, type RequestVerdict } from "@/lib/limits/requests";
import { ownWords } from "@/lib/search/fingerprints";
import { TOKENIZER_VERSION } from "@/lib/search/words";
import { generateToken, hashToken } from "@/lib/tokens/format";

import { authenticate } from "./authenticate";
import { uploadPaths } from "./capture";
import { CaptureBackendError, CaptureRefused, type CaptureContext, type FileSpace, type LimitReached, type NewItem, type StoredFile } from "./context";
import { handleCapture, handleCaptureRequest, handleUpload, MAX_BODY_BYTES, type CaptureDeps } from "./handlers";
import { createCaptureLogger } from "./log";
import { IMAGE_TYPES, MAX_FILE_BYTES } from "./schema";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ID = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";
const HOST = "tuckaway.example";
const ORIGIN = `https://${HOST}`;
const SENTINEL = "SENTINEL-7f3a9c";
const OTHER_ID = "4a3d2b65-0c2f-4d8b-9e3a-7b6c5d4e3f2a";
/** The fake's space for images: a test value, not the deployment's number. */
const SPACE_MAX = 1_000_000;
/** The label every stored image has since USE-140, and what sealing adds to it. */
const SEALED = "application/octet-stream";
const OVERHEAD = 29;

/** An in-memory stand-in for the database and storage, as one user sees them. */
function fakeBackend() {
  const items = new Map<string, NewItem & { owner: string }>();
  const files = new Map<string, StoredFile>();
  /** The bytes each upload handed storage. */
  const sealedFiles = new Map<string, Uint8Array>();
  const storedPaths: string[] = [];
  /** Import id to its owner. */
  const imports = new Map<string, string>();
  /** Imports that already hold 1,000 images. */
  const fullImports = new Set<string>();
  /** Deleted item id to its owner: the tombstones (USE-45). */
  const deleted = new Map<string, string>();
  /** Files uploaded more than 23 hours ago: the confirm deadline (USE-28). */
  const expired = new Set<string>();
  /** Owners at one of their limits (USE-102), and what the database answers them. */
  const limits = new Map<string, LimitReached>();
  /** Owners whose large writes are over their pace (USE-398). */
  const overPace = new Set<string>();
  /** Each owner's space used and its limit (USE-101). Absent: nothing used. */
  const space = new Map<string, FileSpace>();
  /** What the request count answers each owner (USE-116). Absent: let in. */
  const verdicts = new Map<string, RequestVerdict | "fails">();
  /** Every call the endpoints made, in order, as `<method> <owner>`. */
  const asked: string[] = [];
  /** Every path looked up, in order. */
  const looked: string[] = [];
  /** The three names an image's id can have, from one of them. */
  const namesOfId = (path: string) => ["jpg", "png", "webp"].map((extension) => path.replace(/\.(jpg|png|webp)$/, `.${extension}`));
  let spaceUnreadable = false;
  let failing = false;
  /** What asking for the account's key throws (USE-134). Null: the key is given. */
  let keyFault: Error | null = null;
  // The owners whose "Don't analyze new items" is on. The database fills a
  // missing skip_ai from it; the fake does the same in what it answers.
  const settingOn = new Set<string>();
  const stored = (item: NewItem & { owner: string }) => item.skip_ai ?? settingOn.has(item.owner);
  /** Each account's own made-up key. */
  const keys = new Map<string, AccountKey>();
  const keyOf = (userId: string): AccountKey => {
    const key = keys.get(userId) ?? openAccountKey(userId, newWrappedCandidate(userId));
    keys.set(userId, key);
    return key;
  };
  /**
   * A saved item, without its words, and with its link and note opened with
   * its owner's key under the names of their readable columns. Throws when
   * one was sealed with another key, or for another item or field.
   */
  const saved = (id: string) => {
    const item = items.get(id);
    if (!item) return undefined;
    const row: Record<string, unknown> = { ...item };
    for (const field of ["items.source_url", "items.user_note", "items.shared_title"] as const) {
      const name = field.slice("items.".length);
      const bytes = sealedFromDatabase(row[`${name}_sealed`]);
      delete row[`${name}_sealed`];
      if (bytes) row[name] = openText(keyOf(item.owner), field, id, bytes);
    }
    delete row.own_words;
    delete row.words_version;
    return row;
  };

  const context = (userId: string): CaptureContext => ({
    auth: "session",
    userId,
    async takeRequest(part) {
      // The import's part of the minute (USE-194) is named; the whole minute is not.
      asked.push(part ? `takeRequest ${userId} ${part}` : `takeRequest ${userId}`);
      const verdict = verdicts.get(userId) ?? { outcome: "allowed" };
      if (verdict === "fails") throw new RequestCountError();
      return verdict;
    },
    async accountKey() {
      asked.push(`accountKey ${userId}`);
      if (keyFault) throw keyFault;
      return keyOf(userId);
    },
    async insertItem(row) {
      asked.push(`insertItem ${userId}`);
      if (failing) throw new CaptureBackendError("insert");
      // The composite reference: an item may only name its owner's own import.
      if (row.import_id !== undefined && imports.get(row.import_id) !== userId) return { outcome: "unknown_import" };
      if (row.import_id !== undefined && fullImports.has(row.import_id)) return { outcome: "import_full" };
      // The pace (USE-398), before the repeat is seen, as the trigger is.
      if (overPace.has(userId)) return { outcome: "slow_down" };
      const existing = items.get(row.id);
      if (existing) return existing.owner === userId ? { outcome: "duplicate", skipAi: stored(existing) } : { outcome: "conflict" };
      // The account's limits (USE-102), checked after the repeat, as the AFTER trigger is.
      const limit = limits.get(userId);
      if (limit) return limit;
      if (row.file_path !== undefined && expired.has(row.file_path)) return { outcome: "upload_expired" };
      const item = { ...row, owner: userId };
      items.set(row.id, item);
      return { outcome: "created", skipAi: stored(item) };
    },
    async storeFile(path, sealed) {
      asked.push(`storeFile ${userId}`);
      if (failing) throw new Error(`storage said: ${SENTINEL}`);
      // A file of this name, or of this id under another, which storage's
      // trigger refuses as a second file for the id (USE-217): 409 both.
      if (namesOfId(path).some((name) => files.has(name))) return "exists";
      // Storage's trigger refuses a file that would take the account past its limit (USE-101).
      const own = space.get(userId);
      if (own && own.used + sealed.byteLength > own.max) throw new CaptureBackendError("store");
      // As the real contexts do: every sealed file has the one label.
      files.set(path, { size: sealed.byteLength, contentType: SEALED });
      sealedFiles.set(path, sealed);
      storedPaths.push(path);
      return "stored";
    },
    async idDeleted(id) {
      asked.push(`idDeleted ${userId}`);
      if (failing) throw new CaptureBackendError("lookup");
      return deleted.get(id) === userId;
    },
    async fileInfo(path) {
      asked.push(`fileInfo ${userId}`);
      looked.push(path);
      return files.get(path) ?? null;
    },
    async fileSpace() {
      asked.push(`fileSpace ${userId}`);
      // As my_limits(): unreadable is null, never an error.
      if (failing || spaceUnreadable) return null;
      return space.get(userId) ?? { used: 0, max: SPACE_MAX };
    },
  });

  return {
    items,
    saved,
    keyOf,
    files,
    sealedFiles,
    storedPaths,
    imports,
    fullImports,
    settingOn,
    deleted,
    expired,
    limits,
    overPace,
    space,
    verdicts,
    asked,
    looked,
    context,
    fail: () => (failing = true),
    spaceUnreadable: () => (spaceUnreadable = true),
    keyFails: (error: Error) => (keyFault = error),
  };
}

let backend: ReturnType<typeof fakeBackend>;
let lines: string[];
let signedInAs: string | null;
let deps: CaptureDeps;

beforeEach(() => {
  backend = fakeBackend();
  lines = [];
  signedInAs = USER;
  let clock = 1000;
  deps = {
    authenticate: async () => (signedInAs ? backend.context(signedInAs) : null),
    log: createCaptureLogger((line) => lines.push(line)),
    now: () => (clock += 5),
  };
});

type Options = { headers?: Record<string, string | null>; raw?: BodyInit | null };

function post(path: string, body: unknown, { headers = {}, raw }: Options = {}): Request {
  const all = new Headers({ host: HOST, origin: ORIGIN, "content-type": "application/json" });
  for (const [name, value] of Object.entries(headers)) {
    if (value === null) all.delete(name);
    else all.set(name, value);
  }
  return new Request(`${ORIGIN}${path}`, { method: "POST", headers: all, body: raw !== undefined ? raw : JSON.stringify(body) });
}

const capture = (body: unknown, options?: Options) => handleCapture(post("/api/capture", body, options), deps);
/**
 * An image's upload (USE-101), described as `{ contentType, size, id, ... }`:
 * `id` and any other field go in the address, `contentType` is the header,
 * and the body is `size` bytes. `options.headers` and `options.raw` override.
 */
function uploadRequest(description: Record<string, unknown>, { headers = {}, raw }: Options = {}): Request {
  const { contentType, size, ...query } = description;
  const url = new URL(`${ORIGIN}/api/capture/upload`);
  for (const [name, value] of Object.entries(query)) url.searchParams.append(name, String(value));
  const all = new Headers({ host: HOST, origin: ORIGIN });
  if (typeof contentType === "string") all.set("content-type", contentType);
  for (const [name, value] of Object.entries(headers)) {
    if (value === null) all.delete(name);
    else all.set(name, value);
  }
  const body = raw !== undefined ? raw : typeof size === "number" && size > 0 ? imageBody(contentType, size) : null;
  return new Request(url, { method: "POST", headers: all, body });
}

// The first bytes of each accepted type, as the upload route checks them (USE-140).
const SIGNATURES: Readonly<Record<string, readonly number[]>> = {
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/jpeg": [0xff, 0xd8, 0xff],
  "image/webp": [...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP")],
};

/** `size` bytes that start as an image of `contentType` does, when it is one of the three. */
function imageBody(contentType: unknown, size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  const signature = typeof contentType === "string" ? SIGNATURES[contentType] : undefined;
  if (signature) bytes.set(signature.slice(0, size));
  return bytes;
}

const upload = (description: Record<string, unknown>, options?: Options) => handleUpload(uploadRequest(description, options), deps);

async function expectRefused(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  const body = await response.json();
  expect(body.error).toBe(code);
  expect(typeof body.message).toBe("string");
  expect(Object.keys(body).sort()).toEqual(["error", "message"]);
  expect(backend.items.size).toBe(0);
}

describe("handleCapture: saving", () => {
  it("saves a link and replies 201 with the id and what was stored as \"don't analyze\", and no content", async () => {
    const response = await capture({ kind: "link", url: "https://example.com/article", id: ID });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: ID, status: "saved", skipAi: false });
    expect(response.headers.get("cache-control")).toBe("no-store");
    // No skip_ai is sent: the database fills it from the owner's setting.
    expect(backend.saved(ID)).toEqual({ id: ID, kind: "link", source_url: "https://example.com/article", owner: USER });
  });

  it("saves a note and picks an id when none is sent", async () => {
    const response = await capture({ kind: "note", note: "remember this" });
    expect(response.status).toBe(201);
    const { id } = await response.json();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(backend.saved(id)).toMatchObject({ kind: "note", user_note: "remember this" });
    expect(backend.items.get(id)).not.toHaveProperty("skip_ai");
  });

  it.each([true, false])('passes "don\'t analyze" = %s through, and tells the session what was stored', async (skipAi) => {
    backend.settingOn.add(USER);
    const response = await capture({ kind: "note", note: "private", skipAi, id: ID });
    expect(backend.items.get(ID)?.skip_ai).toBe(skipAi);
    expect(await response.json()).toEqual({ id: ID, status: "saved", skipAi });
  });

  it("tells the session when the owner's setting made the item \"don't analyze\"", async () => {
    backend.settingOn.add(USER);
    const response = await capture({ kind: "note", note: "quiet by default", id: ID });
    expect(backend.items.get(ID)).not.toHaveProperty("skip_ai");
    expect(await response.json()).toEqual({ id: ID, status: "saved", skipAi: true });
  });

  it("answers a repeat with 200 and the same id, and keeps the first content", async () => {
    await capture({ kind: "note", note: "first", id: ID });
    const again = await capture({ kind: "note", note: "second", skipAi: true, id: ID });
    expect(again.status).toBe(200);
    // What the first save stored, not what the repeat asked for.
    expect(await again.json()).toEqual({ id: ID, status: "saved", skipAi: false });
    expect(backend.items.size).toBe(1);
    expect(backend.saved(ID)?.user_note).toBe("first");
  });

  it("answers 409 when the id belongs to someone else, with nothing of theirs in the reply", async () => {
    signedInAs = OTHER;
    await capture({ kind: "note", note: `${SENTINEL} theirs`, id: ID });
    signedInAs = USER;
    const response = await capture({ kind: "note", note: "mine", id: ID });
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("id_conflict");
    expect(text).not.toContain(SENTINEL);
    expect(text).not.toContain(OTHER);
    expect(text).not.toContain(ID);
    expect(backend.saved(ID)).toMatchObject({ owner: OTHER, user_note: `${SENTINEL} theirs` });
  });

  it("sends only the columns a capture may set", async () => {
    await capture({ kind: "link", url: "https://example.com/", note: "n", skipAi: false, id: ID });
    // "owner" is the fake backend's own bookkeeping, not a column capture sent.
    expect(Object.keys(backend.items.get(ID)!).sort()).toEqual(["id", "kind", "own_words", "owner", "skip_ai", "source_url_sealed", "user_note_sealed", "words_version"]);
  });

  it("sends the link and the note sealed only, and the words that find them", async () => {
    await capture({ kind: "link", url: "https://example.com/orchard", note: "Pangolin", id: ID });
    const row = backend.items.get(ID)!;
    expect(row.source_url_sealed).toMatch(/^\\x01[0-9a-f]{56,}$/);
    expect(row.user_note_sealed).toMatch(/^\\x01[0-9a-f]{56,}$/);
    expect(JSON.stringify(row)).not.toMatch(/orchard|pangolin/i);
    expect(row).toMatchObject({ own_words: ownWords(backend.keyOf(USER), { note: "Pangolin", sourceUrl: "https://example.com/orchard", finalUrl: null }), words_version: TOKENIZER_VERSION });
    expect(row.own_words.length).toBeGreaterThan(0);
    // Another account's key makes other numbers.
    expect(row.own_words).not.toEqual(ownWords(backend.keyOf(OTHER), { note: "Pangolin", sourceUrl: "https://example.com/orchard", finalUrl: null }));
  });

  it("sends an image with no note with a list of no words", async () => {
    backend.files.set(`${USER}/${ID}.png`, { size: 70, contentType: SEALED });
    expect((await capture({ kind: "image", id: ID, contentType: "image/png", note: "  " })).status).toBe(201);
    const row = backend.items.get(ID)!;
    expect(row).toMatchObject({ own_words: [], words_version: TOKENIZER_VERSION });
    expect(row).not.toHaveProperty("user_note_sealed");
    expect(row).not.toHaveProperty("source_url_sealed");
  });
});

describe("handleCapture: a link's shared title (USE-209)", () => {
  const TITLE = `${SENTINEL} Storm lantern repair`;

  it("stores it cleaned and sealed, with its words, and never says it back", async () => {
    const response = await capture({ kind: "link", url: "https://example.com/a", sharedTitle: `  ${TITLE}\n${String.fromCodePoint(0x202e)}`, id: ID });
    expect(response.status).toBe(201);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ id: ID, status: "saved", skipAi: false });
    expect(text).not.toContain(SENTINEL);
    expect(backend.saved(ID)).toEqual({ id: ID, kind: "link", source_url: "https://example.com/a", shared_title: TITLE, owner: USER });

    const row = backend.items.get(ID)!;
    expect(row.shared_title_sealed).toMatch(/^\\x01[0-9a-f]{56,}$/);
    expect(JSON.stringify(row)).not.toMatch(/lantern|SENTINEL/i);
    const key = backend.keyOf(USER);
    expect(row.own_words).toEqual(ownWords(key, { note: null, sourceUrl: "https://example.com/a", finalUrl: null, sharedTitle: TITLE }));
    // The title's words are in the title field: a search for "lantern" in titles finds them.
    expect(row.own_words).toContain(key.fingerprint("title", "lantern"));
    expect(row.own_words).not.toEqual(ownWords(key, { note: null, sourceUrl: "https://example.com/a", finalUrl: null }));
    expect(lines.join("\n")).not.toMatch(/lantern|SENTINEL/i);
  });

  it.each([
    ["empty", ""],
    ["blank", " \n\t "],
    ["only invisible characters", String.fromCodePoint(0x200b, 0x202e, 0x2066)],
    ["only the address", "https://example.com/a"],
    ["the address without its scheme", "example.com/a/"],
    ["the host", "EXAMPLE.COM"],
    ["another address", "http://elsewhere.example/x"],
  ])("saves the link without one when the title is %s", async (_what, sharedTitle) => {
    const response = await capture({ kind: "link", url: "https://example.com/a", sharedTitle, id: ID });
    expect(response.status).toBe(201);
    expect(backend.items.get(ID)).not.toHaveProperty("shared_title_sealed");
    expect(backend.items.get(ID)?.own_words).toEqual(ownWords(backend.keyOf(USER), { note: null, sourceUrl: "https://example.com/a", finalUrl: null }));
  });

  it("keeps the first 200 characters of a longer title", async () => {
    await capture({ kind: "link", url: "https://example.com/a", sharedTitle: "y".repeat(1000), id: ID });
    expect(backend.saved(ID)?.shared_title).toBe("y".repeat(200));
  });

  it("refuses a title that isn't text of at most 1,000 units, and saves nothing", async () => {
    for (const sharedTitle of [7, null, ["x"], "x".repeat(1001)]) {
      await expectRefused(await capture({ kind: "link", url: "https://example.com/a", sharedTitle, id: ID }), 400, "invalid_title");
    }
    await expectRefused(await capture({ kind: "note", note: "n", sharedTitle: "A page", id: ID }), 400, "unknown_field");
  });

  it("is refused from a capture token as an unknown field, before anything is stored", async () => {
    const TOKEN = generateToken();
    let asked = false;
    deps.authenticate = (request) =>
      authenticate(request, {
        session: async () => null,
        token: async (tokenHash) => {
          if (tokenHash !== hashToken(TOKEN)) return null;
          const ctx = backend.context(USER);
          return {
            ...ctx,
            auth: "token",
            async insertItem(row) {
              asked = true;
              return ctx.insertItem(row);
            },
          };
        },
      });
    const response = await capture({ kind: "link", url: "https://example.com/a", sharedTitle: TITLE, id: ID }, { headers: { authorization: `Bearer ${TOKEN}`, origin: null } });
    await expectRefused(response, 400, "unknown_field");
    expect(asked).toBe(false);
    expect(lines.join("\n")).not.toContain(SENTINEL);
    expect(JSON.parse(lines[0])).toMatchObject({ auth: "token", outcome: "unknown_field" });
  });
});

describe("handleCapture: who and from where", () => {
  it("refuses a signed-out request before reading it", async () => {
    signedInAs = null;
    const response = await capture({ kind: "note", note: "x" });
    expect(await response.clone().json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    await expectRefused(response, 401, "unauthorized");
    await expectRefused(await capture(null, { raw: "{not json" }), 401, "unauthorized");
  });

  it.each([
    ["no Origin", { origin: null }],
    ["another site", { origin: "https://evil.example" }],
    ["a look-alike", { origin: `https://${HOST}.evil.example` }],
    ["a sibling site", { origin: `https://app.${HOST}` }],
    ["the null origin", { origin: "null" }],
    ["a cross-site fetch", { "sec-fetch-site": "cross-site" }],
  ])("refuses a signed-in request from %s", async (_name, headers) => {
    await expectRefused(await capture({ kind: "note", note: "x" }, { headers }), 403, "forbidden_origin");
  });

  it.each([
    "text/plain",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
    "application/jsonp",
    "text/json",
  ])("refuses the content type %s, which a plain form could send", async (type) => {
    await expectRefused(await capture({ kind: "note", note: "x" }, { headers: { "content-type": type } }), 415, "unsupported_media_type");
  });

  it("refuses a request with no content type", async () => {
    const request = post("/api/capture", null, { raw: new Blob(['{"kind":"note","note":"x"}']), headers: { "content-type": null } });
    await expectRefused(await handleCapture(request, deps), 415, "unsupported_media_type");
  });

  it("accepts a charset on the content type", async () => {
    const response = await capture({ kind: "note", note: "x" }, { headers: { "content-type": "Application/JSON; charset=utf-8" } });
    expect(response.status).toBe(201);
  });
});

describe("handleCapture: the body", () => {
  it("refuses a body over the cap by its declared length", async () => {
    const response = await capture(null, { raw: "{}", headers: { "content-length": String(MAX_BODY_BYTES + 1) } });
    await expectRefused(response, 413, "body_too_large");
  });

  it("refuses a body over the cap when the length is not declared or understated", async () => {
    const big = JSON.stringify({ kind: "note", note: "a".repeat(MAX_BODY_BYTES) });
    const stream = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          const bytes = new TextEncoder().encode(big);
          for (let at = 0; at < bytes.length; at += 4096) controller.enqueue(bytes.subarray(at, at + 4096));
          controller.close();
        },
      });
    for (const headers of [{}, { "content-length": "10" }]) {
      const request = new Request(`${ORIGIN}/api/capture`, {
        method: "POST",
        headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", ...headers },
        body: stream(),
        duplex: "half",
      } as RequestInit);
      await expectRefused(await handleCapture(request, deps), 413, "body_too_large");
    }
  });

  it("holds the largest valid request written entirely as JSON escapes", async () => {
    // 10,000 characters outside the basic plane, 12 bytes each, with a
    // 2,048-character link and a 1,000-unit shared title (USE-209) at 6
    // bytes each: the arithmetic behind the cap.
    const escaped = (text: string) =>
      text
        .split("")
        .map((unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"))
        .join("");
    const url = "https://example.com/" + "a".repeat(2048 - "https://example.com/".length);
    const raw = `{"kind":"link","id":"${ID}","url":"${escaped(url)}","note":"${escaped("😀".repeat(10_000))}","sharedTitle":"${escaped("😀".repeat(500))}","skipAi":false}`;
    const bytes = Buffer.byteLength(raw);
    expect(bytes).toBeGreaterThan(138_000);
    expect(bytes).toBeLessThan(MAX_BODY_BYTES);

    const response = await capture(null, { raw });
    expect(response.status).toBe(201);
    expect(backend.saved(ID)).toMatchObject({ source_url: url, user_note: "😀".repeat(10_000), shared_title: "😀".repeat(200) });
  });

  it("accepts a body of exactly the cap and refuses one byte more", async () => {
    // JSON allows white space after the value, so the same valid request can
    // be padded to any size.
    const json = JSON.stringify({ kind: "note", note: "x" });
    const padded = (size: number) => json + " ".repeat(size - json.length);

    const atCap = await capture(null, { raw: padded(MAX_BODY_BYTES) });
    expect(atCap.status).toBe(201);
    backend.items.clear();

    // Once with the length declared and once streamed without it.
    await expectRefused(await capture(null, { raw: padded(MAX_BODY_BYTES + 1) }), 413, "body_too_large");
    const stream = new Blob([padded(MAX_BODY_BYTES + 1)]).stream();
    const request = new Request(`${ORIGIN}/api/capture`, {
      method: "POST",
      headers: { host: HOST, origin: ORIGIN, "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    await expectRefused(await handleCapture(request, deps), 413, "body_too_large");
  });

  it("accepts the longest note in its largest plain encoding", async () => {
    // 10,000 four-byte characters: 40 KB of UTF-8.
    const response = await capture({ kind: "note", note: "😀".repeat(10_000) });
    expect(response.status).toBe(201);
  });

  it.each([
    ["nothing", ""],
    ["white space", "  \n"],
  ])("refuses %s as an empty request", async (_name, raw) => {
    await expectRefused(await capture(null, { raw }), 400, "empty_request");
  });

  it("refuses an empty object as an empty request", async () => {
    await expectRefused(await capture({}), 400, "empty_request");
  });

  it.each([
    ["broken JSON", "{kind: note}"],
    ["a string", '"note"'],
    ["a list", '[{"kind":"note","note":"x"}]'],
    ["null", "null"],
    ["bytes that are not UTF-8", new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])],
  ])("refuses %s as invalid JSON", async (_name, raw) => {
    await expectRefused(await capture(null, { raw }), 400, "invalid_json");
  });

  // One case for each "bad input" line of the issue, each with its own code.
  it.each([
    ["an ftp link", { kind: "link", url: "ftp://example.com/x" }, "unsupported_url_scheme"],
    ["a javascript link", { kind: "link", url: "javascript:alert(document.cookie)" }, "unsupported_url_scheme"],
    ["a data link", { kind: "link", url: "data:text/html,<script>1</script>" }, "unsupported_url_scheme"],
    ["a 2049-character link", { kind: "link", url: "https://example.com/" + "a".repeat(2029) }, "url_too_long"],
    ["a link with a password", { kind: "link", url: "https://me:secret@example.com/" }, "url_has_credentials"],
    ["a 10,001-character note", { kind: "note", note: "a".repeat(10_001) }, "note_too_long"],
    ["a blank note", { kind: "note", note: " \n\t " }, "empty_note"],
    ["a note with NUL", { kind: "note", note: "a\u0000" }, "invalid_note"],
    ["an owner", { kind: "note", note: "x", user_id: OTHER }, "unknown_field"],
    ["a status", { kind: "note", note: "x", status: "ready" }, "unknown_field"],
    ["a file path", { kind: "image", id: ID, contentType: "image/png", file_path: `${OTHER}/${ID}.png` }, "unknown_field"],
    ["a path as the id", { kind: "image", id: `../${OTHER}/${ID}`, contentType: "image/png" }, "invalid_id"],
    ["a GIF", { kind: "image", id: ID, contentType: "image/gif" }, "unsupported_file_type"],
    ["an unknown kind", { kind: "video" }, "invalid_kind"],
  ])("refuses %s and saves nothing", async (_name, body, code) => {
    await expectRefused(await capture(body), 400, code);
  });
});

describe("images", () => {
  const path = `${USER}/${ID}.png`;

  it("stores the image's bytes at a path in the caller's own folder, and saves no item (USE-101)", async () => {
    const response = await upload({ contentType: "image/png", size: 2048, id: ID });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: ID, status: "uploaded" });
    expect(backend.storedPaths).toEqual([path]);
    expect(backend.files.get(path)).toEqual({ size: 2048 + OVERHEAD, contentType: SEALED });
    expect(backend.items.size).toBe(0);
  });

  it("stores the image sealed with the caller's own key, bound to this item, and nothing of the image in the clear (USE-140)", async () => {
    const image = imageBody("image/png", 64);
    image.set(Buffer.from("MADE-UP-MARKER"), 20);
    expect((await upload({ contentType: "image/png", id: ID }, { raw: image })).status).toBe(201);
    const sealed = Buffer.from(backend.sealedFiles.get(path)!);
    expect(sealed.length).toBe(64 + OVERHEAD);
    expect(sealed[0]).toBe(0x01);
    expect(sealed.includes(Buffer.from("MADE-UP-MARKER"))).toBe(false);
    expect(openFile(backend.keyOf(USER), ID, sealed).equals(Buffer.from(image))).toBe(true);
    // Bound to this item and this account: it opens for no other.
    expect(() => openFile(backend.keyOf(USER), OTHER_ID, sealed)).toThrow();
    expect(() => openFile(backend.keyOf(OTHER), ID, sealed)).toThrow();
  });

  it.each([
    ["HTML", "image/png", Buffer.from("<!doctype html><script>alert(1)</script>")],
    ["an SVG", "image/png", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ["a text file renamed", "image/jpeg", Buffer.from("just some made-up text, nothing more")],
    ["a PNG announced as a JPEG", "image/jpeg", Buffer.from(imageBody("image/png", 40))],
    ["a JPEG announced as a WebP", "image/webp", Buffer.from(imageBody("image/jpeg", 40))],
  ])("refuses %s sent as an image with 415, stores nothing and reads no key (USE-140)", async (_name, contentType, bytes) => {
    await expectRefused(await upload({ contentType, id: ID }, { raw: new Uint8Array(bytes) }), 415, "unsupported_file_type");
    expect(backend.storedPaths).toEqual([]);
    expect(backend.asked.filter((call) => call.startsWith("accountKey"))).toEqual([]);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ event: "upload_store", outcome: "unsupported_file_type" });
  });

  it("takes exactly the cap, and refuses one byte more before storing anything", async () => {
    backend.space.set(USER, { used: 0, max: 2 * MAX_FILE_BYTES });
    expect((await upload({ contentType: "image/png", size: MAX_FILE_BYTES, id: ID })).status).toBe(201);
    await expectRefused(await upload({ contentType: "image/png", size: MAX_FILE_BYTES + 1, id: OTHER_ID }), 413, "file_too_large");
    expect(backend.storedPaths).toEqual([path]);
  });

  it("refuses a body over the cap by its length alone, before reading it", async () => {
    // Declared too large: refused on the header, whatever the body.
    await expectRefused(await upload({ contentType: "image/png", id: ID }, { headers: { "content-length": String(MAX_FILE_BYTES + 1) }, raw: new Uint8Array(10) }), 413, "file_too_large");
    expect(backend.storedPaths).toEqual([]);
  });

  it("refuses a body that is not the length it declared: cut short on the way", async () => {
    await expectRefused(await upload({ contentType: "image/png", id: ID }, { headers: { "content-length": "20" }, raw: new Uint8Array(10) }), 400, "incomplete_body");
    expect(backend.storedPaths).toEqual([]);
  });

  it.each([
    ["image/jpeg", "jpg"],
    ["image/png", "png"],
    ["image/webp", "webp"],
  ])("names the file for %s with .%s", async (contentType, extension) => {
    const { id } = await (await upload({ contentType, size: 16 })).json();
    expect(backend.storedPaths).toEqual([`${USER}/${id}.${extension}`]);
  });

  it.each([
    ["a GIF", { contentType: "image/gif", size: 10 }, 415, "unsupported_file_type"],
    ["an SVG", { contentType: "image/svg+xml", size: 10 }, 415, "unsupported_file_type"],
    ["JSON, as the reserve step was sent before USE-101", { contentType: "application/json", size: 10 }, 415, "unsupported_file_type"],
    ["no type", { size: 10 }, 415, "unsupported_file_type"],
    ["an empty file", { contentType: "image/png", size: 0 }, 400, "empty_request"],
    ["a path", { contentType: "image/png", size: 10, path: `${OTHER}/${ID}.png` }, 400, "unknown_field"],
    ["a path as the id", { contentType: "image/png", size: 10, id: `${OTHER}/${ID}` }, 400, "invalid_id"],
    ["an encoded path as the id", { contentType: "image/png", size: 10, id: "..%2f..%2f" + ID }, 400, "invalid_id"],
    ["an absolute path as the id", { contentType: "image/png", size: 10, id: "/etc/passwd" }, 400, "invalid_id"],
  ])("refuses to store %s", async (_name, body, status, code) => {
    await expectRefused(await upload(body), status, code);
    expect(backend.storedPaths).toEqual([]);
  });

  it("applies the same gate to the upload endpoint", async () => {
    await expectRefused(await upload({ contentType: "image/png", size: 12 }, { headers: { origin: "https://evil.example" } }), 403, "forbidden_origin");
    // An HTML form can send only its own types, none of them an image.
    await expectRefused(await upload({ contentType: "image/png", size: 12 }, { headers: { "content-type": "text/plain" } }), 415, "unsupported_file_type");
    signedInAs = null;
    await expectRefused(await upload({ contentType: "image/png", size: 12 }), 401, "unauthorized");
    expect(backend.storedPaths).toEqual([]);
  });

  it("answers 409 when a file is already there", async () => {
    backend.files.set(path, { size: 39, contentType: SEALED });
    await expectRefused(await upload({ contentType: "image/png", size: 10, id: ID }), 409, "upload_exists");
  });

  // USE-217: an id holds one file whichever type it was sent as, so the look
  // covers the id's three names, before the space is read.
  it.each([
    ["image/png", "image/jpeg"],
    ["image/png", "image/webp"],
    ["image/jpeg", "image/png"],
    ["image/jpeg", "image/webp"],
    ["image/webp", "image/png"],
    ["image/webp", "image/jpeg"],
  ] as const)("answers 409 upload_exists for an id stored as %s and sent again as %s, before the space is read (USE-217)", async (storedAs, sentAs) => {
    backend.files.set(`${USER}/${ID}.${IMAGE_TYPES[storedAs]}`, { size: 39, contentType: SEALED });
    // 16 bytes: room for the WebP signature.
    await expectRefused(await upload({ contentType: sentAs, size: 16, id: ID }), 409, "upload_exists");
    expect([...backend.looked].sort()).toEqual([`${USER}/${ID}.jpg`, `${USER}/${ID}.png`, `${USER}/${ID}.webp`]);
    expect(backend.asked).not.toContain(`fileSpace ${USER}`);
    expect(backend.storedPaths).toEqual([]);
  });

  it("looks for an id the client chose under its three names, each in the caller's own folder, and stores the image when none is there (USE-217)", async () => {
    backend.files.set(`${OTHER}/${ID}.jpg`, { size: 39, contentType: SEALED });
    expect((await upload({ contentType: "image/png", size: 10, id: ID })).status).toBe(201);
    expect([...backend.looked].sort()).toEqual([`${USER}/${ID}.jpg`, `${USER}/${ID}.png`, `${USER}/${ID}.webp`]);
    expect(backend.storedPaths).toEqual([path]);
  });

  it("stores nothing for one of the caller's deleted items: the save's own 409 (USE-45)", async () => {
    backend.deleted.set(ID, USER);
    await expectRefused(await upload({ contentType: "image/png", size: 10, id: ID }), 409, "id_conflict");
    expect(backend.storedPaths).toEqual([]);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ event: "upload_store", outcome: "conflict" });
    // Another account's tombstone is not the caller's to know about.
    backend.deleted.set(OTHER_ID, OTHER);
    expect((await upload({ contentType: "image/png", size: 10, id: OTHER_ID })).status).toBe(201);
  });

  it.each(Object.keys(IMAGE_TYPES))("answers a deleted id sent as %s id_conflict before it looks for any of the id's files (USE-217)", async (contentType) => {
    backend.deleted.set(ID, USER);
    backend.files.set(`${USER}/${ID}.webp`, { size: 39, contentType: SEALED });
    await expectRefused(await upload({ contentType, size: 16, id: ID }), 409, "id_conflict");
    expect(backend.looked).toEqual([]);
  });

  it("answers 500 when the tombstone cannot be read, and stores nothing", async () => {
    backend.fail();
    await expectRefused(await upload({ contentType: "image/png", size: 10, id: ID }), 500, "server_error");
    expect(backend.storedPaths).toEqual([]);
  });

  it("confirms an uploaded image and points the item at the rebuilt path", async () => {
    backend.files.set(path, { size: 70, contentType: SEALED });
    const response = await capture({ kind: "image", id: ID, contentType: "image/png", note: "receipt" });
    expect(response.status).toBe(201);
    expect(backend.saved(ID)).toEqual({ id: ID, kind: "image", file_path: path, user_note: "receipt", owner: USER });
  });

  it("refuses to confirm when nothing was uploaded", async () => {
    await expectRefused(await capture({ kind: "image", id: ID, contentType: "image/png" }), 400, "upload_missing");
  });

  it("looks only in the caller's own folder", async () => {
    backend.files.set(`${OTHER}/${ID}.png`, { size: 70, contentType: SEALED });
    await expectRefused(await capture({ kind: "image", id: ID, contentType: "image/png" }), 400, "upload_missing");
  });

  it("confirms a sealed file of exactly the cap: an image of 4 MB, stored 29 bytes longer (USE-140)", async () => {
    backend.files.set(path, { size: MAX_FILE_BYTES + OVERHEAD, contentType: SEALED });
    expect((await capture({ kind: "image", id: ID, contentType: "image/png" })).status).toBe(201);
  });

  it.each([
    ["is larger than the cap once sealed", { size: MAX_FILE_BYTES + OVERHEAD + 1, contentType: SEALED }],
    ["is larger than 10 MB", { size: 10_485_761, contentType: SEALED }],
    ["is empty", { size: 0, contentType: SEALED }],
    ["holds no image once opened: 29 bytes", { size: OVERHEAD, contentType: SEALED }],
    ["was stored as a picture, unsealed, as before USE-140", { size: 70, contentType: "image/png" }],
    ["was stored as another type", { size: 70, contentType: "image/webp" }],
    ["was stored as HTML", { size: 70, contentType: "text/html" }],
  ])("refuses to confirm a file that %s", async (_name, file) => {
    backend.files.set(path, file);
    await expectRefused(await capture({ kind: "image", id: ID, contentType: "image/png" }), 400, "upload_invalid");
  });

  it("refuses a file uploaded more than 23 hours ago with 409 upload_expired, saves nothing and starts no run (USE-28)", async () => {
    backend.files.set(path, { size: 70, contentType: SEALED });
    backend.expired.add(path);
    const { response, startsRun } = await handleCaptureRequest(post("/api/capture", { kind: "image", id: ID, contentType: "image/png" }), deps);
    expect(await response.clone().json()).toEqual({ error: "upload_expired", message: "This upload is too old to save. Start again with a new id." });
    await expectRefused(response, 409, "upload_expired");
    expect(startsRun).toBe(false);
    expect(backend.items.has(ID)).toBe(false);
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({ event: "capture", outcome: "upload_expired" }));
  });
});

describe("imported images (USE-24)", () => {
  const path = `${USER}/${ID}.png`;
  const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";
  const confirm = (extra: Record<string, unknown> = {}) => ({ kind: "image", id: ID, contentType: "image/png", importId: IMPORT, ...extra });
  const captureRequest = (body: unknown, options?: Options) => handleCaptureRequest(post("/api/capture", body, options), deps);

  beforeEach(() => {
    backend.files.set(path, { size: 70, contentType: SEALED });
    backend.imports.set(IMPORT, USER);
  });

  it("saves the image into its import, and starts no worker run for it", async () => {
    const { response, startsRun } = await captureRequest(confirm());
    expect(response.status).toBe(201);
    expect(startsRun).toBe(false);
    expect(backend.saved(ID)).toEqual({ id: ID, kind: "image", file_path: path, import_id: IMPORT, owner: USER });
  });

  it("names the import in lower case, as the database stores it", async () => {
    await captureRequest(confirm({ importId: IMPORT.toUpperCase() }));
    expect(backend.items.get(ID)?.import_id).toBe(IMPORT);
  });

  it("starts a run for a new item that is not imported, and none for a repeat", async () => {
    expect((await captureRequest({ kind: "image", id: ID, contentType: "image/png" })).startsRun).toBe(true);
    const repeat = await captureRequest({ kind: "image", id: ID, contentType: "image/png" });
    expect(repeat.response.status).toBe(200);
    expect(repeat.startsRun).toBe(false);
  });

  it("refuses an import together with skipAi: the import decides", async () => {
    for (const skipAi of [true, false]) {
      const { response, startsRun } = await captureRequest(confirm({ skipAi }));
      await expectRefused(response, 400, "invalid_import");
      expect(startsRun).toBe(false);
    }
  });

  it("refuses an import id that is not a uuid", async () => {
    await expectRefused(await capture(confirm({ importId: "../other" })), 400, "invalid_import");
  });

  it("refuses an import on a link or a note", async () => {
    await expectRefused(await capture({ kind: "link", url: "https://example.com/", importId: IMPORT }), 400, "unknown_field");
    await expectRefused(await capture({ kind: "note", note: "n", importId: IMPORT }), 400, "unknown_field");
  });

  it("gives another account's import and one that does not exist the same refusal, and stores nothing", async () => {
    backend.imports.set(IMPORT, OTHER);
    const theirs = await capture(confirm());
    backend.imports.delete(IMPORT);
    const none = await capture(confirm());
    const texts = [await theirs.clone().text(), await none.clone().text()];
    expect(texts[0]).toBe(texts[1]);
    await expectRefused(theirs, 400, "invalid_import");
  });

  it("refuses an image into an import that already holds 1,000, with a fixed 400 and no run (threat 109)", async () => {
    backend.fullImports.add(IMPORT);
    const { response, startsRun } = await captureRequest(confirm());
    await expectRefused(response, 400, "import_full");
    expect(startsRun).toBe(false);
  });

  it("refuses a capture token that names an import before the database is asked", async () => {
    const TOKEN = generateToken();
    let asked = false;
    deps.authenticate = (request) =>
      authenticate(request, {
        session: async () => null,
        token: async (tokenHash) => {
          if (tokenHash !== hashToken(TOKEN)) return null;
          const ctx = backend.context(USER);
          return {
            ...ctx,
            auth: "token",
            async insertItem(row) {
              asked = true;
              return ctx.insertItem(row);
            },
          };
        },
      });
    const { response, startsRun } = await captureRequest(confirm(), { headers: { authorization: `Bearer ${TOKEN}`, origin: null } });
    await expectRefused(response, 400, "invalid_import");
    expect(startsRun).toBe(false);
    expect(asked).toBe(false);
  });
});

describe("a request with a capture token", () => {
  const TOKEN = generateToken();
  let refuseAtInsert: "unauthorized" | "over_limit" | null;

  beforeEach(() => {
    refuseAtInsert = null;
    // The real `authenticate`, over the in-memory backend: OTHER owns the token.
    deps.authenticate = (request) =>
      authenticate(request, {
        session: async () => (signedInAs ? backend.context(signedInAs) : null),
        token: async (tokenHash) => {
          if (tokenHash !== hashToken(TOKEN)) return null;
          const ctx = backend.context(OTHER);
          return {
            ...ctx,
            auth: "token",
            async insertItem(row) {
              if (refuseAtInsert) throw new CaptureRefused(refuseAtInsert, refuseAtInsert === "over_limit" ? 20 : null);
              return ctx.insertItem(row);
            },
          };
        },
      });
  });

  // A device sends no Origin and no cookie.
  const bearer = (token: string) => ({ authorization: `Bearer ${token}`, origin: null });

  it("saves for the token's owner, with no Origin header", async () => {
    const response = await capture({ kind: "note", note: "from the phone", id: ID }, { headers: bearer(TOKEN) });
    expect(response.status).toBe(201);
    // Exactly the keys a token reply has always had: never what was stored (threat 101).
    expect(await response.json()).toEqual({ id: ID, status: "saved" });
    expect(backend.saved(ID)).toMatchObject({ owner: OTHER, user_note: "from the phone" });
    expect(JSON.parse(lines[0])).toMatchObject({ auth: "token", outcome: "created" });
  });

  it.each([true, false, undefined])("never tells a token what was stored, with skipAi = %s and the owner's setting on", async (skipAi) => {
    backend.settingOn.add(OTHER);
    const first = await capture({ kind: "note", note: "x", id: ID, ...(skipAi === undefined ? {} : { skipAi }) }, { headers: bearer(TOKEN) });
    const repeat = await capture({ kind: "note", note: "x", id: ID }, { headers: bearer(TOKEN) });
    expect(`${first.status} ${await first.text()}`).toBe(`201 ${JSON.stringify({ id: ID, status: "saved" })}`);
    expect(`${repeat.status} ${await repeat.text()}`).toBe(`200 ${JSON.stringify({ id: ID, status: "saved" })}`);
  });

  it("acts as the token's owner even when the browser is signed in as someone else", async () => {
    signedInAs = USER;
    await capture({ kind: "note", note: "x", id: ID }, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(backend.items.get(ID)?.owner).toBe(OTHER);
  });

  it("stores an upload in the token owner's folder", async () => {
    const response = await upload({ contentType: "image/png", size: 12, id: ID }, { headers: bearer(TOKEN) });
    expect(response.status).toBe(201);
    expect(backend.storedPaths).toEqual([`${OTHER}/${ID}.png`]);
  });

  it("gives a wrong, a malformed and a missing token the same reply, and saves nothing", async () => {
    signedInAs = null;
    const replies = [
      await capture({ kind: "note", note: "x" }, { headers: bearer(generateToken()) }),
      await capture({ kind: "note", note: "x" }, { headers: bearer("tka_short") }),
      await capture({ kind: "note", note: "x" }, { headers: { authorization: "Bearer", origin: null } }),
      await capture({ kind: "note", note: "x" }, { headers: { origin: null } }),
      await upload({ contentType: "image/png", size: 12 }, { headers: bearer(generateToken()) }),
    ];
    const texts = await Promise.all(replies.map(async (response) => `${response.status} ${await response.text()}`));
    expect(new Set(texts)).toEqual(new Set(['401 {"error":"unauthorized","message":"Sign in first."}']));
    expect(backend.items.size).toBe(0);
    expect(backend.storedPaths).toEqual([]);
  });

  it("does not let a bad token fall back to the signed-in session", async () => {
    signedInAs = USER;
    const values = [
      `Bearer ${generateToken()}`,
      "Bearer tka_short",
      "Bearer",
      "bearer",
      `Bearer,${TOKEN}`,
      `Bearer  ${TOKEN}`,
      `Bearer ${TOKEN} ${TOKEN}`,
      `Bearer ${TOKEN}, Bearer ${TOKEN}`,
      `Bearer ${TOKEN}, Basic abc`,
      "Bearer eyJhbGciOiJIUzI1NiJ9.e30.x",
    ];
    for (const value of values) {
      // Same origin and a good cookie: everything a session request needs.
      const response = await capture({ kind: "note", note: "x" }, { headers: { authorization: value } });
      await expectRefused(response, 401, "unauthorized");
      await expectRefused(await upload({ contentType: "image/png", size: 12 }, { headers: { authorization: value } }), 401, "unauthorized");
    }
    expect(backend.items.size).toBe(0);
    expect(backend.storedPaths).toEqual([]);
  });

  // A reverse proxy in front of the app may add HTTP Basic credentials to
  // every request. That header is not ours: the request is a session request.
  it.each(["Basic dXNlcjpwYXNz", `Basic ${TOKEN}`, 'Digest username="u"', `Bearerx ${TOKEN}`, ""])("saves for a signed-in browser that also sends the header %j", async (value) => {
    signedInAs = USER;
    const response = await capture({ kind: "note", note: "by hand", id: ID }, { headers: { authorization: value } });
    expect(response.status).toBe(201);
    expect(backend.saved(ID)).toMatchObject({ owner: USER, user_note: "by hand" });
    expect(JSON.parse(lines[0])).toMatchObject({ auth: "session", outcome: "created" });
  });

  it("gives Basic with no session the same 401 as no header at all", async () => {
    signedInAs = null;
    const replies = [
      await capture({ kind: "note", note: "x" }, { headers: { authorization: "Basic dXNlcjpwYXNz" } }),
      await capture({ kind: "note", note: "x" }, { headers: { authorization: `Basic ${TOKEN}`, origin: null } }),
      await capture({ kind: "note", note: "x" }, { headers: { authorization: TOKEN, origin: null } }),
      await capture({ kind: "note", note: "x" }),
      await upload({ contentType: "image/png", size: 12 }, { headers: { authorization: "Basic dXNlcjpwYXNz" } }),
    ];
    const texts = await Promise.all(replies.map(async (response) => `${response.status} ${await response.text()}`));
    expect(new Set(texts)).toEqual(new Set(['401 {"error":"unauthorized","message":"Sign in first."}']));
    expect(backend.items.size).toBe(0);
  });

  it("holds a session request that carries a Basic header to the Origin check", async () => {
    signedInAs = USER;
    const from: Record<string, string | null>[] = [{ origin: null }, { origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }];
    for (const headers of from) {
      const response = await capture({ kind: "note", note: "x" }, { headers: { authorization: "Basic dXNlcjpwYXNz", ...headers } });
      await expectRefused(response, 403, "forbidden_origin");
    }
  });

  it("gives a token revoked while its request was on the way the same 401", async () => {
    refuseAtInsert = "unauthorized";
    const response = await capture({ kind: "note", note: "x" }, { headers: bearer(TOKEN) });
    expect(`${response.status} ${await response.text()}`).toBe('401 {"error":"unauthorized","message":"Sign in first."}');
    expect(backend.items.size).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ auth: "token", outcome: "unauthorized" });
  });

  it("answers 429 when the account is over the token's day's ceiling, with the ceiling and when it opens again", async () => {
    refuseAtInsert = "over_limit";
    deps = { ...deps, now: () => Date.parse("2026-12-09T21:30:00.250Z") };
    const response = await capture({ kind: "note", note: "x" }, { headers: bearer(TOKEN) });
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: "over_limit",
      message: "This account has reached today's limit for saving with a token. Try again after the time in resetsAt.",
      limit: 20,
      resetsAt: "2026-12-10T00:00:00.000Z",
    });
    expect(response.headers.get("retry-after")).toBe("9000");
    expect(backend.items.size).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ auth: "token", outcome: "over_limit" });
  });

  it("still checks the content type and the body", async () => {
    await expectRefused(await capture({ kind: "note", note: "x" }, { headers: { ...bearer(TOKEN), "content-type": "text/plain" } }), 415, "unsupported_media_type");
    await expectRefused(await capture({ kind: "note", note: "x", user_id: USER }, { headers: bearer(TOKEN) }), 400, "unknown_field");
  });

  it("adds no cross-origin headers to any reply", async () => {
    const replies = [
      await capture({ kind: "note", note: "x" }, { headers: bearer(TOKEN) }),
      await capture({ kind: "note", note: "x" }, { headers: bearer(generateToken()) }),
    ];
    for (const response of replies) {
      expect([...response.headers.keys()].filter((name) => name.startsWith("access-control-"))).toEqual([]);
    }
  });

  it("keeps the token and its hash out of every log line and every reply", async () => {
    const stray = generateToken();
    const replies = [
      await capture({ kind: "note", note: "x" }, { headers: bearer(TOKEN) }),
      await capture({ kind: "note", note: "" }, { headers: bearer(TOKEN) }),
      await capture(null, { raw: "{not json", headers: bearer(TOKEN) }),
      await capture({ kind: "note", note: "x" }, { headers: bearer(stray) }),
      await capture({ kind: "note", note: "x" }, { headers: bearer(`${TOKEN}x`) }),
      await upload({ contentType: "image/png", size: 12 }, { headers: bearer(TOKEN) }),
      await upload({ contentType: "text/html", size: 5 }, { headers: bearer(TOKEN) }),
    ];
    refuseAtInsert = "over_limit";
    replies.push(await capture({ kind: "note", note: "x" }, { headers: bearer(TOKEN) }));
    refuseAtInsert = "unauthorized";
    replies.push(await capture({ kind: "note", note: "x" }, { headers: bearer(TOKEN) }));
    backend.fail();
    replies.push(await capture({ kind: "note", note: "x" }, { headers: bearer(TOKEN) }));

    const texts = await Promise.all(replies.map(async (response) => `${[...response.headers].join(" ")} ${await response.text()}`));
    expect(lines).toHaveLength(10);
    for (const text of [...texts, ...lines]) {
      for (const secret of [TOKEN, TOKEN.slice(4), stray, hashToken(TOKEN), hashToken(stray), "tka_", "Bearer"]) {
        expect(text).not.toContain(secret);
      }
    }
  });
});

describe("logs and replies carry no content", () => {
  const secretLink = `https://example.com/${SENTINEL}?token=${SENTINEL}`;

  async function everyReply(): Promise<string[]> {
    const replies = [
      await capture({ kind: "link", url: secretLink, note: SENTINEL, id: ID }),
      await capture({ kind: "link", url: secretLink, note: SENTINEL, id: ID }),
      await capture({ kind: "note", note: SENTINEL }),
      await capture({ kind: "note", note: SENTINEL, user_id: SENTINEL }),
      await capture({ kind: "link", url: `ftp://${SENTINEL}.example/` }),
      await capture({ kind: "link", url: `https://${SENTINEL}:${SENTINEL}@example.com/` }),
      await capture({ kind: "note", note: SENTINEL.repeat(2000) }),
      await capture({ kind: SENTINEL }),
      await capture({ kind: "note", note: "x", id: SENTINEL }),
      await capture(null, { raw: `{"kind":"note","note":"${SENTINEL}"` }),
      await capture({ kind: "note", note: SENTINEL }, { headers: { origin: `https://${SENTINEL}.example` } }),
      await capture({ kind: "note", note: SENTINEL }, { headers: { "content-type": `text/${SENTINEL}` } }),
      await upload({ contentType: SENTINEL, size: 1 }),
    ];
    return Promise.all(replies.map((response) => response.text()));
  }

  it("keeps the link and the note out of every log line and every reply", async () => {
    const replies = await everyReply();
    expect(replies).toHaveLength(13);
    expect(lines).toHaveLength(13);
    for (const text of [...replies, ...lines]) expect(text).not.toContain(SENTINEL);
    // The user's id is not logged either.
    for (const line of lines) expect(line).not.toContain(USER);
  });

  it("logs the event, the item id, the kind and the outcome", async () => {
    await capture({ kind: "link", url: secretLink, id: ID });
    await capture({ kind: "note", note: " " });
    await upload({ contentType: "image/png", size: 12, id: ID });
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { source: "capture", event: "capture", itemId: ID, kind: "link", auth: "session", outcome: "created", ms: 5 },
      { source: "capture", event: "capture", auth: "session", outcome: "empty_note", ms: 5 },
      { source: "capture", event: "upload_store", itemId: ID, kind: "image", auth: "session", outcome: "stored", ms: 5 },
    ]);
  });

  it("keeps a file refused for its bytes out of the reply and the log, which names only the outcome (USE-131)", async () => {
    const page = Buffer.from(`<!doctype html><title>${SENTINEL}</title><p>${SENTINEL}</p>`);
    const response = await upload({ contentType: "image/png", id: ID }, { raw: new Uint8Array(page) });
    expect(response.status).toBe(415);
    expect(await response.text()).not.toContain(SENTINEL);
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "capture", event: "upload_store", auth: "session", outcome: "unsupported_file_type", ms: 5 }]);
  });

  it("answers a backend failure with a fixed 500 and logs no detail", async () => {
    backend.fail();
    const saved = await capture({ kind: "note", note: SENTINEL });
    const reserved = await upload({ contentType: "image/png", size: 12 });
    for (const response of [saved, reserved]) {
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(JSON.parse(text).error).toBe("server_error");
      expect(text).not.toContain(SENTINEL);
    }
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["server_error", "server_error"]);
    for (const line of lines) expect(line).not.toContain(SENTINEL);
  });

  it("answers 500, not a crash, when the session cannot be checked", async () => {
    deps.authenticate = async () => {
      throw new Error(SENTINEL);
    };
    const response = await capture({ kind: "note", note: "x" });
    expect(response.status).toBe(500);
    expect(lines.join("")).not.toContain(SENTINEL);
  });
});

// A page names the account it was drawn for in a header. The header can only
// turn a request into a refusal (see src/lib/auth/page-account.ts).
describe("the account a page was drawn for", () => {
  const ACCOUNT = "x-tuckaway-account";
  const note = { kind: "note", id: ID, note: "from a stale tab" };
  const reserve = { id: ID, contentType: "image/png", size: 100 };

  it("saves as before when the header names the signed-in account", async () => {
    expect((await capture(note, { headers: { [ACCOUNT]: USER } })).status).toBe(201);
    expect(backend.items.get(ID)?.owner).toBe(USER);
    expect((await upload({ ...reserve, id: OTHER_ID }, { headers: { [ACCOUNT]: USER } })).status).toBe(201);
  });

  it("saves as before when no header is sent", async () => {
    expect((await capture(note)).status).toBe(201);
    expect((await upload({ ...reserve, id: OTHER_ID })).status).toBe(201);
  });

  it.each([
    ["another account's id", OTHER],
    ["the signed-in id with something after it", `${USER}0`],
    ["an empty value", ""],
    ["something that is not an id", "not-an-id-zz"],
  ])("refuses a save and a reservation that name %s, and writes nothing", async (_what, named) => {
    for (const send of [() => capture(note, { headers: { [ACCOUNT]: named } }), () => upload(reserve, { headers: { [ACCOUNT]: named } })]) {
      const response = await send();
      expect(response.status).toBe(409);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.json()).toEqual({ error: "account_changed", message: "This page was loaded for a different account. Load it again." });
    }
    expect(backend.items.size).toBe(0);
    expect(backend.storedPaths).toEqual([]);
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["account_changed", "account_changed"]);
    // The header's value is in no log line.
    if (named !== "") expect(lines.join()).not.toContain(named);
  });

  // The fault this closes: tab 2 was drawn for USER, the browser is now
  // signed in as OTHER, and tab 2 saves. Without the check the item lands in
  // OTHER's account.
  it("stores nothing in the new account when a page drawn for the old one saves", async () => {
    signedInAs = OTHER;
    expect((await capture(note, { headers: { [ACCOUNT]: USER } })).status).toBe(409);
    expect(backend.items.size).toBe(0);
  });

  it("gives nothing of the named account: the header is not a way in", async () => {
    backend.items.set(ID, { id: ID, kind: "note", user_note_sealed: sealText(backend.keyOf(OTHER), "items.user_note", ID, SENTINEL), own_words: [], words_version: TOKENIZER_VERSION, skip_ai: false, owner: OTHER });
    const response = await capture({ kind: "note", id: ID, note: "x" }, { headers: { [ACCOUNT]: OTHER } });
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(text).not.toContain(SENTINEL);
    expect(text).not.toContain(OTHER);
    expect(backend.items.get(ID)?.owner).toBe(OTHER);
    expect(backend.items.size).toBe(1);
  });

  it("checks who is signed in and where the request came from first", async () => {
    signedInAs = null;
    expect((await capture(note, { headers: { [ACCOUNT]: USER } })).status).toBe(401);
    signedInAs = USER;
    expect((await capture(note, { headers: { [ACCOUNT]: OTHER, origin: "https://evil.example" } })).status).toBe(403);
  });

  describe("on a request with a capture token", () => {
    const TOKEN = generateToken();

    beforeEach(() => {
      // The real `authenticate`: OTHER owns the token, and the browser, if
      // its cookie comes along, is signed in as USER.
      deps.authenticate = (request) =>
        authenticate(request, {
          session: async () => (signedInAs ? backend.context(signedInAs) : null),
          token: async (tokenHash) => (tokenHash === hashToken(TOKEN) ? { ...backend.context(OTHER), auth: "token" } : null),
        });
    });

    const bearer = (token: string, account?: string) => ({ authorization: `Bearer ${token}`, origin: null, ...(account === undefined ? {} : { [ACCOUNT]: account }) });

    // A token names its own account, so the header has nothing to say.
    it.each([
      ["no header", undefined],
      ["the token owner's id", OTHER],
      ["another account's id", USER],
      ["an empty value", ""],
      ["something that is not an id", "not-an-id-zz"],
    ])("saves for the token's owner with %s, the same every time", async (_what, named) => {
      const saved = await capture(note, { headers: bearer(TOKEN, named) });
      expect(`${saved.status} ${await saved.text()}`).toBe(`201 ${JSON.stringify({ id: ID, status: "saved" })}`);
      expect(backend.saved(ID)).toMatchObject({ owner: OTHER, user_note: "from a stale tab" });
      const link = await upload({ ...reserve, id: OTHER_ID }, { headers: bearer(TOKEN, named) });
      expect(link.status).toBe(201);
      expect(backend.storedPaths).toEqual([`${OTHER}/${OTHER_ID}.png`]);
      expect(lines.map((line) => JSON.parse(line))).toMatchObject([{ auth: "token", outcome: "created" }, { auth: "token" }]);
      if (named) expect(lines.join()).not.toContain(named === OTHER ? "never-present" : named);
    });

    it("never saves into the account the header names", async () => {
      await capture(note, { headers: bearer(TOKEN, USER) });
      expect([...backend.items.values()].map((item) => item.owner)).toEqual([OTHER]);
    });

    it("does not turn a bad token into a session, or into account_changed, whatever the header says", async () => {
      for (const named of [undefined, USER, OTHER]) {
        const response = await capture(note, { headers: bearer(generateToken(), named) });
        expect(`${response.status} ${await response.text()}`).toBe('401 {"error":"unauthorized","message":"Sign in first."}');
      }
      expect(backend.items.size).toBe(0);
    });

    it("still applies to a session request that carries a Basic header", async () => {
      const response = await capture(note, { headers: { authorization: "Basic dXNlcjpwYXNz", [ACCOUNT]: OTHER } });
      expect(response.status).toBe(409);
      expect((await response.json()).error).toBe("account_changed");
      expect(backend.items.size).toBe(0);
    });
  });
});

describe("the account's limits (USE-102)", () => {
  // 21:30:00.250 UTC: two and a half hours, rounded up, before the next UTC midnight.
  const NOW = Date.parse("2026-12-09T21:30:00.250Z");

  beforeEach(() => {
    deps = { ...deps, now: () => NOW };
  });

  it("answers today's limit with 429 daily_limit, the number, when it opens again and Retry-After, and saves nothing", async () => {
    backend.limits.set(USER, { outcome: "daily_limit", limit: 50 });
    const { response, startsRun } = await handleCaptureRequest(post("/api/capture", { kind: "note", note: "one more", id: ID }), deps);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: "daily_limit",
      message: "This account has reached its daily limit of new items. Try again after the time in resetsAt.",
      limit: 50,
      resetsAt: "2026-12-10T00:00:00.000Z",
    });
    expect(response.headers.get("retry-after")).toBe("9000");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(startsRun).toBe(false);
    expect(backend.items.size).toBe(0);
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({ event: "capture", outcome: "daily_limit" }));
  });

  it("answers the item limit with 429 item_limit and the number, with no time: only deleting makes room", async () => {
    backend.limits.set(USER, { outcome: "item_limit", limit: 500 });
    const response = await capture({ kind: "link", url: "https://example.com/full", id: ID });
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "item_limit", message: "This account has reached its limit of items. Delete items in Tuckaway to save more.", limit: 500 });
    expect(response.headers.get("retry-after")).toBeNull();
    expect(backend.items.size).toBe(0);
  });

  it("leaves the number out when it could not be read, and still refuses", async () => {
    backend.limits.set(USER, { outcome: "item_limit", limit: null });
    const response = await capture({ kind: "note", note: "x", id: ID });
    expect(response.status).toBe(429);
    expect(Object.keys(await response.json()).sort()).toEqual(["error", "message"]);
  });

  it("still answers a repeat of a save that already succeeded as saved, at the limit", async () => {
    expect((await capture({ kind: "note", note: "first", id: ID })).status).toBe(201);
    backend.limits.set(USER, { outcome: "daily_limit", limit: 50 });
    const again = await capture({ kind: "note", note: "first", id: ID });
    expect(again.status).toBe(200);
    expect((await again.json()).status).toBe("saved");
  });

  it("refuses a confirmed image the same way", async () => {
    backend.files.set(`${USER}/${ID}.png`, { size: 70, contentType: SEALED });
    backend.limits.set(USER, { outcome: "daily_limit", limit: 50 });
    const response = await capture({ kind: "image", id: ID, contentType: "image/png" });
    expect(response.status).toBe(429);
    expect((await response.json()).error).toBe("daily_limit");
  });

  it("gives a token's request the same answer", async () => {
    deps = { ...deps, authenticate: async () => ({ ...backend.context(OTHER), auth: "token" as const }) };
    backend.limits.set(OTHER, { outcome: "daily_limit", limit: 50 });
    const response = await capture({ kind: "note", note: "from a shortcut" }, { headers: { origin: null } });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "daily_limit", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" });
    expect(response.headers.get("retry-after")).toBe("9000");
  });
});

describe("the pace of an account's large writes (USE-398)", () => {
  const SLOW_DOWN = { error: "slow_down", message: "Too many requests. Try again after the number of seconds in Retry-After.", retryAfter: 60 };

  async function expectSlowDown(response: Response) {
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual(SLOW_DOWN);
    expect(response.headers.get("retry-after")).toBe("60");
  }

  /** A context whose storage refuses every file without a reason, as storage passes on its trigger's refusal. */
  const refusing = (overWritePace: CaptureContext["overWritePace"]): CaptureContext => ({
    ...backend.context(USER),
    storeFile: async () => {
      throw new CaptureBackendError("store");
    },
    overWritePace,
  });

  it.each([
    ["a link", { kind: "link", url: "https://example.com/pace", id: ID }],
    ["a note", { kind: "note", note: "one more", id: ID }],
    ["an image's confirm", { kind: "image", id: ID, contentType: "image/png" }],
  ])("answers %s with the request limits' own 429, one minute, and starts no run", async (_name, body) => {
    backend.files.set(`${USER}/${ID}.png`, { size: 70, contentType: SEALED });
    backend.overPace.add(USER);
    const { response, startsRun } = await handleCaptureRequest(post("/api/capture", body), deps);
    await expectSlowDown(response);
    expect(startsRun).toBe(false);
    expect(backend.items.size).toBe(0);
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({ event: "capture", outcome: "slow_down" }));
    // Nothing is left of the refusal: the same save goes through once there is room.
    backend.overPace.clear();
    expect((await capture(body)).status).toBe(201);
  });

  it("gives a token's request the same answer", async () => {
    deps = { ...deps, authenticate: async () => ({ ...backend.context(OTHER), auth: "token" as const }) };
    backend.overPace.add(OTHER);
    await expectSlowDown(await capture({ kind: "note", note: "from a shortcut" }, { headers: { origin: null } }));
  });

  it("answers an upload that storage refused for the pace the same way, and stores nothing", async () => {
    deps = { ...deps, authenticate: async () => refusing(async () => true) };
    await expectSlowDown(await upload({ contentType: "image/png", size: 10, id: ID }));
    expect(backend.storedPaths).toEqual([]);
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({ event: "upload_store", outcome: "slow_down" }));
  });

  it("asks about the pace only after storage has refused the file, and after room and a stored file are ruled out", async () => {
    const overWritePace = vi.fn(async () => true);
    deps = { ...deps, authenticate: async () => ({ ...backend.context(USER), overWritePace }) };
    expect((await upload({ contentType: "image/png", size: 10, id: ID })).status).toBe(201);
    // The file above is found, so the refusal of a second one isn't put down to the pace.
    await expectRefused(await upload({ contentType: "image/png", size: 10, id: ID }), 409, "upload_exists");
    backend.space.set(USER, { used: SPACE_MAX, max: SPACE_MAX });
    expect(await (await upload({ contentType: "image/png", size: 10, id: OTHER_ID })).json()).toMatchObject({ error: "storage_full" });
    expect(overWritePace).not.toHaveBeenCalled();
  });

  it.each([
    ["the pace has room", async () => false],
    ["the caller is a token, which can't ask", undefined],
  ])("still answers a storage failure 500 when %s", async (_name, overWritePace) => {
    deps = { ...deps, authenticate: async () => refusing(overWritePace) };
    await expectRefused(await upload({ contentType: "image/png", size: 10, id: ID }), 500, "server_error");
  });
});

describe("the part of the day an import may use (USE-189)", () => {
  // 21:30:00.250 UTC: two and a half hours, rounded up, before the next UTC midnight.
  const NOW = Date.parse("2026-12-09T21:30:00.250Z");
  const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";
  const confirm = () => ({ kind: "image", id: ID, contentType: "image/png", importId: IMPORT });

  beforeEach(() => {
    deps = { ...deps, now: () => NOW };
    backend.imports.set(IMPORT, USER);
    backend.files.set(`${USER}/${ID}.png`, { size: 70, contentType: SEALED });
  });

  it("answers an imported image at the cap with 429 import_cap, the cap, when it opens again and Retry-After, and saves nothing", async () => {
    backend.limits.set(USER, { outcome: "import_cap", limit: 40 });
    const { response, startsRun } = await handleCaptureRequest(post("/api/capture", confirm()), deps);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: "import_cap",
      message: "This import has reached the part of today's new items that imports can use. The rest of the day is kept for other saves. Try again after the time in resetsAt.",
      limit: 40,
      resetsAt: "2026-12-10T00:00:00.000Z",
    });
    expect(response.headers.get("retry-after")).toBe("9000");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(startsRun).toBe(false);
    expect(backend.items.size).toBe(0);
    // The code only: nothing of the image, the import or the account's numbers.
    const logged = lines.map((line) => JSON.parse(line)).filter((line) => line.event === "capture");
    expect(logged).toContainEqual(expect.objectContaining({ outcome: "import_cap", kind: "image" }));
    expect(JSON.stringify(logged)).not.toContain(IMPORT);
  });

  it("leaves the cap out when it could not be read, and still says when imports open again", async () => {
    backend.limits.set(USER, { outcome: "import_cap", limit: null });
    const response = await capture(confirm());
    expect(response.status).toBe(429);
    expect(Object.keys(await response.json()).sort()).toEqual(["error", "message", "resetsAt"]);
    expect(response.headers.get("retry-after")).toBe("9000");
  });

  it("still answers a repeat of an image already saved as saved, at the cap", async () => {
    expect((await capture(confirm())).status).toBe(201);
    backend.limits.set(USER, { outcome: "import_cap", limit: 40 });
    const again = await capture(confirm());
    expect(again.status).toBe(200);
    expect((await again.json()).status).toBe("saved");
  });
});

describe("the account's request limits (USE-116)", () => {
  const SLOW_DOWN = { error: "slow_down", message: "Too many requests. Try again after the number of seconds in Retry-After.", retryAfter: 37 };

  it("counts every capture and every upload, each once, before anything else is asked", async () => {
    await capture({ kind: "note", note: "x", id: ID });
    await upload({ contentType: "image/png", size: 12, id: OTHER_ID });
    expect(backend.asked.filter((call) => call.startsWith("takeRequest"))).toEqual([`takeRequest ${USER}`, `takeRequest ${USER}`]);
    expect(backend.asked[0]).toBe(`takeRequest ${USER}`);
    expect(backend.asked[backend.asked.indexOf(`insertItem ${USER}`) + 1]).toBe(`takeRequest ${USER}`);
  });

  it.each([
    ["a save", () => capture({ kind: "note", note: "x", id: ID })],
    ["an image's confirm", () => capture({ kind: "image", contentType: "image/png", id: ID })],
    ["an upload", () => upload({ contentType: "image/png", size: 12, id: ID })],
  ])("answers %s over a limit with 429 slow_down and Retry-After, and reads, stores and saves nothing", async (_name, send) => {
    backend.verdicts.set(USER, { outcome: "slow_down", retryAfter: 37 });
    const response = await send();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("37");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(SLOW_DOWN);
    expect(backend.asked).toEqual([`takeRequest ${USER}`]);
    expect(backend.items.size).toBe(0);
    expect(backend.storedPaths).toEqual([]);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ auth: "session", outcome: "slow_down" });
  });

  it("starts no worker run for a capture over a limit", async () => {
    backend.verdicts.set(USER, { outcome: "slow_down", retryAfter: 37 });
    const reply = await handleCaptureRequest(post("/api/capture", { kind: "note", note: "x", id: ID }), deps);
    expect(reply.startsRun).toBe(false);
  });

  it("answers signed out when the database refused the session before counting", async () => {
    backend.verdicts.set(USER, { outcome: "signed_out" });
    await expectRefused(await capture({ kind: "note", note: "x", id: ID }), 401, "unauthorized");
    await expectRefused(await upload({ contentType: "image/png", size: 12, id: ID }), 401, "unauthorized");
    expect(backend.asked).toEqual([`takeRequest ${USER}`, `takeRequest ${USER}`]);
  });

  it("fails, and does nothing else, when the count cannot be taken", async () => {
    backend.verdicts.set(USER, "fails");
    await expectRefused(await capture({ kind: "note", note: "x", id: ID }), 500, "server_error");
    await expectRefused(await upload({ contentType: "image/png", size: 12, id: ID }), 500, "server_error");
    expect(backend.asked).toEqual([`takeRequest ${USER}`, `takeRequest ${USER}`]);
  });

  it("does not count a request turned away before it: from another site, or for another account", async () => {
    await capture({ kind: "note", note: "x", id: ID }, { headers: { origin: "https://evil.example" } });
    await capture({ kind: "note", note: "x", id: ID }, { headers: { "x-tuckaway-account": OTHER } });
    await upload({ contentType: "image/png", size: 12, id: ID }, { headers: { origin: null } });
    expect(backend.asked).toEqual([]);
  });

  it("counts one account's requests only against that account: another's at its limit changes nothing", async () => {
    backend.verdicts.set(OTHER, { outcome: "slow_down", retryAfter: 37 });
    expect((await capture({ kind: "note", note: "x", id: ID })).status).toBe(201);
  });
});

// USE-194, decision 203: a session's request marked as the import's is
// counted against the import's part of the minute; every other request, and a
// token's whatever it carries, with the whole minute. The count still comes
// first, and its refusal is the same reply, logged as the import's.
describe("the import's part of the minute (USE-194)", () => {
  const MARK = { "x-tuckaway-import": "1" };
  const SLOW_DOWN = { error: "slow_down", message: "Too many requests. Try again after the number of seconds in Retry-After.", retryAfter: 37 };
  const counted = () => backend.asked.filter((call) => call.startsWith("takeRequest"));

  it("counts a session's marked upload and save against the import's part, first, and the same requests unmarked against the whole minute", async () => {
    const importId = OTHER_ID;
    backend.imports.set(importId, USER);
    expect((await upload({ contentType: "image/png", size: 12, id: ID }, { headers: MARK })).status).toBe(201);
    expect(backend.asked[0]).toBe(`takeRequest ${USER} import`);
    expect((await capture({ kind: "image", contentType: "image/png", id: ID, importId }, { headers: MARK })).status).toBe(201);
    expect(backend.asked[backend.asked.indexOf(`storeFile ${USER}`) + 1]).toBe(`takeRequest ${USER} import`);
    const second = "5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f";
    expect((await upload({ contentType: "image/png", size: 12, id: second })).status).toBe(201);
    expect((await capture({ kind: "image", contentType: "image/png", id: second })).status).toBe(201);
    expect(counted()).toEqual([`takeRequest ${USER} import`, `takeRequest ${USER} import`, `takeRequest ${USER}`, `takeRequest ${USER}`]);
  });

  it("holds a marked link or note to the import's part too: the mark can only lower its own request's number", async () => {
    expect((await capture({ kind: "link", url: "https://example.com/", id: ID }, { headers: MARK })).status).toBe(201);
    expect((await capture({ kind: "note", note: "x", id: OTHER_ID }, { headers: MARK })).status).toBe(201);
    expect(counted()).toEqual([`takeRequest ${USER} import`, `takeRequest ${USER} import`]);
  });

  it.each([
    ["an empty value", ""],
    ["0", "0"],
    ["true", "true"],
  ])("counts a request whose mark is %s with the whole minute", async (_name, value) => {
    await capture({ kind: "note", note: "x", id: ID }, { headers: { "x-tuckaway-import": value } });
    expect(counted()).toEqual([`takeRequest ${USER}`]);
  });

  it.each([
    ["a save", () => capture({ kind: "note", note: "x", id: ID }, { headers: MARK })],
    ["an image's confirm", () => capture({ kind: "image", contentType: "image/png", id: ID, importId: OTHER_ID }, { headers: MARK })],
    ["an upload", () => upload({ contentType: "image/png", size: 12, id: ID }, { headers: MARK })],
  ])("answers %s past the import's part with the same 429 slow_down and Retry-After, reads, stores and saves nothing, and logs it as the import's", async (_name, send) => {
    backend.verdicts.set(USER, { outcome: "slow_down", retryAfter: 37 });
    const response = await send();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("37");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(SLOW_DOWN);
    expect(backend.asked).toEqual([`takeRequest ${USER} import`]);
    expect(backend.items.size).toBe(0);
    expect(backend.storedPaths).toEqual([]);
    // The same line as any refusal for the minute, with its own outcome and nothing more.
    const line = JSON.parse(lines.at(-1)!);
    expect(Object.keys(line).sort()).toEqual(["auth", "event", "ms", "outcome", "source"]);
    expect(line).toMatchObject({ source: "capture", auth: "session", outcome: "import_slow_down" });
  });

  it("logs an unmarked request's refusal as before", async () => {
    backend.verdicts.set(USER, { outcome: "slow_down", retryAfter: 37 });
    await capture({ kind: "note", note: "x", id: ID });
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ auth: "session", outcome: "slow_down" });
  });

  it("does not count a marked request turned away before the count: from another site, or for another account", async () => {
    await capture({ kind: "note", note: "x", id: ID }, { headers: { ...MARK, origin: "https://evil.example" } });
    await upload({ contentType: "image/png", size: 12, id: ID }, { headers: { ...MARK, "x-tuckaway-account": OTHER } });
    expect(backend.asked).toEqual([]);
  });

  describe("with a capture token", () => {
    const TOKEN = generateToken();

    beforeEach(() => {
      deps.authenticate = (request) =>
        authenticate(request, {
          session: async () => null,
          token: async (tokenHash) => (tokenHash === hashToken(TOKEN) ? { ...backend.context(OTHER), auth: "token" } : null),
        });
    });

    it("answers a marked request with the lookup's verdict over the whole minute: a token never imports", async () => {
      const headers = { authorization: `Bearer ${TOKEN}`, origin: null, ...MARK };
      expect((await capture({ kind: "note", note: "from a shortcut", id: ID }, { headers })).status).toBe(201);
      expect((await upload({ contentType: "image/png", size: 12, id: OTHER_ID }, { headers })).status).toBe(201);
      expect(counted()).toEqual([`takeRequest ${OTHER}`, `takeRequest ${OTHER}`]);
    });

    it("logs a token's refusal as the account's, not the import's", async () => {
      backend.verdicts.set(OTHER, { outcome: "slow_down", retryAfter: 37 });
      const response = await capture({ kind: "note", note: "x", id: ID }, { headers: { authorization: `Bearer ${TOKEN}`, origin: null, ...MARK } });
      expect(response.status).toBe(429);
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ auth: "token", outcome: "slow_down" });
    });
  });
});

describe("the account's space for images (USE-101)", () => {
  const path = `${USER}/${ID}.png`;

  /** The context, with the first look, one call for each of the id's names (USE-217), made before another upload of the id stored its file. */
  function lookedEarly(): CaptureContext {
    const own = backend.context(USER);
    const firstLook = uploadPaths(USER, ID).length;
    let calls = 0;
    return { ...own, fileInfo: async (at) => (calls++ < firstLook ? null : own.fileInfo(at)) };
  }

  it("gives no link for an image that would pass the space once sealed: 429 storage_full with the limit, no Retry-After", async () => {
    // Room for 10 bytes of image: an 11-byte image is 40 bytes stored (USE-140).
    backend.space.set(USER, { used: SPACE_MAX - (10 + OVERHEAD), max: SPACE_MAX });
    const response = await upload({ contentType: "image/png", size: 11, id: ID });
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: "storage_full",
      message: "There isn't enough space left in this account for this image. Delete images in Tuckaway to make room. Links and notes can still be saved.",
      limitBytes: SPACE_MAX,
    });
    expect(response.headers.get("retry-after")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ event: "upload_store", outcome: "storage_full" });
  });

  it("stores an image that exactly fills the space once sealed", async () => {
    backend.space.set(USER, { used: SPACE_MAX - (10 + OVERHEAD), max: SPACE_MAX });
    const response = await upload({ contentType: "image/png", size: 10, id: ID });
    expect(response.status).toBe(201);
    expect(backend.files.get(path)).toEqual({ size: 10 + OVERHEAD, contentType: SEALED });
  });

  it("counts the sealed size, not the image's: an image that fits by up to 29 bytes is refused before storage (USE-140)", async () => {
    // The image fits; sealed, it is 1 byte over.
    backend.space.set(USER, { used: SPACE_MAX - (10 + OVERHEAD - 1), max: SPACE_MAX });
    const response = await upload({ contentType: "image/png", size: 10, id: ID });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "storage_full", limitBytes: SPACE_MAX });
    expect(backend.asked).not.toContain(`storeFile ${USER}`);
  });

  it("answers storage_full, not a server error, when storage refuses to sign for an account already at its limit", async () => {
    backend.space.set(USER, { used: SPACE_MAX, max: SPACE_MAX });
    const response = await upload({ contentType: "image/png", size: 12, id: ID });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "storage_full", limitBytes: SPACE_MAX });
  });

  it("still answers a sign failure that is not space as a server error", async () => {
    backend.space.set(USER, { used: SPACE_MAX, max: SPACE_MAX });
    // Storage refuses, and the space read again shows room: not the space.
    deps = {
      ...deps,
      authenticate: async () => ({ ...backend.context(USER), fileSpace: async () => ({ used: 0, max: SPACE_MAX }) }),
    };
    await expectRefused(await upload({ contentType: "image/png", size: 12, id: ID }), 500, "server_error");
  });

  it("still answers upload_exists for a file already uploaded, though it is counted in the space used", async () => {
    // The file of an earlier try whose confirm was lost: its own bytes must not refuse it.
    backend.files.set(path, { size: 39, contentType: SEALED });
    backend.space.set(USER, { used: SPACE_MAX - 5, max: SPACE_MAX });
    await expectRefused(await upload({ contentType: "image/png", size: 10, id: ID }), 409, "upload_exists");
  });

  // USE-131, QA's finding: a retry sent while its first try was still being
  // stored. The retry looked for the file just before the first try's file
  // was stored, and that file then took the last of the space. The retry
  // would add nothing, so it gets 409 upload_exists and the client confirms
  // the item; the client takes storage_full as final.
  describe("when another upload of the id stored its file after the look, and the space then has no room for a second copy (USE-131)", () => {
    const copy = 10 + OVERHEAD;

    beforeEach(() => {
      // As storage stands once the other upload is stored: its file, and
      // room left for 5 bytes.
      backend.files.set(path, { size: copy, contentType: SEALED });
      backend.space.set(USER, { used: SPACE_MAX - 5, max: SPACE_MAX });
    });

    it("answers upload_exists, not storage_full, when the space read after the look counts that file", async () => {
      deps = { ...deps, authenticate: async () => lookedEarly() };
      await expectRefused(await upload({ contentType: "image/png", size: 10, id: ID }), 409, "upload_exists");
      expect(backend.asked).not.toContain(`storeFile ${USER}`);
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ event: "upload_store", outcome: "upload_exists" });
    });

    it("answers upload_exists, not storage_full, when storage refuses the bytes because that file took the room after the space was read", async () => {
      let reads = 0;
      deps = {
        ...deps,
        authenticate: async () => {
          const early = lookedEarly();
          return {
            ...early,
            // The first read, like the look, came before that file was stored.
            fileSpace: async () => (reads++ === 0 ? { used: SPACE_MAX - 5 - copy, max: SPACE_MAX } : early.fileSpace()),
            // Storage's trigger refuses the bytes, as storage holds that file now.
            storeFile: async () => {
              throw new CaptureBackendError("store");
            },
          };
        },
      };
      await expectRefused(await upload({ contentType: "image/png", size: 10, id: ID }), 409, "upload_exists");
      expect(reads).toBe(2);
    });

    it("still answers storage_full for another id, which has no file", async () => {
      deps = { ...deps, authenticate: async () => lookedEarly() };
      const response = await upload({ contentType: "image/png", size: 10, id: OTHER_ID });
      expect(response.status).toBe(429);
      expect(await response.json()).toMatchObject({ error: "storage_full", limitBytes: SPACE_MAX });
    });
  });

  // USE-217: one id holds one file, whatever type it is sent as. Another
  // upload of the id stored its file as a PNG just after this one, sent as a
  // JPEG, looked under all three names and found nothing.
  describe("when another upload of the id stored its file as another type after the look (USE-217)", () => {
    beforeEach(() => {
      backend.files.set(path, { size: 10 + OVERHEAD, contentType: SEALED });
    });

    it("answers upload_exists, not storage_full, when the space read after the look counts that file and has no room for a second", async () => {
      backend.space.set(USER, { used: SPACE_MAX - 5, max: SPACE_MAX });
      deps = { ...deps, authenticate: async () => lookedEarly() };
      await expectRefused(await upload({ contentType: "image/jpeg", size: 10, id: ID }), 409, "upload_exists");
      expect(backend.asked).not.toContain(`storeFile ${USER}`);
    });

    it("answers upload_exists when storage refuses the bytes with 409, as its trigger refuses a second file for the id", async () => {
      backend.space.set(USER, { used: 0, max: SPACE_MAX });
      deps = { ...deps, authenticate: async () => lookedEarly() };
      await expectRefused(await upload({ contentType: "image/jpeg", size: 10, id: ID }), 409, "upload_exists");
      expect(backend.asked).toContain(`storeFile ${USER}`);
      expect(backend.storedPaths).toEqual([]);
    });

    it("answers upload_exists, not a server error, when storage refuses the bytes in a way the route can't read and the space has room", async () => {
      backend.space.set(USER, { used: 0, max: SPACE_MAX });
      const refusing = (): CaptureContext => ({
        ...lookedEarly(),
        storeFile: async () => {
          throw new CaptureBackendError("store");
        },
      });
      deps = { ...deps, authenticate: async () => refusing() };
      await expectRefused(await upload({ contentType: "image/jpeg", size: 10, id: ID }), 409, "upload_exists");
      // The same refusal for an id with no file is still a server error.
      await expectRefused(await upload({ contentType: "image/jpeg", size: 10, id: OTHER_ID }), 500, "server_error");
    });
  });

  it("sends the image to storage when the space can't be read: storage's trigger decides", async () => {
    backend.space.set(USER, { used: SPACE_MAX - (15 + OVERHEAD), max: SPACE_MAX });
    backend.spaceUnreadable();
    // It fits: stored.
    expect((await upload({ contentType: "image/png", size: 10, id: ID })).status).toBe(201);
    // It doesn't: storage refuses, and with no space to read the app can't
    // name the reason, so it is a server error, never a stored file.
    await expectRefused(await upload({ contentType: "image/png", size: 20, id: OTHER_ID }), 500, "server_error");
    expect(backend.storedPaths).toEqual([`${USER}/${ID}.png`]);
  });

  it("answers storage_full when another upload took the room between the look and the bytes", async () => {
    // The look sees room; storage then holds less, as after a race.
    let looks = 0;
    deps = {
      ...deps,
      authenticate: async () => ({ ...backend.context(USER), fileSpace: async () => (looks++ === 0 ? { used: 0, max: SPACE_MAX } : { used: SPACE_MAX, max: SPACE_MAX }) }),
    };
    backend.space.set(USER, { used: SPACE_MAX, max: SPACE_MAX });
    const response = await upload({ contentType: "image/png", size: 10, id: ID });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "storage_full", limitBytes: SPACE_MAX });
    expect(backend.storedPaths).toEqual([]);
  });

  it("counts only the caller's own space: another account at its limit changes nothing", async () => {
    backend.space.set(OTHER, { used: SPACE_MAX, max: SPACE_MAX });
    expect((await upload({ contentType: "image/png", size: 10, id: ID })).status).toBe(201);
  });

  it("gives a token's request the same answer", async () => {
    deps = { ...deps, authenticate: async () => ({ ...backend.context(OTHER), auth: "token" as const }) };
    backend.space.set(OTHER, { used: SPACE_MAX, max: SPACE_MAX });
    const response = await upload({ contentType: "image/png", size: 12 }, { headers: { origin: null } });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "storage_full", limitBytes: SPACE_MAX });
  });

  it("still saves links and notes for an account whose space is full", async () => {
    backend.space.set(USER, { used: SPACE_MAX, max: SPACE_MAX });
    expect((await capture({ kind: "note", note: "still fits", id: ID })).status).toBe(201);
  });
});

describe("the account's content key (USE-134)", () => {
  // A file already uploaded for the image's confirm, as the upload leaves it.
  const uploaded = () => backend.files.set(`${USER}/${ID}.png`, { size: 34, contentType: SEALED });

  it.each([
    ["a link", () => capture({ kind: "link", url: "https://example.com/a", id: ID }), "insertItem"],
    ["a note", () => capture({ kind: "note", note: "x", id: ID }), "insertItem"],
    ["an image's confirm", () => (uploaded(), capture({ kind: "image", contentType: "image/png", id: ID })), "fileInfo"],
    ["an upload", () => upload({ contentType: "image/png", size: 12, id: ID }), "idDeleted"],
  ])("is asked for once by %s, after the request is counted and before anything is looked up or stored", async (_name, send, next) => {
    expect((await send()).status).toBe(201);
    expect(backend.asked.slice(0, 3)).toEqual([`takeRequest ${USER}`, `accountKey ${USER}`, `${next} ${USER}`]);
    expect(backend.asked.filter((call) => call.startsWith("accountKey"))).toHaveLength(1);
  });

  it("is asked for by a token's save too", async () => {
    deps = { ...deps, authenticate: async () => ({ ...backend.context(OTHER), auth: "token" as const }) };
    expect((await capture({ kind: "note", note: "from a shortcut" }, { headers: { origin: null } })).status).toBe(201);
    expect(backend.asked.slice(0, 3)).toEqual([`takeRequest ${OTHER}`, `accountKey ${OTHER}`, `insertItem ${OTHER}`]);
  });

  it("is not asked for when the request is refused first", async () => {
    await capture({ kind: "note", note: "" });
    await capture({ kind: "note", note: "x" }, { raw: "{" });
    await upload({ contentType: "image/gif", size: 5, id: ID });
    expect(backend.asked.filter((call) => call.startsWith("accountKey"))).toEqual([]);
  });

  // A token cannot name an import (threat 107), and is refused before its
  // owner's key is asked for (USE-153).
  describe("for a token's image confirm", () => {
    const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";
    const confirm = (extra: Record<string, unknown> = {}) => capture({ kind: "image", contentType: "image/png", id: ID, ...extra }, { headers: { origin: null } });

    beforeEach(() => {
      deps = { ...deps, authenticate: async () => ({ ...backend.context(OTHER), auth: "token" as const }) };
      backend.files.set(`${OTHER}/${ID}.png`, { size: 34, contentType: SEALED });
      // The token's owner owns the import, so only the rule for tokens refuses it.
      backend.imports.set(IMPORT, OTHER);
    });

    it("is not asked for when the confirm names an import, which is refused with 400 invalid_import", async () => {
      await expectRefused(await confirm({ importId: IMPORT }), 400, "invalid_import");
      expect(backend.asked.filter((call) => call.startsWith("accountKey"))).toEqual([]);
    });

    it("is asked for once by the same confirm without the import, so the case above is the rule's", async () => {
      expect((await confirm()).status).toBe(201);
      expect(backend.asked.filter((call) => call.startsWith("accountKey"))).toEqual([`accountKey ${OTHER}`]);
    });
  });

  it.each([
    ["a missing main key", new ContentKeyError("missing"), "content_key"],
    ["a main key that fails its check", new ContentKeyError("check_failed"), "content_key"],
    ["an account key that does not open", new AccountKeyError("unwrap_failed"), "account_key"],
  ])("refuses every save with the plain server error for %s, and stores nothing", async (_name, error, outcome) => {
    backend.keyFails(error);
    uploaded();
    for (const send of [
      () => capture({ kind: "note", note: "x", id: OTHER_ID }),
      () => capture({ kind: "image", contentType: "image/png", id: ID }),
      () => upload({ contentType: "image/png", size: 12, id: OTHER_ID }),
    ]) {
      await expectRefused(await send(), 500, "server_error");
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ outcome });
    }
    expect(backend.storedPaths).toEqual([]);
    // Nothing was looked up or stored after the key was refused.
    expect(backend.asked.filter((call) => !/^(takeRequest|accountKey) /.test(call))).toEqual([]);
    // The log names the outcome only: nothing of the setting or the error.
    for (const line of lines) expect(line).not.toMatch(/CONTENT_KEY|missing|check_failed|unwrap_failed/);
  });

  it("answers a token revoked while its key was asked for as every refused token, on an upload too", async () => {
    deps = { ...deps, authenticate: async () => ({ ...backend.context(OTHER), auth: "token" as const }) };
    backend.keyFails(new CaptureRefused("unauthorized"));
    await expectRefused(await capture({ kind: "note", note: "x" }, { headers: { origin: null } }), 401, "unauthorized");
    await expectRefused(await upload({ contentType: "image/png", size: 12 }, { headers: { origin: null } }), 401, "unauthorized");
    expect(backend.storedPaths).toEqual([]);
  });
});


// USE-166: a session that saves an image to be read while its image
// allowance is reached is told when it will be read, for the share page
// (docs/DESIGN.md, "Image allowance (USE-166)", sections 7 and 8). A token's
// request never reads the allowance and its reply never changes.
describe("the image allowance (USE-166)", () => {
  const TOKEN = generateToken();
  const RESETS = "2027-01-24T00:00:00.000Z";
  const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";
  const reached = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: RESETS, reached: true };
  let read: string[];
  let allowance: typeof reached | null;

  /** The fake context, with an allowance reader that notes whose allowance was read. */
  const withAllowance = (ctx: CaptureContext): CaptureContext => ({
    ...ctx,
    async dataBudget() {
      read.push(ctx.userId);
      return allowance;
    },
  });

  beforeEach(() => {
    read = [];
    allowance = reached;
    backend.files.set(`${USER}/${ID}.png`, { size: 70, contentType: SEALED });
    backend.files.set(`${OTHER}/${ID}.png`, { size: 70, contentType: SEALED });
    backend.imports.set(IMPORT, USER);
    deps.authenticate = (request) =>
      authenticate(request, {
        session: async () => (signedInAs ? withAllowance(backend.context(signedInAs)) : null),
        // Even a token context that could read it must not be asked.
        token: async (tokenHash) => (tokenHash === hashToken(TOKEN) ? { ...withAllowance(backend.context(OTHER)), auth: "token" } : null),
      });
  });

  const image = (extra: Record<string, unknown> = {}) => ({ kind: "image", id: ID, contentType: "image/png", ...extra });

  it("tells a session when an image it saved to be read will be read, on a first save and on a repeat", async () => {
    const first = await capture(image());
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ id: ID, status: "saved", skipAi: false, imageWaitsUntil: RESETS });
    const repeat = await capture(image());
    expect(await repeat.json()).toEqual({ id: ID, status: "saved", skipAi: false, imageWaitsUntil: RESETS });
    expect(read).toEqual([USER, USER]);
  });

  it("says nothing more before the allowance is reached, or when it could not be read", async () => {
    allowance = { ...reached, usedBytes: 0, reached: false };
    expect(await (await capture(image())).json()).toEqual({ id: ID, status: "saved", skipAi: false });
    allowance = null;
    expect(await (await capture(image())).json()).toEqual({ id: ID, status: "saved", skipAi: false });
  });

  it("does not read it for an image that won't be read, a link, a note or an imported image", async () => {
    expect(await (await capture(image({ skipAi: true }))).json()).toEqual({ id: ID, status: "saved", skipAi: true });
    backend.items.clear();
    await capture({ kind: "link", url: "https://example.com/", id: ID });
    backend.items.clear();
    await capture({ kind: "note", note: "n", id: ID });
    backend.items.clear();
    const imported = await capture(image({ importId: IMPORT }));
    expect(imported.status).toBe(201);
    expect(Object.keys(await imported.json()).sort()).toEqual(["id", "skipAi", "status"]);
    expect(read).toEqual([]);
  });

  it("never reads it for a token's request, and the token's reply is exactly as before", async () => {
    const response = await capture(image(), { headers: { authorization: `Bearer ${TOKEN}`, origin: null } });
    expect(`${response.status} ${await response.text()}`).toBe(`201 ${JSON.stringify({ id: ID, status: "saved" })}`);
    expect(backend.items.get(ID)?.owner).toBe(OTHER);
    expect(read).toEqual([]);
  });
});
