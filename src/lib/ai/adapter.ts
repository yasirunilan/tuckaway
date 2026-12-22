import {
  embed as sdkEmbed,
  generateText,
  JSONParseError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  parsePartialJson,
  TypeValidationError,
  type EmbeddingModel,
  type LanguageModel,
} from "ai";

import { cutToBytes, hasVisibleCharacter, utf8Length } from "@/lib/text";

import { readAiConfig, readEmbedConfig, type AiConfig, type JobConfig } from "./config";
import { AiCallError, classifyAiError } from "./errors";
import { INSTRUCTIONS, itemContent, type DescribeInput } from "./item-message";
import { embeddingModelFor, languageModelFor, providerOptionsFor, reasoningFor, type ProviderOptions, type Reasoning } from "./models";
import { describeSchema, normalizeDescription, shortDescribeSchema, type Description } from "./schema";

// How an item is put to the model lives in ./item-message; these were here before.
export { MAX_ITEM_BYTES, type DescribeInput } from "./item-message";

/**
 * `inputTokens` and `outputTokens` are the totals of every request made for
 * this one description, including a request whose reply was thrown away.
 * They are the same tokens that `onUsage` already reported, one request at a
 * time: a caller counts from one of the two, never from both.
 */
export type DescribeResult =
  | {
      /** A reply matched the schema. */
      status: "ok";
      description: Description;
      /**
       * The first reply ran into the output limit. The description is what
       * was whole in it, with the text it was reading out stopping where the
       * reply stopped, or it comes from a second request that asked for no
       * such text.
       * Left out by a stand-in that never cuts.
       */
      cut?: boolean;
      model: string;
      inputTokens: number;
      outputTokens: number;
    }
  /**
   * No reply could be used: after two requests, or after one that the
   * provider's safety system declined (finish reason `content-filter`).
   */
  | { status: "invalid"; model: string; inputTokens: number; outputTokens: number };

export type EmbedResult = { embedding: number[]; dimensions: number; model: string; tokens: number };

/** Tokens one request was billed, as the provider reported them. */
export type BilledTokens = { inputTokens: number; outputTokens: number; embeddingTokens: number };

/**
 * A call that fails throws `AiCallError`, which says what kind of failure it
 * was (see `./errors`) and carries nothing of the provider's error.
 *
 * `signal` lets the caller cut a call off at its deadline. An aborted call
 * throws. `maxRetries` is how often the AI SDK sends one request again after
 * an answer it reads as worth another try (a busy provider, a 5xx, no
 * answer), waiting as the provider asks when that is under a minute; left
 * out, the SDK's own default applies (two more tries). A caller with someone
 * waiting for the answer passes 0.
 *
 * `onUsage` is called once for each request the provider reported tokens
 * for, as soon as its reply is in: also for a reply that turns out to be
 * invalid or cut, and also when a later request of the same call throws. A
 * caller that must count every billed token counts here.
 */
export type CallOptions = { signal?: AbortSignal; maxRetries?: number; onUsage?: (tokens: BilledTokens) => void };

export type AiAdapter = {
  /** Turn one item into a title, summary, type, tags and extracted text. */
  describe(input: DescribeInput, options?: CallOptions): Promise<DescribeResult>;
  /** Turn text into a vector. Returns null when embeddings are switched off. */
  embed(text: string, options?: CallOptions): Promise<EmbedResult | null>;
  /**
   * The id stored with every vector this adapter makes, or null when no
   * embedding model is set. Left out by a stand-in: the worker then adds no
   * missing vectors (USE-51), which needs a model to name.
   */
  readonly embedModel?: string | null;
};

/** The embed job on its own, for a caller that only ever turns text into a vector. */
export type Embedder = {
  /** The id stored with every vector this model produced, as `provider/model`. */
  model: string;
  /** Returns null for text that is blank. */
  embed(text: string, options?: CallOptions): Promise<EmbedResult | null>;
};

export type AdapterModels = {
  /**
   * `reasoning` left out: the model is asked not to reason before it answers.
   * `providerOptions` is sent with every request of the job, as it is.
   */
  describe: { model: LanguageModel; id: string; reasoning?: Reasoning; providerOptions?: ProviderOptions };
  embed: { model: EmbeddingModel; id: string; providerOptions?: ProviderOptions } | null;
};

/**
 * Longest text sent for embedding, in UTF-8 bytes. An embedding model's limit
 * is in tokens, and how many tokens a text costs depends on its script: 8,000
 * characters of English are about 2,000 tokens, 8,000 characters of Sinhala
 * were more than 8,192 (seen with a live model). Without a tokenizer for
 * every provider, the one bound that needs none is bytes: a byte-level
 * tokenizer never spends more than one token on a byte. So 8,000 bytes fit a
 * limit of 8,000 tokens or more in any script. English keeps its 8,000
 * characters; a script of three bytes to a character gets 2,666.
 */
export const MAX_EMBED_BYTES = 8_000;

/**
 * What is sent once more when a provider refuses the first input: a model
 * with a smaller limit, or a tokenizer the bound above does not hold for. The
 * title, summary and tags come first in the text, so they are what is kept.
 */
export const SHORT_EMBED_BYTES = 1_200;

/** The most a reply may hold. Reasoning, where a model does any, comes out of the same number. */
export const MAX_OUTPUT_TOKENS = { text: 1000, image: 4000 } as const;

function isInvalidReply(error: unknown): boolean {
  return (
    NoObjectGeneratedError.isInstance(error) ||
    NoOutputGeneratedError.isInstance(error) ||
    TypeValidationError.isInstance(error) ||
    JSONParseError.isInstance(error)
  );
}

const count = (value: number | undefined) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** Nesting deeper than this in a cut reply is refused; the schema needs two levels. */
const MAX_SALVAGE_DEPTH = 64;

/**
 * Whether a cut reply, read as raw text, is one JSON object whose last key is
 * `extractedText` and that stops inside that key's string, right after it, or
 * right after the object closes. No key may appear twice at any depth.
 *
 * This is decided on the raw text, not on the parsed object: a parser lets a
 * repeated key's later value win while the key keeps its first place, so a
 * reply that writes `extractedText` and then starts `"title":"Half` again
 * would look like it stopped in the text, with the half title stored as
 * whole. Anything at all after the text other than the closing brace, even a
 * comma or a space, means the model went on writing, and is refused.
 *
 * The reply is untrusted, so the scan is bounded: it reads each character
 * about once, and a value nested deeper than `MAX_SALVAGE_DEPTH` is refused
 * before it can exhaust the stack. The schema nests one level, the tags.
 */
function stopsInsideLastText(text: string): boolean {
  const CUT = Symbol("cut");
  const SCALAR = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?=[\s,\]}])|(?:true|false|null)(?=[\s,\]}])/y;
  let at = 0;
  const space = () => {
    while (at < text.length && /\s/.test(text[at])) at++;
  };
  // A string starting at `at`: its value, CUT when the text ends inside it,
  // or null when it is malformed.
  const string = (): string | typeof CUT | null => {
    if (text[at] !== '"') return null;
    const start = at++;
    while (at < text.length) {
      if (text[at] === "\\") at += 2;
      else if (text[at++] === '"') {
        try {
          return JSON.parse(text.slice(start, at)) as string;
        } catch {
          return null;
        }
      }
    }
    return CUT;
  };
  // A key, whole, not seen before in its object, and followed by its colon.
  const key = (keys: Set<string>): string | null => {
    space();
    const read = string();
    if (typeof read !== "string" || keys.has(read)) return null;
    keys.add(read);
    space();
    if (text[at++] !== ":") return null;
    space();
    return read;
  };
  // A whole value of any kind: false when the text ends first, the value is
  // malformed, nested too deep, or an object in it repeats a key.
  const value = (depth: number): boolean => {
    space();
    if (text[at] === '"') return typeof string() === "string";
    if (text[at] === "{" || text[at] === "[") {
      if (depth >= MAX_SALVAGE_DEPTH) return false;
      const close = text[at++] === "{" ? "}" : "]";
      const keys = new Set<string>();
      space();
      if (text[at] === close) return (at++, true);
      for (;;) {
        if (close === "}" && key(keys) === null) return false;
        if (!value(depth + 1)) return false;
        space();
        const next = text[at++];
        if (next === close) return true;
        if (next !== ",") return false;
      }
    }
    // A number or a literal is whole only when something follows it. The
    // sticky pattern matches in place, without copying the rest of the text.
    SCALAR.lastIndex = at;
    if (!SCALAR.test(text)) return false;
    at = SCALAR.lastIndex;
    return true;
  };

  space();
  if (text[at++] !== "{") return false;
  const keys = new Set<string>();
  for (;;) {
    const name = key(keys);
    if (name === null) return false;
    if (name === "extractedText") {
      const read = string();
      // Stopping inside the text is what a cut reply should do. A text the
      // model closed may be followed by the closing brace and nothing else.
      if (read === CUT) return true;
      return read !== null && /^(?:\s*}\s*)?$/.test(text.slice(at));
    }
    if (!value(1)) return false;
    space();
    if (text[at++] !== ",") return false;
  }
}

/**
 * The description inside a reply that was cut at the output limit, or null.
 *
 * A cut reply is the start of a JSON object. It is closed where it stops and
 * then treated like any other reply: it must match the whole schema and goes
 * through the same cleaning. It is used only when the field it stops in is
 * the text read out of the item, written last. Every other field was then
 * closed by the model itself, and the text is what was read so far. A reply
 * that stops anywhere else is not used: a title or a list of tags cut
 * halfway would pass for a whole one.
 *
 * Any error while reading the reply refuses it: the reply has been paid for,
 * and an error escaping here would make the job queue pay for the whole item
 * again, where the short request costs a few hundred tokens.
 */
async function salvageCutReply(text: string): Promise<Description | null> {
  try {
    return await readCutReply(text);
  } catch {
    return null;
  }
}

async function readCutReply(text: string): Promise<Description | null> {
  if (!stopsInsideLastText(text)) return null;
  const { value } = await parsePartialJson(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (Object.keys(value).at(-1) !== "extractedText") return null;
  const parsed = describeSchema.safeParse(value);
  if (!parsed.success) return null;
  // The cut can fall between the two halves of a character written as a
  // pair of escapes. The half that is left is dropped, not stored as a mark.
  const read = parsed.data.extractedText;
  const last = read.charCodeAt(read.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? { ...parsed.data, extractedText: read.slice(0, -1) } : parsed.data;
}

/** The embedder for a ready-made model. Tests pass fakes here. */
export function createEmbedder(embed: NonNullable<AdapterModels["embed"]>): Embedder {
  return {
    model: embed.id,
    async embed(text, options) {
      const whole = text.trim();
      if (!whole) return null;
      const send = async (maxBytes: number): Promise<EmbedResult | null> => {
        // The cut can leave a space at the end; it is not worth a token.
        const value = cutToBytes(whole, maxBytes).trimEnd();
        if (!value) return null;
        let result;
        try {
          result = await sdkEmbed({
            model: embed.model,
            value,
            providerOptions: embed.providerOptions,
            abortSignal: options?.signal,
            maxRetries: options?.maxRetries,
          });
        } catch (error) {
          throw new AiCallError(classifyAiError(error));
        }
        const tokens = count(result.usage.tokens);
        options?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: tokens });
        return { embedding: result.embedding, dimensions: result.embedding.length, model: embed.id, tokens };
      };
      try {
        return await send(MAX_EMBED_BYTES);
      } catch (error) {
        // Refused because of the input, and there is something shorter to
        // send: once more with the start of the text. A second refusal is
        // thrown, and the caller does without a vector. A refused request is
        // not billed. A wrong setting, a busy provider and one that failed
        // are not answered by a shorter request: it would fail the same way.
        const refused = error instanceof AiCallError && error.failure.kind === "refused";
        if (options?.signal?.aborted || !refused || utf8Length(whole) <= SHORT_EMBED_BYTES) throw error;
        return await send(SHORT_EMBED_BYTES);
      }
    },
  };
}

type Attempt =
  | { outcome: "ok"; description: Description; cut: boolean }
  /** The reply reached the output limit and nothing in it can be used. */
  | { outcome: "cut" }
  /**
   * The provider's safety system declined the request, and nothing in the
   * reply can be used. The same request would usually be declined again.
   */
  | { outcome: "declined" }
  | { outcome: "invalid" };

/** Build an adapter from ready-made models. Tests pass fakes here. */
export function createAiAdapter(models: AdapterModels): AiAdapter {
  const embedder = models.embed ? createEmbedder(models.embed) : null;
  return {
    embedModel: models.embed?.id ?? null,
    async describe(input, options) {
      const model = models.describe.id;
      const spent = { inputTokens: 0, outputTokens: 0 };
      // Counted the moment a reply is in, whatever becomes of the reply.
      // Output tokens include any reasoning the model did: it is billed.
      const bill = (usage: { inputTokens?: number; outputTokens?: number }) => {
        const tokens = { inputTokens: count(usage.inputTokens), outputTokens: count(usage.outputTokens), embeddingTokens: 0 };
        spent.inputTokens += tokens.inputTokens;
        spent.outputTokens += tokens.outputTokens;
        options?.onUsage?.(tokens);
      };

      /**
       * One request. `short` asks for everything but the text read out of
       * the item, so its reply is a few hundred tokens whatever the item
       * holds.
       */
      const ask = async (form: "full" | "short"): Promise<Attempt> => {
        let raw: Description | Omit<Description, "extractedText"> | undefined;
        let text = "";
        let finishReason: string | undefined;
        try {
          // The item is untrusted: a saved page or screenshot may hold text
          // written to steer the model. The app's words are the instructions
          // and the fixed texts around the item. No tools, and no sampling
          // settings: Claude 5 models do not take them, and a provider that
          // refused one would refuse every item.
          const result = await generateText({
            model: models.describe.model,
            instructions: INSTRUCTIONS,
            messages: [{ role: "user", content: itemContent(input) }],
            output: Output.object({ schema: form === "full" ? describeSchema : shortDescribeSchema }),
            maxOutputTokens: MAX_OUTPUT_TOKENS[input.kind],
            // Some models think before they answer, unseen, and the thinking
            // is taken out of the output limit above. Cataloguing one item
            // does not need it.
            reasoning: models.describe.reasoning ?? "none",
            providerOptions: models.describe.providerOptions,
            abortSignal: options?.signal,
            maxRetries: options?.maxRetries,
          });
          bill(result.usage);
          finishReason = result.finishReason;
          text = result.text;
          try {
            raw = result.output;
          } catch (error) {
            // A reply that stopped before any text has no output to read.
            if (!isInvalidReply(error)) throw error;
          }
        } catch (error) {
          // Anything but an unusable reply is a failed call, reduced here to
          // its kind. The provider's error can quote the request.
          if (!isInvalidReply(error)) throw new AiCallError(classifyAiError(error));
          // The SDK reports what an unusable reply cost on this error only.
          if (NoObjectGeneratedError.isInstance(error)) {
            if (error.usage) bill(error.usage);
            finishReason = error.finishReason;
            text = error.text ?? "";
          }
        }

        const wasCut = finishReason === "length";
        // The AI SDK's own name for a content or safety stop, whichever
        // provider made it: Anthropic's `refusal` arrives as this (threat
        // 132). Read only when the reply holds nothing usable.
        const declined = finishReason === "content-filter";
        if (raw === undefined && wasCut && form === "full") raw = (await salvageCutReply(text)) ?? undefined;
        if (raw === undefined) return { outcome: wasCut ? "cut" : declined ? "declined" : "invalid" };

        const description = normalizeDescription({ extractedText: "", ...raw });
        // A title of nothing but spaces, invisible characters or ones that
        // cannot be stored is no title. Treated like any other invalid
        // reply: asked once more, then the caller falls back to what it
        // knows itself. In a declined reply it ends the call.
        if (!hasVisibleCharacter(description.title)) return { outcome: declined ? "declined" : "invalid" };
        // The app knows a note is a note. The model's word on that is not
        // taken, however the note reads or what it asks for.
        const typed = input.kind === "text" && input.source === "note" ? { ...description, itemType: "note" as const } : description;
        return { outcome: "ok", description: typed, cut: wasCut || form === "short" };
      };

      // At most two requests. A malformed reply is asked for once more as it
      // was. A reply cut at the output limit would be cut again, so it is
      // followed by the short form instead. A reply the provider's safety
      // system declined is not asked for again in either form: the same item
      // would usually be declined again, and each request is paid for
      // (USE-257). Nothing records the decline, which would say something
      // about the item: the caller falls back as after two unusable replies.
      // A failed call is thrown as an `AiCallError`, and the caller decides
      // by its kind what happens next.
      let form: "full" | "short" = "full";
      for (let attempt = 0; attempt < 2; attempt++) {
        const answer = await ask(form);
        if (answer.outcome === "ok") return { status: "ok", description: answer.description, cut: answer.cut, model, ...spent };
        if (answer.outcome === "declined") break;
        if (answer.outcome === "cut") form = "short";
      }
      return { status: "invalid", model, ...spent };
    },

    async embed(text, options) {
      return embedder ? embedder.embed(text, options) : null;
    },
  };
}

const id = (job: { provider: string; model: string }) => `${job.provider}/${job.model}`;

const embedModels = (job: JobConfig): NonNullable<AdapterModels["embed"]> => ({
  model: embeddingModelFor(job),
  id: id(job),
  providerOptions: providerOptionsFor(job),
});

/**
 * The embedder from settings, or null when no embedding model is set. It
 * reads the embed settings only, so it works when the describe job is not set
 * up. Throws `AiConfigError` when the embed settings are incomplete.
 */
export function createEmbedderFromConfig(config: JobConfig | null = readEmbedConfig()): Embedder | null {
  return config ? createEmbedder(embedModels(config)) : null;
}

/** Build the adapter from settings. This is what the app uses. */
export function createAiAdapterFromConfig(config: AiConfig = readAiConfig()): AiAdapter {
  return createAiAdapter({
    describe: {
      model: languageModelFor(config.describe),
      id: id(config.describe),
      reasoning: reasoningFor(config.describe),
      providerOptions: providerOptionsFor(config.describe),
    },
    embed: config.embed ? embedModels(config.embed) : null,
  });
}
