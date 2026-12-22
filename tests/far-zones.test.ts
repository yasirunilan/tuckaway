// The far-zone runs (USE-231): the unit and page tests that draw or check a
// date run again at UTC−12 and UTC+14, and `pnpm test` runs them, so a date
// test that passes only in UTC fails `pnpm check`. tests/far-zones.mjs holds
// the rule. This file draws dates too, so it runs in both zones as well, and
// checks there that the zone took.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import config from "../vitest.config.mjs";
import { DATE_CODE, drawsDates, FAR_ZONES, farZoneTests, globPattern, projectFiles, testedModule, TIME_HELPERS } from "./far-zones.mjs";

type Project = { name: string; include: string[]; exclude?: string[]; env?: Record<string, string> };

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const projects = (config.test?.projects ?? []) as { test?: Project }[];
const project = (name: string): Project => {
  const found = projects.find((entry) => entry.test?.name === name)?.test;
  if (!found) throw new Error(`no project named ${name}`);
  return found;
};
const unescaped = (glob: string) => glob.replace(/\\(.)/g, "$1");

describe("the rule that picks the tests run far from UTC", () => {
  it.each([
    ["new Date", "const day = new Date(instant).getDate();"],
    ["Date.parse", "const at = Date.parse(iso);"],
    ["Date.now", "const now = Date.now();"],
    ["Date.UTC", "const start = Date.UTC(2026, 0, 1);"],
    ["Intl", 'const format = new Intl.DateTimeFormat("en-GB", { day: "numeric" });'],
    ["toLocaleDateString", 'date.toLocaleDateString("en-GB")'],
    ["toLocaleTimeString", "date.toLocaleTimeString()"],
    ["toLocaleString", 'count.toLocaleString("en-GB")'],
    ["getTimezoneOffset", "date.getTimezoneOffset()"],
    ...TIME_HELPERS.map((name) => [`${name}()`, `const words = ${name}(instant);`]),
    ["an ISO date-time", 'resetsAt: "2027-01-24T00:00:00.000Z"'],
    ["an ISO date", 'day: "2026-12-06",'],
    ["milliseconds since 1970", "now: 1800446400000,"],
    ["milliseconds since 1970, with separators", "now: 1_800_446_400_000,"],
    ["milliseconds since 1970, after 2033", "now: 2208988800000,"],
  ])("picks code that uses %s", (_what, code) => {
    expect(DATE_CODE.test(code)).toBe(true);
  });

  it.each([
    ["no date", "expect(total).toBe(3);"],
    ["a name that only holds the word", "validateDates(rows); const updatedAt = row.updated;"],
    ["a helper's name as a field, not a call", "const record = { savedAt: 0, shortDate: null };"],
    ["a count with separators", "usedBytes: 302_000_000, budgetBytes: 300_000_000,"],
    ["a number of 12 or 14 digits", "const id = 180044640000; const big = 18004464000000;"],
    ["a UUID", 'id: "00000000-0000-4000-8000-000000000000"'],
    ["a version with dots", 'version: "2026.12.06"'],
  ])("leaves out %s", (_what, code) => {
    expect(DATE_CODE.test(code)).toBe(false);
  });

  it("names time helpers that the app still has", () => {
    const sources = projectFiles(root, { include: ["src/**/*.ts", "src/**/*.tsx"], exclude: ["src/**/*.test.ts"] }).map(read).join("\n");
    for (const name of TIME_HELPERS) expect(sources, name).toMatch(new RegExp(String.raw`\bfunction ${name}\(|\b(?:const|let) ${name} = `));
  });

  it("takes the module a test file tests to be the one of the same name next to it", () => {
    expect(testedModule(root, "src/lib/limits/browser-clock.test.ts")).toBe("src/lib/limits/browser-clock.ts");
    expect(testedModule(root, "src/app/(app)/share/share-screen.page.test.ts")).toBe("src/app/(app)/share/share-screen.tsx");
    expect(testedModule(root, "src/app/(app)/import/none-saved.test.ts")).toBeNull();
  });

  it("picks a test whose module draws dates though the test itself names none", () => {
    const file = "src/app/(app)/add-control.test.ts";
    expect(DATE_CODE.test(read(file))).toBe(false);
    expect(DATE_CODE.test(read("src/app/(app)/add-control.tsx"))).toBe(true);
    expect(drawsDates(root, file)).toBe(true);
  });

  it("reads the project globs as vitest does, (app) and [id] folders included", () => {
    expect(globPattern("src/**/*.test.ts").test("src/app/(app)/items/[id]/view.test.ts")).toBe(true);
    expect(globPattern("src/**/*.test.ts").test("src/view.test.ts")).toBe(true);
    expect(globPattern("android/*.test.ts").test("android/manifest.test.ts")).toBe(true);
    expect(globPattern("android/*.test.ts").test("android/app/manifest.test.ts")).toBe(false);
    expect(globPattern("**/node_modules/**").test("src/node_modules/x/y.test.ts")).toBe(true);
    expect(globPattern("src/**/*.page.test.ts").test("src/app/home.test.ts")).toBe(false);
  });
});

describe("the far-zone runs", () => {
  for (const kind of ["unit", "page"]) {
    for (const zone of FAR_ZONES) {
      it(`${kind}-${zone.name} runs every ${kind} test file that draws or checks a date, at ${zone.timeZone}`, () => {
        const base = project(kind);
        const far = project(`${kind}-${zone.name}`);
        expect(far.env).toEqual({ TZ: zone.timeZone });
        // Found here by the rule over the base project's files, not read from the config.
        const picked = projectFiles(root, base).filter((file) => drawsDates(root, file));
        const included = far.include.map(unescaped);
        for (const file of picked) expect(included, file).toContain(file);
        const all = projectFiles(root, base);
        for (const file of included) expect(all, file).toContain(file);
        // The rest of the set-up is the base project's own.
        const setUp = (entry: Project) => Object.fromEntries(Object.entries(entry).filter(([key]) => !["name", "include", "env"].includes(key)));
        expect(setUp(far)).toEqual(setUp(base));
      });
    }
  }

  it("are UTC−12 and UTC+14, as far from UTC as zones go on each side, by their names as well", () => {
    expect(FAR_ZONES.map((zone) => zone.offsetMinutes)).toEqual([-12 * 60, 14 * 60]);
    // What the zone's name means wherever this runs, in January and in July.
    const named = (timeZone: string, at: number) =>
      new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(at).find((part) => part.type === "timeZoneName")?.value;
    for (const zone of FAR_ZONES) {
      const gmt = `GMT${zone.offsetMinutes < 0 ? "-" : "+"}${String(Math.abs(zone.offsetMinutes) / 60).padStart(2, "0")}:00`;
      for (const at of [Date.UTC(2026, 0, 1), Date.UTC(2026, 6, 1)]) expect(named(zone.timeZone, at), zone.timeZone).toBe(gmt);
    }
  });

  it("picks the four files whose nine tests passed only near UTC before USE-231", () => {
    const unit = farZoneTests(root, project("unit"));
    for (const file of ["src/app/(app)/allowance-notice.test.ts", "src/app/(app)/import/none-saved.test.ts", "src/app/(app)/import/uncounted.test.ts"]) {
      expect(unit).toContain(file);
    }
    expect(farZoneTests(root, project("page"))).toContain("src/app/(app)/share/share-screen.page.test.ts");
  });

  it("are run by `pnpm test`, and so by `pnpm check` and CI", () => {
    const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
    const words = scripts.test.split(/\s+/);
    const named = words.filter((_word, index) => words[index - 1] === "--project");
    for (const name of ["unit", "page", ...FAR_ZONES.flatMap((zone) => [`unit-${zone.name}`, `page-${zone.name}`])]) expect(named).toContain(name);
    expect(scripts.check).toMatch(/\bpnpm test$/);
  });

  it("run in the zone their project names, for Date and for Intl", ({ task }) => {
    const zone = FAR_ZONES.find((far) => task.file.projectName === `unit-${far.name}`);
    if (task.file.projectName === "unit") {
      expect(zone).toBeUndefined();
      return;
    }
    expect(zone, task.file.projectName).toBeDefined();
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone!.timeZone);
    expect(-new Date(Date.UTC(2026, 6, 1)).getTimezoneOffset()).toBe(zone!.offsetMinutes);
    expect(-new Date(Date.UTC(2026, 0, 1)).getTimezoneOffset()).toBe(zone!.offsetMinutes);
  });
});
