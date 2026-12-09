import { describe, expect, it } from "vitest";

import { BudgetConfigError, budgetArgs, DEFAULT_CEILINGS_USD, nextUtcMidnight, readBudgetSettings } from "./budget";
import { readDescribeModel, readEmbedModel } from "./config";
import { TYPICAL_IMPORTED_IMAGE_TOKENS } from "./prices";

const GATEWAY = {
  AI_DESCRIBE_PROVIDER: "gateway",
  AI_DESCRIBE_MODEL: "anthropic/claude-haiku-5.5",
  AI_EMBED_PROVIDER: "gateway",
  AI_EMBED_MODEL: "openai/text-embedding-3-small",
};

/** The error a read throws, for its fields. */
function failure(env: Record<string, string | undefined>): BudgetConfigError {
  try {
    readBudgetSettings(env);
  } catch (error) {
    if (error instanceof BudgetConfigError) return error;
    throw error;
  }
  throw new Error("the settings were accepted");
}

describe("readBudgetSettings", () => {
  it("takes the owner's ceiling and the default model's prices when nothing is set", () => {
    // No key is needed to price a model.
    expect(readBudgetSettings({})).toEqual({
      userCeilingUsd: DEFAULT_CEILINGS_USD.perUser,
      appCeilingUsd: DEFAULT_CEILINGS_USD.app,
      prices: { describeInput: 0.1, describeOutput: 0.5, embed: 0 },
      typicalImageTokens: TYPICAL_IMPORTED_IMAGE_TOKENS,
    });
    // The owner's numbers of 9 December 2026 (USE-100, USE-117).
    expect(DEFAULT_CEILINGS_USD).toEqual({ perUser: 0.1, app: 1 });
  });

  // The owner's decision of 6 December 2026 ("no ceiling for the whole
  // deployment") was replaced by the one of 9 December 2026 (USE-100). The
  // old name of a deployment-wide setting is still not read.
  it("reads the whole app's ceiling from its own setting, and ignores the old name", () => {
    expect(readBudgetSettings({ AI_DAILY_CEILING_DEPLOYMENT_USD: "not a number" }).appCeilingUsd).toBe(1);
    expect(readBudgetSettings({ AI_DAILY_CEILING_APP_USD: "2.5" }).appCeilingUsd).toBe(2.5);
    expect(readBudgetSettings({ AI_DAILY_CEILING_APP_USD: "" }).appCeilingUsd).toBe(1);
    expect(readBudgetSettings({ AI_DAILY_CEILING_APP_USD: "0" }).appCeilingUsd).toBe(0);
  });

  it("stops paid calls on a whole-app ceiling in the wrong form, naming the setting and never its value", () => {
    const error = failure({ AI_DAILY_CEILING_APP_USD: "1.00001" });
    expect(error.setting).toBe("ai_daily_ceiling_app_usd");
    expect(error.message).toBe("AI_DAILY_CEILING_APP_USD must be a plain decimal from 0 to 1000 with at most 4 decimal places.");
  });

  it("takes the default prices of the gateway models, embed included", () => {
    expect(readBudgetSettings(GATEWAY).prices).toEqual({ describeInput: 0.1, describeOutput: 0.5, embed: 0.02 });
    expect(readBudgetSettings({ AI_EMBED_PROVIDER: "openai", AI_EMBED_MODEL: "text-embedding-3-small" }).prices.embed).toBe(0.02);
  });

  it("prices the fake models at 0", () => {
    expect(readBudgetSettings({ AI_DESCRIBE_PROVIDER: "fake", AI_EMBED_PROVIDER: "fake" }).prices).toEqual({ describeInput: 0, describeOutput: 0, embed: 0 });
  });

  it("matches the screenshot measured on 5 December 2026 at the default prices", () => {
    const { prices } = readBudgetSettings(GATEWAY);
    const cost = (8_600 * prices.describeInput + 8_000 * prices.describeOutput) / 1_000_000;
    expect(cost).toBeCloseTo(0.0049, 4);
  });

  it("reads the five settings", () => {
    expect(
      readBudgetSettings({
        ...GATEWAY,
        AI_DAILY_CEILING_APP_USD: "1",
        AI_DAILY_CEILING_PER_USER_USD: " 1.5 ",
        AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "0.25",
        AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK: "1000",
        AI_EMBED_PRICE_PER_MTOK: ".5",
      }),
    ).toEqual({ userCeilingUsd: 1.5, appCeilingUsd: 1, prices: { describeInput: 0.25, describeOutput: 1000, embed: 0.5 }, typicalImageTokens: TYPICAL_IMPORTED_IMAGE_TOKENS });
  });

  it("accepts 0 everywhere, which turns paid calls off", () => {
    const zero = readBudgetSettings({
      AI_DAILY_CEILING_PER_USER_USD: "0.0",
      AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "0",
      AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK: "0",
    });
    expect(zero).toMatchObject({ userCeilingUsd: 0, prices: { describeInput: 0, describeOutput: 0 } });
  });

  it("gives a default price only to its own model", () => {
    // Same company, another model: no default.
    expect(failure({ AI_DESCRIBE_PROVIDER: "anthropic", AI_DESCRIBE_MODEL: "claude-opus-5" }).setting).toBe("ai_describe_input_price_per_mtok");
    // The gateway's id under the direct provider is not the same model id.
    expect(failure({ AI_DESCRIBE_PROVIDER: "anthropic", AI_DESCRIBE_MODEL: "anthropic/claude-haiku-5.5" }).setting).toBe("ai_describe_input_price_per_mtok");
    expect(failure({ AI_EMBED_PROVIDER: "gateway", AI_EMBED_MODEL: "openai/text-embedding-3-large" }).setting).toBe("ai_embed_price_per_mtok");
  });

  it("requires every price of a model with no default, and takes a local model's 0", () => {
    const local = { AI_DESCRIBE_PROVIDER: "openai-compatible", AI_DESCRIBE_MODEL: "llava", AI_DESCRIBE_BASE_URL: "http://localhost:11434/v1" };
    expect(failure({ ...local, AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "0" }).setting).toBe("ai_describe_output_price_per_mtok");
    expect(readBudgetSettings({ ...local, AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "0", AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK: "0" }).prices).toEqual({ describeInput: 0, describeOutput: 0, embed: 0 });
  });

  it("does not read the embed price while embeddings are off", () => {
    expect(readBudgetSettings({ AI_EMBED_PRICE_PER_MTOK: "not a number" }).prices.embed).toBe(0);
  });

  const SETTINGS = [
    "AI_DAILY_CEILING_PER_USER_USD",
    "AI_DAILY_CEILING_APP_USD",
    "AI_DESCRIBE_INPUT_PRICE_PER_MTOK",
    "AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK",
    "AI_EMBED_PRICE_PER_MTOK",
  ];
  const BAD = ["abc", "-1", "1e3", "0x1", "Infinity", "NaN", " ", "0. 3", "1001", "1000.0001", "+1", "1,5", "0.3$"];

  describe.each(SETTINGS)("%s", (name) => {
    it.each(BAD)("refuses %j, naming the setting and never its value", (value) => {
      const error = failure({ ...GATEWAY, [name]: value });
      expect(error.setting).toBe(name.toLowerCase());
      // The name fits a worker log line's code field.
      expect(error.setting).toMatch(/^[a-z_]{1,40}$/);
      if (value.trim()) expect(error.message).not.toContain(value.trim());
    });
  });

  // USE-81: the screens show the ceiling to four places, so a finer one would
  // be shown as another amount than the real one.
  describe("the ceiling's decimal places", () => {
    const ceiling = (value: string) => readBudgetSettings({ AI_DAILY_CEILING_PER_USER_USD: value }).userCeilingUsd;

    it.each([
      ["0.3", 0.3],
      ["0.3001", 0.3001],
      ["999.9999", 999.9999],
      [".0001", 0.0001],
      // Trailing zeros are not places: the value is the same.
      ["0.30000", 0.3],
      ["1000.000000000000", 1000],
    ])("takes %j", (value, expected) => {
      expect(ceiling(value)).toBe(expected);
    });

    it.each(["0.30001", "0.30005", "0.00001", "999.99999", "0.300000000001", "1.00000000001"])("refuses %j, saying how many places it takes and never the value", (value) => {
      const error = failure({ AI_DAILY_CEILING_PER_USER_USD: value });
      expect(error.setting).toBe("ai_daily_ceiling_per_user_usd");
      expect(error.message).toBe("AI_DAILY_CEILING_PER_USER_USD must be a plain decimal from 0 to 1000 with at most 4 decimal places.");
      expect(error.message).not.toContain(value);
    });

    it("leaves the prices at up to twelve places", () => {
      expect(readBudgetSettings({ AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "0.000000000001", AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK: "0.30001" }).prices).toMatchObject({
        describeInput: 0.000000000001,
        describeOutput: 0.30001,
      });
      expect(failure({ AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "abc" }).message).toBe("AI_DESCRIBE_INPUT_PRICE_PER_MTOK is not a valid budget setting.");
    });
  });

  it("gives no default price to a model whose settings cannot be read, and takes stated ones", () => {
    expect(failure({ AI_DESCRIBE_PROVIDER: "nobody" }).setting).toBe("ai_describe_input_price_per_mtok");
    expect(failure({ AI_DESCRIBE_PROVIDER: "anthropic" }).setting).toBe("ai_describe_input_price_per_mtok");
    expect(failure({ AI_EMBED_PROVIDER: "nobody" }).setting).toBe("ai_embed_price_per_mtok");
    const stated = { AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "1", AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK: "2", AI_EMBED_PRICE_PER_MTOK: "3" };
    expect(readBudgetSettings({ ...stated, AI_DESCRIBE_PROVIDER: "anthropic", AI_EMBED_PROVIDER: "nobody" }).prices).toEqual({ describeInput: 1, describeOutput: 2, embed: 3 });
  });
});

describe("the models, read for pricing", () => {
  it("are named without needing a key", () => {
    expect(readDescribeModel({})).toEqual({ provider: "anthropic", model: "claude-haiku-5-5" });
    expect(readEmbedModel({})).toBeNull();
    expect(readDescribeModel(GATEWAY)).toEqual({ provider: "gateway", model: "anthropic/claude-haiku-5.5" });
    expect(readEmbedModel(GATEWAY)).toEqual({ provider: "gateway", model: "openai/text-embedding-3-small" });
    expect(readDescribeModel({ AI_DESCRIBE_PROVIDER: "fake" })).toEqual({ provider: "fake", model: "describe-v1" });
  });
});

describe("budgetArgs", () => {
  it("sends the prices and the user's ceiling as exact decimal text, and nothing else", () => {
    expect(budgetArgs(readBudgetSettings(GATEWAY))).toEqual({
      p_price_input: "0.100000000000",
      p_price_output: "0.500000000000",
      p_price_embed: "0.020000000000",
      p_user_ceiling: "0.100000000000",
    });
  });

  // USE-76: never a float, so the database draws exactly 80%.
  it("sends exactly 4/5 of the ceiling for an imported image", () => {
    const budget = readBudgetSettings(GATEWAY);
    expect(budgetArgs(budget, "imports")).toEqual({ ...budgetArgs(budget, "whole"), p_user_ceiling: "0.0800000000000" });
    // The finest ceiling the settings take (USE-81). lines.test.ts draws
    // twelve places, the most any setting has.
    const finest = readBudgetSettings({ ...GATEWAY, AI_DAILY_CEILING_PER_USER_USD: "999.9999" });
    expect(budgetArgs(finest, "imports").p_user_ceiling).toBe("799.9999200000000");
    expect(budgetArgs(finest, "whole").p_user_ceiling).toBe("999.999900000000");
  });
});

describe("nextUtcMidnight", () => {
  it("is the start of the next UTC day, also from the last moment of a day and across a year", () => {
    expect(nextUtcMidnight(Date.parse("2026-12-06T10:00:00Z")).toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(nextUtcMidnight(Date.parse("2026-12-06T23:59:59.999Z")).toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(nextUtcMidnight(Date.parse("2026-12-31T00:00:00Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});
