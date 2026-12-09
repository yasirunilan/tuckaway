import { describe, expect, it } from "vitest";

import { z } from "zod";

import { utf8Length } from "@/lib/text";

import { MAX_EMBED_BYTES, MAX_OUTPUT_TOKENS, SHORT_EMBED_BYTES } from "./adapter";
import { CLOSING, INSTRUCTIONS, itemContent, MAX_ITEM_BYTES, OPENING } from "./item-message";
import { DESCRIBE_INPUT_TOKENS, JOB_TOKEN_BOUND, PROBE_INPUT_TOKENS } from "./job-bound";
import { defaultDescribePrice, defaultEmbedPrice } from "./prices";
import { probeInput } from "./probe";
import { describeSchema, shortDescribeSchema } from "./schema";

// USE-100: the most one job can spend, from the adapter's own limits.

describe("JOB_TOKEN_BOUND", () => {
  it("covers two describe requests, two probes of two requests each, and an embed of both texts", () => {
    expect(JOB_TOKEN_BOUND).toEqual({
      inputTokens: 2 * DESCRIBE_INPUT_TOKENS + 4 * PROBE_INPUT_TOKENS,
      outputTokens: 6 * MAX_OUTPUT_TOKENS.image,
      embeddingTokens: MAX_EMBED_BYTES + SHORT_EMBED_BYTES,
    });
  });

  // QA's finding on PR #116: a describe request's input must be bounded by
  // what the adapter sends, not assumed. One token is at most one byte.
  it("holds a text describe request, at its largest, under DESCRIBE_INPUT_TOKENS bytes", () => {
    const schema = Math.max(utf8Length(JSON.stringify(z.toJSONSchema(describeSchema))), utf8Length(JSON.stringify(z.toJSONSchema(shortDescribeSchema))));
    const opening = Math.max(...Object.values(OPENING).map(utf8Length));
    const largest = utf8Length(INSTRUCTIONS) + opening + MAX_ITEM_BYTES + utf8Length(CLOSING) + schema;
    expect(largest).toBeLessThan(DESCRIBE_INPUT_TOKENS);
    // And what is really sent for a hostile page of control characters, each six bytes once escaped.
    const sent = itemContent({ kind: "text", source: "page", url: "https://example.com/", text: "\u0001".repeat(500_000) });
    const bytes = sent.reduce((sum, part) => sum + (part.type === "text" ? utf8Length(part.text) : 0), utf8Length(INSTRUCTIONS) + schema);
    expect(bytes).toBeLessThanOrEqual(largest);
  });

  it("holds a probe request under PROBE_INPUT_TOKENS: its text in bytes, its picture far under", () => {
    const note = itemContent(probeInput("text"));
    const bytes = note.reduce((sum, part) => sum + (part.type === "text" ? utf8Length(part.text) : 0), utf8Length(INSTRUCTIONS));
    expect(bytes).toBeLessThan(PROBE_INPUT_TOKENS);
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
