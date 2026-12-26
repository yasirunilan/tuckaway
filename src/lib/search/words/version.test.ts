import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { chineseProse, cyrillicProse, englishProse, INDEX_UNITS, japaneseProse, RULE_TEXTS } from "../../../../tests/fixtures/index-cases";
import { corpusItems } from "../../../../tests/fixtures/search-corpus";
import {
  CASE_PAIR_TEXTS,
  CHAIN_TEXTS,
  DEEP_TEXT,
  EDGE_TEXTS,
  GUESS_TEXTS,
  LIMIT_TEXTS,
  OVER_LIMIT_LEXEME_TEXTS,
  randomSnippets,
  repeatTo,
  tsvectorBoundaryTexts,
  tsvectorLastPositionText,
  tsvectorLimitTexts,
  WORD_2047_TEXTS,
} from "../../../../tests/fixtures/word-cases";
import { searchTerm } from "../../crypto/fields";
import { toLexemes, TsvectorTooLong } from "./english";
import { headTerms, ownTerms, textTerms, type Term } from "./terms";
import { TOKENIZER_VERSION } from "./version";

type Line = { version: number; digest: string; set: string };

/**
 * Each version and a SHA-256 of its output on each set of texts below. Add a
 * line, never change one: a stored row says which version made its words,
 * and only rows of an older version are made again. versions.txt holds the
 * same lines, so that changing one here alone fails, and CI's secret scan
 * job fails a change to a line of versions.txt that main already has
 * (scripts/ci-plan.test.ts tests that step, and runs it against origin/main
 * in `pnpm check`).
 */
const VERSIONS: readonly Line[] = [
  { version: 1, digest: "e8696b75dc55c71db3410eea8dc8406e4e22190ae2f517699fd43c58523957ae", set: "cutter" },
  // The output of version 1 on more texts (USE-152): the cutter did not change.
  { version: 2, digest: "e4d174ecfca6500d381d3456ef18720f63cb30017b063866c433272dad614d0f", set: "cutter" },
  { version: 2, digest: "38ed3b9ad90b8cc48be00e9018b59669d9ca26a0af46c7e5b6a308d242eda3a5", set: "search" },
  { version: 2, digest: "5b9ac706b434b076818b1576c73e297d34cdac4c83cc5d1cfc1aa222818c3c1b", set: "case-pairs" },
];

/** Snowball's test vocabulary, as it is and with common endings, as texts of 1,000 words. */
function vocabularyTexts(): string[] {
  const words = readFileSync(new URL("../../../../tests/fixtures/snowball-voc-en.txt", import.meta.url), "utf8").split("\n").filter(Boolean);
  const all = ["", "s", "ed", "ing", "ly", "ness"].flatMap((ending) => words.map((word) => word + ending));
  const texts: string[] = [];
  for (let i = 0; i < all.length; i += 1000) texts.push(all.slice(i, i + 1000).join(" "));
  return texts;
}

/** The output on one text: its lexemes in order, or the size of a tsvector Postgres would refuse. */
function output(text: string): string {
  try {
    return JSON.stringify([...toLexemes(text)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  } catch (error) {
    if (error instanceof TsvectorTooLong) return `refused ${error.bytes}`;
    throw error;
  }
}

/** The cutter's output: what toLexemes gives. */
function cutterDigest(): string {
  const texts = [
    ...EDGE_TEXTS,
    ...WORD_2047_TEXTS.map((t) => t.text),
    ...GUESS_TEXTS,
    ...CHAIN_TEXTS,
    DEEP_TEXT,
    ...LIMIT_TEXTS,
    ...OVER_LIMIT_LEXEME_TEXTS,
    // Each refused, and one character shorter.
    ...tsvectorLimitTexts().flatMap(({ text }) => [text.slice(0, -1), text]),
    // Either side of the size limit, and at it with every word past the last position.
    ...tsvectorBoundaryTexts().map(({ text }) => text),
    tsvectorLastPositionText().text,
    ...randomSnippets(2000, 80, 135),
    ...vocabularyTexts(),
  ];
  const hash = createHash("sha256");
  for (const text of texts) hash.update(output(text)).update("\n");
  return hash.digest("hex");
}

/** The terms search keeps (USE-138): what terms.ts gives, with the rules of pieces.ts and its limits. */
function searchDigest(): string {
  const lists: Term[][] = corpusItems.flatMap((item) => [
    ownTerms({ note: item.note ?? null, sourceUrl: item.url ?? null, finalUrl: "https://www.example.org/landed?at=1" }),
    headTerms(item),
    textTerms(item.text),
  ]);
  const texts = [...RULE_TEXTS, ...INDEX_UNITS.map((unit) => repeatTo(unit, 5_000)), englishProse(5_000), cyrillicProse(5_000), chineseProse(5_000), japaneseProse(5_000)];
  for (const text of texts) lists.push(ownTerms({ note: text, sourceUrl: text, finalUrl: null }), headTerms({ title: text, summary: null, tags: [] }), textTerms(text));
  // Past each limit: of terms, then of characters.
  const long = chineseProse(12_000);
  lists.push(ownTerms({ note: long, sourceUrl: null, finalUrl: null }), headTerms({ title: null, summary: long, tags: [] }));
  lists.push(textTerms(cyrillicProse(200_000)), textTerms(englishProse(210_000)));
  const hash = createHash("sha256");
  for (const terms of lists) hash.update(JSON.stringify(terms.map(({ field, stem }) => searchTerm(field, stem)))).update("\n");
  return hash.digest("hex");
}

/** Pairs of spellings that lower-case alike, either side of a limit (USE-159): what toLexemes gives. */
function casePairsDigest(): string {
  const hash = createHash("sha256");
  for (const text of CASE_PAIR_TEXTS) hash.update(output(text)).update("\n");
  return hash.digest("hex");
}

/**
 * The sets of texts, each with its digest. A set's texts are frozen once its
 * line is on main, those it takes from tests/fixtures/ included: a text
 * added to one changes its digest. New texts go in a new set, with a new
 * line for the version there is, which is not raised for them.
 */
const SETS: Record<string, () => string> = { cutter: cutterDigest, search: searchDigest, "case-pairs": casePairsDigest };

/** versions.txt: one `version digest [set]` a line, after its comments. No set means `cutter`. */
function writtenVersions(): Line[] {
  return readFileSync(new URL("./versions.txt", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [version, digest, set = "cutter", ...rest] = line.split(" ");
      expect(rest, `versions.txt: "${line}" is not "version digest [set]"`).toEqual([]);
      return { version: Number(version), digest, set };
    });
}

describe("TOKENIZER_VERSION", () => {
  it.each(Object.entries(SETS))("names the output there is now, on the set %s", (set, digest) => {
    // When this fails, the output changed, or the set's texts did. If the
    // output was meant to change, raise TOKENIZER_VERSION and add a line for
    // every set, with the new digests, to VERSIONS and to versions.txt.
    expect([{ version: TOKENIZER_VERSION, digest: digest(), set }]).toEqual(VERSIONS.filter((line) => line.version === TOKENIZER_VERSION && line.set === set));
  }, 30_000);

  it("goes up by one at a time, from 1 to the version there is", () => {
    const steps = VERSIONS.map((line, i) => line.version - (VERSIONS[i - 1]?.version ?? 0));
    expect(steps[0]).toBe(1);
    for (const step of steps) expect([0, 1]).toContain(step);
    expect(VERSIONS.at(-1)?.version).toBe(TOKENIZER_VERSION);
  });

  it("has one line for each set of a version, and no line for a set there is not", () => {
    expect(new Set(VERSIONS.map((line) => `${line.version} ${line.set}`)).size).toBe(VERSIONS.length);
    for (const line of VERSIONS) expect(Object.keys(SETS)).toContain(line.set);
  });

  it("never gives a version a new digest: VERSIONS and versions.txt hold the same lines", () => {
    // A version's digest changed in VERSIONS alone. Rows made by that version
    // may be stored, and only rows of an older one are made again, so put the
    // old line back and raise TOKENIZER_VERSION instead.
    const written = writtenVersions();
    expect(written.length).toBeGreaterThan(0);
    expect(VERSIONS).toEqual(written);
  });
});
