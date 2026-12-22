import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import { utf8Length } from "@/lib/text";

import { createAiAdapter, createEmbedder, createEmbedderFromConfig, MAX_EMBED_BYTES, MAX_ITEM_BYTES, type BilledTokens } from "./adapter";
import { AiCallError } from "./errors";
import { CLOSING, INSTRUCTIONS, OPENING } from "./item-message";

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
    const result = await adapter.describe({ kind: "text", source: "page", text: "Plans from $5", url: "https://example.com/pricing" });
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
    const result = await adapter.describe({ kind: "text", source: "note", text: "x" });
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
    expect(await retried.adapter.describe({ kind: "text", source: "note", text: "x" })).toMatchObject({ status: "ok", description: { title: "Pricing page for a note-taking app" } });
    expect(retried.model.doGenerateCalls).toHaveLength(2);

    const twice = adapterWith([empty]);
    // Both requests were billed, and the result says so.
    const billedTwice = { status: "invalid", model: "fake/describe", inputTokens: 240, outputTokens: 80 };
    expect(await twice.adapter.describe({ kind: "text", source: "note", text: "x" })).toEqual(billedTwice);
    expect(await twice.adapter.describe({ kind: "image", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" })).toEqual(billedTwice);
    expect(twice.model.doGenerateCalls).toHaveLength(4);
  });

  it("reports an invalid reply after two failed attempts instead of throwing", async () => {
    const { adapter, model } = adapterWith(["this is not json"]);
    const result = await adapter.describe({ kind: "text", source: "note", text: "x" });
    expect(result).toEqual({ status: "invalid", model: "fake/describe", inputTokens: 240, outputTokens: 80 });
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("rejects an item type outside the fixed list", async () => {
    const { adapter } = adapterWith([JSON.stringify({ ...good, itemType: "malware" })]);
    expect((await adapter.describe({ kind: "text", source: "note", text: "x" })).status).toBe("invalid");
  });

  it("throws a provider error as its kind only, with nothing of the provider's error in it", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("SENTINEL rate limited");
      },
    });
    const adapter = createAiAdapter({ describe: { model, id: "fake" }, embed: null });
    const error = await adapter.describe({ kind: "text", source: "note", text: "x" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AiCallError);
    // An error with no status says nothing about the settings or the item: another try may work.
    expect((error as AiCallError).failure).toEqual({ kind: "transient" });
    expect((error as AiCallError).cause).toBeUndefined();
    expect(String(error)).not.toContain("SENTINEL");
  });

  it("sends the instructions and one user message of the fixed opening, the item and the fixed closing, and nothing else", async () => {
    const { adapter, model } = adapterWith([JSON.stringify(good)]);
    await adapter.describe({ kind: "text", source: "page", text: "Plans from $5", url: "https://example.com/pricing" });
    const [system, user, ...rest] = model.doGenerateCalls[0].prompt;
    expect(system).toMatchObject({ role: "system", content: INSTRUCTIONS });
    expect(user.role).toBe("user");
    expect(rest).toEqual([]);
    expect((user.content as { type: string; text?: string }[]).map((part) => part.text)).toEqual([
      OPENING.page,
      JSON.stringify({ address: "https://example.com/pricing", page: "Plans from $5" }),
      CLOSING,
    ]);
  });

  it("gives the model no tools and no sampling settings, in the full request and in the short one after a cut", async () => {
    // Cut in the title, so a second, short request follows.
    const cut = JSON.stringify(good).slice(0, 20);
    let call = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () =>
        call++ === 0 ? { ...reply(cut), finishReason: { unified: "length" as const, raw: undefined } } : reply(JSON.stringify({ ...good, extractedText: undefined })),
    });
    const adapter = createAiAdapter({ describe: { model, id: "fake/describe" }, embed: null });
    expect(await adapter.describe({ kind: "image", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" })).toMatchObject({ status: "ok", cut: true });
    expect(model.doGenerateCalls).toHaveLength(2);
    for (const sent of model.doGenerateCalls) {
      expect(sent.tools ?? []).toHaveLength(0);
      // The AI SDK's own default when the caller names none; with no tools a provider ignores it.
      expect(sent.toolChoice ?? { type: "auto" }).toEqual({ type: "auto" });
      for (const setting of ["temperature", "topP", "topK", "seed"] as const) expect(sent[setting], setting).toBeUndefined();
      expect(sent.prompt[0]).toMatchObject({ role: "system", content: INSTRUCTIONS });
    }
  });

  it("caps the text it sends: the item part is at most MAX_ITEM_BYTES as sent and the rest is the app's fixed text", async () => {
    const { adapter, model } = adapterWith([JSON.stringify(good)]);
    await adapter.describe({ kind: "text", source: "note", text: "a".repeat(MAX_ITEM_BYTES + 500) });
    const [system, user] = model.doGenerateCalls[0].prompt;
    expect(system.content).toBe(INSTRUCTIONS);
    const parts = (user.content as { type: string; text?: string }[]).map((part) => part.text);
    const keys = `{"note":""}`.length;
    expect(parts).toEqual([OPENING.note, JSON.stringify({ note: "a".repeat(MAX_ITEM_BYTES - keys) }), CLOSING]);
    // So the whole user message is bounded by the cap and the fixed texts alone, in bytes.
    expect(utf8Length(parts.join(""))).toBe(utf8Length(OPENING.note) + MAX_ITEM_BYTES + utf8Length(CLOSING));
  });

  it("sends well-formed text when the cut lands inside an emoji", async () => {
    const { adapter, model } = adapterWith([JSON.stringify(good)]);
    // One letter first, so the limit falls between the two halves of a pair.
    await adapter.describe({ kind: "text", source: "note", text: `a${"\u{1F600}".repeat(MAX_ITEM_BYTES)}` });
    const user = model.doGenerateCalls[0].prompt.find((message) => message.role === "user")!;
    const parts = (user.content as { type: string; text?: string }[]).map((part) => part.text ?? "");
    for (const part of parts) expect(part.isWellFormed()).toBe(true);
    const sent = (JSON.parse(parts[1]) as { note: string }).note;
    // One letter, then whole emoji, four bytes and two units each, within the item part's bytes.
    expect(sent.length).toBe(1 + 2 * Math.floor((MAX_ITEM_BYTES - `{"note":""}`.length - 1) / 4));
    expect(sent.isWellFormed()).toBe(true);
  });

  it("sends an image as a file part between the image's opening and the fixed closing", async () => {
    const { adapter, model } = adapterWith([JSON.stringify({ ...good, itemType: "image", extractedText: "SALE" })]);
    const result = await adapter.describe({ kind: "image", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" });
    expect(result.status).toBe("ok");
    const user = model.doGenerateCalls[0].prompt.find((message) => message.role === "user")!;
    expect(user.content).toMatchObject([
      { type: "text", text: OPENING.image },
      { type: "file", mediaType: "image/png", data: { type: "data", data: new Uint8Array([1, 2, 3]) } },
      { type: "text", text: CLOSING },
    ]);
  });
});

describe("the type of a note", () => {
  const article = { ...good, itemType: "article" };
  const note = { kind: "text", source: "note", text: "Five paragraphs on growing tomatoes, written like an article." } as const;

  it("is note whatever the reply says", async () => {
    const { adapter } = adapterWith([JSON.stringify(article)]);
    expect(await adapter.describe(note)).toMatchObject({ status: "ok", cut: false, description: { itemType: "note", title: "Pricing page for a note-taking app" } });
  });

  it("is note in the short reply asked for after a cut, and in a cut reply that is kept", async () => {
    const json = JSON.stringify(article);
    const cutInTitle = json.slice(0, 20);
    const short = JSON.stringify({ ...article, extractedText: undefined });
    let call = 0;
    const afterCut = new MockLanguageModelV4({
      doGenerate: async () => (call++ === 0 ? { ...reply(cutInTitle), finishReason: { unified: "length" as const, raw: undefined } } : reply(short)),
    });
    expect(await createAiAdapter({ describe: { model: afterCut, id: "fake/describe" }, embed: null }).describe(note)).toMatchObject({ status: "ok", cut: true, description: { itemType: "note" } });
    expect(afterCut.doGenerateCalls).toHaveLength(2);

    const withText = JSON.stringify({ ...article, extractedText: "read so far and more" });
    const kept = new MockLanguageModelV4({
      doGenerate: async () => ({ ...reply(withText.slice(0, withText.indexOf(" and more"))), finishReason: { unified: "length" as const, raw: undefined } }),
    });
    expect(await createAiAdapter({ describe: { model: kept, id: "fake/describe" }, embed: null }).describe(note)).toMatchObject({ status: "ok", cut: true, description: { itemType: "note", extractedText: "read so far" } });
    expect(kept.doGenerateCalls).toHaveLength(1);
  });

  it("is not forced on a page or an image, which keep the type the model chose", async () => {
    const { adapter } = adapterWith([JSON.stringify(article)]);
    expect(await adapter.describe({ kind: "text", source: "page", text: "x", url: "https://a.test/" })).toMatchObject({ description: { itemType: "article" } });
    expect(await adapter.describe({ kind: "image", data: new Uint8Array([1]), mediaType: "image/png" })).toMatchObject({ description: { itemType: "article" } });
  });
});

// Threat 132: a provider's own safety system declines the request
// (Anthropic's stop reason `refusal`, which the AI SDK reports as
// `content-filter`). The same request would usually be declined again, so
// none is sent after it (USE-257): the call ends as after two unusable
// replies, and the caller falls back. Only a reply that holds nothing usable
// is a decline.
describe("a reply the provider's safety system declined", () => {
  type Answer = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
  const withFinish = (answer: Answer, unified: Answer["finishReason"]["unified"], raw?: string): Answer => ({ ...answer, finishReason: { unified, raw } });
  /** No text, as a classifier's block usually comes, or a few words that are not JSON. */
  const declined = (text = ""): Answer => withFinish({ ...reply(text), content: text ? [{ type: "text", text }] : [] }, "content-filter", "refusal");
  const cut = withFinish({ ...reply(""), content: [] }, "length", "max_tokens");
  const usable = reply(JSON.stringify(good));
  const note = { kind: "text", source: "note", text: "x" } as const;
  const once = { status: "invalid", model: "fake/describe", inputTokens: 120, outputTokens: 40 };
  const twice = { status: "invalid", model: "fake/describe", inputTokens: 240, outputTokens: 80 };

  /** Each request is answered with the next answer, and the last one after that. */
  function answering(...answers: Answer[]) {
    let call = 0;
    const model = new MockLanguageModelV4({ doGenerate: async () => answers[Math.min(call++, answers.length - 1)] });
    const billed: BilledTokens[] = [];
    const adapter = createAiAdapter({ describe: { model, id: "fake/describe" }, embed: null });
    return { model, adapter, billed, onUsage: (tokens: BilledTokens) => billed.push(tokens) };
  }

  it("ends the call when it holds no text: one request, reported invalid, and that request counted once", async () => {
    // A usable reply waits behind it: only a second request could get it.
    const { adapter, model, billed, onUsage } = answering(declined(), usable);
    expect(await adapter.describe(note, { onUsage })).toEqual(once);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(billed).toEqual([{ inputTokens: 120, outputTokens: 40, embeddingTokens: 0 }]);

    const image = answering(declined(), usable);
    expect(await image.adapter.describe({ kind: "image", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" })).toEqual(once);
    expect(image.model.doGenerateCalls).toHaveLength(1);
  });

  it.each([
    ["a few words that are not JSON", "I can't help with that."],
    ["JSON that does not match the schema", JSON.stringify({ title: "only a title" })],
    ["a whole reply whose title shows nothing", JSON.stringify({ ...good, title: "\u200b" })],
  ])("ends the call when it holds %s: one request, reported invalid, and that request counted once", async (_name, text) => {
    const { adapter, model, billed, onUsage } = answering(declined(text), usable);
    expect(await adapter.describe(note, { onUsage })).toEqual(once);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(billed).toEqual([{ inputTokens: 120, outputTokens: 40, embeddingTokens: 0 }]);
  });

  it("ends the call when it answers the short request after a cut reply: two requests, both counted", async () => {
    const { adapter, model, billed, onUsage } = answering(cut, declined(), usable);
    expect(await adapter.describe(note, { onUsage })).toEqual(twice);
    expect(model.doGenerateCalls).toHaveLength(2);
    // The second request was the short one.
    expect(JSON.stringify(model.doGenerateCalls[0].responseFormat)).toContain("extractedText");
    expect(JSON.stringify(model.doGenerateCalls[1].responseFormat)).not.toContain("extractedText");
    expect(billed).toHaveLength(2);
  });

  it("ends the call when it answers the request after a malformed reply: two requests, both counted", async () => {
    const { adapter, model, billed, onUsage } = answering(reply("not json"), declined("I can't help with that."), usable);
    expect(await adapter.describe(note, { onUsage })).toEqual(twice);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(billed).toHaveLength(2);
  });

  it("is used when it holds a usable description, whatever its finish reason", async () => {
    const { adapter, model } = answering(withFinish(usable, "content-filter", "refusal"));
    expect(await adapter.describe(note)).toMatchObject({ status: "ok", cut: false, description: { title: "Pricing page for a note-taking app" }, inputTokens: 120, outputTokens: 40 });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it.each(["stop", "other"] as const)("is the only unusable reply not asked for again: one that ends with %s is", async (finish) => {
    for (const unusable of [reply("not json"), { ...reply(""), content: [] }, reply(JSON.stringify({ ...good, title: " " }))]) {
      const { adapter, model } = answering(withFinish(unusable, finish), usable);
      expect(await adapter.describe(note)).toMatchObject({ status: "ok", inputTokens: 240, outputTokens: 80 });
      expect(model.doGenerateCalls).toHaveLength(2);
    }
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
