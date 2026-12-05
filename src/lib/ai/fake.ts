import type { EmbeddingModel, LanguageModel } from "ai";
import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";

import type { Description } from "./schema";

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

/** The description the fake model gives for a piece of text or an image. */
export function fakeDescription(input: { text: string; image?: FakeImage }): Description {
  if (input.image) {
    return { title: "Saved image", summary: SUMMARY, itemType: "image", tags: TAGS, extractedText: fakeImageText(input.image) };
  }
  // The adapter wraps page text in markers; describe only what is inside.
  const inside = input.text.match(/<item>\n([\s\S]*)\n<\/item>/)?.[1] ?? input.text;
  const title = inside.trim().split(/\s+/).filter(Boolean).slice(0, 8).join(" ").slice(0, 120);
  return { title: title || "Untitled", summary: SUMMARY, itemType: "note", tags: TAGS, extractedText: "" };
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

const tokens = (text: string) => Math.ceil(text.length / 4);

export function createFakeLanguageModel(): LanguageModel {
  const model = new MockLanguageModelV4({
    provider: "fake",
    modelId: "describe-v1",
    doGenerate: async ({ prompt }) => {
      // The mock keeps every call it receives. Drop them, so item content
      // does not pile up in memory.
      model.doGenerateCalls.length = 0;

      let text = "";
      let image: FakeImage | undefined;
      for (const message of prompt) {
        if (message.role !== "user") continue;
        for (const part of message.content) {
          if (part.type === "text") text += part.text;
          if (part.type === "file") {
            // The SDK hands bytes over as they are or as base64 text.
            const data = part.data.type === "data" ? part.data.data : "";
            const bytes = typeof data === "string" ? new Uint8Array(Buffer.from(data, "base64")) : data;
            image = { mediaType: part.mediaType, bytes: bytes.length, fingerprint: fakeFingerprint(bytes) };
          }
        }
      }
      const reply = JSON.stringify(fakeDescription({ text, image }));
      // An image costs tokens by its size, so usage tests have something to count.
      const input = tokens(text) + (image ? Math.ceil(image.bytes / 1024) : 0);
      return {
        content: [{ type: "text" as const, text: reply }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: {
          inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: tokens(reply), text: tokens(reply), reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  return model;
}

export function createFakeEmbeddingModel(): EmbeddingModel {
  const model = new MockEmbeddingModelV4({
    provider: "fake",
    modelId: "embed-v2",
    doEmbed: async ({ values }) => {
      model.doEmbedCalls.length = 0;
      return {
        embeddings: values.map(fakeEmbedding),
        usage: { tokens: values.reduce((sum, value) => sum + tokens(value), 0) },
        warnings: [],
      };
    },
  });
  return model;
}
