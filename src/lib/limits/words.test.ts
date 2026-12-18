import { describe, expect, it } from "vitest";

import { importFit, TYPICAL_IMPORT_BYTES, type MyLimits } from "./limits";
import {
  DAILY_COUNT_LINE,
  dailyCountRestarts,
  fitNote,
  limitEnd,
  limitMb,
  limitRows,
  shareLimitView,
  sheetLimitText,
  SPACE_LINE,
  spaceNote,
  usedMb,
} from "./words";

// The words of docs/DESIGN.md, "Limits" (USE-102), word for word, in a time
// zone an hour east of UTC, so that the reset is the design's "01:00 tomorrow" (written
// here in the en-US clock style, as the USE-38 tests write it).

const ZONE = { timeZone: "Europe/Paris", locale: "en-US" };
const NOW = Date.parse("2026-12-09T15:00:00Z");
const RESETS = "2026-12-10T00:00:00.000Z";
const LIMITS: MyLimits = { items: 312, itemsMax: 500, itemsToday: 12, itemsPerDay: 50, filesBytes: null, filesBytesMax: null, resetsAt: RESETS };
const DAILY = { outcome: "daily_limit", limit: 50, resetsAt: RESETS } as const;
const ITEMS = { outcome: "item_limit", limit: 500 } as const;

describe("the add sheet", () => {
  it("says today's limit, with when saving opens again, and a wait icon", () => {
    expect(sheetLimitText(DAILY, NOW, ZONE)).toEqual({ icon: "pause", text: "Couldn't save: you've reached the daily limit of 50 new items. You can save again from 1:00 AM tomorrow." });
  });

  it("says the library is full, with the way to make room, and the info icon", () => {
    expect(sheetLimitText(ITEMS, NOW, ZONE)).toEqual({ icon: "info", text: "Couldn't save: your library has reached its limit of 500 items. Delete items you don't need to make room." });
  });

  it("leaves a number out rather than guess it", () => {
    expect(sheetLimitText({ ...DAILY, limit: null }, NOW, ZONE).text).toBe("Couldn't save: you've reached the daily limit of new items. You can save again from 1:00 AM tomorrow.");
    expect(sheetLimitText({ ...ITEMS, limit: null }, NOW, ZONE).text).toBe("Couldn't save: your library has reached its limit of items. Delete items you don't need to make room.");
  });
});

describe("the share page", () => {
  it("today's limit", () => {
    expect(shareLimitView(DAILY, NOW, ZONE)).toEqual({
      icon: "pause",
      heading: "Today's saving limit is reached",
      paragraph: "Nothing was saved. You can save 50 new items a day. Share it again from 1:00 AM tomorrow.",
    });
  });

  it("the item limit", () => {
    expect(shareLimitView(ITEMS, NOW, ZONE)).toEqual({
      icon: "info",
      heading: "Your library is full",
      paragraph: "Nothing was saved. Tuckaway holds up to 500 items for each account. Delete items you don't need, then share it again.",
    });
  });
});

describe("the import's note before starting", () => {
  const note = (limits: MyLimits, chosen: number) => fitNote(importFit(limits, chosen), limits, chosen, NOW, ZONE);

  it("says nothing when every image fits", () => {
    expect(note(LIMITS, 38)).toBeNull();
  });

  it("today's limit, with some saved today", () => {
    expect(note(LIMITS, 400)).toEqual({
      icon: "pause",
      blocking: false,
      text: "Only 38 of these fit today. Your account takes 50 new items a day, and 12 are saved already. The first 38 are imported now; the rest can be imported from 1:00 AM tomorrow.",
    });
  });

  it("today's limit, with none saved today", () => {
    expect(note({ ...LIMITS, itemsToday: 0 }, 400)?.text).toBe(
      "Only 50 of these fit today. Your account takes 50 new items a day. The first 50 are imported now; the rest can be imported from 1:00 AM tomorrow.",
    );
  });

  it("one that fits, and one saved today", () => {
    expect(note({ ...LIMITS, itemsToday: 49 }, 5)?.text).toBe(
      "Only 1 of these fits today. Your account takes 50 new items a day, and 49 are saved already. The first 1 is imported now; the rest can be imported from 1:00 AM tomorrow.",
    );
    expect(note({ ...LIMITS, itemsToday: 1 }, 400)?.text).toContain("and 1 is saved already.");
  });

  it("the item limit", () => {
    expect(note({ ...LIMITS, items: 480, itemsToday: 0 }, 400)).toEqual({
      icon: "info",
      blocking: false,
      text: "Only 20 of these fit. Your library holds up to 500 items and has 480. The first 20 are imported now. To import the rest, delete items you don't need.",
    });
  });

  it("none fit today", () => {
    expect(note({ ...LIMITS, itemsToday: 50 }, 400)).toEqual({
      icon: "pause",
      blocking: true,
      text: "None of these fit today. Your account takes 50 new items a day, and they're all saved already. Choose these again from 1:00 AM tomorrow.",
    });
    expect(note({ ...LIMITS, itemsToday: 50 }, 1)?.text).toBe(
      "None of these fit today. Your account takes 50 new items a day, and they're all saved already. Choose this again from 1:00 AM tomorrow.",
    );
  });

  it("none fit: the library is full, also when it is over", () => {
    expect(note({ ...LIMITS, items: 612 }, 400)).toEqual({
      icon: "info",
      blocking: true,
      text: "None of these fit. Your library has reached its limit of 500 items. Delete items you don't need, then choose these again.",
    });
  });

  it("none fit: the space for images is full (USE-101)", () => {
    expect(note({ ...LIMITS, filesBytes: 26_214_400, filesBytesMax: 26_214_400 }, 400)?.text).toBe(
      "None of these fit. Your space for images is full: 25 MB. Delete images you don't need, then choose these again.",
    );
  });
});

describe("the import's end state when a limit stops it", () => {
  it("today's limit", () => {
    expect(limitEnd(DAILY, { total: 400, saved: 38, left: 362 }, NOW, ZONE)).toEqual({
      kind: "daily",
      status: "Done for today",
      heading: "38 of 400 imported",
      paragraph: "Today's limit of 50 new items is reached. The other 362 can be imported from 1:00 AM tomorrow: open Import and choose the same images. The ones already saved are skipped.",
      announcement: "Import done for today. 38 of 400 imported.",
    });
  });

  it("the item limit", () => {
    expect(limitEnd(ITEMS, { total: 400, saved: 20, left: 380 }, NOW, ZONE)).toEqual({
      kind: "items",
      status: "Stopped",
      heading: "20 of 400 imported",
      paragraph:
        "Your library has reached its limit of 500 items, so the other 380 weren't imported. To import them, delete items you don't need, then open Import and choose the same images. The ones already saved are skipped.",
      announcement: "Import stopped. 20 of 400 imported. Your library is full.",
    });
  });

  it("one left", () => {
    expect(limitEnd(DAILY, { total: 39, saved: 38, left: 1 }, NOW, ZONE).paragraph).toContain("The other 1 can be imported from 1:00 AM tomorrow");
    expect(limitEnd(ITEMS, { total: 21, saved: 20, left: 1 }, NOW, ZONE).paragraph).toBe(
      "Your library has reached its limit of 500 items, so the other 1 wasn't imported. To import it, delete items you don't need, then open Import and choose the same images. The ones already saved are skipped.",
    );
  });

  it("nothing saved: the images are named, and nothing is said to be skipped (USE-91)", () => {
    const daily = limitEnd(DAILY, { total: 400, saved: 0, left: 400 }, NOW, ZONE);
    expect(daily.heading).toBe("Nothing was imported");
    expect(daily.paragraph).toBe("Today's limit of 50 new items is reached. The 400 images can be imported from 1:00 AM tomorrow: open Import and choose the same images.");
    const items = limitEnd(ITEMS, { total: 400, saved: 0, left: 400 }, NOW, ZONE);
    expect(items.paragraph).toBe("Your library has reached its limit of 500 items, so the 400 images weren't imported. To import them, delete items you don't need, then open Import and choose the same images.");
  });
});

describe("Settings' rows", () => {
  it("shows where the account stands", () => {
    expect(limitRows(LIMITS)).toEqual([
      { label: "Items", value: "312 of 500" },
      { label: "New items today", value: "12 of 50" },
    ]);
  });

  it("says Full and Reached in a word at or over a limit, with the real number", () => {
    expect(limitRows({ ...LIMITS, items: 500, itemsToday: 50 })).toEqual([
      { label: "Items", value: "Full: 500 of 500" },
      { label: "New items today", value: "Reached: 50 of 50" },
    ]);
    expect(limitRows({ ...LIMITS, items: 1612 })[0].value).toBe("Full: 1,612 of 500");
  });

  it("the line under the rows, with the time added in the browser", () => {
    expect(DAILY_COUNT_LINE + dailyCountRestarts(RESETS, NOW, ZONE)).toBe(
      "New items today counts everything saved, imported or added with a token, including items deleted since. The count starts again at 1:00 AM tomorrow.",
    );
  });
});

describe("the space for images (USE-101)", () => {
  const MIB = 1024 * 1024;
  const MAX = 25 * MIB;
  const FULL = { outcome: "storage_full", limitBytes: MAX } as const;
  // The words are written here with plain spaces; the code puts a no-break space before "MB".
  const plain = (text: string) => text.replaceAll(" ", " ");

  it("writes the limit as a whole number and the space used rounded down to one decimal, with a no-break space", () => {
    expect(limitMb(MAX)).toBe("25 MB");
    expect(usedMb(Math.floor(3.29 * MIB))).toBe("3.2 MB");
    expect(usedMb(MAX - 1)).toBe("24.9 MB");
    expect(usedMb(MAX)).toBe("25.0 MB");
    expect(usedMb(Math.floor(31.47 * MIB))).toBe("31.4 MB");
  });

  it("never makes space in use look like nothing, and writes exactly nothing as 0 MB", () => {
    expect(usedMb(1)).toBe("under 0.1 MB");
    expect(usedMb(Math.floor(0.1 * MIB) - 1)).toBe("under 0.1 MB");
    expect(usedMb(Math.ceil(0.1 * MIB))).toBe("0.1 MB");
    expect(usedMb(0)).toBe("0 MB");
  });

  it("the add sheet: an image refused for space, with and without text in the field, and the info icon", () => {
    expect(sheetLimitText(FULL, NOW, ZONE, true)).toEqual({
      icon: "info",
      text: "Couldn't save this image: there isn't enough space left for images (25 MB). Delete images you don't need, or remove the image to save just the note.",
    });
    expect(plain(sheetLimitText(FULL, NOW, ZONE, false).text)).toBe(
      "Couldn't save this image: there isn't enough space left for images (25 MB). Delete images you don't need to make room.",
    );
    expect(sheetLimitText({ outcome: "storage_full", limitBytes: null }, NOW, ZONE).text).toBe(
      "Couldn't save this image: there isn't enough space left for images. Delete images you don't need to make room.",
    );
  });

  it("the share page", () => {
    const view = shareLimitView(FULL, NOW, ZONE);
    expect({ ...view, paragraph: plain(view.paragraph) }).toEqual({
      icon: "info",
      heading: "No space for this image",
      paragraph:
        "Nothing was saved. Images can use up to 25 MB, and there isn't enough left for this one. Delete images you don't need, then share it again. Links and text can still be shared.",
    });
  });

  it("the import's end state when the space stopped it: Stopped, as an alert, and nothing about waiting", () => {
    expect(limitEnd(FULL, { total: 400, saved: 120, left: 280 }, NOW, ZONE)).toEqual({
      kind: "items",
      status: "Stopped",
      heading: "120 of 400 imported",
      paragraph:
        "There isn't enough space left for images, so the other 280 weren't imported. To import them, delete images you don't need, then open Import and choose the same images. The ones already saved are skipped.",
      announcement: "Import stopped. 120 of 400 imported. No space left for images.",
    });
    expect(limitEnd(FULL, { total: 400, saved: 0, left: 400 }, NOW, ZONE)).toMatchObject({
      heading: "Nothing was imported",
      paragraph:
        "There isn't enough space left for images, so the 400 images weren't imported. To import them, delete images you don't need, then open Import and choose the same images.",
    });
    expect(limitEnd(FULL, { total: 2, saved: 1, left: 1 }, NOW, ZONE).paragraph).toContain("so the other 1 wasn't imported. To import it,");
  });

  it("the import's space note, only when the space left may not hold what is imported now", () => {
    const limits: MyLimits = { ...LIMITS, filesBytes: MAX - Math.floor(3.25 * MIB), filesBytesMax: MAX };
    const many = Math.ceil((3.25 * MIB) / TYPICAL_IMPORT_BYTES) + 1;
    expect(spaceNote(limits, many)).toEqual({
      icon: "info",
      text: "Your space for images has 3.2 MB of 25 MB left, which may not hold all of these. If it fills, the import stops and says so.",
    });
    expect(spaceNote(limits, 1)).toBeNull();
    // Full already: the fit note says none fit instead.
    expect(spaceNote({ ...limits, filesBytes: MAX }, many)).toBeNull();
    expect(spaceNote(LIMITS, many)).toBeNull();
  });

  it("Settings: the space row after the other two, Full in a word at the limit, and left out while unknown", () => {
    expect(limitRows({ ...LIMITS, filesBytes: Math.floor(3.29 * MIB), filesBytesMax: MAX })[2]).toEqual({ label: "Space for images", value: "3.2 MB of 25 MB" });
    expect(limitRows({ ...LIMITS, filesBytes: MAX - 1, filesBytesMax: MAX })[2].value).toBe("24.9 MB of 25 MB");
    expect(limitRows({ ...LIMITS, filesBytes: MAX, filesBytesMax: MAX })[2].value).toBe("Full: 25.0 MB of 25 MB");
    expect(limitRows({ ...LIMITS, filesBytes: Math.floor(31.47 * MIB), filesBytesMax: MAX })[2].value).toBe("Full: 31.4 MB of 25 MB");
    expect(limitRows({ ...LIMITS, filesBytes: 0, filesBytesMax: MAX })[2].value).toBe("0 MB of 25 MB");
    // It starts the row, so it takes a capital there, as the image allowance's row does.
    expect(limitRows({ ...LIMITS, filesBytes: 1, filesBytesMax: MAX })[2].value).toBe("Under 0.1 MB of 25 MB");
    expect(limitRows(LIMITS)).toHaveLength(2);
    expect(SPACE_LINE).toBe("Space for images counts images still uploading or not yet saved. Links and notes don't use it. Deleting an image frees its space at once.");
  });
});
