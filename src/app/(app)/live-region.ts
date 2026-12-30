import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** How long each text stays in the region before the next replaces it. */
export const REGION_HOLD_MS = 1500;
/** The region is empty this long before a text, so the same words twice in a row are read twice. */
export const REGION_GAP_MS = 50;

/**
 * One live region of the import and export pages, and of home (USE-336).
 * Each text stays at least
 * 1.5 s before the next replaces it, so none is lost; the region is emptied
 * first so the same words twice in a row are read twice. `clear` empties the
 * queue and the region.
 *
 * The router keeps a page that is left, hidden, and React runs effect
 * clean-ups when it hides it and the effects again when it shows it. The
 * timer is let go on hiding, and a text asked for while hidden waits: what
 * is still waiting is said once the page is shown again (USE-149). A text
 * leaves the queue only when it is written into the region, so one cut off
 * by hiding is said on coming back. One said with `lasting` false is dropped
 * instead: it is only true of the showing it was said in (USE-303).
 *
 * `held` says whether a sheet is open over the page, which makes the rest of
 * it inert. Home gives it, and so do import and export for their status and
 * the questions they ask (USE-253). A text waits then too. For
 * `REGION_HOLD_MS` after it is no longer held every text waits, also one that
 * first comes in that time: what the sheet said as it closed, such as
 * "Saved.", is heard first (USE-336), and TalkBack, landing on the Save
 * button, drops nothing (USE-359). A region given `held` is also emptied as a
 * sheet opens and as the page is left, because a screen reader reads again
 * what it still holds when the sheet closes, or the page is shown. `clear`
 * leaves the wait after a sheet running: what is said next still needs it
 * (USE-363).
 */
export function useRegion(held?: boolean): [string, (text: string, lasting?: boolean) => void, () => void] {
  const [text, setText] = useState("");
  const queue = useRef<{ text: string; lasting: boolean }[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The timer that waits after a sheet has closed. */
  const landing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = useRef(false);
  const holding = useRef(held === true);
  const home = held !== undefined;
  const [wasHeld, setWasHeld] = useState(held);
  if (wasHeld !== held) {
    setWasHeld(held);
    if (held) setText("");
  }

  const next = useCallback(function next() {
    if (queue.current.length === 0 || holding.current) {
      timer.current = null;
      return;
    }
    setText("");
    timer.current = setTimeout(() => {
      setText(queue.current.shift()?.text ?? "");
      timer.current = setTimeout(next, REGION_HOLD_MS);
    }, REGION_GAP_MS);
  }, []);

  useEffect(() => {
    shown.current = true;
    if (!timer.current) next();
    return () => {
      shown.current = false;
      queue.current = queue.current.filter(({ lasting }) => lasting);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (home) setText("");
    };
  }, [next, home]);

  useLayoutEffect(() => {
    if (!held) return;
    holding.current = true;
    // A text about to be written stays in the queue.
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    return () => {
      holding.current = false;
      if (shown.current) landing.current = timer.current = setTimeout(next, REGION_HOLD_MS);
    };
  }, [held, next]);

  const say = useCallback(
    (value: string, lasting = true) => {
      queue.current.push({ text: value, lasting });
      if (shown.current && !timer.current && !holding.current) next();
    },
    [next],
  );

  const clear = useCallback(() => {
    queue.current = [];
    setText("");
    if (timer.current !== null && timer.current === landing.current) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  return [text, say, clear];
}
