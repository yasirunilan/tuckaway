import { describe, expect, it, vi } from "vitest";

import { closable, copyText } from "./token-sheet";

vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: vi.fn(), revokeToken: vi.fn() }));

describe("copyText", () => {
  it("is true only when the clipboard says the copy worked", async () => {
    const writeText = vi.fn(async () => {});
    expect(await copyText("tka_x", { writeText })).toBe(true);
    expect(writeText).toHaveBeenCalledWith("tka_x");
    expect(await copyText("tka_x", { writeText: async () => Promise.reject(new Error("denied")) })).toBe(false);
    expect(await copyText("tka_x", undefined)).toBe(false);
  });

  // Seen in Chrome: a request with no user gesture inside a frame was never answered.
  it("counts a copy that is never answered as failed", async () => {
    expect(await copyText("tka_x", { writeText: () => new Promise<void>(() => {}) }, 20)).toBe(false);
  });
});

describe("closable", () => {
  it("lets Escape and the scrim close only an idle create or revoke step", () => {
    expect(closable({ step: "create", label: "", error: null, busy: false })).toBe(true);
    expect(closable({ step: "create", label: "", error: null, busy: true })).toBe(false);
    expect(closable({ step: "revoke", id: "x", error: null, busy: false })).toBe(true);
    expect(closable({ step: "revoke", id: "x", error: null, busy: true })).toBe(false);
    expect(closable({ step: "reveal", id: "x", token: "t", copy: "none", copied: true, presses: 1 })).toBe(false);
    expect(closable({ step: "leave", id: "x", token: "t", copy: "none", copied: false, presses: 0 })).toBe(false);
  });
});
