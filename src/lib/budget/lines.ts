import type { BudgetSettings } from "@/lib/ai/budget";

// The two lines of the daily AI ceiling (USE-38, USE-56), drawn exactly
// (USE-76). The worker's check in the database is exact numeric arithmetic;
// floating point here would put a spend of exactly 80% at
// 0.23999999999999996 and show no pause while the database holds imports.
// So both sides count in whole numbers:
//
//   * a setting (a price in $ per million tokens, or the ceiling in $) in
//     units of 10⁻¹²: every setting has at most 12 decimal places and is at
//     most 1000, so `toFixed(12)` gives it exactly;
//   * spend, tokens × price units, in units of 10⁻¹⁸ dollars;
//   * the whole line, ceiling units × 10⁶, and the import line, ceiling units
//     × 8 × 10⁵, which is exactly 4/5 of it.
//
// A line is reached when spend ≥ line, as in `ai_budget_for_job`.
//
// No Supabase and no runtime import from src/lib/ai: client components load
// pace.ts, which loads this.

/** `whole`: the user's ceiling. `imports`: the 80% that imported images are read up to. */
export type Line = "whole" | "imports";

/** The token counts a spend is worked out from. */
export type LineTokens = { inputTokens: number; outputTokens: number; embeddingTokens: number };

/** The settings a line is drawn from. */
export type LineBudget = Pick<BudgetSettings, "userCeilingUsd" | "prices">;

/** The settings the whole app's line is drawn from (USE-100). */
export type AppBudget = Pick<BudgetSettings, "appCeilingUsd" | "prices">;

const SETTING_DECIMALS = 12;
const SETTING_MAX = 1000;
/** Ceiling units (10⁻¹² $) to spend units (10⁻¹⁸ $). */
const WHOLE = 1_000_000n;
/** 4/5 of WHOLE. `IMPORT_SHARE` in args.ts is the same share, for the words. */
const IMPORTS = 800_000n;

/** A setting in units of 10⁻¹². Throws `RangeError` for a value that is not a setting: off the 12-decimal grid, negative, over 1000 or not finite. */
export function settingUnits(value: number): bigint {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > SETTING_MAX) throw new RangeError("not a budget setting");
  const text = value.toFixed(SETTING_DECIMALS);
  // 0.1 + 0.2 prints as 0.300000000000, which reads back as another number.
  if (Number(text) !== value) throw new RangeError("not a budget setting");
  return BigInt(text.replace(".", ""));
}

function tokenUnits(count: number): bigint {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError("not a token count");
  return BigInt(count);
}

/** Spend in units of 10⁻¹⁸ dollars. Throws `RangeError` for a count that is not a whole number of tokens, or a price that is not a setting. */
export function spendUnits(tokens: LineTokens, prices: LineBudget["prices"]): bigint {
  return (
    tokenUnits(tokens.inputTokens) * settingUnits(prices.describeInput) +
    tokenUnits(tokens.outputTokens) * settingUnits(prices.describeOutput) +
    tokenUnits(tokens.embeddingTokens) * settingUnits(prices.embed)
  );
}

/** A line in units of 10⁻¹⁸ dollars. */
export function lineUnits(ceilingUsd: number, line: Line): bigint {
  return settingUnits(ceilingUsd) * (line === "whole" ? WHOLE : IMPORTS);
}

/** Whether spend has reached the line: `spend >= line`, the database's rule. */
export function reached(tokens: LineTokens, budget: LineBudget, line: Line): boolean {
  return spendUnits(tokens, budget.prices) >= lineUnits(budget.userCeilingUsd, line);
}

/** Units of 10⁻¹⁸ dollars as dollars, the nearest number. For display and estimates only: it decides nothing. */
export function unitsToUsd(units: bigint): number {
  return Number(decimal(units, 18));
}

/**
 * What is left under the line, in dollars: 0 once it is reached, and more
 * than 0 whenever it is not. For the import estimate only.
 */
export function roomUsd(tokens: LineTokens, budget: LineBudget, line: Line): number {
  const room = lineUnits(budget.userCeilingUsd, line) - spendUnits(tokens, budget.prices);
  return room > 0n ? unitsToUsd(room) : 0;
}

/** Whole units of 10^-scale as exact decimal text, such as "0.300000000000". */
function decimal(units: bigint, scale: number): string {
  const digits = units.toString().padStart(scale + 1, "0");
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

/**
 * The prices and the line as `ai_budget_for_job` takes them: exact decimal
 * text, never a float, which the database reads into `numeric` as written.
 * The prices and the whole ceiling at 12 decimal places, the import line at
 * 13 (4/5 of a 12-place number needs one more).
 */
export function lineArgs(budget: LineBudget, line: Line) {
  const ceiling = settingUnits(budget.userCeilingUsd);
  return {
    ...priceArgs(budget.prices),
    p_user_ceiling: line === "whole" ? decimal(ceiling, SETTING_DECIMALS) : decimal(ceiling * 8n, SETTING_DECIMALS + 1),
  };
}

/**
 * The whole app's ceiling and R, the most one job can spend, as
 * `ai_admit_job` takes them (USE-100): exact decimal text. R is `bound`
 * priced at the current prices, in dollars, to 18 places, which holds it
 * exactly. `bound` comes from src/lib/ai/job-bound.ts; it is passed in so
 * that this file loads nothing from src/lib/ai.
 */
export function appArgs(budget: AppBudget, bound: LineTokens) {
  return {
    p_app_ceiling: decimal(settingUnits(budget.appCeilingUsd), SETTING_DECIMALS),
    p_reserve: decimal(spendUnits(bound, budget.prices), 18),
  };
}

/** The prices alone, as `ai_check_app` takes them. */
export function priceArgs(prices: LineBudget["prices"]) {
  return {
    p_price_input: decimal(settingUnits(prices.describeInput), SETTING_DECIMALS),
    p_price_output: decimal(settingUnits(prices.describeOutput), SETTING_DECIMALS),
    p_price_embed: decimal(settingUnits(prices.embed), SETTING_DECIMALS),
  };
}
