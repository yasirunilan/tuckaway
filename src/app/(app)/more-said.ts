import { useCallback, useEffect, useRef } from "react";

import { itemPath } from "@/lib/items/opened";
import type { ListItem } from "@/lib/items/summary";

import { useRegion } from "./live-region";
import { useSheetOverHome } from "./sheet-over-home";

/** An answer that comes sooner than this is said on its own, without "Loading…" before it. */
export const LOADING_SAID_AFTER_MS = 1000;
export const LOADING = "Loading…";
/** Said when new rows have come and focus doesn't go to them. */
export const MORE_LOADED = "More items loaded.";

/** A press that moves focus to the button does so just before its click. */
const SAME_PRESS_MS = 500;

/** The place in `items` of the first row that a page added below the ones drawn `before`, or their number when it added none. */
export function firstNewRow(before: readonly ListItem[], items: readonly ListItem[]): number {
  const drawn = new Set(before.map((row) => row.id));
  let start = items.length;
  while (start > 0 && !drawn.has(items[start - 1].id)) start -= 1;
  return start;
}

/**
 * What a screen reader hears of "Show more", and "Try again" in its place
 * (USE-363; docs/DESIGN.md, Home, "What a screen reader hears after a press
 * of Show more"): "Loading…" when the answer takes longer than a second, and
 * that more items have come, unless focus went to the first of them, as it
 * does after the last page. A failure is said by the line above the button.
 *
 * TalkBack reads the button, "Loading…" by then, only when the press moves
 * focus to it. On a button that had focus before, it reads nothing, so only
 * then is "Loading…" said here.
 *
 * A region of its own, drawn with the list: search results in the list's
 * place take what it says with them, and nothing else that home says is
 * dropped when an answer takes "Loading…" back.
 */
export function useMoreSaid({ loading, items }: { loading: boolean; items: readonly ListItem[] }) {
  const sheetOver = useSheetOverHome();
  const [said, say, clear] = useRegion(sheetOver);
  const focusedAt = useRef(-Infinity);
  const unread = useRef(false);

  useEffect(() => {
    if (!loading) return;
    clear();
    const timer = unread.current ? setTimeout(() => say(LOADING, false), LOADING_SAID_AFTER_MS) : undefined;
    return () => {
      clearTimeout(timer);
      // Home was left, or a sheet opened over it: nobody waits at the button any more.
      unread.current = false;
    };
  }, [loading, sheetOver, say, clear]);

  const drawn = useRef({ items, loading });
  useEffect(() => {
    const before = drawn.current;
    drawn.current = { items, loading };
    if (!before.loading || loading) return;
    clear();
    const start = firstNewRow(before.items, items);
    // Not when the list started over meanwhile: then no new row is below one that was there.
    if (start === items.length || (start === 0 && before.items.length > 0)) return;
    // Focus went there as they were drawn, and the row is read.
    if (document.activeElement?.getAttribute("href") === itemPath(items[start].id)) return;
    say(MORE_LOADED, false);
    // Taken out again, so that nobody comes upon it after the button.
    say("", false);
  }, [items, loading, say, clear]);
  // A page that came while home was hidden isn't news once home is shown.
  useEffect(
    () => () => {
      drawn.current = { ...drawn.current, loading: false };
    },
    [],
  );

  return {
    said,
    /** The button took focus, at this time by its event. */
    focused: useCallback((at: number) => {
      focusedAt.current = at;
    }, []),
    /** The button was pressed, at this time by its event. */
    pressed: useCallback((at: number) => {
      unread.current = at - focusedAt.current > SAME_PRESS_MS;
    }, []),
  };
}
