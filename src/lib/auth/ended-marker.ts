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
// - "stopped": the proxy found this device's account stopped by the owner
//   (USE-265), and set the same cookie with the value `stopped`. The line is
//   the one a stopped account sees after Google, and the marker clears this
//   device's import records as "ended" does. The value only picks the line.
// - The same cookie's value `out`, "signed out": this browser pressed "Sign
//   out" and the sign-out route's reply set it (USE-162). It asks for no line:
//   the sign-in page only clears this device's import records on it, as
//   Settings does before it leaves, in case the page unloaded first. Only that
//   route's reply to a post from the app's own page sets it (threat 185).
// - "deleted": this browser deleted its account (USE-105) and the server
//   confirmed it. The server function that deleted it sets a short-lived
//   cookie on its reply, so a link anyone can make never shows "Your account
//   is deleted." (docs/DESIGN.md, "Delete your account", assumption A6).
// - "maybe_deleted": the reply to "Delete account" was lost and the session
//   is gone. The page sets the same cookie with another value from its own
//   script; a link cannot set it either.
//
// Each is read once, when the page loads, and then removed: the address loses
// its parameter and the cookie is deleted, so a reload shows the plain page.

import { hostCookieName, SECURE_COOKIES } from "@/lib/security/cookie-mode";

import { GOOGLE_NOTICE_PARAM, googleNoticeOf, type GoogleNotice } from "./google";

export const SESSION_ENDED_COOKIE = hostCookieName("tuckaway-session-ended", SECURE_COOKIES);
/** Ten minutes: long enough for the redirect to sign-in, short enough not to greet a later visit. */
export const SESSION_ENDED_COOKIE_OPTIONS = { path: "/", maxAge: 600, sameSite: "lax", httpOnly: false, secure: SECURE_COOKIES } as const;
/** The ended marker's two values that ask for a line: the session ended, or its account is stopped (USE-265). Set by the proxy alone. */
export const ENDED_MARKER_VALUES = { ended: "1", stopped: "stopped" } as const;
/** Why the proxy signed this device out: which of the ended marker's values it sets. */
export type EndedReason = keyof typeof ENDED_MARKER_VALUES;
/** Every value of the marker: the proxy's two, and the sign-out route's (USE-162), which asks for no line. */
export const SESSION_ENDED_VALUES = { ...ENDED_MARKER_VALUES, signed_out: "out" } as const;

export const ACCOUNT_DELETED_COOKIE = hostCookieName("tuckaway-account-deleted", SECURE_COOKIES);
/** As the ended marker: ten minutes, and readable by the sign-in page's script, which removes it. */
export const ACCOUNT_DELETED_COOKIE_OPTIONS = SESSION_ENDED_COOKIE_OPTIONS;
/** The deleted marker's two values: set by the server after a confirmed deletion, and by the delete page after a lost reply. */
export const ACCOUNT_DELETED_VALUES = { deleted: "1", maybe_deleted: "unconfirmed" } as const;

export const SIGNED_OUT_PARAM = "signed_out";
export const SIGNED_OUT_EVERYWHERE = "everywhere";
/** Where "Sign out everywhere" lands after a confirmed `ok`. */
export const SIGNED_OUT_EVERYWHERE_PATH = `/sign-in?${SIGNED_OUT_PARAM}=${SIGNED_OUT_EVERYWHERE}`;

/**
 * The line above "Sign in": USE-48's two, USE-105's two, or one of those
 * after a Google sign-in that did not finish (USE-119, `?google=…`, words in
 * google.ts). The stopped one is also the ended marker's second value
 * (USE-265).
 */
export type SignInNotice = "everywhere" | "ended" | "deleted" | "maybe_deleted" | GoogleNotice | null;

/** Which ended line `cookie` (a `document.cookie` string) asks for, if any. Any other value asks for none. */
export function endedMarker(cookie: string): EndedReason | null {
  for (const part of cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed === `${SESSION_ENDED_COOKIE}=${ENDED_MARKER_VALUES.ended}`) return "ended";
    if (trimmed === `${SESSION_ENDED_COOKIE}=${ENDED_MARKER_VALUES.stopped}`) return "stopped";
  }
  return null;
}

/** Whether `cookie` (a `document.cookie` string) holds the ended marker with either of the proxy's two values. */
export function hasEndedMarker(cookie: string): boolean {
  return endedMarker(cookie) !== null;
}

/** Whether `cookie` (a `document.cookie` string) holds the sign-out marker (USE-162). */
export function hasSignOutMarker(cookie: string): boolean {
  return cookie.split(";").some((part) => part.trim() === `${SESSION_ENDED_COOKIE}=${SESSION_ENDED_VALUES.signed_out}`);
}

/** Which deleted line `cookie` (a `document.cookie` string) asks for, if any. */
export function deletedMarker(cookie: string): "deleted" | "maybe_deleted" | null {
  for (const part of cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed === `${ACCOUNT_DELETED_COOKIE}=${ACCOUNT_DELETED_VALUES.deleted}`) return "deleted";
    if (trimmed === `${ACCOUNT_DELETED_COOKIE}=${ACCOUNT_DELETED_VALUES.maybe_deleted}`) return "maybe_deleted";
  }
  return null;
}

/**
 * Which line the sign-in page shows. A Google notice wins: it answers what
 * the person has just done (docs/DESIGN.md, "Notices after Google"). Then
 * "everywhere": when this browser pressed the button there is nothing to
 * explain.
 */
export function signInNotice(search: string, cookie: string): SignInNotice {
  const params = new URLSearchParams(search);
  const google = googleNoticeOf(params.get(GOOGLE_NOTICE_PARAM));
  if (google !== null) return google;
  // Before "ended": the proxy may also have found this device's session gone.
  const deleted = deletedMarker(cookie);
  if (deleted !== null) return deleted;
  if (params.get(SIGNED_OUT_PARAM) === SIGNED_OUT_EVERYWHERE) return "everywhere";
  return endedMarker(cookie);
}

/** The address without the marker parameters, or null when it has neither. */
export function withoutNoticeParam(search: string): string | null {
  const params = new URLSearchParams(search);
  if (!params.has(SIGNED_OUT_PARAM) && !params.has(GOOGLE_NOTICE_PARAM)) return null;
  params.delete(SIGNED_OUT_PARAM);
  params.delete(GOOGLE_NOTICE_PARAM);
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

/** The same for the deleted marker. */
export function deletedMarkerDeletion(): string {
  return `${ACCOUNT_DELETED_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${SECURE_COOKIES ? "; Secure" : ""}`;
}

/**
 * The delete page's marker after a "Delete account" whose reply was lost and
 * whose session is gone: the sign-in page then says the account may have
 * been deleted. In the browser only.
 */
export function markMaybeDeleted(): void {
  document.cookie = `${ACCOUNT_DELETED_COOKIE}=${ACCOUNT_DELETED_VALUES.maybe_deleted}; Path=/; Max-Age=${ACCOUNT_DELETED_COOKIE_OPTIONS.maxAge}; SameSite=Lax${SECURE_COOKIES ? "; Secure" : ""}`;
}

type Taken = { notice: SignInNotice; ended: boolean; signedOut: boolean };

let read: Taken | null = null;

function readOnce(): Taken {
  read ??= { notice: signInNotice(window.location.search, document.cookie), ended: hasEndedMarker(document.cookie), signedOut: hasSignOutMarker(document.cookie) };
  return read;
}

/**
 * The sign-in page's notice, as this document found it when first asked.
 * Every later call gets the same answer, also after the markers are removed.
 * Changes nothing, so it can be read while drawing. In the browser only.
 */
export function signInNoticeOnce(): SignInNotice {
  return readOnce().notice;
}

/**
 * The notice, and every marker removed: the cookie is deleted and the
 * parameters leave the address, so a reload shows the plain page. Run once
 * the page has loaded. In the browser only.
 *
 * `ended` says whether the ended marker was there, whichever line is shown:
 * a Google notice wins the line, but the device's session was still ended
 * from elsewhere, and session-signal.tsx acts on that. `signedOut` says
 * whether the sign-out marker was there (USE-162), which shows no line.
 */
export function takeSignInNotice(): Taken {
  const found = readOnce();
  if (hasEndedMarker(document.cookie) || hasSignOutMarker(document.cookie)) document.cookie = endedMarkerDeletion();
  if (deletedMarker(document.cookie) !== null) document.cookie = deletedMarkerDeletion();
  const search = withoutNoticeParam(window.location.search);
  if (search !== null) window.history.replaceState(window.history.state, "", `${window.location.pathname}${search}${window.location.hash}`);
  return found;
}
