import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { cookieOptions } from "./cookie-options";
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
  const watch = watchRefresh(url);
  return createServerClient(url, publishableKey, {
    cookieOptions,
    global: { fetch: watch.fetch },
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(cookiesToSet) {
        // A refresh the sign-in service turned away for its allowance removes
        // the stored session in the library; the session itself was not
        // refused, so its cookies stay, as in the proxy (USE-162).
        if (watch.refused()) return;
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
