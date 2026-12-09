import { describe, expect, it } from "vitest";

import { DEFAULT_CEILINGS_USD, readBudgetSettings } from "@/lib/ai/budget";
import { JOB_TOKEN_BOUND } from "@/lib/ai/job-bound";

import { IMPORT_SHARE } from "./args";
import { appArgs, lineArgs, lineUnits, priceArgs, reached, roomUsd, settingUnits, spendUnits, unitsToUsd, type LineBudget, type LineTokens } from "./lines";

// USE-76: the 80% and 100% lines, drawn with whole numbers as the database
// draws them. Every case starts from token counts.

/** QA's prices (USE-56): $0.15, $0.60 and $0.03 per million tokens, and a $0.30 ceiling (the default until USE-117). */
const QA: LineBudget = { userCeilingUsd: 0.3, prices: { describeInput: 0.15, describeOutput: 0.6, embed: 0.03 } };
/** QA's mix: exactly $0.24, 80% of $0.30. Floating point makes it 0.23999999999999996. */
const AT_80: LineTokens = { inputTokens: 20_731, outputTokens: 392_883, embeddingTokens: 38_685 };
/** Exactly $0.30. Floating point makes it 0.29999999999999993. */
const AT_100: LineTokens = { inputTokens: 202_874, outputTokens: 442_126, embeddingTokens: 143_110 };
const lessOne = (tokens: LineTokens): LineTokens => ({ ...tokens, embeddingTokens: tokens.embeddingTokens - 1 });
const none: LineTokens = { inputTokens: 0, outputTokens: 0, embeddingTokens: 0 };

describe("the import line (80%)", () => {
  it("is reached by QA's mix, which is exactly $0.24, and the whole line is not", () => {
    // The float sum this replaces: under the line.
    expect((AT_80.inputTokens * 0.15 + AT_80.outputTokens * 0.6 + AT_80.embeddingTokens * 0.03) / 1_000_000).toBeLessThan(0.24);
    expect(spendUnits(AT_80, QA.prices)).toBe(240_000_000_000_000_000n);
    expect(reached(AT_80, QA, "imports")).toBe(true);
    expect(reached(AT_80, QA, "whole")).toBe(false);
  });

  it("is not reached with one embedding token fewer", () => {
    expect(reached(lessOne(AT_80), QA, "imports")).toBe(false);
    expect(reached(lessOne(AT_80), QA, "whole")).toBe(false);
  });
});

describe("the whole line (100%)", () => {
  it("is reached by a mix of exactly $0.30, and not with one token fewer", () => {
    expect((AT_100.inputTokens * 0.15 + AT_100.outputTokens * 0.6 + AT_100.embeddingTokens * 0.03) / 1_000_000).toBeLessThan(0.3);
    expect(reached(AT_100, QA, "whole")).toBe(true);
    expect(reached(lessOne(AT_100), QA, "whole")).toBe(false);
    expect(reached(lessOne(AT_100), QA, "imports")).toBe(true);
  });
});

describe("extremes", () => {
  it("does not overflow at the largest ceiling, prices and counts", () => {
    const most = Number.MAX_SAFE_INTEGER;
    const budget: LineBudget = { userCeilingUsd: 1000, prices: { describeInput: 1000, describeOutput: 1000, embed: 1000 } };
    expect(reached({ inputTokens: most, outputTokens: most, embeddingTokens: most }, budget, "whole")).toBe(true);
    expect(spendUnits({ inputTokens: most, outputTokens: 0, embeddingTokens: 0 }, budget.prices)).toBe(BigInt(most) * 1_000_000_000_000_000n);
  });

  // The settings take a ceiling of at most four places since USE-81; the
  // lines are drawn on the twelve-place grid every setting shares, and are
  // checked at its ends.
  it("draws the import line of the smallest and the most precise ceilings exactly", () => {
    expect(lineArgs({ ...QA, userCeilingUsd: 0.000000000001 }, "imports").p_user_ceiling).toBe("0.0000000000008");
    expect(lineArgs({ ...QA, userCeilingUsd: 999.999999999999 }, "imports").p_user_ceiling).toBe("799.9999999999992");
    expect(lineArgs({ ...QA, userCeilingUsd: 999.999999999999 }, "whole").p_user_ceiling).toBe("999.999999999999");
    expect(lineUnits(999.999999999999, "imports") * 5n).toBe(lineUnits(999.999999999999, "whole") * 4n);
  });

  it("reaches both lines at zero spend with a ceiling of 0", () => {
    const off = { ...QA, userCeilingUsd: 0 };
    expect(reached(none, off, "whole")).toBe(true);
    expect(reached(none, off, "imports")).toBe(true);
  });

  it("never reaches either line with prices of 0 and a ceiling above 0", () => {
    const free: LineBudget = { userCeilingUsd: 0.000000000001, prices: { describeInput: 0, describeOutput: 0, embed: 0 } };
    const most = Number.MAX_SAFE_INTEGER;
    expect(reached({ inputTokens: most, outputTokens: most, embeddingTokens: most }, free, "whole")).toBe(false);
    expect(reached({ inputTokens: most, outputTokens: most, embeddingTokens: most }, free, "imports")).toBe(false);
  });
});

describe("what is refused", () => {
  it.each([
    ["0.1 + 0.2, off the 12-decimal grid", 0.1 + 0.2],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["a negative", -1],
    ["over 1000", 1000.0000001],
    ["a 13th decimal place", 1e-13],
  ])("a setting of %s", (_name, value) => {
    expect(() => settingUnits(value)).toThrow(RangeError);
    expect(() => reached(none, { ...QA, userCeilingUsd: value }, "whole")).toThrow(RangeError);
    expect(() => reached(none, { ...QA, prices: { ...QA.prices, embed: value } }, "imports")).toThrow(RangeError);
    expect(() => lineArgs({ ...QA, userCeilingUsd: value }, "imports")).toThrow(RangeError);
  });

  it.each([
    ["negative", -1],
    ["not whole", 1.5],
    ["past the safe integers", Number.MAX_SAFE_INTEGER + 1],
  ])("a token count that is %s", (_name, count) => {
    expect(() => reached({ ...none, outputTokens: count }, QA, "whole")).toThrow(RangeError);
  });

  it("takes every setting the settings allow, at both ends", () => {
    expect(settingUnits(0)).toBe(0n);
    expect(settingUnits(1000)).toBe(1_000_000_000_000_000n);
    expect(settingUnits(0.000000000001)).toBe(1n);
    expect(settingUnits(999.999999999999)).toBe(999_999_999_999_999n);
  });
});

describe("roomUsd", () => {
  it("is 0 once the line is reached, and above 0 one token before it", () => {
    expect(roomUsd(AT_80, QA, "imports")).toBe(0);
    expect(roomUsd(AT_100, QA, "imports")).toBe(0);
    // One embedding token at $0.03 a million.
    expect(roomUsd(lessOne(AT_80), QA, "imports")).toBe(0.00000003);
    expect(roomUsd(none, QA, "imports")).toBe(0.24);
  });

  it("gives dollars as the nearest number, for display only", () => {
    expect(unitsToUsd(spendUnits(AT_80, QA.prices))).toBe(0.24);
    expect(unitsToUsd(0n)).toBe(0);
  });
});

describe("lineArgs", () => {
  it("sends the default settings as exact decimal text", () => {
    const defaults = readBudgetSettings({ AI_DESCRIBE_PROVIDER: "gateway", AI_DESCRIBE_MODEL: "anthropic/claude-haiku-5.5", AI_EMBED_PROVIDER: "gateway", AI_EMBED_MODEL: "openai/text-embedding-3-small" });
    expect(defaults.userCeilingUsd).toBe(DEFAULT_CEILINGS_USD.perUser);
    expect(lineArgs(defaults, "whole")).toEqual({ p_price_input: "0.100000000000", p_price_output: "0.500000000000", p_price_embed: "0.020000000000", p_user_ceiling: "0.100000000000" });
    expect(lineArgs(defaults, "imports").p_user_ceiling).toBe("0.0800000000000");
    expect(lineArgs({ ...defaults, userCeilingUsd: 1000 }, "imports").p_user_ceiling).toBe("800.0000000000000");
  });

  it("draws the import line at exactly the share the words say", () => {
    expect(IMPORT_SHARE).toBe(4 / 5);
    expect(lineUnits(0.3, "imports")).toBe((lineUnits(0.3, "whole") * 4n) / 5n);
  });
});

// USE-100: the whole app's ceiling and R, the most one job can spend, as the
// admission takes them.
describe("appArgs", () => {
  it("sends the app's ceiling at 12 places and R exactly, priced at the current prices", () => {
    const budget = { appCeilingUsd: 1, prices: { describeInput: 0.1, describeOutput: 0.5, embed: 0.02 } };
    // 240,000 input × $0.10 + 24,000 output × $0.50 + 9,200 embed × $0.02, per million.
    expect(appArgs(budget, JOB_TOKEN_BOUND)).toEqual({ p_app_ceiling: "1.000000000000", p_reserve: "0.036184000000000000" });
  });

  it("is exact where floating point is not", () => {
    const budget = { appCeilingUsd: 0.3, prices: { describeInput: 0.1, describeOutput: 0.2, embed: 0 } };
    // 0.1 + 0.2 would be 0.30000000000000004.
    expect(appArgs(budget, { inputTokens: 1_000_000, outputTokens: 1_000_000, embeddingTokens: 0 })).toEqual({ p_app_ceiling: "0.300000000000", p_reserve: "0.300000000000000000" });
  });

  it("sends R as 0 when every price is 0, so nothing is held for jobs in flight", () => {
    expect(appArgs({ appCeilingUsd: 1000, prices: { describeInput: 0, describeOutput: 0, embed: 0 } }, JOB_TOKEN_BOUND).p_reserve).toBe("0.000000000000000000");
  });

  it("sends the prices alone for the check after a job", () => {
    expect(priceArgs({ describeInput: 0.1, describeOutput: 0.5, embed: 0.02 })).toEqual({ p_price_input: "0.100000000000", p_price_output: "0.500000000000", p_price_embed: "0.020000000000" });
  });
});
