import { BUSY_BOTH_CODES_TEXT, BUSY_SEND_CODE_TEXT } from "@/lib/auth/busy-words";
import { PAGE_ACCOUNT_HEADER, SESSION_CHECK_PATH } from "@/lib/auth/page-account";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { isSessionBusyError, readSessionBusy } from "@/lib/auth/session-busy";
import { CODE_FORMAT_MESSAGE, emailSchema, RESEND_WAIT_SECONDS } from "@/lib/auth/sign-in-state";
import { supabaseEnv } from "@/lib/supabase/env";

// "Delete account" (USE-105): what each answer leads to, and the page's
// words. The wording is the designer's, in docs/DESIGN.md "Delete your
// account (USE-105)", with the designer's review of 17 December 2026 (the
// authenticator app's words, and "Email me a code" just after an email-code
// sign-in). The page is src/app/(app)/delete-account/. Kept apart from the
// server function, which may only export async functions.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;

/** The deleted line's marker cookie value the server sets, and the one the page sets when the reply was lost. */
export const ACCOUNT_DELETED = "1";
export const ACCOUNT_MAYBE_DELETED = "unconfirmed";

/** The path of the page, where "Sign in again" leads back to. */
export const DELETE_ACCOUNT_PATH = "/delete-account";

// ---------------------------------------------------------------------------
// The server function's answers
// ---------------------------------------------------------------------------

/**
 * - `format` / `app_format`: a code that is not 10 (or 6) digits. Nothing
 *   was sent anywhere to be checked.
 * - `wrong`: the email code is wrong or has expired.
 * - `busy`: the sign-in service turned the email code's check away before
 *   looking at it, so the same code can be tried again.
 * - `app_wrong` / `app_busy`: the email code was right and is used up; the
 *   app code was wrong, or could not be checked.
 * - `signed_out`, `account_changed`: the caller check (src/lib/auth/caller.ts).
 * - `failed`: anything else. Nothing was deleted.
 */
/** `review_account`: the shared review account (USE-110), which can't be deleted from the app. Only its own session gets it. */
export type DeleteAccountError = "format" | "app_format" | "wrong" | "busy" | "app_wrong" | "app_busy" | "signed_out" | "account_changed" | "review_account" | "failed";

export type DeleteAccountResult = { ok: true } | { ok: false; error: DeleteAccountError };

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

export const PAGE_TITLE = "Delete your account";
/**
 * The opening paragraph, on the page and while it loads. While the deployment
 * keeps backups (USE-47, DESIGN A7) it leaves out "nobody can bring it back":
 * a restore can still bring back an account deleted after the last backup run
 * before it, or after the snapshot named to undo a mass deletion (USE-178).
 */
export function pageParagraph(backups: boolean): string {
  return backups
    ? "This deletes your Tuckaway account and everything in it. It can't be undone."
    : "This deletes your Tuckaway account and everything in it. It can't be undone, and nobody can bring it back.";
}
export const EXPORT_LINE = "Download everything you've saved first if you want to keep it. After your account is deleted, there is nothing to download.";
export const TOKENS_LINE = "Your capture tokens and settings. A device that saves with a token stops at once.";
export const SIGN_IN_LINE = "Your sign-in. Every device is signed out, this one included.";
export const WHEN_LINE = "Everything goes at once, except images, which are removed from storage within about a day.";
export const AI_LINE = "Anything already sent to an AI provider to be read can't be called back.";
/** Only while the deployment keeps backups (USE-47, DESIGN A7): up to 35 days (decision 155). */
export const BACKUPS_LINE = "Copies in backups are deleted as the backups expire, within 35 days.";
export const CODE_LINE_END = "Your account is deleted only when you enter it.";

// The shared review account (USE-110, docs/DESIGN.md "Review account"), which
// can't be deleted from the app: the line drawn in place of Settings' "Delete
// account" and of this page's form, and the answer if the form was drawn
// anyway. The owner's approved words.
export const REVIEW_ACCOUNT_LINE = "This shared review account can't be deleted. With any other account, you can delete it here.";
export const REVIEW_ACCOUNT_TEXT = "Couldn't delete your account: this shared review account can't be deleted. Nothing was deleted.";

/** The items line, from the account's item count, or null when it could not be read. */
export function itemsLine(count: number | null): string {
  if (count === null) return "All your items, with their images, notes, titles, tags and summaries.";
  if (count === 0) return "You have no saved items.";
  if (count === 1) return "Your 1 item, with its image, note, title, tags and summary.";
  return `All ${count.toLocaleString("en-US")} of your items, with their images, notes, titles, tags and summaries.`;
}

export const CODE_TITLE = "Enter the code from your email";
export const EMAIL_NAME = "“Your Tuckaway sign-in code”";

/** View 2's paragraph, before and after the address; the address is page text in a `bdi`. */
export function codeParagraph(authenticator: boolean): { before: string; after: string } {
  return {
    before: "We sent a 10-digit code to ",
    after: authenticator
      ? `, in an email called ${EMAIL_NAME}. It works for 10 minutes. Enter it, and the code your authenticator app shows now, to delete your account and everything in it.`
      : `, in an email called ${EMAIL_NAME}. It works for 10 minutes. Enter it to delete your account and everything in it.`,
  };
}
export const WARNING_LINE = "This can't be undone.";

/** The answers to "Email me a code" that stay on the first view. */
/** `busy`: the sign-in service's limit. `session_busy`: Tuckaway is busy (USE-226), so nothing was sent. */
export type SendProblem = "busy" | "session_busy" | "offline" | "server_error" | "signed_out";

export const SEND_PROBLEM_TEXT: Record<SendProblem, string> = {
  busy: "Couldn't send a code right now. Nothing was deleted. Wait a few minutes, then try again.",
  session_busy: BUSY_SEND_CODE_TEXT,
  offline: "Couldn't send a code. Nothing was deleted. Check your connection and try again.",
  server_error: "Couldn't send a code. Nothing was deleted. Something went wrong on our side. Try again.",
  signed_out: "You've been signed out, so nothing was deleted. Sign in again to continue.",
};

/**
 * What the code view shows after "Delete account": in the email code's
 * field, the app code's field, or the error area. `emailCodeUsed`: the email
 * code was right and is spent, so its field is emptied. `info`: a refusal
 * another try can't change, drawn with the info icon, not as an error.
 */
export type DeleteProblem =
  | { place: "code"; kind: "error" | "notice"; text: string }
  | { place: "app_code"; kind: "error" | "notice"; text: string; emailCodeUsed?: true }
  | { place: "area"; text: string; signInAgain?: true; info?: true };

export const WRONG_CODE_TEXT = "That code is wrong or has expired. Your account wasn't deleted.";
export const BUSY_TEXT = "Sign-in is busy right now, so your code wasn't checked. Your account wasn't deleted. Wait a few minutes, then try the same code again. If it has expired by then, choose “Send a new code”.";
export const SERVER_ERROR_TEXT = "Couldn't delete your account. Nothing was deleted. Something went wrong on our side. Send a new code, then try again.";
export const SIGNED_OUT_TEXT = "You've been signed out, so your account wasn't deleted. Sign in again to continue.";
export const OFFLINE_TEXT = "Couldn't delete your account. Nothing was deleted. Check your connection, then try again.";
export const UNKNOWN_TEXT = "Couldn't reach Tuckaway, so it isn't known whether your account was deleted. When you're back online, reload this page to see.";
export const APP_CODE_FORMAT_TEXT = "Enter the 6-digit code from your authenticator app.";
// The email code was right and is used up by the time the app code is checked.
export const APP_CODE_WRONG_TEXT =
  "That app code is wrong or has expired. Your account wasn't deleted. The code from your email has now been used, so choose “Send a new code”, then enter the new email code and the code your app shows now.";
export const APP_CODE_BUSY_TEXT =
  "Sign-in is busy right now, so your app code wasn't checked. Your account wasn't deleted. The code from your email has now been used. Wait a few minutes, choose “Send a new code”, then enter the new email code and the code your app shows now.";

// ---------------------------------------------------------------------------
// "Email me a code" within a minute of signing in with an email code
//
// The sign-in service sends an address one code a minute, and the newest
// one was spent on signing in. So the page stays on view 1 and counts down,
// rather than say "We sent" of a code that was used (the designer's B2).
// ---------------------------------------------------------------------------

export const SIGNED_IN_JUST_NOW_TEXT =
  "You signed in with a code from your email less than a minute ago, and a code works only once. You can ask for a new one when the wait ends. Nothing was deleted.";
export const ASK_NOW_TEXT = "You can ask for a code now.";
const SIGNED_IN_WAIT_MS = 60_000;

/**
 * When this session signed in with an email code, in milliseconds, from the
 * access token's `amr` claim: the `otp` entry's time. Null when the session
 * did not sign in with one (Google) or the token does not say.
 */
export function emailCodeSignedInAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  const times = amr
    .filter((entry): entry is { method: unknown; timestamp: unknown } => typeof entry === "object" && entry !== null && (entry as { method?: unknown }).method === "otp")
    .map((entry) => entry.timestamp)
    .filter((time): time is number => typeof time === "number" && Number.isFinite(time) && time > 0);
  return times.length === 0 ? null : Math.min(...times) * 1000;
}

/**
 * Whether the press came less than a minute after an email-code sign-in.
 * `ageAtLoad` is how long before the page was drawn that sign-in was, on the
 * server's clock (as Settings reads it); the browser adds only the time since
 * the page loaded, so its own clock being off does not matter.
 */
export function signedInJustNow(ageAtLoad: number | null, sinceLoad: number): boolean {
  return ageAtLoad !== null && ageAtLoad + Math.max(0, sinceLoad) < SIGNED_IN_WAIT_MS;
}

/** "Email me a code", or its countdown as m:ss while the minute runs. */
export function emailMeLabel(secondsLeft: number): string {
  if (secondsLeft <= 0) return "Email me a code";
  const whole = Math.ceil(secondsLeft);
  return `Email me a code in ${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// The session check, asked before a code is sent and after a delete with no
// usable answer
// ---------------------------------------------------------------------------

/** `session_busy`: the check met Tuckaway busy (USE-226), so it says nothing about the session. */
export type SessionCheck = "live" | "signed_out" | "account_changed" | "session_busy" | "failed" | "offline";

/** What the session check says of this tab's account. Never throws. */
export async function checkSession(fetcher: Fetcher, owner: string): Promise<SessionCheck> {
  try {
    const response = await fetcher(SESSION_CHECK_PATH, {
      headers: { accept: "application/json", [PAGE_ACCOUNT_HEADER]: owner },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return "live";
    if (response.status === 401) return "signed_out";
    if (response.status === 409) return "account_changed";
    if (await readSessionBusy(response)) return "session_busy";
    return "failed";
  } catch {
    return "offline";
  }
}

// ---------------------------------------------------------------------------
// "Email me a code"
// ---------------------------------------------------------------------------

/**
 * `withinMinute`: nothing new was sent, because a code went to the address
 * less than a minute ago. `beforeAddress`: the sign-in service refused before
 * it read the address, for the security check (USE-103) or the network
 * address's limit, so the page may say why it had no token to send.
 */
export type SendAnswer =
  | { sent: true; waitSeconds: number; withinMinute?: true }
  | { sent: false; problem: SendProblem | "account_changed"; beforeAddress?: true };

const WAIT_MESSAGE = /after (\d{1,3}) seconds?/;

/**
 * Asks the sign-in service to email a code to the signed-in address, from
 * the browser, as the sign-in page does (threat 145): the service limits each
 * visitor by their own network address. The session check comes first, so a
 * tab that is signed out or out of date says so before anything is sent.
 *
 * Unlike the sign-in page, the reply is read: the address is the account's
 * own, shown on the page, so it tells no one anything new (threat 37). A
 * code sent less than a minute ago answers `withinMinute` with the seconds
 * left, which the page counts down: on view 1 when that code was the one
 * this session signed in with, on the code view otherwise.
 *
 * `captchaToken` is the page's security-check token (USE-103), sent for the
 * sign-in service's own CAPTCHA. Both of that service's refusals made before
 * it reads the address, `captcha_failed` and `over_request_rate_limit`, are
 * `busy`. Never throws.
 */
export async function sendDeleteCode(
  email: string,
  owner: string,
  {
    captchaToken,
    fetcher = (input, init) => fetch(input, init),
    timeoutMs = TIMEOUT_MS,
  }: { captchaToken?: string; fetcher?: Fetcher; timeoutMs?: number } = {},
): Promise<SendAnswer> {
  const session = await checkSession(fetcher, owner);
  if (session === "signed_out" || session === "account_changed") return { sent: false, problem: session };
  if (session === "offline" || session === "session_busy") return { sent: false, problem: session };
  if (session === "failed") return { sent: false, problem: "server_error" };
  const address = emailSchema.safeParse(email);
  if (!address.success) return { sent: false, problem: "server_error" };

  let response: Response;
  try {
    const { url, publishableKey } = supabaseEnv();
    response = await fetcher(`${url.replace(/\/+$/, "")}/auth/v1/otp`, {
      method: "POST",
      headers: { apikey: publishableKey, "content-type": "application/json" },
      // Never makes an account: the address is this account's own. Without a
      // token the key is left out, and the service's CAPTCHA, once it is on,
      // refuses the request with `captcha_failed`.
      body: JSON.stringify({
        email: address.data,
        create_user: false,
        ...(captchaToken === undefined ? {} : { gotrue_meta_security: { captcha_token: captchaToken } }),
      }),
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { sent: false, problem: "offline" };
  }
  if (response.ok) return { sent: true, waitSeconds: RESEND_WAIT_SECONDS };
  if (response.status === 429) {
    const body = await readJson(response);
    const seconds = body.error_code === "over_email_send_rate_limit" ? WAIT_MESSAGE.exec(String(body.msg ?? ""))?.[1] : undefined;
    // Within the minute: the code sent before is still the newest. The
    // service rounds the seconds left down, so one more is counted: a press
    // as the count ends would otherwise come a fraction too early, and be
    // told to wait again.
    if (seconds !== undefined) return { sent: true, waitSeconds: Math.min(RESEND_WAIT_SECONDS, Number(seconds) + 1), withinMinute: true };
    if (body.error_code === "over_request_rate_limit") return { sent: false, problem: "busy", beforeAddress: true };
    return { sent: false, problem: "busy" };
  }
  if (response.status === 400 && (await readJson(response)).error_code === "captcha_failed") return { sent: false, problem: "busy", beforeAddress: true };
  return { sent: false, problem: "server_error" };
}

async function readJson(response: Response): Promise<{ error_code?: unknown; msg?: unknown }> {
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null ? (body as { error_code?: unknown; msg?: unknown }) : {};
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// "Delete account"
// ---------------------------------------------------------------------------

export type DeleteOutcome = "left" | "account_changed" | DeleteProblem;

export type RunDeleteDeps = {
  /** The server function. Throws when there was no usable answer. */
  call(): Promise<DeleteAccountResult>;
  /** The session check, asked once after a call with no usable answer. */
  check(): Promise<SessionCheck>;
  /** Whether the call sent an app code as well as the email code: the busy answer then goes in the app code's place (B33). */
  withAppCode: boolean;
  /** "Sign out"'s marker for this device's import records. */
  markSignedOut(now: number): void;
  clearImportRecords(): Promise<void>;
  /** Empties what this phone keeps for the account to be saved later (USE-389). Never throws. */
  emptyKept(): Promise<void>;
  /** Marks the sign-in page's line for a deletion that may have happened (the reply was lost). */
  markMaybeDeleted(): void;
  /** A full load of `path`, replacing this page in the history. */
  leave(path: string): void;
  now(): number;
};

/**
 * Press "Delete account" and act on the answer.
 *
 * - `ok`: this device's import records go, the marker first, so a tab that
 *   is importing writes none back, and what this phone keeps for the account
 *   goes too; then sign-in loads, where the server's marker shows the done line.
 * - A refusal or failure stays on the page, with "wasn't deleted" in its
 *   words; `account_changed` is the out-of-date notice.
 * - No usable answer: the deletion may have happened and only the reply was
 *   lost, so the session check is asked once. Still signed in: nothing was
 *   deleted. Signed out: this device is cleared as after a deletion, and
 *   sign-in loads with the line that says it may have been. Not known: the
 *   page says so, also when the session check meets busy.
 * - Busy (USE-226, arch194's answer): the proxy answered the call itself
 *   before any of the app ran, so no code was checked, used or spent and
 *   nothing was deleted. Known for certain, so the session check is not
 *   asked. The code field's busy notice, word for word, or with both codes
 *   B33 in the app code's place, which keeps the email code.
 */
export async function runDeleteAccount(deps: RunDeleteDeps): Promise<DeleteOutcome> {
  let result: DeleteAccountResult;
  try {
    result = await deps.call();
  } catch (error) {
    if (isSessionBusyError(error)) return deps.withAppCode ? { place: "app_code", kind: "notice", text: BUSY_BOTH_CODES_TEXT } : { place: "code", kind: "notice", text: BUSY_TEXT };
    const now = await deps.check();
    if (now === "live") return { place: "area", text: OFFLINE_TEXT };
    if (now === "account_changed") return "account_changed";
    if (now === "signed_out") {
      await clearDevice(deps);
      deps.markMaybeDeleted();
      deps.leave(SIGN_IN_PATH);
      return "left";
    }
    return { place: "area", text: UNKNOWN_TEXT };
  }
  if (result.ok) {
    await clearDevice(deps);
    deps.leave(SIGN_IN_PATH);
    return "left";
  }
  switch (result.error) {
    case "format":
      return { place: "code", kind: "error", text: CODE_FORMAT_MESSAGE };
    case "wrong":
      return { place: "code", kind: "error", text: WRONG_CODE_TEXT };
    case "busy":
      return { place: "code", kind: "notice", text: BUSY_TEXT };
    case "app_format":
      return { place: "app_code", kind: "error", text: APP_CODE_FORMAT_TEXT };
    case "app_wrong":
      return { place: "app_code", kind: "error", text: APP_CODE_WRONG_TEXT, emailCodeUsed: true };
    case "app_busy":
      return { place: "app_code", kind: "notice", text: APP_CODE_BUSY_TEXT, emailCodeUsed: true };
    case "account_changed":
      return "account_changed";
    case "signed_out":
      return { place: "area", text: SIGNED_OUT_TEXT, signInAgain: true };
    case "review_account":
      return { place: "area", text: REVIEW_ACCOUNT_TEXT, info: true };
    default:
      return { place: "area", text: SERVER_ERROR_TEXT };
  }
}

async function clearDevice(deps: Pick<RunDeleteDeps, "markSignedOut" | "clearImportRecords" | "emptyKept" | "now">) {
  deps.markSignedOut(deps.now());
  await deps.clearImportRecords();
  await deps.emptyKept();
}
