import { createServerClient } from "@supabase/ssr";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

import { cookieOptions } from "./cookie-options";
import { supabaseEnv } from "./env";

/**
 * A client that acts as the signed-in user, with the session held in cookies.
 * Make a new one for every request; never share one between requests.
 */
export async function createClient() {
  // Cookies first: while a page is being prerendered this waits for a real
  // request, so the build does not need the settings below.
  const cookieStore = await cookies();
  const { url, publishableKey } = supabaseEnv();
  return createServerClient(url, publishableKey, {
    cookieOptions,
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Server Components cannot write cookies. The proxy has already
          // stored any refreshed session for this request, so nothing is lost.
        }
      },
    },
  });
}

/**
 * A client with no session and no cookies, for calls made before anyone is
 * signed in. The cookie client would set short-lived sign-in cookies when a
 * code is requested and clear them again when the request fails, which would
 * tell the visitor whether the address has an account.
 */
export function createSignedOutClient() {
  const { url, publishableKey } = supabaseEnv();
  return createPlainClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
