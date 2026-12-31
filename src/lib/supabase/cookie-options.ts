import { isChunkLike, type CookieOptionsWithName } from "@supabase/ssr";

import { hostCookieName, SECURE_COOKIES } from "@/lib/security/cookie-mode";

/** The session cookie's name without the prefix. `@supabase/ssr` adds `.0`, `.1`… when it splits a long session. */
export const SESSION_COOKIE_BASE = "tuckaway-auth-token";

/**
 * The session cookie's name and attributes for one mode: in production
 * `__Host-tuckaway-auth-token` with `Secure`, otherwise `tuckaway-auth-token`
 * without, so local development works over http (USE-70, threat 185).
 *
 * The name is fixed rather than the library's `sb-<project ref>-auth-token`,
 * so the proxy, the tests and the docs have one name to look for, and it does
 * not depend on the sign-in provider's address. `@supabase/ssr` uses it for
 * every key it derives (chunks, code verifiers), so the prefix covers them.
 *
 * httpOnly differs from the library default on purpose: no browser Supabase
 * client exists, so page scripts never need the session and must not be able
 * to read it. The lifetime is left at the library default (400 days), which is
 * what keeps the owner signed in after the browser is closed. There is never a
 * `domain`: a `__Host-` cookie with one is refused, and without the prefix one
 * would share the session with every subdomain.
 */
export function sessionCookieOptions(secure: boolean): CookieOptionsWithName {
  return {
    name: hostCookieName(SESSION_COOKIE_BASE, secure),
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
  };
}

/** Shared by the server client and the proxy client so both read and write the session cookie the same way. */
export const cookieOptions: CookieOptionsWithName = sessionCookieOptions(SECURE_COOKIES);

/**
 * What `@supabase/ssr` writes into the session cookie: the tokens and their
 * times, without the account's stored details, which it would otherwise put
 * beside them (USE-409). Every client of the app is made with it, and a cookie
 * written either way is read by both.
 *
 * The library calls the setting experimental, so
 * src/lib/auth/session-cookie.test.ts looks at the cookie it really writes.
 * With it, reading `user` on a session from `getSession()` throws. The app
 * never does: it reads the token's claims, or asks the sign-in service.
 */
export const SESSION_CONTENT = "tokens-only";

/**
 * Whether a cookie is part of the session in this mode: the name itself or a
 * numbered chunk of it, exactly as `@supabase/ssr` reads them.
 */
export function isSessionCookie(name: string, options: CookieOptionsWithName = cookieOptions): boolean {
  return typeof options.name === "string" && isChunkLike(name, options.name);
}

/**
 * The session cookie's name before USE-70, which the library derived from the
 * Supabase address. The app no longer reads it; the proxy only deletes it.
 */
export function legacySessionCookieName(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
}
