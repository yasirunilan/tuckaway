// What the sign-in page says above its form, and the marker that asks for
// each line. Neither carries any data: no account, no address, no session.
//
// - "everywhere": this browser pressed "Sign out everywhere" and the sign-in
//   service confirmed it. The settings page loads sign-in with
//   `?signed_out=everywhere`. Text only: a link that fakes it shows a
//   harmless sentence.
// - "ended": the proxy found this device's session ended from elsewhere and
//   set a short-lived cookie. A crafted link cannot set a cookie. In a
//   production build the cookie is `__Host-tuckaway-session-ended`, which a
//   page on another subdomain or a plain-http reply cannot plant either, so
//   neither can make a device clear its import records (USE-70, threat 185).
//   Under `next dev` it has no prefix. Whether an ended session clears them
//   is awaiting the owner's decision (USE-48, question 2).
//
// Each is read once, when the page loads, and then removed: the address loses
// its parameter and the cookie is deleted, so a reload shows the plain page.

import { hostCookieName, SECURE_COOKIES } from "@/lib/security/cookie-mode";

export const SESSION_ENDED_COOKIE = hostCookieName("tuckaway-session-ended", SECURE_COOKIES);
/** Ten minutes: long enough for the redirect to sign-in, short enough not to greet a later visit. */
export const SESSION_ENDED_COOKIE_OPTIONS = { path: "/", maxAge: 600, sameSite: "lax", httpOnly: false, secure: SECURE_COOKIES } as const;

export const SIGNED_OUT_PARAM = "signed_out";
export const SIGNED_OUT_EVERYWHERE = "everywhere";
/** Where "Sign out everywhere" lands after a confirmed `ok`. */
export const SIGNED_OUT_EVERYWHERE_PATH = `/sign-in?${SIGNED_OUT_PARAM}=${SIGNED_OUT_EVERYWHERE}`;

export type SignInNotice = "everywhere" | "ended" | null;

/** Whether `cookie` (a `document.cookie` string) holds the ended marker. */
export function hasEndedMarker(cookie: string): boolean {
  return cookie.split(";").some((part) => part.trim() === `${SESSION_ENDED_COOKIE}=1`);
}

/**
 * Which line the sign-in page shows. "everywhere" wins: when this browser
 * pressed the button there is nothing to explain.
 */
export function signInNotice(search: string, cookie: string): SignInNotice {
  if (new URLSearchParams(search).get(SIGNED_OUT_PARAM) === SIGNED_OUT_EVERYWHERE) return "everywhere";
  return hasEndedMarker(cookie) ? "ended" : null;
}

/** The address without the marker parameter, or null when it has none. */
export function withoutNoticeParam(search: string): string | null {
  const params = new URLSearchParams(search);
  if (!params.has(SIGNED_OUT_PARAM)) return null;
  params.delete(SIGNED_OUT_PARAM);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

/**
 * What deletes the marker from page script. `Secure` comes from the same flag
 * as the name, not from the page's scheme: a `__Host-` deletion without it is
 * refused, and the name and its attributes must never disagree.
 */
export function endedMarkerDeletion(): string {
  return `${SESSION_ENDED_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${SECURE_COOKIES ? "; Secure" : ""}`;
}

let read: { notice: SignInNotice } | null = null;

/**
 * The sign-in page's notice, as this document found it when first asked.
 * Every later call gets the same answer, also after the markers are removed.
 * Changes nothing, so it can be read while drawing. In the browser only.
 */
export function signInNoticeOnce(): SignInNotice {
  read ??= { notice: signInNotice(window.location.search, document.cookie) };
  return read.notice;
}

/**
 * The notice, and both markers removed: the cookie is deleted and the
 * parameter leaves the address, so a reload shows the plain page. Run once
 * the page has loaded. In the browser only.
 */
export function takeSignInNotice(): SignInNotice {
  const notice = signInNoticeOnce();
  if (hasEndedMarker(document.cookie)) document.cookie = endedMarkerDeletion();
  const search = withoutNoticeParam(window.location.search);
  if (search !== null) window.history.replaceState(window.history.state, "", `${window.location.pathname}${search}${window.location.hash}`);
  return notice;
}
