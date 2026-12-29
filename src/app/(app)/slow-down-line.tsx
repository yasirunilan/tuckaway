"use client";

import { useLayoutEffect, useRef } from "react";

import { ErrorIcon, PauseCircleIcon } from "@/components/icons";
import type { SlowDown } from "@/lib/limits/slow-down";

type Props = {
  slowDown: SlowDown;
  children: string;
  /**
   * The line replaces the button that was just pressed, as it does for the
   * day: focus moves to the line, so it is not lost with the button.
   */
  takeFocus?: boolean;
  /**
   * The minute's too is drawn as a wait, not an error: nobody pressed
   * anything, and the place has no error line (USE-303).
   */
  asWait?: boolean;
};

/**
 * A request turned away for the account's request limits (USE-116), in a
 * place that already shows refusals: for a minute, as that place's error
 * line; for the day, a wait with a known end, so the pause circle in
 * `pending` and the text in `foreground`, never the error colour
 * (docs/DESIGN.md, "Limits", section 0).
 */
export function SlowDownLine({ slowDown, children, takeFocus = false, asWait = false }: Props) {
  const line = useRef<HTMLParagraphElement>(null);
  const focus = takeFocus && slowDown.forTheDay;
  // A layout effect, so focus moves in the same task as the change that took
  // the button away, before anything is painted: it never falls to the page
  // in between (USE-240).
  useLayoutEffect(() => {
    if (focus) line.current?.focus();
  }, [focus]);

  if (!slowDown.forTheDay && !asWait) {
    return (
      <p data-fade-in className="flex items-start gap-2 text-label text-danger">
        <ErrorIcon className="mt-0.5" />
        <span>{children}</span>
      </p>
    );
  }
  return (
    <p ref={line} tabIndex={focus ? -1 : undefined} data-fade-in className="flex items-start gap-2 text-label text-foreground outline-none">
      <PauseCircleIcon className="mt-0.5 text-pending" />
      <span>{children}</span>
    </p>
  );
}
