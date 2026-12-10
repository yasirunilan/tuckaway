import { describe, expect, it } from "vitest";

import { A, FILE, REFUSED_PATHS } from "../../tests/storage-path-cases";
import { isInOwnFolder, isOwnImagePath } from "./storage-path";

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
