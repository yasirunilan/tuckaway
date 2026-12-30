import { beforeEach, describe, expect, it, vi } from "vitest";

// What waits for the sign-in page to clear this device (USE-389, USE-403).
// Each test has a document of its own.

let settle: typeof import("./sign-in-settle");

beforeEach(async () => {
  vi.resetModules();
  settle = await import("./sign-in-settle");
});

/** Whether a wait is over by now, with everything that was ready to run done. */
async function isOver(wait: Promise<void>): Promise<boolean> {
  let over = false;
  void wait.then(() => (over = true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return over;
}

describe("what waits until this device is cleared", () => {
  it("waits for the page to look for a sign-out first, and no longer when it finds none", async () => {
    const wait = settle.whenCleared();
    expect(await isOver(wait)).toBe(false);
    settle.nothingToClear();
    expect(await isOver(wait)).toBe(true);
    expect(await isOver(settle.whenCleared())).toBe(true);
  });

  it("waits for the clearing, whether it asked before it started or during it", async () => {
    const before = settle.whenCleared();
    let finish = () => {};
    settle.clearThisDevice(() => new Promise((resolve) => (finish = resolve)));
    const during = settle.whenCleared();
    expect(await isOver(before)).toBe(false);
    expect(await isOver(during)).toBe(false);
    finish();
    expect(await isOver(before)).toBe(true);
    expect(await isOver(during)).toBe(true);
  });
});
