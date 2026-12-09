import { MAX_EMBED_BYTES, MAX_OUTPUT_TOKENS, SHORT_EMBED_BYTES } from "./adapter";

// The most tokens one worker job can be billed for, from the adapter's own
// limits. The whole-app ceiling (USE-100) counts every other admitted job in
// flight at this much, priced with the current prices (src/lib/budget/lines.ts,
// `appArgs`), so that jobs admitted at the same moment cannot together pass
// the ceiling by more than one job's cost.
//
// A job makes at most:
//   * one describe call, of at most two requests (a reply that cannot be used
//     is asked for once more), each of at most `DESCRIBE_INPUT_TOKENS` in and
//     the image output limit out;
//   * two settings probes (USE-52: the job's own input type, then the other),
//     each of at most two requests of the fixed probe input;
//   * one embed call, of the whole text and at most once more the short text.
//
// Every input bound below rests on one rule: a tokenizer that works on bytes
// never spends more than one token on a byte of UTF-8. The adapter enforces
// the bytes; job-bound.test.ts checks that the sums hold.

/**
 * The input a describe request is counted at, in tokens. A text request is
 * the instructions, the fixed texts and the item part, which the adapter cuts
 * to `MAX_ITEM_BYTES` as sent (item-message.ts), plus the output schema the
 * AI SDK sends: about 66,500 bytes in all, so at most that many tokens. An
 * image request is the fixed texts and one picture, which the providers bill
 * at a few thousand tokens at most after their own resizing.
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
