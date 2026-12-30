import { describe, expect, it } from "vitest";

import { sameFields } from "./same-fields";

describe("sameFields", () => {
  const inner = { a: 1 };
  it.each([
    ["the same text", "a", "a", true],
    ["two texts", "a", "b", false],
    ["null and null", null, null, true],
    ["null and an object", null, {}, false],
    ["an object and a text", { a: 1 }, "a", false],
    ["two objects with the same fields", { a: 1, b: inner }, { b: inner, a: 1 }, true],
    ["a field that differs", { a: 1 }, { a: 2 }, false],
    ["a field more", { a: 1 }, { a: 1, b: 2 }, false],
    ["a field fewer", { a: 1, b: 2 }, { a: 1 }, false],
    ["another field, undefined in both", { a: undefined }, { b: undefined }, false],
    // Only one level deep: an object inside is the same only when it is the same one.
    ["equal objects inside", { b: { a: 1 } }, { b: { a: 1 } }, false],
  ])("%s", (_name, a, b, same) => {
    expect(sameFields(a, b)).toBe(same);
    expect(sameFields(b, a)).toBe(same);
  });
});
