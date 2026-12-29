"use client";

import { BesideLine } from "@/components/beside-line";
import { ErrorIcon, PauseCircleIcon } from "@/components/icons";
import type { SlowDown } from "@/lib/limits/slow-down";

import { useLineFocus } from "./line-focus";

type Props = {
  slowDown: SlowDown;
  children: string;
  /**
   * The line replaces the button that was just pressed, as it does for the
   * day, and focus was still there (`focusStillOn`): it moves to the line, so
   * it is not lost with the button. The line is then drawn outside the alert
   * region, so it is read once (USE-254).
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
  const focus = takeFocus && slowDown.forTheDay;
  const line = useLineFocus(focus);

  if (!slowDown.forTheDay && !asWait) {
    return (
      <p data-fade-in className="flex items-start gap-2 text-label text-danger">
        <BesideLine>
          <ErrorIcon />
        </BesideLine>
        <span>{children}</span>
      </p>
    );
  }
  return (
    <p ref={line} tabIndex={focus ? -1 : undefined} data-fade-in className="flex items-start gap-2 text-label text-foreground outline-none">
      <BesideLine>
        <PauseCircleIcon className="text-pending" />
      </BesideLine>
      <span>{children}</span>
    </p>
  );
}
