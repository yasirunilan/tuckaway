// The authenticator app as a second step at sign-in (USE-49): the code from
// the app, its time limits, how the sign-in service's answers are read, and
// the words of the app code field. Kept apart from the server functions,
// which may only export async functions. The wording is the designer's
// (docs/DESIGN.md, "Authenticator app second step (USE-49)"): on screen it is
// always "authenticator app", "6-digit code" and "setup key".

import { z } from "zod";

import { removeCodeSpacing } from "./sign-in-state";

/** Digits in a code from an authenticator app: the sign-in service's TOTP setting. */
export const APP_CODE_LENGTH = 6;

/** Whether the account has an authenticator app, and since when (the time it was added, ISO 8601). */
export type SecondStepStatus = { on: boolean; since: string | null };

/**
 * A code from an authenticator app, as the field sends it: spaces and
 * invisible characters dropped ("123 456" is how the apps show it), then
 * exactly six digits. The server checks it again, because a direct request
 * skips the browser.
 */
export const appCodeSchema = z
  .string()
  .transform(removeCodeSpacing)
  .pipe(z.string().regex(new RegExp(`^\\d{${APP_CODE_LENGTH}}$`)));

/**
 * The app code must be given within this long of the email code (decision
 * 77). The database refuses a later one (the trigger second_step_in_time);
 * the app checks first, so the owner sees "timed out" and not a failure.
 */
export const APP_CODE_WINDOW_MS = 15 * 60 * 1000;

/**
 * Turning the second step on asks for a sign-in this recent, so a setup
 * rarely meets the database's 15 minutes at its last step (architect's plan,
 * section 10). The screens say "a recent sign-in", never the number.
 */
export const SETUP_FRESH_MS = 10 * 60 * 1000;

/**
 * A server error from the sign-in service this close to the 15 minutes is
 * read as the database's time limit: the service does not say why it failed,
 * and the two clocks may differ by a little.
 */
export const NEAR_LIMIT_MS = APP_CODE_WINDOW_MS - 60 * 1000;

/**
 * When this session's email sign-in happened, in milliseconds, from the
 * access token's `amr` claim: the earliest of its methods, because an app
 * code is added later and the email code's time never moves. Null when the
 * token does not say.
 */
export function signedInAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  const times = amr
    .map((entry) => (typeof entry === "object" && entry !== null ? (entry as { timestamp?: unknown }).timestamp : undefined))
    .filter((time): time is number => typeof time === "number" && Number.isFinite(time) && time > 0);
  return times.length === 0 ? null : Math.min(...times) * 1000;
}

/** How long ago the sign-in happened, or null when it is not known. Never negative. */
export function signInAge(amr: unknown, now: number): number | null {
  const at = signedInAt(amr);
  return at === null ? null : Math.max(0, now - at);
}

/**
 * Whether the app-code step has timed out: the email code was used more than
 * 15 minutes ago. A time that is not known has not: the database's trigger is
 * the final rule, and the next press answers.
 */
export function appCodeTimedOut(amr: unknown, now = Date.now()): boolean {
  const age = signInAge(amr, now);
  return age !== null && age > APP_CODE_WINDOW_MS;
}

/** Whether a sign-in at `at` is too old to start a setup. A time that is not known counts as old. */
export function tooOldForSetup(at: number | null, now: number): boolean {
  return at === null || now - at > SETUP_FRESH_MS;
}

/**
 * The one-tap "Add to authenticator app" link on phones: the sign-in
 * service's own `otpauth://totp/…` address from the setup reply, only when it
 * carries exactly the key returned beside it (architect's plan, section 10,
 * condition 2). Otherwise there is no link; the key and the QR code still
 * work. Decided by the owner on 7 December 2026 (decision 85), with the
 * architect's four conditions (threat 156).
 */
export function phoneLink(uri: string, key: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return null;
  }
  if (parsed.protocol !== "otpauth:" || parsed.host !== "totp" || parsed.pathname.length < 2) return null;
  if (parsed.username || parsed.password || parsed.port || parsed.hash) return null;
  const secrets = parsed.searchParams.getAll("secret");
  return secrets.length === 1 && secrets[0] === key ? uri : null;
}

/**
 * The sign-in service's answers when it checks an app code, by its error
 * code. A wrong code is the only verdict on what was typed. An address
 * mismatch or an expired challenge means the challenge and the check met
 * different conditions: tried once more, then "busy".
 */
export const RETRY_ONCE = new Set(["mfa_ip_address_mismatch", "mfa_challenge_expired"]);

export type ServiceError = { code?: unknown; status?: unknown; name?: unknown } | null | undefined;

export type CheckAnswer = "wrong" | "busy" | "gone" | "factor_gone" | "server_error" | "failed";

/**
 * What a failed challenge-and-check means.
 * - `wrong`: the code is wrong or has expired.
 * - `busy`: turned away before the code was looked at (the address's limit,
 *   threat 157), or the challenge could not be checked after one retry.
 * - `gone`: the session is gone.
 * - `factor_gone`: the authenticator was removed meanwhile.
 * - `server_error`: the service failed, which includes a database refusal
 *   such as the time limit or one authenticator.
 * - `failed`: anything else, including no answer at all.
 */
export function readCheckError(error: ServiceError): CheckAnswer {
  const code = typeof error?.code === "string" ? error.code : "";
  if (code === "mfa_verification_failed") return "wrong";
  if (code === "over_request_rate_limit" || RETRY_ONCE.has(code)) return "busy";
  if (code === "mfa_factor_not_found") return "factor_gone";
  if (isSessionGone(error)) return "gone";
  if (typeof error?.status === "number" && error.status >= 500) return "server_error";
  return "failed";
}

/** Whether the sign-in service turned the request away because its session is no longer there. */
export function isSessionGone(error: ServiceError): boolean {
  const code = typeof error?.code === "string" ? error.code : "";
  if (["session_not_found", "session_expired", "refresh_token_not_found", "refresh_token_already_used", "bad_jwt", "user_not_found", "no_authorization"].includes(code)) return true;
  if (error?.name === "AuthSessionMissingError" || error?.name === "AuthInvalidJwtError") return true;
  return error?.status === 401 || error?.status === 403;
}

// ---------------------------------------------------------------------------
// The app code field's words, on the app-code step and in the sheets.
// ---------------------------------------------------------------------------

export const APP_CODE_LABEL = "6-digit code";
export const APP_CODE_FORMAT_MESSAGE = "Enter the 6-digit code from your authenticator app.";
export const APP_CODE_WRONG_MESSAGE = "That code is wrong or has expired. Enter the code your app shows now.";
/** A second wrong code on the app-code step or in the turn-off sheet. Counted in the page, never on the server. */
export const APP_CODE_WRONG_AGAIN_MESSAGE =
  "That code is wrong or has expired too. Check that your phone sets its time automatically. If your app has more than one Tuckaway entry, try the newest.";
/** A second wrong code in the turn-on sheet, where the entry was just added. */
export const SETUP_CODE_WRONG_AGAIN_MESSAGE =
  "That code is wrong or has expired too. Check that your phone sets its time automatically, and that the code is from the Tuckaway entry you just added.";
/** Busy is a notice, not an error: the code was never checked. The code changes every 30 seconds, so never "the same code". */
export const APP_CODE_BUSY_MESSAGE = "Sign-in is busy right now, so your code wasn't checked. Wait a minute, then try the newest code from your app.";

/** The words for a wrong code: the first time, or again since the page or sheet opened. */
export function wrongCodeMessage(wrongs: number, again: string = APP_CODE_WRONG_AGAIN_MESSAGE): string {
  return wrongs > 1 ? again : APP_CODE_WRONG_MESSAGE;
}

// ---------------------------------------------------------------------------
// The app-code step of sign-in.
// ---------------------------------------------------------------------------

/**
 * What a press of "Sign in" on the app-code step came to, when it did not
 * lead on: `format` (not 6 digits), `wrong`, `busy`, `too_late` (more than 15
 * minutes after the email code), `ended` (this sign-in was ended, for example
 * finished on another device), `failed` (the service or the app failed).
 */
export type AppCodeAnswer = "format" | "wrong" | "busy" | "too_late" | "ended" | "failed";

/** The reply of `verifyAppCode`. Success is a redirect, never a reply. */
export type VerifyAppCodeState = { answer?: AppCodeAnswer };
export const INITIAL_APP_CODE_STATE: VerifyAppCodeState = {};

export const APP_CODE_OFFLINE_MESSAGE = "Couldn't reach Tuckaway. Check your connection, then try the newest code from your app.";
export const APP_CODE_FAILED_MESSAGE = "Something went wrong on our side. Try again with the newest code from your app.";

/** The two views that replace the app-code form. */
export const APP_CODE_VIEWS = {
  too_late: {
    heading: "Sign-in timed out",
    paragraph: "The code from your authenticator app has to be entered within 15 minutes of using the code from your email. Start again with a new code from your email.",
  },
  ended: {
    heading: "Sign-in ended",
    paragraph: "This sign-in was ended before it was finished, for example when a sign-in is finished on another device. Start again with a new code from your email.",
  },
} as const;

/**
 * "Lost your authenticator app?", on the app-code step and in Settings
 * (docs/DESIGN.md, "5. A lost phone", USE-221): whom to email, from which
 * address, and what happens next, as the README's "Requests about an account"
 * says (USE-118). It sends no one to the README, which is written for whoever
 * runs this Tuckaway.
 */
export const LOST_APP_SUMMARY = "Lost your authenticator app?";

/**
 * Whether paragraph 4 says the removal takes at least 3 days. Only if the
 * owner approves USE-118's wait (its question 1), as email 2's sentence in
 * braces does: the owner's answer on USE-221 sets it.
 */
export const LOST_APP_WAIT_APPROVED = false;

/** Paragraph 1. */
export const LOST_APP_FIRST = "If you also added Tuckaway to another device or a password manager, use the code from there.";

/** Paragraph 2, around this Tuckaway's contact address, which is a link; with none set, `nobody` takes its place. */
export const LOST_APP_ASK = {
  before: "If not, email ",
  nobody: "whoever runs this Tuckaway",
  after: " from the address your account uses, and ask for the authenticator app to be removed. There are no backup codes.",
} as const;

/** Paragraphs 3 to 5. */
export const LOST_APP_LATER = [
  "You'll then get a new email at that address asking you to confirm, with a reference to keep in your reply.",
  LOST_APP_WAIT_APPROVED
    ? "Within 7 days of your reply, the authenticator app is removed from your account. This takes at least 3 days. You'll get an email when it's done. Then a code from your email is enough to sign in."
    : "Within 7 days of your reply, the authenticator app is removed from your account. You'll get an email when it's done. Then a code from your email is enough to sign in.",
  "No one from Tuckaway will ask you for a sign-in code, so don't send one.",
] as const;

/** The subject of the email that the contact address starts. */
export const LOST_APP_EMAIL_SUBJECT = "Remove the authenticator app from my Tuckaway account";

/** The contact address's link: `mailto:` the address, with the subject, and nothing else. */
export function lostAppMailto(address: string): string {
  return `mailto:${address}?subject=${encodeURIComponent(LOST_APP_EMAIL_SUBJECT)}`;
}
