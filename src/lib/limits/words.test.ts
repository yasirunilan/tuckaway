import { describe, expect, it } from "vitest";

import { importFit, TYPICAL_IMPORT_BYTES, type ImportDay, type MyLimits } from "./limits";
import {
  DAILY_COUNT_LINE,
  dailyCountRestarts,
  fitNote,
  importsDoneText,
  limitEnd,
  limitMb,
  limitRows,
  rowLimitText,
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
const LIMITS: MyLimits = { items: 312, itemsMax: 500, itemsToday: 12, itemsPerDay: 50, importCap: null, filesBytes: null, filesBytesMax: null, resetsAt: RESETS };
const DAILY = { outcome: "daily_limit", limit: 50, resetsAt: RESETS } as const;
const ITEMS = { outcome: "item_limit", limit: 500 } as const;

// USE-172: the add sheet says these only when it came back to copy first,
// and its own save from there is refused.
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

// USE-172: the add sheet closes at the tap, so a limit shows on the row that
// stays "Not saved": the sheet's words without "Couldn't save:".
describe("a row on home that isn't saved", () => {
  it("says today's limit, with when saving opens again, and a wait icon", () => {
    expect(rowLimitText(DAILY, NOW, ZONE)).toEqual({ icon: "pause", text: "You've reached the daily limit of 50 new items. You can save again from 1:00 AM tomorrow." });
  });

  it("says the library is full, with the way to make room, and the info icon", () => {
    expect(rowLimitText(ITEMS, NOW, ZONE)).toEqual({ icon: "info", text: "Your library has reached its limit of 500 items. Delete items you don't need to make room." });
  });

  it("leaves a number out rather than guess it", () => {
    expect(rowLimitText({ ...DAILY, limit: null }, NOW, ZONE).text).toBe("You've reached the daily limit of new items. You can save again from 1:00 AM tomorrow.");
    expect(rowLimitText({ ...ITEMS, limit: null }, NOW, ZONE).text).toBe("Your library has reached its limit of items. Delete items you don't need to make room.");
  });

  it("says when saving opens again from the time it is shown, so a row kept past midnight reads today", () => {
    expect(rowLimitText(DAILY, Date.parse(RESETS) - 1000, ZONE).text).toBe("You've reached the daily limit of 50 new items. You can save again from 1:00 AM today.");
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

// The part of the day an import may use (USE-189): the designer's words,
// word for word, with 50 new items a day, 40 for imports and 10 kept.
describe("the import cap (USE-189)", () => {
  const CAPPED: MyLimits = { ...LIMITS, importCap: 40 };
  const saved = (itemsToday: number, change: Partial<MyLimits> = {}): MyLimits => ({ ...CAPPED, itemsToday, ...change });
  const note = (limits: MyLimits, chosen: number) => fitNote(importFit(limits, chosen), limits, chosen, NOW, ZONE);
  const CAP = { outcome: "import_cap", limit: 40, resetsAt: RESETS } as const;
  const DAY: ImportDay = { perDay: 50, cap: 40, keptFits: true, fillsCap: false, resetsAt: RESETS };

  describe("the note before starting", () => {
    it("nothing saved today", () => {
      expect(note(saved(0), 400)).toEqual({
        icon: "pause",
        blocking: false,
        text: "Only 40 of these fit today. Your account takes 50 new items a day. Imports stop at 40 of them, so the last 10 are kept for everything else you save later today. The first 40 are imported now; the rest can be imported from 1:00 AM tomorrow.",
      });
    });

    it("some saved today", () => {
      expect(note(saved(12), 400)).toEqual({
        icon: "pause",
        blocking: false,
        text: "Only 28 of these fit today. Your account takes 50 new items a day, and 12 are saved already. Imports stop at 40 of them, so the last 10 are kept for everything else you save later today. The first 28 are imported now; the rest can be imported from 1:00 AM tomorrow.",
      });
    });

    it("none fit: the day has room only for other saves", () => {
      expect(note(saved(43), 400)).toEqual({
        icon: "pause",
        blocking: true,
        text: "None of these fit today. Your account takes 50 new items a day, and 43 are saved already. Imports stop at 40 of them, so the 7 left are kept for everything else you save later today. Choose these again from 1:00 AM tomorrow.",
      });
      expect(note(saved(40), 400)?.text).toBe(
        "None of these fit today. Your account takes 50 new items a day, and 40 are saved already. Imports stop at 40 of them, so the 10 left are kept for everything else you save later today. Choose these again from 1:00 AM tomorrow.",
      );
    });

    it("the singular forms", () => {
      expect(note(saved(39), 5)?.text).toBe(
        "Only 1 of these fits today. Your account takes 50 new items a day, and 39 are saved already. Imports stop at 40 of them, so the last 10 are kept for everything else you save later today. The first 1 is imported now; the rest can be imported from 1:00 AM tomorrow.",
      );
      expect(note(saved(1), 400)?.text).toBe(
        "Only 39 of these fit today. Your account takes 50 new items a day, and 1 is saved already. Imports stop at 40 of them, so the last 10 are kept for everything else you save later today. The first 39 are imported now; the rest can be imported from 1:00 AM tomorrow.",
      );
      expect(note(saved(0, { importCap: 49 }), 400)?.text).toBe(
        "Only 49 of these fit today. Your account takes 50 new items a day. Imports stop at 49 of them, so the last 1 is kept for everything else you save later today. The first 49 are imported now; the rest can be imported from 1:00 AM tomorrow.",
      );
      expect(note(saved(49), 1)?.text).toBe(
        "None of these fit today. Your account takes 50 new items a day, and 49 are saved already. Imports stop at 40 of them, so the 1 left is kept for everything else you save later today. Choose this again from 1:00 AM tomorrow.",
      );
    });

    it("never promises room the library won't hold", () => {
      // 49 items left, 40 imported: 9 left after it, not 10.
      expect(note(saved(0, { items: 451 }), 400)?.text).toBe(
        "Only 40 of these fit today. Your account takes 50 new items a day. Imports stop at 40 of them. The first 40 are imported now; the rest can be imported from 1:00 AM tomorrow.",
      );
      expect(note(saved(0, { items: 450 }), 400)?.text).toContain("so the last 10 are kept");
      // 6 items left, 7 of the day.
      expect(note(saved(43, { items: 494 }), 400)?.text).toBe(
        "None of these fit today. Your account takes 50 new items a day, and 43 are saved already. Imports stop at 40 of them. Choose these again from 1:00 AM tomorrow.",
      );
      expect(note(saved(43, { items: 493 }), 400)?.text).toContain("so the 7 left are kept");
    });

    it("says nothing when every image fits, also when they use the whole cap", () => {
      expect(note(saved(12), 28)).toBeNull();
      expect(note(saved(0), 40)).toBeNull();
    });

    it("reads as before when the day is full, the library is, or nothing of the day is kept from imports", () => {
      expect(note(saved(50), 3)?.text).toBe("None of these fit today. Your account takes 50 new items a day, and they're all saved already. Choose these again from 1:00 AM tomorrow.");
      expect(note(saved(0, { items: 480 }), 400)?.text).toBe(
        "Only 20 of these fit. Your library holds up to 500 items and has 480. The first 20 are imported now. To import the rest, delete items you don't need.",
      );
      for (const importCap of [null, 50]) {
        expect(note(saved(12, { importCap }), 400)?.text).toBe(
          "Only 38 of these fit today. Your account takes 50 new items a day, and 12 are saved already. The first 38 are imported now; the rest can be imported from 1:00 AM tomorrow.",
        );
      }
    });
  });

  describe("the end when the cap stops the import", () => {
    it("planned or part of the way: a wait, as the day's limit is", () => {
      expect(limitEnd(CAP, { total: 400, saved: 40, left: 360 }, NOW, ZONE, DAY)).toEqual({
        kind: "daily",
        status: "Done for today",
        heading: "40 of 400 imported",
        paragraph:
          "Imports stop at 40 of the day's 50 new items, so the last 10 are kept for everything else you save later today. The other 360 can be imported from 1:00 AM tomorrow: open Import and choose the same images. The ones already saved are skipped.",
        announcement: "Import done for today. 40 of 400 imported.",
      });
    });

    it("nothing saved (USE-91)", () => {
      expect(limitEnd(CAP, { total: 400, saved: 0, left: 400 }, NOW, ZONE, DAY)).toMatchObject({
        heading: "Nothing was imported",
        paragraph: "Imports stop at 40 of the day's 50 new items, so the last 10 are kept for everything else you save later today. The 400 images can be imported from 1:00 AM tomorrow: open Import and choose the same images.",
        announcement: "Import done for today. 0 of 400 imported.",
      });
    });

    it("one left, and one kept", () => {
      expect(limitEnd(CAP, { total: 41, saved: 40, left: 1 }, NOW, ZONE, DAY).paragraph).toBe(
        "Imports stop at 40 of the day's 50 new items, so the last 10 are kept for everything else you save later today. The other 1 can be imported from 1:00 AM tomorrow: open Import and choose the same images. The ones already saved are skipped.",
      );
      expect(limitEnd({ ...CAP, limit: 49 }, { total: 400, saved: 49, left: 351 }, NOW, ZONE, { ...DAY, cap: 49 }).paragraph).toMatch(
        /^Imports stop at 49 of the day's 50 new items, so the last 1 is kept for everything else you save later today\. /,
      );
    });

    it("guesses no number it doesn't have", () => {
      const other = "Imports leave room in the day for everything else you save. The other 360 can be imported from 1:00 AM tomorrow: open Import and choose the same images. The ones already saved are skipped.";
      expect(limitEnd(CAP, { total: 400, saved: 40, left: 360 }, NOW, ZONE).paragraph).toBe(other);
      expect(limitEnd({ ...CAP, limit: null }, { total: 400, saved: 40, left: 360 }, NOW, ZONE).paragraph).toBe(other);
      // A refusal at another cap than the import planned with: neither number is sure.
      expect(limitEnd({ ...CAP, limit: 24 }, { total: 400, saved: 40, left: 360 }, NOW, ZONE, DAY).paragraph).toBe(other);
      // The refusal without its number: the numbers the import planned with.
      expect(limitEnd({ ...CAP, limit: null }, { total: 400, saved: 40, left: 360 }, NOW, ZONE, DAY).paragraph).toMatch(/^Imports stop at 40 of the day's 50 new items, so the last 10 are kept/);
    });

    it("never promises room the library won't hold", () => {
      expect(limitEnd(CAP, { total: 400, saved: 40, left: 360 }, NOW, ZONE, { ...DAY, keptFits: false }).paragraph).toBe(
        "Imports stop at 40 of the day's 50 new items. The other 360 can be imported from 1:00 AM tomorrow: open Import and choose the same images. The ones already saved are skipped.",
      );
    });

    it("leaves today's limit as it is, at 50", () => {
      const counts = { total: 400, saved: 38, left: 362 };
      expect(limitEnd(DAILY, counts, NOW, ZONE, DAY)).toEqual(limitEnd(DAILY, counts, NOW, ZONE));
      expect(limitEnd(DAILY, counts, NOW, ZONE, DAY).paragraph).toMatch(/^Today's limit of 50 new items is reached\. /);
    });
  });

  describe("Finished, when the import used what imports had left today", () => {
    it("says imports are done for today", () => {
      expect(importsDoneText({ ...DAY, fillsCap: true }, NOW, ZONE)).toBe(
        "Imports are done for today: they stop at 40 of the day's 50 new items, so the last 10 are kept for everything else you save later today. You can import more from 1:00 AM tomorrow.",
      );
    });

    it("never promises room the library won't hold", () => {
      expect(importsDoneText({ ...DAY, fillsCap: true, keptFits: false }, NOW, ZONE)).toBe(
        "Imports are done for today: they stop at 40 of the day's 50 new items. You can import more from 1:00 AM tomorrow.",
      );
    });

    it("reads as before when the import wasn't planned so, the page can't tell, or the day is over", () => {
      expect(importsDoneText(DAY, NOW, ZONE)).toBeNull();
      expect(importsDoneText(null, NOW, ZONE)).toBeNull();
      expect(importsDoneText({ ...DAY, fillsCap: true }, Date.parse(RESETS), ZONE)).toBeNull();
    });
  });

  it("the add sheet, home and the share page, which never send an import, never call it the library's limit", () => {
    expect(sheetLimitText(CAP, NOW, ZONE)).toEqual({ icon: "pause", text: "Couldn't save: you've reached the daily limit of new items. You can save again from 1:00 AM tomorrow." });
    expect(rowLimitText(CAP, NOW, ZONE)).toEqual({ icon: "pause", text: "You've reached the daily limit of new items. You can save again from 1:00 AM tomorrow." });
    expect(shareLimitView(CAP, NOW, ZONE)).toEqual({ icon: "pause", heading: "Today's saving limit is reached", paragraph: "Nothing was saved. Share it again from 1:00 AM tomorrow." });
  });

  it("never says share or cap", () => {
    const words = [
      note(saved(0), 400)?.text,
      note(saved(12), 400)?.text,
      note(saved(43), 400)?.text,
      limitEnd(CAP, { total: 400, saved: 40, left: 360 }, NOW, ZONE, DAY).paragraph,
      limitEnd(CAP, { total: 400, saved: 40, left: 360 }, NOW, ZONE).paragraph,
      importsDoneText({ ...DAY, fillsCap: true }, NOW, ZONE),
    ];
    for (const text of words) {
      expect(text).toBeTruthy();
      expect(text).not.toMatch(/share|\bcap\b/i);
    }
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

  it("a row on home: an image refused for space, with the info icon (USE-172)", () => {
    const view = rowLimitText(FULL, NOW, ZONE);
    expect({ ...view, text: plain(view.text) }).toEqual({ icon: "info", text: "There isn't enough space left for images (25 MB). Delete images you don't need to make room." });
    // The size and its unit never break across two lines.
    expect(view.text).toContain("25\u00a0MB");
    expect(rowLimitText({ outcome: "storage_full", limitBytes: null }, NOW, ZONE).text).toBe("There isn't enough space left for images. Delete images you don't need to make room.");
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
