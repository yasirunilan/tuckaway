import "server-only";

import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";

import { appCodePathFor, safeNextPath, signInPathFor } from "./routes";
import { sessionState, type SessionState } from "./session-ended";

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
 * session, or one that has given only the email code on an account with an
 * authenticator app. Both are signed out to the app. A request with no
 * session, or no usable answer, is not. Never throws.
 */
export async function cookieSessionEnded(): Promise<boolean> {
  const state = await cookieSessionState();
  return state === "ended" || state === "second_factor_required";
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
 * For a page whose read failed: if the reason was an ended session, go to
 * sign-in, and if it was a session that has not given its app code, to the
 * app-code step, instead of drawing the page's error state. Asked only after
 * a failure, so a page that read well costs nothing more. `next` is where
 * sign-in leads back to, checked as every such address is.
 */
export async function signInIfEnded(next?: string): Promise<void> {
  const state = await cookieSessionState();
  if (state !== "ended" && state !== "second_factor_required") return;
  const back = next === undefined ? "/" : safeNextPath(next);
  redirect(state === "ended" ? signInPathFor(back) : appCodePathFor(back));
}
