import "server-only";

import { BANNED_CODE } from "./sign-in-state";
import { askSignUpState } from "./sign-up-flow";

// Shared by the email code step (verifyCode in actions.ts) and the Google
// callback (google-flow.ts), which both meet the database's refusal of a new
// account's first sign-in (sign_up_claim, decision 136). Kept out of
// actions.ts, whose exports are all server functions anyone can POST to.

/** The sign-in service's answers that are about the code or the caller, never the database's refusal of a new account. */
const KNOWN_CODE_ERRORS: ReadonlySet<string> = new Set(["over_request_rate_limit", BANNED_CODE, "otp_expired"]);

/**
 * Whether a failed sign-in may have been the database turning away a new
 * account's first sign-in for lack of room. The sign-in service reports that
 * only as a 500, so the state is asked, as a visitor, and only then: never
 * for any other answer. A passing 500 for an account that already counts
 * gets the same answer while the state is `full` or `closed`, so the words
 * shown for it must hold for both (NO_ROOM_AT_CODE_MESSAGE).
 */
export async function refusedForRoom(error: { status?: number; code?: string }, signUpState: () => Promise<unknown> = askSignUpState): Promise<boolean> {
  if (error.status !== 500 || (typeof error.code === "string" && KNOWN_CODE_ERRORS.has(error.code))) return false;
  try {
    const state = await signUpState();
    return state === "full" || state === "closed";
  } catch {
    return false;
  }
}
