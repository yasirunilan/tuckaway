import { describe, expect, it } from "vitest";

import { CHAIN_TEXTS, EDGE_TEXTS, GUESS_UNITS, randomSnippets, repeatTo } from "../../../../tests/fixtures/word-cases";
import { NUMWORD, parseTokens, SPACE_T, TOKEN_ALIAS } from "./parser";

/** Tokens as `alias:text`, the way ts_debug lists them. */
const tokens = (text: string): string[] => parseTokens(text).map((t) => `${TOKEN_ALIAS[t.type]}:${t.text}`);
const words = (text: string): string[] => tokens(text).filter((t) => !t.startsWith("blank:"));

// Each of these is what ts_parse('default', …) gives in Postgres 17.
describe("parseTokens", () => {
  it("cuts a hyphenated word whole and into its parts", () => {
    expect(words("e-mail")).toEqual(["asciihword:e-mail", "hword_asciipart:e", "hword_asciipart:mail"]);
    expect(words("foo-bar-42")).toEqual(["asciihword:foo-bar", "hword_asciipart:foo", "hword_asciipart:bar", "uint:42"]);
    expect(words("2-ply")).toEqual(["uint:2", "asciiword:ply"]);
    expect(words("x-1")).toEqual(["asciiword:x", "int:-1"]);
  });

  it("knows versions, files, links, hosts and paths", () => {
    expect(words("v1.2.3")).toEqual(["file:v1.2.3"]);
    expect(words("https://example.com/blog/pricing-guide?x=1")).toEqual([
      "protocol:https://",
      "url:example.com/blog/pricing-guide?x=1",
      "host:example.com",
      "url_path:/blog/pricing-guide?x=1",
    ]);
  });

  it("drops nothing itself: tags, entities and apostrophes are tokens the configuration drops", () => {
    expect(words("<b>x</b> &amp; don't")).toEqual(["tag:<b>", "asciiword:x", "tag:</b>", "entity:&amp;", "asciiword:don", "asciiword:t"]);
  });

  it("keeps a Sinhala word whole, with its signs", () => {
    expect(words("කිරිබත් හදන")).toEqual(["word:කිරිබත්", "word:හදන"]);
  });

  it("reads a letter outside the BMP, two UTF-16 units, as one letter", () => {
    expect(words("a𐐀b 𝐀𝐁 𠀀x")).toEqual(["word:a𐐀b", "word:𝐀𝐁", "word:𠀀x"]);
    expect(words("re-𐐀ntry")).toEqual(["hword:re-𐐀ntry", "hword_asciipart:re", "hword_part:𐐀ntry"]);
  });

  it("takes text that is not well formed, as U+FFFD, without throwing", () => {
    expect(words("a\ud800b \udc00")).toEqual(["asciiword:a", "asciiword:b"]);
  });

  // Slow on purpose: without its memo the parser takes time in the square of
  // the length on these texts, over a second in all, which a busy machine
  // stretched past the five seconds a test then had (USE-158). Nothing here is
  // timed, so the limit is set well beyond it.
  it("finds the same tokens with its memo off, including on text that makes it guess", () => {
    const hostile = GUESS_UNITS.map((unit) => repeatTo(unit, 3000));
    for (const text of [...EDGE_TEXTS, ...hostile, ...CHAIN_TEXTS, ...randomSnippets(2000, 200, 7)]) {
      expect(parseTokens(text)).toEqual(parseTokens(text, { memo: false }));
    }
  }, 60_000);

  it("asks about each address once, so a long run of them neither nests deeply nor slows", () => {
    // Without the memo each "@" here asks about every later one, one level
    // deeper each time; past a few thousand that runs out of stack. Postgres
    // cuts each "a1@" into "a1" and a blank (words-parity.test.ts compares
    // 3,500 of them with Postgres).
    const count = 66_667;
    const tokens = parseTokens("a1@".repeat(count));
    expect(tokens).toHaveLength(2 * count);
    expect(tokens.every((t, i) => (i % 2 === 0 ? t.type === NUMWORD && t.text === "a1" : t.type === SPACE_T && t.text === "@"))).toBe(true);
  });
});
