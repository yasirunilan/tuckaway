import { localDateTime, localTime } from "@/lib/limits/limits";

// The create-account step's answers and words (USE-106). Kept apart from the
// server function's file, which may only export async functions, and safe
// for the browser. The wording is the designer's, accepted by the owner on
// 16 December 2026; see docs/DESIGN.md, "Create an account (USE-106)".

/**
 * What the server function answers to "Send code".
 * - `code`: go to the code step and ask for a code for `email`. The same for
 *   every address: one that was just made, one that already had an account,
 *   and one the step did not touch (threat 37).
 * - `form`: what was sent is wrong. Says nothing about any account.
 * - `refused`: sign-ups are closed (the owner's setting, `accounts_max = 0`)
 *   or the accounts are full, and both show the closed view; or new
 *   accounts have used their share of the sign-in emails (USE-104), which
 *   shows the full view with `resetsAt`. The same for every address.
 * - `refused` for `later`: the security check refused (USE-103), before the
 *   address was read. The same for every address; the step stays, with the
 *   "later" notice.
 * - `failed`: no usable answer.
 */
export type SignUpReply =
  | { step: "code"; email: string }
  | { step: "form"; errors: readonly SignUpFormError[] }
  | { step: "refused"; reason: "closed" | "full" }
  | { step: "refused"; reason: EmailShareReason; resetsAt: string }
  | { step: "refused"; reason: "later" }
  | { step: "failed" };

/**
 * New accounts' share of the sign-in emails is used up (USE-104, decision
 * 138): in the last 60 minutes, this UTC day, or, for every email, this UTC
 * month.
 */
export type EmailShareReason = "full_hour" | "full_day" | "full_month";

export const EMAIL_SHARE_REASONS: readonly EmailShareReason[] = ["full_hour", "full_day", "full_month"];

export type SignUpFormError = "invalid_email" | "must_agree";

/** The checkbox's value when it is ticked. Anything else is not agreeing. */
export const AGREE_VALUE = "yes";

/**
 * How long every answer after the form check takes, at least, counted from
 * when the request began. Making an account takes more calls than finding
 * one, so the reply waits out the difference (threat 37).
 */
export const SIGN_UP_HOLD_MS = 2_000;

export const AGREE_LABEL = "I'm 18 or over, I agree to the terms of use, and I've read the privacy policy.";
export const MUST_AGREE_MESSAGE = "To create an account, select this box.";

/** The paragraph of this path's code step: it asks the person to look, and promises nothing. */
export const SIGN_UP_CODE_MESSAGE =
  "Look in your email for a code from Tuckaway. A code works for 10 minutes, and a new code replaces the one before it. Try the newest code you have first, then any that arrived at the same time.";
export const SIGN_UP_SPAM_LINE = "If it isn't there in a few minutes, look in your spam folder.";

export const CLOSED_HEADING = "Sign-ups are closed";
export const CLOSED_PARAGRAPH = "Tuckaway isn't taking new accounts right now. If you already have an account, sign in as usual.";

export const FULL_HEADING = "Sign-ups are full for now";
const FULL_FIRST = "Tuckaway can't take more new accounts at the moment.";
const FULL_LAST = "If you already have an account, sign in as usual.";

/**
 * The full view's paragraph (docs/DESIGN.md, "Create an account", section
 * 7), in the browser's own time zone and clock style. Only the middle
 * sentence changes with the reason. The hour gets no clock time: it is a
 * rolling 60 minutes, so it can open sooner or stay full longer. The day
 * and the month say "after", not "from", because another limit can still
 * apply then. A time that is missing, unreadable or not later than `now`
 * gets the sentence with no time. `options` are for tests.
 */
export function fullParagraph(reason: EmailShareReason, resetsAt: unknown, now: number, options: { timeZone?: string; locale?: string } = {}): string {
  const at = typeof resetsAt === "string" ? Date.parse(resetsAt) : NaN;
  const known = Number.isFinite(at) && at > now;
  let when: string;
  if (reason === "full_hour") when = "Try again in about an hour.";
  else if (!known) when = reason === "full_day" ? "Try again tomorrow." : "Try again next month.";
  else when = `Try again after ${keepTimeTogether((reason === "full_day" ? localTime : localDateTime)(resetsAt as string, now, options), at, options)}.`;
  return `${FULL_FIRST} ${when} ${FULL_LAST}`;
}

/**
 * `words` with the clock time's own spaces made no-break, so "5:30 AM" never
 * wraps between "5:30" and "AM" at 320px with large text (QA on PR #142).
 * Some engines' `Intl` puts a plain space there. Only the full view does
 * this: `localTime` is shared with the limits screens and stays as it is.
 * The time is formatted with `localTime`'s own options, so it is found as
 * written; the words around it keep their ordinary spaces.
 */
function keepTimeTogether(words: string, at: number, options: { timeZone?: string; locale?: string }): string {
  const time = new Intl.DateTimeFormat(options.locale, { hour: "numeric", minute: "2-digit", timeZone: options.timeZone }).format(at);
  return words.replace(time, time.replace(/[^\S\u00a0\u202f]/g, "\u00a0"));
}

/**
 * The code step's answer when the first sign-in of a new account finds no
 * place left: the last one went between "Send code" and the code (decision
 * 136; the price the owner accepted on 16 December 2026). The sign-in
 * service reports that only as a 500, and the app asks the state then, so
 * an account that already counts and meets a passing 500 while the state is
 * `full` or `closed` gets these words too: they must hold for both. So they
 * are seen by whoever enters a right code for a new account at the cap, and
 * by anyone the sign-in service fails with a passing 500 meanwhile. The
 * code is not used up, so it works if a place opens while it is still
 * valid, but the words promise nothing (the closed view promises nothing
 * either). Shown with an info icon, not as an error. The designer's words,
 * 16 December 2026.
 */
export const NO_ROOM_AT_CODE_MESSAGE =
  "Tuckaway couldn't sign you in just now. If you already have an account, try the same code again. If you're new, Tuckaway isn't taking new accounts right now.";

/** The padlock line on sign-in and on this step (owner's decision 5, 16 December 2026). */
export const PRIVACY_LINE = "Private by default. Nobody else using Tuckaway can see what you save.";
