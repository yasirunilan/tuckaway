import { MAX_EMBED_BYTES, MAX_OUTPUT_TOKENS, SHORT_EMBED_BYTES } from "./adapter";

// The most tokens one worker job can be billed for, from the adapter's own
// limits. The whole-app ceiling (USE-100) counts every other job in flight
// at this much, priced with the current prices (src/lib/budget/lines.ts,
// `reserveArgs`), so that jobs admitted at the same moment cannot together
// pass the ceiling by more than one job's cost.
//
// A job makes at most:
//   * one describe call, of at most two requests (a reply that cannot be used
//     is asked for once more), each of at most `DESCRIBE_INPUT_TOKENS` in and
//     the image output limit out;
//   * two settings probes (USE-52: the job's own input type, then the other),
//     each of at most two requests of the fixed probe input;
//   * one embed call, of the whole text and at most once more the short text.
//     A byte-level tokenizer never spends more than one token on a byte.

/**
 * The input a describe request is counted at. Not a limit the adapter
 * enforces: the price tier boundary the default prices hold for (threat 112),
 * which a note or a page, cut at 60,000 characters, and a phone screenshot
 * stay well under. The costliest job measured was $0.0049 (threat 110).
 */
export const DESCRIBE_INPUT_TOKENS = 100_000;

/**
 * The input a probe request is counted at. A probe sends the app's
 * instructions and a fixed made-up note or a 240 by 128 picture (probe.ts):
 * about 2,500 tokens, counted at four times that.
 */
export const PROBE_INPUT_TOKENS = 10_000;

export const JOB_TOKEN_BOUND = {
  inputTokens: 2 * DESCRIBE_INPUT_TOKENS + 2 * 2 * PROBE_INPUT_TOKENS,
  outputTokens: (2 + 2 * 2) * MAX_OUTPUT_TOKENS.image,
  embeddingTokens: MAX_EMBED_BYTES + SHORT_EMBED_BYTES,
} as const;
