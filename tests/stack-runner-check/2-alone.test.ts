import { writeFileSync } from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

// Runs alone, after the file that stops: skipped whole while a stop is
// recorded, its blocks and its own hooks too.

beforeAll(() => {
  writeFileSync(path.join(process.env.STACK_RUNNER_CHECK!, "own-hook-ran 2-alone.test.ts"), "");
});

it("a test at the top", () => {
  expect(true).toBe(true);
});

describe("a block", () => {
  it("a test in it", () => {
    expect(true).toBe(true);
  });

  describe("a block in it", () => {
    it("a test in that", () => {
      expect(true).toBe(true);
    });
  });
});
