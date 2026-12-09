"use client";

import { pausedNow } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";

import { PausedNotice, usePauseClock } from "../budget-notice";

// The reading notice in Settings (docs/DESIGN.md, "Limits", section 6): the
// last part of the Limits section, 16px below line 1, or below "Couldn't load
// your limits" and its "Try again". Home's words, for `off`, `credit`, `app`
// and `user`: the pauses of imports are for the import row and page only.

const SHOWN: ReadonlySet<BudgetStatus["paused"]> = new Set(["off", "credit", "app", "user"]);

export function SettingsReadingNotice({ budget, serverNow }: { budget: BudgetStatus | null; serverNow: number }) {
  const clock = usePauseClock(serverNow);
  const paused = pausedNow(budget, clock.now);
  if (!budget || !paused || !SHOWN.has(paused)) return null;
  return <PausedNotice budget={budget} paused={paused} now={clock.now} inBrowser={clock.inBrowser} where={{ place: "home" }} className="mt-4 px-4 md:px-0" />;
}
