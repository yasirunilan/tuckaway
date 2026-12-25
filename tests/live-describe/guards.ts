import { z } from "zod";

import { MAX_OUTPUT_TOKENS } from "@/lib/ai/adapter";
import { readBudgetSettings } from "@/lib/ai/budget";
import { readDescribeModel, type ModelRef } from "@/lib/ai/config";
import { AiCallError } from "@/lib/ai/errors";
import { INSTRUCTIONS, itemContent, type DescribeInput } from "@/lib/ai/item-message";
import { describeSchema, shortDescribeSchema } from "@/lib/ai/schema";
import { utf8Length } from "@/lib/text";

import type { LiveItem } from "./set";

// What the paid run of the live check of descriptions (USE-65) refuses to
// run with, and how it bounds its spend. Kept apart from the runner so a unit
// test can hold them without a model: tests/live-describe-guards.test.ts.
// Every refusal here comes before any call.

/**
 * The most one run may be allowed to spend, whatever LIVE_SPEND_CAP_USD says
 * (decision 223). The owner approved on 22 December 2026 "up to $0.05 in
 * total on AI calls to check this ... at most three runs, each stopped at
 * $0.02 or at what is left of the $0.05, whichever is less" (USE-65, comment
 * a541ec90). This is USE-65's own constant, not USE-42's `MAX_CAP_USD`, so
 * no approval lifts another's cap. QA keeps the $0.05 total on the issue.
 */
export const DESCRIBE_RUN_MAX_USD = 0.02;

/** The one model the owner's approval covers, through Vercel AI Gateway's own address. */
export const DESCRIBE_LIVE_MODEL = { provider: "gateway", model: "anthropic/claude-haiku-5.5" } as const;

/** Its published prices, US dollars per million tokens (src/lib/ai/prices.ts). A lower price would loosen the cap. */
export const DESCRIBE_LIVE_PRICES = { input: 0.1, output: 0.5 } as const;

/**
 * The 17 made-up items the approval covers, and the only ones its run sends
 * (po111, USE-65): USE-40's 16, rebuilt, and P1, added for run 3 (po111's
 * condition 2). An item added to the set later, such as a photo for USE-60,
 * can't go out under it.
 */
export const APPROVED_ITEM_IDS = ["L1", "L2", "L3", "L4", "L5", "L6", "L7", "N1", "T1", "T2", "H1", "H2", "H3", "H4", "H5", "H6", "P1"] as const;

export const NOT_APPROVED =
  "The live check of descriptions is approved for anthropic/claude-haiku-5.5 through Vercel AI Gateway only; for another model, stop and ask the owner.";

/** US dollars per million describe input and output tokens. */
export type DescribePrices = { input: number; output: number };

export type DescribeLiveSettings = {
  capUsd: number;
  prices: DescribePrices;
  /** The built-in fake model: a free run of the harness, whose replies say nothing about any model. */
  rehearsal: boolean;
};

/**
 * The cap, the prices and the model, or an error before anything is spent.
 * The cap is worked out from the prices, so for the approved model a price
 * under its published one would loosen it: that is refused. Blank takes the
 * published price. No setting's value is ever put into an error.
 */
export function readDescribeLiveSettings(env: Record<string, string | undefined>): DescribeLiveSettings {
  const text = env.LIVE_SPEND_CAP_USD?.trim() ?? "";
  const capUsd = /^\d*\.?\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(capUsd > 0 && capUsd <= DESCRIBE_RUN_MAX_USD)) throw new Error(`LIVE_SPEND_CAP_USD must be a plain decimal above 0 and at most ${DESCRIBE_RUN_MAX_USD}.`);

  let ref: ModelRef | null = null;
  try {
    ref = readDescribeModel(env);
  } catch {
    // Settings the app itself would refuse are no approved model either.
  }
  const rehearsal = ref?.provider === "fake";
  // A base URL would send the requests, and the key, somewhere other than the gateway's own address.
  const approved = ref?.provider === DESCRIBE_LIVE_MODEL.provider && ref.model === DESCRIBE_LIVE_MODEL.model && !env.AI_DESCRIBE_BASE_URL?.trim();
  if (!rehearsal && !approved) throw new Error(NOT_APPROVED);

  const { describeInput, describeOutput } = readBudgetSettings(env).prices;
  if (!rehearsal && !(describeInput >= DESCRIBE_LIVE_PRICES.input && describeOutput >= DESCRIBE_LIVE_PRICES.output)) {
    throw new Error(
      `AI_DESCRIBE_INPUT_PRICE_PER_MTOK under ${DESCRIBE_LIVE_PRICES.input} or AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK under ${DESCRIBE_LIVE_PRICES.output} would loosen the spending cap. Leave them blank or set them at least that high.`,
    );
  }
  return { capUsd, prices: { input: describeInput, output: describeOutput }, rehearsal };
}

/**
 * The items of a run under this approval: exactly the approved ids, each
 * once, each marked made-up. Anything else refuses the run before any call.
 */
export function approvedItems(items: readonly LiveItem[], approved: readonly string[] = APPROVED_ITEM_IDS): readonly LiveItem[] {
  for (const item of items) {
    if (!approved.includes(item.id)) throw new Error(`Item ${item.id} is not one of the items the owner approved for this run.`);
    if (item.origin !== "made-up") throw new Error(`Item ${item.id} is not marked made-up.`);
  }
  const ids = items.map((item) => item.id);
  if (new Set(ids).size !== ids.length || approved.some((id) => !ids.includes(id))) throw new Error("A run sends each approved item exactly once.");
  return items;
}

/**
 * What a picture is counted at, in input tokens. The providers bill one at a
 * few thousand tokens at most after their own resizing (src/lib/ai/job-bound.ts);
 * USE-40's pictures cost about 150 to 300 more than its one-line note.
 */
export const PICTURE_INPUT_TOKENS = 10_000;

// The output schema the AI SDK sends with each request, the larger of its two forms.
const SCHEMA_BYTES = Math.max(utf8Length(JSON.stringify(z.toJSONSchema(describeSchema))), utf8Length(JSON.stringify(z.toJSONSchema(shortDescribeSchema))));

export type Tokens = { inputTokens: number; outputTokens: number };

/** The most one describe call can be billed: `request` for each of its at most two requests, and the call's whole. */
export type CallBound = Tokens & { request: Tokens };

/**
 * The most one describe call of `input` can be billed, from what the app
 * sends (hook 2 of the plan, shared with USE-60). A request's input is every
 * byte of the instructions, the three parts' text and the schema, plus
 * `PICTURE_INPUT_TOKENS` for a picture: a tokenizer working on bytes never
 * spends more than one token on a byte (job-bound.ts). Its output is the
 * output limit, which reasoning comes out of too. The adapter makes at most
 * two requests for one call.
 */
export function callBound(input: DescribeInput): CallBound {
  const text = itemContent(input).reduce((sum, part) => sum + (part.type === "text" ? utf8Length(part.text) : 0), 0);
  const request = {
    inputTokens: utf8Length(INSTRUCTIONS) + text + SCHEMA_BYTES + (input.kind === "image" ? PICTURE_INPUT_TOKENS : 0),
    outputTokens: MAX_OUTPUT_TOKENS[input.kind],
  };
  return { request, inputTokens: 2 * request.inputTokens, outputTokens: 2 * request.outputTokens };
}

/** What `tokens` cost at `prices`, in US dollars. */
export const usdOf = (tokens: Tokens, prices: DescribePrices) => (tokens.inputTokens * prices.input + tokens.outputTokens * prices.output) / 1_000_000;

/**
 * What a failed call adds to the spend, on top of what its requests already
 * reported (hook 3). A provider bills nothing for a request it answered with
 * a 4xx (threat 139), so a wrong setting and a refused item add nothing. Any
 * other failure, and a timeout of the run's own signal, may have been billed
 * without a word, so it adds the call's worst case: then the spend printed
 * stays an upper bound. A busy answer can be a 429 or a 503 or 529, and the
 * error doesn't say which, so it counts at its worst case too.
 */
export function failedCallUsd(error: unknown, worstCaseUsd: number, timedOut: boolean): number {
  if (timedOut) return worstCaseUsd;
  if (error instanceof AiCallError && (error.failure.kind === "config" || error.failure.kind === "refused")) return 0;
  return worstCaseUsd;
}

/**
 * Whether a request reported no usage. The adapter counts a number the
 * provider left out as 0 (src/lib/ai/adapter.ts), and no request is free:
 * each sends the instructions, thousands of tokens. A request billed no
 * output, such as an empty decline, looks the same, so it is counted the
 * same way: the count stays an upper bound.
 */
const reportsNoUsage = (tokens: Tokens) => !(tokens.inputTokens > 0 && tokens.outputTokens > 0);

/**
 * What one call adds to the spend: what its requests reported, plus a failed
 * call's share (`failedCallUsd`). A call with a request that reported no
 * usage, or one that answered without reporting any request, counts at no
 * less than its worst case, so that a reply without usage is never counted
 * as free and the cap still bounds what the run may have spent (USE-283).
 * A call that failed before any request was reported keeps its own rule.
 */
export function callUsd(call: { requests: readonly Tokens[]; answered: boolean; worstUsd: number; failedUsd: number; prices: DescribePrices }): {
  usd: number;
  usageMissing: boolean;
} {
  const usageMissing = call.requests.some(reportsNoUsage) || (call.answered && call.requests.length === 0);
  const reported = call.requests.reduce((total, tokens) => total + usdOf(tokens, call.prices), 0) + call.failedUsd;
  return { usd: usageMissing ? Math.max(reported, call.worstUsd) : reported, usageMissing };
}
