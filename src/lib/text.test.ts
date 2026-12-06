import { describe, expect, it } from "vitest";

import { cutText, cutToBytes, hasVisibleCharacter, utf8Length } from "./text";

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

describe("utf8Length and cutToBytes", () => {
  it("measure text as an encoder would", () => {
    for (const text of ["", "plain", "naïve café", "පැරණි නගරය", "古い城", "مدينة", "a\u{1F600}b", "half \ud83d", "\ude00 half"]) {
      expect(utf8Length(text)).toBe(new TextEncoder().encode(text).length);
    }
  });

  it("return text that already fits unchanged", () => {
    expect(cutToBytes("abc", 3)).toBe("abc");
    expect(cutToBytes("නගරය", 15)).toBe("නගරය");
    expect(cutToBytes("", 0)).toBe("");
  });

  it("cut between characters, never inside one, and never over the limit", () => {
    for (const text of ["plain text here", "පැරණි නගරය කන්ද", "古い城山庭水", "مدينة قديمة", `a\u{1F600}b\u{1F600}c`]) {
      for (let max = 0; max <= utf8Length(text) + 1; max++) {
        const cut = cutToBytes(text, max);
        expect(text.startsWith(cut)).toBe(true);
        expect(cut.isWellFormed()).toBe(true);
        expect(utf8Length(cut)).toBeLessThanOrEqual(max);
        // The next character would not have fitted.
        const next = Array.from(text.slice(cut.length))[0];
        if (next !== undefined) expect(utf8Length(cut + next)).toBeGreaterThan(max);
      }
    }
  });

  it("keep a third as many characters of a three-byte script as of English", () => {
    expect(cutToBytes("a".repeat(9000), 8000)).toHaveLength(8000);
    expect(cutToBytes("ක".repeat(9000), 8000)).toHaveLength(2666);
  });
});

describe("hasVisibleCharacter", () => {
  it.each(["a", " a ", "\u200bA\u200b", "0", "-", "\u{1F600}", "\u4e2d", "e\u0301", "\ufffd", "\u{1F468}\u200d\u{1F469}"])("sees something in %j", (text) => {
    expect(hasVisibleCharacter(text)).toBe(true);
  });

  it.each([
    ["nothing", ""],
    ["spaces, tabs and line ends", " \t\r\n"],
    ["a no-break space and an ideographic space", "\u00a0\u3000"],
    ["a zero-width space", "\u200b"],
    ["zero-width joiners and a word joiner", "\u200c\u200d\u2060"],
    ["direction marks", "\u200e\u200f\u202e\u2066"],
    ["a byte-order mark", "\ufeff"],
    ["a soft hyphen", "\u00ad"],
    ["control characters", "\u0000\u0007\u001b\u007f\u0085"],
    ["line and paragraph separators", "\u2028\u2029"],
    ["a combining mark with nothing under it", "\u0301"],
    ["blank letters", "\u3164\u115f\u1160\uffa0\u2800"],
    ["invisible tag characters", "\u{e0041}\u{e007f}"],
    ["a private-use character", "\ue000"],
    ["a mix of all of them", " \u200b\u00a0\ufeff\u3164\u0301 "],
  ])("sees nothing in %s", (_name, text) => {
    expect(hasVisibleCharacter(text)).toBe(false);
  });
});
