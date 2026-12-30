// "Just now", "5 minutes ago", "Yesterday", "12 Nov". The steps go by time
// passed, not by the calendar, so the server and the browser agree on all but
// the date, which needs a time zone.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Written out, because month abbreviations differ between JavaScript engines
// ("Sep" and "Sept") and the server's text must match the browser's.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dateParts(time: number, timeZone: string | undefined): { day: number; month: number; year: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "numeric", year: "numeric", timeZone }).formatToParts(time);
  const part = (type: string) => Number(parts.find((found) => found.type === type)?.value);
  return { day: part("day"), month: part("month"), year: part("year") };
}

/** `timeZone` undefined means the device's own. */
export function relativeTime(createdAt: string, now: number, timeZone?: string): string {
  const then = Date.parse(createdAt);
  if (!Number.isFinite(then)) return "";
  // A device clock that runs behind would otherwise show a negative wait.
  const passed = Math.max(0, now - then);
  if (passed < MINUTE) return "Just now";
  if (passed < HOUR) {
    const minutes = Math.floor(passed / MINUTE);
    return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  }
  if (passed < DAY) {
    const hours = Math.floor(passed / HOUR);
    return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  }
  if (passed < 2 * DAY) return "Yesterday";
  if (passed < 7 * DAY) return `${Math.floor(passed / DAY)} days ago`;

  const date = dateParts(then, timeZone);
  const text = `${date.day} ${MONTHS[date.month - 1]}`;
  return date.year === dateParts(now, timeZone).year ? text : `${text} ${date.year}`;
}

/**
 * `relativeTime`'s words inside a sentence, as in "Saved just now" or "Saved
 * yesterday" (USE-207): its two answers that start with a capital letter,
 * lower-cased. Numbers and months are kept as they are.
 */
export function midSentence(words: string): string {
  return words === "Just now" || words === "Yesterday" ? words.toLowerCase() : words;
}

/**
 * `relativeTime`'s words in a sentence that says when something was done, as
 * in "A link shared 2 hours ago wasn't saved" (USE-402). A date has "on"
 * before it: "A link shared on 21 Dec wasn't saved".
 */
export function whenInSentence(at: string, now: number, timeZone?: string): string {
  const words = midSentence(relativeTime(at, now, timeZone));
  return /^\d+ [A-Z]/.test(words) ? `on ${words}` : words;
}
