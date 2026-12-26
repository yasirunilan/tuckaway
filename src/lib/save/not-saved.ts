import { BUSY_MORE_TEXT } from "@/lib/auth/busy-words";
import { rowSlowDownText } from "@/lib/limits/slow-down";
import { rowLimitText, type TimeOptions } from "@/lib/limits/words";

import type { RowError } from "./state";

// A row on home whose save failed: why, in words, and whether "Try again" is
// offered (docs/DESIGN.md, "Saving feels instant (USE-172)", section 6). The
// reasons are fixed words, or the limits' words with the reply's numbers and
// times. Nothing that was added and nothing else from a reply goes into them.

/** The status line's icon: the error icon in `danger`, the pause or the clock in `pending`, or the info icon in `foreground`. */
export type NotSavedIcon = "error" | "pause" | "clock" | "info";

export type NotSavedView = {
  icon: NotSavedIcon;
  reason: string;
  /** Only where another try could work. Never tried by itself: only a press sends it again. */
  retry: boolean;
};

// The share page's words for the same causes (src/lib/share/screen.ts), not
// its "Your phone is offline.", since home also runs on a computer.
const REASONS = {
  failed: "Tuckaway couldn't be reached. Check your connection and try again.",
  server: "Something went wrong on our side. Try again.",
  refused: "Tuckaway couldn't save it just now. Try again.",
  rejected: "Tuckaway refused it, and trying again won't help.",
} as const;

/** Whether `at`, an ISO time from a reply, has come. */
const passed = (at: string, now: number) => now >= Date.parse(at);

/**
 * `now`: when the row is drawn. It decides "today" or "tomorrow", and
 * whether a wait for the day is over, after which "Try again" is offered.
 */
export function notSavedView(error: RowError, now: number, options: TimeOptions = {}): NotSavedView {
  // Tuckaway is busy (USE-162), decided first: B6's sentences, never a
  // limit's or a failure's words, and never red. Only a press sends it
  // again, as the sheet's Save did.
  if (typeof error !== "string" && error.outcome === "session_busy") return { icon: "clock", reason: BUSY_MORE_TEXT, retry: true };
  if (typeof error === "string") return { icon: "error", reason: REASONS[error], retry: error !== "rejected" };
  if (error.outcome === "slow_down") {
    const view = rowSlowDownText(error.slowDown, now, options);
    // A minute's refusal offers "Try again" at once, as the sheet's Save did.
    return { icon: view.icon, reason: view.text, retry: !error.slowDown.forTheDay || passed(error.slowDown.resetsAt, now) };
  }
  const view = rowLimitText(error, now, options);
  if (error.outcome === "daily_limit" || error.outcome === "import_cap") return { icon: view.icon, reason: view.text, retry: passed(error.resetsAt, now) };
  // Room can be made at once, by deleting.
  return { icon: view.icon, reason: view.text, retry: true };
}

/** What home's status region says when a row turns "Not saved". */
export function notSavedAnnouncement(error: RowError, now: number, options: TimeOptions = {}): string {
  return `Not saved. ${notSavedView(error, now, options).reason}`;
}
