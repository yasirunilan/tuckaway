import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { cpuMs } from "../../../../tests/cpu-time";
import { BREAK_RANGES, chineseProse, cyrillicProse, englishProse, INDEX_UNITS, isBreak, RULE_TEXTS, TEXT_CHARS, unitName } from "../../../../tests/fixtures/index-cases";
import { repeatTo, seededRandom } from "../../../../tests/fixtures/word-cases";
import { madeUpAccountKey, wrapAccountKey } from "../../../../tests/sealed";
import { openAccountKey } from "../../crypto";
import { textWords } from "../fingerprints";
import { toLexemes } from "./english";
import { pieceLexemes } from "./pieces";
import { queryForms } from "./query";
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

  it("of a link hold the words of the title its sharing app sent as a title's, after the link's and before the note's (USE-209)", () => {
    expect(named(ownTerms({ note: "Lisbon", sourceUrl: "https://www.example.com/abcd", finalUrl: null, sharedTitle: "Storm lanterns" }))).toEqual([
      "link exampl",
      "link com",
      "link abcd",
      "title storm",
      "title lantern",
      "note lisbon",
      ...["link exa", "link exam", "link examp", "link abc"],
      ...["title sto", "title stor", "title lan", "title lant", "title lante", "title lanter"],
      ...["note lis", "note lisb", "note lisbo"],
    ]);
    // None, or none given, is what an item had before.
    const before = ownTerms({ note: "Lisbon", sourceUrl: "https://www.example.com/abcd", finalUrl: null });
    expect(ownTerms({ note: "Lisbon", sourceUrl: "https://www.example.com/abcd", finalUrl: null, sharedTitle: null })).toEqual(before);
    expect(ownTerms({ note: "Lisbon", sourceUrl: "https://www.example.com/abcd", finalUrl: null, sharedTitle: "" })).toEqual(before);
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

describe("the beginning of a word, of 3 characters or more", () => {
  it("finds it just when today's search does, for every word of Snowball's vocabulary", () => {
    // Today a query's term finds the stems that begin with it (search_items).
    const words = readFileSync(new URL("../../../../tests/fixtures/snowball-voc-en.txt", import.meta.url), "utf8").split("\n").filter((word) => /^[a-z]{3,}$/.test(word));
    const formsOf = new Map<string, ReturnType<typeof queryForms>>();
    const different: string[] = [];
    let found = 0;
    for (const word of words) {
      const [stem] = toLexemes(word).keys();
      if (stem === undefined) continue;
      const terms = new Set(headTerms({ title: word, summary: null, tags: [] }).map((term) => term.stem));
      for (let length = 3; length <= word.length; length++) {
        const beginning = word.slice(0, length);
        const [form] = formsOf.get(beginning) ?? formsOf.set(beginning, queryForms(beginning)).get(beginning)!;
        if (form === undefined) continue;
        const today = stem.startsWith(form.stem);
        if (today) found++;
        if (today !== (terms.has(form.stem) || terms.has(form.other))) different.push(`${beginning} for ${word}`);
      }
    }
    expect(different).toEqual([]);
    expect(found).toBeGreaterThan(100_000);
  }, 30_000);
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

  // A whole page's text: 274 ms at a load of 16, and past the five seconds a
  // test then had at a load of about 57 (USE-200).
  it("keeps the first 16,384 words of a page", () => {
    const text = cyrillicProse(TEXT_CHARS);
    const terms = textTerms(text);
    expect(terms.map(({ stem }) => stem)).toEqual(pieceLexemes(text).slice(0, 16_384));
    expect(terms).toHaveLength(16_384);
  }, 60_000);

  it("is reached by a note of 130 links that share little: every whole word is kept, and some beginnings are not", () => {
    const random = seededRandom(138);
    const letters = () => Array.from({ length: 55 }, () => String.fromCharCode(97 + Math.floor(random() * 26))).join("");
    const note = Array.from({ length: 130 }, () => `https://example.com/${letters()}`).join(" ");
    expect(note.length).toBeLessThan(10_000);
    const terms = ownTerms({ note, ...NO_LINK });
    expect(terms).toHaveLength(8_192);
    expect(named(terms)).toEqual(expect.arrayContaining(pieceLexemes(note).map((stem) => `note ${stem}`)));
  });

  it("is not reached by ordinary English: the longest note, title, summary, tags and page", () => {
    const tags = Array.from({ length: 30 }, (_, n) => englishProse(40, n));
    expect(ownTerms({ note: englishProse(10_000), sourceUrl: `https://example.com/${englishProse(2_000, 3)}`, finalUrl: `https://example.com/${englishProse(2_000, 4)}` }).length).toBeLessThan(8_192);
    // With the longest title a sharing app's can be kept as (USE-209).
    expect(
      ownTerms({ note: englishProse(10_000), sourceUrl: `https://example.com/${englishProse(2_000, 3)}`, finalUrl: `https://example.com/${englishProse(2_000, 4)}`, sharedTitle: englishProse(200, 6) }).length,
    ).toBeLessThan(8_192);
    expect(headTerms({ title: englishProse(500), summary: englishProse(4_000, 5), tags }).length).toBeLessThan(8_192);
    expect(textTerms(englishProse(TEXT_CHARS)).length).toBeLessThan(16_384);
  });
});

describe("a text's pieces", () => {
  it("cut a long stretch after every 255th character, and read a '<' apart from the '@' before it", () => {
    expect(pieceLexemes("a".repeat(600))).toEqual(["a".repeat(255), "a".repeat(90)]);
    expect(pieceLexemes(RULE_TEXTS[0])).toEqual(["a".repeat(200), "b".repeat(100)]);
  });

  it("are of at most 2,048 characters, each ending after a break", () => {
    // A literal <style> hides the words after it, to the end of its piece.
    const hides = (text: string) => !pieceLexemes(text).includes("near");
    const upTo = (length: number) => `<style> ${"a ".repeat(length)}`.slice(0, length - " near".length) + " near kept";
    // The space after "near" is the 2,048th character, then the 2,049th.
    for (const length of [2_047, 2_048]) expect(pieceLexemes(upTo(length)), `${length}`).toContain("kept");
    expect(hides(upTo(2_047))).toBe(true);
    expect(hides(upTo(2_048))).toBe(false);
  });

  it("end, and stretches with them, at the break characters of private.search_words and at no other", () => {
    // A stretch begins again after a break, so 200 letters after one are not cut.
    const breaks = (char: string) => pieceLexemes(`${"a".repeat(200)}${char}${"b".repeat(200)}`).includes("b".repeat(200));
    // Every break and its neighbours, all of ASCII and Latin-1, and all other spaces and punctuation.
    const tried = new Set(BREAK_RANGES.flatMap(([low, high]) => Array.from({ length: high - low + 3 }, (_, n) => low - 1 + n)));
    for (let c = 0; c <= 0xffff; c++) if (c <= 0xff || /[\p{P}\p{Z}\p{Sm}\p{Cf}]/u.test(String.fromCharCode(c))) tried.add(c);
    const wrong = [...tried].filter((c) => breaks(String.fromCharCode(c)) !== isBreak(c));
    expect(wrong.map((c) => c.toString(16))).toEqual([]);
    expect(tried.size).toBeGreaterThan(700);
  });

  it("read at most 200,000 characters", () => {
    expect(pieceLexemes(`${" ".repeat(TEXT_CHARS - 4)}near far`)).toEqual(["near"]);
  });

  // With all six it reads "$" (docs/ARCHITECTURE.md section 4, "Differences on purpose").
  it("keep the '@' of a link while one of the six characters that can stand in for it is free (USE-417)", () => {
    expect(pieceLexemes("Seen at https://social.example/@alice@example.org/1 and a.bc/$*()[x today")).toContain("/@alice@example.org/1");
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

  // This thread's CPU time, which a busy machine does not stretch as it does
  // the wall clock (USE-158).
  it.each(INDEX_UNITS.map((unit) => [unitName(unit), unit] as const))("of %s become fingerprints in under a second of CPU time", (_name, unit) => {
    const text = repeatTo(unit, TEXT_CHARS);
    expect(cpuMs(() => textWords(key, text))).toBeLessThan(1_000);
  });
});
