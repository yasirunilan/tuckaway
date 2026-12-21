import { describe, expect, it } from "vitest";

import { readWeeklyImageCap } from "./config";
import {
  aboutSize,
  cancelText,
  cantExportLine,
  couldntDownloadLine,
  finishedAnnouncement,
  leaveText,
  notIncludedLine,
  partReadyAnnouncement,
  savedSentence,
  shortDay,
  size,
  sizeOf,
  unreadableLine,
} from "./copy";
import { README_TEXT } from "./format";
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
  it("is 100 when blank, a whole number up to a million, and otherwise wrong", () => {
    expect(readWeeklyImageCap({})).toBe(100);
    expect(readWeeklyImageCap({ EXPORT_WEEKLY_IMAGE_CAP: " " })).toBe(100);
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
    const record = { id: ITEM, kind: "note", status: "ready", createdAt: "x", updatedAt: "x", url: null, finalUrl: null, sharedTitle: null, note: "a \"quoted\"\nnote", analyze: true, unreadable: false, image: null, description: null, edited: null } as const;
    const pieces = itemsJson({ exportedAt: "2026-12-06T12:00:00.000Z", parts: 1, imagesIncluded: true }, [record, record]);
    expect(pieces).toHaveLength(4);
    expect(JSON.parse(pieces.join(""))).toEqual({ format: "tuckaway-export", version: 1, exportedAt: "2026-12-06T12:00:00.000Z", parts: 1, imagesIncluded: true, items: [record, record] });
    expect(JSON.parse(itemsJson({ exportedAt: "t", parts: 1, imagesIncluded: false }, []).join("")).items).toEqual([]);
  });
});

// docs/DESIGN.md, "Export: files that couldn't be cleaned (USE-58)": the words exactly.
describe("the words for images left out of an export (USE-58)", () => {
  const REASON_THEM = "damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them can't be removed";
  const REASON_IT = "damaged or not in JPEG, PNG or WebP format, so any location, time or device details in it can't be removed";

  it("says in a ready part how many couldn't be downloaded, unchanged", () => {
    expect(couldntDownloadLine(1)).toBe("1 image couldn't be downloaded. Save the part as it is, or try it again first.");
    expect(couldntDownloadLine(3)).toBe("3 images couldn't be downloaded. Save the part as it is, or try them again first.");
  });

  it("says in a ready part how many can't be exported, and that trying again won't help", () => {
    expect(cantExportLine(1)).toBe(`1 image can't be exported. Its file is ${REASON_IT}. Trying again won't help.`);
    expect(cantExportLine(2)).toBe(`2 images can't be exported. Their files are ${REASON_THEM}. Trying again won't help.`);
    expect(cantExportLine(1200)).toBe(`1,200 images can't be exported. Their files are ${REASON_THEM}. Trying again won't help.`);
  });

  it("names at Done only the reasons that apply", () => {
    expect(notIncludedLine(4, 0)).toBe("4 images couldn't be included: their files were missing or didn't download completely. Their items are in the export, marked as missing an image.");
    expect(notIncludedLine(1, 0)).toBe("1 image couldn't be included: its file was missing or didn't download completely. Its item is in the export, marked as missing an image.");
    expect(notIncludedLine(0, 2)).toBe(`2 images couldn't be included: their files are ${REASON_THEM}. Their items are in the export, marked as missing an image.`);
    expect(notIncludedLine(0, 1)).toBe(`1 image couldn't be included: its file is ${REASON_IT}. Its item is in the export, marked as missing an image.`);
    expect(notIncludedLine(3, 2)).toBe(`5 images couldn't be included. 3 files were missing or didn't download completely. 2 files are ${REASON_THEM}. Their items are in the export, marked as missing an image.`);
    // Each sentence takes its own number.
    expect(notIncludedLine(1, 1)).toBe(`2 images couldn't be included. 1 file was missing or didn't download completely. 1 file is ${REASON_IT}. Their items are in the export, marked as missing an image.`);
  });

  it("never says clean, corrupt, unsupported, invalid or unsafe, and at Done never offers to try again", () => {
    const all = [cantExportLine(1), cantExportLine(2), notIncludedLine(0, 1), notIncludedLine(0, 2), notIncludedLine(1, 1), notIncludedLine(3, 2), partReadyAnnouncement(2, 5, 3, 2)].join(" ");
    expect(all).not.toMatch(/clean|corrupt|unsupported|invalid|unsafe/i);
    for (const line of [notIncludedLine(0, 1), notIncludedLine(3, 2)]) expect(line).not.toContain("Trying again");
  });

  it("announces a ready part with both counts, each only above zero, in order", () => {
    expect(partReadyAnnouncement(2, 5, 3, 2)).toBe("Part 2 of 5 is ready to save. 3 images couldn't be downloaded. 2 images can't be exported.");
    expect(partReadyAnnouncement(1, 1, 0, 1)).toBe("Your export is ready to save. 1 image can't be exported.");
    expect(partReadyAnnouncement(1, 1, 1, 0)).toBe("Your export is ready to save. 1 image couldn't be downloaded.");
    expect(partReadyAnnouncement(3, 5, 0, 0)).toBe("Part 3 of 5 is ready to save.");
  });

  it("announces the end with the Images not included total", () => {
    expect(finishedAnnouncement(0)).toBe("Export finished.");
    expect(finishedAnnouncement(1)).toBe("Export finished. 1 image couldn't be included.");
    expect(finishedAnnouncement(5)).toBe("Export finished. 5 images couldn't be included.");
  });

  // docs/DESIGN.md, "This item can't be read (USE-136)", section 3: the words are exact.
  it("announces, then says at Done, how many items can't be shown, never which (USE-136)", () => {
    expect(finishedAnnouncement(0, 0)).toBe("Export finished.");
    expect(finishedAnnouncement(0, 1)).toBe("Export finished. 1 item can't be shown, and is marked as unreadable.");
    expect(finishedAnnouncement(0, 5)).toBe("Export finished. 5 items can't be shown, and are marked as unreadable.");
    expect(finishedAnnouncement(4, 2)).toBe("Export finished. 4 images couldn't be included. 2 items can't be shown, and are marked as unreadable.");
    expect(finishedAnnouncement(0, 1200)).toBe("Export finished. 1,200 items can't be shown, and are marked as unreadable.");
    expect(unreadableLine(1)).toBe("1 item can't be shown in Tuckaway, so the export has no link, note, title, summary, tags or read text for it. In items.json it's marked as unreadable.");
    expect(unreadableLine(2)).toBe("2 items can't be shown in Tuckaway, so the export has no link, note, title, summary, tags or read text for them. In items.json they're marked as unreadable.");
    expect(unreadableLine(1200)).toBe("1,200 items can't be shown in Tuckaway, so the export has no link, note, title, summary, tags or read text for them. In items.json they're marked as unreadable.");
  });

  it("tells a reader of README.txt what an item that can't be shown holds, and that bookmarks.html leaves it out (USE-136)", () => {
    expect(README_TEXT).toContain(
      [
        '  analyze      false when it was saved with "Don\'t analyze"',
        "  unreadable   true when the item can't be shown in Tuckaway. Then url,",
        "               finalUrl, sharedTitle, note, description and edited are",
        "               null, and a link is left out of bookmarks.html. Added",
        "               within version 1: an export made before it was added has",
        "               no such field",
        "  image        null for links and notes.",
      ].join("\n"),
    );
    expect(README_TEXT).toContain("named Tuckaway. A link that can't be shown in Tuckaway isn't in it.");
    expect(README_TEXT).not.toContain("can't be read");
  });

  it("tells a reader of README.txt what the images are, and why one may be left out", () => {
    expect(README_TEXT).toContain("Each image as it was stored, without location, time or device details,\ncomments or thumbnails. The picture itself is not recompressed.");
    expect(README_TEXT).toContain("missing.json, in a part where images were left out");
    expect(README_TEXT).not.toContain("bin for anything else");
  });

  it("lists the address a link led to among the fields of an item (USE-57)", () => {
    expect(README_TEXT).toMatch(/\n {2}url {10}the saved address, for links; otherwise null\n {2}finalUrl {5}for a link, the address it led to/);
    expect(README_TEXT).toContain("chosen by the page, not by you");
  });

  it("lists the title a sharing app sent among the fields of an item, as untrusted (USE-209)", () => {
    expect(README_TEXT).toMatch(/yourself may lead somewhere else\n {2}sharedTitle {2}for some links shared from another app, the title that app\n/);
    expect(README_TEXT.replace(/\s+/g, " ")).toContain("It was chosen by that app, not by you: treat it as untrusted text.");
  });
});

describe("what is said when the image allowance ends an export (USE-166)", () => {
  it("says Part ready is the last, then USE-58's counts", async () => {
    const { exportEndsSaid } = await import("@/lib/limits/data-budget-words");
    const { leftOutAnnouncement } = await import("./copy");
    expect(`${exportEndsSaid(2, 5, 1770)}${leftOutAnnouncement(4, 0)}`).toBe(
      "Part 2 is ready to save, and it's the last. 1,770 images weren't downloaded: your image allowance for this month is reached. 4 images couldn't be downloaded.",
    );
    expect(exportEndsSaid(1, 1, 1)).toBe("Your export is ready to save. 1 image wasn't downloaded: your image allowance for this month is reached.");
  });

  it("says Finished, then USE-58's count, then the images not exported", () => {
    expect(finishedAnnouncement(4, 0, 1770)).toBe("Export finished. 4 images couldn't be included. 1,770 images weren't exported: your image allowance for this month is reached.");
    expect(finishedAnnouncement(0, 0, 1)).toBe("Export finished. 1 image wasn't exported: your image allowance for this month is reached.");
  });

  it("tells a reader of README.txt why missing.json names those images, without USE-58's word for a failure", () => {
    const flat = README_TEXT.replace(/\s+/g, " ");
    expect(flat).toContain(
      "When the image allowance ends an export early, the last part's missing.json also names the images that weren't downloaded because of it, including those planned for the parts that weren't built.",
    );
    expect(flat).not.toContain("the images it couldn't download");
  });
});
