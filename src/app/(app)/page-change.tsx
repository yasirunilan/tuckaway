"use client";

import { type ReactNode, useEffect, ViewTransition } from "react";

import { BACK_CHANGE } from "./page-change-types";

const [BACK] = BACK_CHANGE;
// Forward, the next page rises into place while this one fades out. A link
// back (BACK_CHANGE) looks like a step back through history: this page goes
// at once ("none" leaves it out of the change), and the page it returns to
// fades in where it is.
const ENTER = { [BACK]: "page-back-in", default: "page-in" };
const EXIT = { [BACK]: "none", default: "page-out" };

/** The mark on the document while the page a step through history lands on fades in. */
export const STEP_MARK = "data-page-step";

/**
 * A page's content below its top bar, for the change between pages (USE-310;
 * docs/DESIGN.md, A6 moment 1). A link to another page, which the router runs
 * as a transition, plays the change; the CSS is the `page-*` rules in
 * src/app/globals.css. A step through history, Back or Forward, is not one:
 * React draws it in the same task, so that the browser can put the view back
 * where it was (S1), and the page it lands on then fades in where it is
 * (`watchPageChanges`). A part of the page that loads later just appears
 * (`default="none"`), once the change has ended: React holds a deferred
 * render, such as the item's answer replacing its first frame, until the
 * change it is running ends. Browsers without view transitions, and reduced
 * motion, swap at once.
 */
export function PageChange({ children }: { children: ReactNode }) {
  useEffect(watchPageChanges, []);
  return (
    <ViewTransition enter={ENTER} exit={EXIT} default="none">
      {children}
    </ViewTransition>
  );
}

let listening = false;
// Each step through history, so that only the latest one's fade takes the mark off.
let steps = 0;

/**
 * Watches for what ends a change, and for steps through history.
 *
 * A touch or a key during a change ends it at once (A6: "a second tap during
 * a change ends the change at once, and does what it would have done"). While
 * a link's change runs, Chrome sends every touch to the page's root, so the
 * change is skipped as the finger comes down; a tap's click is aimed when the
 * finger lifts, and then reaches what is under it. A mouse button's click is
 * aimed where it went down, so one pressed during a link's change is lost;
 * the change is still ended. Keys go to the focused element either way. A
 * step's fade doesn't cover the page, so what is under the finger gets every
 * touch and click.
 *
 * A step through history marks the document (`STEP_MARK`) until the page it
 * lands on has faded in. The fade changes nothing but opacity, so the page is
 * at its place from its first frame, and the browser's own putting back of
 * the view is never held up or done again.
 */
export function watchPageChanges(): void {
  if (listening || typeof document === "undefined") return;
  listening = true;
  const root = document.documentElement;
  const end = () => {
    document.activeViewTransition?.skipTransition();
    root.removeAttribute(STEP_MARK);
  };
  document.addEventListener("pointerdown", end, { capture: true, passive: true });
  document.addEventListener("keydown", end, { capture: true, passive: true });
  window.addEventListener("popstate", (event) => {
    // A browser that can't play a change between pages swaps at once, on a
    // step too. One that has drawn its own change for this step, as Chrome
    // does for a swipe back on Android, would show the page twice with a fade
    // after it.
    if (!("startViewTransition" in document) || event.hasUAVisualTransition) return;
    const step = ++steps;
    root.setAttribute(STEP_MARK, "");
    // By the next frame the page the step lands on is drawn, and fading in.
    // If it isn't drawn yet, as when it is still on its way, there is no fade
    // and the mark goes now, so that it can't catch a later change.
    requestAnimationFrame(() => {
      const fades = document.getAnimations().filter((animation) => animation instanceof CSSAnimation && animation.animationName === "page-step");
      void Promise.allSettled(fades.map((fade) => fade.finished)).then(() => {
        if (step === steps) root.removeAttribute(STEP_MARK);
      });
    });
  });
}
