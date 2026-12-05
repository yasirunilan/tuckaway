import { describe, expect, it } from "vitest";

import { askForList, runHomeAction, setHomeAction, takeListWanted } from "./home-action";

describe("what the wordmark does", () => {
  it("runs the action home registered, and nothing once it is taken back", () => {
    let ran = 0;
    const takeBack = setHomeAction(() => (ran += 1));
    expect(runHomeAction()).toBe(true);
    expect(ran).toBe(1);
    takeBack();
    expect(runHomeAction()).toBe(false);
    expect(ran).toBe(1);
  });

  it("remembers once that home was asked for from another page", () => {
    expect(takeListWanted()).toBe(false);
    askForList();
    expect(takeListWanted()).toBe(true);
    // Taken: coming back to a search later, by Back, keeps that search.
    expect(takeListWanted()).toBe(false);
  });
});
