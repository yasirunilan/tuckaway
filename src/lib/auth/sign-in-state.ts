// Kept apart from actions.ts, which may only export async functions.
// The wording is the designer's and the architect's; see docs/DESIGN.md.

export type RequestCodeState =
  | { step: "email"; error?: string }
  | { step: "code"; email: string; message: string };

export type VerifyCodeState = { error?: string };

export const INITIAL_REQUEST_STATE: RequestCodeState = { step: "email" };
export const INITIAL_VERIFY_STATE: VerifyCodeState = {};

export const INVALID_EMAIL_MESSAGE = "Enter a valid email address, like name@example.com.";
// Shown by the browser when the request never reached the server. The server
// itself never sends it: once it has an address, every outcome gets CODE_SENT_MESSAGE.
export const REQUEST_FAILED_MESSAGE = "Something went wrong. Check your connection and try again.";
// The same words whether or not the address has an account, so the screen
// cannot be used to find out which addresses do.
export const CODE_SENT_MESSAGE =
  "If this address has an account, a code is on its way. Codes can be requested once a minute.";
export const WRONG_CODE_MESSAGE = "That code is wrong or has expired.";
export const CODE_FORMAT_MESSAGE = "Enter the 8-digit code from the email.";

/**
 * What the code field shows for the code request that is current. Each request
 * has an id. A code typed for an earlier request, and the error it earned, are
 * dropped, so they never show beside a newly sent code.
 */
export function codeStepView(
  requestId: number,
  typed: { requestId: number; code: string },
  verified: { requestId: number; error?: string },
): { code: string; error?: string } {
  return {
    code: typed.requestId === requestId ? typed.code : "",
    error: verified.requestId === requestId ? verified.error : undefined,
  };
}

/** How long the screen waits before offering another code. The real limit is in the sign-in service. */
export const RESEND_WAIT_SECONDS = 60;
