import { useEffect, useLayoutEffect, useState } from "react";

import type { BudgetStatus } from "@/lib/budget/status";
import { WaitingItemWatch, type ItemLiveHandlers, type WaitingItem } from "@/lib/items/live";

import { usePauseClock } from "../../budget-notice";

// The item page's waiting item turns into its finished form by itself while
// the page is on screen (USE-172's PR (b); docs/DESIGN.md, "Saving feels
// instant (USE-172)", section 5). The asking is src/lib/items/live.ts, at
// home's pace and under the document's floor it shares with home; this ties
// it to the page.

/**
 * The page's watch for `item`, for `owner`, made once for the page, so a
 * press's fast pace (`pressed`) outlasts the failed block it was pressed in.
 * `serverNow` is when the server read the page, or 0 when not known.
 */
export function useItemWatch(owner: string, item: WaitingItem, serverNow: number): WaitingItemWatch {
  const [watch] = useState(
    () =>
      new WaitingItemWatch(owner, { id: item.id, kind: item.kind, createdAt: item.createdAt }, serverNow || null, {
        fetcher: (input, init) => fetch(input, init),
        now: () => Date.now(),
        setTimer: (run, ms) => window.setTimeout(run, ms),
        clearTimer: (timer) => window.clearTimeout(timer as number),
        visible: () => document.visibilityState === "visible",
      }),
  );
  return watch;
}

/**
 * Asks about the item while it waits and the page is shown and on screen:
 * for as long as the block that calls this is drawn. Its answers go to
 * `handlers` as they are now.
 */
export function useWaitingItem(watch: WaitingItemWatch, budget: BudgetStatus | null, handlers: ItemLiveHandlers): void {
  // A layout effect, so they are in place before any effect of this commit can start an ask.
  useLayoutEffect(() => watch.handle(handlers));
  useEffect(() => watch.setBudget(budget), [watch, budget]);
  // Shown and hidden with the page: React runs this effect's clean-up when
  // the router hides the page, or when the item stops waiting, and the effect
  // again when it is shown. The tab's own hiding and showing come as
  // `visibilitychange`; shown again, the page reads the item itself.
  useEffect(() => {
    watch.show();
    const onVisibility = () => watch.visibilityChanged();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      watch.hide();
    };
  }, [watch]);
}

/** setTimeout fires at once past this. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/**
 * The page's clock for its pause notice: the server's time as the page
 * reckons it, the device's clock and the offset the watch last measured, so
 * a device clock that is off doesn't end a pause early or late. It moves
 * every 30 seconds, and at the moment a timed pause in `budget` ends, so the
 * notice is taken away then, without waiting for an ask (des207's condition,
 * 651b6ca2). The server's time for the first render.
 */
export function useItemClock(watch: WaitingItemWatch, serverNow: number, budget: BudgetStatus | null): { now: number; inBrowser: boolean } {
  const clock = usePauseClock(serverNow);
  const resumesAt = budget?.paused ? budget.resumesAt : null;
  const [ended, setEnded] = useState<string | null>(null);
  useEffect(() => {
    const resumes = resumesAt ? Date.parse(resumesAt) : Number.NaN;
    if (!Number.isFinite(resumes)) return;
    const wait = resumes - watch.serverOffset() - Date.now();
    if (wait > LONGEST_TIMER_MS) return;
    const timer = window.setTimeout(() => setEnded(resumesAt), Math.max(0, wait));
    return () => window.clearTimeout(timer);
  }, [watch, resumesAt]);
  if (!clock.inBrowser) return clock;
  const now = clock.now + watch.serverOffset();
  return { now: resumesAt !== null && ended === resumesAt ? Math.max(now, Date.parse(resumesAt)) : now, inBrowser: true };
}
