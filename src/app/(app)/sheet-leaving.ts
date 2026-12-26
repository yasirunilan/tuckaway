"use client";

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

/** How long a closing sheet slides down, and how long it fades with "Remove animations" on: `--motion-sheet-out` and `--motion-fast` in globals.css. */
export const SLIDE_OUT_MS = 180;
export const FADE_OUT_MS = 100;
/** How much longer than that a closing sheet waits for its `transitionend`, which doesn't always come. */
export const SLIDE_OUT_SPARE_MS = 50;

/**
 * What a sheet draws (USE-332; docs/DESIGN.md, look A's moment 5): `now`
 * while it is open; while it slides out after closing, what it drew at its
 * last moment open, so it doesn't empty or change its words on the way out;
 * and null once it has gone. The sheet is inert while it slides: each sheet
 * sets the attribute on its dialog while closed and still drawing.
 *
 * What it drew may be a token shown once or a setup key, so it is held in
 * this state only, and only for the slide (threats 57 and 156). It is let go:
 * - at the dialog's own `transitionend`, or its slide's length and 50ms
 *   after the close if that never comes;
 * - at once, and drawn before the event is done with, when the document is
 *   hidden or put away (`visibilitychange`, `pagehide`), so neither Android's
 *   recent-apps picture nor the back/forward cache keeps it;
 * - at once when nothing moves once the dialog has closed, as in a browser
 *   without `overlay`, where a closed dialog vanishes;
 * - as the page is hidden (the router keeps it) or goes;
 * - and when the sheet opens again, in that render: it draws `now`.
 *
 * Whether anything moves is read after the commit that closed it, once that
 * commit's effects, the dialog's close() among them, have all run. `now`'s
 * fields are compared one by one, so each must be a prop, a state value or a
 * plain value, never an object made during the render: a new one each time
 * would be kept again on every render, without end.
 */
export function useLeavingSheet<T extends object>(dialog: RefObject<HTMLDialogElement | null>, open: boolean, now: T): T | null {
  const [kept, setKept] = useState<T | null>(open ? now : null);
  const [wasOpen, setWasOpen] = useState(open);
  const [leaving, setLeaving] = useState(false);
  // Taken during the render, as the add sheet's `leaving` is (USE-311).
  if (open && (kept === null || !sameFields(kept, now))) setKept(now);
  if (open !== wasOpen) {
    setWasOpen(open);
    setLeaving(!open);
  }

  useEffect(() => {
    if (!leaving) return;
    const element = dialog.current;
    let live = true;
    let backstop: ReturnType<typeof setTimeout> | undefined;
    const gone = () => {
      if (!live) return;
      live = false;
      setLeaving(false);
      setKept(null);
    };
    const goneNow = () => flushSync(gone);
    // Its own: a transition inside it, such as a switch's, bubbles up to it.
    const ended = (event: Event) => {
      if (event.target === element) gone();
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") goneNow();
    };
    queueMicrotask(() => {
      if (!live) return;
      const moving = element?.getAnimations?.().some((animation) => animation.playState !== "finished") ?? false;
      if (!element || !moving || document.visibilityState === "hidden") return gone();
      element.addEventListener("transitionend", ended);
      document.addEventListener("visibilitychange", hidden);
      window.addEventListener("pagehide", goneNow);
      backstop = setTimeout(gone, (reducedMotion() ? FADE_OUT_MS : SLIDE_OUT_MS) + SLIDE_OUT_SPARE_MS);
    });
    return () => {
      live = false;
      clearTimeout(backstop);
      element?.removeEventListener("transitionend", ended);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", goneNow);
    };
  }, [leaving, dialog]);

  // Hiding the page (the router keeps it) lets go of what was kept.
  useLayoutEffect(
    () => () => {
      setLeaving(false);
      setKept(null);
    },
    [],
  );

  if (open) return now;
  return leaving ? kept : null;
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

function sameFields(a: object, b: object): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
