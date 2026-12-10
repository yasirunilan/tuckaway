import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { GUESS_UNITS, repeatTo } from "../../../../tests/fixtures/word-cases";
import { toLexemes } from "./english";

// The largest page text a link may keep (item_content.extracted_text).
const LONGEST_TEXT = 200_000;

/** The text repeated and cut to exactly the longest allowed length. */
const fill = (text: string): string => repeatTo(text, LONGEST_TEXT);

/** The median time of five runs, after one to warm up. */
function medianMs(text: string): number {
  toLexemes(text);
  const times: number[] = [];
  for (let run = 0; run < 5; run++) {
    const start = performance.now();
    toLexemes(text);
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[2];
}

describe("cutting the longest page text", () => {
  it("takes under 100 ms for English prose", () => {
    const docs = readdirSync("docs")
      .filter((name) => name.endsWith(".md"))
      .map((name) => readFileSync(`docs/${name}`, "utf8"))
      .join("\n");
    const text = fill(docs);
    expect(text).toHaveLength(LONGEST_TEXT);
    expect(toLexemes(text).size).toBeGreaterThan(1000);
    expect(medianMs(text)).toBeLessThan(100);
  });

  // Text that makes the parser look ahead and back: hosts, numbers,
  // hyphens, tags, links and addresses that never finish. Postgres takes time
  // in the square of the length on "/.", "a-1-" and "a1@"; anything slower
  // than linear would show here, and a chain of guesses too deep for the
  // stack would throw.
  it.each(GUESS_UNITS)("takes under 300 ms for %s repeated", (unit) => {
    expect(medianMs(fill(unit))).toBeLessThan(300);
  });
});
