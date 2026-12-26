import "server-only";

import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";

import { appCodePathFor, safeNextPath, signInPathFor } from "./routes";
import { isRefusedState, sessionState, type SessionState } from "./session-ended";

/**
 * What the database says about the request's session cookie, or null for no
 * session or no usable answer. Never throws.
 */
async function cookieSessionState(): Promise<SessionState | null> {
  try {
    return await sessionState(await createClient());
  } catch {
    return null;
  }
}

/**
 * Whether the database refuses the request's session cookie: an ended
 * session, one that has given only the email code on an account with an
 * authenticator app, or one of a stopped account (USE-265). Each is signed
 * out to the app. A request with no session, or no usable answer, is not.
 * Never throws.
 */
export async function cookieSessionEnded(): Promise<boolean> {
  return isRefusedState(await cookieSessionState());
}

/**
 * For a server function whose read or write failed: `signed_out` when the
 * reason was a session the database refuses, so the page offers sign-in
 * instead of "try again", and `failed` otherwise.
 */
export async function failedOrSignedOut(): Promise<"failed" | "signed_out"> {
  return (await cookieSessionEnded()) ? "signed_out" : "failed";
}

/**
 * For a page whose read failed: if the reason was a session that has not
 * given its app code, go to the app-code step, and if it was an ended session
 * or a stopped account's (USE-265), to sign-in, instead of drawing the page's
 * error state. Asked only after a failure, so a page that read well costs
 * nothing more. `next` is where sign-in leads back to, checked as every such
 * address is.
 */
export async function signInIfEnded(next?: string): Promise<void> {
  const state = await cookieSessionState();
  if (!isRefusedState(state)) return;
  const back = next === undefined ? "/" : safeNextPath(next);
  redirect(state === "second_factor_required" ? appCodePathFor(back) : signInPathFor(back));
}
