import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";

import { SMALL_IMAGE_MAX_BYTES, SMALL_IMAGE_STORED_MAX_BYTES, SMALL_IMAGE_STORED_MIN_BYTES } from "@/lib/images/small-size";

import {
  badSettingMessage,
  DEFAULT_REQUEST_LIMITS,
  IMAGE_UNIT_BYTES,
  imageUnits,
  importCaptureLimit,
  IMPORT_MINUTE_SHARE,
  MAX_IMAGE_UNITS,
  MAX_IMAGE_FILE_BYTES,
  readRequestLimit,
  refusalResponse,
  refusedRequest,
  REQUEST_KINDS,
  REQUEST_LIMIT_SETTINGS,
  RequestCountError,
  RequestKindUnknownError,
  requestLimitOrReport,
  slowDownResponse,
  takeImageFile,
  takeImageRequest,
  takeRequest,
  takeSessionImageFile,
  takeSessionImageRequest,
  takeSessionRequest,
  takeSmallImageFile,
  verdictOfWait,
} from "./requests";

const SENTINEL = "SENTINEL-41c9";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the deployment's request limits (USE-116)", () => {
  it("default to the owner's decision of 9 December 2026, with 30 searches a minute (fix round 1, standing since 10 December 2026) and the owner's image limit of 10 December 2026", () => {
    expect(DEFAULT_REQUEST_LIMITS).toEqual({
      search: { perMinute: 30, perDay: 300 },
      export: { perMinute: 30, perDay: 200 },
      item: { perMinute: 60, perDay: 1000 },
      capture: { perMinute: 60, perDay: 300 },
      // USE-130: in 256 KiB units. The owner's decision of 10 December 2026.
      image: { perMinute: 200, perDay: 400 },
      // USE-336: home's asks about its waiting rows, 6 a minute (line 5).
      status: { perMinute: 6, perDay: 600 },
    });
    expect(REQUEST_LIMIT_SETTINGS).toEqual({
      search: "REQUEST_LIMIT_SEARCH",
      export: "REQUEST_LIMIT_EXPORT",
      item: "REQUEST_LIMIT_ITEM",
      capture: "REQUEST_LIMIT_CAPTURE",
      image: "REQUEST_LIMIT_IMAGE",
      status: "REQUEST_LIMIT_STATUS",
    });
  });

  it.each(REQUEST_KINDS)("uses the default for %s when the setting is missing or blank", (kind) => {
    expect(readRequestLimit(kind, {})).toEqual(DEFAULT_REQUEST_LIMITS[kind]);
    expect(readRequestLimit(kind, { [REQUEST_LIMIT_SETTINGS[kind]]: "  " })).toEqual(DEFAULT_REQUEST_LIMITS[kind]);
  });

  it.each([
    ["5/50", { perMinute: 5, perDay: 50 }],
    [" 1/1 ", { perMinute: 1, perDay: 1 }],
    ["20 / 300", { perMinute: 20, perDay: 300 }],
    ["9999999/9999999", { perMinute: 9_999_999, perDay: 9_999_999 }],
  ])("reads %j", (value, limit) => {
    expect(readRequestLimit("search", { REQUEST_LIMIT_SEARCH: value })).toEqual(limit);
  });

  it.each(["20", "20/", "/300", "0/300", "20/0", "-1/300", "20/300/5", "020/300", "20.5/300", "1e3/300", "10000000/300", "20,300", "twenty/300", SENTINEL])(
    "refuses %j, naming the setting and never the value",
    (value) => {
      expect(() => readRequestLimit("export", { REQUEST_LIMIT_EXPORT: value })).toThrow(badSettingMessage("export"));
      expect(badSettingMessage("export")).toContain("REQUEST_LIMIT_EXPORT");
      expect(badSettingMessage("export")).not.toContain(value);
    },
  );

  it("names a wrong setting in the log once per kind, without its value, and keeps failing", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const env = { REQUEST_LIMIT_ITEM: SENTINEL };
    expect(() => requestLimitOrReport("item", env)).toThrow();
    expect(() => requestLimitOrReport("item", env)).toThrow();
    expect(logged).toHaveBeenCalledOnce();
    expect(String(logged.mock.calls[0][0])).toContain("REQUEST_LIMIT_ITEM");
    expect(String(logged.mock.calls[0][0])).not.toContain(SENTINEL);
  });
});

// USE-194, decision 203: an import's capture requests are counted against
// four fifths of the minute, on the same count as every other save, so the
// rest of the minute stays open to them. The day is not shared out.
describe("the import's part of the capture minute (USE-194)", () => {
  it("is four fifths, 48 of the default 60: the owner's number, morning item 20", () => {
    expect(IMPORT_MINUTE_SHARE).toEqual({ numerator: 4, denominator: 5 });
    expect(importCaptureLimit(DEFAULT_REQUEST_LIMITS.capture)).toEqual({ perMinute: 48, perDay: 300 });
  });

  it.each([
    [{ perMinute: 100, perDay: 500 }, 80],
    [{ perMinute: 30, perDay: 300 }, 24],
    [{ perMinute: 10, perDay: 100 }, 8],
    [{ perMinute: 5, perDay: 50 }, 4],
    [{ perMinute: 2, perDay: 20 }, 1],
    [{ perMinute: 1, perDay: 1 }, 1],
  ])("follows the setting: %j gives %i a minute, rounded down and at least 1, with the same day", (limit, perMinute) => {
    expect(importCaptureLimit(limit)).toEqual({ perMinute, perDay: limit.perDay });
  });

  it("is never above the whole minute, so the mark can only refuse a request", () => {
    const samples = [1, 2, 3, 4, 5, 6, 7, 9, 11, 59, 60, 61, 99, 101, 999, 1001, 65_537, 1_000_003, 9_999_998, 9_999_999];
    for (const perMinute of samples) {
      const part = importCaptureLimit({ perMinute, perDay: 9_999_999 });
      expect(part.perMinute, `${perMinute}`).toBeLessThanOrEqual(perMinute);
      expect(part.perMinute, `${perMinute}`).toBeGreaterThanOrEqual(1);
      expect(Number.isInteger(part.perMinute), `${perMinute}`).toBe(true);
      expect(part.perDay).toBe(9_999_999);
    }
  });
});

type Answer = { data: unknown; error: unknown };

function client(answer: Answer | (() => never), asked: unknown[] = []): SupabaseClient {
  return {
    rpc(name: string, args: unknown) {
      asked.push({ name, args });
      return { abortSignal: async () => (typeof answer === "function" ? answer() : answer) };
    },
  } as unknown as SupabaseClient;
}

describe("takeRequest", () => {
  it("asks take_request for the kind with the limits, and names no user", async () => {
    const asked: unknown[] = [];
    expect(await takeRequest(client({ data: { allowed: true, retry_after_seconds: 0 }, error: null }, asked), "search", { perMinute: 3, perDay: 30 })).toEqual({ outcome: "allowed" });
    expect(asked).toEqual([{ name: "take_request", args: { p_kind: "search", p_per_minute: 3, p_per_day: 30 } }]);
  });

  it("reads a refusal as the wait, from an object or a list of one", async () => {
    expect(await takeRequest(client({ data: { allowed: false, retry_after_seconds: 42 }, error: null }), "item", { perMinute: 1, perDay: 1 })).toEqual({ outcome: "slow_down", retryAfter: 42 });
    expect(await takeRequest(client({ data: [{ allowed: false, retry_after_seconds: 7200 }], error: null }), "item", { perMinute: 1, perDay: 1 })).toEqual({ outcome: "slow_down", retryAfter: 7200 });
  });

  it.each(["session_ended", "second_factor_required", "account_stopped"])("answers signed out when the database refused the session (%s)", async (code) => {
    expect(await takeRequest(client({ data: null, error: { code, message: SENTINEL } }), "export", { perMinute: 1, perDay: 1 })).toEqual({ outcome: "signed_out" });
  });

  it.each([
    ["an error", { data: null, error: { code: "42501", message: SENTINEL } }],
    ["no row", { data: null, error: null }],
    ["a wait that is not a whole number", { data: { allowed: false, retry_after_seconds: 1.5 }, error: null }],
    ["a negative wait", { data: { allowed: false, retry_after_seconds: -1 }, error: null }],
    ["allowed with a wait", { data: { allowed: true, retry_after_seconds: 5 }, error: null }],
    ["refused with no wait", { data: { allowed: false, retry_after_seconds: 0 }, error: null }],
  ])("fails, carrying nothing from the answer, on %s", async (_name, answer) => {
    const failure = await takeRequest(client(answer), "capture", { perMinute: 1, perDay: 1 }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RequestCountError);
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
  });

  // USE-336: the status endpoint answers 503 not_ready on a database without its migration.
  it("tells a kind the database does not know (22023) apart, still as a failed count, carrying nothing from the answer", async () => {
    const failure = await takeRequest(client({ data: null, error: { code: "22023", message: SENTINEL } }), "status", { perMinute: 1, perDay: 1 }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RequestKindUnknownError);
    expect(failure).toBeInstanceOf(RequestCountError);
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
    // Any other code is a plain failed count.
    const other = await takeRequest(client({ data: null, error: { code: "22003", message: SENTINEL } }), "status", { perMinute: 1, perDay: 1 }).catch((error: unknown) => error);
    expect(other).toBeInstanceOf(RequestCountError);
    expect(other).not.toBeInstanceOf(RequestKindUnknownError);
    // The image counts take no kind: their 22023 is a refused argument, a plain failed count.
    const units = await takeImageRequest(client({ data: null, error: { code: "22023", message: SENTINEL } }), { rate: 1, sent: 0 }, { perMinute: 1, perDay: 1 }).catch((error: unknown) => error);
    expect(units).toBeInstanceOf(RequestCountError);
    expect(units).not.toBeInstanceOf(RequestKindUnknownError);
  });

  it("fails when the call itself throws", async () => {
    const throwing = () => {
      throw new Error(SENTINEL);
    };
    await expect(takeRequest(client(throwing), "capture", { perMinute: 1, perDay: 1 })).rejects.toBeInstanceOf(RequestCountError);
  });

  it("reads the deployment's limit for each request in the app's own count", async () => {
    vi.stubEnv("REQUEST_LIMIT_SEARCH", "4/40");
    const asked: unknown[] = [];
    await takeSessionRequest(client({ data: { allowed: true, retry_after_seconds: 0 }, error: null }, asked), "search");
    expect(asked).toEqual([{ name: "take_request", args: { p_kind: "search", p_per_minute: 4, p_per_day: 40 } }]);
  });

  it("asks the database nothing when the setting is wrong", async () => {
    vi.stubEnv("REQUEST_LIMIT_CAPTURE", "lots");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const asked: unknown[] = [];
    await expect(takeSessionRequest(client({ data: null, error: null }, asked), "capture")).rejects.toThrow("REQUEST_LIMIT_CAPTURE");
    expect(asked).toEqual([]);
  });
});

describe("image units (USE-130)", () => {
  it("counts one unit for each 256 KiB a file has started, and at least one", () => {
    expect(IMAGE_UNIT_BYTES).toBe(262_144);
    expect(imageUnits(0)).toBe(1);
    expect(imageUnits(1)).toBe(1);
    expect(imageUnits(262_144)).toBe(1);
    expect(imageUnits(262_145)).toBe(2);
    // A 0.3 MB screenshot.
    expect(imageUnits(300_000)).toBe(2);
    expect(imageUnits(1_048_576)).toBe(4);
    // The bucket's largest file is the most one count takes.
    expect(imageUnits(10 * 1024 * 1024)).toBe(MAX_IMAGE_UNITS);
    expect(MAX_IMAGE_UNITS).toBe(40);
  });

  const ROW = { allowed: true, retry_after_seconds: 0, budget_resets_at: null };

  it("asks take_image_units for the rate and sent units with the limits, and names no user and no kind", async () => {
    const asked: unknown[] = [];
    expect(await takeImageRequest(client({ data: ROW, error: null }, asked), { rate: 2, sent: 3 }, { perMinute: 200, perDay: 400 })).toEqual({ outcome: "allowed" });
    expect(asked).toEqual([{ name: "take_image_units", args: { p_units: 2, p_sent_units: 3, p_per_minute: 200, p_per_day: 400 } }]);
    expect(await takeImageRequest(client({ data: { ...ROW, allowed: false, retry_after_seconds: 30 }, error: null }), { rate: 1, sent: 0 }, { perMinute: 1, perDay: 1 })).toEqual({
      outcome: "slow_down",
      retryAfter: 30,
    });
    expect(await takeImageRequest(client({ data: null, error: { code: "session_ended", message: SENTINEL } }), { rate: 1, sent: 0 }, { perMinute: 1, perDay: 1 })).toEqual({ outcome: "signed_out" });
    expect(await takeImageRequest(client({ data: null, error: { code: "account_stopped", message: SENTINEL } }), { rate: 1, sent: 0 }, { perMinute: 1, perDay: 1 })).toEqual({ outcome: "signed_out" });
  });

  // USE-166: the account is at its image allowance until the turnover.
  it("answers data_budget with the wait and the time when the first count is refused at the allowance", async () => {
    const answer = { allowed: false, retry_after_seconds: 3600, budget_resets_at: "2027-01-24T00:00:00+00:00" };
    expect(await takeImageRequest(client({ data: [answer], error: null }), { rate: 1, sent: 0 }, { perMinute: 9, perDay: 9 })).toEqual({
      outcome: "data_budget",
      retryAfter: 3600,
      resetsAt: "2027-01-24T00:00:00.000Z",
    });
  });

  it("fails on an answer that does not hang together", async () => {
    for (const data of [
      // Let in, but with a time.
      { allowed: true, retry_after_seconds: 0, budget_resets_at: "2027-01-24T00:00:00Z" },
      // Not a time.
      { allowed: false, retry_after_seconds: 5, budget_resets_at: "soon" },
      // No time field at all: an older database's take_image_request row.
      { allowed: true, retry_after_seconds: 0 },
      { allowed: true, retry_after_seconds: 5, budget_resets_at: null },
    ]) {
      await expect(takeImageRequest(client({ data, error: null }), { rate: 1, sent: 0 }, { perMinute: 1, perDay: 1 }), JSON.stringify(data)).rejects.toBeInstanceOf(RequestCountError);
    }
    // A call that sent units is never refused at the allowance: the file has left storage.
    await expect(
      takeImageRequest(client({ data: { allowed: false, retry_after_seconds: 5, budget_resets_at: "2027-01-24T00:00:00Z" }, error: null }), { rate: 0, sent: 1 }, { perMinute: 1, perDay: 1 }),
    ).rejects.toBeInstanceOf(RequestCountError);
  });

  it.each([
    { rate: 0, sent: 0 },
    { rate: -1, sent: 1 },
    { rate: 1, sent: -1 },
    { rate: 41, sent: 0 },
    { rate: 0, sent: 41 },
    { rate: 1.5, sent: 0 },
    { rate: Number.NaN, sent: 1 },
  ])("asks nothing, and fails, for %j", async (units) => {
    const asked: unknown[] = [];
    await expect(takeImageRequest(client({ data: ROW, error: null }, asked), units, { perMinute: 1, perDay: 1 })).rejects.toBeInstanceOf(RequestCountError);
    expect(asked).toEqual([]);
  });

  it("reads the deployment's image limit for each request in the app's own count", async () => {
    vi.stubEnv("REQUEST_LIMIT_IMAGE", "50/100");
    const asked: unknown[] = [];
    await takeSessionImageRequest(client({ data: ROW, error: null }, asked), { rate: 0, sent: 2 });
    expect(asked).toEqual([{ name: "take_image_units", args: { p_units: 0, p_sent_units: 2, p_per_minute: 50, p_per_day: 100 } }]);
  });
});

describe("the file's count (USE-183)", () => {
  const ITEM = "5b3c43f2-6d2c-4c1e-9b7a-1f2e3d4c5b6a";
  const LIMIT = { perMinute: 200, perDay: 400 };
  const TAG = '"a71e249086ead21c0daca1cbd69a4ec0"';
  const ALLOWED = { outcome: "allowed", retry_after_seconds: 0, budget_resets_at: null, file_bytes: 1_048_576, etag: TAG };
  const NOTHING = { retry_after_seconds: null, budget_resets_at: null, file_bytes: null, etag: null };

  it("asks take_image_file for the item, the browser's tag and the limits, and names no user, no path and no size", async () => {
    const asked: unknown[] = [];
    expect(await takeImageFile(client({ data: [ALLOWED], error: null }, asked), ITEM, TAG, LIMIT)).toEqual({ outcome: "allowed", bytes: 1_048_576 });
    expect(asked).toEqual([{ name: "take_image_file", args: { p_item_id: ITEM, p_if_none_match: TAG, p_per_minute: 200, p_per_day: 400 } }]);
    await takeImageFile(client({ data: ALLOWED, error: null }, asked), ITEM, null, LIMIT);
    expect(asked[1]).toEqual({ name: "take_image_file", args: { p_item_id: ITEM, p_if_none_match: null, p_per_minute: 200, p_per_day: 400 } });
  });

  it.each([
    ["the stored file, as the browser has it", { ...NOTHING, outcome: "not_modified", etag: TAG }, { outcome: "not_modified", etag: TAG }],
    ["no such picture", { ...NOTHING, outcome: "missing" }, { outcome: "missing" }],
    ["a size outside the bucket's limit", { ...NOTHING, outcome: "unusable" }, { outcome: "unusable" }],
    ["a refusal for the rate", { ...NOTHING, outcome: "slow_down", retry_after_seconds: 30 }, { outcome: "slow_down", retryAfter: 30 }],
    [
      "a refusal at the allowance",
      { ...NOTHING, outcome: "data_budget", retry_after_seconds: 3600, budget_resets_at: "2027-01-24T00:00:00+00:00" },
      { outcome: "data_budget", retryAfter: 3600, resetsAt: "2027-01-24T00:00:00.000Z" },
    ],
    ["the largest file", { ...ALLOWED, file_bytes: MAX_IMAGE_FILE_BYTES }, { outcome: "allowed", bytes: 10 * 1024 * 1024 }],
    ["a one-byte file with no tag", { ...ALLOWED, file_bytes: 1, etag: null }, { outcome: "allowed", bytes: 1 }],
  ])("reads %s", async (_what, data, verdict) => {
    expect(await takeImageFile(client({ data, error: null }), ITEM, null, LIMIT)).toEqual(verdict);
  });

  it.each(["session_ended", "second_factor_required", "account_stopped"])("answers signed out when the database refused the session (%s)", async (code) => {
    expect(await takeImageFile(client({ data: null, error: { code, message: SENTINEL } }), ITEM, null, LIMIT)).toEqual({ outcome: "signed_out" });
  });

  it.each([
    ["an error", { data: null, error: { code: "42501", message: SENTINEL } }],
    ["no row", { data: null, error: null }],
    ["an outcome it does not know", { data: { ...ALLOWED, outcome: SENTINEL }, error: null }],
    ["let in with no size", { data: { ...ALLOWED, file_bytes: null }, error: null }],
    ["let in with no bytes", { data: { ...ALLOWED, file_bytes: 0 }, error: null }],
    ["let in with more than the bucket's largest file", { data: { ...ALLOWED, file_bytes: MAX_IMAGE_FILE_BYTES + 1 }, error: null }],
    ["let in with a part of a byte", { data: { ...ALLOWED, file_bytes: 1.5 }, error: null }],
    ["let in with a size as text", { data: { ...ALLOWED, file_bytes: "1048576" }, error: null }],
    ["let in with a wait", { data: { ...ALLOWED, retry_after_seconds: 5 }, error: null }],
    ["let in with a time", { data: { ...ALLOWED, budget_resets_at: "2027-01-24T00:00:00Z" }, error: null }],
    ["refused for the rate with no wait", { data: { ...NOTHING, outcome: "slow_down", retry_after_seconds: 0 }, error: null }],
    ["refused for the rate with a time", { data: { ...NOTHING, outcome: "slow_down", retry_after_seconds: 5, budget_resets_at: "2027-01-24T00:00:00Z" }, error: null }],
    ["refused for the rate with a size", { data: { ...NOTHING, outcome: "slow_down", retry_after_seconds: 5, file_bytes: 9 }, error: null }],
    ["refused at the allowance with no time", { data: { ...NOTHING, outcome: "data_budget", retry_after_seconds: 5 }, error: null }],
    ["refused at the allowance with a time that is not one", { data: { ...NOTHING, outcome: "data_budget", retry_after_seconds: 5, budget_resets_at: "soon" }, error: null }],
    ["no such picture, with a size", { data: { ...NOTHING, outcome: "missing", file_bytes: 5 }, error: null }],
    ["the stored file, with a wait", { data: { ...NOTHING, outcome: "not_modified", retry_after_seconds: 0, etag: TAG }, error: null }],
    ["the stored file, with no tag", { data: { ...NOTHING, outcome: "not_modified" }, error: null }],
  ])("fails, carrying nothing from the answer, on %s", async (_what, answer) => {
    const failure = await takeImageFile(client(answer), ITEM, null, LIMIT).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RequestCountError);
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
  });

  it.each(["", "NOT-AN-ID", ITEM.toUpperCase(), `${ITEM}0`, ITEM.slice(1)])("asks nothing, and fails, for the item id %j", async (itemId) => {
    const asked: unknown[] = [];
    await expect(takeImageFile(client({ data: ALLOWED, error: null }, asked), itemId, null, LIMIT)).rejects.toBeInstanceOf(RequestCountError);
    expect(asked).toEqual([]);
  });

  // Its own limit is part of the test: with the 20 ms ignored, the call would
  // still give up, after its usual 5 seconds (USE-234).
  it("fails when the call itself throws, and gives up on a database that does not answer in time", async () => {
    const throwing = () => {
      throw new Error(SENTINEL);
    };
    await expect(takeImageFile(client(throwing), ITEM, null, LIMIT)).rejects.toBeInstanceOf(RequestCountError);
    const hanging = {
      rpc: () => ({
        abortSignal: (signal: AbortSignal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
      }),
    } as unknown as SupabaseClient;
    await expect(takeImageFile(hanging, ITEM, null, LIMIT, 20)).rejects.toBeInstanceOf(RequestCountError);
  }, 3_000);

  it("reads the deployment's image limit for each request in the app's own count", async () => {
    vi.stubEnv("REQUEST_LIMIT_IMAGE", "50/100");
    const asked: unknown[] = [];
    expect(await takeSessionImageFile(client({ data: ALLOWED, error: null }, asked), ITEM, TAG)).toEqual({ outcome: "allowed", bytes: 1_048_576 });
    expect(asked).toEqual([{ name: "take_image_file", args: { p_item_id: ITEM, p_if_none_match: TAG, p_per_minute: 50, p_per_day: 100 } }]);
  });

  it("covers the bucket's largest file in one count: 40 units", () => {
    expect(MAX_IMAGE_FILE_BYTES).toBe(10 * 1024 * 1024);
    expect(imageUnits(MAX_IMAGE_FILE_BYTES)).toBe(MAX_IMAGE_UNITS);
  });
});

describe("a small copy's count (USE-115)", () => {
  const ITEM = "5b3c43f2-6d2c-4c1e-9b7a-1f2e3d4c5b6a";
  const TAG = '"a71e249086ead21c0daca1cbd69a4ec0"';
  const ALLOWED = { outcome: "allowed", retry_after_seconds: 0, budget_resets_at: null, file_bytes: 30_123, etag: TAG };
  const NOTHING = { retry_after_seconds: null, budget_resets_at: null, file_bytes: null, etag: null };

  it("holds the sizes the database takes: 30 to 61,469 bytes, a 60 KiB copy sealed", () => {
    expect([SMALL_IMAGE_STORED_MIN_BYTES, SMALL_IMAGE_MAX_BYTES, SMALL_IMAGE_STORED_MAX_BYTES]).toEqual([30, 61_440, 61_469]);
  });

  it("asks take_small_image_file for the item and the browser's tag, and names no user, no path, no size and no limit", async () => {
    const asked: unknown[] = [];
    expect(await takeSmallImageFile(client({ data: [ALLOWED], error: null }, asked), ITEM, TAG)).toEqual({ outcome: "allowed", bytes: 30_123 });
    expect(asked).toEqual([{ name: "take_small_image_file", args: { p_item_id: ITEM, p_if_none_match: TAG } }]);
    await takeSmallImageFile(client({ data: ALLOWED, error: null }, asked), ITEM, null);
    expect(asked[1]).toEqual({ name: "take_small_image_file", args: { p_item_id: ITEM, p_if_none_match: null } });
  });

  it.each([
    ["the stored copy, as the browser has it", { ...NOTHING, outcome: "not_modified", etag: TAG }, { outcome: "not_modified", etag: TAG }],
    ["no such copy", { ...NOTHING, outcome: "missing" }, { outcome: "missing" }],
    ["a size outside 30 to 61,469", { ...NOTHING, outcome: "unusable" }, { outcome: "unusable" }],
    [
      "a refusal at the allowance",
      { ...NOTHING, outcome: "data_budget", retry_after_seconds: 3600, budget_resets_at: "2027-01-24T00:00:00+00:00" },
      { outcome: "data_budget", retryAfter: 3600, resetsAt: "2027-01-24T00:00:00.000Z" },
    ],
    ["the smallest copy", { ...ALLOWED, file_bytes: 30 }, { outcome: "allowed", bytes: 30 }],
    ["the largest copy, with no tag", { ...ALLOWED, file_bytes: 61_469, etag: null }, { outcome: "allowed", bytes: 61_469 }],
  ])("reads %s", async (_what, data, verdict) => {
    expect(await takeSmallImageFile(client({ data, error: null }), ITEM, null)).toEqual(verdict);
  });

  it.each(["session_ended", "second_factor_required"])("answers signed out when the database refused the session (%s)", async (code) => {
    expect(await takeSmallImageFile(client({ data: null, error: { code, message: SENTINEL } }), ITEM, null)).toEqual({ outcome: "signed_out" });
  });

  it.each([
    ["an error", { data: null, error: { code: "42501", message: SENTINEL } }],
    ["no row", { data: null, error: null }],
    ["an outcome it does not know", { data: { ...ALLOWED, outcome: SENTINEL }, error: null }],
    // A small copy is one unit at most, which the route's first count took: there is no rate to refuse.
    ["a refusal for the rate", { data: { ...NOTHING, outcome: "slow_down", retry_after_seconds: 30 }, error: null }],
    ["let in with no size", { data: { ...ALLOWED, file_bytes: null }, error: null }],
    ["let in with 29 bytes", { data: { ...ALLOWED, file_bytes: 29 }, error: null }],
    ["let in with 61,470 bytes", { data: { ...ALLOWED, file_bytes: 61_470 }, error: null }],
    ["let in with a unit of 256 KiB", { data: { ...ALLOWED, file_bytes: 262_144 }, error: null }],
    ["let in with a part of a byte", { data: { ...ALLOWED, file_bytes: 30.5 }, error: null }],
    ["let in with a wait", { data: { ...ALLOWED, retry_after_seconds: 5 }, error: null }],
    ["let in with a time", { data: { ...ALLOWED, budget_resets_at: "2027-01-24T00:00:00Z" }, error: null }],
    ["refused at the allowance with no time", { data: { ...NOTHING, outcome: "data_budget", retry_after_seconds: 5 }, error: null }],
    ["refused at the allowance with a size", { data: { ...NOTHING, outcome: "data_budget", retry_after_seconds: 5, budget_resets_at: "2027-01-24T00:00:00Z", file_bytes: 30 }, error: null }],
    ["no such copy, with a size", { data: { ...NOTHING, outcome: "missing", file_bytes: 30 }, error: null }],
    ["the stored copy, with no tag", { data: { ...NOTHING, outcome: "not_modified" }, error: null }],
    ["the stored copy, with a wait", { data: { ...NOTHING, outcome: "not_modified", retry_after_seconds: 0, etag: TAG }, error: null }],
  ])("fails, carrying nothing from the answer, on %s", async (_what, answer) => {
    const failure = await takeSmallImageFile(client(answer), ITEM, null).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RequestCountError);
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
  });

  it.each(["", "NOT-AN-ID", ITEM.toUpperCase(), `${ITEM}0`, ITEM.slice(1)])("asks nothing, and fails, for the item id %j", async (itemId) => {
    const asked: unknown[] = [];
    await expect(takeSmallImageFile(client({ data: ALLOWED, error: null }, asked), itemId, null)).rejects.toBeInstanceOf(RequestCountError);
    expect(asked).toEqual([]);
  });

  // Its own limit is part of the test: with the 20 ms ignored, the call would
  // still give up, after its usual 5 seconds (USE-234).
  it("fails when the call itself throws, and gives up on a database that does not answer in time", async () => {
    const throwing = () => {
      throw new Error(SENTINEL);
    };
    await expect(takeSmallImageFile(client(throwing), ITEM, null)).rejects.toBeInstanceOf(RequestCountError);
    const hanging = {
      rpc: () => ({
        abortSignal: (signal: AbortSignal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
      }),
    } as unknown as SupabaseClient;
    await expect(takeSmallImageFile(hanging, ITEM, null, 20)).rejects.toBeInstanceOf(RequestCountError);
  }, 3_000);
});

describe("the replies", () => {
  it("are 0 for let in and the wait, at least a second, for anything else", () => {
    expect(verdictOfWait(0)).toEqual({ outcome: "allowed" });
    expect(verdictOfWait(30)).toEqual({ outcome: "slow_down", retryAfter: 30 });
  });

  it("answer a request over a limit with 429 slow_down, Retry-After and fixed words", async () => {
    const response = slowDownResponse(42);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "slow_down", message: "Too many requests. Try again after the number of seconds in Retry-After.", retryAfter: 42 });
  });

  it("turn a verdict into the reply that ends the request, or none", async () => {
    expect(refusedRequest({ outcome: "allowed" })).toBeNull();
    expect(refusedRequest({ outcome: "slow_down", retryAfter: 9 })?.status).toBe(429);
    const atAllowance = refusedRequest({ outcome: "data_budget", retryAfter: 9, resetsAt: "2027-01-24T00:00:00.000Z" });
    expect(atAllowance?.status).toBe(429);
    expect(atAllowance?.headers.get("retry-after")).toBe("9");
    expect(await atAllowance?.json()).toMatchObject({ error: "data_budget", resetsAt: "2027-01-24T00:00:00.000Z" });
    const signedOut = refusedRequest({ outcome: "signed_out" })!;
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual(UNAUTHORIZED_BODY);
  });

  it("give a refusal of the file's count the same reply as a refusal of the first count", async () => {
    for (const refusal of [{ outcome: "slow_down", retryAfter: 9 }, { outcome: "data_budget", retryAfter: 9, resetsAt: "2027-01-24T00:00:00.000Z" }, { outcome: "signed_out" }] as const) {
      const one = refusalResponse(refusal);
      const other = refusedRequest(refusal)!;
      expect([one.status, [...one.headers], await one.text()], refusal.outcome).toEqual([other.status, [...other.headers], await other.text()]);
    }
  });
});
