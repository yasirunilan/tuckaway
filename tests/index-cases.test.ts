import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseTokens, URLPATH } from "@/lib/search/words/parser";

import {
  AT_RULE,
  BREAK_RANGES,
  chineseProse,
  COMMENT_STAND_IN,
  cutStretches,
  cutStretchesAt,
  cyrillicProse,
  englishProse,
  hyphenatedCjk,
  INDEX_UNITS,
  isBreak,
  japaneseProse,
  longestStretch,
  PROBE_TEXT,
  PROBE_UNIT,
  STAND_INS,
  STRETCH_CHARS,
  unitName,
  URL_CHAR_RANGES,
} from "./fixtures/index-cases";
import { GUESS_UNITS, tsvectorLimitTexts } from "./fixtures/word-cases";

// The texts of the database's search words (USE-145, USE-157). No stack: the
// db test tests/db/search-words.test.ts checked them against Postgres until
// USE-143 dropped the function. These hold the fixture to what USE-138 and
// tests/fixtures/search-words-answers.json take from it.

/** Every code point of some ranges. */
const pointsOf = (ranges: readonly (readonly [number, number])[]) => ranges.flatMap(([low, high]) => Array.from({ length: high - low + 1 }, (_, i) => low + i));

describe("the search words' fixture", () => {
  it("names 140 break characters, in ranges that do not overlap", () => {
    const points = pointsOf(BREAK_RANGES);
    expect(points).toHaveLength(140);
    expect(new Set(points).size).toBe(140);
    for (const point of [0x09, 0x0d, 0x20, 0x3000, 0x3001, 0x3002, 0xff0c, 0x2014, 0x205e]) expect(isBreak(point)).toBe(true);
    // Letters, digits and joiners are never breaks.
    for (const point of [0x41, 0x31, 0x2d, 0x3005, 0x200c, 0x200d, 0x2060, 0x205f, 0xff10]) expect(isBreak(point)).toBe(false);
  });

  it("holds every unit of the cutter's GUESS_UNITS and 26 more, once each", () => {
    expect(INDEX_UNITS.slice(0, GUESS_UNITS.length)).toEqual(GUESS_UNITS);
    expect(INDEX_UNITS).toHaveLength(GUESS_UNITS.length + 26);
    expect(new Set(INDEX_UNITS).size).toBe(INDEX_UNITS.length);
    // USE-157's: "1E@", and the host and path guesses its search found slowest.
    expect(INDEX_UNITS).toEqual(expect.arrayContaining(["1E@", "x_", "a_", "e_", "_e_e", "1-a_1_", "1.a_1_", "./~/./~/", "/./."]));
  });

  it("holds the review's mixes: each '@' chain ends at '<!--', and no stretch reaches 255", () => {
    const mixes = INDEX_UNITS.filter((unit) => unit.length > 200);
    expect(mixes.map(unitName)).toEqual(['"1e@"×83 + "<!-- "', '"a1@"×83 + "<!-- "', '"e1@"×83 + "<!-- "', '"1e@"×82 + "<!--<!-- "']);
    expect(INDEX_UNITS.slice(-4)).toEqual(mixes);
    for (const mix of mixes) {
      expect(mix).toContain("@<!--");
      expect(longestStretch(mix.repeat(4))).toBeLessThan(STRETCH_CHARS);
    }
  });

  it("names short units as they are", () => {
    expect(unitName("1e@")).toBe('"1e@"');
    expect(unitName("<a '")).toBe(`"<a '"`);
    expect(unitName("@@")).toBe('"@@"');
  });

  it("holds health check 24's text: 200,000 characters of 'x_', one of the units", () => {
    expect(PROBE_UNIT).toBe("x_");
    expect(INDEX_UNITS).toContain(PROBE_UNIT);
    expect(PROBE_TEXT).toHaveLength(200_000);
    expect(PROBE_TEXT).toBe("x_".repeat(100_000));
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

describe("the stretch rule, written apart from the function", () => {
  it("puts a space after every 255th code point of a stretch, and nowhere else", () => {
    const x = (count: number) => "x".repeat(count);
    expect(cutStretches("")).toBe("");
    expect(cutStretches("ab cd")).toBe("ab cd");
    expect(cutStretches(x(254))).toBe(x(254));
    expect(cutStretches(x(255))).toBe(`${x(255)} `);
    expect(cutStretches(x(256))).toBe(`${x(255)} x`);
    expect(cutStretches(x(510))).toBe(`${x(255)} ${x(255)} `);
    expect(cutStretches(x(511))).toBe(`${x(255)} ${x(255)} x`);
    // A break starts the count again, and so does the space the rule adds.
    expect(cutStretches(`${x(200)} ${x(300)}`)).toBe(`${x(200)} ${x(255)} ${x(45)}`);
    expect(cutStretches(`${x(255)}\n${x(10)}`)).toBe(`${x(255)} \n${x(10)}`);
    expect(cutStretches(`${x(254)}、${x(254)}`)).toBe(`${x(254)}、${x(254)}`);
  });

  it("counts code points, so a letter outside the BMP is one", () => {
    const deseret = "𐐨".repeat(256);
    expect(deseret).toHaveLength(512);
    expect(cutStretches(deseret)).toBe(`${"𐐨".repeat(255)} 𐐨`);
    expect(cutStretches("中".repeat(300))).toBe(`${"中".repeat(255)} ${"中".repeat(45)}`);
  });

  it("leaves a text with no stretch of 255 as it is: the fixture's prose", () => {
    for (const prose of [englishProse, chineseProse]) {
      const text = prose(20_000);
      expect(cutStretches(text)).toBe(text);
    }
  });

  it("cuts at another length when given one, as the documented fallback's 128", () => {
    const x = (count: number) => "x".repeat(count);
    expect(cutStretchesAt(x(127), 128)).toBe(x(127));
    expect(cutStretchesAt(x(128), 128)).toBe(`${x(128)} `);
    expect(cutStretchesAt(x(255), 128)).toBe(`${x(128)} ${x(127)}`);
    expect(cutStretchesAt(x(257), 128)).toBe(`${x(128)} ${x(128)} x`);
    expect(cutStretchesAt(`${x(100)} ${x(200)}`, 128)).toBe(`${x(100)} ${x(128)} ${x(72)}`);
    expect(cutStretchesAt("中".repeat(130), 128)).toBe(`${"中".repeat(128)} 中中`);
  });
});

describe("the '@' rule's characters", () => {
  it("matches every '@' that ASCII letters or digits, or none, and then another '@' follow, in JavaScript as in Postgres", () => {
    const marked = (text: string) => text.replace(new RegExp(AT_RULE, "g"), () => "$");
    expect(marked("1e@1e@1e@")).toBe("1e$1e$1e@");
    expect(marked("a@b@@c")).toBe("a$b$@c");
    expect(marked("x@example.org a@b.c@d é@é@")).toBe("x@example.org a@b.c@d é@é@");
    expect(marked("Q@Z9@")).toBe("Q$Z9@");
    // No letters at all count too, and every such '@' of a path, not only its first.
    expect(marked("x.yz/@@b")).toBe("x.yz/$@b");
    expect(marked("x.yz/@a@b@c.example")).toBe("x.yz/$a$b@c.example");
  });

  it("names six stand-ins and the comment's, each a character the parser names nowhere", () => {
    expect(STAND_INS).toEqual(["$", "*", "(", ")", "[", "]"]);
    expect(COMMENT_STAND_IN).toBe("^");
    // The characters the parser's tables name, as tests/db/search-words.test.ts
    // relied on until USE-143: parser.ts ports them state by state.
    const source = readFileSync(new URL("../src/lib/search/words/parser.ts", import.meta.url), "utf8");
    const named = new Set([...source.matchAll(/p_iseqC, (?:"((?:[^"\\]|\\.)+)"|'((?:[^'\\]|\\.)+)')/g)].map((match) => JSON.parse(`"${(match[1] ?? match[2]).replace(/"/g, '\\"')}"`)));
    expect([...named]).toEqual(expect.arrayContaining(["@", "<", "/", ".", "-", "_", "'", '"', "\\"]));
    expect([...STAND_INS, COMMENT_STAND_IN].filter((char) => named.has(char))).toEqual([]);
  });

  it("holds the parser's 85 link characters: the six stand-ins and '@' among them, '^' and '<' not", () => {
    const points = pointsOf(URL_CHAR_RANGES);
    expect(points).toHaveLength(85);
    expect(new Set(points).size).toBe(85);
    const chars = new Set(points.map((point) => String.fromCodePoint(point)));
    for (const char of [...STAND_INS, "@"]) expect(chars.has(char)).toBe(true);
    for (const char of [COMMENT_STAND_IN, "<", '"', ">", "\\", "`", "{", "|", "}", " "]) expect(chars.has(char)).toBe(false);
  });

  it("holds exactly the characters the word cutter's parser keeps in a link's path", () => {
    // The port of Postgres's parser, which tests/db/words-parity.test.ts holds
    // to Postgres: each character of the first 0x7F, and a few beyond, inside
    // the path of a link, which it keeps only if it is a link character.
    const kept = [];
    for (let point = 0x01; point <= 0x7f; point++) kept.push(point);
    kept.push(0xa0, 0xe9, 0x4e2d, 0x3000);
    const inPath = kept.filter((point) => {
      const char = String.fromCodePoint(point);
      return parseTokens(`a.bc/x${char}y`).some((token) => token.type === URLPATH && token.text === `/x${char}y`);
    });
    expect(inPath).toEqual(pointsOf(URL_CHAR_RANGES));
  });
});
