import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ASK_AGAIN_MS, askForItemFrame, resetItemFrame } from "./item-frame";

// The ask for the item page's empty frame at a touch on a row (USE-313,
// decision 236): at the first touch, then at most once each 5 minutes 15
// seconds, never once per row, and never for anything but an item's address.

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const ID2 = "00000000-0000-4000-8000-000000000002";
const START = Date.parse("2026-12-25T09:00:00Z");

beforeEach(() => {
  vi.stubGlobal("window", {});
});

afterEach(() => {
  resetItemFrame();
  vi.unstubAllGlobals();
});

describe("the ask for the item page's empty frame", () => {
  it("waits 5 minutes 15 seconds between asks", () => {
    expect(ASK_AGAIN_MS).toBe(315_000);
  });

  it("is made once for 20 touches, on any rows, within that time", () => {
    const prefetch = vi.fn();
    for (let touch = 0; touch < 20; touch += 1) askForItemFrame(prefetch, `/items/${touch % 2 ? ID : ID2}`, START + touch * 15_000);
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledWith(`/items/${ID2}`);
  });

  it("is made again at the first touch from 5 minutes 15 seconds after the last ask, and not before", () => {
    const prefetch = vi.fn();
    askForItemFrame(prefetch, `/items/${ID}`, START);
    askForItemFrame(prefetch, `/items/${ID}`, START + ASK_AGAIN_MS - 1);
    expect(prefetch).toHaveBeenCalledTimes(1);
    askForItemFrame(prefetch, `/items/${ID2}`, START + ASK_AGAIN_MS);
    expect(prefetch).toHaveBeenCalledTimes(2);
    expect(prefetch).toHaveBeenLastCalledWith(`/items/${ID2}`);
    // The time counts from that ask, not from the first.
    askForItemFrame(prefetch, `/items/${ID}`, START + 2 * ASK_AGAIN_MS - 1);
    expect(prefetch).toHaveBeenCalledTimes(2);
    askForItemFrame(prefetch, `/items/${ID}`, START + 2 * ASK_AGAIN_MS + 60_000);
    expect(prefetch).toHaveBeenCalledTimes(3);
  });

  it("is made for an item's address only, and such a touch is not counted as an ask", () => {
    const prefetch = vi.fn();
    for (const href of ["/", "/settings", `/items/${ID}/text`, `/items/${ID.toUpperCase()}`, `/items/${ID}?x=1`, "//evil.example/items/x", `https://evil.example/items/${ID}`, "/items/../settings"]) {
      askForItemFrame(prefetch, href, START);
    }
    expect(prefetch).not.toHaveBeenCalled();
    askForItemFrame(prefetch, `/items/${ID}`, START + 1);
    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it("is never made on the server, and a touch there does not count", () => {
    const prefetch = vi.fn();
    vi.stubGlobal("window", undefined);
    askForItemFrame(prefetch, `/items/${ID}`, START);
    expect(prefetch).not.toHaveBeenCalled();
    vi.stubGlobal("window", {});
    askForItemFrame(prefetch, `/items/${ID}`, START + 1);
    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it("is made afresh once forgotten", () => {
    const prefetch = vi.fn();
    askForItemFrame(prefetch, `/items/${ID}`, START);
    resetItemFrame();
    askForItemFrame(prefetch, `/items/${ID}`, START + 1);
    expect(prefetch).toHaveBeenCalledTimes(2);
  });
});
