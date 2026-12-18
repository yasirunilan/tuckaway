import { exportFinishedSaid } from "@/lib/limits/data-budget-words";

// The export page's words that depend on numbers (docs/DESIGN.md, "Export
// (USE-46)"). Counts have thousands separators; sizes are decimal, as phones
// and computers show file sizes. Nothing here ever takes an item's id, title,
// address or file name.

const MB = 1_000_000;
const GB = 1_000_000_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const n = (value: number) => value.toLocaleString("en-GB");

/** "under 1 MB", "246 MB", "1.02 GB". */
export function size(bytes: number): string {
  if (bytes < MB) return "under 1 MB";
  if (bytes < 1000 * MB) return `${n(Math.round(bytes / MB))} MB`;
  return `${(bytes / GB).toFixed(2)} GB`;
}

/** A size not known exactly: "About 41 MB", but "Under 1 MB" rather than "About under 1 MB". */
export function aboutSize(bytes: number): string {
  return bytes < MB ? "Under 1 MB" : `About ${size(bytes)}`;
}

/** "98 of 246 MB", "0.41 of 1.02 GB": both in the unit of the total. */
export function sizeOf(done: number, total: number): string {
  if (total >= 1000 * MB) return `${(done / GB).toFixed(2)} of ${(total / GB).toFixed(2)} GB`;
  return `${n(Math.floor(done / MB))} of ${n(Math.max(1, Math.round(total / MB)))} MB`;
}

/** A UTC day (YYYY-MM-DD) as on home: "13 Dec", with the year only when it is not the year of `today` (the server's UTC day). */
export function shortDay(day: string, today: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const thisYear = Number(today.slice(0, 4));
  return `${date} ${MONTHS[month - 1]}${year === thisYear ? "" : ` ${year}`}`;
}

/** "1", "1 and 2", "1, 2 and 3". */
function partList(count: number): string {
  const numbers = Array.from({ length: count }, (_, index) => String(index + 1));
  return numbers.length <= 1 ? numbers.join("") : `${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
}

/** "Part 1 is saved.", "Parts 1 and 2 are saved.", or "Nothing has been saved yet." */
export function savedSentence(saved: number): string {
  if (saved <= 0) return "Nothing has been saved yet.";
  return saved === 1 ? "Part 1 is saved." : `Parts ${partList(saved)} are saved.`;
}

export const images = (count: number) => `${n(count)} ${count === 1 ? "image" : "images"}`;
export const items = (count: number) => `${n(count)} ${count === 1 ? "item" : "items"}`;

/** "Part 2 of 5", or for a single part the words the design gives instead. */
export function partOf(part: number, parts: number): string {
  return `Part ${part} of ${parts}`;
}

/** What the leave dialog says, by how far the export has come. */
export function leaveText(saved: number, parts: number): string {
  if (parts === 1) return "Your export isn't saved yet. If you leave, it's lost and you'd start again.";
  if (saved === 0) return "Nothing has been saved yet. If you leave, the export is lost and you'd start again from the beginning.";
  // The unfinished part is the last one: there are no parts after it.
  if (saved + 1 >= parts) return `${savedSentence(saved)} Part ${saved + 1} isn't finished and will be lost. To get it, you'd start the export again from part 1.`;
  return `${savedSentence(saved)} Part ${saved + 1} isn't finished, and it and the parts after it will be lost. To get them, you'd start the export again from part 1.`;
}

/** What the cancel dialog says. */
export function cancelText(saved: number): string {
  return saved === 0 ? "Nothing has been saved yet." : `${savedSentence(saved)} The rest of the export won't be built.`;
}

// Images left out of the export (docs/DESIGN.md, "Export: files that couldn't
// be cleaned (USE-58)"). Two reasons, counted apart: a download that did not
// arrive whole, which another try may fix, and a file that cannot be cleaned,
// which no try will. Counts and reasons only: never an id, title or name.

/** Part ready's line for images that couldn't be downloaded. */
export function couldntDownloadLine(count: number, canTry = true): string {
  // No other try is offered once the image allowance ended the export (USE-166).
  if (!canTry) return count === 1 ? "1 image couldn't be downloaded." : `${images(count)} couldn't be downloaded.`;
  return count === 1
    ? "1 image couldn't be downloaded. Save the part as it is, or try it again first."
    : `${images(count)} couldn't be downloaded. Save the part as it is, or try them again first.`;
}

/** Part ready's line for images whose files can't be cleaned. */
export function cantExportLine(count: number): string {
  return count === 1
    ? "1 image can't be exported. Its file is damaged or not in JPEG, PNG or WebP format, so any location, time or device details in it can't be removed. Trying again won't help."
    : `${images(count)} can't be exported. Their files are damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them can't be removed. Trying again won't help.`;
}

/**
 * Done's line under "Images not included", naming only the reasons that
 * apply. `missing`: the plan's missing images and those that couldn't be
 * downloaded. `notClean`: those that can't be exported.
 */
export function notIncludedLine(missing: number, notClean: number): string {
  const whose = (count: number) => (count === 1 ? "Its item is in the export, marked as missing an image." : "Their items are in the export, marked as missing an image.");
  if (notClean === 0) {
    return missing === 1
      ? `1 image couldn't be included: its file was missing or didn't download completely. ${whose(1)}`
      : `${images(missing)} couldn't be included: their files were missing or didn't download completely. ${whose(missing)}`;
  }
  if (missing === 0) {
    return notClean === 1
      ? `1 image couldn't be included: its file is damaged or not in JPEG, PNG or WebP format, so any location, time or device details in it can't be removed. ${whose(1)}`
      : `${images(notClean)} couldn't be included: their files are damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them can't be removed. ${whose(notClean)}`;
  }
  // Both reasons: the total first, then each with its own number.
  const lost = missing === 1 ? "1 file was missing or didn't download completely." : `${n(missing)} files were missing or didn't download completely.`;
  const unclean =
    notClean === 1
      ? "1 file is damaged or not in JPEG, PNG or WebP format, so any location, time or device details in it can't be removed."
      : `${n(notClean)} files are damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them can't be removed.`;
  return `${images(missing + notClean)} couldn't be included. ${lost} ${unclean} ${whose(missing + notClean)}`;
}

/** What a screen reader hears when a part is ready: then how many images couldn't be downloaded, and how many can't be exported. */
export function partReadyAnnouncement(part: number, parts: number, failed: number, notClean: number): string {
  const ready = parts === 1 ? "Your export is ready to save." : `${partOf(part, parts)} is ready to save.`;
  return `${ready}${leftOutAnnouncement(failed, notClean)}`;
}

/** USE-58's counts in an announcement, each only above zero, each with its leading space. */
export function leftOutAnnouncement(failed: number, notClean: number): string {
  const lost = failed > 0 ? ` ${images(failed)} couldn't be downloaded.` : "";
  const unclean = notClean > 0 ? ` ${images(notClean)} can't be exported.` : "";
  return `${lost}${unclean}`;
}

/**
 * What a screen reader hears when the export is finished. `notIncluded`: the
 * "Images not included" total. `unreadable`: items whose saved content can't
 * be read (USE-136), which are in items.json without it. `notExported`:
 * images the image allowance kept out (USE-166).
 */
export function finishedAnnouncement(notIncluded: number, unreadable = 0, notExported = 0): string {
  const lost = notIncluded > 0 ? ` ${images(notIncluded)} couldn't be included.` : "";
  // Images the image allowance kept out (USE-166), after USE-58's count.
  const held = notExported > 0 ? exportFinishedSaid(notExported) : "";
  const unshown = unreadable > 0 ? ` ${items(unreadable)} can't be shown, and ${unreadable === 1 ? "is" : "are"} marked as unreadable.` : "";
  return `Export finished.${lost}${held}${unshown}`;
}

/**
 * Done's line for items whose saved content can't be read (USE-136,
 * docs/DESIGN.md "This item can't be read (USE-136)"): they are in the
 * export, without what was saved in them. A count only, never which, and
 * apart from images left out. "Items" already counts them, so they have no
 * row of their own.
 */
export function unreadableLine(count: number): string {
  return count === 1
    ? "1 item can't be shown in Tuckaway, so the export has no link, note, title, summary, tags or read text for it. In items.json it's marked as unreadable."
    : `${items(count)} can't be shown in Tuckaway, so the export has no link, note, title, summary, tags or read text for them. In items.json they're marked as unreadable.`;
}
