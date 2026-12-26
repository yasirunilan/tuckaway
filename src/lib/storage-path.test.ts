import { describe, expect, it } from "vitest";

import { A, B, FILE, REFUSED_PATHS, REFUSED_SMALL_PATHS, SMALL } from "../../tests/storage-path-cases";
import { isInOwnFolder, isOwnImagePath, isOwnSmallImagePath, smallImageExtensionOf, smallImagePath } from "./storage-path";

describe("isInOwnFolder", () => {
  it("accepts a file in the user's own folder", () => {
    expect(isInOwnFolder(A, `${A}/${FILE}`)).toBe(true);
    expect(isInOwnFolder(A, `${A}/sub/${FILE}`)).toBe(true);
  });

  it.each(REFUSED_PATHS)("refuses %s", (_name, path) => {
    expect(isInOwnFolder(A, path)).toBe(false);
  });

  it("has all 23 spellings to refuse, so an emptied list cannot pass", () => {
    expect(REFUSED_PATHS).toHaveLength(23);
  });

  it("refuses everything for an empty user id", () => {
    expect(isInOwnFolder("", `/${FILE}`)).toBe(false);
    expect(isInOwnFolder("", FILE)).toBe(false);
  });
});

describe("isOwnImagePath (USE-130)", () => {
  it.each(["jpg", "png", "webp"])("accepts an app-made .%s picture directly in the user's own folder", (extension) => {
    expect(isOwnImagePath(A, `${A}/${FILE.replace(".png", `.${extension}`)}`)).toBe(true);
  });

  // The folder rule first: every spelling it refuses is refused here too.
  it.each(REFUSED_PATHS)("refuses %s", (_name, path) => {
    expect(isOwnImagePath(A, path)).toBe(false);
  });

  it.each([
    ["a subfolder", `${A}/sub/${FILE}`],
    ["a name that is not an id", `${A}/photo.png`],
    ["an id in capitals", `${A}/3F2B8C1E-5D4A-4B6F-9A7E-0C1D2E3F4A5B.png`],
    ["another type", `${A}/${FILE.replace(".png", ".gif")}`],
    ["a page", `${A}/${FILE.replace(".png", ".html")}`],
    ["a second extension", `${A}/${FILE}.html`],
    ["no extension", `${A}/${FILE.replace(".png", "")}`],
    ["the folder alone", `${A}/`],
  ])("refuses %s", (_name, path) => {
    expect(isOwnImagePath(A, path)).toBe(false);
  });
});

describe("small copies' paths (USE-115)", () => {
  const ITEM = FILE.replace(".png", "");

  it.each(["jpg", "webp"] as const)("names the .small.%s copy beside the item's original, and accepts it", (extension) => {
    const path = smallImagePath(A, ITEM, extension);
    expect(path).toBe(`${A}/${ITEM}.small.${extension}`);
    expect(isOwnSmallImagePath(A, path)).toBe(true);
    expect(isOwnSmallImagePath(A, `${A}/${SMALL}`)).toBe(true);
  });

  // The folder rule first: every spelling it refuses is refused here too.
  it.each(REFUSED_PATHS)("refuses %s", (_name, path) => {
    expect(isOwnSmallImagePath(A, path)).toBe(false);
  });

  it.each(REFUSED_SMALL_PATHS)("refuses %s", (_name, path) => {
    expect(isOwnSmallImagePath(A, path)).toBe(false);
  });

  it("has every spelling to refuse, so an emptied list cannot pass", () => {
    expect(REFUSED_SMALL_PATHS).toHaveLength(11);
  });

  it("keeps the two names apart: a small copy is never an original's path, nor the other way round", () => {
    expect(isOwnImagePath(A, smallImagePath(A, ITEM, "webp"))).toBe(false);
    expect(isOwnImagePath(A, smallImagePath(A, ITEM, "jpg"))).toBe(false);
    expect(isOwnSmallImagePath(A, `${A}/${FILE}`)).toBe(false);
  });
});

describe("smallImageExtensionOf (USE-115)", () => {
  const ITEM = FILE.replace(".png", "");
  const OTHER_ITEM = "44444444-4444-4444-8444-444444444444";

  it.each(["jpg", "webp"] as const)("gives %s for the item's own .small name", (extension) => {
    expect(smallImageExtensionOf(A, ITEM, smallImagePath(A, ITEM, extension))).toBe(extension);
  });

  it.each([
    ["no path", null],
    ["another item's small copy", smallImagePath(A, OTHER_ITEM, "webp")],
    ["the item's small copy in another folder", smallImagePath(B, ITEM, "webp")],
    ["the item's original", `${A}/${FILE}`],
    ["a small PNG", `${A}/${ITEM}.small.png`],
  ])("gives null for %s", (_name, path) => {
    expect(smallImageExtensionOf(A, ITEM, path)).toBeNull();
  });
});
