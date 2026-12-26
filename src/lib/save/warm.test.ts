import { describe, expect, it, vi } from "vitest";

import { WARM_EVERY_MS, WARM_PATHS, warmer } from "./warm";

// The page's warm-ups (USE-172): a GET with no cookie, no body and no header
// of its own, at most once a minute for each path, whose reply and failures
// change nothing.

function setUp(reply: () => Promise<Response> = async () => new Response(null, { status: 204 })) {
  let now = Date.parse("2026-12-22T09:00:00Z");
  const send = vi.fn<(input: string, init: RequestInit) => Promise<Response>>(() => reply());
  const warm = warmer(send, () => now);
  return { send, warm, later: (ms: number) => (now += ms) };
}

describe("a warm-up", () => {
  it.each([
    ["capture", "/api/capture"],
    ["upload", "/api/capture/upload"],
  ] as const)("of %s is a GET to %s that sends no cookie and carries nothing", (path, address) => {
    const { send, warm } = setUp();
    warm(path);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(address, { method: "GET", credentials: "omit", cache: "no-store", priority: "low" });
    expect(WARM_PATHS[path]).toBe(address);
  });

  it("goes at most once a minute for each path, and each path keeps its own minute", () => {
    const { send, warm, later } = setUp();
    warm("capture");
    warm("capture");
    later(WARM_EVERY_MS - 1);
    warm("capture");
    expect(send).toHaveBeenCalledTimes(1);
    warm("upload");
    expect(send).toHaveBeenCalledTimes(2);
    later(1);
    warm("capture");
    expect(send.mock.calls.map(([address]) => address)).toEqual(["/api/capture", "/api/capture/upload", "/api/capture"]);
  });

  it("goes again when the clock has been set back", () => {
    const { send, warm, later } = setUp();
    warm("capture");
    later(-5_000);
    warm("capture");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("never throws, whether the request fails or cannot be made", async () => {
    const failing = setUp(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(() => failing.warm("capture")).not.toThrow();
    // The rejection is handled: nothing is left for the page to report.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const refused = setUp(() => {
      throw new TypeError("refused");
    });
    expect(() => refused.warm("upload")).not.toThrow();
  });
});
