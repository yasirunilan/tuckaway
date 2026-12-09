import type { BudgetSettings } from "./budget";

/**
 * For tests only: every price 0 and both ceilings at the largest value, so a
 * check always finds the account open. Tests that are about the ceiling set
 * their own numbers.
 */
export const FAR_CEILINGS: BudgetSettings = {
  userCeilingUsd: 1000,
  appCeilingUsd: 1000,
  prices: { describeInput: 0, describeOutput: 0, embed: 0 },
  typicalImageTokens: { input: 6000, output: 2000, embed: 1000 },
};
