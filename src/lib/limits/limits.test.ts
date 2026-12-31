import { describe, expect, it } from "vitest";

import { importCapOf, importDay, importFit, isLimitRefusal, localDateTime, localTime, nextUtcMidnight, parseLimitRefusal, planStop, secondsUntil, type MyLimits } from "./limits";
import { parseMyLimits } from "./my-limits";

const ROW = { items: 312, items_max: 500, items_today: 12, items_per_day: 50, files_bytes: null, files_bytes_max: null, resets_at: "2026-12-10T00:00:00+00:00" };
const LIMITS: MyLimits = { items: 312, itemsMax: 500, itemsToday: 12, itemsPerDay: 50, importCap: null, filesBytes: null, filesBytesMax: null, resetsAt: "2026-12-10T00:00:00.000Z" };

describe("parseMyLimits", () => {
  it("reads the one row my_limits() returns, as PostgREST sends it", () => {
    expect(parseMyLimits([ROW])).toEqual(LIMITS);
    expect(parseMyLimits(ROW)).toEqual(LIMITS);
  });

  it("reads a bigint sent as text, and the space columns once USE-101 fills them", () => {
    expect(parseMyLimits([{ ...ROW, items: "312", files_bytes: "3355443", files_bytes_max: 26_214_400 }])).toMatchObject({ items: 312, filesBytes: 3_355_443, filesBytesMax: 26_214_400 });
  });

  it.each([
    ["no row (signed out)", []],
    ["null", null],
    ["a negative count", [{ ...ROW, items: -1 }]],
    ["a fraction", [{ ...ROW, items_today: 1.5 }]],
    ["a missing limit", [{ ...ROW, items_max: undefined }]],
    ["a time that is not one", [{ ...ROW, resets_at: "soon" }]],
    ["a count as text that is not a number", [{ ...ROW, items: "12abc" }]],
  ])("is null for %s", (_name, value) => {
    expect(parseMyLimits(value)).toBeNull();
  });
});

describe("parseLimitRefusal", () => {
  const NOW = Date.parse("2026-12-09T15:00:00Z");

  it("reads both limits", () => {
    expect(parseLimitRefusal({ error: "daily_limit", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" }, NOW)).toEqual({ outcome: "daily_limit", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" });
    expect(parseLimitRefusal({ error: "item_limit", limit: 500 }, NOW)).toEqual({ outcome: "item_limit", limit: 500 });
  });

  it("is null for any other reply", () => {
    for (const body of [null, "daily_limit", {}, { error: "slow_down" }, { error: "storage_ful" }, { error: ["daily_limit"] }]) expect(parseLimitRefusal(body, NOW)).toBeNull();
  });

  it("reads storage_full with the space in bytes, or with none when it is not a whole number (USE-101)", () => {
    expect(parseLimitRefusal({ error: "storage_full", limitBytes: 26214400 }, NOW)).toEqual({ outcome: "storage_full", limitBytes: 26214400 });
    for (const limitBytes of ["26214400", -1, 0.5, undefined]) {
      expect(parseLimitRefusal({ error: "storage_full", limitBytes }, NOW)).toEqual({ outcome: "storage_full", limitBytes: null });
    }
    // `limit` is the item limits' field, not the space's.
    expect(parseLimitRefusal({ error: "storage_full", limit: 50 }, NOW)).toEqual({ outcome: "storage_full", limitBytes: null });
  });

  it("takes a number only when it is a whole number, and the next UTC midnight when the time is unusable", () => {
    for (const limit of ["50", -1, 1.5, Number.MAX_SAFE_INTEGER + 2, null]) {
      expect(parseLimitRefusal({ error: "item_limit", limit }, NOW)).toEqual({ outcome: "item_limit", limit: null });
    }
    expect(parseLimitRefusal({ error: "daily_limit", resetsAt: 12 }, NOW)).toEqual({ outcome: "daily_limit", limit: null, resetsAt: "2026-12-10T00:00:00.000Z" });
  });
});

describe("importFit", () => {
  it("fits everything when there is room for it all", () => {
    expect(importFit(LIMITS, 38)).toEqual({ fits: 38, binding: null });
  });

  it("names today's limit when it gives the smaller number", () => {
    expect(importFit(LIMITS, 400)).toEqual({ fits: 38, binding: "daily" });
  });

  it("names the item limit when it gives the smaller number", () => {
    expect(importFit({ ...LIMITS, items: 480, itemsToday: 0 }, 400)).toEqual({ fits: 20, binding: "items" });
  });

  it("names the item limit on a tie: waiting a day does not help", () => {
    expect(importFit({ ...LIMITS, items: 462 }, 400)).toEqual({ fits: 38, binding: "items" });
    expect(importFit({ ...LIMITS, items: 500, itemsToday: 50 }, 3)).toEqual({ fits: 0, binding: "items" });
  });

  it("counts an account over a limit as having no room, never a negative one", () => {
    expect(importFit({ ...LIMITS, items: 612, itemsToday: 0 }, 5)).toEqual({ fits: 0, binding: "items" });
    expect(importFit({ ...LIMITS, itemsToday: 70 }, 5)).toEqual({ fits: 0, binding: "daily" });
  });

  it("fits nothing while the space for images is full, and names it when the others have room", () => {
    const full = { ...LIMITS, filesBytes: 26_214_400, filesBytesMax: 26_214_400 };
    expect(importFit(full, 5)).toEqual({ fits: 0, binding: "space" });
    expect(importFit({ ...full, filesBytes: 26_214_399 }, 5)).toEqual({ fits: 5, binding: null });
  });

  it("says what plan an import starts with", () => {
    expect(planStop(LIMITS, "daily")).toEqual({ outcome: "daily_limit", limit: 50, resetsAt: LIMITS.resetsAt });
    expect(planStop(LIMITS, "items")).toEqual({ outcome: "item_limit", limit: 500 });
    expect(planStop(LIMITS, "space")).toBeNull();
    expect(planStop(LIMITS, null)).toBeNull();
  });
});

// The part of the day an import may use (USE-189): 40 of 50, with 10 kept
// for every other way of saving. The designer's numbers, in the designer's
// order (docs/DESIGN.md, "Limits", section 4).
describe("the import cap (USE-189)", () => {
  const CAPPED: MyLimits = { ...LIMITS, importCap: 40 };
  const saved = (itemsToday: number, change: Partial<MyLimits> = {}): MyLimits => ({ ...CAPPED, itemsToday, ...change });

  it("reads the cap from my_limits(), as nothing from a database without it, and refuses a row with an unusable one", () => {
    expect(parseMyLimits([{ ...ROW, import_cap: 40 }])).toEqual(CAPPED);
    expect(parseMyLimits([{ ...ROW, import_cap: null }])).toEqual(LIMITS);
    expect(parseMyLimits([ROW])).toEqual(LIMITS);
    for (const import_cap of [-1, 1.5, "40", "forty"]) expect(parseMyLimits([{ ...ROW, import_cap }])).toBeNull();
  });

  it("reads the refusal as the daily limit is read, with the next UTC midnight when its time is unusable", () => {
    const NOW = Date.parse("2026-12-09T15:00:00Z");
    expect(parseLimitRefusal({ error: "import_cap", limit: 40, resetsAt: "2026-12-10T00:00:00.000Z" }, NOW)).toEqual({ outcome: "import_cap", limit: 40, resetsAt: "2026-12-10T00:00:00.000Z" });
    expect(parseLimitRefusal({ error: "import_cap", limit: 40, resetsAt: "soon" }, NOW)).toEqual({ outcome: "import_cap", limit: 40, resetsAt: "2026-12-10T00:00:00.000Z" });
    for (const limit of ["40", -1, 1.5, undefined]) {
      expect(parseLimitRefusal({ error: "import_cap", limit, resetsAt: "2026-12-10T00:00:00.000Z" }, NOW)).toEqual({ outcome: "import_cap", limit: null, resetsAt: "2026-12-10T00:00:00.000Z" });
    }
  });

  it("is a limit, so an import stops at it and never tries the file again", () => {
    expect(isLimitRefusal({ outcome: "import_cap" })).toBe(true);
    expect(isLimitRefusal({ outcome: "import_ca" })).toBe(false);
  });

  it("keeps nothing from imports without a cap below the day's limit: the page then works as before", () => {
    expect(importCapOf(CAPPED)).toBe(40);
    expect(importCapOf(LIMITS)).toBeNull();
    expect(importCapOf({ ...CAPPED, importCap: 50 })).toBeNull();
    expect(importCapOf({ ...CAPPED, importCap: 60 })).toBeNull();
    expect(importFit({ ...LIMITS, itemsToday: 0 }, 400)).toEqual({ fits: 50, binding: "daily" });
    expect(importFit(saved(0, { importCap: 50 }), 400)).toEqual({ fits: 50, binding: "daily" });
    expect(importFit(saved(43, { importCap: 50 }), 400)).toEqual({ fits: 7, binding: "daily" });
  });

  it("fits what imports may still take today, every save of the day counted", () => {
    expect(importFit(saved(0), 400)).toEqual({ fits: 40, binding: "import_cap" });
    expect(importFit(saved(12), 400)).toEqual({ fits: 28, binding: "import_cap" });
    expect(importFit(saved(39), 400)).toEqual({ fits: 1, binding: "import_cap" });
  });

  it("fits nothing from the cap on, and names the day only once it is full", () => {
    expect(importFit(saved(40), 400)).toEqual({ fits: 0, binding: "import_cap" });
    expect(importFit(saved(43), 5)).toEqual({ fits: 0, binding: "import_cap" });
    expect(importFit(saved(49), 5)).toEqual({ fits: 0, binding: "import_cap" });
    expect(importFit(saved(50), 5)).toEqual({ fits: 0, binding: "daily" });
    expect(importFit(saved(70), 5)).toEqual({ fits: 0, binding: "daily" });
  });

  it("names the item limit when it gives the smaller number, or the same: waiting a day does not help", () => {
    expect(importFit(saved(0, { items: 480 }), 400)).toEqual({ fits: 20, binding: "items" });
    expect(importFit(saved(0, { items: 460 }), 400)).toEqual({ fits: 40, binding: "items" });
    expect(importFit(saved(0, { items: 459 }), 400)).toEqual({ fits: 40, binding: "import_cap" });
    expect(importFit(saved(43, { items: 500 }), 5)).toEqual({ fits: 0, binding: "items" });
  });

  it("names the space first when it is full: nothing frees it but deleting", () => {
    const full = { filesBytes: 26_214_400, filesBytesMax: 26_214_400 };
    expect(importFit(saved(43, full), 5)).toEqual({ fits: 0, binding: "space" });
    expect(importFit(saved(50, full), 5)).toEqual({ fits: 0, binding: "space" });
    expect(importFit(saved(0, { ...full, items: 500 }), 5)).toEqual({ fits: 0, binding: "space" });
  });

  it("fits everything chosen when it is no more than imports may still take, the whole cap included", () => {
    expect(importFit(saved(12), 28)).toEqual({ fits: 28, binding: null });
    expect(importFit(saved(12), 27)).toEqual({ fits: 27, binding: null });
    expect(importFit(saved(12), 29)).toEqual({ fits: 28, binding: "import_cap" });
  });

  it("plans the stop at the cap with the cap and the time imports open again", () => {
    expect(planStop(saved(12), "import_cap")).toEqual({ outcome: "import_cap", limit: 40, resetsAt: LIMITS.resetsAt });
    expect(planStop(saved(12), "daily")).toEqual({ outcome: "daily_limit", limit: 50, resetsAt: LIMITS.resetsAt });
  });

  it("keeps today's room for the end's words, as planned when the import starts", () => {
    expect(importDay(saved(12), importFit(saved(12), 400), 400)).toEqual({ perDay: 50, cap: 40, keptFits: true, fillsCap: false, resetsAt: LIMITS.resetsAt });
    expect(importDay(LIMITS, importFit(LIMITS, 400), 400)).toBeNull();
    expect(importDay(saved(12, { importCap: 50 }), importFit(saved(12, { importCap: 50 }), 400), 400)).toBeNull();
  });

  it("knows when the images are exactly what imports had left today", () => {
    const day = (limits: MyLimits, wanted: number) => importDay(limits, importFit(limits, wanted), wanted)?.fillsCap;
    expect(day(saved(12), 28)).toBe(true);
    expect(day(saved(0), 40)).toBe(true);
    expect(day(saved(12), 27)).toBe(false);
    // Cut at the cap: it ends as a stop, not as Finished.
    expect(day(saved(12), 29)).toBe(false);
    // Cut by the library, which holds fewer.
    expect(day(saved(12, { items: 480 }), 28)).toBe(false);
    // The library holds exactly these: they all fit and use the cap, but fill
    // the library too, so nothing more can be imported tomorrow either.
    expect(day(saved(12, { items: 472 }), 28)).toBe(false);
    // The design review's case: 488 items, 28 saved today, 12 chosen.
    expect(day(saved(28, { items: 488 }), 12)).toBe(false);
    // One more item of room in the library, and imports are done for today only.
    expect(day(saved(12, { items: 471 }), 28)).toBe(true);
    expect(day(saved(28, { items: 487 }), 12)).toBe(true);
  });

  it("says the last items are kept only while the library could hold them after the import", () => {
    const kept = (limits: MyLimits, wanted: number) => importDay(limits, importFit(limits, wanted), wanted)?.keptFits;
    expect(kept(saved(0, { items: 450 }), 400)).toBe(true);
    expect(kept(saved(0, { items: 451 }), 400)).toBe(false);
    expect(kept(saved(0, { items: 480 }), 400)).toBe(false);
    expect(kept(saved(12, { items: 462 }), 28)).toBe(true);
    expect(kept(saved(12, { items: 463 }), 28)).toBe(false);
  });
});

describe("times", () => {
  it("finds the next UTC midnight, also just before and at one", () => {
    expect(nextUtcMidnight(Date.parse("2026-12-09T23:59:59.999Z")).toISOString()).toBe("2026-12-10T00:00:00.000Z");
    expect(nextUtcMidnight(Date.parse("2026-12-10T00:00:00.000Z")).toISOString()).toBe("2026-12-11T00:00:00.000Z");
    expect(nextUtcMidnight(Date.parse("2026-12-31T12:00:00Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("rounds Retry-After up, and never to 0", () => {
    const at = new Date("2026-12-10T00:00:00.000Z");
    expect(secondsUntil(at, at.getTime() - 1500)).toBe(2);
    expect(secondsUntil(at, at.getTime())).toBe(1);
    expect(secondsUntil(at, at.getTime() + 5000)).toBe(1);
  });

  it("writes the reset in the browser's own zone, as today or tomorrow, never 'midnight' or UTC", () => {
    const now = Date.parse("2026-12-09T15:00:00Z");
    expect(localTime("2026-12-10T00:00:00Z", now, { timeZone: "Europe/London", locale: "en-US" })).toBe("12:00 AM tomorrow");
    expect(localTime("2026-12-10T00:00:00Z", now, { timeZone: "Asia/Colombo", locale: "en-US" })).toBe("5:30 AM tomorrow");
    // West of UTC the reset falls on the same evening.
    expect(localTime("2026-12-10T00:00:00Z", now, { timeZone: "America/New_York", locale: "en-US" })).toBe("7:00 PM today");
    // The browser's own clock style: a 24-hour locale gets a 24-hour time.
    expect(localTime("2026-12-10T00:00:00Z", now, { timeZone: "America/New_York", locale: "en-GB" })).toMatch(/^19:00 today$/);
    expect(localTime("not a time", now)).toBe("tomorrow");
  });

  // USE-104: the month's reset can be weeks away (docs/DESIGN.md, "Create an account", section 7).
  it("writes a time further away with its date, the month spelled out, and today or tomorrow as localTime does", () => {
    const plain = (text: string) => text.replace(/\s/g, " ");
    const now = Date.parse("2026-12-09T15:00:00Z");
    const newYear = "2027-01-01T00:00:00Z";
    expect(plain(localDateTime(newYear, now, { timeZone: "Asia/Colombo", locale: "en-GB" }))).toBe("5:30 on 1 January");
    expect(plain(localDateTime(newYear, now, { timeZone: "America/New_York", locale: "en-US" }))).toBe("7:00 PM on December 31");
    expect(plain(localDateTime(newYear, now, { timeZone: "Europe/London", locale: "en-GB" }))).toBe("0:00 on 1 January");
    // Today or tomorrow by the browser's calendar: localTime's own form.
    const lateDecember = Date.parse("2026-12-31T10:00:00Z");
    expect(plain(localDateTime(newYear, lateDecember, { timeZone: "Asia/Colombo", locale: "en-GB" }))).toBe("5:30 tomorrow");
    expect(plain(localDateTime(newYear, lateDecember, { timeZone: "America/New_York", locale: "en-US" }))).toBe("7:00 PM today");
    expect(localDateTime(newYear, lateDecember, { timeZone: "Asia/Colombo" })).toBe(localTime(newYear, lateDecember, { timeZone: "Asia/Colombo" }));
    // Two days away is a date, not "tomorrow".
    expect(plain(localDateTime("2026-12-11T09:00:00Z", now, { timeZone: "UTC", locale: "en-GB" }))).toBe("9:00 on 11 December");
    // Across a change of clocks, the day count holds: 1 April from 28 March in London.
    expect(plain(localDateTime("2027-04-01T00:00:00Z", Date.parse("2027-03-28T00:30:00Z"), { timeZone: "Europe/London", locale: "en-GB" }))).toBe("1:00 on 1 April");
    // No weekday, no year, and never a number for the month.
    expect(localDateTime(newYear, now, { timeZone: "UTC", locale: "en-GB" })).not.toMatch(/2027|Friday|\d+\/\d+/);
    expect(localDateTime("not a time", now)).toBe("tomorrow");
  });
});
