import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { leastCpuMs, SIXTEENFOLD_LIMIT } from "../../../../tests/cpu-time";
import { GUESS_UNITS, repeatTo } from "../../../../tests/fixtures/word-cases";
import { toLexemes } from "./english";

// The largest page text a link may keep (item_content.extracted_text).
const LONGEST_TEXT = 200_000;

/** The text repeated and cut to exactly the longest allowed length. */
const fill = (text: string): string => repeatTo(text, LONGEST_TEXT);

/**
 * The CPU time of cutting the longest text and of cutting its first
 * sixteenth, in milliseconds, each the least of five runs taken in turn. CPU
 * time, not the wall clock, which a busy machine stretches (USE-158).
 */
function cuttingMs(text: string): { whole: number; sixteenth: number } {
  const sixteenth = text.slice(0, LONGEST_TEXT / 16);
  const [whole, part] = leastCpuMs([() => toLexemes(text), () => toLexemes(sixteenth)]);
  return { whole, sixteenth: part };
}

// Each test cuts the longest text and its sixteenth at least six times each,
// which a busy machine stretches past the usual limit of five seconds. The
// time that matters is checked in CPU time; each test's own limit, which is
// wall-clock time, is set well beyond it.
describe("cutting the longest page text", () => {
  it("takes under 100 ms of CPU time for English prose, and time in step with its length", () => {
    const docs = readdirSync("docs")
      .filter((name) => name.endsWith(".md"))
      .map((name) => readFileSync(`docs/${name}`, "utf8"))
      .join("\n");
    const text = fill(docs);
    expect(text).toHaveLength(LONGEST_TEXT);
    expect(toLexemes(text).size).toBeGreaterThan(1000);
    const { whole, sixteenth } = cuttingMs(text);
    expect(whole).toBeLessThan(100);
    expect(whole / sixteenth).toBeLessThan(SIXTEENFOLD_LIMIT);
  }, 60_000);

  // Text that makes the parser look ahead and back: hosts, numbers,
  // hyphens, tags, links and addresses that never finish. Postgres takes time
  // in the square of the length on "/.", "a-1-" and "a1@"; anything slower
  // than linear would show here, and a chain of guesses too deep for the
  // stack would throw. The whole is measured against its own sixteenth, in
  // the same run: 16 times as long is linear, 256 times the square.
  it.each(GUESS_UNITS)("takes time in step with its length for %s repeated", (unit) => {
    const { whole, sixteenth } = cuttingMs(fill(unit));
    expect(whole / sixteenth).toBeLessThan(SIXTEENFOLD_LIMIT);
  }, 60_000);
});
