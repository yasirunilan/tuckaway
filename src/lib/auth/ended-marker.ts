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
//   out", and the sign-out route's reply set it (USE-162), or "Sign out
//   everywhere", and its reply did (USE-389). It asks for no line: the sign-in
//   page only clears this device on it, as Settings does before it leaves, in
//   case the page unloaded first. Only those two replies, each to a post from
//   the app's own page, set it (threat 185).
// - "deleted": this browser deleted its account (USE-105) and the server
//   confirmed it. The server function that deleted it sets a short-lived
//   cookie on its reply, so a link anyone can make never shows "Your account
//   is deleted." (docs/DESIGN.md, "Delete your account", assumption A6).
// - "maybe_deleted": the reply to "Delete account" was lost and the session
//   is gone. The page sets the same cookie with another value from its own
//   script; a link cannot set it either.
//
// Each is read once, when the page loads, and then removed: the address loses
// its parameter at once, and the cookie is deleted once this device has been
// cleared for it, so a reload shows the plain page. The cookies' names and
// values are in ./marker-cookies.ts, which the share worker reads too.

import { SECURE_COOKIES } from "@/lib/security/cookie-mode";

import { GOOGLE_NOTICE_PARAM, googleNoticeOf, type GoogleNotice } from "./google";
import {
  ACCOUNT_DELETED_COOKIE,
  ACCOUNT_DELETED_COOKIE_OPTIONS,
  ACCOUNT_DELETED_VALUES,
  ENDED_MARKER_VALUES,
  SESSION_ENDED_COOKIE,
  SESSION_ENDED_VALUES,
  type EndedReason,
} from "./marker-cookies";

export {
  ACCOUNT_DELETED_COOKIE,
  ACCOUNT_DELETED_COOKIE_OPTIONS,
  ACCOUNT_DELETED_VALUES,
  ENDED_MARKER_VALUES,
  SESSION_ENDED_COOKIE,
  SESSION_ENDED_COOKIE_OPTIONS,
  SESSION_ENDED_VALUES,
  type EndedReason,
} from "./marker-cookies";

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
 * The delete page's marker after a "Delete account" whose reply was lost and
 * whose session is gone: the sign-in page then says the account may have
 * been deleted. In the browser only.
 */
export function markMaybeDeleted(): void {
  document.cookie = `${ACCOUNT_DELETED_COOKIE}=${ACCOUNT_DELETED_VALUES.maybe_deleted}; Path=/; Max-Age=${ACCOUNT_DELETED_COOKIE_OPTIONS.maxAge}; SameSite=Lax${SECURE_COOKIES ? "; Secure" : ""}`;
}

type Taken = { notice: SignInNotice; ended: boolean; signedOut: boolean; deleted: boolean };

let read: Taken | null = null;

function readOnce(): Taken {
  const { cookie } = document;
  read ??= { notice: signInNotice(window.location.search, cookie), ended: hasEndedMarker(cookie), signedOut: hasSignOutMarker(cookie), deleted: deletedMarker(cookie) !== null };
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
 * The notice, with its parameters removed from the address. Run once the page
 * has loaded. In the browser only.
 *
 * `ended` says whether the ended marker was there, whichever line is shown:
 * a Google notice wins the line, but the device's session was still ended
 * from elsewhere, and session-signal.tsx acts on that. `signedOut` says
 * whether the sign-out marker was there (USE-162), which shows no line, and
 * `deleted` whether the deleted marker was, with either of its values.
 *
 * The markers stay until session-signal.tsx has cleared this device for them
 * and calls `removeMarkers` (./marker-cookies.ts). While one is there, the
 * start of "Continue with Google" sends the browser back here once, so a
 * quick press can't leave before that (USE-389).
 */
export function takeSignInNotice(): Taken {
  const found = readOnce();
  const search = withoutNoticeParam(window.location.search);
  if (search !== null) window.history.replaceState(window.history.state, "", `${window.location.pathname}${search}${window.location.hash}`);
  return found;
}
