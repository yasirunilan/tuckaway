import { describe, expect, it } from "vitest";

import { cutText } from "./text";

describe("cutText", () => {
  it("returns short text unchanged", () => {
    expect(cutText("abc", 3)).toBe("abc");
    expect(cutText("", 5)).toBe("");
  });

  it("cuts plain text at the limit", () => {
    expect(cutText("abcdef", 4)).toBe("abcd");
    expect(cutText("abc", 0)).toBe("");
  });

  it("never leaves half of a pair at the end", () => {
    const text = `ab\u{1F600}cd`;
    expect(cutText(text, 3)).toBe("ab");
    expect(cutText(text, 4)).toBe("ab\u{1F600}");
    for (let max = 0; max <= text.length; max++) {
      const cut = cutText(text, max);
      expect(cut.isWellFormed()).toBe(true);
      expect(cut.length).toBeLessThanOrEqual(max);
      expect(text.startsWith(cut)).toBe(true);
    }
  });

  it("does not repair text that was already broken before the cut", () => {
    // Only the cut is this function's business.
    expect(cutText("a\ud83d", 5)).toBe("a\ud83d");
  });
});
