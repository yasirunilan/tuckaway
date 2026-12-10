import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { EDGE_TEXTS, randomSnippets } from "../../../../tests/fixtures/word-cases";
import { toLexemes } from "./english";
import { TOKENIZER_VERSION } from "./version";

/**
 * Each version of the cutter and a SHA-256 of its output on the texts below.
 * Add a line, never change one: a stored row says which version cut it, and
 * USE-138 cuts again the rows of every older version.
 */
const VERSIONS: readonly { version: number; digest: string }[] = [
  { version: 1, digest: "a6edad0c929c2add641757746980e58850e90eda96e9cb8117255f6eb19fad83" },
];

/** Snowball's test vocabulary, as it is and with common endings, as texts of 1,000 words. */
function vocabularyTexts(): string[] {
  const words = readFileSync(new URL("../../../../tests/fixtures/snowball-voc-en.txt", import.meta.url), "utf8").split("\n").filter(Boolean);
  const all = ["", "s", "ed", "ing", "ly", "ness"].flatMap((ending) => words.map((word) => word + ending));
  const texts: string[] = [];
  for (let i = 0; i < all.length; i += 1000) texts.push(all.slice(i, i + 1000).join(" "));
  return texts;
}

function outputDigest(): string {
  const hash = createHash("sha256");
  for (const text of [...EDGE_TEXTS, ...randomSnippets(2000, 80, 135), ...vocabularyTexts()]) {
    const entries = [...toLexemes(text)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    hash.update(JSON.stringify(entries)).update("\n");
  }
  return hash.digest("hex");
}

describe("TOKENIZER_VERSION", () => {
  it("names the output the cutter gives now", () => {
    // When this fails, the cutter's output changed. If that was meant, raise
    // TOKENIZER_VERSION and add a line to VERSIONS with the new digest.
    expect({ version: TOKENIZER_VERSION, digest: outputDigest() }).toEqual(VERSIONS[VERSIONS.length - 1]);
  });

  it("is raised with each new output", () => {
    VERSIONS.forEach((entry, i) => expect(entry.version).toBe(i + 1));
    expect(new Set(VERSIONS.map((entry) => entry.digest)).size).toBe(VERSIONS.length);
  });
});
