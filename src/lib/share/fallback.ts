/** Where a share that never reached the service worker is sent: the share page says nothing was saved. */
export const MISSED_SHARE_PATH = "/share?missed=1";

/**
 * The reply of /share-target when the service worker did not catch the share
 * (it was never registered, or the site's data was cleared). It takes no
 * request on purpose: the body, which may hold a full-size photo with its
 * location, is never read, and nothing is saved.
 */
export function missedShare(): Response {
  return new Response(null, { status: 303, headers: { location: MISSED_SHARE_PATH, "cache-control": "private, no-store" } });
}
