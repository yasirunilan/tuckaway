import { isUuid } from "./cursor";

// The item page's empty frame (USE-313, decision 236): the top bar and the
// loading shape, the same for every item and every account. The router
// fetches it once and keeps it, so a tap on any row opens the item page at
// once. It is asked for at a touch on a row's link, on home or in search,
// never when rows are drawn or come into view: nothing is fetched for
// someone who never touches a row. Asking for it reads no item and counts
// nothing.
//
// The router keeps the frame for 5 minutes (its default `staleTimes.static`)
// and doesn't say when it goes, so it is asked for again at the next touch
// once 5 minutes 15 seconds have passed since the last ask. The 15 seconds
// cover the frame's own round trip, since the router's 5 minutes start when
// it arrives. An ask that finds the frame still kept fetches nothing, and the
// page can't tell the two apart, so asking at every touch would not keep it.

/** How long after an ask the next touch asks again: the router's 5 minutes, and 15 seconds for the frame's round trip. */
export const ASK_AGAIN_MS = 5 * 60_000 + 15_000;

// When the frame was last asked for, in this document. Written only from a
// touch in the browser: on the server this memory would be every request's.
let askedAt: number | null = null;

/**
 * A touch on the link to `href`, an item's address: asks `prefetch` for the
 * item page's empty frame, unless it was asked for less than `ASK_AGAIN_MS`
 * ago. Nothing for any other address, and nothing on the server.
 */
export function askForItemFrame(prefetch: (href: string) => void, href: string, now: number = Date.now()): void {
  if (typeof window === "undefined" || !href.startsWith("/items/") || !isUuid(href.slice("/items/".length))) return;
  if (askedAt !== null && now - askedAt < ASK_AGAIN_MS) return;
  askedAt = now;
  prefetch(href);
}

/** For tests, through `resetOpened`: no ask made yet. */
export function resetItemFrame(): void {
  askedAt = null;
}
