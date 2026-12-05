import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { decideRoute, NOT_FOUND_BODY, NOT_FOUND_PATH, UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { cookieOptions } from "@/lib/supabase/cookie-options";
import { supabaseEnv } from "@/lib/supabase/env";

type CookieToSet = { name: string; value: string; options: Parameters<NextResponse["cookies"]["set"]>[2] };

/**
 * Runs before every page and endpoint. It keeps the session fresh and turns
 * signed-out visitors away. It is the first gate only: server actions, route
 * handlers and data reads check the session again with requireUser().
 */
export async function proxy(request: NextRequest) {
  const { url, publishableKey } = supabaseEnv();
  const refreshed: CookieToSet[] = [];
  const cacheHeaders: Record<string, string> = {};

  const supabase = createServerClient(url, publishableKey, {
    cookieOptions,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet, headers) {
        for (const cookie of cookiesToSet) {
          // The page rendered after this proxy must see the new session too.
          request.cookies.set(cookie.name, cookie.value);
          refreshed.push(cookie);
        }
        Object.assign(cacheHeaders, headers);
      },
    },
  });

  let signedIn = false;
  try {
    // getClaims() checks the token's signature and refreshes an expired session.
    const { data, error } = await supabase.auth.getClaims();
    signedIn = !error && typeof data?.claims.sub === "string" && data.claims.sub.length > 0;
  } catch {
    // If the session cannot be checked, the visitor is treated as signed out.
    signedIn = false;
  }

  const decision = decideRoute(request.nextUrl.pathname, signedIn, request.nextUrl.search);
  let response: NextResponse;
  if (decision.action === "redirect") {
    response = NextResponse.redirect(new URL(decision.to, request.url));
  } else if (decision.action === "unauthorized") {
    response = NextResponse.json(UNAUTHORIZED_BODY, { status: 401 });
  } else if (decision.action === "not_found") {
    // An address that cannot be decoded: answered here, because the router
    // would answer it with a bare 500. A page address is sent on to the
    // not-found page. It is a redirect and not a rewrite because a rewritten
    // page is still rendered from the address that was asked for, and fails
    // on it the same way.
    response = decision.api ? NextResponse.json(NOT_FOUND_BODY, { status: 404 }) : NextResponse.redirect(new URL(NOT_FOUND_PATH, request.url));
  } else {
    response = NextResponse.next({ request });
  }

  // Every response carries the refreshed cookies, redirects included. A
  // refresh token works once, so dropping the new one would end the session.
  for (const { name, value, options } of refreshed) response.cookies.set(name, value, options);
  for (const [name, value] of Object.entries(cacheHeaders)) response.headers.set(name, value);
  // A reply made here (a redirect, a 401, a 404) is one visitor's answer and
  // is never for a cache, whatever the method. Neither is the reply to a form
  // post. Next.js sets its own header on the reply to a server action, from
  // the page the action lands on, and that wins over this one; see the note
  // in src/app/sign-in/page.tsx.
  const madeHere = decision.action !== "continue";
  if (madeHere || (request.method !== "GET" && request.method !== "HEAD")) {
    response.headers.set("Cache-Control", "private, no-store");
  }
  return response;
}

export const config = {
  // Only framework assets are skipped, and each pattern is closed off so that
  // a look-alike such as /_next/staticfoo or /favicon.icoX is still gated. Do
  // not skip by file extension: a later route such as /items/x.png would then
  // bypass the gate.
  matcher: ["/((?!_next/static/|_next/image$|favicon\\.ico$).*)"],
};
