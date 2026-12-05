import { describe, expect, it } from "vitest";

import { isInOwnFolder } from "./file-path";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const FILE = "33333333-3333-4333-8333-333333333333.png";

describe("isInOwnFolder", () => {
  it("accepts a file in the user's own folder", () => {
    expect(isInOwnFolder(A, `${A}/${FILE}`)).toBe(true);
    expect(isInOwnFolder(A, `${A}/sub/${FILE}`)).toBe(true);
  });

  it.each([
    ["another user's folder", `${B}/${FILE}`],
    ["a folder that only starts with the user's id", `${A}x/${FILE}`],
    ["the user's id as a later part", `${B}/${A}/${FILE}`],
    ["a climb out of the folder", `${A}/../${B}/${FILE}`],
    ["a climb written with a dot", `${A}/./../${B}/${FILE}`],
    ["a climb written with a percent escape", `${A}/%2e%2e/${B}/${FILE}`],
    // The database check on items.file_path lets the next five through (it
    // looks only for a literal ".."), and a signed-in user can insert such a
    // row through the database API. A URL parser turns the first, fourth and
    // fifth into "..": it reads %2e as a dot in either case and drops tabs
    // and line breaks. The other two reach the server still escaped, where a
    // decoding step could do the same. This function is therefore the only
    // thing between them and storage.
    ["a climb with one dot escaped", `${A}/.%2E/${B}/${FILE}`],
    ["a climb escaped in upper case, slash included", `${A}/%2E%2E%2F${B}/${FILE}`],
    ["a climb escaped twice", `${A}/%252e%252e/${B}/${FILE}`],
    ["a climb with a tab between the dots", `${A}/.\t./${B}/${FILE}`],
    ["a climb with a carriage return between the dots", `${A}/.\r./${B}/${FILE}`],
    ["a climb written with a backslash", `${A}\\..\\${B}\\${FILE}`],
    ["an empty part", `${A}//${B}/${FILE}`],
    ["a leading slash", `/${A}/${FILE}`],
    ["the folder itself", A],
    ["the folder with nothing in it", `${A}/`],
    ["a query", `${A}/${FILE}?download=1`],
    ["a fragment", `${A}/${FILE}#x`],
    ["a line break", `${A}/${FILE}\n${B}/${FILE}`],
    ["a NUL", `${A}/${FILE}\0`],
    ["upper case, which is not the id the database holds", `${A.toUpperCase().replace(/1/g, "A")}/${FILE}`],
    ["a path longer than the database allows", `${A}/${"a".repeat(600)}.png`],
    ["an empty path", ""],
  ])("refuses %s", (_name, path) => {
    expect(isInOwnFolder(A, path)).toBe(false);
  });

  it("refuses everything for an empty user id", () => {
    expect(isInOwnFolder("", `/${FILE}`)).toBe(false);
    expect(isInOwnFolder("", FILE)).toBe(false);
  });
});
