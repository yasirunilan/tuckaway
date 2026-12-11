import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  CHAIN_TEXTS,
  DEEP_TEXT,
  EDGE_TEXTS,
  GUESS_TEXTS,
  LIMIT_TEXTS,
  randomSnippets,
  tsvectorBoundaryTexts,
  tsvectorLastPositionText,
  tsvectorLimitTexts,
  WORD_2047_TEXTS,
} from "../../../../tests/fixtures/word-cases";
import { toLexemes, TsvectorTooLong } from "./english";
import { TOKENIZER_VERSION } from "./version";

/**
 * Each version of the cutter and a SHA-256 of its output on the texts below.
 * Add a line, never change one: a stored row says which version cut it, and
 * USE-138 cuts again the rows of every older version. versions.txt holds the
 * same lines, so that changing one here alone fails, and CI's secret scan
 * job fails a change to a line of versions.txt that main already has
 * (scripts/ci-plan.test.ts tests that step, and runs it against origin/main
 * in `pnpm check`).
 */
const VERSIONS: readonly { version: number; digest: string }[] = [
  { version: 1, digest: "e8696b75dc55c71db3410eea8dc8406e4e22190ae2f517699fd43c58523957ae" },
  // The output of version 1 on more texts (USE-152): the cutter did not change.
  { version: 2, digest: "c5bc9fac03cf3fda50ed3dc869ac53f0eaacd633aa08cc97dbb8524be7d8660e" },
];

/**
 * Words whose lexemes pass 2,047 bytes, because "Ⱥ" (2 bytes) lower-cases to
 * "ⱥ" (3): the cutter leaves the lexeme out and keeps its position, as
 * Postgres 17.11 and later do. Earlier releases crash on them (seen on
 * 17.6), so the parity test, which runs on any Postgres 17, never sends them
 * to a stack; english.test.ts checks them against the source, and the digest
 * holds them so that a change to this rule is seen too.
 */
const OVER_LIMIT_LEXEME_TEXTS = ["Ⱥ".repeat(683) + " later", "Ⱥ".repeat(1023) + "a later", "x " + "Ⱥ".repeat(700) + " hotels"];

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

function outputDigest(): string {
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

/** versions.txt: one `version digest` a line, after its comments. */
function writtenVersions(): { version: number; digest: string }[] {
  return readFileSync(new URL("./versions.txt", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [version, digest, ...rest] = line.split(" ");
      expect(rest, `versions.txt: "${line}" is not "version digest"`).toEqual([]);
      return { version: Number(version), digest };
    });
}

describe("TOKENIZER_VERSION", () => {
  it("names the output the cutter gives now", () => {
    // When this fails, the cutter's output changed. If that was meant, raise
    // TOKENIZER_VERSION and add a line with the new digest to VERSIONS and
    // to versions.txt.
    expect({ version: TOKENIZER_VERSION, digest: outputDigest() }).toEqual(VERSIONS[VERSIONS.length - 1]);
  }, 30_000);

  it("is raised with each new output", () => {
    VERSIONS.forEach((entry, i) => expect(entry.version).toBe(i + 1));
    expect(new Set(VERSIONS.map((entry) => entry.digest)).size).toBe(VERSIONS.length);
  });

  it("never gives a version a new digest: VERSIONS and versions.txt hold the same lines", () => {
    // A version's digest changed in VERSIONS alone. Rows cut by that version
    // may be stored, and USE-138 cuts again only rows of an older version, so
    // put the old line back and raise TOKENIZER_VERSION instead.
    const written = writtenVersions();
    expect(written.length).toBeGreaterThan(0);
    expect(VERSIONS).toEqual(written);
  });
});
