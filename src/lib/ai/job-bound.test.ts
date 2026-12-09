import { describe, expect, it } from "vitest";

import { MAX_EMBED_BYTES, MAX_OUTPUT_TOKENS, SHORT_EMBED_BYTES } from "./adapter";
import { DESCRIBE_INPUT_TOKENS, JOB_TOKEN_BOUND, PROBE_INPUT_TOKENS } from "./job-bound";
import { defaultDescribePrice, defaultEmbedPrice } from "./prices";

// USE-100: the most one job can spend, from the adapter's own limits.

describe("JOB_TOKEN_BOUND", () => {
  it("covers two describe requests, two probes of two requests each, and an embed of both texts", () => {
    expect(JOB_TOKEN_BOUND).toEqual({
      inputTokens: 2 * DESCRIBE_INPUT_TOKENS + 4 * PROBE_INPUT_TOKENS,
      outputTokens: 6 * MAX_OUTPUT_TOKENS.image,
      embeddingTokens: MAX_EMBED_BYTES + SHORT_EMBED_BYTES,
    });
  });

  it("counts every reply at the larger of the two output limits", () => {
    expect(MAX_OUTPUT_TOKENS.image).toBeGreaterThanOrEqual(MAX_OUTPUT_TOKENS.text);
  });

  it("is about $0.036 at the default prices, and above the costliest job measured ($0.0049, threat 110)", () => {
    const describe = defaultDescribePrice({ provider: "gateway", model: "anthropic/claude-haiku-5.5" })!;
    const embed = defaultEmbedPrice({ provider: "gateway", model: "openai/text-embedding-3-small" })!;
    const usd = (JOB_TOKEN_BOUND.inputTokens * describe.input + JOB_TOKEN_BOUND.outputTokens * describe.output + JOB_TOKEN_BOUND.embeddingTokens * embed) / 1_000_000;
    expect(usd).toBeCloseTo(0.036184, 6);
    expect(usd).toBeGreaterThan(0.0049);
  });
});
