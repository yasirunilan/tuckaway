import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readReviewAccount } from "./review-account";

// Whether the signed-in account is the review account (USE-110), for its
// lines. The database's own answer is tested in tests/db/review-account.test.ts.

const rpc = vi.fn();
const on = () => true;
let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: true, error: null });
  logged = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  logged.mockRestore();
});

describe("readReviewAccount", () => {
  it("asks nothing, and answers no, while the review sign-in is off", async () => {
    expect(await readReviewAccount({ rpc }, () => false)).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("asks the database for the session's own account, with no argument", async () => {
    expect(await readReviewAccount({ rpc }, on)).toBe(true);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("my_review_account");
    rpc.mockResolvedValueOnce({ data: false, error: null });
    expect(await readReviewAccount({ rpc }, on)).toBe(false);
    expect(logged).not.toHaveBeenCalled();
  });

  it.each([
    ["an error", { data: null, error: { code: "PGRST301", message: "JWT expired" } }, "PGRST301"],
    ["an answer that isn't yes or no", { data: "true", error: null }, "unknown"],
    ["no answer", { data: null, error: null }, "unknown"],
    ["an error with a code that could hold a value", { data: null, error: { code: "a code with spaces", message: "x" } }, "unknown"],
  ])("answers null, and logs the code only, on %s", async (_name, answer, code) => {
    rpc.mockResolvedValueOnce(answer);
    expect(await readReviewAccount({ rpc }, on)).toBeNull();
    expect(logged.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])))).toEqual([{ source: "auth", event: "review_account", outcome: "unread", code }]);
  });

  it("never throws", async () => {
    rpc.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await readReviewAccount({ rpc }, on)).toBeNull();
  });

  it("hands a failure to the caller's own report in place of its line", async () => {
    const report = vi.fn();
    const failure = { code: "PGRST301", message: "JWT expired" };
    rpc.mockResolvedValueOnce({ data: null, error: failure });
    expect(await readReviewAccount({ rpc }, on, report)).toBeNull();
    expect(report).toHaveBeenCalledExactlyOnceWith(failure);
    expect(logged).not.toHaveBeenCalled();
    // A clean answer reports nothing.
    expect(await readReviewAccount({ rpc }, on, report)).toBe(true);
    expect(report).toHaveBeenCalledOnce();
  });

  // The app's own switch, read from the settings.
  it("asks nothing with the code's setting blank", async () => {
    vi.stubEnv(["REVIEW", "ACCOUNT", "CODE"].join("_"), "");
    try {
      expect(await readReviewAccount({ rpc })).toBe(false);
      expect(rpc).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
