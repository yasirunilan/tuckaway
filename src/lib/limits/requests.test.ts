import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";

import { SMALL_IMAGE_MAX_BYTES, SMALL_IMAGE_STORED_MAX_BYTES, SMALL_IMAGE_STORED_MIN_BYTES } from "@/lib/images/small-size";

import {
  badSettingMessage,
  countSmallImageSent,
  DEFAULT_REQUEST_LIMITS,
  IMAGE_UNIT_BYTES,
  imageUnits,
  MAX_IMAGE_UNITS,
  readRequestLimit,
  refusedRequest,
  REQUEST_KINDS,
  REQUEST_LIMIT_SETTINGS,
  RequestCountError,
  requestLimitOrReport,
  slowDownResponse,
  takeImageRequest,
  takeRequest,
  takeSessionImageRequest,
  takeSessionRequest,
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
    });
    expect(REQUEST_LIMIT_SETTINGS).toEqual({
      search: "REQUEST_LIMIT_SEARCH",
      export: "REQUEST_LIMIT_EXPORT",
      item: "REQUEST_LIMIT_ITEM",
      capture: "REQUEST_LIMIT_CAPTURE",
      image: "REQUEST_LIMIT_IMAGE",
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

  it.each(["session_ended", "second_factor_required"])("answers signed out when the database refused the session (%s)", async (code) => {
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

describe("countSmallImageSent (USE-115)", () => {
  it("holds the sizes the database takes: 30 to 61,469 bytes, a 60 KiB copy sealed", () => {
    expect([SMALL_IMAGE_STORED_MIN_BYTES, SMALL_IMAGE_MAX_BYTES, SMALL_IMAGE_STORED_MAX_BYTES]).toEqual([30, 61_440, 61_469]);
  });

  it("asks count_small_image_sent for the stored length, and names no user", async () => {
    const asked: unknown[] = [];
    expect(await countSmallImageSent(client({ data: null, error: null }, asked), 30_123)).toEqual({ outcome: "allowed" });
    expect(asked).toEqual([{ name: "count_small_image_sent", args: { p_bytes: 30_123 } }]);
  });

  it.each([30, 61_469])("takes %i bytes, the ends of the range", async (bytes) => {
    expect(await countSmallImageSent(client({ data: null, error: null }), bytes)).toEqual({ outcome: "allowed" });
  });

  it.each([29, 61_470, 0, -1, 1.5, Number.NaN, 262_144])("asks nothing, and fails, for %d bytes", async (bytes) => {
    const asked: unknown[] = [];
    await expect(countSmallImageSent(client({ data: null, error: null }, asked), bytes)).rejects.toBeInstanceOf(RequestCountError);
    expect(asked).toEqual([]);
  });

  it.each(["session_ended", "second_factor_required"])("answers signed out when the database refused the session (%s)", async (code) => {
    expect(await countSmallImageSent(client({ data: null, error: { code, message: SENTINEL } }), 100)).toEqual({ outcome: "signed_out" });
  });

  it.each([
    ["an error", { data: null, error: { code: "22023", message: SENTINEL } }],
    ["a row it can't use", { data: { allowed: true }, error: null }],
    ["a word", { data: "counted", error: null }],
  ])("fails, carrying nothing from the answer, on %s", async (_name, answer) => {
    const failure = await countSmallImageSent(client(answer), 100).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RequestCountError);
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
  });

  it("fails when the call itself throws", async () => {
    const throwing = () => {
      throw new Error(SENTINEL);
    };
    await expect(countSmallImageSent(client(throwing), 100)).rejects.toBeInstanceOf(RequestCountError);
  });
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
});
