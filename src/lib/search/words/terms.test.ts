import { describe, expect, it } from "vitest";

import { chineseProse, cyrillicProse, englishProse, INDEX_UNITS, RULE_TEXTS, TEXT_CHARS, unitName } from "../../../../tests/fixtures/index-cases";
import { repeatTo } from "../../../../tests/fixtures/word-cases";
import { madeUpAccountKey, wrapAccountKey } from "../../../../tests/sealed";
import { openAccountKey } from "../../crypto";
import { textWords } from "../fingerprints";
import { pieceLexemes } from "./pieces";
import { headTerms, ownTerms, textTerms, type Term } from "./terms";

// The terms search keeps for an item (USE-138).

const named = (terms: Term[]) => terms.map(({ field, stem }) => `${field} ${stem}`);
const NO_LINK = { sourceUrl: null, finalUrl: null };

describe("the terms of an item", () => {
  it("are every field's whole stems in reading order, then the beginnings of each", () => {
    expect(named(ownTerms({ note: "Lisbon hotels", sourceUrl: "https://www.example.com/abcd", finalUrl: null }))).toEqual([
      "link exampl",
      "link com",
      "link abcd",
      "note lisbon",
      "note hotel",
      ...["link exa", "link exam", "link examp", "link abc"],
      ...["note lis", "note lisb", "note lisbo", "note hot", "note hote"],
    ]);
    expect(named(headTerms({ title: "Cakes", summary: "A bake", tags: ["tea"] }))).toEqual(["title cake", "about bake", "about tea", "title cak", "about bak"]);
  });

  it("of a page's text are whole words only", () => {
    expect(named(textTerms("The hotels of Lisbon"))).toEqual(["text hotel", "text lisbon"]);
  });

  it("are each kept once, a beginning that is a whole word too", () => {
    expect(named(ownTerms({ note: "tea team teams tea", ...NO_LINK }))).toEqual(["note tea", "note team"]);
  });

  it("count a beginning's characters, not their units", () => {
    // Deseret letters, two units each; a surrogate pair is never cut.
    expect(named(ownTerms({ note: "𐐨𐐩𐐪𐐫", ...NO_LINK }))).toEqual(["note 𐐨𐐩𐐪𐐫", "note 𐐨𐐩𐐪"]);
  });

  it("are none for nothing", () => {
    expect([...ownTerms({ note: null, ...NO_LINK }), ...headTerms({ title: null, summary: null, tags: [] }), ...textTerms(null)]).toEqual([]);
  });

  it("read both addresses, 2,048 characters of each, and 10,000 of a note", () => {
    const filler = "/x".repeat(1_100);
    const own = named(ownTerms({ note: `${"word ".repeat(2_000)}beyond`, sourceUrl: `https://example.com/first${filler}/late`, finalUrl: "https://example.org/landed" }));
    expect(own).toEqual(expect.arrayContaining(["link first", "link land", "note word"]));
    for (const past of ["link late", "note beyond"]) expect(own).not.toContain(past);
  });
});

describe("past a column's limit", () => {
  it("keeps 8,192 terms of a note, its whole words before any beginning", () => {
    const note = chineseProse(10_000);
    const whole = pieceLexemes(note);
    const terms = ownTerms({ note, ...NO_LINK });
    expect(terms).toHaveLength(8_192);
    expect(named(terms).slice(0, whole.length)).toEqual(whole.map((stem) => `note ${stem}`));
    expect(named(headTerms({ title: null, summary: note, tags: [] }))).toEqual(named(terms).map((name) => name.replace("note", "about")));
  });

  it("keeps the first 16,384 words of a page", () => {
    const text = cyrillicProse(TEXT_CHARS);
    expect(textTerms(text).map(({ stem }) => stem)).toEqual(pieceLexemes(text).slice(0, 16_384));
    expect(textTerms(text)).toHaveLength(16_384);
  });

  it("is not reached by ordinary English: the longest note, title, summary, tags and page", () => {
    const tags = Array.from({ length: 30 }, (_, n) => englishProse(40, n));
    expect(ownTerms({ note: englishProse(10_000), sourceUrl: `https://example.com/${englishProse(2_000, 3)}`, finalUrl: `https://example.com/${englishProse(2_000, 4)}` }).length).toBeLessThan(8_192);
    expect(headTerms({ title: englishProse(500), summary: englishProse(4_000, 5), tags }).length).toBeLessThan(8_192);
    expect(textTerms(englishProse(TEXT_CHARS)).length).toBeLessThan(16_384);
  });
});

describe("a text's pieces", () => {
  it("cut a long stretch after every 255th character, and read a '<' apart from the '@' before it", () => {
    expect(pieceLexemes("a".repeat(600))).toEqual(["a".repeat(255), "a".repeat(90)]);
    expect(pieceLexemes(RULE_TEXTS[0])).toEqual(["a".repeat(200), "b".repeat(100)]);
  });

  it("read at most 200,000 characters", () => {
    expect(pieceLexemes(`${" ".repeat(TEXT_CHARS - 4)}near far`)).toEqual(["near"]);
  });

  it("take text that is not well formed", () => {
    expect(pieceLexemes("half \ud800 hotel")).toEqual(["half", "hotel"]);
  });
});

describe("200,000 characters of hostile text", () => {
  const key = (() => {
    const account = madeUpAccountKey("11111111-1111-4111-8111-111111111111");
    return openAccountKey(account.userId, wrapAccountKey(account));
  })();

  it.each(INDEX_UNITS.map((unit) => [unitName(unit), unit] as const))("of %s become fingerprints in under a second", (_name, unit) => {
    const text = repeatTo(unit, TEXT_CHARS);
    const started = performance.now();
    textWords(key, text);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
