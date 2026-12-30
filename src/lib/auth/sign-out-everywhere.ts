import type { CallFailure } from "@/lib/tokens/call";
import type { TokenSummary } from "@/lib/tokens/types";

import type { SignOutEverywhereResult } from "./actions";
import { SIGNED_OUT_EVERYWHERE_PATH } from "./ended-marker";
import { SIGN_IN_PATH } from "./routes";
import { isSessionBusyError } from "./session-busy";

// "Sign out everywhere" on the settings page (USE-48): what each answer
// leads to, and the confirmation's words. The wording is in docs/DESIGN.md,
// "Sign out everywhere (USE-48)". The screen is
// src/app/(app)/settings/sign-out-everywhere.tsx.

/**
 * What the sheet shows after an answer that did not take the page away.
 * `session_busy`: Tuckaway is busy (USE-226).
 */
export type Problem = "offline" | "server_error" | "session_busy" | "signed_out";

export type Outcome = Problem | "account_changed" | "left";

export type RunDeps = {
  /** The server function. Throws when there was no usable answer. */
  call(): Promise<SignOutEverywhereResult>;
  /** The session check, asked once after a call with no usable answer. */
  check(): Promise<CallFailure>;
  /** "Sign out"'s marker for this device's import records. */
  markSignedOut(now: number): void;
  clearImportRecords(): Promise<void>;
  /** Empties what this phone keeps for the account to be saved later (USE-389). Never throws. */
  emptyKept(): Promise<void>;
  /** A full load of `path`, replacing this page in the history. */
  leave(path: string): void;
  now(): number;
};

/**
 * Press "Sign out everywhere" and act on the answer.
 *
 * - `ok`, and only `ok`: this device's import records go, the marker first,
 *   so a tab that is importing writes none back, and what this phone keeps for
 *   the account goes too; then sign-in loads with the done line.
 * - A refusal never leads to the done line: `signed_out` stays on the sheet
 *   (the designer's recommendation over the plan's redirect: a sign-in page
 *   right after pressing reads as success while every other device is still
 *   signed in), `account_changed` is the out-of-date notice, and `forbidden`
 *   or `failed` is a server error. Nothing is cleared.
 * - No usable answer: the request may have reached the sign-in service and
 *   only the reply was lost, so the session check is asked once. Signed out:
 *   sign-in loads without the done line, because the app cannot confirm it.
 *   Otherwise the sheet says nothing changed.
 * - Busy (USE-226): the proxy answered the call itself before anything ran,
 *   so the session check is not asked. A session check that meets busy is
 *   answered the same way: it can't say whether this device is signed in,
 *   and B24 makes no promise about the session.
 */
export async function runSignOutEverywhere(deps: RunDeps): Promise<Outcome> {
  let result: SignOutEverywhereResult;
  try {
    result = await deps.call();
  } catch (error) {
    if (isSessionBusyError(error)) return "session_busy";
    const now = await deps.check();
    if (now === "signed_out") {
      deps.leave(SIGN_IN_PATH);
      return "left";
    }
    if (now === "session_busy") return "session_busy";
    return now === "account_changed" ? "account_changed" : "offline";
  }
  if (result.ok) {
    deps.markSignedOut(deps.now());
    await deps.clearImportRecords();
    await deps.emptyKept();
    deps.leave(SIGNED_OUT_EVERYWHERE_PATH);
    return "left";
  }
  if (result.error === "account_changed") return "account_changed";
  if (result.error === "signed_out") return "signed_out";
  return "server_error";
}

/** The number of capture tokens still able to save, from the list the page holds. Null when it could not be read. */
export function activeTokenCount(tokens: readonly TokenSummary[] | null): number | null {
  return tokens === null ? null : tokens.filter((token) => token.revokedAt === null).length;
}

/** The token line of the confirmation, and whether it carries the link to the list. */
export function tokenLine(count: number | null): { text: string; link: boolean } {
  if (count === null) return { text: "Capture tokens keep working. Revoke any you don't recognize.", link: true };
  if (count === 0) return { text: "You have no active capture tokens.", link: false };
  if (count === 1) return { text: "Your 1 active capture token keeps working. Revoke it if you don't recognize it.", link: true };
  return { text: `Your ${count} active capture tokens keep working. Revoke any you don't recognize.`, link: true };
}

/**
 * Whether the account's authenticator app is on, as the settings page read
 * it (USE-49): signing back in then needs its code too. `unknown` when it
 * could not be read, and the words then promise neither.
 */
export type AuthenticatorState = "on" | "off" | "unknown";

const PAGE_PARAGRAPHS: Record<AuthenticatorState, string> = {
  off: "Lost a phone or laptop? Sign out everywhere ends every session, this one included. Each device will need a new code from your email.",
  on: "Lost a phone or laptop? Sign out everywhere ends every session, this one included. Each device will need a new code from your email and a code from your authenticator app.",
  unknown: "Lost a phone or laptop? Sign out everywhere ends every session, this one included. Each device will need to sign in again.",
};

const SHEET_PARAGRAPHS: Record<AuthenticatorState, string> = {
  off: "Every browser and the installed app, this one included, will need a new code from your email to get back in.",
  on: "Every browser and the installed app, this one included, will need a new code from your email and a code from your authenticator app to get back in.",
  unknown: "Every browser and the installed app, this one included, will need to sign in again.",
};

/** The paragraph on the settings page, above the button. */
export function pageParagraph(state: AuthenticatorState): string {
  return PAGE_PARAGRAPHS[state];
}

/** The confirmation's paragraph. */
export function sheetParagraph(state: AuthenticatorState): string {
  return SHEET_PARAGRAPHS[state];
}

export const SHEET_PARAGRAPH = SHEET_PARAGRAPHS.off;

/** The confirmation's line after the token line, only while the authenticator app is on. Part of its description; it does not advise against pressing. */
export const AUTHENTICATOR_LINE = "Without your authenticator app, or a backup of it, you can't sign back in until whoever runs this Tuckaway removes it from your account.";
// With the per-request session check, awaiting the owner's decision (USE-48,
// question 1). Without it the line is "Other devices may stay signed in for up to an hour."
export const WHEN_LINE = "Other devices are signed out the next time they load anything. What is already on their screen stays until then.";
export const IMPORT_LINE = "The import running on this device stops. Items it already saved stay.";

const NOTHING_CHANGED = "Couldn't sign out everywhere. Nothing changed: you're still signed in on every device.";
export const PROBLEM_TEXT: Record<Exclude<Problem, "signed_out" | "session_busy">, string> = {
  offline: `${NOTHING_CHANGED} Check your connection and try again.`,
  server_error: `${NOTHING_CHANGED} Something went wrong on our side. Try again.`,
};
export const SIGNED_OUT_TEXT = "You've been signed out here, so no other device was signed out. Sign in again, then sign out everywhere.";
