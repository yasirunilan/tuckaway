import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Whether focus is still on the pressed `button`, or on nothing. A line that
 * takes the button's place then takes focus too; focus moved elsewhere while
 * the answer was awaited is where the person is, and stays there (USE-254;
 * docs/DESIGN.md, "Limits", "Focus"). Asked as the answer comes, while the
 * button is still drawn. Not on a page the router has hidden by then: focus
 * on nothing is the page's that is shown.
 */
export function focusStillOn(button: HTMLElement | null): boolean {
  if (!button || !(button.checkVisibility?.() ?? true)) return false;
  const focused = document.activeElement;
  return focused === button || focused === null || focused === document.body;
}

/**
 * For such a line, which is drawn outside the alert region beside it: having
 * focus, it is read, and the region would have it read twice. A layout
 * effect, so focus moves in the same task as the change that took the button
 * away, before anything is painted (USE-240). Once only: not when the router
 * shows a kept page again.
 */
export function useLineFocus(takeFocus: boolean): RefObject<HTMLParagraphElement | null> {
  const line = useRef<HTMLParagraphElement>(null);
  const moved = useRef(false);
  useLayoutEffect(() => {
    if (!takeFocus || moved.current) return;
    moved.current = true;
    line.current?.focus();
  }, [takeFocus]);
  return line;
}
