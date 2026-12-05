import type { EmbeddingModel, LanguageModel } from "ai";
import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";

import type { Description } from "./schema";

// Stand-in models for running Tuckaway with no AI key. They make no network
// call and their output depends only on the input, so tests can rely on it.

export const FAKE_EMBEDDING_DIMENSIONS = 64;

const SUMMARY = "Placeholder description written by the built-in fake model. No AI provider was called.";
const TAGS = ["fake", "placeholder"];

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// 32-bit FNV-1a. Not for security: it only spreads words over the vector.
function hash(word: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < word.length; index++) {
    value ^= word.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return value >>> 0;
}

/** The description the fake model gives for a piece of text or an image. */
export function fakeDescription(input: { text: string; isImage: boolean }): Description {
  // The adapter wraps page text in markers; describe only what is inside.
  const inside = input.text.match(/<item>\n([\s\S]*)\n<\/item>/)?.[1] ?? input.text;
  const title = inside.trim().split(/\s+/).filter(Boolean).slice(0, 8).join(" ").slice(0, 120);
  return {
    title: title || (input.isImage ? "Saved image" : "Untitled"),
    summary: SUMMARY,
    itemType: input.isImage ? "image" : "note",
    tags: TAGS,
    extractedText: "",
  };
}

/**
 * A unit-length vector built from hashed words. Texts that share words get
 * similar vectors, which is enough for search tests to be meaningful.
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
      let isImage = false;
      for (const message of prompt) {
        if (message.role !== "user") continue;
        for (const part of message.content) {
          if (part.type === "text") text += part.text;
          if (part.type === "file") isImage = true;
        }
      }
      const reply = JSON.stringify(fakeDescription({ text: isImage ? "" : text, isImage }));
      return {
        content: [{ type: "text" as const, text: reply }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: {
          inputTokens: { total: tokens(text), noCache: tokens(text), cacheRead: undefined, cacheWrite: undefined },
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
    modelId: "embed-v1",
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
