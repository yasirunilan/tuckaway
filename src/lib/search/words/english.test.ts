import { describe, expect, it } from "vitest";

import { CASE_PAIR_TEXTS, tsvectorBoundaryTexts, tsvectorLastPositionText, tsvectorLimitTexts } from "../../../../tests/fixtures/word-cases";
import { lexemeSet, toLexemes, tsvectorBytes, TsvectorTooLong } from "./english";

/** The Kelvin sign, a letter of 3 bytes whose lower case, "k", takes 1. */
const KELVIN = "\u212a";

// Each of these is what to_tsvector('english', …) gives in Postgres 17.
describe("toLexemes", () => {
  it("stems words, and drops stop words but counts their positions", () => {
    expect([...toLexemes("the hotels and the hotel")]).toEqual([["hotel", [2, 5]]]);
  });

  it("only lower-cases numbers, links, addresses and paths", () => {
    expect(toLexemes("v1.2.3 a.b@Example.com 3.14 -7")).toEqual(
      new Map([
        ["v1.2.3", [1]],
        ["a.b@example.com", [2]],
        ["3.14", [3]],
        ["-7", [4]],
      ]),
    );
  });

  it("drops tags, entities and the protocol head, with no position", () => {
    expect([...toLexemes("<b>bold</b> &amp; https://example.com")]).toEqual([
      ["bold", [1]],
      ["example.com", [2]],
    ]);
  });

  it("lower-cases a word of more than 1,000 bytes without stemming it", () => {
    const long = "x".repeat(995) + "ations";
    expect([...lexemeSet(long)]).toEqual([long]);
    expect([...lexemeSet("x".repeat(994) + "ations")]).toEqual(["x".repeat(994) + "ation"]);
  });

  it("counts those 1,000 bytes in UTF-8, not in UTF-16 units or characters", () => {
    // dict_snowball.c: `if (len > 1000)`, where len is the word's bytes.
    expect([...lexemeSet("é".repeat(497) + "ations")]).toEqual(["é".repeat(497) + "ation"]);
    expect([...lexemeSet("é".repeat(498) + "ations")]).toEqual(["é".repeat(498) + "ations"]);
    expect([...lexemeSet("É".repeat(498) + "ATIONS")]).toEqual(["é".repeat(498) + "ations"]);
    expect([...lexemeSet("ක".repeat(331) + "running")]).toEqual(["ක".repeat(331) + "run"]);
    expect([...lexemeSet("ක".repeat(332) + "running")]).toEqual(["ක".repeat(332) + "running"]);
    expect([...lexemeSet("𐐀".repeat(249) + "ations")]).toEqual(["𐐨".repeat(249) + "ations"]);
  });

  it("counts those 1,000 bytes as the word is written, before it is lower-cased", () => {
    // dict_snowball.c lower-cases the word, then tests `len > 1000` on the
    // length it was given. The Kelvin sign is 3 bytes and "İ" 2; their lower
    // cases, "k" and "i", take 1 each, so the first words are over 1,000
    // bytes only as written.
    expect([...lexemeSet(KELVIN.repeat(331) + "ations")]).toEqual(["k".repeat(331) + "ation"]);
    expect([...lexemeSet(KELVIN.repeat(332) + "ations")]).toEqual(["k".repeat(332) + "ations"]);
    expect([...toLexemes("x " + "İ".repeat(496) + "running y")]).toEqual([
      ["x", [1]],
      ["i".repeat(496) + "run", [2]],
      ["y", [3]],
    ]);
    expect([...toLexemes("x " + "İ".repeat(500) + "running y")]).toEqual([
      ["x", [1]],
      ["i".repeat(500) + "running", [2]],
      ["y", [3]],
    ]);
    // "Ⱥ" is 2 bytes and its lower case "ⱥ" 3, so this word of 1,000 bytes
    // takes 1,497 once lower-cased and is still stemmed; 498 "Ⱥ" make 1,002.
    expect([...lexemeSet("Ⱥ".repeat(497) + "ations")]).toEqual(["ⱥ".repeat(497) + "ation"]);
    expect([...lexemeSet("Ⱥ".repeat(498) + "ations")]).toEqual(["ⱥ".repeat(498) + "ations"]);
  });

  it("keeps a word of exactly 2,047 bytes and drops a longer one with no position, as Postgres 17.12 does", () => {
    // ts_parse.c at REL_17_12, parsetext(): `if (type > 0 && lenlemm >
    // MAXSTRLEN)` skips the word before it takes a position, and MAXSTRLEN
    // is (1 << 11) - 1 (ts_type.h). 17.6 to 17.11 test `>=`.
    expect([...toLexemes("a".repeat(2046))]).toEqual([["a".repeat(2046), [1]]]);
    expect([...toLexemes("x".repeat(2047) + " later")]).toEqual([
      ["x".repeat(2047), [1]],
      ["later", [2]],
    ]);
    expect([...toLexemes("one " + "É".repeat(1023) + "A two")]).toEqual([
      ["one", [1]],
      ["é".repeat(1023) + "a", [2]],
      ["two", [3]],
    ]);
    expect([...toLexemes("x".repeat(2048) + " later")]).toEqual([["later", [1]]]);
    // A word of 2,047 bytes whose lexeme is longer: the lexeme is left out
    // after the word took its position (`lexeme_len > MAXSTRLEN`, below the
    // first test in the same function).
    expect([...toLexemes("Ⱥ".repeat(1023) + "a later")]).toEqual([["later", [2]]]);
  });

  it("counts those 2,047 bytes in UTF-8 as the word is written, not in UTF-16 units or characters, nor once lower-cased", () => {
    // ts_parse.c tests lenlemm, the bytes of the word as the parser found
    // it, before a dictionary lower-cases it.
    const cut = (word: string) => [...toLexemes(word + " hotels")];
    expect(cut("é".repeat(1023))).toEqual([["é".repeat(1023), [1]], ["hotel", [2]]]);
    expect(cut("é".repeat(1024))).toEqual([["hotel", [1]]]);
    expect(cut("東".repeat(682))).toEqual([["東".repeat(682), [1]], ["hotel", [2]]]);
    expect(cut("東".repeat(683))).toEqual([["hotel", [1]]]);
    expect(cut("𐐀".repeat(511))).toEqual([["𐐨".repeat(511), [1]], ["hotel", [2]]]);
    expect(cut("𐐀".repeat(512))).toEqual([["hotel", [1]]]);
    // The Kelvin sign is 3 bytes and the dotted capital I 2; each
    // lower-cases to a letter of one byte.
    expect(cut("\u212a".repeat(682))).toEqual([["k".repeat(682), [1]], ["hotel", [2]]]);
    expect(cut("\u212a".repeat(683))).toEqual([["hotel", [1]]]);
    expect(cut("İ".repeat(1023))).toEqual([["i".repeat(1023), [1]], ["hotel", [2]]]);
    expect(cut("İ".repeat(1024))).toEqual([["hotel", [1]]]);
  });

  it("holds every kind of token to those 2,047 bytes, not only words: numbers, versions, hosts, addresses, paths, links and hyphenated words", () => {
    // ts_parse.c tests `type > 0 && lenlemm > MAXSTRLEN` before any
    // dictionary sees the token, so the rule is the same whichever
    // dictionary the token goes to. Each pair is a token of 2,047 bytes,
    // which is kept, and one of 2,048, which is dropped with no position.
    const cut = (token: string) => [...toLexemes(token + " hotels")];
    const dots = (count: number) => Array.from({ length: count }, () => "1").join(".");
    const pairs: [string, string, string][] = [
      ["an unsigned number", "1".repeat(2047), "1".repeat(2048)],
      ["a signed number", "-" + "7".repeat(2046), "-" + "7".repeat(2047)],
      ["a decimal", "3." + "1".repeat(2045), "3." + "1".repeat(2046)],
      ["a version", dots(1024), dots(1023) + ".11"],
      ["a host", "a".repeat(2043) + ".com", "a".repeat(2044) + ".com"],
      ["an address", "a".repeat(2035) + "@example.com", "a".repeat(2036) + "@example.com"],
      ["a path", "/" + "a".repeat(2040) + "/x.txt", "/" + "a".repeat(2041) + "/x.txt"],
    ];
    for (const [kind, kept, dropped] of pairs) {
      expect(cut(kept), kind).toEqual([[kept, [1]], ["hotel", [2]]]);
      expect(cut(dropped), kind).toEqual([["hotel", [1]]]);
    }
    // A link gives the link, its host and its path, each held to the limit
    // on its own; here only the link reaches it.
    const path = (length: number) => "/" + "a".repeat(length);
    expect(cut("https://example.com" + path(2035))).toEqual([
      ["example.com" + path(2035), [1]],
      ["example.com", [2]],
      [path(2035), [3]],
      ["hotel", [4]],
    ]);
    expect(cut("https://example.com" + path(2036))).toEqual([
      ["example.com", [1]],
      [path(2036), [2]],
      ["hotel", [3]],
    ]);
    // A hyphenated word is held to the limit as a whole, and so is each of
    // its parts: a whole of 2,048 bytes is dropped, and its parts are kept.
    expect(cut("re-" + "x".repeat(2044))).toEqual([
      ["re-" + "x".repeat(2044), [1]],
      ["re", [2]],
      ["x".repeat(2044), [3]],
      ["hotel", [4]],
    ]);
    expect(cut("re-" + "x".repeat(2045))).toEqual([
      ["re", [1]],
      ["x".repeat(2045), [2]],
      ["hotel", [3]],
    ]);
    expect(cut("a1-" + "b".repeat(2044))).toEqual([
      ["a1-" + "b".repeat(2044), [1]],
      ["a1", [2]],
      ["b".repeat(2044), [3]],
      ["hotel", [4]],
    ]);
    expect(cut("a1-" + "b".repeat(2045))).toEqual([
      ["a1", [1]],
      ["b".repeat(2045), [2]],
      ["hotel", [3]],
    ]);
  });

  it("holds a number-word with letters outside ASCII to those 2,047 bytes as written, though it is only lower-cased", () => {
    // Letters and digits make a number-word (numword), which goes through
    // `simple` like a number or a link, but can hold letters of 2 to 4
    // bytes. "é" is 2 bytes, and the Kelvin sign 3, whose lower case "k"
    // takes 1.
    const cut = (token: string) => [...toLexemes(token + " hotels")];
    // 2,047 bytes in 1,024 UTF-16 units, and one more "1": 2,048 bytes in 1,025.
    expect(cut("1" + "é".repeat(1023))).toEqual([["1" + "é".repeat(1023), [1]], ["hotel", [2]]]);
    expect(cut("11" + "é".repeat(1023))).toEqual([["hotel", [1]]]);
    // 2,047 bytes, and 2,050, whose lower case would take 684.
    expect(cut("1" + KELVIN.repeat(682))).toEqual([["1" + "k".repeat(682), [1]], ["hotel", [2]]]);
    expect(cut("1" + KELVIN.repeat(683))).toEqual([["hotel", [1]]]);
  });

  it("leaves out a lexeme that lower-casing made longer than 2,047 bytes, but keeps its position", () => {
    // "Ⱥ" is 2 bytes and "ⱥ" 3. Postgres does this from REL_17_11 and
    // REL_18_6 (ts_parse.c); earlier releases, such as 17.6 and 18.0 to
    // 18.5, crash on such a word, so the parity test sends such words
    // (OVER_LIMIT_LEXEME_TEXTS) only to a release it knows leaves the lexeme
    // out. A word this long is never stemmed: it takes more than 1,000 bytes.
    expect([...toLexemes("Ⱥ".repeat(683) + " later")]).toEqual([["later", [2]]]);
    expect([...toLexemes("Ⱥ".repeat(682) + "a later")]).toEqual([
      ["ⱥ".repeat(682) + "a", [1]],
      ["later", [2]],
    ]);
  });

  it("leaves out such a lexeme of a number-word too, whichever dictionary its token goes to", () => {
    // ts_parse.c tests `lexeme_len > MAXSTRLEN` on what every dictionary
    // gives, `simple` too. "1" and 682 "Ⱥ" (1,365 bytes) make a lexeme of
    // 2,047 bytes, and 683 one of 2,050.
    const cut = (token: string) => [...toLexemes(token + " hotels")];
    expect(cut("1" + "Ⱥ".repeat(682))).toEqual([["1" + "ⱥ".repeat(682), [1]], ["hotel", [2]]]);
    expect(cut("1" + "Ⱥ".repeat(683))).toEqual([["hotel", [2]]]);
    expect(cut("1" + "Ⱥ".repeat(700))).toEqual([["hotel", [2]]]);
    // A hyphenated number-word (numhword) of 2,103 bytes once lower-cased,
    // then its parts: "x" (hword_asciipart), and one with digits
    // (hword_numpart) of 2,101 bytes. Only "x" keeps a lexeme, and each of
    // the four tokens keeps its position.
    expect(cut("x-1" + "Ⱥ".repeat(700))).toEqual([["x", [2]], ["hotel", [4]]]);
  });

  // Postgres keeps no memo: two spellings of one lower case get different
  // lexemes when they fall either side of the 1,000-byte limit on stemming
  // or the 2,047-byte limit on tokens, as each is written (USE-159).
  const casePairs: [string, string, [string, number[]][]][] = [
    ["1,000 bytes, stemmed, then 1,497, only lower-cased", CASE_PAIR_TEXTS[0], [["ⱥ".repeat(497) + "ation", [1]], ["ⱥ".repeat(497) + "ations", [2]]]],
    ["1,002 bytes, only lower-cased, then 338, stemmed", CASE_PAIR_TEXTS[1], [["k".repeat(332) + "ations", [1]], ["k".repeat(332) + "ation", [2]]]],
    ["2,049 bytes, dropped with no position, then 683, kept", CASE_PAIR_TEXTS[2], [["k".repeat(683), [1]], ["hotel", [2]]]],
    ["2,048 bytes, dropped, then 1,024, kept and only lower-cased", CASE_PAIR_TEXTS[3], [["i".repeat(1024), [1]], ["hotel", [2]]]],
    ["number-words of 2,050 bytes, dropped, then 684, kept", CASE_PAIR_TEXTS[4], [["1" + "k".repeat(683), [1]], ["hotel", [2]]]],
  ];
  it.each(casePairs)("cuts each spelling of a pair that lower-cases alike on its own bytes: %s", (_, text, lexemes) => {
    expect([...toLexemes(text)]).toEqual(lexemes);
  });

  it("has a case for each pair of spellings", () => {
    expect(casePairs.map(([, text]) => text)).toEqual(CASE_PAIR_TEXTS);
  });

  it("keeps at most 255 positions of a lexeme, and none past 16,383", () => {
    expect(toLexemes(Array.from({ length: 300 }, () => "repeat").join(" ")).get("repeat")).toHaveLength(255);
    const long = toLexemes(Array.from({ length: 20000 }, (_, i) => (i === 19999 ? "last" : "word")).join(" "));
    expect(long.get("last")).toEqual([16383]);
  });

  it("gives a lexeme the position 16,383 once, however often its word comes back past it", () => {
    // to_tsany.c, uniqueWORD(): a lexeme takes another position only if its
    // last one is not MAXENTRYPOS - 1 (16,383) and differs from the new one.
    const lexemes = toLexemes("rare " + "the ".repeat(16400) + "rare rare rare late late");
    expect([...lexemes]).toEqual([
      ["rare", [1, 16383]],
      ["late", [16383]],
    ]);
    // 'late':16383 'rare':1,16383: 4 bytes each, 2 for each count and 2 for each position.
    expect(tsvectorBytes(lexemes)).toBe(18);
  });

  it("gives nothing for empty text", () => {
    expect(toLexemes("").size).toBe(0);
  });
});

describe("tsvectorBytes", () => {
  it("counts a tsvector's lexemes and positions as make_tsvector does", () => {
    // 'hotel':2,5: 5 bytes, 1 to make them even, 2 for the count, 2 a position.
    expect(tsvectorBytes(toLexemes("the hotels and the hotel"))).toBe(12);
    // 'ab':1,2 'cd':3
    expect(tsvectorBytes(toLexemes("ab ab cd"))).toBe(14);
    // 'café':1,2 'naïv':3: "café" is 5 bytes, "naïv" 5.
    expect(tsvectorBytes(toLexemes("café CAFÉ naïve"))).toBe(22);
    expect(tsvectorBytes(toLexemes(""))).toBe(0);
  });
});

describe("a tsvector of more than 1,048,575 bytes", () => {
  // Seconds of work on a busy machine, past the five a test then had
  // (USE-158); nothing here is timed.
  it("is refused, as to_tsvector refuses it, and one character less is cut", () => {
    // to_tsany.c, make_tsvector(): "string is too long for tsvector" when
    // the lexemes and positions take more than MAXSTRPOS, (1 << 20) - 1.
    const limits = tsvectorLimitTexts();
    expect(limits.map(({ text }) => text.length)).toEqual([177_178, 194_983]);
    for (const { text, bytes } of limits) {
      let refusal: unknown = null;
      try {
        toLexemes(text);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(TsvectorTooLong);
      expect((refusal as TsvectorTooLong).bytes).toBe(bytes);
      expect(() => lexemeSet(text)).toThrow(TsvectorTooLong);
      expect(tsvectorBytes(toLexemes(text.slice(0, -1)))).toBeLessThanOrEqual(1_048_575);
    }
    expect(tsvectorBytes(toLexemes(limits[0].text.slice(0, -1)))).toBe(1_048_566);
  }, 60_000);

  it("counts only the positions a lexeme keeps, not every time its word occurs", () => {
    // The second limit text starts with 16 words that occur 300 times each,
    // and each lexeme keeps 255 positions. make_tsvector counts the kept
    // ones, so Postgres cuts the text one character shorter at 1,048,572
    // bytes; counting all 300 would add 2 bytes for each of the 16 × 45
    // others, 1,440 in all, and refuse it.
    const below = tsvectorLimitTexts()[1].text.slice(0, -1);
    expect(below.match(/(?<= |^)qaa(?= )/g)).toHaveLength(300);
    const lexemes = toLexemes(below);
    expect(lexemes.get("qaa")).toHaveLength(255);
    expect(tsvectorBytes(lexemes)).toBe(1_048_572);
  });

  it("is cut at 1,048,574 bytes and refused at 1,048,576, the sizes either side of the limit", () => {
    // A tsvector's size is always even, so these two pin the limit.
    const [under, over] = tsvectorBoundaryTexts();
    expect([under.bytes, over.bytes]).toEqual([1_048_574, 1_048_576]);
    const lexemes = toLexemes(under.text);
    expect(lexemes.size).toBe(1045);
    expect(tsvectorBytes(lexemes)).toBe(1_048_574);
    let refusal: unknown = null;
    try {
      toLexemes(over.text);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(TsvectorTooLong);
    expect((refusal as TsvectorTooLong).bytes).toBe(1_048_576);
  });

  it("counts a lexeme's position 16,383 once, not each time its word comes back past it", () => {
    // The 1,048,574-byte text after 16,383 stop words, so that each of its
    // words is at 16,383, and its first word again at the end. make_tsvector
    // counts the positions a lexeme keeps, so Postgres cuts it at 1,048,574
    // bytes; counting that last occurrence would make 1,048,576 and refuse it.
    const { text, bytes } = tsvectorLastPositionText();
    expect(bytes).toBe(1_048_574);
    expect(text.startsWith("the ".repeat(16_383) + "bbb")).toBe(true);
    const lexemes = toLexemes(text);
    expect(lexemes.size).toBe(1045);
    expect([...lexemes.values()].filter((positions) => positions.length !== 1 || positions[0] !== 16383)).toEqual([]);
    expect(tsvectorBytes(lexemes)).toBe(1_048_574);
  });

  it("names only the size, not the text", () => {
    expect(new TsvectorTooLong(1_048_578).message).toBe("string is too long for tsvector (1048578 bytes, max 1048575 bytes)");
  });
});
