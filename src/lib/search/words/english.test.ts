import { describe, expect, it } from "vitest";

import { tsvectorBoundaryTexts, tsvectorLimitTexts } from "../../../../tests/fixtures/word-cases";
import { lexemeSet, toLexemes, tsvectorBytes, TsvectorTooLong } from "./english";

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

  it("leaves out a lexeme that lower-casing made longer than 2,047 bytes, but keeps its position", () => {
    // "Ⱥ" is 2 bytes and "ⱥ" 3. Postgres 17.11 and later do this
    // (ts_parse.c); 17.6, on the local stack, crashes on such a word, so the
    // parity test can only check the lexemes of 2,046 and 2,047 bytes.
    expect([...toLexemes("Ⱥ".repeat(683) + " later")]).toEqual([["later", [2]]]);
    expect([...toLexemes("Ⱥ".repeat(682) + "a later")]).toEqual([
      ["ⱥ".repeat(682) + "a", [1]],
      ["later", [2]],
    ]);
  });

  it("keeps at most 255 positions of a lexeme, and none past 16,383", () => {
    expect(toLexemes(Array.from({ length: 300 }, () => "repeat").join(" ")).get("repeat")).toHaveLength(255);
    const long = toLexemes(Array.from({ length: 20000 }, (_, i) => (i === 19999 ? "last" : "word")).join(" "));
    expect(long.get("last")).toEqual([16383]);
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
  it("is refused, as to_tsvector refuses it, and one character less is cut", () => {
    // to_tsany.c, make_tsvector(): "string is too long for tsvector" when
    // the lexemes and positions take more than MAXSTRPOS, (1 << 20) - 1.
    const limits = tsvectorLimitTexts();
    expect(limits.map(({ text }) => text.length)).toEqual([177_178, 192_103]);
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
    // The second text's first lexemes keep 255 positions each.
    expect(toLexemes(limits[1].text.slice(0, -1)).get("qaa")).toHaveLength(255);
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

  it("names only the size, not the text", () => {
    expect(new TsvectorTooLong(1_048_578).message).toBe("string is too long for tsvector (1048578 bytes, max 1048575 bytes)");
  });
});
