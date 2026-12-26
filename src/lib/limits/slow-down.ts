import { savedSentence } from "@/lib/export/copy";

import { localTime } from "./limits";
import type { TimeOptions } from "./words";

// The browser's side of the request limits (USE-116): reading a 429
// `slow_down`, and its words, word for word from docs/DESIGN.md, "Limits",
// section 7. The server's side is ./requests.ts.
//
// A wait of a minute or less is "one minute": the import, the share page and
// the export wait for it and carry on by themselves, and every other place
// asks the person to try again. A longer wait is "for the day": nothing waits
// and nothing offers "Try again", and the words give the time it works again.
//
// Home's asks about its waiting rows (the `status` kind, USE-336) have no
// words: a refused ask shows nothing, and home asks again after the wait.

/** The longest wait that is still "a minute". */
export const MINUTE_SECONDS = 60;

/**
 * A request turned away for the account's request limits. `retryAfter` is in
 * whole seconds; `resetsAt` is when it works again, as an ISO time; `at` is
 * when the refusal arrived, which decides whether that time is "today" or
 * "tomorrow" without reading the clock while a screen draws.
 */
export type SlowDown = { retryAfter: number; resetsAt: string; forTheDay: boolean; at: number };

function seconds(value: unknown): number | null {
  const number = typeof value === "string" && /^\d{1,10}$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? Math.max(1, number) : null;
}

/**
 * The refusal in a reply, or null when it is not one: a 429 whose body says
 * `slow_down`. The wait is the `Retry-After` header, else the body's
 * `retryAfter`, else a minute.
 */
export function parseSlowDown(status: number, retryAfterHeader: string | null, body: unknown, now: number): SlowDown | null {
  if (status !== 429 || (body as { error?: unknown } | null)?.error !== "slow_down") return null;
  const wait = seconds(retryAfterHeader) ?? seconds((body as { retryAfter?: unknown }).retryAfter) ?? MINUTE_SECONDS;
  return { retryAfter: wait, resetsAt: new Date(now + wait * 1000).toISOString(), forTheDay: wait > MINUTE_SECONDS, at: now };
}

/** The refusal in a response, read from a copy so the caller can still read the body. Null for any other reply. */
export async function readSlowDown(response: Response, now: number): Promise<SlowDown | null> {
  if (response.status !== 429) return null;
  try {
    return parseSlowDown(response.status, response.headers.get("retry-after"), await response.clone().json(), now);
  } catch {
    return null;
  }
}

/**
 * What the request was for, as the day's words name it. "loading images" and
 * "images" are the image limit's (USE-130): a picture on the item page, and
 * an export stopped while it downloads images.
 */
export type RequestUse = "searching" | "loading items" | "loading images" | "exporting" | "images";

export const MINUTE_TEXT = "Too many requests at once. Wait a minute, then try again.";

/** "You've reached today's limit for searching. It works again from 01:00 tomorrow." */
export function dayText(use: RequestUse, slowDown: SlowDown, options: TimeOptions = {}): string {
  return `You've reached today's limit for ${use}. It works again from ${localTime(slowDown.resetsAt, slowDown.at, options)}.`;
}

/** The words where the item page's data is loaded: home's "Show more", "Check now" and "Show all". */
export function itemDataText(slowDown: SlowDown, options: TimeOptions = {}): string {
  return slowDown.forTheDay ? dayText("loading items", slowDown, options) : MINUTE_TEXT;
}

/** The words under the item page's picture, turned away by the image limit (USE-130). */
export function pictureText(slowDown: SlowDown, options: TimeOptions = {}): string {
  return slowDown.forTheDay ? dayText("loading images", slowDown, options) : MINUTE_TEXT;
}

/** Search's block in place of the results: heading, paragraph, and whether "Try again" is offered. */
export function searchSlowDownView(slowDown: SlowDown, options: TimeOptions = {}): { heading: string; paragraph: string; retry: boolean } {
  if (!slowDown.forTheDay) return { heading: "Too many searches", paragraph: "Wait a minute, then try again.", retry: true };
  return { heading: "Too many searches today", paragraph: `Search works again from ${localTime(slowDown.resetsAt, slowDown.at, options)}.`, retry: false };
}

/**
 * The add sheet's error slot, in a sheet that came back to copy first
 * (USE-172). The day's carries the pause icon; the minute's stays in the slot
 * as an error.
 */
export function sheetSlowDownText(slowDown: SlowDown, options: TimeOptions = {}): { icon: "pause" | "error"; text: string } {
  if (!slowDown.forTheDay) return { icon: "error", text: "Couldn't save: too many requests at once. Wait a minute, then try again." };
  return { icon: "pause", text: `Couldn't save: too many requests from your account today. You can save again from ${localTime(slowDown.resetsAt, slowDown.at, options)}.` };
}

/**
 * Why a row on home is "Not saved" for too many requests (USE-172): the
 * sheet's words without their opening "Couldn't save:", which the row's
 * status says. The day's carries the pause icon; the minute's is an error,
 * as any refusal for now. `now`: when it is shown, so a row kept past
 * midnight says "today".
 */
export function rowSlowDownText(slowDown: SlowDown, now: number, options: TimeOptions = {}): { icon: "pause" | "error"; text: string } {
  if (!slowDown.forTheDay) return { icon: "error", text: "Too many requests at once. Wait a minute, then try again." };
  return { icon: "pause", text: `Too many requests from your account today. You can save again from ${localTime(slowDown.resetsAt, now, options)}.` };
}

/** The share page while it waits a minute by itself, and what it says once. */
export const SHARE_WAITING_TEXT = "Too many requests at once. This saves by itself in a minute.";
export const SHARE_WAITING_STATUS = "Waiting a minute, then saving.";

/** The share page's "Not saved" state for the day's limit. */
export function shareSlowDownView(slowDown: SlowDown, options: TimeOptions = {}): { heading: string; paragraph: string } {
  return {
    heading: "This wasn't saved",
    paragraph: `Tuckaway has had too many requests from your account today. Share it again from ${localTime(slowDown.resetsAt, slowDown.at, options)}.`,
  };
}

/** The import's note under its counts while it waits a minute by itself, and what it says once. */
export const IMPORT_WAITING_TEXT = "Too many requests at once. The import carries on by itself in a minute.";
export const IMPORT_WAITING_STATUS = "Import waiting a minute.";

/** The export's note under its counts while it waits a minute by itself, and what it says once. */
export const EXPORT_WAITING_TEXT = "Too many requests at once. The export carries on by itself in a minute.";
export const EXPORT_WAITING_STATUS = "Export waiting a minute.";

/** The export's counting step, refused: the words in its error line, and whether "Try again" is offered. */
export function exportCountingText(slowDown: SlowDown, options: TimeOptions = {}): { text: string; retry: boolean } {
  const start = "Couldn't count what you've saved.";
  if (!slowDown.forTheDay) return { text: `${start} ${MINUTE_TEXT}`, retry: true };
  return { text: `${start} ${dayText("exporting", slowDown, options)}`, retry: false };
}

/**
 * The export's stopped state for the day's limit. `saved` is the parts
 * already saved, in order; none is "Nothing was saved". `limit` is which
 * limit stopped it: the export's own requests, or the image limit while it
 * downloaded images (USE-130).
 */
export function exportStoppedView(
  saved: number,
  slowDown: SlowDown,
  options: TimeOptions = {},
  limit: "exporting" | "images" = "exporting",
): { heading: string; paragraph: string; alert: string } {
  const time = localTime(slowDown.resetsAt, slowDown.at, options);
  const heading = "Export stopped for today";
  if (saved <= 0) {
    return {
      heading,
      paragraph: `Nothing was saved. You've reached today's limit for ${limit}. Start the export again from ${time}.`,
      alert: "Export stopped. Nothing was saved.",
    };
  }
  return {
    heading,
    paragraph: `${savedSentence(saved)} You've reached today's limit for ${limit}. Start the export again from ${time}; it begins from part 1.`,
    alert: `Export stopped. ${savedSentence(saved)}`,
  };
}
