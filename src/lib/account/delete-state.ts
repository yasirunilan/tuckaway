import { PAGE_ACCOUNT_HEADER, SESSION_CHECK_PATH } from "@/lib/auth/page-account";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { CODE_FORMAT_MESSAGE, emailSchema, RESEND_WAIT_SECONDS } from "@/lib/auth/sign-in-state";
import { supabaseEnv } from "@/lib/supabase/env";

// "Delete account" (USE-105): what each answer leads to, and the page's
// words. The wording is the designer's, in docs/DESIGN.md "Delete your
// account (USE-105)"; the words for the authenticator app's code are this
// change's own, in that field's pattern (USE-49), and wait for the
// designer's review. The page is src/app/(app)/delete-account/. Kept apart
// from the server function, which may only export async functions.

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
export type DeleteAccountError = "format" | "app_format" | "wrong" | "busy" | "app_wrong" | "app_busy" | "signed_out" | "account_changed" | "failed";

export type DeleteAccountResult = { ok: true } | { ok: false; error: DeleteAccountError };

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

export const PAGE_TITLE = "Delete your account";
export const PAGE_PARAGRAPH = "This deletes your Tuckaway account and everything in it. It can't be undone, and nobody can bring it back.";
export const EXPORT_LINE = "Download everything you've saved first if you want to keep it. After your account is deleted, there is nothing to download.";
export const TOKENS_LINE = "Your capture tokens and settings. A device that saves with a token stops at once.";
export const SIGN_IN_LINE = "Your sign-in. Every device is signed out, this one included.";
export const WHEN_LINE = "Everything goes at once, except images, which are removed from storage within about a day.";
export const AI_LINE = "Anything already sent to an AI provider to be read can't be called back.";
export const CODE_LINE_END = "Your account is deleted only when you enter it.";

/** The items line, from the account's item count, or null when it could not be read. */
export function itemsLine(count: number | null): string {
  if (count === null) return "All your items, with their images, notes, titles, tags and summaries.";
  if (count === 0) return "You have no saved items.";
  if (count === 1) return "Your 1 item, with its image, note, title, tags and summary.";
  return `All ${count.toLocaleString("en-US")} of your items, with their images, notes, titles, tags and summaries.`;
}

export const CODE_TITLE = "Enter the code from your email";
export const WARNING_LINE = "This can't be undone.";

/** The answers to "Email me a code" that stay on the first view. */
export type SendProblem = "busy" | "offline" | "server_error" | "signed_out";

export const SEND_PROBLEM_TEXT: Record<SendProblem, string> = {
  busy: "Couldn't send a code right now. Nothing was deleted. Wait a few minutes, then try again.",
  offline: "Couldn't send a code. Nothing was deleted. Check your connection and try again.",
  server_error: "Couldn't send a code. Nothing was deleted. Something went wrong on our side. Try again.",
  signed_out: "You've been signed out, so nothing was deleted. Sign in again to continue.",
};

/** What the code view shows after "Delete account": in the email code's field, the app code's field, or the error area. */
export type DeleteProblem =
  | { place: "code"; kind: "error" | "notice"; text: string }
  | { place: "app_code"; kind: "error" | "notice"; text: string }
  | { place: "area"; text: string; signInAgain?: true };

export const WRONG_CODE_TEXT = "That code is wrong or has expired. Your account wasn't deleted.";
export const BUSY_TEXT = "Sign-in is busy right now, so your code wasn't checked. Your account wasn't deleted. Wait a few minutes, then try the same code again.";
export const SERVER_ERROR_TEXT = "Couldn't delete your account. Nothing was deleted. Something went wrong on our side. Send a new code, then try again.";
export const SIGNED_OUT_TEXT = "You've been signed out, so your account wasn't deleted. Sign in again to continue.";
export const OFFLINE_TEXT = "Couldn't delete your account. Nothing was deleted. Check your connection, then try again.";
export const UNKNOWN_TEXT = "Couldn't reach Tuckaway, so it isn't known whether your account was deleted. When you're back online, reload this page to see.";
export const APP_CODE_FORMAT_TEXT = "Enter the 6-digit code from your authenticator app.";
// The email code was right and is used up by the time the app code is checked.
export const APP_CODE_WRONG_TEXT = "That app code is wrong or has expired. Your account wasn't deleted. Send a new code, then try again with the code your app shows now.";
export const APP_CODE_BUSY_TEXT = "Sign-in is busy right now, so your app code wasn't checked. Your account wasn't deleted. Wait a few minutes, send a new code, then try again.";

// ---------------------------------------------------------------------------
// The session check, asked before a code is sent and after a delete with no
// usable answer
// ---------------------------------------------------------------------------

export type SessionCheck = "live" | "signed_out" | "account_changed" | "failed" | "offline";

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
    return "failed";
  } catch {
    return "offline";
  }
}

// ---------------------------------------------------------------------------
// "Email me a code"
// ---------------------------------------------------------------------------

export type SendAnswer = { sent: true; waitSeconds: number } | { sent: false; problem: SendProblem | "account_changed" };

const WAIT_MESSAGE = /after (\d{1,3}) seconds?/;

/**
 * Asks the sign-in service to email a code to the signed-in address, from
 * the browser, as the sign-in page does (threat 145): the service limits each
 * visitor by their own network address. The session check comes first, so a
 * tab that is signed out or out of date says so before anything is sent.
 *
 * Unlike the sign-in page, the reply is read: the address is the account's
 * own, shown on the page, so it tells no one anything new (threat 37). A
 * code sent less than a minute ago answers with the seconds left, which the
 * code view counts down. Never throws.
 */
export async function sendDeleteCode(
  email: string,
  owner: string,
  { fetcher = (input, init) => fetch(input, init), timeoutMs = TIMEOUT_MS }: { fetcher?: Fetcher; timeoutMs?: number } = {},
): Promise<SendAnswer> {
  const session = await checkSession(fetcher, owner);
  if (session === "signed_out" || session === "account_changed") return { sent: false, problem: session };
  if (session === "offline") return { sent: false, problem: "offline" };
  if (session === "failed") return { sent: false, problem: "server_error" };
  const address = emailSchema.safeParse(email);
  if (!address.success) return { sent: false, problem: "server_error" };

  let response: Response;
  try {
    const { url, publishableKey } = supabaseEnv();
    response = await fetcher(`${url.replace(/\/+$/, "")}/auth/v1/otp`, {
      method: "POST",
      headers: { apikey: publishableKey, "content-type": "application/json" },
      // Never makes an account: the address is this account's own.
      body: JSON.stringify({ email: address.data, create_user: false }),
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
    // Within the minute: the code sent before is still the newest.
    if (seconds !== undefined) return { sent: true, waitSeconds: Math.min(RESEND_WAIT_SECONDS, Number(seconds)) };
    return { sent: false, problem: "busy" };
  }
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
  /** "Sign out"'s marker for this device's import records. */
  markSignedOut(now: number): void;
  clearImportRecords(): Promise<void>;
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
 *   is importing writes none back; then sign-in loads, where the server's
 *   marker shows the done line.
 * - A refusal or failure stays on the page, with "wasn't deleted" in its
 *   words; `account_changed` is the out-of-date notice.
 * - No usable answer: the deletion may have happened and only the reply was
 *   lost, so the session check is asked once. Still signed in: nothing was
 *   deleted. Signed out: this device is cleared as after a deletion, and
 *   sign-in loads with the line that says it may have been. Not known: the
 *   page says so.
 */
export async function runDeleteAccount(deps: RunDeleteDeps): Promise<DeleteOutcome> {
  let result: DeleteAccountResult;
  try {
    result = await deps.call();
  } catch {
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
      return { place: "app_code", kind: "error", text: APP_CODE_WRONG_TEXT };
    case "app_busy":
      return { place: "app_code", kind: "notice", text: APP_CODE_BUSY_TEXT };
    case "account_changed":
      return "account_changed";
    case "signed_out":
      return { place: "area", text: SIGNED_OUT_TEXT, signInAgain: true };
    default:
      return { place: "area", text: SERVER_ERROR_TEXT };
  }
}

async function clearDevice(deps: Pick<RunDeleteDeps, "markSignedOut" | "clearImportRecords" | "now">) {
  deps.markSignedOut(deps.now());
  await deps.clearImportRecords();
}
