import { embedSettingsGiven, readDescribeModel, readEmbedModel } from "./config";
import { defaultDescribePrice, defaultEmbedPrice, TYPICAL_IMPORTED_IMAGE_TOKENS, type DescribePrice, type ItemTokens } from "./prices";

// The daily AI ceiling (USE-38): one for each user, never one for the whole
// deployment (the owner's decision of 6 December 2026: one user's spending
// must never block another's). Its settings, and the arguments the database
// checks take. Spend is money, worked out from the user's own token counters
// for the UTC day and the prices here. The check is made by the worker
// (`Queue.checkBudget`) and by search (`ai_budget_for_me`), before each paid
// call. `spend >= ceiling` means stop, so a ceiling of 0 turns paid calls off.

export type BudgetPrices = {
  /** US dollars per million describe input tokens. */
  describeInput: number;
  /** US dollars per million describe output tokens. */
  describeOutput: number;
  /** US dollars per million embedding tokens. 0 when embeddings are off. */
  embed: number;
};

export type BudgetSettings = {
  /** US dollars one user may spend in a UTC day. */
  userCeilingUsd: number;
  prices: BudgetPrices;
  /**
   * The tokens of a typical imported screenshot, for the import estimate
   * (USE-56). Here so that the screens, which load these settings lazily,
   * get it without loading the AI code up front. Not a setting.
   */
  typicalImageTokens: Readonly<ItemTokens>;
};

/** What a check found. `user`: the user's own ceiling is reached. */
export type BudgetVerdict = "open" | "user";

/** $0.10 an account a day: the owner's number of 9 December 2026, for many accounts (USE-100, USE-117). It was $0.30 for one owner. */
export const DEFAULT_CEILINGS_USD = { perUser: 0.1 } as const;

/** The largest value any of the four settings takes. The database refuses anything larger. */
export const BUDGET_SETTING_MAX = 1000;

/**
 * The most decimal places the ceiling takes (USE-81). The screens show it to
 * four places, so a finer one would be shown as another amount than the
 * real one. Trailing zeros do not count: 0.30000 is 0.3.
 */
export const CEILING_DECIMALS = 4;

export const BUDGET_SETTINGS = [
  "AI_DAILY_CEILING_PER_USER_USD",
  "AI_DESCRIBE_INPUT_PRICE_PER_MTOK",
  "AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK",
  "AI_EMBED_PRICE_PER_MTOK",
] as const;
type BudgetSettingName = (typeof BUDGET_SETTINGS)[number];

/**
 * A budget setting is wrong, or missing for a model that has no default
 * price. `setting` is the setting's name in lower case, fit for a log line;
 * never its value. Paid calls stop until it is fixed: a bad value never lifts
 * the ceiling.
 */
export class BudgetConfigError extends Error {
  readonly setting: string;
  constructor(setting: BudgetSettingName) {
    super(
      setting === "AI_DAILY_CEILING_PER_USER_USD"
        ? `${setting} must be a plain decimal from 0 to ${BUDGET_SETTING_MAX} with at most ${CEILING_DECIMALS} decimal places.`
        : `${setting} is not a valid budget setting.`,
    );
    this.name = "BudgetConfigError";
    this.setting = setting.toLowerCase();
  }
}

// Plain decimals only: no sign, exponent, hex, Infinity or NaN.
const DECIMAL = /^(?:\d{1,4}(?:\.\d{1,12})?|\.\d{1,12})$/;

/**
 * One amount. Unset or empty means `fallback`, and with no fallback the
 * setting is required. A value of only spaces is not blank: it is a value
 * that is not a number, and it stops paid calls like any other. `places`:
 * the most decimal places it takes, not counting trailing zeros; the
 * pattern alone allows twelve.
 */
function readAmount(env: Record<string, string | undefined>, name: BudgetSettingName, fallback: number | null, places?: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") {
    if (fallback === null) throw new BudgetConfigError(name);
    return fallback;
  }
  const text = raw.trim();
  if (!DECIMAL.test(text)) throw new BudgetConfigError(name);
  if (places !== undefined && (text.split(".")[1] ?? "").replace(/0+$/, "").length > places) throw new BudgetConfigError(name);
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > BUDGET_SETTING_MAX) throw new BudgetConfigError(name);
  return value;
}

/**
 * The four budget settings. A price left blank takes the default for the
 * configured model; a model with no default needs its price stated. The
 * embed price is read only when embeddings are on. Throws `BudgetConfigError`.
 */
export function readBudgetSettings(env: Record<string, string | undefined> = process.env): BudgetSettings {
  // A model whose settings cannot be read has no default price, so its
  // prices must be stated. Search, which never describes, is then not
  // stopped by a describe setting it does not use, as long as the prices are
  // given.
  let describe: DescribePrice | null = null;
  try {
    describe = defaultDescribePrice(readDescribeModel(env));
  } catch {
    describe = null;
  }
  let embed: number | null = null;
  try {
    const model = readEmbedModel(env);
    embed = model ? defaultEmbedPrice(model) : null;
  } catch {
    embed = null;
  }
  return {
    userCeilingUsd: readAmount(env, "AI_DAILY_CEILING_PER_USER_USD", DEFAULT_CEILINGS_USD.perUser, CEILING_DECIMALS),
    prices: {
      describeInput: readAmount(env, "AI_DESCRIBE_INPUT_PRICE_PER_MTOK", describe?.input ?? null),
      describeOutput: readAmount(env, "AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK", describe?.output ?? null),
      embed: embedSettingsGiven(env) ? readAmount(env, "AI_EMBED_PRICE_PER_MTOK", embed) : 0,
    },
    typicalImageTokens: TYPICAL_IMPORTED_IMAGE_TOKENS,
  };
}

// Not provider code, so they live outside src/lib/ai/: the routes that read
// a user's own status load them without loading this file.
export { budgetArgs, nextUtcMidnight } from "@/lib/budget/args";
