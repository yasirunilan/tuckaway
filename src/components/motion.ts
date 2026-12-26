/**
 * The motion tokens of src/app/globals.css (docs/DESIGN.md, A2), for the
 * movements started from script. A test holds them to the stylesheet's.
 */
export const MOTION_FAST_MS = 100;
export const MOTION_SAVED_MS = 600;
export const EASE_ARRIVE = "cubic-bezier(0.2, 0, 0, 1)";

/**
 * The classes of a picture as it arrives (look A, moment 8): it fades in over
 * `motion-base` with `ease-arrive`, and shows at once with reduced motion.
 * A transition, never a CSS animation: a page the router kept, hidden, plays
 * its animations again when it is shown, and a picture already there must not
 * fade again.
 */
export const PICTURE_FADE = "transition-opacity duration-(--motion-base) ease-arrive motion-reduce:transition-none";

/** Whether the browser can start an animation from script. Not on the server, nor in a test's page without it. */
export function canAnimate(): boolean {
  return typeof Element !== "undefined" && typeof Element.prototype.animate === "function";
}

/** Android's "Remove animations", as the browser reports it now. */
export function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Fades `element` in over `motion-fast` with `ease-arrive`, from nothing to
 * the opacity its styles give it (look A, moment 14). With reduced motion it
 * is shown at once. Nothing else about it changes, so it is in its place,
 * focusable and read, from the start.
 */
export function fadeIn(element: Element): void {
  if (!canAnimate() || reducedMotion()) return;
  element.animate([{ opacity: 0, offset: 0 }], { duration: MOTION_FAST_MS, easing: EASE_ARRIVE });
}
