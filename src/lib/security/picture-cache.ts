// Emptying the browser's cache of this site's pictures (USE-173, threat 208,
// decision 148).
//
// Pictures are kept in the browser's private cache for a day (USE-130), so on
// a shared browser the next person could be shown the last account's from
// the cache. `Clear-Site-Data: "cache"` empties it, but Chrome holds the reply
// that carries it until the clear is done, and in a long-used profile that is
// about 30 seconds: it scans the whole disk cache, not only this site's. So no
// reply anyone waits for carries it (threat 244). Instead:
//
// - The proxy marks a browser that may hold pictures: every image request it
//   passes on sets the marker cookie. It carries no data and is not a timer.
// - Every sign-in page, which is where every way a session ends lands, checks
//   for the marker once it has loaded and, if it is there, sends one POST to
//   the endpoint below without waiting for it. Chrome holds only that fetch
//   while it clears; the page is already drawn and keeps working.
// - The marker is deleted only after the endpoint answers 2xx. Chrome answers
//   the fetch only once the data is cleared, so a clear cut short (the tab
//   closed) leaves the marker, and the next signed-out sign-in page clears again.
//
// This is the only file in src/ that names the header, and it exports no value
// that holds the name: only the endpoint's route uses `handleClearCache`, which
// sends it (a static test keeps all three so, USE-267). The browser's half
// imports nothing from the server.

import { hostCookieName, SECURE_COOKIES } from "@/lib/security/cookie-mode";
import { isSameOrigin } from "@/lib/auth/origin";

const CACHE_CLEAR_HEADER = "Clear-Site-Data";
const CLEAR_CACHE = '"cache"';

/** The endpoint the sign-in pages call. Not under /sign-in, so the deployment's rate rule on sign-in POSTs never counts it. */
export const CLEAR_CACHE_PATH = "/api/session/clear-cache";

export const PICTURES_CACHED_COOKIE = hostCookieName("tuckaway-pictures-cached", SECURE_COOKIES);
/**
 * 400 days, Chrome's longest. Readable by script, which deletes it after a
 * clear; `Lax`, so a POST from another site never carries it.
 */
export const PICTURES_CACHED_COOKIE_OPTIONS = { path: "/", maxAge: 400 * 24 * 60 * 60, sameSite: "lax", httpOnly: false, secure: SECURE_COOKIES } as const;

/** Whether `cookie` (a `document.cookie` string or a request's Cookie header) holds the marker. */
export function hasPicturesMarker(cookie: string | null | undefined): boolean {
  return (cookie ?? "").split(";").some((part) => part.trim() === `${PICTURES_CACHED_COOKIE}=1`);
}

/** What deletes the marker from page script. `Secure` comes from the same flag as the name, as for the ended marker. */
export function picturesMarkerDeletion(): string {
  return `${PICTURES_CACHED_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${SECURE_COOKIES ? "; Secure" : ""}`;
}

/**
 * The browser's half: if this browser may hold pictures, asks the endpoint to
 * empty the cache, and deletes the marker once it has. The caller does not
 * wait for it: the reply takes as long as Chrome's clear. The default
 * credentials mode (same-origin) is kept, because Chrome ignores the header
 * on a reply whose request could not carry cookies. In the browser only.
 */
export async function clearPicturesIfMarked(): Promise<void> {
  if (!hasPicturesMarker(document.cookie)) return;
  try {
    const reply = await fetch(CLEAR_CACHE_PATH, { method: "POST" });
    if (reply.ok) document.cookie = picturesMarkerDeletion();
  } catch {
    // The marker stays, so the next signed-out sign-in page tries again.
  }
}

const NOTHING_STORED = { "Cache-Control": "no-store" };

/**
 * The endpoint's half. It reads no session, database or storage: the only
 * thing it can do is ask the caller's own browser to empty this site's cache.
 * The header goes only on a POST from this app's own page (`isSameOrigin`)
 * that carries the marker and no `Authorization` header, so another site
 * cannot set it off and a program gets nothing from it. A cross-site request
 * is refused 403; any other gets 204 with no header.
 */
export function handleClearCache(request: Request): Response {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...NOTHING_STORED, Allow: "POST" } });
  if (!isSameOrigin(request)) return new Response(null, { status: 403, headers: NOTHING_STORED });
  if (request.headers.get("authorization") !== null || !hasPicturesMarker(request.headers.get("cookie"))) return new Response(null, { status: 204, headers: NOTHING_STORED });
  return new Response(null, { status: 204, headers: { ...NOTHING_STORED, [CACHE_CLEAR_HEADER]: CLEAR_CACHE } });
}
