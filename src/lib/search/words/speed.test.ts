import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { cpuRounds, SIXTEENFOLD_LIMIT } from "../../../../tests/cpu-time";
import { GUESS_UNITS, repeatTo } from "../../../../tests/fixtures/word-cases";
import { toLexemes } from "./english";

// The largest page text a link may keep (item_content.extracted_text).
const LONGEST_TEXT = 200_000;

/** The text repeated and cut to exactly the longest allowed length. */
const fill = (text: string): string => repeatTo(text, LONGEST_TEXT);

/** English prose of the longest length: this repository's docs. */
const PROSE = fill(
  readdirSync("docs")
    .filter((name) => name.endsWith(".md"))
    .map((name) => readFileSync(`docs/${name}`, "utf8"))
    .join("\n"),
);

/**
 * CPU time the longest text of one repeated unit may take to cut, whatever
 * the core. Measured on 19 December 2026: 7 to 72 ms on an idle Mac, up to
 * 187 ms on an efficiency core under load (USE-158).
 */
const GUESS_CEILING_MS = 500;

/**
 * How many times as long as prose, cut in the same round, the longest text
 * of one repeated unit may take. A round measures both on the same core, so
 * this holds on a slow core as on a fast one. Measured at most 4.6 times; a
 * host check 1,000 steps longer on each look made it 19 to 22 times, and
 * stayed linear and under GUESS_CEILING_MS on a fast core (USE-158).
 */
const GUESS_TIMES_PROSE = 10;

/**
 * The CPU time of cutting the longest text, its first sixteenth and then
 * any others, in milliseconds, in each of three rounds. CPU time, not the
 * wall clock, which a busy machine stretches (USE-158).
 */
function cuttingRounds(text: string, ...others: string[]): number[][] {
  const sixteenth = text.slice(0, LONGEST_TEXT / 16);
  return cpuRounds([text, sixteenth, ...others].map((each) => () => toLexemes(each)));
}

/** The least of one work's measurements over the rounds. */
const least = (rounds: number[][], index: number) => Math.min(...rounds.map((round) => round[index]));

// Each measurement cuts its text again and again, for at least 50 ms of CPU
// time, and a test takes up to twelve; a busy machine stretched that past
// the five seconds a test then had. The time that matters is checked in CPU
// time; each test's own limit, which is wall-clock time, is set well beyond
// it.
describe("cutting the longest page text", () => {
  it("takes under 100 ms of CPU time for English prose, and time in step with its length", () => {
    expect(PROSE).toHaveLength(LONGEST_TEXT);
    expect(toLexemes(PROSE).size).toBeGreaterThan(1000);
    const rounds = cuttingRounds(PROSE);
    const whole = least(rounds, 0);
    expect(whole).toBeLessThan(100);
    expect(whole / least(rounds, 1)).toBeLessThan(SIXTEENFOLD_LIMIT);
  }, 60_000);

  // Text that makes the parser look ahead and back: hosts, numbers,
  // hyphens, tags, links and addresses that never finish. Postgres takes time
  // in the square of the length on "/.", "a-1-" and "a1@"; anything slower
  // than linear would show here, and a chain of guesses too deep for the
  // stack would throw. The whole is measured against its own sixteenth, in
  // the same run: 16 times as long is linear, 256 times the square. Linear
  // but slower is held to a ceiling, and to a multiple of prose.
  it.each(GUESS_UNITS)("takes time in step with its length for %s repeated, and not far more than prose", (unit) => {
    const rounds = cuttingRounds(fill(unit), PROSE);
    const whole = least(rounds, 0);
    expect(whole / least(rounds, 1)).toBeLessThan(SIXTEENFOLD_LIMIT);
    expect(whole).toBeLessThan(GUESS_CEILING_MS);
    // Against prose in the same round, and the round that was least.
    const timesProse = Math.min(...rounds.map(([unitMs, , proseMs]) => unitMs / proseMs));
    expect(timesProse).toBeLessThan(GUESS_TIMES_PROSE);
  }, 60_000);
});
