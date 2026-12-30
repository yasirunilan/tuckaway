"use client";

import { createContext, useContext, useSyncExternalStore } from "react";

import { BesideLine } from "@/components/beside-line";
import { ClockIcon, EyeOffIcon, PauseCircleIcon, SpinnerIcon } from "@/components/icons";
import { noticeText } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";

// The "reading is paused" notice of the daily AI ceiling (docs/DESIGN.md, "AI
// spending ceiling (USE-38)"), and the still clock that stands in for every
// spinner while nothing is being read.

const TICK_MS = 30_000;
function everyTick(onTick: () => void) {
  const timer = setInterval(onTick, TICK_MS);
  return () => clearInterval(timer);
}
const never = () => () => {};

/**
 * A clock for the notice on pages without one of their own: the server's
 * time for the first render, the browser's after it, every 30 seconds.
 * `inBrowser` is false for the server's render, which leaves the time out.
 */
export function usePauseClock(serverNow: number): { now: number; inBrowser: boolean } {
  const now = useSyncExternalStore(everyTick, () => Math.floor(Date.now() / TICK_MS) * TICK_MS, () => serverNow);
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  return { now, inBrowser };
}

/** True while a daily AI ceiling holds reading back. Rows read it to stop their spinners. */
export const ReadingPaused = createContext(false);

/** The spinner of a waiting row, or the still clock while reading is paused, as with "reduce motion". */
export function WaitingIcon() {
  const paused = useContext(ReadingPaused);
  if (paused) return <ClockIcon />;
  return (
    <>
      <SpinnerIcon className="animate-spin motion-reduce:hidden" />
      <ClockIcon className="hidden motion-reduce:block" />
    </>
  );
}

type NoticeProps = {
  budget: BudgetStatus;
  paused: NonNullable<BudgetStatus["paused"]>;
  now: number;
  /** False for the server's render: the time is added in the browser, in its own time zone. */
  inBrowser: boolean;
  where: Parameters<typeof noticeText>[2];
  className?: string;
};

/**
 * Two lines with an icon, no box and nothing to press. Not a live region: it
 * is read in page order. Its words are the app's own; the only figures are
 * the person's own use and limit.
 */
export function PausedNotice({ budget, paused, now, inBrowser, where, className = "" }: NoticeProps) {
  const text = noticeText(budget, paused, where, now, inBrowser);
  const off = text.icon === "off";
  return (
    <div data-fade-in className={`flex items-start gap-2 ${className}`}>
      <BesideLine text="label">{off ? <EyeOffIcon size={20} className="text-muted" /> : <PauseCircleIcon size={20} className="text-pending" />}</BesideLine>
      <div className="min-w-0">
        <p className={`text-label font-medium ${off ? "text-foreground" : "text-pending"}`}>{text.line1}</p>
        <p className="mt-1 text-meta text-muted">{text.line2}</p>
      </div>
    </div>
  );
}
