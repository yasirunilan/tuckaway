import { createServerClient } from "@supabase/ssr";
import type { NextRequest } from "next/server";

import { handleSignOut } from "@/lib/auth/sign-out";
import { cookieOptions, SESSION_CONTENT } from "@/lib/supabase/cookie-options";
import { supabaseEnv } from "@/lib/supabase/env";

// One logout call at most; nothing else is asked of anything.
export const maxDuration = 10;

/**
 * The logout, "local", with the session's own token. The client holds no
 * session, so it has nothing to load or refresh: it makes this one call.
 */
async function logout(accessToken: string): Promise<{ error: unknown }> {
  const { url, publishableKey } = supabaseEnv();
  const client = createServerClient(url, publishableKey, { cookieOptions, cookies: { encode: SESSION_CONTENT, getAll: () => [], setAll: () => {} } });
  return client.auth.admin.signOut(accessToken, "local");
}

// POST only: Next.js answers every other method 405.
export async function POST(request: NextRequest): Promise<Response> {
  return handleSignOut(request, { logout, now: Date.now });
}
