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
