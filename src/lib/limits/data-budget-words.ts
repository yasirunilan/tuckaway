import { localDateTime } from "./limits";
import type { TimeOptions } from "./words";

// The words for each account's image allowance, word for word from
// docs/DESIGN.md, "Image allowance (USE-166)". One term, "image allowance";
// "reached", never "used up"; "a month" and "this month", always beside the
// exact time it starts again. Every figure comes from the server
// (`data_budget_for_me()` or the image route's 429), in decimal MB, because
// the owner's number is 300,000,000 bytes. A `time` of null is the server's
// render: the clause holding the time is left out, and the browser adds it.

const n = (value: number) => value.toLocaleString("en-GB");
// Between a size and its unit, so "300 MB" never breaks across two lines.
const NBSP = "\u00a0";
const MB = 1_000_000;

/** The allowance in whole decimal MB ("300 MB"). */
export function allowanceMb(budgetBytes: number): string {
  return `${n(Math.floor(budgetBytes / MB))}${NBSP}MB`;
}

/**
 * An amount counted against the allowance, in whole decimal MB, rounded
 * down so the allowance never looks reached before it is: "0 MB", "under
 * 1 MB", "120 MB". Never clamped: "302 MB" over a 300 MB allowance.
 */
export function countedMb(bytes: number): string {
  if (bytes <= 0) return `0${NBSP}MB`;
  if (bytes < MB) return `under 1${NBSP}MB`;
  return `${n(Math.floor(bytes / MB))}${NBSP}MB`;
}

/** "about 120 MB", or "under 1 MB" without "about", which would read twice. */
function aboutMb(bytes: number): string {
  const text = countedMb(bytes);
  return text.startsWith("under") ? text : `about ${text}`;
}

/** `resetsAt` in the browser's own time ("5:30 on 24 January", "19:00 today"). */
export function allowanceTime(resetsAt: string, now: number, options: TimeOptions = {}): string {
  return localDateTime(resetsAt, now, options);
}

/** The definition, said wherever the term first appears on a screen. */
export function allowanceDefinition(budgetBytes: number): string {
  return `Each account has an image allowance of ${allowanceMb(budgetBytes)} a month for loading and reading images, and yours is reached.`;
}

const REACHED = "Your image allowance for this month is reached.";

export type NoticeLines = { line1: string; line2: string };

/** Home's notice and Settings' (section 1 and 11). */
export function homeNotice(budgetBytes: number, time: string | null): NoticeLines {
  return {
    line1: time ? `Images are paused until ${time}` : "Images are paused",
    line2: `${allowanceDefinition(budgetBytes)} Your images are kept and load again then. Saving, notes, links and search work as usual, and new images are read after that, with nothing for you to do.`,
  };
}

/** The item page's line under a picture refused for the allowance (section 3). The time always comes with the 429. */
export function itemImageLine(time: string): string {
  return `${REACHED} This image loads again from ${time}.`;
}

/** The item page's notice for an image waiting to be read (section 4). */
export function readingNotice(budgetBytes: number, time: string | null): NoticeLines {
  return {
    line1: time ? `Reading images is paused until ${time}` : "Reading images is paused",
    line2: `${allowanceDefinition(budgetBytes)} This image is kept and read after that, with nothing for you to do.`,
  };
}

/** The line before "Try again" on a failed image, or "Analyze this" on one not analyzed (section 5). */
export function beforePressLine(press: "try_again" | "analyze", time: string | null): string {
  if (!time) return REACHED;
  const doing = press === "try_again" ? "If you try again now" : "If you analyze it now";
  return `${REACHED} ${doing}, this image is read after ${time}.`;
}

/** Said in the item page's status region after "Try again" or "Analyze this" queues an image (section 5). */
export function readingPausedSaid(time: string): string {
  return `Reading images is paused until ${time}.`;
}

/** The Android share page's line after an image is saved (section 7). */
export function shareLine(time: string): string {
  return `Your image allowance for this month is reached, so this image is read after ${time}.`;
}

// --- Screenshot import (section 9) -----------------------------------------

/** The note before starting an analyzed import. It replaces the estimate note. */
export function importNote(time: string): string {
  return `Your image allowance for this month is reached, so these are imported now and read after ${time}.`;
}

/**
 * The reading block's notice. `days`: the estimate in whole days, or null
 * for none, which leaves its clause out.
 */
export function importReadingNotice(budgetBytes: number, waiting: number, days: number | null, time: string | null): NoticeLines {
  const estimate = days === null ? "" : `, which may take about ${days === 1 ? "a day" : `${n(days)} days`}`;
  const rest = waiting === 1 ? `The 1 waiting is read after that by itself${estimate}.` : `The ${n(waiting)} waiting are read after that by themselves${estimate}.`;
  return {
    line1: time ? `Reading images is paused until ${time}` : "Reading images is paused",
    line2: `${allowanceDefinition(budgetBytes)} ${rest} You can close this screen.`,
  };
}

/** The Start page's note about imported images waiting. */
export function importStartNote(waiting: number, time: string | null): string {
  if (waiting === 1) return `1 imported image is waiting. ${time ? `Reading it is paused until ${time}.` : "Reading it is paused."}`;
  return `${n(waiting)} imported images are waiting. ${time ? `Reading them is paused until ${time}.` : "Reading them is paused."}`;
}

/** Announced once a visit on the import page. */
export function importPausedSaid(time: string): string {
  return `Reading images paused until ${time}.`;
}

// --- Export (section 10) ----------------------------------------------------

/** 10a: before starting, with the allowance already reached. */
export function exportReachedNotice(budgetBytes: number, time: string): NoticeLines {
  return {
    line1: `Images can be exported again from ${time}`,
    line2: `${allowanceDefinition(budgetBytes)} Your items, notes and links can be exported now.`,
  };
}

export const EXPORT_WITHOUT_IMAGES = "Export without images";
export const EXPORT_WITHOUT_IMAGES_LINE = "Your items, notes and links, in one file. Images aren't included, so this doesn't use your image allowance.";

/** 10b: before starting, when the export's images may not fit in what is left. */
export function exportMayNotFit(leftBytes: number, neededBytes: number): string {
  return `Your image allowance has ${aboutMb(Math.max(0, leftBytes))} left this month, and the images in this export need ${aboutMb(neededBytes)}. If it runs out, the export finishes without the rest of the images.`;
}

export const NOT_EXPORTED_YET = "Not exported yet";

/** 10c: Part ready's heading when the allowance ended the export. One planned part keeps "Your export is ready". */
export function exportEndsHeading(part: number, plannedParts: number): string {
  return plannedParts === 1 ? "Your export is ready" : `Your export ends with part ${n(part)}`;
}

/** 10c: Part ready's paragraph when the allowance ended the export. */
export function exportEndsParagraph(plannedParts: number): string {
  return plannedParts === 1
    ? "Save it now. Your image allowance for this month was reached while it was built."
    : "Your image allowance for this month was reached while this part was built. Save it to finish the export.";
}

/** 10c: the line under the rows, in Part ready and in Done. */
export function exportNotDownloadedLine(count: number, time: string): string {
  const head =
    count === 1
      ? "1 image wasn't downloaded because your image allowance for this month is reached. Its item is in the export, marked as missing an image."
      : `${n(count)} images weren't downloaded because your image allowance for this month is reached. Their items are in the export, marked as missing an image.`;
  return `${head} Images can be exported again from ${time}: start a new export then.`;
}

/** 10c: Done's second sentence, for the parts after the last one built. Empty when none was left out. */
export function partsNotBuilt(lastBuilt: number, plannedParts: number): string {
  if (lastBuilt >= plannedParts) return "";
  const first = lastBuilt + 1;
  return first === plannedParts ? `Part ${n(first)} wasn't built.` : `Parts ${n(first)} to ${n(plannedParts)} weren't built.`;
}

const notDownloaded = (count: number) => (count === 1 ? "1 image wasn't downloaded" : `${n(count)} images weren't downloaded`);

/** 10c: announced at Part ready when the allowance ended the export. USE-58's counts follow it. */
export function exportEndsSaid(part: number, plannedParts: number, count: number): string {
  const first = plannedParts === 1 ? "Your export is ready to save." : `Part ${n(part)} is ready to save, and it's the last.`;
  return `${first} ${notDownloaded(count)}: your image allowance for this month is reached.`;
}

/** 10c: added to "Export finished." after USE-58's count, with its leading space. */
export function exportFinishedSaid(count: number): string {
  return ` ${count === 1 ? "1 image wasn't exported" : `${n(count)} images weren't exported`}: your image allowance for this month is reached.`;
}

// --- Settings, Limits (section 11) ------------------------------------------

export const ALLOWANCE_LABEL = "Image allowance";

/** The row's value. Reached only when the server says so. */
export function allowanceValue(usedBytes: number, budgetBytes: number, reached: boolean): string {
  const of = `of ${allowanceMb(budgetBytes)}`;
  if (reached) return `Reached: ${aboutMb(usedBytes)} ${of}`;
  if (usedBytes <= 0) return `0${NBSP}MB ${of}`;
  if (usedBytes < MB) return `Under 1${NBSP}MB ${of}`;
  return `About ${countedMb(usedBytes)} ${of}`;
}

/** Line 3 under the rows. The server's render stops before the time. */
export function allowanceLine(time: string | null): string {
  const counts =
    "Image allowance counts each time Tuckaway loads one of your images for you to see or export, or reads one to describe it, including images deleted since. Images already on this device don't count again.";
  return time ? `${counts} It starts again at ${time}.` : counts;
}
