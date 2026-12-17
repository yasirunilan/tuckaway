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
 *   or the accounts are full. The same for every address, and both show the
 *   closed view.
 * - `refused` for `later`: the security check refused (USE-103), before the
 *   address was read. The same for every address; the step stays, with the
 *   "later" notice.
 * - `failed`: no usable answer.
 */
export type SignUpReply =
  | { step: "code"; email: string }
  | { step: "form"; errors: readonly SignUpFormError[] }
  | { step: "refused"; reason: "closed" | "full" }
  | { step: "refused"; reason: "later" }
  | { step: "failed" };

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
