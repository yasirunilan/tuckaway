import { useCallback, useEffect, useRef, useState } from "react";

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
 * by hiding is said on coming back.
 *
 * While `held`, as while a sheet is open over the page, which makes the rest
 * of it inert, a text waits too. Once it is no longer held the queue goes on
 * after `REGION_HOLD_MS`, so what the sheet said as it closed, such as
 * "Saved.", is heard first (USE-336).
 */
export function useRegion(held = false): [string, (text: string) => void, () => void] {
  const [text, setText] = useState("");
  const queue = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = useRef(false);
  const holding = useRef(held);

  const next = useCallback(function next() {
    if (queue.current.length === 0 || holding.current) {
      timer.current = null;
      return;
    }
    setText("");
    timer.current = setTimeout(() => {
      setText(queue.current.shift() ?? "");
      timer.current = setTimeout(next, REGION_HOLD_MS);
    }, REGION_GAP_MS);
  }, []);

  useEffect(() => {
    shown.current = true;
    if (!timer.current) next();
    return () => {
      shown.current = false;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [next]);

  useEffect(() => {
    holding.current = held;
    if (held || !shown.current || timer.current || queue.current.length === 0) return;
    timer.current = setTimeout(next, REGION_HOLD_MS);
  }, [held, next]);

  const say = useCallback(
    (value: string) => {
      queue.current.push(value);
      if (shown.current && !timer.current && !holding.current) next();
    },
    [next],
  );

  const clear = useCallback(() => {
    queue.current = [];
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setText("");
  }, []);

  return [text, say, clear];
}
