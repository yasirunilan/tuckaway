import type { AiAdapter, CallOptions, DescribeInput } from "./adapter";
import { AiCallError } from "./errors";

// The settings probe (USE-52).
//
// A describe call answered as if a setting were wrong (401, 403, 404, or one
// of the setting codes) means one of two things: a setting really is wrong,
// and every call fails the same way; or something in that one item made the
// provider, or a gateway rule, answer so. When a worker run has nothing else
// to tell the two apart by, it sends this fixed, made-up item of the same
// input type through the same adapter, so with the same provider, model, key,
// address, provider options, instructions, schema and output limit. If the
// probe is answered, the settings work, and the answer was about the item.
//
// Neither input comes from a saved item or from anywhere else, and neither
// holds anything personal. The reply is untrusted like any other: it is read
// for its status and dropped here. Nothing of it is returned, stored, logged
// or shown.

/** The two kinds of describe input a probe stands in for: text (a note or a web page), or an image. */
export type InputType = DescribeInput["kind"];

/**
 * What became of a probe, in fixed words.
 * - `ok`: a description came back, which is the adapter's `status: "ok"`.
 * - `wrong_setting`: answered as if the key, the model, the key's permission
 *   or the gateway's terms were wrong.
 * - `account`: answered "the account cannot pay".
 * - `quota`: answered that the AI Gateway's own daily budget is reached (USE-100).
 * - `busy`: the provider was rate-limiting or overloaded.
 * - `unknown`: anything else: refused, no usable reply, a failed call, a
 *   timeout, or no time left to send it. None of these says whether the
 *   settings work.
 */
export type ProbeOutcome = "ok" | "wrong_setting" | "account" | "quota" | "busy" | "unknown";

/** The made-up note sent as the text probe. */
export const PROBE_NOTE = "Shopping list for Saturday: two lemons, a loaf of rye bread, oat milk and a box of candles.";

/**
 * The picture sent as the image probe, drawn by the team for this purpose: a
 * red circle, a blue square and a green triangle above the made-up word
 * PLOMBIX in a 5 by 7 pixel font, on white. A 240 by 128 pixel RGB PNG of
 * 778 bytes with no metadata, as `scripts/make-probe-image.mjs` draws it.
 */
const PROBE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAACACAIAAAC6FXMEAAAC0UlEQVR42u3dzY3bMBCAUZaSQlxJikhNqckNJYcF9pIg2JDD4Wj4PujkH4gyHwyBlu3xS2rU" +
  "8BIIaAloCWgJaAEtAS0BLQEtAS2gJaAloCWgVbrXz+9Aq4/mjw3ov/R+varM04935Q3ocqDfr9fXN6Brgv7UfNz0eITjg7KBBnov5WTWQP+v5rOmx3M155gG" +
  "GugkyjmsgZ7QfND0aKB5q2mggT6geZ9poOc0nzI92mjeZBpooI9p3mEa6GnNR0yPZprDTQMN9GHNsaaBXtGcbxpooIEurznQNNCLmpNNj66ao0wDDTTQnUFP" +
  "aM40PRprDjENNNBAtwU9rTnNNNBAA/0czeumgY7SnGMaaKCBBvo+0CGaE0wDDTTQQF8GOlDzbtNAAw000DeBDte81fRor3nR9OWgN2neZ9o7NNBAA30H6K2a" +
  "N5kGGmiggb4AdILmHaaBBhpooLuDTtMcbhpooIF+lOnVqb0PdLLmWNNAAw000H1BH9EcaNq3voEGGuimoA9qjjLtl5OABvoJpsPm+BrQxzWHmAYaaKDLm46c" +
  "5jtAF9G8btov+AMNdGHT8ctYF4AupXnRtH/BAhrokqZ3XabTHXRBzSum/ZMs0EBXYr17wL1Bl9U8bTobdKzphNECDXQG67RxNgZdXPOc6WOg52TnDw9ooGOU" +
  "FxlJV9CP0Dxhuiho6RmrHBLQEtACWgJaAloCWgJaQEtAS0BLQEtAC2gJaAloCWgJaAFdqm9f6B/PCt/p3L7+fMzccWWOEGiggQYaaKDvBD3HJXNfc3eFjwdo" +
  "oIEGGmigge4NevGWBIhRLxTQQAMNNNBAW7Z7HOi5ZbuEIwUaaKCBBhpo59AHnxV1NuwcGmiggQYaaKCBbgbaJ4VAAw000EADvZvm4qqf66GBBhpooIEG+hLQ" +
  "EtACWgJaAloCWgJaQEtAS0BLQEtAC2gJaAloCWgJaAEtAS1l9huIrHSVb5cxDwAAAABJRU5ErkJggg==";

/** The fixed input of one type: a new copy each time, so nothing can change what a later probe sends. */
export function probeInput(type: InputType): DescribeInput {
  if (type === "image") return { kind: "image", data: new Uint8Array(Buffer.from(PROBE_PNG_BASE64, "base64")), mediaType: "image/png" };
  return { kind: "text", source: "note", text: PROBE_NOTE };
}

function outcomeOf(error: unknown): ProbeOutcome {
  // A stopped call, and anything the adapter did not sort, says nothing.
  if (!(error instanceof AiCallError)) return "unknown";
  const failure = error.failure;
  if (failure.kind === "config") return failure.setting === "account" || failure.setting === "quota" ? failure.setting : "wrong_setting";
  if (failure.kind === "busy") return "busy";
  // A refusal of this request, or a failure another try may not repeat.
  return "unknown";
}

export type ProbeOptions = {
  /** The longest the probe may take, the provider's own retries included. Below 1 there is no time, and nothing is sent. */
  timeoutMs: number;
  /** Stops the probe together with the job that sent it. */
  signal?: AbortSignal;
  /** Called for each request the provider reported tokens for, as for any describe call: a probe that is answered is billed. */
  onUsage?: CallOptions["onUsage"];
};

/**
 * Send the probe of one input type and say what became of it. It never
 * throws, and it ends within `timeoutMs` even when the call ignores its stop
 * signal.
 */
export async function probeDescribe(ai: Pick<AiAdapter, "describe">, type: InputType, options: ProbeOptions): Promise<ProbeOutcome> {
  const timeoutMs = Math.floor(options.timeoutMs);
  if (!(timeoutMs >= 1)) return "unknown";

  const stop = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<ProbeOutcome>((resolve) => {
    timer = setTimeout(() => {
      stop.abort();
      resolve("unknown");
    }, timeoutMs);
  });
  const answered = (async (): Promise<ProbeOutcome> => {
    try {
      const reply = await ai.describe(probeInput(type), { signal, onUsage: options.onUsage });
      // The status is all that is read: the description goes no further.
      return reply.status === "ok" ? "ok" : "unknown";
    } catch (error) {
      return outcomeOf(error);
    }
  })();
  try {
    return await Promise.race([answered, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
