import { expect, it } from "vitest";

// Runs alone, first. It stops while other accounts have work (stack-lock.ts).

it("runs once other accounts' work is gone", () => {
  expect(true).toBe(true);
});
