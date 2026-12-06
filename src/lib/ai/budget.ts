import { embedSettingsGiven, readDescribeModel, readEmbedModel } from "./config";
import { defaultDescribePrice, defaultEmbedPrice, type DescribePrice } from "./prices";

// The daily AI ceiling (USE-38): its settings, and the arguments the database
// checks take. Spend is money, worked out in the database from today's token
// counters and the prices here. The check itself is made by the worker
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
  /** US dollars the whole deployment may spend in a UTC day. */
  deploymentCeilingUsd: number;
  prices: BudgetPrices;
};

/** What a check found. `user`: the user's own ceiling is reached. `deployment`: the deployment's. */
export type BudgetVerdict = "open" | "user" | "deployment";

/** The owner's numbers of 5 December 2026. */
export const DEFAULT_CEILINGS_USD = { perUser: 0.3, deployment: 0.6 } as const;

/** The largest value any of the five settings takes. The database refuses anything larger. */
export const BUDGET_SETTING_MAX = 1000;

export const BUDGET_SETTINGS = [
  "AI_DAILY_CEILING_PER_USER_USD",
  "AI_DAILY_CEILING_DEPLOYMENT_USD",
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
    super(`${setting} is not a valid budget setting.`);
    this.name = "BudgetConfigError";
    this.setting = setting.toLowerCase();
  }
}

// Plain decimals only: no sign, exponent, hex, Infinity or NaN.
const DECIMAL = /^(?:\d{1,4}(?:\.\d{1,12})?|\.\d{1,12})$/;

/**
 * One amount. Unset or empty means `fallback`, and with no fallback the
 * setting is required. A value of only spaces is not blank: it is a value
 * that is not a number, and it stops paid calls like any other.
 */
function readAmount(env: Record<string, string | undefined>, name: BudgetSettingName, fallback: number | null): number {
  const raw = env[name];
  if (raw === undefined || raw === "") {
    if (fallback === null) throw new BudgetConfigError(name);
    return fallback;
  }
  const text = raw.trim();
  if (!DECIMAL.test(text)) throw new BudgetConfigError(name);
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > BUDGET_SETTING_MAX) throw new BudgetConfigError(name);
  return value;
}

/**
 * The five budget settings. A price left blank takes the default for the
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
    userCeilingUsd: readAmount(env, "AI_DAILY_CEILING_PER_USER_USD", DEFAULT_CEILINGS_USD.perUser),
    deploymentCeilingUsd: readAmount(env, "AI_DAILY_CEILING_DEPLOYMENT_USD", DEFAULT_CEILINGS_USD.deployment),
    prices: {
      describeInput: readAmount(env, "AI_DESCRIBE_INPUT_PRICE_PER_MTOK", describe?.input ?? null),
      describeOutput: readAmount(env, "AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK", describe?.output ?? null),
      embed: embedSettingsGiven(env) ? readAmount(env, "AI_EMBED_PRICE_PER_MTOK", embed) : 0,
    },
  };
}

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
