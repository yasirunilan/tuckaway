import { APICallError, type EmbeddingModel, type LanguageModel } from "ai";
import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";

import { utf8Length } from "@/lib/text";

import { INSTRUCTIONS, readItemContent, type ItemPart } from "./item-message";
import type { Description, ItemType } from "./schema";

// Stand-in models for running Tuckaway with no AI key. They make no network
// call and their output depends only on the input, so tests can rely on it.

export const FAKE_EMBEDDING_DIMENSIONS = 64;

const SUMMARY = "Placeholder description written by the built-in fake model. No AI provider was called.";
const TAGS = ["fake", "placeholder"];

/**
 * The only "meaning" the fake embedding model knows: each word on the left is
 * read as the word on the right. It lets a test save "sell the automobile"
 * and find it by "car", which shares no word with it, without a real model.
 * The list is fixed. Changing it changes the vectors, so the model id
 * (`FAKE_MODELS.AI_EMBED`) must change with it.
 */
export const FAKE_SYNONYMS: Readonly<Record<string, string>> = {
  automobile: "car",
  physician: "doctor",
  film: "movie",
  sofa: "couch",
  purchase: "buy",
};

const words = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => (Object.hasOwn(FAKE_SYNONYMS, word) ? FAKE_SYNONYMS[word] : word));

// 32-bit FNV-1a. Not for security: it only spreads words over the vector.
function hash(word: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < word.length; index++) {
    value ^= word.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return value >>> 0;
}

/** What the fake model knows of an image: its type, its length and a hash of its bytes. */
export type FakeImage = { mediaType: string; bytes: number; fingerprint: string };

/** The same hash as for words, over bytes, as eight hex digits. */
export function fakeFingerprint(bytes: Uint8Array): string {
  let value = 0x811c9dc5;
  for (let index = 0; index < bytes.length; index++) {
    value ^= bytes[index];
    value = Math.imul(value, 0x01000193);
  }
  return (value >>> 0).toString(16).padStart(8, "0");
}

/**
 * The text the fake model "reads out of" an image. It cannot read: the text
 * only names the type, the length and the fingerprint, so the same image
 * always gets the same text and two different images get different ones.
 */
export const fakeImageText = (image: FakeImage) =>
  `Placeholder for the text in this image. The built-in fake model does not read images. ` +
  `Type ${image.mediaType}, ${image.bytes} bytes, fingerprint ${image.fingerprint}.`;

const firstWords = (text: string) => text.trim().split(/\s+/).filter(Boolean).slice(0, 8).join(" ").slice(0, 120);

/**
 * What the fake model found in the item part of a request: a note's text, a
 * page's address and text, or what it knows of an image.
 */
export type FakeSeen = { source: "note"; text: string } | { source: "page"; address: string; text: string } | { source: "image"; image: FakeImage };

/** What a test can make the fake answer, whatever the item. Made-up text only. */
export type FakeAnswer = {
  /** The text every image "holds", in place of the placeholder. */
  imageText?: string;
  /** The type every reply gives. */
  itemType?: ItemType;
  /** The tags every reply gives. */
  tags?: string[];
};

/**
 * The description the fake model gives for the item it read. A note and a
 * page are titled by their first words; a page's text starts with its own
 * title. `imageText` is what a test says the image holds; the model then
 * titles the image by its first words, as it titles a note.
 */
export function fakeDescription(item: FakeSeen, answer: FakeAnswer = {}): Description {
  const tags = answer.tags ?? TAGS;
  if (item.source === "image") {
    const read = answer.imageText;
    return {
      title: (read !== undefined && firstWords(read)) || "Saved image",
      summary: SUMMARY,
      itemType: answer.itemType ?? "image",
      tags,
      extractedText: read ?? fakeImageText(item.image),
    };
  }
  const itemType = answer.itemType ?? (item.source === "note" ? "note" : "other");
  return { title: firstWords(item.text) || "Untitled", summary: SUMMARY, itemType, tags, extractedText: "" };
}

type Prompt = MockLanguageModelV4["doGenerateCalls"][number]["prompt"];

// The SDK hands bytes over as they are or as base64 text.
const bytesOf = (data: Uint8Array | string) => (typeof data === "string" ? new Uint8Array(Buffer.from(data, "base64")) : data);

/**
 * A request as the fake reads it: all the text the model is given, the bytes
 * of any file, and the item. The item is read only from a request shaped
 * exactly as the app writes one (the app's instructions, then one user
 * message whose parts `readItemContent` accepts); for any other it is null.
 */
function readRequest(prompt: Prompt): { text: string; fileBytes: number; item: FakeSeen | null } {
  let text = "";
  let fileBytes = 0;
  let readable = prompt.length === 2 && prompt[0].role === "system" && prompt[0].content === INSTRUCTIONS && prompt[1].role === "user";
  const parts: ItemPart[] = [];
  for (const message of prompt) {
    if (message.role === "system") text += message.content;
    if (message.role !== "user") continue;
    for (const part of message.content) {
      if (part.type === "text") {
        text += part.text;
        parts.push({ type: "text", text: part.text });
      } else if (part.data.type === "data") {
        const data = bytesOf(part.data.data);
        fileBytes += data.length;
        parts.push({ type: "file", mediaType: part.mediaType, data });
      } else {
        readable = false;
      }
    }
  }
  const read = readable ? readItemContent(parts) : null;
  if (read?.source !== "image") return { text, fileBytes, item: read };
  return { text, fileBytes, item: { source: "image", image: { mediaType: read.mediaType, bytes: read.data.length, fingerprint: fakeFingerprint(read.data) } } };
}

/**
 * A unit-length vector built from hashed words. Texts that share words, or
 * words the synonym list reads as the same, get similar vectors, which is
 * enough for search tests to be meaningful.
 */
export function fakeEmbedding(text: string): number[] {
  const vector = new Array<number>(FAKE_EMBEDDING_DIMENSIONS).fill(0);
  for (const word of words(text)) {
    const value = hash(word);
    vector[value % FAKE_EMBEDDING_DIMENSIONS] += (value >>> 16) % 2 === 0 ? 1 : -1;
  }
  const length = Math.hypot(...vector);
  if (length === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((value) => value / length);
}

/**
 * How the fake models count tokens. A real tokenizer is not a fixed number of
 * characters per token: plain English runs at about four characters to a
 * token, while a script outside ASCII can cost a token for every byte of its
 * UTF-8 form. The fake counts that worst case, so 8,000 Sinhala characters
 * are 24,000 tokens here. A limit that holds against this count holds
 * against any tokenizer that never spends more than one token on a byte.
 */
const charCost = (codePoint: number) => (codePoint < 0x80 ? 0.25 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4);

export function fakeTokenCount(text: string): number {
  let cost = 0;
  for (const character of text) cost += charCost(character.codePointAt(0)!);
  return Math.ceil(cost);
}

/** The longest start of `text` that costs at most `budget` tokens. */
function cutToTokens(text: string, budget: number): string {
  let cost = 0;
  let end = 0;
  for (const character of text) {
    cost += charCost(character.codePointAt(0)!);
    if (cost > budget) break;
    end += character.length;
  }
  return text.slice(0, end);
}

/** One call a fake describe model answered. Numbers only: no content. */
export type FakeDescribeCall = {
  /** `short`: the request did not ask for the text read out of the item. */
  form: "full" | "short";
  /**
   * `length`: the reply reached the output limit and was cut there.
   * `content-filter`: the provider's safety system declined the request.
   */
  finish: "stop" | "length" | "content-filter";
  maxOutputTokens: number | undefined;
  inputTokens: number;
  /** All output the provider bills: the reply and the hidden reasoning. */
  outputTokens: number;
  reasoningTokens: number;
};

/** One call a fake embedding model received. Numbers only: no content. */
export type FakeEmbedCall = {
  /** The input's length in UTF-8 bytes. */
  bytes: number;
  /** What the input costs. Billed only when the call was not refused. */
  tokens: number;
  /** The input was over the model's limit: answered 400, nothing billed. */
  refused: boolean;
};

/**
 * The provider's own books: every call a fake model answered. A test hands
 * one in and compares it with what the app counted. `failed` lists the calls
 * that were answered with an error from `FakeFailure`, which bill nothing.
 */
export type FakeMeter = { describe: FakeDescribeCall[]; embed: FakeEmbedCall[]; failed: { job: "describe" | "embed"; failure: FakeFailure }[] };

export const createFakeMeter = (): FakeMeter => ({ describe: [], embed: [], failed: [] });

/**
 * The errors a provider answers with, as the AI SDK hands them on. Each is
 * built the way the SDK's own provider packages build theirs: a status, and
 * where real providers send one, a body with an error code. Message text is
 * fixed and says nothing about the request.
 *
 * - `key`, `model`, `permission`, `account`: 401, 404, 403, 402.
 * - `google_key`: a wrong key the way Google answers it, 400 with the reason
 *   `API_KEY_INVALID` in the body.
 * - `gateway_key`: Vercel AI Gateway's authentication error, carried on a
 *   400 to show that the gateway's type wins over the status.
 * - `rate_limit`: 429, with `retry-after` when the test gives one.
 * - `overloaded`: 529, as Anthropic says it is overloaded.
 * - `refused`: 400 with `invalid_request_error`, as for an input too long.
 * - `gateway_no_zdr`: 400 with `no_zdr_providers_available`, as Vercel AI
 *   Gateway answers when zero data retention is asked for and no company
 *   that offers the model has such an agreement.
 * - `gateway_only_filter`: the gateway's invalid-request error, 400, with the
 *   body it sent in the USE-39 live check when `only` named no company that
 *   serves the model.
 * - `server`: 500. `network`: no answer at all.
 */
export type FakeFailure =
  | "key"
  | "model"
  | "permission"
  | "account"
  | "google_key"
  | "gateway_key"
  | "rate_limit"
  | "overloaded"
  | "refused"
  | "gateway_no_zdr"
  | "gateway_only_filter"
  | "server"
  | "network";

/** What makes a fake model fail. `failures` is read one entry per request, in turn; `null` lets that request through. */
export type FakeFailureOptions = {
  failures?: (FakeFailure | null)[];
  /** Sent as `retry-after` with `rate_limit` and `overloaded`, in seconds. */
  retryAfterSeconds?: number;
};

/** The gateway's answer, as seen live, when `only` names no company that serves the model (USE-39). */
export const GATEWAY_ONLY_FILTER_BODY = JSON.stringify({
  error: {
    message: "No available providers match the 'only' filter: azure, openai. Available providers are: anthropic, bedrock, claudeaws, vertexAnthropic",
    type: "invalid_request_error",
    param: { modelId: "anthropic/claude-haiku-5.5" },
  },
});

const FAKE_STATUS: Record<Exclude<FakeFailure, "network" | "gateway_key" | "gateway_only_filter">, number> = {
  key: 401,
  model: 404,
  permission: 403,
  account: 402,
  google_key: 400,
  rate_limit: 429,
  overloaded: 529,
  refused: 400,
  gateway_no_zdr: 400,
  server: 500,
};

const FAKE_BODY: Partial<Record<FakeFailure, string>> = {
  google_key: JSON.stringify({ error: { code: 400, status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }),
  refused: JSON.stringify({ error: { type: "invalid_request_error" } }),
  // The shape in the gateway's documentation, with a fixed message.
  gateway_no_zdr: JSON.stringify({ error: "fake: no provider", type: "no_zdr_providers_available", statusCode: 400 }),
};

/** The error a provider would throw for `failure`. */
export function fakeProviderError(failure: FakeFailure, options: { retryAfterSeconds?: number } = {}): Error {
  const url = "fake://provider";
  if (failure === "network") {
    return new APICallError({ message: "fake: no answer", url, requestBodyValues: {}, isRetryable: true });
  }
  if (failure === "gateway_key") {
    // Built by shape, as the gateway package is not a dependency of the
    // app. The markers are the gateway's own, for its errors and for this
    // class, so the AI SDK treats it exactly as the real one: not retried,
    // and replaced by `generateText` before the caller sees it.
    const cause = new APICallError({ message: "fake: refused", url, requestBodyValues: {}, statusCode: 400, isRetryable: false });
    return Object.assign(new Error("fake: authentication failed"), {
      name: "GatewayAuthenticationError",
      type: "authentication_error",
      statusCode: 400,
      isRetryable: false,
      cause,
      [Symbol.for("vercel.ai.gateway.error")]: true,
      [Symbol.for("vercel.ai.gateway.error.GatewayAuthenticationError")]: true,
    });
  }
  if (failure === "gateway_only_filter") {
    // As the gateway package builds it: its message is the body's, and the
    // provider's answer, with the body, is the cause.
    const cause = new APICallError({ message: "fake: refused", url, requestBodyValues: {}, statusCode: 400, responseBody: GATEWAY_ONLY_FILTER_BODY, isRetryable: false });
    return Object.assign(new Error((JSON.parse(GATEWAY_ONLY_FILTER_BODY) as { error: { message: string } }).error.message), {
      name: "GatewayInvalidRequestError",
      type: "invalid_request_error",
      statusCode: 400,
      isRetryable: false,
      cause,
      [Symbol.for("vercel.ai.gateway.error")]: true,
      [Symbol.for("vercel.ai.gateway.error.GatewayInvalidRequestError")]: true,
    });
  }
  const statusCode = FAKE_STATUS[failure];
  const busy = failure === "rate_limit" || failure === "overloaded";
  const headers = busy && options.retryAfterSeconds !== undefined ? { "retry-after": String(options.retryAfterSeconds) } : undefined;
  return new APICallError({
    message: `fake: answered ${statusCode}`,
    url,
    requestBodyValues: {},
    statusCode,
    responseHeaders: headers,
    responseBody: FAKE_BODY[failure],
    isRetryable: busy || statusCode >= 500,
  });
}

/** What a meter says the provider billed in total. A refused call costs nothing. */
export function fakeBilled(meter: FakeMeter) {
  return {
    input: meter.describe.reduce((sum, call) => sum + call.inputTokens, 0),
    output: meter.describe.reduce((sum, call) => sum + call.outputTokens, 0),
    embedding: meter.embed.reduce((sum, call) => sum + (call.refused ? 0 : call.tokens), 0),
  };
}

/**
 * Ways to make the fake describe model behave like the awkward cases seen
 * with a live model (USE-36), answer as a test needs, or show what it was
 * sent. None of them can be set from the environment: the fake model of a
 * running deployment always behaves the plain way.
 */
export type FakeLanguageOptions = FakeAnswer & {
  /**
   * Filled with what the fake found in the item part of each request, failed
   * ones included, or null for a request it could not read. It holds the
   * test's made-up content in memory; the meter stays numbers only.
   */
  seen?: (FakeSeen | null)[];
  /**
   * Filled, one entry per request, with everything the request carried
   * besides its prompt and its stop signal: the provider options, the
   * headers, the response format and every other setting. A test can check
   * that nothing of an item travels outside the item part.
   */
  settings?: Record<string, unknown>[];
  /** Hidden reasoning tokens spent on every call, unless the call asks for no reasoning. */
  reasoningTokens?: number;
  /**
   * Hidden reasoning tokens spent even when the call asks for none: a model
   * that cannot switch it off. A list gives the number for each call in
   * turn, and its last entry for every call after that.
   */
  minReasoningTokens?: number | number[];
  /** This many calls, from the first, are answered with text that is not JSON. Their tokens are billed as usual. */
  invalidReplies?: number;
  /**
   * Read one entry per request, in turn, like `failures`: a request with an
   * entry ends as a provider's safety system declining it, with finish
   * reason `content-filter` (Anthropic's `refusal`), in one of the two shapes
   * the AI SDK hands on: no text, or a few words that are not JSON. It bills
   * the input as usual and the words as output; `null` lets that request
   * through.
   */
  declines?: (FakeDecline | null)[];
  meter?: FakeMeter;
} & FakeFailureOptions;

/** How a declined request ends: with no text, as a classifier's block usually does, or with a few words. */
export type FakeDecline = "silent" | "words";

/** A made-up refusal: a few words that are not JSON. */
export const FAKE_DECLINE_WORDS = "I can't help with that.";

export function createFakeLanguageModel(options: FakeLanguageOptions = {}): LanguageModel {
  let invalidLeft = options.invalidReplies ?? 0;
  let call = 0;
  // Every request, failed ones included, in the order they came.
  let requests = 0;
  const minReasoning = () => {
    const min = options.minReasoningTokens ?? 0;
    return typeof min === "number" ? min : (min[Math.min(call, min.length - 1)] ?? 0);
  };
  const model = new MockLanguageModelV4({
    provider: "fake",
    modelId: "describe-v1",
    doGenerate: async (received) => {
      const { prompt, maxOutputTokens, reasoning, responseFormat } = received;
      // The mock keeps every call it receives. Drop them, so item content
      // does not pile up in memory.
      model.doGenerateCalls.length = 0;

      const request = readRequest(prompt);
      options.seen?.push(request.item);
      if (options.settings) {
        const settings: Record<string, unknown> = { ...received };
        delete settings.prompt;
        delete settings.abortSignal;
        options.settings.push(settings);
      }

      // A refused or failed request bills nothing and reports no usage.
      const index = requests++;
      const failure = options.failures?.[index] ?? null;
      if (failure) {
        options.meter?.failed.push({ job: "describe", failure });
        throw fakeProviderError(failure, options);
      }

      // Answer with the fields that were asked for, in the order they were
      // asked for, as a model with structured output does. A request the
      // fake cannot read is answered with text that is not JSON: a broken
      // request must fail the test that sent it, not pass on a guess.
      const schema = responseFormat?.type === "json" ? responseFormat.schema : undefined;
      const asked = schema && typeof schema === "object" && "properties" in schema ? Object.keys(schema.properties as object) : null;
      const form = asked && !asked.includes("extractedText") ? "short" : "full";
      // Everything the model is given is billed: the instructions, the fixed
      // texts and the item. An image costs tokens by its size, so usage tests
      // have something to count.
      const input = fakeTokenCount(request.text) + Math.ceil(request.fileBytes / 1024);
      const usageOf = (reasoned: number, written: number) => ({
        inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: reasoned + written, text: written, reasoning: reasoned || undefined },
      });

      const decline = options.declines?.[index] ?? null;
      if (decline) {
        const words = decline === "words" ? FAKE_DECLINE_WORDS : "";
        const written = fakeTokenCount(words);
        call++;
        options.meter?.describe.push({ form, finish: "content-filter", maxOutputTokens, inputTokens: input, outputTokens: written, reasoningTokens: 0 });
        return {
          content: words ? [{ type: "text" as const, text: words }] : [],
          finishReason: { unified: "content-filter" as const, raw: "refusal" },
          usage: usageOf(0, written),
          warnings: [],
        };
      }

      let whole: string;
      if (request.item === null) {
        whole = "This reply is not JSON. The built-in fake model could not read the request.";
      } else if (invalidLeft-- > 0) {
        whole = "This reply is not JSON. The built-in fake model was asked to answer badly.";
      } else {
        const description: Record<string, unknown> = fakeDescription(request.item, options);
        whole = JSON.stringify(asked ? Object.fromEntries(asked.filter((key) => key in description).map((key) => [key, description[key]])) : description);
      }

      // Reasoning is spent first and comes out of the same output limit as
      // the reply, as with a real model. What is left may not fit the reply.
      const wanted = Math.max(reasoning === "none" ? 0 : (options.reasoningTokens ?? 0), minReasoning());
      call++;
      const limit = maxOutputTokens ?? Infinity;
      const reasoned = Math.min(wanted, limit);
      const cut = fakeTokenCount(whole) > limit - reasoned;
      const reply = cut ? cutToTokens(whole, limit - reasoned) : whole;
      const written = fakeTokenCount(reply);

      const finish = cut ? ("length" as const) : ("stop" as const);
      options.meter?.describe.push({ form, finish, maxOutputTokens, inputTokens: input, outputTokens: reasoned + written, reasoningTokens: reasoned });
      return {
        content: reply ? [{ type: "text" as const, text: reply }] : [],
        finishReason: { unified: finish, raw: cut ? "max_tokens" : undefined },
        usage: usageOf(reasoned, written),
        warnings: [],
      };
    },
  });
  return model;
}

/** The longest input the fake embedding model takes, in its own tokens. The same number as a common real model. */
export const FAKE_EMBED_MAX_TOKENS = 8192;

export type FakeEmbeddingOptions = {
  /** A longer input is refused with status 400, as a provider refuses one. Default `FAKE_EMBED_MAX_TOKENS`. */
  maxInputTokens?: number;
  meter?: FakeMeter;
} & FakeFailureOptions;

export function createFakeEmbeddingModel(options: FakeEmbeddingOptions = {}): EmbeddingModel {
  const maxInputTokens = options.maxInputTokens ?? FAKE_EMBED_MAX_TOKENS;
  let requests = 0;
  const model = new MockEmbeddingModelV4({
    provider: "fake",
    modelId: "embed-v2",
    doEmbed: async ({ values }) => {
      model.doEmbedCalls.length = 0;
      const failure = options.failures?.[requests++] ?? null;
      if (failure) {
        options.meter?.failed.push({ job: "embed", failure });
        throw fakeProviderError(failure, options);
      }
      const counts = values.map(fakeTokenCount);
      const refused = counts.some((count) => count > maxInputTokens);
      values.forEach((value, index) => options.meter?.embed.push({ bytes: utf8Length(value), tokens: counts[index], refused }));
      if (refused) {
        // The message and the request body carry nothing of the input.
        throw new APICallError({
          message: `maximum input length is ${maxInputTokens} tokens`,
          url: "fake://embed",
          requestBodyValues: {},
          statusCode: 400,
          isRetryable: false,
        });
      }
      return {
        embeddings: values.map(fakeEmbedding),
        usage: { tokens: counts.reduce((sum, count) => sum + count, 0) },
        warnings: [],
      };
    },
  });
  return model;
}
