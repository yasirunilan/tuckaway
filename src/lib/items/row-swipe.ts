// The swipe that reveals a row's Delete on a touch screen (USE-214,
// docs/DESIGN.md "Delete from a row"). Only the rules: where and when a touch
// may become a swipe, how much of the Delete shows, and whether the row opens
// or closes when the finger lifts. A swipe never deletes anything: it only
// shows a button that opens the confirmation. Positions are the page's px,
// times are ms, and "start" and "end" follow the page's direction.

/** A touch that starts this close to either side of the screen is Android's Back, never a swipe. */
export const EDGE_PX = 24;
/** A touch this soon after the page last scrolled only stops the list. */
export const AFTER_SCROLL_MS = 150;
/** How far a touch moves before it is decided, once. Less than this, and it is a tap. */
export const DECIDE_PX = 10;
/** How far across or down a touch goes before it is the row's or the page's. Less than this, and it may still be a tap. */
export const CLAIM_PX = 6;
/** A swipe goes at least this many times as far sideways as up or down. */
export const SIDEWAYS = 2;
/** Lifting while moving at least this fast, measured over the last `FLICK_MS`, is a flick. */
export const FLICK_PX_PER_MS = 0.5;
export const FLICK_MS = 100;
/** How long a row takes to settle open or closed, when motion is not reduced: the stylesheet's `motion-base` (USE-318). */
export const SETTLE_MS = 180;

export type Direction = "ltr" | "rtl";
export type Point = { x: number; y: number; t: number };

/**
 * One touch on one row. `deciding`: it has not moved `DECIDE_PX` yet.
 * `swiping`: it moves the Delete, and `trail` holds where it has been in the
 * last `FLICK_MS`. `ignored`: a scroll, an edge or anything else; the row
 * does not move again during this touch. `open`: the row was open as it
 * started.
 */
export type RowTouch =
  | { phase: "deciding"; start: Point; open: boolean }
  | { phase: "swiping"; start: Point; open: boolean; trail: Point[] }
  | { phase: "ignored" };

/** How far `to` is from `from` toward the row's start. */
function towardStart(from: Point, to: Point, direction: Direction): number {
  return direction === "rtl" ? to.x - from.x : from.x - to.x;
}

/** A touch begins. `width`: the screen's. `scrolledAt`: when the page last scrolled. */
export function startTouch(at: Point, { width, scrolledAt, open }: { width: number; scrolledAt: number; open: boolean }): RowTouch {
  if (at.x < EDGE_PX || at.x > width - EDGE_PX) return { phase: "ignored" };
  if (at.t - scrolledAt < AFTER_SCROLL_MS) return { phase: "ignored" };
  return { phase: "deciding", start: at, open };
}

/**
 * The finger moved. The first `DECIDE_PX` decide the touch: a swipe when it
 * went at least twice as far sideways as up or down, and toward the row's
 * start, unless the row is open, when it can also go toward the end to close
 * it. Anything else is ignored for the rest of the touch.
 */
export function moveTouch(touch: RowTouch, at: Point, direction: Direction): RowTouch {
  if (touch.phase === "ignored") return touch;
  if (touch.phase === "swiping") return { ...touch, trail: [...touch.trail.filter((point) => at.t - point.t <= FLICK_MS), at] };
  const across = at.x - touch.start.x;
  const down = at.y - touch.start.y;
  if (Math.hypot(across, down) < DECIDE_PX) return touch;
  const sideways = Math.abs(across) >= SIDEWAYS * Math.abs(down);
  const way = touch.open || towardStart(touch.start, at, direction) > 0;
  return sideways && way ? { phase: "swiping", start: touch.start, open: touch.open, trail: [touch.start, at] } : { phase: "ignored" };
}

/**
 * Whether a finger went further sideways than up or down, from where it came
 * down; null while it has not gone `CLAIM_PX` either way. Asked from the
 * first move the page is given, not from `DECIDE_PX`: a phone's first one
 * comes at about 9px, and can be the only one that the page may cancel.
 */
export function goesSideways(from: { x: number; y: number }, at: { x: number; y: number }): boolean | null {
  const across = Math.abs(at.x - from.x);
  const down = Math.abs(at.y - from.y);
  return Math.max(across, down) < CLAIM_PX ? null : across > down;
}

/** How much of the Delete shows, from 0 to `full`, its whole width: it follows the finger and never goes further. */
export function revealOf(touch: RowTouch, at: Point, full: number, direction: Direction): number {
  if (touch.phase !== "swiping") return touch.phase === "deciding" && touch.open ? full : 0;
  const shown = (touch.open ? full : 0) + towardStart(touch.start, at, direction);
  return Math.min(full, Math.max(0, shown));
}

/**
 * The finger lifted. A swipe opens or closes the row, never leaving it half
 * open: a flick decides by its way, anything slower by whether half the
 * Delete shows. Null for a touch that was not a swipe, a tap included.
 */
export function endTouch(touch: RowTouch, at: Point, full: number, direction: Direction): "open" | "close" | null {
  if (touch.phase !== "swiping") return null;
  const recent = [...touch.trail, at].filter((point) => at.t - point.t <= FLICK_MS);
  const from = recent[0];
  const speed = at.t > from.t ? towardStart(from, at, direction) / (at.t - from.t) : 0;
  if (speed >= FLICK_PX_PER_MS) return "open";
  if (speed <= -FLICK_PX_PER_MS) return "close";
  return revealOf(touch, at, full, direction) * 2 >= full ? "open" : "close";
}

/** A touch that never moved `DECIDE_PX`: it opens the item, as a tap always has. */
export const isTap = (touch: RowTouch): boolean => touch.phase === "deciding";
