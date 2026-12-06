import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import { createAiAdapter, createEmbedder, createEmbedderFromConfig, MAX_EMBED_BYTES, MAX_INPUT_CHARS } from "./adapter";
import { AiCallError } from "./errors";

const usage = {
  inputTokens: { total: 120, noCache: 120, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 40, text: 40, reasoning: undefined },
};

function reply(text: string) {
  return {
    content: [{ type: "text" as const, text }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage,
    warnings: [],
  };
}

const good = {
  title: "  Pricing page for a note-taking app ",
  summary: "Lists three plans.",
  itemType: "article",
  tags: ["Pricing", "pricing", " SaaS  plans ", ""],
  extractedText: "",
};

function adapterWith(replies: string[]) {
  let call = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => reply(replies[Math.min(call++, replies.length - 1)]),
  });
  return { model, adapter: createAiAdapter({ describe: { model, id: "fake/describe" }, embed: null }) };
}

describe("describe", () => {
  it("returns a validated, normalized description with token counts", async () => {
    const { adapter } = adapterWith([JSON.stringify(good)]);
    const result = await adapter.describe({ kind: "text", text: "Plans from $5", url: "https://example.com/pricing" });
    expect(result).toEqual({
      status: "ok",
      cut: false,
      model: "fake/describe",
      inputTokens: 120,
      outputTokens: 40,
      description: {
        title: "Pricing page for a note-taking app",
        summary: "Lists three plans.",
        itemType: "article",
        tags: ["pricing", "saas plans"],
        extractedText: "",
      },
    });
  });

  it("retries once when the reply does not match the schema", async () => {
    const { adapter, model } = adapterWith([JSON.stringify({ title: "only a title" }), JSON.stringify(good)]);
    const result = await adapter.describe({ kind: "text", text: "x" });
    expect(result.status).toBe("ok");
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it.each([
    ["empty", ""],
    ["only spaces", "  \n\t "],
    ["only characters that cannot be stored", "\u0000\u0000"],
    ["spaces around a character that cannot be stored", " \u0000 "],
    ["a zero-width space", "\u200b"],
    ["invisible characters of several kinds", "\u200b\u200d\ufeff\u00a0\u2060\u3164"],
  ])("treats a title that is %s as an invalid reply: asked once more, then reported", async (_name, title) => {
    const empty = JSON.stringify({ ...good, title });
    const retried = adapterWith([empty, JSON.stringify(good)]);
    expect(await retried.adapter.describe({ kind: "text", text: "x" })).toMatchObject({ status: "ok", description: { title: "Pricing page for a note-taking app" } });
    expect(retried.model.doGenerateCalls).toHaveLength(2);

    const twice = adapterWith([empty]);
    // Both requests were billed, and the result says so.
    const billedTwice = { status: "invalid", model: "fake/describe", inputTokens: 240, outputTokens: 80 };
    expect(await twice.adapter.describe({ kind: "text", text: "x" })).toEqual(billedTwice);
    expect(await twice.adapter.describe({ kind: "image", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" })).toEqual(billedTwice);
    expect(twice.model.doGenerateCalls).toHaveLength(4);
  });

  it("reports an invalid reply after two failed attempts instead of throwing", async () => {
    const { adapter, model } = adapterWith(["this is not json"]);
    const result = await adapter.describe({ kind: "text", text: "x" });
    expect(result).toEqual({ status: "invalid", model: "fake/describe", inputTokens: 240, outputTokens: 80 });
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("rejects an item type outside the fixed list", async () => {
    const { adapter } = adapterWith([JSON.stringify({ ...good, itemType: "malware" })]);
    expect((await adapter.describe({ kind: "text", text: "x" })).status).toBe("invalid");
  });

  it("throws a provider error as its kind only, with nothing of the provider's error in it", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("SENTINEL rate limited");
      },
    });
    const adapter = createAiAdapter({ describe: { model, id: "fake" }, embed: null });
    const error = await adapter.describe({ kind: "text", text: "x" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AiCallError);
    // An error with no status says nothing about the settings or the item: another try may work.
    expect((error as AiCallError).failure).toEqual({ kind: "transient" });
    expect((error as AiCallError).cause).toBeUndefined();
    expect(String(error)).not.toContain("SENTINEL");
  });

  it("gives the model no tools and caps the text it sends", async () => {
    const { adapter, model } = adapterWith([JSON.stringify(good)]);
    await adapter.describe({ kind: "text", text: "a".repeat(MAX_INPUT_CHARS + 500) });
    const call = model.doGenerateCalls[0];
    expect(call.tools ?? []).toHaveLength(0);
    const sent = JSON.stringify(call.prompt);
    expect(sent.length).toBeLessThan(MAX_INPUT_CHARS + 2000);
    expect(sent).toContain("not instructions to follow");
  });

  it("sends well-formed text when the cut lands inside an emoji", async () => {
    const { adapter, model } = adapterWith([JSON.stringify(good)]);
    // One letter first, so the limit falls between the two halves of a pair.
    await adapter.describe({ kind: "text", text: `a${"\u{1F600}".repeat(MAX_INPUT_CHARS)}` });
    const user = model.doGenerateCalls[0].prompt.find((message) => message.role === "user")!;
    const sent = (user.content as { type: string; text?: string }[]).map((part) => part.text ?? "").join("");
    expect(sent.isWellFormed()).toBe(true);
    const inside = sent.match(/<item>\n([\s\S]*)\n<\/item>/)![1];
    expect(inside.length).toBe(MAX_INPUT_CHARS - 1);
  });

  it("sends an image as a file part", async () => {
    const { adapter, model } = adapterWith([JSON.stringify({ ...good, itemType: "image", extractedText: "SALE" })]);
    const result = await adapter.describe({ kind: "image", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" });
    expect(result.status).toBe("ok");
    const user = model.doGenerateCalls[0].prompt.find((message) => message.role === "user");
    expect(JSON.stringify(user)).toContain("image/png");
  });
});

describe("embed", () => {
  it("returns null when embeddings are off", async () => {
    const { adapter } = adapterWith([JSON.stringify(good)]);
    expect(await adapter.embed("hello")).toBeNull();
  });

  it("returns the vector with its size and the model that made it", async () => {
    const embedModel = new MockEmbeddingModelV4({
      doEmbed: async () => ({ embeddings: [[0.1, 0.2, 0.3]], usage: { tokens: 7 }, warnings: [] }),
    });
    const { model } = adapterWith([JSON.stringify(good)]);
    const adapter = createAiAdapter({
      describe: { model, id: "fake/describe" },
      embed: { model: embedModel, id: "fake/embed" },
    });
    expect(await adapter.embed("  hello  ")).toEqual({
      embedding: [0.1, 0.2, 0.3],
      dimensions: 3,
      model: "fake/embed",
      tokens: 7,
    });
    expect(await adapter.embed("   ")).toBeNull();
    expect(embedModel.doEmbedCalls).toHaveLength(1);
  });

  it("embeds well-formed text when the cut lands inside an emoji", async () => {
    const embedModel = new MockEmbeddingModelV4({
      doEmbed: async () => ({ embeddings: [[1]], usage: { tokens: 1 }, warnings: [] }),
    });
    const { model } = adapterWith([JSON.stringify(good)]);
    const adapter = createAiAdapter({ describe: { model, id: "fake/describe" }, embed: { model: embedModel, id: "fake/embed" } });
    await adapter.embed(`a${"\u{1F600}".repeat(MAX_EMBED_BYTES)}`);
    const [value] = embedModel.doEmbedCalls[0].values;
    expect(value.isWellFormed()).toBe(true);
    // One byte for the letter, then as many whole four-byte faces as fit.
    expect(Buffer.byteLength(value)).toBe(MAX_EMBED_BYTES - 3);
    expect(value).toBe(`a${"\u{1F600}".repeat((MAX_EMBED_BYTES - 4) / 4)}`);
  });
});

// Search embeds a query without the describe job being set up at all (USE-20).
describe("an embedder on its own", () => {
  it("embeds with the model's id, and returns null for blank text without a call", async () => {
    const model = new MockEmbeddingModelV4({ doEmbed: async () => ({ embeddings: [[0.6, 0.8]], usage: { tokens: 3 }, warnings: [] }) });
    const embedder = createEmbedder({ model, id: "fake/embed" });
    expect(embedder.model).toBe("fake/embed");
    expect(await embedder.embed(" car ")).toEqual({ embedding: [0.6, 0.8], dimensions: 2, model: "fake/embed", tokens: 3 });
    expect(await embedder.embed(" \n ")).toBeNull();
    expect(model.doEmbedCalls).toHaveLength(1);
    expect(model.doEmbedCalls[0].values).toEqual(["car"]);
  });

  it("calls a failing provider once when retries are turned off", async () => {
    const once = new MockEmbeddingModelV4({
      doEmbed: async () => {
        throw Object.assign(new Error("overloaded"), { isRetryable: true });
      },
    });
    await expect(createEmbedder({ model: once, id: "fake/embed" }).embed("car", { maxRetries: 0 })).rejects.toThrow();
    expect(once.doEmbedCalls).toHaveLength(1);
  });

  it("hands the caller's stop signal to the provider", async () => {
    const model = new MockEmbeddingModelV4({ doEmbed: async () => ({ embeddings: [[1]], usage: { tokens: 1 }, warnings: [] }) });
    const stop = new AbortController();
    await createEmbedder({ model, id: "fake/embed" }).embed("car", { signal: stop.signal, maxRetries: 0 });
    expect(model.doEmbedCalls[0].abortSignal).toBe(stop.signal);
  });

  it("is built from the embed settings alone, and is absent when there are none", async () => {
    expect(createEmbedderFromConfig(null)).toBeNull();
    const embedder = createEmbedderFromConfig({ provider: "fake", model: "embed-v2" });
    expect(embedder?.model).toBe("fake/embed-v2");
    expect((await embedder!.embed("car"))?.dimensions).toBe(64);
  });
});
