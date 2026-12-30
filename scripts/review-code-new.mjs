// Makes the review code (USE-110, README "Google Play's review sign-in"). An
// owner's tool, run by hand on the owner's own computer. Never imported by the
// app, which only compares the code with what a reviewer types
// (src/lib/auth/review-code.ts).
//
//   pnpm review-code:new
//     Prints a new review code once: 24 digits, each drawn from Node's
//     cryptographic random number generator, about 80 bits in all. Nothing is
//     written to a file and nothing is kept. The code is the only thing on
//     standard output; what to do with it goes to standard error, so the code
//     can be copied whole.
//
// The app starts only with a code of exactly this shape
// (src/lib/auth/review-settings.ts). Digits only, because the code box on the
// sign-in page opens a number keyboard.

import { randomInt } from "node:crypto";
import { pathToFileURL } from "node:url";

export const REVIEW_CODE_DIGITS = 24;

const USAGE = "Usage: pnpm review-code:new";
const NEXT_STEPS = [
  "That is a new review code. It is shown once and kept nowhere.",
  "Put it in your password manager now, then follow the README, \"Google Play's review sign-in\":",
  "it goes on Vercel (Production, type Secret) and in Play Console as the password, and nowhere else.",
  "Never paste it into Linear, GitHub, a chat or an agent session.",
];

/** A new review code: 24 digits, each from 0 to 9 with the same chance. */
export function makeReviewCode() {
  let code = "";
  for (let digit = 0; digit < REVIEW_CODE_DIGITS; digit += 1) code += String(randomInt(10));
  return code;
}

/**
 * Returns the exit code.
 * @param {string[]} [argv]
 * @param {{ log?: (line: string) => void, error?: (line: string) => void }} [options]
 */
export function main(argv = process.argv.slice(2), { log = console.log, error = console.error } = {}) {
  if (argv.length > 0) {
    error(USAGE);
    return 1;
  }
  log(makeReviewCode());
  for (const line of NEXT_STEPS) error(line);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
