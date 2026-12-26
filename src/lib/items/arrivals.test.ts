import { describe, expect, it } from "vitest";

import { arrivalsOf, sameIds } from "./arrivals";

const ids = (set: ReadonlySet<string>) => [...set];

describe("the rows that have just arrived at the top of home", () => {
  it("are the rows above every row drawn before: a save, or newer rows from the first page read again", () => {
    expect(ids(arrivalsOf(["b", "c"], ["a", "b", "c"]))).toEqual(["a"]);
    expect(ids(arrivalsOf(["c", "d"], ["a", "b", "c", "d"]))).toEqual(["a", "b"]);
  });

  it("are none when a page from Show more comes in below the rows drawn before", () => {
    expect(ids(arrivalsOf(["a", "b"], ["a", "b", "c", "d"]))).toEqual([]);
  });

  it("are none when rows only go, as for a deletion, or stay as they were", () => {
    expect(ids(arrivalsOf(["a", "b", "c"], ["a", "c"]))).toEqual([]);
    expect(ids(arrivalsOf(["a", "b"], ["a", "b"]))).toEqual([]);
  });

  it("count only what is above the first row kept, when the top row went and a new one came", () => {
    // "a" was deleted elsewhere and "n" saved: the first page read again has "n" where "a" was.
    expect(ids(arrivalsOf(["a", "b", "c"], ["n", "b", "c"]))).toEqual(["n"]);
  });

  it("are every row when none drawn before is drawn now: the first save into an empty home", () => {
    expect(ids(arrivalsOf([], ["a"]))).toEqual(["a"]);
    expect(ids(arrivalsOf(["x"], ["a", "b"]))).toEqual(["a", "b"]);
  });
});

describe("sameIds", () => {
  it("is true only for the same ids in the same order", () => {
    expect(sameIds(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameIds(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameIds(["a"], ["a", "b"])).toBe(false);
    expect(sameIds([], [])).toBe(true);
  });
});
