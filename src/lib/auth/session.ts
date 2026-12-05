import { io } from "next/cache";
import { redirect } from "next/navigation";
import { cache } from "react";

import { createClient } from "@/lib/supabase/server";

import { SIGN_IN_PATH } from "./routes";

export type SessionUser = { id: string };

/**
 * The signed-in user, or null. Uses getClaims(), which checks the token's
 * signature; getSession() would trust whatever the cookie says.
 */
export const getUser = cache(async (): Promise<SessionUser | null> => {
  // Checking a session compares its expiry with the clock, so it belongs to a
  // real request. Without this, Next.js also runs it while prerendering a
  // prefetch and reports the clock read as an error.
  await io();
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const id = data?.claims.sub;
  if (error || typeof id !== "string" || id.length === 0) return null;
  return { id };
});

/**
 * Call this in every server action, route handler and component that reads
 * data. The proxy is only the first gate and a matcher mistake can skip it;
 * this check runs next to the data.
 */
export async function requireUser(): Promise<SessionUser> {
  const user = await getUser();
  if (!user) redirect(SIGN_IN_PATH);
  return user;
}
