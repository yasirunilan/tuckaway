import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";

import { CaptureBackendError, CaptureRefused, type NewItem } from "./context";
import { DEFAULT_DAILY_CAP, openTokenContext, readDailyCap } from "./token-context";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ID = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";
const HASH = "a".repeat(64);
const SENTINEL = "SENTINEL-5d1e77";

type Call = { name: string; args: Record<string, unknown> };
type Reply = { data: unknown; error: unknown };

let calls: Call[];
let storageCalls: string[];
let replies: Record<string, Reply>;
let client: SupabaseClient;

beforeEach(() => {
  calls = [];
  storageCalls = [];
  replies = {
    verify_capture_token: { data: OWNER, error: null },
    capture_with_token: { data: "created", error: null },
  };
  // Only what the token context may touch exists on this stand-in. A call to
  // anything else (`from`, `auth`, a storage read) fails as "not a function".
  client = {
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      return { abortSignal: async () => replies[name] };
    },
    storage: {
      from: (bucket: string) => ({
        async createSignedUploadUrl(path: string) {
          storageCalls.push(`sign ${bucket} ${path}`);
          return { data: { signedUrl: `https://storage.invalid/${path}?token=t` }, error: null };
        },
        async info(path: string) {
          storageCalls.push(`info ${bucket} ${path}`);
          return { data: { size: 68, contentType: "image/png" }, error: null };
        },
      }),
    },
  } as unknown as SupabaseClient;
});

const open = (hash = HASH) => openTokenContext(hash, { client, dailyCap: 500 });
const note: NewItem = { id: ID, kind: "note", user_note: "x", skip_ai: false };

describe("openTokenContext", () => {
  it("asks the database whose token the hash is, and becomes that user", async () => {
    const ctx = await open();
    expect(ctx).toMatchObject({ auth: "token", userId: OWNER });
    expect(calls).toEqual([{ name: "verify_capture_token", args: { p_token_hash: HASH } }]);
  });

  it("is null for a hash the database does not know or has revoked", async () => {
    replies.verify_capture_token = { data: null, error: null };
    expect(await open()).toBeNull();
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
    replies.verify_capture_token = { data: "not-a-uuid", error: null };
    expect(await open()).toBeNull();
  });

  it("fails with a fixed error, and nothing from the database, when the lookup fails", async () => {
    replies.verify_capture_token = { data: null, error: { message: SENTINEL, details: SENTINEL } };
    const failure = await open().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CaptureBackendError);
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
  });

  it("offers insert, upload link and file lookup, and nothing else", async () => {
    const ctx = await open();
    expect(Object.keys(ctx!).sort()).toEqual(["auth", "createUploadUrl", "fileInfo", "insertItem", "userId"]);
  });
});

describe("saving with a token", () => {
  it("hands the database the hash and the item, and no user id", async () => {
    const ctx = await open();
    expect(await ctx!.insertItem({ id: ID, kind: "link", source_url: "https://example.com/", skip_ai: true })).toBe("created");
    const call = calls.at(-1)!;
    expect(call.name).toBe("capture_with_token");
    expect(call.args).toEqual({
      p_token_hash: HASH,
      p_id: ID,
      p_kind: "link",
      p_source_url: "https://example.com/",
      p_file_path: null,
      p_user_note: null,
      p_skip_ai: true,
      p_daily_cap: 500,
    });
    // The owner is the database's to find. Nothing here may name one.
    expect(JSON.stringify(call.args)).not.toContain(OWNER);
    expect(Object.keys(call.args).some((name) => /user/.test(name) && name !== "p_user_note")).toBe(false);
  });

  it.each(["created", "duplicate", "conflict"] as const)("passes on %s", async (outcome) => {
    replies.capture_with_token = { data: outcome, error: null };
    expect(await (await open())!.insertItem(note)).toBe(outcome);
  });

  it.each(["unauthorized", "over_limit"] as const)("refuses when the database says %s", async (reason) => {
    replies.capture_with_token = { data: reason, error: null };
    const failure = await (await open())!.insertItem(note).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CaptureRefused);
    expect((failure as CaptureRefused).reason).toBe(reason);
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
  it("signs and looks up a path in the owner's folder", async () => {
    const ctx = await open();
    const path = `${OWNER}/${ID}.png`;
    expect(await ctx!.createUploadUrl(path)).toEqual({ url: expect.stringContaining(path) });
    expect(await ctx!.fileInfo(path)).toEqual({ size: 68, contentType: "image/png" });
    expect(storageCalls).toEqual([`sign items ${path}`, `info items ${path}`]);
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
    await expect(ctx!.createUploadUrl(path)).rejects.toBeInstanceOf(CaptureBackendError);
    await expect(ctx!.fileInfo(path)).rejects.toBeInstanceOf(CaptureBackendError);
    expect(storageCalls).toEqual([]);
  });
});

describe("readDailyCap", () => {
  it("is 500 unless set", () => {
    expect(DEFAULT_DAILY_CAP).toBe(500);
    expect(readDailyCap({})).toBe(500);
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: "" })).toBe(500);
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: "  " })).toBe(500);
  });

  it("takes a whole number, including zero, which stops token captures", () => {
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: "50" })).toBe(50);
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: " 2000 " })).toBe(2000);
    expect(readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: "0" })).toBe(0);
  });

  it.each(["-1", "1.5", "1e9", "many", "500 a day", "99999999", "Infinity"])("throws on %s instead of dropping the ceiling", (value) => {
    expect(() => readDailyCap({ CAPTURE_TOKEN_DAILY_CAP: value })).toThrow(/CAPTURE_TOKEN_DAILY_CAP/);
  });
});
