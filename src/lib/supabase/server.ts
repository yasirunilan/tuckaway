import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { cookieOptions, SESSION_CONTENT } from "./cookie-options";
import { supabaseEnv } from "./env";
import { watchRefresh } from "./refused-refresh";

/**
 * A client that acts as the signed-in user, with the session held in cookies.
 * Make a new one for every request; never share one between requests.
 */
export async function createClient() {
  // Cookies first: while a page is being prerendered this waits for a real
  // request, so the build does not need the settings below.
  const cookieStore = await cookies();
  const { url, publishableKey } = supabaseEnv();
  const watch = watchRefresh(url, cookieStore);
  return createServerClient(url, publishableKey, {
    cookieOptions,
    global: { fetch: watch.fetch },
    cookies: {
      encode: SESSION_CONTENT,
      getAll: () => cookieStore.getAll(),
      setAll(cookiesToSet) {
        // A refresh the sign-in service turned away for its allowance, once
        // the access token has run out, removes the stored session in the
        // library; the session itself was not refused, so its cookies stay, as
        // in the proxy (USE-162). Inside the token's last 90 seconds nothing is
        // held back, so a sign-out in the same request still clears them.
        if (watch.holding()) return;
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
