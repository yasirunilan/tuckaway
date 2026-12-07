import type { BudgetSettings } from "@/lib/ai/budget";

// The parts of the daily AI ceiling (USE-38) that hold no provider knowledge.
// Kept apart from src/lib/ai/budget.ts so that a route that only reads the
// caller's own status does not load the AI settings code before it answers
// (tests/built/eager-chunks.test.ts).

/** The prices and ceilings as the database functions take them. */
export function budgetArgs(budget: BudgetSettings) {
  return {
    p_price_input: budget.prices.describeInput,
    p_price_output: budget.prices.describeOutput,
    p_price_embed: budget.prices.embed,
    p_user_ceiling: budget.userCeilingUsd,
  };
}

/** The next UTC midnight after `now`: when a ceiling lifts and held jobs are due again. */
export function nextUtcMidnight(now: number): Date {
  const day = new Date(now);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1));
}

/**
 * Imported images are read only while the owner's spend today is under this
 * share of their ceiling, so the rest of the day stays free for what they
 * save (the owner's decision of 6 December 2026, USE-56). Fixed: not a
 * setting.
 */
export const IMPORT_SHARE = 0.8;

/**
 * The ceiling imported images are read up to. The one place the share is
 * worked out, for the worker's check and for the screens alike. Rounded to
 * 13 decimal places, so float noise (0.3 * 0.8 is 0.24000000000000002) never
 * reaches the database's exact comparison: a ceiling setting has at most 12.
 */
export function importCeilingUsd(ceiling: number): number {
  return Number((ceiling * IMPORT_SHARE).toFixed(13));
}
