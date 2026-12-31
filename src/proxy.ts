import { createServerClient, isChunkLike } from "@supabase/ssr";
import { type AuthError, isAuthRetryableFetchError, type JWK } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

import { busyPageResponse } from "@/lib/auth/busy-page";
import { ENDED_MARKER_VALUES, SESSION_ENDED_COOKIE, SESSION_ENDED_COOKIE_OPTIONS, SESSION_ENDED_HEADER, type EndedReason } from "@/lib/auth/marker-cookies";
import { refreshGuardFor } from "@/lib/auth/refresh-guard";
import { APP_CODE_PATH, decideRoute, NOT_FOUND_BODY, NOT_FOUND_PATH, SIGN_OUT_PATH, trailingSlashTarget, UNAUTHORIZED_BODY, type SessionKind } from "@/lib/auth/routes";
import { sessionBusyActionResponse, sessionBusyResponse } from "@/lib/auth/session-busy";
import { sessionState } from "@/lib/auth/session-ended";
import { SECURE_COOKIES } from "@/lib/security/cookie-mode";
import { turnstileSiteKey } from "@/lib/auth/turnstile-key";
import { contentSecurityPolicy, CSP_HEADER, IMAGE_REPLY_HEADERS, storageOrigin } from "@/lib/security/headers";
import { PICTURES_CACHED_COOKIE, PICTURES_CACHED_COOKIE_OPTIONS } from "@/lib/security/picture-cache";
import { cookieOptions, isSessionCookie, legacySessionCookieName, SESSION_CONTENT } from "@/lib/supabase/cookie-options";
import { supabaseEnv } from "@/lib/supabase/env";
import { watchRefresh } from "@/lib/supabase/refused-refresh";
import { namesBearerScheme } from "@/lib/tokens/format";

// The image route, GET /api/items/[id]/image, whatever the id (the route itself refuses one that is not an item).
const IMAGE_ROUTE_PATH = /^\/api\/items\/[^/]+\/image$/;

type CookieToSet = { name: string; value: string; options: Parameters<NextResponse["cookies"]["set"]>[2] };

/**
 * Why a session is busy, as the log names it: the refresh was turned away for
 * the allowance, got no answer, or would have been over one of the refresh
 * guard's budgets and was not sent (USE-225).
 */
type BusyCause = "refresh_limited" | "refresh_unavailable" | "refresh_budget";

type ProxyClient = ReturnType<typeof createServerClient>;

/** A reply made outside the proxy, as one the proxy can add its headers and cookies to. */
function asNext(reply: Response): NextResponse {
  return new NextResponse(reply.body, { status: reply.status, headers: reply.headers });
}

/**
 * One line for each busy answer (USE-162). It names the cause and the kind of
 * address only: no network address, no id, no path, no cookie.
 */
function logBusy(cause: BusyCause, kind: "page" | "api" | "capture" | "action"): void {
  console.log(JSON.stringify({ source: "auth", event: cause, kind }));
}

/** The sign-in service's refusal for an account the owner has stopped. */
const isStopped = (error: { code?: string } | null | undefined) => error?.code === "user_banned";

/**
 * Whether a token's signature is good, checked by the library with the
 * guard's keys: no call is made. The client holds no session, so it never
 * loads or refreshes one.
 */
async function verifies(url: string, publishableKey: string, token: string, jwks: { keys: JWK[] }): Promise<boolean> {
  const checker = createServerClient(url, publishableKey, { cookieOptions, cookies: { encode: SESSION_CONTENT, getAll: () => [], setAll: () => {} } });
  const { data, error } = await checker.auth.getClaims(token, { allowExpired: true, jwks });
  return error === null && data !== null;
}

/**
 * The refresh guard's one refresh of a session whose token it can't check
 * (USE-225), through the proxy's client, so the refresh watch and the cookie
 * writer apply to it. Gives the new access token when the service renewed
 * the session. Exactly one call to the token endpoint: the library
 * refreshes a session that is due as it loads it, and one that is not needs
 * asking. Asking a due one again would spend two refreshes and rotate its
 * token twice.
 *
 * A refusal inside the token's last 90 seconds leaves the session in place
 * and says nothing on the load. The library keeps that refusal for the same
 * refresh token (auth-js 2.121.0, a minute), so asking once more reads it
 * without another call; src/proxy-guard.test.ts holds both.
 */
async function refreshOnce(supabase: ProxyClient, due: boolean, accessToken: string): Promise<{ renewed: string | null; error: AuthError | null }> {
  if (!due) {
    const { data, error } = await supabase.auth.refreshSession();
    return { renewed: error === null ? (data.session?.access_token ?? null) : null, error };
  }
  const loaded = await supabase.auth.getSession();
  if (loaded.error) return { renewed: null, error: loaded.error };
  const kept = loaded.data.session?.access_token;
  if (kept === undefined) return { renewed: null, error: null };
  if (kept !== accessToken) return { renewed: kept, error: null };
  const again = await supabase.auth.refreshSession();
  return { renewed: null, error: again.error };
}

/**
 * A fresh nonce for one request: 18 bytes from the platform's secure random
 * source, as base64. This is the only place the app makes one.
 */
function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
}

/**
 * Runs before every page and endpoint. It keeps the session fresh, turns
 * signed-out visitors away, answers "busy" while a session cannot be
 * refreshed (USE-162), asks the sign-in service about a session cookie only
 * when its session can be real (USE-225) and sets the content security
 * policy. It is the first gate only: server actions, route handlers and data
 * reads check the session again with requireUser().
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
    // The same setting the pages hand to the widget, read for each request (USE-103).
    turnstile: turnstileSiteKey(process.env.TURNSTILE_SITE_KEY) !== null,
  });
  request.headers.set(CSP_HEADER, policy);
  const refreshed: CookieToSet[] = [];
  const cacheHeaders: Record<string, string> = {};
  // Notes a refresh the sign-in service turned away for its allowance.
  const watch = watchRefresh(url, request.cookies);

  // The library's client is made only once the guard has let the session
  // through to it. Made earlier, it would load the session from the cookies
  // by itself, and refresh one whose token has run out, whatever the guard
  // decided.
  let client: ProxyClient | null = null;
  const supabase = () => (client ??= createServerClient(url, publishableKey, {
    cookieOptions,
    global: { fetch: watch.fetch },
    cookies: {
      encode: SESSION_CONTENT,
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet, headers) {
        // After a refused refresh, once the access token has run out, the
        // library removes the stored session. The refresh was refused, not
        // the session: the cookies stay, on the browser and on the request,
        // and the request is answered "busy" below (USE-162, threat 253). A
        // refusal inside the token's last 90 seconds holds nothing back while
        // the token works, and the sign-out below for an ended session
        // clears its cookies itself.
        if (watch.holding()) return;
        for (const cookie of cookiesToSet) {
          // The page rendered after this proxy must see the new session too,
          // or that there is none: a cleared cookie is taken off the request.
          if (cookie.value) request.cookies.set(cookie.name, cookie.value);
          else request.cookies.delete(cookie.name);
          refreshed.push(cookie);
        }
        Object.assign(cacheHeaders, headers);
      },
    },
  }));

  // This browser's session cookies are taken off the request, so no page or
  // endpoint behind this proxy sees them, and cleared on the reply.
  const clearSession = () => {
    for (const { name } of request.cookies.getAll()) {
      if (!isSessionCookie(name)) continue;
      request.cookies.delete(name);
      if (!refreshed.some((cookie) => cookie.name === name)) refreshed.push({ name, value: "", options: { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax", secure: cookieOptions.secure === true } });
    }
  };

  let signedIn = false;
  // Why this device's session was found refused, if it was: the ended marker's value.
  let ended: EndedReason | null = null;
  let busy: BusyCause | null = null;
  // Whether the guard checked the session's token, or with legacy keys its
  // cookie's shape, or found no session cookie: Sign out gets the cookies
  // only then. A refresh that renewed the session counts: the service issued
  // the new token.
  let checked = false;
  try {
    // The refresh guard reads the cookie before the library is asked anything
    // (USE-225, threat 253).
    const guard = refreshGuardFor(url, publishableKey);
    const verdict = await guard.check(request.cookies, request.headers, (token, jwks) => verifies(url, publishableKey, token, jwks));
    // The library is asked, with the guard's keys when it holds a set, unless
    // the guard answered for it.
    let ask = verdict.kind === "no_session" || verdict.kind === "ask_library";
    checked = ask || (verdict.kind === "over_budget" && verdict.checked);
    if (verdict.kind === "not_a_session") {
      // A cookie of the wrong shape, or a token whose signature is wrong: no
      // session is there, so no session has ended, and no ended marker is
      // set. This holds on every path, Sign out included: Sign out then finds
      // no session and makes no call.
      clearSession();
    } else if (verdict.kind === "over_budget") {
      // Busy even inside the token's last 90 seconds, where a refused refresh
      // on its own would leave the session signed in: passing the request on
      // would let the page's own server client make the refresh the budget
      // refused.
      busy = "refresh_budget";
    } else if (verdict.kind === "refresh") {
      const { renewed, error } = await refreshOnce(supabase(), verdict.due, verdict.accessToken);
      // The service issued this token itself, so it says how the service
      // signs now.
      if (renewed !== null) guard.learn(renewed);
      // After a refresh that failed, the library is never asked to check the
      // old token: for a key id it doesn't hold, it would fetch the key set
      // and then call `/user`.
      ask = renewed !== null;
      checked = ask;
      if (renewed === null) {
        if (watch.refused()) busy = "refresh_limited";
        else if (isAuthRetryableFetchError(error)) busy = "refresh_unavailable";
        else {
          // The service has said that nothing live is behind the cookie, or
          // that its account is stopped, which only someone holding that
          // account's real refresh token can hear. A refusal the library
          // gives no code is not a session too. The library keeps a session
          // whose token hasn't run out after a refusal, so it is cleared here.
          if (isStopped(error)) ended = "stopped";
          clearSession();
        }
      }
    }
    if (ask) {
      // getClaims() checks the token's signature and refreshes an expired session.
      const jwks = verdict.kind === "ask_library" || verdict.kind === "refresh" ? verdict.jwks : null;
      const { data, error } = await supabase().auth.getClaims(undefined, jwks ? { jwks } : undefined);
      signedIn = !error && typeof data?.claims.sub === "string" && data.claims.sub.length > 0;
      // The refresh token is gone: the session was ended, here or elsewhere,
      // and this device is coming back after its access token ran out.
      if (!signedIn && error?.code === "refresh_token_not_found") ended = "ended";
      // The account is stopped (USE-265), so its session wasn't renewed. The
      // sign-in library has already removed the session, so its cookies are
      // cleared on this reply.
      if (!signedIn && isStopped(error)) ended = "stopped";
      // No usable session, and the service said nothing about it: it turned the
      // refresh away for its allowance, or could not be reached or failed after
      // the library's own retries. Neither ends the session (USE-162; threats
      // 253 and 124). A refusal inside the token's last 90 seconds is not this:
      // the library keeps that session, and it is signed in.
      if (!signedIn && !ended) {
        if (watch.refused()) busy = "refresh_limited";
        else if (isAuthRetryableFetchError(error)) busy = "refresh_unavailable";
      }
    }
  } catch {
    // If the session cannot be checked, the visitor is treated as signed out.
    signedIn = false;
  }
  // Sign out is passed on with the session's cookies as they are when the
  // guard has checked the token (or, with legacy keys, the cookie's shape),
  // and without them otherwise, which the proxy clears on the reply. A cookie
  // the guard could not check, over a budget or after a refresh that failed,
  // would otherwise have Sign out call the service with its token on every
  // request.
  if (!checked && request.nextUrl.pathname === SIGN_OUT_PATH) clearSession();

  // Busy is decided here, before anything of the app runs: no session probe,
  // no ended marker, and no session cookie written on the reply.
  let session: SessionKind = busy ? "session_busy" : "none";
  if (signedIn) {
    const state = await sessionState(supabase());
    if (state === "ended" || state === "stopped") {
      // A good signature on a session the database says has ended ("Sign out
      // everywhere" on another device, the account deleted), or whose account
      // the owner has stopped (USE-265). The visitor is signed out from here
      // on: this browser's session cookies are cleared, on the reply and on
      // the request, so no page or endpoint behind this proxy sees them. That
      // holds after a refresh refused inside the token's last 90 seconds too.
      ended = state;
      try {
        // "local": the service has nothing left to end. Never without a scope.
        await supabase().auth.signOut({ scope: "local" });
      } catch {
        // The cookies stay; the next request is turned away the same way.
      }
      // The library can leave the session in place here: when the token ran
      // out after its refresh was refused, its sign-out ends on the refusal
      // it keeps, and a stored expiry the watch can't read keeps the hold.
      // The database says the session has ended, so its cookies go anyway.
      clearSession();
    } else {
      // A session that has given only the email code, on an account with an
      // authenticator app, reaches the app-code step and nothing else (USE-49).
      // Any other answer, including none within the probe's 1.5 seconds, lets
      // the request through: the database still refuses such a session's data,
      // and an outage must neither sign everyone out nor hold every request up
      // (threat 124).
      session = state === "second_factor_required" ? "email_code" : "complete";
    }
  }

  const decision = decideRoute(request.nextUrl.pathname, session, request.nextUrl.search);
  const slashless = trailingSlashTarget(request.nextUrl.pathname);
  let response: NextResponse;
  // Whether the request is passed on to a page or handler, not answered here.
  let passed = false;
  // The busy page carries its own policy, never this request's.
  let ownPolicy = false;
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
  } else if (decision.action === "busy" && !(decision.kind === "capture" && namesBearerScheme(request.headers.get("authorization")))) {
    // The session is kept, and nothing of the app runs (USE-162). A capture
    // that names a token is passed on below instead: the token saves, and
    // needs no session.
    const kind = decision.kind === "page" && request.method !== "GET" && request.method !== "HEAD" && request.headers.has("next-action") ? "action" : decision.kind;
    logBusy(busy ?? "refresh_limited", kind);
    if (kind === "page") {
      // A page load, or a form posted before the page's scripts ran.
      response = asNext(busyPageResponse(request.nextUrl.pathname, request.nextUrl.searchParams, request.method));
      ownPolicy = true;
    } else {
      // A server action called by script gets plain text; Next.js's client
      // throws on it. Every endpoint gets the busy 503.
      response = asNext(kind === "action" ? sessionBusyActionResponse() : sessionBusyResponse());
    }
  } else {
    // Sign out keeps the cookies the guard left it (above), whatever the
    // session: it reads them itself and must be able to end a half-finished
    // sign-in or a busy one.
    const strip = request.nextUrl.pathname !== SIGN_OUT_PATH && ((session === "email_code" && request.nextUrl.pathname !== APP_CODE_PATH) || session === "session_busy");
    if (strip) {
      // A public path (capture, upload) passed on for a session that has given
      // only the email code sees no session: its cookies are taken off the
      // request passed on, never off the browser, which still needs them for
      // the app-code step. A capture token on the same request still saves.
      // While busy the same holds for the public paths that need no session.
      for (const { name } of request.cookies.getAll()) if (isSessionCookie(name)) request.cookies.delete(name);
    }
    response = NextResponse.next({ request });
    passed = true;
  }

  // Every response carries the refreshed cookies, redirects included. A
  // refresh token works once, so dropping the new one would end the session.
  // (While busy there are none, the writer having dropped the library's
  // removal, except Sign out's clearing of a cookie the guard couldn't check.)
  for (const { name, value, options } of refreshed) response.cookies.set(name, value, options);
  for (const [name, value] of Object.entries(cacheHeaders)) response.headers.set(name, value);
  if (SECURE_COOKIES && session !== "session_busy") {
    // The session cookie of versions before USE-70, which the app no longer
    // reads, is deleted from the browser the first time it is seen, so a
    // working refresh token does not sit in it for up to 400 days that no
    // sign-out clears. Its session is not ended on the server
    // (docs/UPGRADE_NOTES.md, USE-70), and no ended marker is set, so import records stay.
    // Production only: on localhost cookies are shared across ports, and
    // another local app's cookie of that name is not this app's to delete.
    // Not while busy: a busy reply writes no session cookie at all (USE-162).
    const legacy = legacySessionCookieName(url);
    for (const { name } of request.cookies.getAll()) {
      if (isChunkLike(name, legacy)) response.cookies.set(name, "", { path: "/", maxAge: 0, secure: true, httpOnly: true, sameSite: "lax" });
    }
  }
  // Tells the sign-in page that this device's session was ended, or its
  // account stopped, so it can say which and clear this device's import
  // records (see session-signal.tsx). The header says the same to a page's own
  // request (session-watch.ts), and is on no other reply (USE-389).
  if (ended !== null) {
    response.cookies.set(SESSION_ENDED_COOKIE, ENDED_MARKER_VALUES[ended], SESSION_ENDED_COOKIE_OPTIONS);
    response.headers.set(SESSION_ENDED_HEADER, ENDED_MARKER_VALUES[ended]);
  }
  // A picture passed on to the image route (USE-130, threat 208). A header
  // set here replaces the route handler's own of the same name (seen on the
  // built app), so this one reply gets the picture's policy instead of the
  // page's, and no Cache-Control from here: the route sets its own on every
  // reply it writes, a day of private caching for a picture and `no-store`
  // for an error. The route reads no nonce, so nothing on it needs one.
  if (passed && request.method === "GET" && IMAGE_ROUTE_PATH.test(request.nextUrl.pathname)) {
    response.headers.set(CSP_HEADER, IMAGE_REPLY_HEADERS[CSP_HEADER]);
    // This browser may now hold a picture in its cache. The sign-in pages
    // empty the cache in the background when they find this marker (USE-173,
    // threat 208). No reply here, or to any page or action, asks for the clear
    // itself: Chrome holds such a reply for as long as its clear takes, about
    // 30 seconds in a long-used profile, and Next.js copies a redirect
    // target's headers onto a server action's reply (threat 244).
    response.cookies.set(PICTURES_CACHED_COOKIE, "1", PICTURES_CACHED_COOKIE_OPTIONS);
    return response;
  }
  // Replaces the fixed policy from next.config.ts on every reply that passes
  // through here, the proxy's own redirects and refusals included. The other
  // security headers come from next.config.ts alone. The busy page keeps its
  // own, which allows its one style block and nothing else (USE-162).
  if (!ownPolicy) response.headers.set(CSP_HEADER, policy);
  // Every reply that passes through here carries this request's nonce, so
  // none of them is for a cache: not a reply made here (a redirect, a 401, a
  // 404), and not one Next.js writes without a header of its own, such as a
  // 405. On a route handler's reply this header replaces the handler's own
  // (the image route above is the one exception), and every page and other
  // handler is `no-store` anyway. On the reply to a server action Next.js's
  // header, from the page the action lands on, wins; see src/app/sign-in/page.tsx.
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  // Only framework assets are skipped, and each pattern is closed off so that
  // a look-alike such as /_next/staticfoo or /favicon.icoX is still gated. Do
  // not skip by file extension: a later route such as /items/x.png would then
  // bypass the gate.
  //
  // A /_next/static/ address with any other percent escape is not skipped:
  // one that cannot be decoded makes Next.js answer a bare 500 before
  // next.config.ts adds any header. The proxy answers it instead, with the
  // policy, as it answers such an address anywhere else. The three escapes
  // that are skipped, %5B, %5D and %40, are how Next.js writes "[", "]" and
  // "@" in a file's address (encodeURIComponent, upper case). They always
  // decode, to a single character that is not "/", "\" or ".". `next dev`
  // names files with them, such as "[root-of-the-server]__….css" and
  // "…_@swc_helpers_….js"; through the proxy those were sent to sign-in, and
  // a signed-out visitor's sign-in page had no styles or scripts (USE-79).
  // A production build names its files with none of them.
  //
  // The installable app's files in public/ are skipped too, each by its exact
  // name: the browser fetches the manifest and its icons without cookies, so
  // through the proxy they would be sent to sign-in and installing would fail.
  // So is the Apple touch icon, src/app/apple-icon.png, like the favicon. They
  // get the fixed policy from next.config.ts. No route may ever live under
  // /icons/: a page there would bypass the gate.
  //
  // So is the Android app's Digital Asset Links file (USE-74), by its exact
  // address: Android fetches it with no cookie and fails on any redirect, so
  // through the proxy the app would never be verified. Its route reads no
  // session and no data. Nothing else under /.well-known/ is skipped.
  //
  // So are Google's G for the "Continue with Google" button (USE-119), one
  // file per theme, by exact name: the signed-out sign-in page shows it, so
  // through the proxy it would be sent to sign-in itself and never load.
  matcher: [
    "/((?!_next/static/(?:[^%]|%5B|%5D|%40)*$|_next/image$|favicon\\.ico$|apple-icon\\.png$|manifest\\.webmanifest$|sw\\.js$|icons/icon-(?:192|512|maskable-512|monochrome-512)\\.png$|google-g-(?:light|dark)\\.png$|\\.well-known/assetlinks\\.json$).*)",
  ],
};
