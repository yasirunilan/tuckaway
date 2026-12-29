import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { itemDataText, type SlowDown } from "@/lib/limits/slow-down";

import { LANDING_MS } from "./answer-region";
import { SlowDownLine } from "./slow-down-line";

// Home was shown again and its read was turned away for the account's request
// limits (USE-303; docs/DESIGN.md, "When home shown again is turned away"):
// the line above the rows, or first on the guide, and what a screen reader
// hears of it.

type LineProps = {
  slowDown: SlowDown;
  /** Says it, the first time it is seen (`useSayTurnedAway`). */
  onSeen(slowDown: SlowDown): (() => void) | undefined;
  /** Where it sits: its space and side margins. */
  className: string;
};

/** The line. Give it a key of its refusal's, so that being turned away again puts it in afresh. */
export function TurnedAwayLine({ slowDown, onSeen, className }: LineProps) {
  useEffect(() => onSeen(slowDown), [onSeen, slowDown]);
  return (
    <div className={className}>
      <SlowDownLine slowDown={slowDown} asWait>
        {itemDataText(slowDown)}
      </SlowDownLine>
    </div>
  );
}

/**
 * Says the line once for each time home is turned away, when it is first
 * seen: with a search on screen that is once the box is cleared. Not sooner
 * than `LANDING_MS` after home is shown, because TalkBack drops what comes
 * while it lands on a control. What isn't said by the time home is left isn't
 * said later: the next refusal says its own.
 *
 * `turnedAway`: what home holds now. Home made again starts from the refusal
 * it held, which isn't said again.
 */
export function useSayTurnedAway(turnedAway: SlowDown | null, say: (text: string, lasting: boolean) => void): LineProps["onSeen"] {
  /** The last refusal that is said, or is not to be said any more. */
  const done = useRef(turnedAway);
  const latest = useRef(turnedAway);
  const shownAt = useRef(0);
  useLayoutEffect(() => {
    latest.current = turnedAway;
  }, [turnedAway]);
  // Run again each time the router shows home, and its clean-up as it is left.
  useLayoutEffect(() => {
    shownAt.current = Date.now();
    return () => {
      done.current = latest.current;
    };
  }, []);

  return useCallback(
    (slowDown) => {
      if (done.current === slowDown) return;
      const timer = setTimeout(
        () => {
          done.current = slowDown;
          say(itemDataText(slowDown), false);
        },
        Math.max(0, shownAt.current + LANDING_MS - Date.now()),
      );
      return () => clearTimeout(timer);
    },
    [say],
  );
}
