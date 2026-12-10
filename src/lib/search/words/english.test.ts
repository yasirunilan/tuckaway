import { describe, expect, it } from "vitest";

import { lexemeSet, toLexemes } from "./english";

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

  it("drops a word of 2,047 bytes or more, with no position", () => {
    expect([...toLexemes("a".repeat(2046))]).toEqual([["a".repeat(2046), [1]]]);
    expect([...toLexemes("a".repeat(2047) + " later")]).toEqual([["later", [1]]]);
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
