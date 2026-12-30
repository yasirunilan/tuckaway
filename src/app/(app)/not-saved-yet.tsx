"use client";

import { useId, useLayoutEffect, useRef } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button } from "@/components/button";
import { ClockIcon, InfoIcon } from "@/components/icons";
import { whenInSentence } from "@/lib/items/time";
import type { EndedShare, KeptShares } from "@/lib/share/kept";
import { DISMISS, ENDED_WHY, endedLine, waitingLines } from "@/lib/share/kept-words";

import { focusHomeHeading, RETURN_FOCUS_FALLBACK } from "./row-delete";

// Home's notices about shares this phone keeps to be saved later (USE-402;
// docs/DESIGN.md, "Shares saved later"): how many wait, then one
// for each that ended without being saved, the newest first. In the layout of
// home's other notices (USE-38). Not a live region: they are read in page
// order. Nothing that was shared is drawn.

type Props = {
  shares: KeptShares;
  now: number;
  timeZone: string | undefined;
  onDismiss(id: string): void;
  /** Home shows the guide, and not the list: its heading takes focus after the last "Dismiss". */
  overGuide?: boolean;
  className?: string;
};

export function NotSavedYet({ shares: { waiting, ended }, now, timeZone, onDismiss, overGuide = false, className = "" }: Props) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const moved = useRef<HTMLButtonElement | null>(null);

  // Focus goes to the next line's "Dismiss", else the one's before, else to
  // the heading. All are drawn already, so it moves before the line goes, and
  // is never on nothing.
  function dismiss(index: number) {
    const next = ended[index + 1] ?? ended[index - 1];
    const button = next ? buttons.current.get(next.id) : undefined;
    if (button) button.focus({ preventScroll: true });
    else focusHomeHeading(overGuide ? RETURN_FOCUS_FALLBACK : undefined);
    moved.current = button ?? null;
    onDismiss(ended[index].id);
  }

  // Once the line is gone and the others have moved up: only as far as the button needs.
  useLayoutEffect(() => {
    moved.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    moved.current = null;
  }, [ended]);

  return (
    <div className={`flex flex-col gap-4 ${className}`}>
      {waiting > 0 ? <Waiting count={waiting} /> : null}
      {ended.map((share, index) => (
        <Ended
          key={share.id}
          share={share}
          now={now}
          timeZone={timeZone}
          onDismiss={() => dismiss(index)}
          buttonRef={(button) => {
            buttons.current.set(share.id, button);
            return () => buttons.current.delete(share.id);
          }}
        />
      ))}
    </div>
  );
}

function Waiting({ count }: { count: number }) {
  const { line1, line2 } = waitingLines(count);
  return (
    <div data-fade-in className="flex items-start gap-2">
      <BesideLine text="label">
        <ClockIcon size={20} className="text-pending" />
      </BesideLine>
      <div className="min-w-0">
        <p className="text-label font-medium text-pending">{line1}</p>
        <p className="mt-1 text-meta text-muted">{line2}</p>
      </div>
    </div>
  );
}

function Ended({ share, now, timeZone, onDismiss, buttonRef }: { share: EndedShare; now: number; timeZone: string | undefined; onDismiss(): void; buttonRef(button: HTMLButtonElement): () => void }) {
  const line = useId();
  return (
    <div data-fade-in className="flex items-start gap-2">
      <BesideLine text="label">
        <InfoIcon size={20} className="text-muted" />
      </BesideLine>
      <div className="min-w-0">
        <p id={line} className="text-label font-medium text-foreground">
          {endedLine(share.kind, whenInSentence(new Date(share.sharedAt).toISOString(), now, timeZone))}
        </p>
        <p className="mt-1 text-meta text-muted">{ENDED_WHY[share.cause]}</p>
        {/* Described by the first line, so a screen reader says which one it dismisses. */}
        <Button ref={buttonRef} variant="text-muted" aria-describedby={line} onClick={onDismiss} className="mt-1">
          {DISMISS}
        </Button>
      </div>
    </div>
  );
}
