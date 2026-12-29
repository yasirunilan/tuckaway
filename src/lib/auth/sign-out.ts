import { NextResponse, type NextRequest } from "next/server";

import { cookieOptions } from "@/lib/supabase/cookie-options";

import { SESSION_ENDED_COOKIE, SESSION_ENDED_COOKIE_OPTIONS, SESSION_ENDED_VALUES } from "./marker-cookies";
import { isSameOrigin } from "./origin";
import { SIGN_IN_PATH } from "./routes";
import { isAuthStorageCookie, readStoredSession, stillValid } from "./session-cookie";

// "Sign out" (USE-162): a plain form post to POST /api/sign-out, from Settings
// and from the busy page. It works while busy because it never asks for a
// refresh: the session is read from the cookies with @supabase/ssr's own
// helpers, never loaded through the auth library, which refreshes a session
// whose access token has run out. The proxy passes this address on with the
// session's cookies as they are when the refresh guard has checked the token
// (or, with legacy keys, the cookie's shape), and without them otherwise,
// which the proxy clears on the reply (USE-225): this route then finds no
// session to end.
//
// - A session whose access token still works (always, outside busy: the
//   proxy has just refreshed it) is ended on the sign-in service with one
//   logout call, "local", with its own token, never the service key.
// - While busy the token has run out and the service is not asked: this
//   browser is signed out, and the session stays on the service until it is
//   refreshed or ended everywhere, with its refresh token in no browser.
//
// Either way every cookie the auth library keeps for the session is deleted,
// and the sign-out marker is set: the sign-in page clears this device's
// import records on it (threat 106), even when Settings' own clear was cut
// short by the page unloading, and the share worker empties what this phone
// keeps for the account, with no page open at all (USE-389). Only this reply
// and "Sign out everywhere"'s set that value, and only for a post from the
// app's own page, so a link or another site cannot make a device clear
// anything (threat 185).

export type SignOutDeps = {
  /** Ends one session on the sign-in service with its own access token, "local". */
  logout(accessToken: string): Promise<{ error: unknown }>;
  /** Milliseconds since 1970. */
  now(): number;
};

const NO_STORE = { "cache-control": "private, no-store" } as const;

/**
 * Only a post from a page of this app: the browser says it is same-origin,
 * and the `Origin` it sends with a post, when it sends one, is this app's.
 * A same-site page (another subdomain) or a request without the browser's
 * header is refused too.
 */
export function fromOwnPage(request: Pick<Request, "headers">): boolean {
  if (request.headers.get("sec-fetch-site") !== "same-origin") return false;
  return request.headers.get("origin") === null || isSameOrigin(request);
}

/** Logged by kind only: never the token, the account or the address. */
function logFailure(error: unknown): void {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`Sign-out failed: ${typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : "unknown"}`);
}

export async function handleSignOut(request: NextRequest, deps: SignOutDeps): Promise<Response> {
  if (!fromOwnPage(request)) {
    return Response.json({ error: "forbidden_origin", message: "This request did not come from the app." }, { status: 403, headers: NO_STORE });
  }

  const session = await readStoredSession(request.cookies);
  if (session && stillValid(session, deps.now())) {
    try {
      const { error } = await deps.logout(session.accessToken);
      if (error) logFailure(error);
    } catch (error) {
      // This browser is still signed out below.
      logFailure(error);
    }
  }

  // A relative address, so the browser stays on the host it used. 303: the
  // browser follows with a GET.
  const response = new NextResponse(null, { status: 303, headers: { Location: SIGN_IN_PATH, ...NO_STORE } });
  const deletion = { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax", secure: cookieOptions.secure === true } as const;
  for (const { name } of request.cookies.getAll()) if (isAuthStorageCookie(name)) response.cookies.set(name, "", deletion);
  response.cookies.set(SESSION_ENDED_COOKIE, SESSION_ENDED_VALUES.signed_out, SESSION_ENDED_COOKIE_OPTIONS);
  return response;
}
