import { describe, expect, it } from "vitest";

import { readWeeklyImageCap } from "./config";
import { aboutSize, cancelText, leaveText, savedSentence, shortDay, size, sizeOf } from "./copy";
import { itemsJson, partFileName } from "./format";
import { exportLogLine } from "./log";

const ITEM = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const USER = "11111111-1111-4111-8111-111111111111";

describe("the export log", () => {
  it("keeps only allow-listed outcomes and whole-export counts", () => {
    const line = exportLogLine({
      event: "export_links",
      outcome: "ok",
      linked: 20,
      ms: 12,
      // None of these is in the allow-list, whatever a caller passes.
      ...({ itemId: ITEM, userId: USER, link: "https://storage.example/x?token=t", title: "A title", path: `${USER}/${ITEM}.png`, error: "duplicate key (id)=(x)" } as object),
    });
    expect(JSON.parse(line)).toEqual({ source: "export", event: "export_links", outcome: "ok", linked: 20, ms: 12 });
  });

  it("drops a value of the wrong shape", () => {
    expect(JSON.parse(exportLogLine({ event: "export_plan", outcome: `ok ${ITEM}`, items: -1, images: 1.5 }))).toEqual({ source: "export", event: "export_plan" });
  });
});

describe("the weekly cap setting", () => {
  it("is 4,000 when blank, a whole number up to a million, and otherwise wrong", () => {
    expect(readWeeklyImageCap({})).toBe(4000);
    expect(readWeeklyImageCap({ EXPORT_WEEKLY_IMAGE_CAP: " " })).toBe(4000);
    expect(readWeeklyImageCap({ EXPORT_WEEKLY_IMAGE_CAP: "0" })).toBe(0);
    expect(readWeeklyImageCap({ EXPORT_WEEKLY_IMAGE_CAP: "1000000" })).toBe(1_000_000);
    for (const value of ["-1", "1.5", "1e3", "1000001", "lots"]) expect(readWeeklyImageCap({ EXPORT_WEEKLY_IMAGE_CAP: value })).toBeNull();
  });
});

describe("the export's own words and names", () => {
  it("writes sizes in decimal units", () => {
    expect(size(999_999)).toBe("under 1 MB");
    expect(size(246_400_000)).toBe("246 MB");
    expect(size(1_020_000_000)).toBe("1.02 GB");
    // Never "About under 1 MB".
    expect(aboutSize(400_000)).toBe("Under 1 MB");
    expect(aboutSize(41_000_000)).toBe("About 41 MB");
    expect(sizeOf(98_700_000, 246_000_000)).toBe("98 of 246 MB");
    expect(sizeOf(410_000_000, 1_020_000_000)).toBe("0.41 of 1.02 GB");
  });

  it("writes a day as on home, with the year only when it is not this one", () => {
    expect(shortDay("2026-12-13", "2026-12-06")).toBe("13 Dec");
    expect(shortDay("2027-01-02", "2026-12-30")).toBe("2 Jan 2027");
  });

  it("says which parts are saved", () => {
    expect(savedSentence(0)).toBe("Nothing has been saved yet.");
    expect(savedSentence(1)).toBe("Part 1 is saved.");
    expect(savedSentence(2)).toBe("Parts 1 and 2 are saved.");
    expect(savedSentence(4)).toBe("Parts 1, 2, 3 and 4 are saved.");
    expect(cancelText(2)).toBe("Parts 1 and 2 are saved. The rest of the export won't be built.");
    expect(leaveText(2, 5)).toBe("Parts 1 and 2 are saved. Part 3 isn't finished, and it and the parts after it will be lost. To get them, you'd start the export again from part 1.");
    expect(leaveText(1, 2)).toBe("Part 1 is saved. Part 2 isn't finished and will be lost. To get it, you'd start the export again from part 1.");
    expect(leaveText(4, 5)).toBe("Parts 1, 2, 3 and 4 are saved. Part 5 isn't finished and will be lost. To get it, you'd start the export again from part 1.");
    expect(leaveText(0, 5)).toBe("Nothing has been saved yet. If you leave, the export is lost and you'd start again from the beginning.");
    expect(leaveText(0, 1)).toBe("Your export isn't saved yet. If you leave, it's lost and you'd start again.");
  });

  it("names files with a date and part numbers only", () => {
    expect(partFileName("2026-12-06", 1, 1)).toBe("tuckaway-export-2026-12-06.zip");
    expect(partFileName("2026-12-06", 2, 5)).toBe("tuckaway-export-2026-12-06-part-2-of-5.zip");
  });

  it("writes items.json as one valid document, a piece per item", () => {
    const record = { id: ITEM, kind: "note", status: "ready", createdAt: "x", updatedAt: "x", url: null, note: "a \"quoted\"\nnote", analyze: true, image: null, description: null } as const;
    const pieces = itemsJson({ exportedAt: "2026-12-06T12:00:00.000Z", parts: 1, imagesIncluded: true }, [record, record]);
    expect(pieces).toHaveLength(4);
    expect(JSON.parse(pieces.join(""))).toEqual({ format: "tuckaway-export", version: 1, exportedAt: "2026-12-06T12:00:00.000Z", parts: 1, imagesIncluded: true, items: [record, record] });
    expect(JSON.parse(itemsJson({ exportedAt: "t", parts: 1, imagesIncluded: false }, []).join("")).items).toEqual([]);
  });
});
