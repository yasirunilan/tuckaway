import { describe, expect, it } from "vitest";

import { main, makeReviewCode, REVIEW_CODE_DIGITS } from "./review-code-new.mjs";

// The owner's tool that makes the review code (USE-110). Every code here is
// made up at run time and never printed: the tool's output is caught. That
// the app starts with what it makes is tested beside the app's check
// (src/lib/auth/review-settings.test.ts).

function run(argv: string[] = []) {
  const out: string[] = [];
  const errors: string[] = [];
  const code = main(argv, { log: (line: string) => out.push(line), error: (line: string) => errors.push(line) });
  return { code, out, errors };
}

describe("pnpm review-code:new", () => {
  it("makes 24 digits", () => {
    expect(REVIEW_CODE_DIGITS).toBe(24);
    for (let i = 0; i < 50; i += 1) expect(makeReviewCode()).toMatch(/^[0-9]{24}$/);
  });

  it("makes a new code each time", () => {
    const codes = new Set(Array.from({ length: 200 }, () => makeReviewCode()));
    expect(codes.size).toBe(200);
  });

  // A broken generator could leave some digits out. 200 codes are 4,800
  // digits, about 480 of each: one missing altogether would be well past chance.
  it("uses every digit, at every place", () => {
    const codes = Array.from({ length: 200 }, () => makeReviewCode());
    expect(new Set(codes.join("")).size).toBe(10);
    for (const place of [0, 11, 23]) expect(new Set(codes.map((code) => code[place])).size).toBeGreaterThan(5);
  });

  it("prints the code once, alone on standard output, and what to do with it on standard error", () => {
    const { code, out, errors } = run();
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^[0-9]{24}$/);
    expect(errors.join("\n")).not.toContain(out[0]);
    expect(errors.join("\n")).toMatch(/password manager/);
    expect(errors.join("\n")).toMatch(/Never paste it into Linear, GitHub, a chat or an agent session\./);
  });

  it("takes no arguments, and makes nothing when given any", () => {
    const { code, out, errors } = run(["--out", "code.txt"]);
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(errors).toEqual(["Usage: pnpm review-code:new"]);
  });
});
