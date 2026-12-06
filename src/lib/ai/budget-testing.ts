import type { BudgetSettings } from "./budget";

/**
 * For tests only: every price 0 and both ceilings at the largest value, so a
 * check always finds the account open. Tests that are about the ceiling set
 * their own numbers.
 */
export const FAR_CEILINGS: BudgetSettings = {
  userCeilingUsd: 1000,
  deploymentCeilingUsd: 1000,
  prices: { describeInput: 0, describeOutput: 0, embed: 0 },
};
