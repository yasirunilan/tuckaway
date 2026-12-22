// Which unit and page tests run again far from UTC, and where (USE-231).
// vitest.config.mts builds a project for each zone and each of the two, and
// tests/far-zones.test.ts holds the rule to what it says.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The zones that the tests which draw or check a date run in again, besides
 * the machine's own. A test that expects the day an instant falls on in UTC
 * fails in one of the two: at UTC−12 an instant before 12:00 UTC falls on the
 * day before, and at UTC+14 one from 10:00 UTC falls on the day after.
 * ("Etc/GMT+12" is UTC−12: the Etc names count the other way.)
 */
export const FAR_ZONES = [
  { name: "utc-12", timeZone: "Etc/GMT+12", offsetMinutes: -12 * 60 },
  { name: "utc+14", timeZone: "Pacific/Kiritimati", offsetMinutes: 14 * 60 },
];

/** The app's own date and time helpers (docs/ARCHITECTURE.md, "Dates and times"). */
export const TIME_HELPERS = ["clockTime", "dayAndMonth", "localTime", "localDateTime", "untilText", "relativeTime", "savedAt", "shortDay", "shortDate"];

/**
 * Code that draws or checks a date: `Date`, `Intl`, `toLocale…`,
 * `getTimezoneOffset`, a call to one of the app's time helpers, or an
 * instant written out, so that a test which only hands one to the code it
 * tests is picked too: an ISO date or date-time ("2027-01-24",
 * "2027-01-24T00:00…"), or 13 digits of milliseconds since 1970, the years
 * 2001 to 2286 (`1800446400000`, or `1_800_446_400_000`).
 */
export const DATE_CODE = new RegExp(
  [
    String.raw`\b(?:Date|Intl|getTimezoneOffset)\b`,
    String.raw`\btoLocale\w*`,
    String.raw`\b(?:${TIME_HELPERS.join("|")})\(`,
    String.raw`\b\d{4}-\d\d-\d\d(?:T\d\d:\d\d|\b)`,
    String.raw`\b[1-9](?:_?\d){12}\b`,
  ].join("|"),
);

/**
 * The module a test file tests: the file of the same name next to it, `x.ts`
 * or `x.tsx` for `x.test.ts` or `x.page.test.ts`.
 * @param {string} root
 * @param {string} testFile
 * @returns {string | null}
 */
export function testedModule(root, testFile) {
  const stem = testFile.replace(/(?:\.page)?\.test\.ts$/, "");
  for (const extension of [".ts", ".tsx", ".mts", ".mjs"]) {
    if (existsSync(path.join(root, stem + extension))) return stem + extension;
  }
  return null;
}

/**
 * Whether a test file draws or checks a date, in its own code or in the module it tests.
 * @param {string} root
 * @param {string} testFile
 * @returns {boolean}
 */
export function drawsDates(root, testFile) {
  const tested = testedModule(root, testFile);
  return [testFile, tested].some((file) => file !== null && DATE_CODE.test(readFileSync(path.join(root, file), "utf8")));
}

/**
 * A glob of the kinds vitest.config.mts uses, made of `**`, `*` and plain
 * text, as a regular expression over paths with "/".
 * @param {string} glob
 * @returns {RegExp}
 */
export function globPattern(glob) {
  let source = "";
  for (let index = 0; index < glob.length; index++) {
    if (glob.startsWith("**/", index)) {
      source += "(?:[^/]+/)*";
      index += 2;
    } else if (glob.startsWith("/**", index) && index + 3 === glob.length) {
      source += "/.*";
      index += 2;
    } else if (glob[index] === "*") {
      source += "[^/]*";
    } else {
      source += glob[index].replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

/**
 * The files a project's `include` and `exclude` pick, as paths from `root` with "/".
 * @param {string} root
 * @param {{ include: readonly string[]; exclude?: readonly string[] }} project
 * @returns {string[]}
 */
export function projectFiles(root, project) {
  const include = project.include.map(globPattern);
  const exclude = (project.exclude ?? []).map(globPattern);
  // Only the folders the include globs name before their first "*" are read.
  const folders = new Set(project.include.map((glob) => glob.slice(0, glob.indexOf("*")).replace(/\/$/, "")));
  const files = new Set();
  for (const folder of folders) {
    if (!existsSync(path.join(root, folder))) continue;
    for (const entry of readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })) {
      const file = path.posix.join(folder, entry.split(path.sep).join("/"));
      if (include.some((pattern) => pattern.test(file)) && !exclude.some((pattern) => pattern.test(file))) files.add(file);
    }
  }
  return [...files].sort();
}

/**
 * The test files of a project that draw or check a date: the ones run again in each far zone.
 * @param {string} root
 * @param {{ include: readonly string[]; exclude?: readonly string[] }} project
 * @returns {string[]}
 */
export function farZoneTests(root, project) {
  return projectFiles(root, project).filter((file) => drawsDates(root, file));
}

/**
 * A path as a glob that matches only itself: the app's folders hold "(", ")", "[" and "]".
 * @param {string} file
 */
export const literalGlob = (file) => file.replace(/[()[\]{}*?!+@]/g, "\\$&");
