import { afterEach, beforeEach, vi } from "vitest";

// Runs one case of a test for every order in which the steps of what happens
// together can fall. For arriving.test.ts, keeping.test.ts and store.test.ts.

/** Says which of `among` goes next, from 0. */
export type Choose = (among: number) => number;

/** For the cases that run every order, up to 33,513 of them in one. That takes 5 seconds on a quiet laptop and several times as long on a busy one, too close to the 30 seconds that every unit test has. */
export const EVERY_ORDER = { timeout: 60_000 };

/** Ends with the case, also with one whose time is up before every order has run. */
export let over = new AbortController();
beforeEach(() => {
  over = new AbortController();
});
afterEach(() => {
  over.abort();
});

/**
 * Runs `once` for every order there is, and returns how many that was. After
 * the case is over nothing is chosen, so no step is taken: one that went on
 * after its time was up would move the clock of the case that runs next.
 */
export async function inEveryOrder(once: (choose: Choose) => Promise<void>): Promise<number> {
  const { signal } = over;
  // No time-out goes off between two steps. The worker's own, of 2 seconds, has a case of its own in arriving.test.ts.
  vi.stubGlobal("setTimeout", () => 0);
  const choices: { taken: number; among: number }[] = [];
  for (let orders = 1; ; orders += 1) {
    let at = 0;
    await once((among) => {
      signal.throwIfAborted();
      if (at === choices.length) choices.push({ taken: 0, among });
      if (choices[at].among !== among) throw new Error("the same choices didn't lead to the same steps");
      return choices[at++].taken;
    });
    while (choices.length > 0 && choices.at(-1)!.taken === choices.at(-1)!.among - 1) choices.pop();
    if (choices.length === 0) return orders;
    choices.at(-1)!.taken += 1;
  }
}
