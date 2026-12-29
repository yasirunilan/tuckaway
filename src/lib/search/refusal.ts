import type { SlowDown } from "@/lib/limits/slow-down";

// The latest time search was turned away for the account's request limits
// (USE-116), kept outside the search box's state for as long as the page is
// open. Leaving home and coming back draws the box afresh; without this, each
// return would send one more search, which the server refuses and still
// counts towards the day. A reload starts it again, as a day's refusal says.
// One account's refusal never holds another account's search back.

let held: { owner: string; slowDown: SlowDown } | null = null;

/** When a refusal stops holding: the minute's at its Retry-After, the day's at the next UTC midnight. */
function endsAt(slowDown: SlowDown): number {
  return slowDown.forTheDay ? Date.parse(slowDown.resetsAt) : slowDown.at + slowDown.retryAfter * 1000;
}

/** Keep `slowDown` for `owner`, unless one already kept for them lasts longer. */
export function noteRefusal(owner: string, slowDown: SlowDown): void {
  if (held && held.owner === owner && endsAt(held.slowDown) >= endsAt(slowDown)) return;
  held = { owner, slowDown };
}

/** The refusal still holding `owner`'s search at `now`, or null. */
export function heldRefusal(owner: string, now: number): SlowDown | null {
  if (!held || held.owner !== owner) return null;
  // A day's refusal holds until the page is loaded again, as its words say.
  if (!held.slowDown.forTheDay && endsAt(held.slowDown) <= now) return null;
  return held.slowDown;
}

/**
 * The latest refusal if it came at `since` or later, even one that has ended,
 * or null. For home made again (USE-326): one that came while home was away
 * hasn't been shown, and a home the router kept shows it on return too.
 */
export function refusalSince(owner: string, since: number): SlowDown | null {
  return held && held.owner === owner && held.slowDown.at >= since ? held.slowDown : null;
}

/** Forget every refusal: for tests, which share one module. */
export function forgetRefusals(): void {
  held = null;
}
