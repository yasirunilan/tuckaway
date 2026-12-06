import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { decideRoute, NOT_FOUND_BODY, NOT_FOUND_PATH, trailingSlashTarget, UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { contentSecurityPolicy, CSP_HEADER, storageOrigin } from "@/lib/security/headers";
import { cookieOptions } from "@/lib/supabase/cookie-options";
import { supabaseEnv } from "@/lib/supabase/env";

type CookieToSet = { name: string; value: string; options: Parameters<NextResponse["cookies"]["set"]>[2] };

/**
 * A fresh nonce for one request: 18 bytes from the platform's secure random
 * source, as base64. This is the only place the app makes one.
 */
function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
}

/**
 * Runs before every page and endpoint. It keeps the session fresh, turns
 * signed-out visitors away and sets the content security policy. It is the
 * first gate only: server actions, route handlers and data reads check the
 * session again with requireUser().
 */
export async function proxy(request: NextRequest) {
  const { url, publishableKey } = supabaseEnv();
  // The nonce goes on the request, where Next.js reads it and stamps it on
  // every script it renders for this page, and on the reply, where the
  // browser enforces it. Any policy header the visitor sent is overwritten.
  const policy = contentSecurityPolicy({
    nonce: newNonce(),
    storageOrigin: storageOrigin(url),
    development: process.env.NODE_ENV === "development",
  });
  request.headers.set(CSP_HEADER, policy);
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
  const slashless = trailingSlashTarget(request.nextUrl.pathname);
  let response: NextResponse;
  if (slashless !== null) {
    // The redirect Next.js would send itself (skipTrailingSlashRedirect is on
    // in next.config.ts), sent from here so that it carries the policy. Only
    // the path changes, so the target stays on this site whatever the path.
    const to = new URL(request.url);
    to.pathname = slashless;
    response = NextResponse.redirect(to, 308);
  } else if (decision.action === "redirect") {
    response = NextResponse.redirect(new URL(decision.to, request.url));
  } else if (decision.action === "unauthorized") {
    response = NextResponse.json(UNAUTHORIZED_BODY, { status: 401 });
  } else if (decision.action === "not_found") {
    // An address that cannot be decoded: answered here, because the router
    // would answer it with a bare 500. The same answer for the addresses of
    // Next.js's prebuilt not-found and error pages (isFrameworkPage). A page
    // address is sent on to the not-found page. It is a redirect and not a rewrite because a rewritten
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
  // Replaces the fixed policy from next.config.ts on every reply that passes
  // through here, the proxy's own redirects and refusals included. The other
  // security headers come from next.config.ts alone.
  response.headers.set(CSP_HEADER, policy);
  // Every reply that passes through here carries this request's nonce, so
  // none of them is for a cache: not a reply made here (a redirect, a 401, a
  // 404), and not one Next.js writes without a header of its own, such as a
  // 405. A page or handler that sets its own header keeps it; each of those
  // is `no-store` too. On the reply to a server action Next.js's header, from
  // the page the action lands on, wins; see src/app/sign-in/page.tsx.
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  // Only framework assets are skipped, and each pattern is closed off so that
  // a look-alike such as /_next/staticfoo or /favicon.icoX is still gated. Do
  // not skip by file extension: a later route such as /items/x.png would then
  // bypass the gate.
  //
  // A /_next/static/ address with a percent sign is not skipped: no built
  // file has one, and one that cannot be decoded makes Next.js answer a bare
  // 500 before next.config.ts adds any header. The proxy answers it instead,
  // with the policy, as it answers such an address anywhere else.
  //
  // The installable app's files in public/ are skipped too, each by its exact
  // name: the browser fetches the manifest and its icons without cookies, so
  // through the proxy they would be sent to sign-in and installing would fail.
  // They get the fixed policy from next.config.ts. No route may ever live
  // under /icons/: a page there would bypass the gate.
  matcher: ["/((?!_next/static/[^%]*$|_next/image$|favicon\\.ico$|manifest\\.webmanifest$|sw\\.js$|icons/icon-(?:192|512|maskable-512)\\.png$).*)"],
};
