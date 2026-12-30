import { hostCookieName, SECURE_COOKIES } from "@/lib/security/cookie-mode";

// The two short-lived cookies that say a session is over on this device: the
// ended marker and the deleted marker. What each value means, and the lines
// the sign-in page shows for them, are in ./ended-marker.ts. They are apart
// from it because the share worker watches both by name
// (src/lib/share/worker/emptying.ts) and needs nothing else of it (USE-389).
//
// Neither carries any data: no account, no address, no session.

const ENDED_BASE = "tuckaway-session-ended";
const DELETED_BASE = "tuckaway-account-deleted";

export const SESSION_ENDED_COOKIE = hostCookieName(ENDED_BASE, SECURE_COOKIES);
/**
 * Ten minutes: long enough for the redirect to sign-in, short enough not to
 * greet a later visit.
 *
 * Script can read them, and must: the sign-in page does, and a browser shows
 * the share worker only cookies that script can read. With `httpOnly` the
 * worker's watch would stop with no error, and what this phone keeps for an
 * account would outlive a sign-out (USE-389).
 */
export const SESSION_ENDED_COOKIE_OPTIONS = { path: "/", maxAge: 600, sameSite: "lax", httpOnly: false, secure: SECURE_COOKIES } as const;
/** The ended marker's two values that ask for a line: the session ended, or its account is stopped (USE-265). Set by the proxy alone. */
export const ENDED_MARKER_VALUES = { ended: "1", stopped: "stopped" } as const;
/** Why the proxy signed this device out: which of the ended marker's values it sets. */
export type EndedReason = keyof typeof ENDED_MARKER_VALUES;
/** Every value of the marker: the proxy's two, and the one for a sign-out on this device (USE-162), which asks for no line. */
export const SESSION_ENDED_VALUES = { ...ENDED_MARKER_VALUES, signed_out: "out" } as const;

export const ACCOUNT_DELETED_COOKIE = hostCookieName(DELETED_BASE, SECURE_COOKIES);
/** As the ended marker: ten minutes, and readable by the sign-in page's script, which removes it. */
export const ACCOUNT_DELETED_COOKIE_OPTIONS = SESSION_ENDED_COOKIE_OPTIONS;
/** The deleted marker's two values: set by the server after a confirmed deletion, and by the delete page after a lost reply. */
export const ACCOUNT_DELETED_VALUES = { deleted: "1", maybe_deleted: "unconfirmed" } as const;

/**
 * The proxy's header on exactly the replies on which it sets the ended marker,
 * with the marker's value (USE-389). It tells a page whose request found the
 * session ended from elsewhere, or its account stopped, apart from one whose
 * session only ran out. Never on any other reply, and never with `out`.
 */
export const SESSION_ENDED_HEADER = "x-tuckaway-session-ended";

/** Whether a cookie is one of the two markers with one of its values: a sign-out, a session ended, an account stopped or deleted. */
export function isMarker(name: string | undefined, value: string | undefined): boolean {
  if (name === SESSION_ENDED_COOKIE) return Object.values<string | undefined>(SESSION_ENDED_VALUES).includes(value);
  return name === ACCOUNT_DELETED_COOKIE && Object.values<string | undefined>(ACCOUNT_DELETED_VALUES).includes(value);
}

/**
 * Whether a marker says for certain that a session is over here: a sign-out
 * on this device, an account stopped, or one deleted, also when only the reply
 * was lost. Not the ended marker's first value: a late reply can set it just
 * after "Sign in again", when the same person is coming back (USE-389).
 */
export function isOver(name: string | undefined, value: string | undefined): boolean {
  return isMarker(name, value) && !(name === SESSION_ENDED_COOKIE && value === ENDED_MARKER_VALUES.ended);
}

/** Both markers' names. `secure`: the Google routes take the cookie mode from their settings. */
export function markerNames(secure: boolean = SECURE_COOKIES): string[] {
  return [hostCookieName(ENDED_BASE, secure), hostCookieName(DELETED_BASE, secure)];
}

/**
 * What a reply that starts a session writes: both markers deleted, whatever
 * their value and whether or not the request carried them. One left from a
 * session that ended can then clear nothing in the one that starts (USE-389).
 */
export function markerDeletions(secure: boolean = SECURE_COOKIES) {
  return markerNames(secure).map((name) => ({ name, value: "", options: { ...SESSION_ENDED_COOKIE_OPTIONS, secure, maxAge: 0 } }));
}

/** What deletes one marker from page script. `Secure` comes from the same flag as the name, not from the page's scheme: a `__Host-` deletion without it is refused. */
const deletionOf = (name: string) => `${name}=; Path=/; Max-Age=0; SameSite=Lax${SECURE_COOKIES ? "; Secure" : ""}`;

/** The markers this browser has, each as its name and its value. A cookie of either name with any other value is none. */
function markersHere(): [name: string, value: string][] {
  const cookies = document.cookie.split(";").map((part): [string, string] => {
    const [name, ...value] = part.trim().split("=");
    return [name, value.join("=")];
  });
  return cookies.filter(([name, value]) => isMarker(name, value));
}

/** Whether a session is over on this device and it hasn't been cleared for it yet. In the browser only. */
export function markerIsHere(): boolean {
  return markersHere().length > 0;
}

/** Whether one of the markers here says so for certain (`isOver`). In the browser only. */
export function overIsHere(): boolean {
  return markersHere().some(([name, value]) => isOver(name, value));
}

/**
 * Deletes both markers from page script, once this device is cleared for them:
 * by the sign-in page (src/app/session-signal.tsx), or by a page drawn for a
 * session (src/app/(app)/kept-guard.tsx). In the browser only.
 */
export function removeMarkers(): void {
  for (const [name] of markersHere()) document.cookie = deletionOf(name);
}
