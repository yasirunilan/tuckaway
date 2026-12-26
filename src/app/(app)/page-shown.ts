"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

import { STEP_MARK } from "./page-change";

/** How long after a sheet that opened by itself is open its failure's words go in, so they are read after its name (USE-201). */
export const WORDS_AFTER_MS = 100;

/**
 * Whether the page this is drawn in is shown (USE-201): not hidden by the
 * router, and still at the address it was shown at. An answer that lands
 * after its page was left may change that page's own state and the
 * document's notes; it may navigate, open a dialog or move focus only while
 * this says so (docs/ARCHITECTURE.md, "Pages the router keeps").
 *
 * The address counts as well as the mark: it changes at `popstate`, a moment
 * before React hides the page, and a little longer before with a page change
 * (USE-310). It is read in a layout effect's set-up, by when the router has
 * written the page's own address (in an insertion effect), after a link as
 * after Back or Forward, and compared as read, so an address typed with
 * capitals still counts. A Strict Mode clean-up run again as the page is
 * shown only sets the mark again.
 */
export function usePageShown(): () => boolean {
  const at = useRef<string | null>(null);
  useLayoutEffect(() => {
    at.current = window.location.pathname;
    return () => {
      at.current = null;
    };
  }, []);
  return useCallback(() => at.current !== null && window.location.pathname === at.current, []);
}

/**
 * Calls `open` once a sheet that opens by itself may (USE-201; docs/DESIGN.md
 * 2d, "How a sheet opens by itself"): once no page change runs, neither a
 * link's nor the fade a step through history lands with, and no other sheet
 * is open or still sliding out, so two sheets never show at once. First
 * asked at the next task, once every listener of what showed the page has
 * run. Returns a function that calls it off.
 */
export function whenSheetMayOpen(element: HTMLDialogElement, open: () => void): () => void {
  let live = true;
  const observer = new MutationObserver(() => check());
  function check() {
    if (!live) return;
    observer.disconnect();
    const change = document.activeViewTransition;
    if (change) {
      void change.finished.then(check, check);
      return;
    }
    const root = document.documentElement;
    if (root.hasAttribute(STEP_MARK)) {
      observer.observe(root, { attributes: true, attributeFilter: [STEP_MARK] });
      return;
    }
    const other = [...document.querySelectorAll("dialog")].find((each) => each !== element && (each.open || moving(each)));
    if (other?.open) {
      // Either may come alone (`useDialogClosed`); a second call finds nothing left to wait for, or is called off.
      other.addEventListener("close", check, { once: true });
      other.addEventListener("toggle", check, { once: true });
      return;
    }
    if (other) {
      void Promise.allSettled(other.getAnimations().map((animation) => animation.finished)).then(check);
      return;
    }
    live = false;
    open();
  }
  const timer = setTimeout(check, 0);
  return () => {
    live = false;
    clearTimeout(timer);
    observer.disconnect();
  };
}

/** A closed dialog still sliding out (USE-332). */
function moving(dialog: HTMLDialogElement): boolean {
  return dialog.getAnimations?.().some((animation) => animation.playState !== "finished") ?? false;
}
