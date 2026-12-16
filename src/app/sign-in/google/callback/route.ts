import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

import { finishGoogleSignIn, googleSignInEnabled } from "@/lib/auth/google-flow";
import { askSignUpState } from "@/lib/auth/sign-up-flow";
import { SECURE_COOKIES } from "@/lib/security/cookie-mode";
import { cookieOptions } from "@/lib/supabase/cookie-options";
import { supabaseEnv } from "@/lib/supabase/env";

export const maxDuration = 10;

// Where Supabase sends the browser back after Google (USE-119), with a
// one-time code or an error code in the query. Only the query is read: the
// fragment never reaches the server. See src/lib/auth/google-flow.ts.
export async function GET(request: NextRequest): Promise<Response> {
  // Cookies first: a request-time API, so this handler is never prerendered.
  const jar = await cookies();
  const { url, publishableKey } = supabaseEnv();
  return finishGoogleSignIn(request, jar.getAll(), {
    supabaseUrl: url,
    publishableKey,
    cookieOptions,
    secure: SECURE_COOKIES,
    enabled: googleSignInEnabled(),
    signUpState: askSignUpState,
  });
}
