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
    p_deployment_ceiling: budget.deploymentCeilingUsd,
  };
}

/** The next UTC midnight after `now`: when a ceiling lifts and held jobs are due again. */
export function nextUtcMidnight(now: number): Date {
  const day = new Date(now);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1));
}
