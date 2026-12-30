// Kept apart from actions.ts, which may only export async functions.
// The wording is the designer's and the architect's; see docs/DESIGN.md.

import { z } from "zod";

/**
 * `error` is a request that never got through. `notice` is a request the
 * sign-in service turned away before it read the address (USE-103): the same
 * words for every address, and no verdict on what was typed.
 */
export type RequestCodeState =
  | { step: "email"; error?: string; notice?: string }
  | { step: "code"; email: string; message: string };

/**
 * An error is a verdict on what was typed. A notice is not: the code was
 * never checked. A refusal is not either: the code was right, and the
 * account may not sign in (USE-116). Info is no verdict and no error at all:
 * Tuckaway had no room for a new account (USE-106).
 */
export type VerifyCodeState = { error?: string; notice?: string; refusal?: string; info?: string };

export const INITIAL_REQUEST_STATE: RequestCodeState = { step: "email" };
export const INITIAL_VERIFY_STATE: VerifyCodeState = {};

/** Digits in a sign-in code. The sign-in service's `otp_length` must match (config.test.ts). */
export const CODE_LENGTH = 10;

/**
 * An address as it is sent to the sign-in service: trimmed, lower case, at most
 * 254 characters, and valid. The browser checks it before it asks for a code,
 * and the server again before it checks one.
 */
export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

/**
 * Drops what a mail app, a copy or a person puts around and inside a code:
 * spaces, tabs, line breaks, and invisible formatting characters such as
 * zero-width spaces and joiners. The field drops them as they arrive, and the
 * server drops the same before it checks the code. Anything else is kept, so
 * the format error can say what is wrong.
 */
export function removeCodeSpacing(value: string): string {
  return value.replace(/[\s\p{Cf}]/gu, "");
}

export const codeSchema = z
  .string()
  .transform(removeCodeSpacing)
  .pipe(z.string().regex(new RegExp(`^\\d{${CODE_LENGTH}}$`)));

export const INVALID_EMAIL_MESSAGE = "Enter a valid email address, like name@example.com.";
// Only for a code request that never reached the sign-in service. Every answer
// the service gives gets CODE_SENT_MESSAGE.
export const REQUEST_FAILED_MESSAGE = "Something went wrong. Check your connection and try again.";
// The same words for every answer the service gives, so the screen cannot be
// used to find out which addresses have an account, or whether an email was
// just sent: within a minute of the last code, a request sends none (USE-119).
// A new code replaces the one before it, and requests sent at the same moment
// can each send one with only one of those codes working, so the last
// sentence names them too (threat 149).
// USE-103: a code request turned away before any address was read, by the
// security check or by a limit on this network address, whichever refused.
// One wording for all of them, so the screen never says which check refused
// (threat 37); the designer's, 16 and 17 December 2026. Shown as a notice:
// it says nothing about the address.
export const REQUEST_LATER_MESSAGE = "Tuckaway couldn't send a code just now. Wait a few minutes, then try again.";
export const CODE_SENT_MESSAGE =
  "If this address has an account, you'll find a code in your email. A code works for 10 minutes, and a new code replaces the one before it. Try the newest code you have first, then any that arrived at the same time.";
export const WRONG_CODE_MESSAGE = "That code is wrong or has expired.";
// The sign-in service's "banned" answer: the owner stopped this account
// (USE-116, README "Stopping an account"). Said only after a code was
// checked: asking for a code gets the one reply every address gets.
export const STOPPED_ACCOUNT_MESSAGE = "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway.";
/** The sign-in service's code for an account the owner has stopped. */
export const BANNED_CODE = "user_banned";
export const CODE_FORMAT_MESSAGE = "Enter the 10-digit code from the email.";
// The sign-in service turned the check away before looking at the code
// (threat 146). The code may well be right, so this is a notice, not an error.
export const SIGN_IN_BUSY_MESSAGE =
  "Sign-in is busy right now, so your code wasn't checked. Wait a few minutes, then try the same code again. If it has expired by then, choose “Send a new code”.";

/**
 * What the code field shows for the code request that is current. Each request
 * has an id. A code typed for an earlier request, and the message it earned,
 * are dropped, so they never show beside a newly sent code.
 */
export function codeStepView(
  requestId: number,
  typed: { requestId: number; code: string },
  verified: VerifyCodeState & { requestId: number },
): { code: string; error?: string; notice?: string; refusal?: string; info?: string } {
  const current = verified.requestId === requestId;
  return {
    code: typed.requestId === requestId ? typed.code : "",
    error: current ? verified.error : undefined,
    notice: current ? verified.notice : undefined,
    refusal: current ? verified.refusal : undefined,
    info: current ? verified.info : undefined,
  };
}

/**
 * How long the screen waits before offering another code: the sign-in
 * service's interval between codes for one address (`max_frequency`). A press
 * sooner would send nothing. The service saves a code's time before it
 * answers, so this wait, counted from the answer, never ends before the
 * service's. The real limit is the service's.
 */
export const RESEND_WAIT_SECONDS = 60;

/**
 * "Send a new code" while it waits: the time left as m:ss, so "1:00" right
 * after a request, then 0:59 down to 0:01 (USE-119's design review). Whole
 * seconds, rounded up, so the label never shows 0:00 while still waiting.
 */
export function resendLabel(secondsLeft: number): string {
  if (secondsLeft <= 0) return "Send a new code";
  const whole = Math.ceil(secondsLeft);
  const minutes = Math.floor(whole / 60);
  const seconds = String(whole % 60).padStart(2, "0");
  return `Send a new code in ${minutes}:${seconds}`;
}
