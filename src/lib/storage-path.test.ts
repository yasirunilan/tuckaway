import { describe, expect, it } from "vitest";

import { A, FILE, REFUSED_PATHS } from "../../tests/storage-path-cases";
import { isInOwnFolder } from "./storage-path";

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
