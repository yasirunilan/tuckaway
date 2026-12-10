import { describe, expect, it } from "vitest";

import {
  BREAK_RANGES,
  chineseProse,
  cyrillicProse,
  englishProse,
  hyphenatedCjk,
  INDEX_UNITS,
  isBreak,
  japaneseProse,
  longestStretch,
  STRETCH_CHARS,
} from "./fixtures/index-cases";
import { GUESS_UNITS, tsvectorLimitTexts } from "./fixtures/word-cases";

// The texts of the database's search words (USE-145). No stack: the db test
// tests/db/search-words.test.ts checks them against Postgres. These hold the
// fixture to what that test and USE-138 take from it.

describe("the search words' fixture", () => {
  it("names 140 break characters, in ranges that do not overlap", () => {
    const points = BREAK_RANGES.flatMap(([low, high]) => Array.from({ length: high - low + 1 }, (_, i) => low + i));
    expect(points).toHaveLength(140);
    expect(new Set(points).size).toBe(140);
    for (const point of [0x09, 0x0d, 0x20, 0x3000, 0x3001, 0x3002, 0xff0c, 0x2014, 0x205e]) expect(isBreak(point)).toBe(true);
    // Letters, digits and joiners are never breaks.
    for (const point of [0x41, 0x31, 0x2d, 0x3005, 0x200c, 0x200d, 0x2060, 0x205f, 0xff10]) expect(isBreak(point)).toBe(false);
  });

  it("holds every unit of the cutter's GUESS_UNITS and 13 more, once each", () => {
    expect(INDEX_UNITS.slice(0, GUESS_UNITS.length)).toEqual(GUESS_UNITS);
    expect(INDEX_UNITS).toHaveLength(GUESS_UNITS.length + 13);
    expect(new Set(INDEX_UNITS).size).toBe(INDEX_UNITS.length);
  });

  it("builds the hyphenated compounds as the parity test does", () => {
    const [first] = tsvectorLimitTexts();
    expect(hyphenatedCjk(first.text.length)).toBe(first.text);
    expect(longestStretch(hyphenatedCjk(10_000))).toBe(439);
  });

  it("makes prose of the length asked for, the same on every run, with a break in every 255 characters", () => {
    for (const prose of [englishProse, cyrillicProse, chineseProse, japaneseProse]) {
      const text = prose(200_000);
      expect(text).toHaveLength(200_000);
      expect(prose(200_000)).toBe(text);
      expect(longestStretch(text)).toBeLessThan(STRETCH_CHARS);
    }
  });

  it("counts a stretch in code points", () => {
    expect(longestStretch("")).toBe(0);
    expect(longestStretch("ab cde")).toBe(3);
    expect(longestStretch("😀😀 😀")).toBe(2);
    expect(longestStretch("一二三。四")).toBe(3);
  });
});
