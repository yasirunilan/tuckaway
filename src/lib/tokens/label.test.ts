import { describe, expect, it } from "vitest";

import { PLAIN_LABELS, REFUSED_LABELS } from "../../../tests/label-cases";
import { isPlainLabel, LABEL_MAX_LENGTH } from "./label";

// The same two lists go to the database in `tests/db/tokens.test.ts`.
describe("isPlainLabel", () => {
  it.each(PLAIN_LABELS)("accepts %s", (_name, label) => {
    expect(isPlainLabel(label)).toBe(true);
  });

  it.each(REFUSED_LABELS)("refuses %s", (_name, label) => {
    expect(isPlainLabel(label)).toBe(false);
  });

  it("refuses an empty label and a label of spaces", () => {
    expect(isPlainLabel("")).toBe(false);
    expect(isPlainLabel(" ")).toBe(false);
    expect(isPlainLabel("     ")).toBe(false);
  });

  it("refuses half of a surrogate pair", () => {
    expect(isPlainLabel(`a${String.fromCharCode(0xd83d)}`)).toBe(false);
    expect(isPlainLabel(`${String.fromCharCode(0xdcf1)}a`)).toBe(false);
  });

  it("refuses every C0 and C1 control wherever it stands", () => {
    const controls = [...Array.from({ length: 0x20 }, (_, point) => point), ...Array.from({ length: 0x21 }, (_, offset) => 0x7f + offset)];
    expect(controls).toHaveLength(65);
    for (const point of controls) {
      const character = String.fromCodePoint(point);
      for (const label of [`${character}phone`, `pho${character}ne`, `phone${character}`]) {
        expect(isPlainLabel(label), `U+${point.toString(16)}`).toBe(false);
      }
    }
  });

  it("refuses every direction mark, embedding, override and isolate", () => {
    for (const point of [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) {
      expect(isPlainLabel(`a${String.fromCodePoint(point)}b`), `U+${point.toString(16)}`).toBe(false);
    }
  });

  it("counts by character, not by UTF-16 unit", () => {
    expect(LABEL_MAX_LENGTH).toBe(100);
    const emoji = String.fromCodePoint(0x1f600);
    expect(emoji).toHaveLength(2);
    expect(isPlainLabel(emoji.repeat(100))).toBe(true);
    expect(isPlainLabel(emoji.repeat(101))).toBe(false);
  });

  it("keeps the neighbours of each refused range", () => {
    // One step outside each range that has an ordinary character next to it.
    for (const point of [0x20, 0x7e, 0xa1, 0xac, 0xae, 0x2010, 0x2027, 0x2030, 0x2070, 0xfffc, 0x1d172, 0x1d17b]) {
      expect(isPlainLabel(`a${String.fromCodePoint(point)}b`), `U+${point.toString(16)}`).toBe(true);
    }
  });

  it("allows a joiner or non-joiner only between two visible characters, at every place in a label", () => {
    const words = ["ab", "a b", `a${String.fromCodePoint(0xfe0f)}b`, `a${String.fromCodePoint(0x200d)}b`];
    for (const joiner of [0x200c, 0x200d]) {
      for (const word of words) {
        const points = Array.from(word, (character) => character.codePointAt(0) ?? 0);
        for (let at = 0; at <= points.length; at += 1) {
          const label = String.fromCodePoint(...points.slice(0, at), joiner, ...points.slice(at));
          const letter = (point: number | undefined) => point === 0x61 || point === 0x62;
          const expected = letter(points[at - 1]) && letter(points[at]);
          expect(isPlainLabel(label), `U+${joiner.toString(16)} at ${at} of ${JSON.stringify(word)}`).toBe(expected);
        }
      }
    }
  });

  // Not a wish: a record of what the list does not cover (THREAT_MODEL.md,
  // threat 59). If one of these starts to be refused, update that row.
  it("still accepts invisible characters that are not on the list", () => {
    for (const point of [0x1bca0, 0x13430, 0xe0fff, 0xe01f0, 0xfff0, 0xe000]) {
      expect(isPlainLabel(`phone${String.fromCodePoint(point)}`), `U+${point.toString(16)}`).toBe(true);
    }
    // A combining mark with nothing to sit on.
    expect(isPlainLabel(String.fromCodePoint(0x301))).toBe(true);
  });
});
