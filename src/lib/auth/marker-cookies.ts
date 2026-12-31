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

/** Why a session is over on this device, as the markers tell it: ended from elsewhere, its account stopped, signed out here, or its account deleted. */
export type MarkerReason = keyof typeof SESSION_ENDED_VALUES | "deleted";

/**
 * What a cookie says of the session if it is one of the two markers with one
 * of its values, or null for any other. An account that may have been deleted,
 * its reply lost, counts as deleted.
 *
 * Every reason but `ended` is for certain. A late reply can set that one just
 * after "Sign in again", when the same person is coming back (USE-389).
 */
export function markerReason(name: string | undefined, value: string | undefined): MarkerReason | null {
  if (name === ACCOUNT_DELETED_COOKIE) return Object.values<string | undefined>(ACCOUNT_DELETED_VALUES).includes(value) ? "deleted" : null;
  if (name !== SESSION_ENDED_COOKIE) return null;
  return (["ended", "stopped", "signed_out"] as const).find((reason) => SESSION_ENDED_VALUES[reason] === value) ?? null;
}

/** Why the proxy ended the session, from SESSION_ENDED_HEADER on its reply, or null for a reply without it. A value this version doesn't know is an ended session. */
export function endedReasonOf(headers: Headers): EndedReason | null {
  const value = headers.get(SESSION_ENDED_HEADER);
  if (value === null) return null;
  return value === ENDED_MARKER_VALUES.stopped ? "stopped" : "ended";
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
  return cookies.filter(([name, value]) => markerReason(name, value) !== null);
}

/**
 * Why a session is over on this device, when it hasn't been cleared for it
 * yet, or null with no marker here. With both, the account is deleted. In the
 * browser only.
 */
export function reasonHere(): MarkerReason | null {
  const reasons = markersHere().map(([name, value]) => markerReason(name, value));
  return reasons.includes("deleted") ? "deleted" : (reasons[0] ?? null);
}

/**
 * Deletes both markers from page script, once this device is cleared for them:
 * by the sign-in page (src/app/session-signal.tsx), or by a page drawn for a
 * session (src/app/(app)/kept-guard.tsx). In the browser only.
 */
export function removeMarkers(): void {
  for (const [name] of markersHere()) document.cookie = deletionOf(name);
}
