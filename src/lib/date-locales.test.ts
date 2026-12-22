import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { defaultLocale } from "../../tests/default-locale";
import { shortDay } from "./export/copy";
import { savedAt } from "./items/detail-view";
import { relativeTime } from "./items/time";
import { clockTime, dayAndMonth } from "./limits/browser-clock";

// Every date and time the app shows reads the same whatever the machine's own
// locale is: the owner's Mac (en_NZ), a CI runner (C.UTF-8, which Node reads
// as en-US) or the live server (USE-197). So each one names its locale and
// takes its month from the app's own list. The one exception is the
// browser's own clock style for the times when something starts again, which
// DESIGN asks for, which only src/lib/limits/browser-clock.ts writes, and
// which is drawn in the browser only (docs/ARCHITECTURE.md, "Dates and
// times"). The check reads the code, so it covers screens no test draws.

const root = fileURLToPath(new URL("../..", import.meta.url));
const BROWSER_CLOCK = "src/lib/limits/browser-clock.ts";

/** Every source file under src/, by its name from the repository's root, tests left out. */
function sources(): string[] {
  return readdirSync(join(root, "src"), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length));
}

/** A file's code without its comment lines. */
function codeOf(name: string): string {
  return readFileSync(join(root, name), "utf8")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}

// A call that formats a date or a time. `toLocaleString` formats numbers too;
// it is held to the same rule, as the code alone can't tell which it is given.
const FORMATS = /\b(Intl\.DateTimeFormat|Intl\.RelativeTimeFormat|toLocaleDateString|toLocaleTimeString|toLocaleString)\s*\(/g;
// A first argument that is a locale written out, such as "en-GB".
const NAMED = /^\s*(["'])[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*\1/;

/** Each call in `code` that leaves the locale to the machine, with the start of its arguments. */
function unnamed(code: string): string[] {
  return [...code.matchAll(FORMATS)]
    .map((call) => ({ call, rest: code.slice(call.index + call[0].length) }))
    .filter(({ rest }) => !NAMED.test(rest))
    .map(({ call, rest }) => `${call[1]}(${rest.slice(0, 30)}`);
}

describe("the check for a date formatted in the machine's locale", () => {
  it("finds each way of leaving the locale to the machine", () => {
    for (const code of [
      "date.toLocaleDateString()",
      "date.toLocaleTimeString([], { hour: '2-digit' })",
      "date.toLocaleString(undefined, { month: 'short' })",
      "count.toLocaleString()",
      "new Intl.DateTimeFormat().format(date)",
      "new Intl.DateTimeFormat(undefined, { day: 'numeric' })",
      "Intl.DateTimeFormat(navigator.language, { day: 'numeric' })",
      "new Intl.DateTimeFormat(\n  locale,\n  { day: 'numeric' })",
      "new Intl.RelativeTimeFormat().format(-1, 'day')",
    ]) {
      expect(unnamed(code), code).toHaveLength(1);
    }
  });

  it("lets a locale written out pass", () => {
    for (const code of [
      'new Intl.DateTimeFormat("en-GB", { day: "numeric" })',
      "new Intl.DateTimeFormat('en-CA', { year: 'numeric' })",
      'new Intl.DateTimeFormat(\n  "en-GB",\n  { hour: "2-digit" })',
      'count.toLocaleString("en-GB")',
      'new Intl.RelativeTimeFormat("en")',
    ]) {
      expect(unnamed(code), code).toEqual([]);
    }
  });
});

describe("dates and times in the app", () => {
  const files = sources();

  it("are found by this check", () => {
    expect(files).toEqual(
      expect.arrayContaining(["src/lib/items/time.ts", "src/lib/items/detail-view.ts", "src/lib/limits/limits.ts", "src/lib/budget/notice.ts", "src/lib/export/copy.ts", BROWSER_CLOCK]),
    );
    // The calls that do name their locale are found too, so the check can't pass on nothing.
    expect(files.flatMap((name) => [...codeOf(name).matchAll(FORMATS)]).length).toBeGreaterThanOrEqual(20);
  });

  it("each name their locale, but for the browser's own clock style", () => {
    for (const name of files) {
      if (name === BROWSER_CLOCK) continue;
      expect(unnamed(codeOf(name)), name).toEqual([]);
    }
  });

  it("leave only two things to the browser's language: a clock time, and a day and month", () => {
    expect(unnamed(codeOf(BROWSER_CLOCK))).toHaveLength(2);
  });
});

const SEPTEMBER = Date.parse("2026-09-04T16:05:00Z");
const DECEMBER = Date.parse("2026-12-21T12:00:00Z");

describe.each(["en-US", "en-NZ", "ar-EG"])("on a machine whose locale is %s", (locale) => {
  defaultLocale(locale);

  it("is that machine: a date left to it is written its way", () => {
    expect(new Intl.DateTimeFormat(undefined, { month: "long", timeZone: "UTC" }).format(SEPTEMBER)).toBe(
      new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(SEPTEMBER),
    );
  });

  it("writes the app's own dates as DESIGN does, whatever its locale", () => {
    expect(savedAt("2026-09-04T16:05:00Z", "UTC")).toEqual({ date: "4 Sep 2026", time: "16:05" });
    expect(relativeTime("2026-09-04T16:05:00Z", DECEMBER, "UTC")).toBe("4 Sep");
    expect(relativeTime("2025-09-04T16:05:00Z", DECEMBER, "UTC")).toBe("4 Sep 2025");
    expect(shortDay("2026-09-04", "2026-12-21")).toBe("4 Sep");
    expect(shortDay("2025-09-04", "2026-12-21")).toBe("4 Sep 2025");
  });

  it("writes the browser's own clock style in its language, as a browser's language would", () => {
    expect(clockTime(SEPTEMBER, { timeZone: "UTC" })).toBe(new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(SEPTEMBER));
    expect(dayAndMonth(SEPTEMBER, { timeZone: "UTC" })).toBe(new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: "UTC" }).format(SEPTEMBER));
  });
});
