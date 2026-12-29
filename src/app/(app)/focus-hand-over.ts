"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

import { usePageShown } from "./page-shown";

/**
 * Focus for a "Try again" that reads a part of the page again (USE-250,
 * docs/DESIGN.md, Components). Called right before the change that takes
 * `from` away, with what then puts focus on the control in its place. It
 * does so only if focus is on `from` and the page is shown: focus that was
 * moved elsewhere meanwhile stays there, and an answer that comes after the
 * page was left moves nothing, then or when the page is shown again.
 *
 * `drawn` is the state that the change makes anew. Focus moves in a layout
 * effect, so in the same task as the change, before anything is painted.
 * Returns whether it will move.
 */
export function useFocusHandOver(drawn: unknown): (from: HTMLElement | null, move: () => void) => boolean {
  const shown = usePageShown();
  const next = useRef<(() => void) | null>(null);
  // React runs every layout effect again as a page is shown again: a move still waiting as it was left is dropped.
  useLayoutEffect(
    () => () => {
      next.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    const move = next.current;
    next.current = null;
    move?.();
  }, [drawn]);
  return useCallback(
    (from, move) => {
      if (from === null || document.activeElement !== from || !shown()) return false;
      next.current = move;
      return true;
    },
    [shown],
  );
}
