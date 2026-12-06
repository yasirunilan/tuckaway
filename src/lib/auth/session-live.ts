import "server-only";

import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";

import { safeNextPath, SIGN_IN_PATH } from "./routes";
import { sessionEnded } from "./session-ended";

/**
 * Whether the database says the request's session cookie belongs to an
 * ended session. A request with no session, or no usable answer, is not
 * "ended". Never throws.
 */
export async function cookieSessionEnded(): Promise<boolean> {
  try {
    return await sessionEnded(await createClient());
  } catch {
    return false;
  }
}

/**
 * For a server function whose read or write failed: `signed_out` when the
 * reason was an ended session, so the page offers sign-in instead of "try
 * again", and `failed` otherwise.
 */
export async function failedOrSignedOut(): Promise<"failed" | "signed_out"> {
  return (await cookieSessionEnded()) ? "signed_out" : "failed";
}

/**
 * For a page whose read failed: if the reason was an ended session, go to
 * sign-in instead of drawing the page's error state. Asked only after a
 * failure, so a page that read well costs nothing more. `next` is where
 * sign-in leads back to, checked as every such address is.
 */
export async function signInIfEnded(next?: string): Promise<void> {
  if (!(await cookieSessionEnded())) return;
  const back = next === undefined ? "/" : safeNextPath(next);
  redirect(back === "/" ? SIGN_IN_PATH : `${SIGN_IN_PATH}?next=${encodeURIComponent(back)}`);
}
