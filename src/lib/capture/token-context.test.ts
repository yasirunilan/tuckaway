import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountKeyError, bytesForDatabase, ContentKeyError, newWrappedCandidate, openAccountKey, sealFile, sealText } from "@/lib/crypto";

import { withMainKey } from "../../../tests/content-key-env";
import { A as PATH_OWNER, FILE as PATH_FILE, REFUSED_PATHS } from "../../../tests/storage-path-cases";
import { CaptureBackendError, CaptureRefused, type NewItem } from "./context";
import { DEFAULT_DAILY_CAP, openTokenContext, readDailyCap } from "./token-context";

// The real crypto module, with new wrapped keys counted (USE-153).
vi.mock("@/lib/crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crypto")>();
  return { ...actual, newWrappedCandidate: vi.fn(actual.newWrappedCandidate) };
});

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ID = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";
const HASH = "a".repeat(64);
const SENTINEL = "SENTINEL-5d1e77";

type Call = { name: string; args: Record<string, unknown> };
type Reply = { data: unknown; error: unknown };
/** A fixed answer, or one that depends on what the call was given. */
type Answer = Reply | ((args: Record<string, unknown>) => Reply);

let calls: Call[];
let storageCalls: string[];
let replies: Record<string, Answer>;
let client: SupabaseClient;

beforeEach(() => {
  calls = [];
  storageCalls = [];
  replies = {
    verify_capture_token: { data: { user_id: OWNER, retry_after_seconds: 0 }, error: null },
    capture_with_token: { data: "created", error: null },
  };
  // Only what the token context may touch exists on this stand-in. A call to
  // anything else (`from`, `auth`, a storage read) fails as "not a function".
  client = {
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      const answer = replies[name];
      return { abortSignal: async () => (typeof answer === "function" ? answer(args) : answer) };
    },
    storage: {
      from: (bucket: string) => ({
        async upload(path: string, bytes: Uint8Array, options: { contentType?: string; upsert?: boolean }) {
          storageCalls.push(`upload ${bucket} ${path} ${bytes.byteLength} ${options.contentType} upsert=${options.upsert}`);
          return { data: { path }, error: null };
        },
        async info(path: string) {
          storageCalls.push(`info ${bucket} ${path}`);
          return { data: { size: 68, contentType: "image/png" }, error: null };
        },
      }),
    },
  } as unknown as SupabaseClient;
});

const LIMIT = { perMinute: 7, perDay: 70 };
const VERIFY_ARGS = { p_token_hash: HASH, p_per_minute: 7, p_per_day: 70 };
const open = (hash = HASH) => openTokenContext(hash, { client, dailyCap: 500, requestLimit: LIMIT });
const key = openAccountKey(OWNER, newWrappedCandidate(OWNER));
const note: NewItem = { id: ID, kind: "note", user_note_sealed: sealText(key, "items.user_note", ID, "x"), own_words: [7], words_version: 1, skip_ai: false };

describe("a token's save at one of the account's limits (USE-102)", () => {
  it.each([
    ["daily_limit", 50],
    ["item_limit", 500],
  ] as const)("answers %s with the number, asked of the database for the token's own owner", async (outcome, limit) => {
    replies.capture_with_token = { data: outcome, error: null };
    replies.capture_token_limits = { data: [{ items_max: 500, items_per_day: 50 }], error: null };
    const ctx = await open();
    expect(await ctx!.insertItem(note)).toEqual({ outcome, limit });
    // The hash names the owner, never a user id from here.
    expect(calls.at(-1)).toEqual({ name: "capture_token_limits", args: { p_token_hash: HASH } });
  });

  it("asks for the numbers only after a refusal", async () => {
    const ctx = await open();
    await ctx!.insertItem(note);
    expect(calls.map((call) => call.name)).toEqual(["verify_capture_token", "capture_with_token"]);
  });

  it.each([
    ["an error", { data: null, error: { message: SENTINEL } }],
    ["no row (a token revoked meanwhile)", { data: [], error: null }],
    ["a number that is not one", { data: [{ items_max: "500", items_per_day: -1 }], error: null }],
  ])("still refuses, with no number, when the numbers come back as %s", async (_name, reply) => {
    replies.capture_with_token = { data: "daily_limit", error: null };
    replies.capture_token_limits = reply;
    const ctx = await open();
    expect(await ctx!.insertItem(note)).toEqual({ outcome: "daily_limit", limit: null });
  });
});

describe("a token's save over the pace of its owner's writes (USE-398)", () => {
  it("answers TI007 as slow_down, with nothing from the error, and asks nothing more", async () => {
    replies.capture_with_token = { data: null, error: { code: "TI007", message: SENTINEL, details: SENTINEL } };
    const ctx = await open();
    expect(await ctx!.insertItem(note)).toEqual({ outcome: "slow_down" });
    expect(calls.map((call) => call.name)).toEqual(["verify_capture_token", "capture_with_token"]);
  });

  it("has no question about the pace: a token's file isn't held to it", async () => {
    expect((await open())!.overWritePace).toBeUndefined();
  });
});

describe("openTokenContext", () => {
  it("asks the database whose token the hash is, with the capture limits to count against, and becomes that user", async () => {
    const ctx = await open();
    expect(ctx).toMatchObject({ auth: "token", userId: OWNER });
    expect(calls).toEqual([{ name: "verify_capture_token", args: VERIFY_ARGS }]);
    expect(await ctx!.takeRequest()).toEqual({ outcome: "allowed" });
    // Counted in that one call: asking again asks the database nothing.
    expect(calls).toHaveLength(1);
  });

  it("reads the capture limits from the deployment's setting when none is given (USE-116)", async () => {
    vi.stubEnv("REQUEST_LIMIT_CAPTURE", "3/30");
    try {
      await openTokenContext(HASH, { client, dailyCap: 500 });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(calls).toEqual([{ name: "verify_capture_token", args: { p_token_hash: HASH, p_per_minute: 3, p_per_day: 30 } }]);
  });

  it("asks the database nothing when the setting is wrong, and fails", async () => {
    vi.stubEnv("REQUEST_LIMIT_CAPTURE", "lots");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(openTokenContext(HASH, { client, dailyCap: 500 })).rejects.toThrow("REQUEST_LIMIT_CAPTURE");
    } finally {
      vi.unstubAllEnvs();
      quiet.mockRestore();
    }
    expect(calls).toEqual([]);
  });

  it("says to slow down, with the wait, when the owner is over a capture limit (USE-116)", async () => {
    replies.verify_capture_token = { data: { user_id: OWNER, retry_after_seconds: 12 }, error: null };
    const ctx = await open();
    expect(await ctx!.takeRequest()).toEqual({ outcome: "slow_down", retryAfter: 12 });
    expect(calls).toHaveLength(1);
  });

  // USE-194, decision 203: a token never imports (threat 107), so a request
  // asked for as the import's still gets the lookup's verdict, counted there
  // with the whole minute, and nothing is counted again.
  it.each([
    ["let in", { user_id: OWNER, retry_after_seconds: 0 }, { outcome: "allowed" }],
    ["over the minute", { user_id: OWNER, retry_after_seconds: 12 }, { outcome: "slow_down", retryAfter: 12 }],
  ])("answers a request asked for as the import's with the lookup's verdict (%s), counted once with the whole minute", async (_name, data, verdict) => {
    replies.verify_capture_token = { data, error: null };
    const ctx = await open();
    expect(await ctx!.takeRequest("import")).toEqual(verdict);
    expect(calls).toEqual([{ name: "verify_capture_token", args: VERIFY_ARGS }]);
  });

  it.each([
    ["no row", null],
    ["an empty row", { user_id: null, retry_after_seconds: null }],
    ["a list with an empty row", [{ user_id: null, retry_after_seconds: null }]],
  ])("is null for a hash the database does not know or has revoked: %s", async (_name, data) => {
    replies.verify_capture_token = { data, error: null };
    expect(await open()).toBeNull();
  });

  it.each([null, -1, 1.5, "3"])("fails with a fixed error when the wait is %j", async (wait) => {
    replies.verify_capture_token = { data: { user_id: OWNER, retry_after_seconds: wait }, error: null };
    await expect(open()).rejects.toBeInstanceOf(CaptureBackendError);
  });

  it.each([
    ["a plain token", `tka_${"A".repeat(43)}`],
    ["a hash in capitals", "A".repeat(64)],
    ["a short hash", "a".repeat(63)],
    ["an empty string", ""],
  ])("never sends %s to the database", async (_name, value) => {
    expect(await open(value)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("is null when the database returns something that is not a user id", async () => {
    replies.verify_capture_token = { data: { user_id: "not-a-uuid", retry_after_seconds: 0 }, error: null };
    expect(await open()).toBeNull();
  });

  it("fails with a fixed error, and nothing from the database, when the lookup fails", async () => {
    replies.verify_capture_token = { data: null, error: { message: SENTINEL, details: SENTINEL } };
    const failure = await open().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CaptureBackendError);
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
  });

  it("offers the request's verdict, the owner's content key, insert, storing one image, file lookup, the deleted-id check and the space read, and nothing else", async () => {
    const ctx = await open();
    expect(Object.keys(ctx!).sort()).toEqual(["accountKey", "auth", "fileInfo", "fileSpace", "idDeleted", "insertItem", "storeFile", "takeRequest", "userId"]);
  });

  it("asks whether an id was deleted with the hash and the id only, never a user (USE-45)", async () => {
    const ctx = await open();
    calls = [];
    replies.capture_id_deleted = { data: true, error: null };
    expect(await ctx!.idDeleted(ID)).toBe(true);
    expect(calls).toEqual([{ name: "capture_id_deleted", args: { p_token_hash: HASH, p_id: ID } }]);
    replies.capture_id_deleted = { data: false, error: null };
    expect(await ctx!.idDeleted(ID)).toBe(false);
  });

  it.each([
    ["an error", { data: null, error: { message: SENTINEL } }],
    ["an answer that is not a yes or no", { data: "true", error: null }],
  ])("fails with a fixed error on %s from the deleted-id check", async (_name, reply) => {
    const ctx = await open();
    replies.capture_id_deleted = reply;
    const failure = await ctx!.idDeleted(ID).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CaptureBackendError);
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
  });

  it("reads the owner's space with the hash only, never a user (USE-101)", async () => {
    const ctx = await open();
    calls = [];
    replies.capture_token_space = { data: [{ files_bytes: 1234, files_bytes_max: 26214400 }], error: null };
    expect(await ctx!.fileSpace()).toEqual({ used: 1234, max: 26214400 });
    expect(calls).toEqual([{ name: "capture_token_space", args: { p_token_hash: HASH } }]);
  });

  it.each([
    ["an error", { data: null, error: { message: SENTINEL } }],
    ["no row (a token revoked since)", { data: [], error: null }],
    ["a size that is not a whole number", { data: [{ files_bytes: "12", files_bytes_max: 26214400 }], error: null }],
  ])("answers null, never throws, on %s from the space read", async (_name, reply) => {
    const ctx = await open();
    replies.capture_token_space = reply;
    expect(await ctx!.fileSpace()).toBeNull();
  });
});

describe("saving with a token", () => {
  it("hands the database the hash and the item, and no user id", async () => {
    const ctx = await open();
    const source_url_sealed = sealText(key, "items.source_url", ID, "https://example.com/");
    expect(await ctx!.insertItem({ id: ID, kind: "link", source_url_sealed, own_words: [-3, 12], words_version: 1, skip_ai: true })).toEqual({ outcome: "created", skipAi: null });
    const call = calls.at(-1)!;
    expect(call.name).toBe("capture_with_token");
    expect(call.args).toEqual({
      p_token_hash: HASH,
      p_id: ID,
      p_kind: "link",
      p_source_url_sealed: source_url_sealed,
      p_file_path: null,
      p_user_note_sealed: null,
      p_own_words: [-3, 12],
      p_words_version: 1,
      p_skip_ai: true,
      p_daily_cap: 500,
    });
    // The owner is the database's to find. Nothing here may name one.
    expect(JSON.stringify(call.args)).not.toContain(OWNER);
    expect(Object.keys(call.args).some((name) => /user/.test(name) && name !== "p_user_note_sealed")).toBe(false);
  });

  it.each([
    [false, null],
    [undefined, null],
    [true, true],
  ] as const)("sends skipAi %s as %s: a token can ask for \"don't analyze\", never for analysis", async (skipAi, sent) => {
    const row: NewItem = { ...note };
    delete row.skip_ai;
    if (skipAi !== undefined) row.skip_ai = skipAi;
    await (await open())!.insertItem(row);
    expect(calls.at(-1)!.args.p_skip_ai).toBe(sent);
  });

  it.each(["created", "duplicate"] as const)("passes on %s, and never learns what was stored", async (outcome) => {
    replies.capture_with_token = { data: outcome, error: null };
    expect(await (await open())!.insertItem(note)).toEqual({ outcome, skipAi: null });
  });

  it("asks the database nothing for an item with a shared title or an import, which a token can't send (USE-209, USE-24)", async () => {
    const ctx = await open();
    const asked = calls.length;
    const shared_title_sealed = sealText(key, "items.shared_title", ID, "A page");
    const sharedTitle = await ctx!.insertItem({ ...note, kind: "link", shared_title_sealed }).catch((error: unknown) => error);
    expect(sharedTitle).toBeInstanceOf(CaptureBackendError);
    const imported = await ctx!.insertItem({ ...note, import_id: ID }).catch((error: unknown) => error);
    expect(imported).toBeInstanceOf(CaptureBackendError);
    expect(calls.length).toBe(asked);
  });

  it("passes on conflict", async () => {
    replies.capture_with_token = { data: "conflict", error: null };
    expect(await (await open())!.insertItem(note)).toEqual({ outcome: "conflict" });
  });

  it("passes on upload_expired, the confirm deadline (USE-28)", async () => {
    replies.capture_with_token = { data: "upload_expired", error: null };
    expect(await (await open())!.insertItem(note)).toEqual({ outcome: "upload_expired" });
  });

  it.each(["unauthorized", "over_limit"] as const)("refuses when the database says %s", async (reason) => {
    replies.capture_with_token = { data: reason, error: null };
    const failure = await (await open())!.insertItem(note).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CaptureRefused);
    expect((failure as CaptureRefused).reason).toBe(reason);
    // The token's own ceiling is named in the reply; a revoked token gets no number.
    expect((failure as CaptureRefused).limit).toBe(reason === "over_limit" ? 500 : null);
  });

  it.each([
    ["an answer it does not know", { data: "saved", error: null }],
    ["no answer", { data: null, error: null }],
    ["an error", { data: null, error: { message: SENTINEL } }],
  ])("fails with a fixed error on %s", async (_name, reply) => {
    replies.capture_with_token = reply;
    const failure = await (await open())!.insertItem(note).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CaptureBackendError);
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
  });
});

describe("storage with a token", () => {
  // A sealed file of `size` image bytes (USE-140), with a made-up key.
  const sealed = (size: number) => sealFile(openAccountKey(OWNER, newWrappedCandidate(OWNER)), ID, new Uint8Array(size));

  it("stores, never over a file, and looks up a path in the owner's folder (USE-101: no upload link is signed)", async () => {
    const ctx = await open();
    const path = `${OWNER}/${ID}.png`;
    expect(await ctx!.storeFile(path, sealed(39))).toBe("stored");
    expect(await ctx!.fileInfo(path)).toEqual({ size: 68, contentType: "image/png" });
    expect(storageCalls).toEqual([`upload items ${path} 68 application/octet-stream upsert=false`, `info items ${path}`]);
  });

  // The service key is not held to the folder rules, so this check is the rule.
  it.each([
    ["another user's folder", `${OTHER}/${ID}.png`],
    ["a path that climbs out of the owner's folder", `${OWNER}/../${OTHER}/${ID}.png`],
    ["the owner's id as a prefix of another folder", `${OWNER}x/${ID}.png`],
    ["the bucket root", `${ID}.png`],
    ["an absolute path", `/${OWNER}/${ID}.png`],
    ["an empty path", ""],
  ])("refuses %s without calling storage", async (_name, path) => {
    const ctx = await open();
    await expect(ctx!.storeFile(path, sealed(1))).rejects.toBeInstanceOf(CaptureBackendError);
    await expect(ctx!.fileInfo(path)).rejects.toBeInstanceOf(CaptureBackendError);
    expect(storageCalls).toEqual([]);
  });

  // The worker's list: every spelling it refuses before a read is refused
  // here before a file is stored or looked up. One rule, two callers.
  it.each(REFUSED_PATHS)("refuses %s, as the worker does, before any storage request", async (_name, path) => {
    replies.verify_capture_token = { data: { user_id: PATH_OWNER, retry_after_seconds: 0 }, error: null };
    const ctx = await open();
    expect(ctx?.userId).toBe(PATH_OWNER);
    await expect(ctx!.storeFile(path, sealed(1))).rejects.toBeInstanceOf(CaptureBackendError);
    await expect(ctx!.fileInfo(path)).rejects.toBeInstanceOf(CaptureBackendError);
    expect(storageCalls).toEqual([]);
    // Only the token lookup reached the database.
    expect(calls.map((call) => call.name)).toEqual(["verify_capture_token"]);
  });

  it("still reaches storage for a good path of that owner, so the refusals above are the rule's", async () => {
    replies.verify_capture_token = { data: { user_id: PATH_OWNER, retry_after_seconds: 0 }, error: null };
    const ctx = await open();
    const path = `${PATH_OWNER}/${PATH_FILE}`;
    await ctx!.storeFile(path, sealed(1));
    await ctx!.fileInfo(path);
    expect(storageCalls).toEqual([`upload items ${path} 30 application/octet-stream upsert=false`, `info items ${path}`]);
  });
});

describe("readDailyCap", () => {
  it("is 50 unless set, the same as the 50 new items a day every account may add (USE-102)", () => {
    expect(DEFAULT_DAILY_CAP).toBe(50);
    expect(readDailyCap({})).toBe(50);
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: "" })).toBe(50);
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: "  " })).toBe(50);
  });

  it("takes a whole number, including zero, which stops token captures", () => {
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: "50" })).toBe(50);
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: "0" })).toBe(0);
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: "1" })).toBe(1);
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: "9999999" })).toBe(9999999);
  });

  it.each([
    [" 70 ", 70],
    ["\t70\n", 70],
    [" 0 ", 0],
  ])("ignores blanks around the number in %j", (value, cap) => {
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: value })).toBe(cap);
  });

  it.each(["", " ", "\t", "\n"])("treats %j as not set, which is the default and not zero", (value) => {
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: value })).toBe(50);
  });

  it.each([
    "007",
    "00",
    "0500",
    "+5",
    "-1",
    "-0",
    "1.5",
    "5.0",
    "1e9",
    "0x10",
    "1_000",
    "1,000",
    "7 0",
    "many",
    "unlimited",
    "500 a day",
    "10000000",
    "99999999",
    "Infinity",
    "NaN",
    "null",
    "५००",
  ])("throws on %j instead of dropping the ceiling or guessing", (value) => {
    expect(() => readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: value })).toThrow(/CAPTURE_TOKEN_DAILY_CAP/);
  });
});

describe("a bad CAPTURE_TOKEN_DAILY_CAP, when a token request arrives", () => {
  const FIXED = "CAPTURE_TOKEN_DAILY_CAP is not a whole number from 0 to 9999999. Saving with a capture token is refused until it is corrected.";
  let errors: string[];
  let spy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errors = [];
    spy = vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => void errors.push(parts.map(String).join(" ")));
    // The "already said so" mark lives in the module: start from a fresh one.
    vi.resetModules();
  });

  afterEach(() => {
    spy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("fails closed before the database is asked, and names the setting in one fixed line", async () => {
    vi.stubEnv("CAPTURE_TOKEN_DAILY_CAP", `${SENTINEL} 007`);
    const fresh = await import("./token-context");
    await expect(fresh.openTokenContext(HASH, { client })).rejects.toThrow(/CAPTURE_TOKEN_DAILY_CAP/);
    expect(calls).toEqual([]);
    expect(errors).toEqual([FIXED]);
  });

  it("writes the line once, however many requests follow: anyone can send a token-shaped header", async () => {
    vi.stubEnv("CAPTURE_TOKEN_DAILY_CAP", "many");
    const fresh = await import("./token-context");
    for (let request = 0; request < 5; request += 1) {
      await expect(fresh.openTokenContext(HASH, { client })).rejects.toThrow();
    }
    expect(errors).toEqual([FIXED]);
  });

  it("puts neither the value nor the hash in the line or in the error", async () => {
    vi.stubEnv("CAPTURE_TOKEN_DAILY_CAP", SENTINEL);
    const fresh = await import("./token-context");
    const failure = await fresh.openTokenContext(HASH, { client }).catch((error: unknown) => String(error));
    for (const text of [...errors, String(failure)]) {
      expect(text).not.toContain(SENTINEL);
      expect(text).not.toContain(HASH);
    }
  });

  it("says nothing when the setting is good or absent", async () => {
    vi.stubEnv("CAPTURE_TOKEN_DAILY_CAP", " 70 ");
    const fresh = await import("./token-context");
    const ctx = await fresh.openTokenContext(HASH, { client });
    await ctx!.insertItem(note);
    expect(calls.at(-1)?.args.p_daily_cap).toBe(70);
    expect(errors).toEqual([]);
  });
});

describe("the owner's content key (USE-134, read first since USE-153)", () => {
  const candidates = vi.mocked(newWrappedCandidate);

  /** A key the database stored for the owner earlier, as it sends it back. */
  const stored = () => {
    const key = newWrappedCandidate(OWNER);
    return { key, row: { kek_id: key.kekId, wrapped: bytesForDatabase(key.wrapped) } };
  };

  const READ = { p_token_hash: HASH, p_kek_id: null, p_wrapped: null };
  const NONE: Reply = { data: [], error: null };
  const FAILED: Reply = { data: null, error: { message: SENTINEL, details: SENTINEL } };
  /** The token's call with no offer, which only reads. */
  const isRead = (args: Record<string, unknown>) => args.p_kek_id === null && args.p_wrapped === null;

  /** The key from a context opened for the token, with the calls and new keys before it forgotten. */
  async function askKey() {
    const ctx = await open();
    calls = [];
    candidates.mockClear();
    return ctx!.accountKey();
  }

  it("reads a stored key with the token's hash and no offer, in one call, and wraps no new key", async () => {
    const earlier = stored();
    replies.token_account_key = (args) => (isRead(args) ? { data: [earlier.row], error: null } : FAILED);
    const key = await askKey();
    expect(calls).toEqual([{ name: "token_account_key", args: READ }]);
    expect(candidates).not.toHaveBeenCalled();
    expect(key.userId).toBe(OWNER);
    const sealed = key.seal("items.user_note", ID, "x");
    expect(openAccountKey(OWNER, earlier.key).open("items.user_note", ID, sealed).toString()).toBe("x");
  });

  it("offers a new wrapped key only when there is none, and opens the key the database kept, not the one offered", async () => {
    // Another request of the owner's stored this one a moment earlier.
    const kept = stored();
    replies.token_account_key = (args) => (isRead(args) ? NONE : { data: [kept.row], error: null });
    const key = await askKey();
    expect(calls.map((call) => call.name)).toEqual(["token_account_key", "token_account_key"]);
    expect(calls[0].args).toEqual(READ);
    expect(Object.keys(calls[1].args).sort()).toEqual(["p_kek_id", "p_token_hash", "p_wrapped"]);
    expect(calls[1].args).toMatchObject({ p_token_hash: HASH, p_kek_id: "k0" });
    expect(calls[1].args.p_wrapped).toMatch(/^\\x01[0-9a-f]{120}$/);
    expect(calls[1].args.p_wrapped).not.toBe(kept.row.wrapped);
    expect(candidates).toHaveBeenCalledTimes(1);
    expect(candidates).toHaveBeenCalledWith(OWNER);
    expect(key.userId).toBe(OWNER);
    const sealed = key.seal("items.user_note", ID, "x");
    expect(openAccountKey(OWNER, kept.key).open("items.user_note", ID, sealed).toString()).toBe("x");
  });

  it("is refused as a revoked token when no row comes back, to the read or to the offer", async () => {
    replies.token_account_key = NONE;
    await expect(askKey()).rejects.toEqual(new CaptureRefused("unauthorized"));
    expect(calls.map((call) => isRead(call.args))).toEqual([true, false]);
  });

  it.each([
    ["the read", (args: Record<string, unknown>) => (isRead(args) ? FAILED : NONE), 1],
    ["the offer", (args: Record<string, unknown>) => (isRead(args) ? NONE : FAILED), 2],
  ])("fails with a fixed error, and nothing from the database, when %s fails", async (_name, answer, asked) => {
    replies.token_account_key = answer;
    const failure = await askKey().catch((error: unknown) => error);
    expect(failure).toEqual(new CaptureBackendError("key"));
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
    expect(calls).toHaveLength(asked);
  });

  it.each([
    ["a key of another account", () => ({ kek_id: "k0", wrapped: bytesForDatabase(newWrappedCandidate(OTHER).wrapped) }), "unwrap_failed"],
    ["something that is not a key", () => ({ kek_id: "k0", wrapped: SENTINEL }), "malformed_row"],
  ])("does not open %s", async (_name, row, code) => {
    replies.token_account_key = { data: [row()], error: null };
    const ctx = await open();
    await expect(ctx!.accountKey()).rejects.toEqual(new AccountKeyError(code as "unwrap_failed" | "malformed_row"));
  });

  it("asks the database nothing, and wraps nothing, when the main key is wrong", async () => {
    replies.token_account_key = { data: [stored().row], error: null };
    const ctx = await open();
    calls = [];
    candidates.mockClear();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await withMainKey({}, async () => {
        await expect(ctx!.accountKey()).rejects.toBeInstanceOf(ContentKeyError);
      });
    } finally {
      quiet.mockRestore();
    }
    expect(calls).toEqual([]);
    expect(candidates).not.toHaveBeenCalled();
  });
});
