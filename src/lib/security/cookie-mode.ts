// Whether this build's cookies carry the `__Host-` prefix and `Secure`. One
// flag decides both, because a browser silently drops a `__Host-` cookie that
// is not `Secure`: the two must never disagree (USE-70, threat 185).
//
// The flag is NODE_ENV, not anything read from the request or the settings.
// `next build` writes "production" into every bundle it makes (the proxy,
// server code and client code alike), whatever NODE_ENV the server later runs
// with; `next dev` writes "development" and vitest sets "test". So a
// production build cannot run without the prefix, and a stray setting or a
// reverse proxy that does not forward the scheme cannot turn it off. The one
// way a `next build` gets "development" is a development build, which
// src/lib/security/cookie-mode.test.ts forbids.
//
// No imports, so the sign-in page's client code can use it too.

/** True in every production build: cookies are `__Host-` and `Secure`. */
export const SECURE_COOKIES = process.env.NODE_ENV === "production";

/**
 * The cookie's name for this mode. Browsers store a `__Host-` cookie only
 * from a secure reply of the app's own host, with `Secure`, `Path=/` and no
 * `Domain`, so another subdomain or a plain-http reply cannot plant it.
 */
export function hostCookieName(base: string, secure: boolean): string {
  return secure ? `__Host-${base}` : base;
}
