import type { BudgetSettings } from "@/lib/ai/budget";

import { lineArgs, type Line } from "./lines";

// The parts of the daily AI ceiling (USE-38) that hold no provider knowledge.
// Kept apart from src/lib/ai/budget.ts so that a route that only reads the
// caller's own status does not load the AI settings code before it answers
// (tests/built/eager-chunks.test.ts).

/**
 * The prices and the line as the database functions take them: the whole
 * ceiling, or exactly 4/5 of it for an imported image (USE-56). Every amount
 * is exact decimal text, never a float (USE-76).
 */
export function budgetArgs(budget: BudgetSettings, line: Line = "whole") {
  return lineArgs(budget, line);
}

/** The next UTC midnight after `now`: when the day's spend starts again at 0, the latest a ceiling holds jobs back. */
export function nextUtcMidnight(now: number): Date {
  const day = new Date(now);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1));
}

/**
 * Imported images are read only while the owner's spend today is under this
 * share of their ceiling, so the rest of the day stays free for what they
 * save (the owner's decision of 6 December 2026, USE-56). Fixed: not a
 * setting. For the words ("80%") only: the line itself is drawn in whole
 * numbers in lines.ts, at exactly 4/5.
 */
export const IMPORT_SHARE = 0.8;
