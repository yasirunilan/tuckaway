// Paths that are not a file in user A's own folder, however they are
// spelled. Used by the test of the rule itself (`src/lib/storage-path.ts`),
// by the tests of each caller that reaches storage with the service key, so
// that a caller cannot quietly apply a weaker rule of its own, and by the
// test of the database check on items.file_path (`tests/db/file-path.test.ts`).

export const A = "11111111-1111-4111-8111-111111111111";
export const B = "22222222-2222-4222-8222-222222222222";
export const FILE = "33333333-3333-4333-8333-333333333333.png";

export const REFUSED_PATHS: [name: string, path: string][] = [
  ["another user's folder", `${B}/${FILE}`],
  ["a folder that only starts with the user's id", `${A}x/${FILE}`],
  ["the user's id as a later part", `${B}/${A}/${FILE}`],
  ["a climb out of the folder", `${A}/../${B}/${FILE}`],
  ["a climb written with a dot", `${A}/./../${B}/${FILE}`],
  ["a climb written with a percent escape", `${A}/%2e%2e/${B}/${FILE}`],
  // Until USE-30 the database check on items.file_path let the next five
  // through (it looked only for a literal ".."). A URL parser turns the
  // first, fourth and fifth into "..": it reads %2e as a dot in either case
  // and drops tabs and line breaks. The other two reach the server still
  // escaped, where a decoding step could do the same.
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
];

/** An app-made small copy's name for the item in FILE (USE-115). */
export const SMALL = FILE.replace(".png", ".small.webp");

// Small copies' names that are not one the app makes in user A's own folder
// (USE-115), beside every spelling REFUSED_PATHS already holds. Used by the
// test of the rule itself and by the image-read module's.
export const REFUSED_SMALL_PATHS: [name: string, path: string][] = [
  ["an id in capitals", `${A}/3F2B8C1E-5D4A-4B6F-9A7E-0C1D2E3F4A5B.small.webp`],
  ["an extension in capitals", `${A}/${FILE.replace(".png", ".small.WEBP")}`],
  ["a small PNG, which the browser never draws", `${A}/${FILE.replace(".png", ".small.png")}`],
  ["a small copy in a subfolder: three parts", `${A}/sub/${SMALL}`],
  ["another user's folder", `${B}/${SMALL}`],
  ["a climb out of the folder", `${A}/../${B}/${SMALL}`],
  ["a percent escape", `${A}/${SMALL.replace(".small", "%2esmall")}`],
  ["the original's name", `${A}/${FILE}`],
  ["two small parts", `${A}/${FILE.replace(".png", ".small.small.webp")}`],
  ["no extension after small", `${A}/${FILE.replace(".png", ".small")}`],
  ["a page", `${A}/${FILE.replace(".png", ".small.html")}`],
];
