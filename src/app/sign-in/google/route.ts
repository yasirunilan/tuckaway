import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

import { googleSignInEnabled, startGoogleSignIn } from "@/lib/auth/google-flow";
import { SECURE_COOKIES } from "@/lib/security/cookie-mode";
import { cookieOptions } from "@/lib/supabase/cookie-options";
import { supabaseEnv } from "@/lib/supabase/env";

export const maxDuration = 10;

// "Continue with Google" on the sign-in page is a plain link here (USE-119).
// A link and two redirects need nothing from the content security policy,
// which a form would: Chrome checks `form-action` on every redirect after a
// form is sent. See src/lib/auth/google-flow.ts.
export async function GET(request: NextRequest): Promise<Response> {
  // Cookies first: a request-time API, so this handler is never prerendered.
  const jar = await cookies();
  const { url, publishableKey } = supabaseEnv();
  return startGoogleSignIn(request, jar.getAll(), {
    supabaseUrl: url,
    publishableKey,
    cookieOptions,
    secure: SECURE_COOKIES,
    enabled: googleSignInEnabled(),
  });
}
