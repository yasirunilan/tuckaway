import { APICallError, RetryError } from "ai";
import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import { cpuTimed } from "../../../tests/cpu-time";
import { cutToBytes, utf8Length } from "@/lib/text";

import { createAiAdapter, createEmbedder, MAX_EMBED_BYTES, MAX_OUTPUT_TOKENS, SHORT_EMBED_BYTES, type BilledTokens } from "./adapter";
import {
  createFakeEmbeddingModel,
  createFakeLanguageModel,
  createFakeMeter,
  FAKE_DECLINE_WORDS,
  FAKE_EMBED_MAX_TOKENS,
  fakeBilled,
  fakeEmbedding,
  fakeTokenCount,
  type FakeDecline,
  type FakeEmbeddingOptions,
  type FakeLanguageOptions,
} from "./fake";
import type { DescribeInput } from "./item-message";
import { reasoningFor } from "./models";
import { sampleText, type SampleScript } from "./samples";

// What the first check with a live model found (USE-36), reproduced with the
// fake provider: replies cut at the output limit, hidden reasoning, invalid
// replies that are billed, and an embedding input over the model's limit.

const IMAGE = { kind: "image", data: new Uint8Array(4096), mediaType: "image/png" } as const;

/** About 4,500 made-up words: far more than fits into 4,000 output tokens. */
const DENSE_TEXT = sampleText("english", 26_000);

function fakeAdapter(language: FakeLanguageOptions = {}, embedding: FakeEmbeddingOptions = {}) {
  const meter = createFakeMeter();
  const adapter = createAiAdapter({
    describe: { model: createFakeLanguageModel({ ...language, meter }), id: "fake/describe-v1" },
    embed: { model: createFakeEmbeddingModel({ ...embedding, meter }), id: "fake/embed-v2" },
  });
  const billed: BilledTokens[] = [];
  const total = () =>
    billed.reduce((sum, tokens) => ({ input: sum.input + tokens.inputTokens, output: sum.output + tokens.outputTokens, embedding: sum.embedding + tokens.embeddingTokens }), {
      input: 0,
      output: 0,
      embedding: 0,
    });
  return { adapter, meter, onUsage: (tokens: BilledTokens) => billed.push(tokens), billed, total };
}

/** A scripted model: each call answers with the next reply. */
function scripted(replies: { text: string; finish?: "stop" | "length"; input?: number; output?: number; reasoning?: number }[] | (() => never)) {
  let call = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      if (typeof replies === "function") return replies();
      const reply = replies[Math.min(call++, replies.length - 1)];
      const output = reply.output ?? 40;
      return {
        content: reply.text ? [{ type: "text" as const, text: reply.text }] : [],
        finishReason: { unified: reply.finish ?? ("stop" as const), raw: undefined },
        usage: {
          inputTokens: { total: reply.input ?? 120, noCache: reply.input ?? 120, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: output, text: output - (reply.reasoning ?? 0), reasoning: reply.reasoning },
        },
        warnings: [],
      };
    },
  });
  return { model, adapter: createAiAdapter({ describe: { model, id: "test/describe" }, embed: null }) };
}

const whole = { title: "Minutes of the allotment committee", summary: "Notes from a meeting.", itemType: "document", tags: ["minutes", "allotment"], extractedText: "Item one. Item two." };
const json = JSON.stringify(whole);
/** The reply as far as the middle of the text it was reading out. */
const cutInText = json.slice(0, json.indexOf("Item two"));

describe("a describe reply that is cut at the output limit", () => {
  it("is what the fake model gives for an image full of text", async () => {
    const { adapter, meter } = fakeAdapter({ imageText: DENSE_TEXT });
    await adapter.describe(IMAGE);
    expect(meter.describe[0]).toMatchObject({ form: "full", finish: "length", maxOutputTokens: MAX_OUTPUT_TOKENS.image, outputTokens: MAX_OUTPUT_TOKENS.image });
  });

  it("keeps the title, summary and tags and as much of the text as was read, from one request", async () => {
    const { adapter, meter, onUsage, total } = fakeAdapter({ imageText: DENSE_TEXT });
    const result = await adapter.describe(IMAGE, { onUsage });
    expect(result).toMatchObject({ status: "ok", cut: true, description: { title: "old city hill palace water garden wall painting", itemType: "image" } });
    if (result.status !== "ok") return;
    expect(result.description.summary).not.toBe("");
    expect(result.description.tags.length).toBeGreaterThan(0);
    // The start of the text, most of what 4,000 tokens hold, and nothing invented.
    const read = result.description.extractedText;
    expect(read.length).toBeGreaterThan(14_000);
    expect(read.length).toBeLessThan(DENSE_TEXT.length);
    expect(DENSE_TEXT.startsWith(read)).toBe(true);
    // One request: the cut reply was not asked for again.
    expect(meter.describe).toHaveLength(1);
    expect(total()).toEqual(fakeBilled(meter));
    expect({ input: result.inputTokens, output: result.outputTokens }).toMatchObject({ input: meter.describe[0].inputTokens, output: 4000 });
  });

  it("uses a cut reply only when it stops inside the text read out of the item", async () => {
    const { adapter, model } = scripted([{ text: cutInText, finish: "length", output: 4000 }]);
    const result = await adapter.describe(IMAGE);
    expect(result).toEqual({ status: "ok", cut: true, model: "test/describe", inputTokens: 120, outputTokens: 4000, description: { ...whole, extractedText: "Item one. " } });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it.each([
    ["in the title", json.slice(0, json.indexOf("allotment committee"))],
    ["in the summary", json.slice(0, json.indexOf("meeting"))],
    ["in the tags", json.slice(0, json.indexOf('allotment"]'))],
    ["before the name of the last field is whole", json.slice(0, json.indexOf("extractedText") + 5)],
    ["before any text", ""],
    ["in a field that was not written last", `{"extractedText":"Item one.","itemType":"document","tags":["minutes"],"summary":"Notes.","title":"Minutes of the allot`],
    // A repeated key: the parsed object keeps the key in its first place with
    // the later, half value, so it looks like a reply that stopped in the text.
    ["in a title written again after the text", `${cutInText}","title":"Half of a ti`],
    ["in a summary written again after the text", `${cutInText}","summary":"Half a summ`],
    ["in tags written again after the text", `${cutInText}","tags":["gam`],
    ["in the text written a second time", `${cutInText}","extractedText":"Item one. Item`],
    ["after a key written twice before the text", cutInText.replace('"summary"', '"title":"An earlier title","summary"')],
    ["after a key written twice inside a nested value", cutInText.replace('"tags"', '"extra":{"a":1,"a":2},"tags"')],
    ["after the text, at a space", `${json.slice(0, -1)} `],
    ["after the text, at a comma", `${json.slice(0, -1)},`],
    ["after the text, in the name of another field", `${json.slice(0, -1)},"tit`],
  ])("does not use a reply cut %s, and asks once more without the long text", async (_where, text) => {
    const short = JSON.stringify({ title: whole.title, summary: whole.summary, itemType: whole.itemType, tags: whole.tags });
    const { adapter, model } = scripted([{ text, finish: "length", output: 4000 }, { text: short, output: 60 }]);
    const billed: BilledTokens[] = [];
    const result = await adapter.describe(IMAGE, { onUsage: (tokens) => billed.push(tokens) });
    expect(result).toEqual({ status: "ok", cut: true, model: "test/describe", inputTokens: 240, outputTokens: 4060, description: { ...whole, extractedText: "" } });
    expect(billed).toEqual([
      { inputTokens: 120, outputTokens: 4000, embeddingTokens: 0 },
      { inputTokens: 120, outputTokens: 60, embeddingTokens: 0 },
    ]);

    // The second request is not the first one again: it does not ask for the text.
    expect(model.doGenerateCalls).toHaveLength(2);
    const asked = model.doGenerateCalls.map((call) => Object.keys((call.responseFormat as { schema: { properties: object } }).schema.properties));
    expect(asked[0]).toEqual(["title", "summary", "itemType", "tags", "extractedText"]);
    expect(asked[1]).toEqual(["title", "summary", "itemType", "tags"]);
    expect(JSON.stringify(model.doGenerateCalls[1].responseFormat)).not.toBe(JSON.stringify(model.doGenerateCalls[0].responseFormat));
  });

  it.each([
    ["inside the text, after spaces and escapes", `${json.slice(0, json.indexOf("Item one"))}Item one.\\n\\"Item`.replace(/":/g, '" : '), 'Item one.\n"Item'],
    ["right after the text is closed", json.slice(0, -1), whole.extractedText],
    ["inside an escape in the text", `${cutInText}\\`, "Item one. "],
  ])("still uses a reply cut %s, from one request", async (_where, text, read) => {
    const { adapter, model } = scripted([{ text, finish: "length", output: 4000 }]);
    expect(await adapter.describe(IMAGE)).toMatchObject({ status: "ok", cut: true, description: { ...whole, extractedText: read } });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("puts a cut reply through the same schema and cleaning as a whole one", async () => {
    // Untrusted like any reply: a type outside the list is refused, cut or not.
    const hostile = cutInText.replace('"document"', '"malware"');
    const refused = scripted([{ text: hostile, finish: "length" }, { text: hostile, finish: "length" }]);
    expect(await refused.adapter.describe(IMAGE)).toMatchObject({ status: "invalid" });

    const untidy = JSON.stringify({ ...whole, title: "  A title\u0000 ", tags: ["Minutes", "minutes", "  two  words "], extractedText: "kept\u0000 text and more" });
    const cleaned = scripted([{ text: untidy.slice(0, untidy.indexOf(" and more")), finish: "length" }]);
    expect(await cleaned.adapter.describe(IMAGE)).toMatchObject({ status: "ok", description: { title: "A title", tags: ["minutes", "two words"], extractedText: "kept text" } });
  });

  it("treats a title that shows nothing as no reply, also in a cut one", async () => {
    const blank = cutInText.replace(whole.title, "​");
    const { adapter, model } = scripted([{ text: blank, finish: "length" }, { text: json }]);
    expect(await adapter.describe(IMAGE)).toMatchObject({ status: "ok", cut: false, description: { title: whole.title } });
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("drops half of a character left at the very end of the text", async () => {
    const pair = JSON.stringify({ ...whole, extractedText: "smile " }).replace('smile "', 'smile \\ud83d\\ude00"');
    const { adapter } = scripted([{ text: pair.slice(0, pair.indexOf("\\ude00")), finish: "length" }]);
    const result = await adapter.describe(IMAGE);
    expect(result).toMatchObject({ status: "ok", description: { extractedText: "smile " } });
  });

  it("gives up after two requests, and reports what both cost", async () => {
    const { adapter, model } = scripted([{ text: "", finish: "length", output: 4000 }]);
    expect(await adapter.describe(IMAGE)).toEqual({ status: "invalid", model: "test/describe", inputTokens: 240, outputTokens: 8000 });
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("asks for a malformed reply once more as it was, since that one was not cut", async () => {
    const { adapter, model } = scripted([{ text: "not json" }, { text: json }]);
    expect(await adapter.describe(IMAGE)).toMatchObject({ status: "ok", cut: false, inputTokens: 240, outputTokens: 80 });
    expect(JSON.stringify(model.doGenerateCalls[1].responseFormat)).toBe(JSON.stringify(model.doGenerateCalls[0].responseFormat));
  });

  it("handles a cut reply for page text the same way", async () => {
    const { adapter, model } = scripted([{ text: json.slice(0, 30), finish: "length", output: 1000 }, { text: JSON.stringify({ ...whole, extractedText: undefined }) }]);
    expect(await adapter.describe({ kind: "text", source: "page", text: "some page", url: "https://example.com/page" })).toMatchObject({ status: "ok", cut: true, description: { title: whole.title, extractedText: "" } });
    expect(model.doGenerateCalls.map((call) => call.maxOutputTokens)).toEqual([MAX_OUTPUT_TOKENS.text, MAX_OUTPUT_TOKENS.text]);
  });
});

describe("a cut reply built to make the check on it throw or run slowly", () => {
  const before = '{"title":"Minutes of the allotment committee","summary":"Notes from a meeting.","itemType":"document","tags":["minutes"],';
  const short = JSON.stringify({ title: whole.title, summary: whole.summary, itemType: whole.itemType, tags: whole.tags });
  const shapes: [string, (levels: number) => string][] = [
    ["arrays in the tags", (n) => `${before.slice(0, before.indexOf('"tags":') + 7)}${"[".repeat(n)}`],
    ["objects before the text", (n) => `${before}"extra":${'{"a":'.repeat(n)}`],
    ["arrays and objects mixed before the text", (n) => `${before}"extra":${'[{"a":'.repeat(n / 2)}`],
    ["arrays where the text should be", (n) => `${before}"extractedText":${"[".repeat(n)}`],
    ["objects where the text should be", (n) => `${before}"extractedText":${'{"a":'.repeat(n)}`],
    ["closed arrays followed by the text", (n) => `${before}"extra":${"[".repeat(n)}${"]".repeat(n)},"extractedText":"Item one. `],
  ];
  const cases = [20_000, 100_000].flatMap((levels) => shapes.map(([shape, build]) => [`${levels.toLocaleString("en")} levels of ${shape}`, build(levels)] as const));

  // "Quick" is this thread's CPU time, which a busy machine does not stretch
  // as it does the wall clock (USE-158).
  it.each(cases)("is not used, does not throw and is quick for %s", async (_name, text) => {
    const { adapter, model } = scripted([{ text, finish: "length", output: 4000 }, { text: short, output: 60 }]);
    const [result, ms] = await cpuTimed(() => adapter.describe(IMAGE));
    expect(ms).toBeLessThan(1000);
    expect(result).toEqual({ status: "ok", cut: true, model: "test/describe", inputTokens: 240, outputTokens: 4060, description: { ...whole, extractedText: "" } });
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("is quick for a long, flat list of numbers before the text", async () => {
    const text = `${before}"extra":[${"1,".repeat(200_000)}1],"extractedText":"Item one. `;
    const { adapter, model } = scripted([{ text, finish: "length", output: 4000 }]);
    const [result, ms] = await cpuTimed(() => adapter.describe(IMAGE));
    expect(result).toMatchObject({ status: "ok", cut: true, description: { extractedText: "Item one. " } });
    expect(ms).toBeLessThan(1000);
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("still uses a reply with a little nesting before the text", async () => {
    const { adapter, model } = scripted([{ text: `${before}"extra":[[{"a":[1,{"b":null}]}]],"extractedText":"Item one. `, finish: "length" }]);
    expect(await adapter.describe(IMAGE)).toMatchObject({ status: "ok", cut: true, description: { tags: ["minutes"], extractedText: "Item one. " } });
    expect(model.doGenerateCalls).toHaveLength(1);
  });
});

describe("hidden reasoning", () => {
  it("is switched off for the describe call, in the AI SDK's provider-neutral way", async () => {
    const { adapter, model } = scripted([{ text: json }]);
    await adapter.describe(IMAGE);
    expect(model.doGenerateCalls[0].reasoning).toBe("none");
    // Nothing provider-specific is sent with it.
    expect(model.doGenerateCalls[0].providerOptions ?? {}).toEqual({});
  });

  it("is left at the provider's default only for an openai-compatible endpoint", async () => {
    for (const provider of ["anthropic", "openai", "google", "gateway", "fake"] as const) expect(reasoningFor({ provider, model: "m" })).toBe("none");
    expect(reasoningFor({ provider: "openai-compatible", model: "m", baseUrl: "http://localhost:11434/v1" })).toBe("provider-default");

    const model = new MockLanguageModelV4({ doGenerate: async () => ({ content: [{ type: "text" as const, text: json }], finishReason: { unified: "stop" as const, raw: undefined }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }, warnings: [] }) });
    await createAiAdapter({ describe: { model, id: "local/model", reasoning: "provider-default" }, embed: null }).describe(IMAGE);
    expect(model.doGenerateCalls[0].reasoning).toBe("provider-default");
  });

  it("would eat the output limit of a model that reasons by default: asked for none, the reply is whole", async () => {
    // 3,900 of the 4,000 tokens would go on reasoning. With none, the text fits.
    const text = sampleText("english", 2000);
    const { adapter, meter } = fakeAdapter({ imageText: text, reasoningTokens: 3900 });
    const result = await adapter.describe(IMAGE);
    expect(result).toMatchObject({ status: "ok", cut: false, description: { extractedText: text } });
    expect(meter.describe).toEqual([expect.objectContaining({ finish: "stop", reasoningTokens: 0 })]);
  });

  it("is counted as output when a model reasons all the same, and the item still gets a real title", async () => {
    // A model that cannot switch reasoning off: 3,900 tokens of it on every
    // call, which leaves 100 for the reply.
    const text = sampleText("english", 2000);
    const { adapter, meter, onUsage, total } = fakeAdapter({ imageText: text, minReasoningTokens: 3900 });
    const result = await adapter.describe(IMAGE, { onUsage });
    expect(result).toMatchObject({ status: "ok", cut: true, description: { title: "old city hill palace water garden wall painting" } });
    if (result.status !== "ok") return;
    expect(result.description.summary).not.toBe("");
    expect(result.description.extractedText.length).toBeLessThan(400);
    expect(text.startsWith(result.description.extractedText)).toBe(true);
    // The reasoning is in the numbers: it was billed.
    expect(meter.describe).toEqual([expect.objectContaining({ form: "full", finish: "length", reasoningTokens: 3900, outputTokens: 4000 })]);
    expect(total()).toEqual(fakeBilled(meter));
    expect(result.outputTokens).toBe(4000);
  });

  it("ends without a description, and with every token counted, when reasoning leaves no room at all", async () => {
    const { adapter, meter, onUsage, total } = fakeAdapter({ minReasoningTokens: 5000 });
    expect(await adapter.describe(IMAGE, { onUsage })).toMatchObject({ status: "invalid", outputTokens: 8000 });
    expect(meter.describe).toHaveLength(2);
    expect(total()).toEqual(fakeBilled(meter));
  });
});

describe("every billed describe token", () => {
  it("is reported for an invalid reply, by the fake model and by the adapter", async () => {
    const { adapter, meter, onUsage, total, billed } = fakeAdapter({ invalidReplies: 1 });
    const result = await adapter.describe({ kind: "text", source: "note", text: "a note about the garden" }, { onUsage });
    expect(result).toMatchObject({ status: "ok", cut: false });
    expect(meter.describe).toHaveLength(2);
    expect(meter.describe[0].outputTokens).toBeGreaterThan(0);
    expect(billed).toHaveLength(2);
    expect(total()).toEqual(fakeBilled(meter));
    expect(result).toMatchObject({ inputTokens: fakeBilled(meter).input, outputTokens: fakeBilled(meter).output });
  });

  it("is reported for two invalid replies in a row", async () => {
    const { adapter, meter, onUsage, total } = fakeAdapter({ invalidReplies: 2 });
    expect(await adapter.describe({ kind: "text", source: "note", text: "a note" }, { onUsage })).toMatchObject({ status: "invalid" });
    expect(fakeBilled(meter).output).toBeGreaterThan(0);
    expect(total()).toEqual(fakeBilled(meter));
  });

  it("is reported before a later request of the same call fails", async () => {
    let call = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (call++ > 0) throw new Error("provider is down");
        return {
          content: [{ type: "text" as const, text: "not json" }],
          finishReason: { unified: "stop" as const, raw: undefined },
          usage: { inputTokens: { total: 70, noCache: 70, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 9, text: 9, reasoning: undefined } },
          warnings: [],
        };
      },
    });
    const billed: BilledTokens[] = [];
    const adapter = createAiAdapter({ describe: { model, id: "test/describe" }, embed: null });
    await expect(adapter.describe({ kind: "text", source: "note", text: "x" }, { onUsage: (tokens) => billed.push(tokens) })).rejects.toMatchObject({ failure: { kind: "transient" } });
    expect(billed).toEqual([{ inputTokens: 70, outputTokens: 9, embeddingTokens: 0 }]);
  });

  // Threat 132 and USE-257: the declined request is the only one, and it is
  // counted, whichever shape the decline comes in.
  it.each<[string, FakeDecline, DescribeInput]>([
    ["a note", "silent", { kind: "text", source: "note", text: "a note about the garden" }],
    ["a note", "words", { kind: "text", source: "note", text: "a note about the garden" }],
    ["a page", "silent", { kind: "text", source: "page", text: "a page about the garden", url: "https://example.com/garden" }],
    ["a page", "words", { kind: "text", source: "page", text: "a page about the garden", url: "https://example.com/garden" }],
    ["an image", "silent", IMAGE],
    ["an image", "words", IMAGE],
  ])("is reported for a request the provider's safety system declined, the only one sent (%s, %s)", async (_name, decline, input) => {
    const { adapter, meter, onUsage, total, billed } = fakeAdapter({ declines: [decline] });
    expect(await adapter.describe(input, { onUsage })).toEqual({ status: "invalid", model: "fake/describe-v1", inputTokens: fakeBilled(meter).input, outputTokens: fakeBilled(meter).output });
    expect(meter.describe.map((call) => call.finish)).toEqual(["content-filter"]);
    expect(billed).toHaveLength(1);
    expect(total()).toEqual(fakeBilled(meter));
    expect(fakeBilled(meter).input).toBeGreaterThan(0);
    expect(fakeBilled(meter).output).toBe(decline === "words" ? fakeTokenCount(FAKE_DECLINE_WORDS) : 0);
  });

  it("is reported once: a reply that is used is not counted a second time", async () => {
    const { adapter, meter, onUsage, billed, total } = fakeAdapter();
    await adapter.describe({ kind: "text", source: "note", text: "a note" }, { onUsage });
    await adapter.embed("a note", { onUsage });
    expect(billed).toHaveLength(2);
    expect(total()).toEqual(fakeBilled(meter));
  });

  it("never reports a number that is not a count", async () => {
    const { adapter } = scripted([{ text: json, input: Number.NaN, output: -5 }]);
    const billed: BilledTokens[] = [];
    expect(await adapter.describe(IMAGE, { onUsage: (tokens) => billed.push(tokens) })).toMatchObject({ inputTokens: 0, outputTokens: 0 });
    expect(billed).toEqual([{ inputTokens: 0, outputTokens: 0, embeddingTokens: 0 }]);
  });
});

describe("the fake token count", () => {
  it("is about four characters to a token for English and a token a byte for other scripts", () => {
    expect(fakeTokenCount("a".repeat(8000))).toBe(2000);
    // What the live check saw: 8,000 Sinhala characters do not fit 8,192 tokens.
    expect(fakeTokenCount(sampleText("sinhala", 8000))).toBeGreaterThan(FAKE_EMBED_MAX_TOKENS);
    expect(fakeTokenCount("ක")).toBe(3);
    expect(fakeTokenCount("م")).toBe(2);
    expect(fakeTokenCount("\u{1F600}")).toBe(4);
  });

  it("never counts more than one token for a byte", () => {
    for (const script of ["sinhala", "japanese", "arabic", "english"] as const) {
      const text = sampleText(script, 3000);
      expect(fakeTokenCount(text)).toBeLessThanOrEqual(utf8Length(text));
    }
  });
});

describe("the embed input", () => {
  const SCRIPTS: [SampleScript, number][] = [
    ["sinhala", 3],
    ["japanese", 3],
    ["arabic", 2],
    ["english", 1],
  ];

  it("is refused by the fake model above its token limit, with nothing billed", async () => {
    const meter = createFakeMeter();
    const model = createFakeEmbeddingModel({ meter }) as unknown as { doEmbed: (o: unknown) => Promise<unknown> };
    // What was sent before USE-36: the first 8,000 characters.
    const before = sampleText("sinhala", 8000);
    const refusal = await model.doEmbed({ values: [before] }).catch((error: unknown) => error);
    expect(APICallError.isInstance(refusal)).toBe(true);
    expect(refusal).toMatchObject({ statusCode: 400, isRetryable: false });
    // The error says nothing of the input.
    expect(JSON.stringify(refusal)).not.toContain(before.slice(0, 5));
    expect(meter.embed).toEqual([{ bytes: utf8Length(before), tokens: fakeTokenCount(before), refused: true }]);
    expect(meter.embed[0].tokens).toBeGreaterThan(2 * FAKE_EMBED_MAX_TOKENS);
    expect(fakeBilled(meter).embedding).toBe(0);
    // The same number of English characters is far inside the limit.
    await expect(model.doEmbed({ values: [sampleText("english", 8000)] })).resolves.toBeDefined();
  });

  it.each(SCRIPTS)("fits the limit in one request for a long text in %s", async (script, bytesPerCharacter) => {
    const { adapter, meter, onUsage, total } = fakeAdapter();
    const text = sampleText(script, 60_000);
    const result = await adapter.embed(text, { onUsage });
    expect(result).toMatchObject({ model: "fake/embed-v2", dimensions: 64 });
    expect(meter.embed).toHaveLength(1);
    expect(meter.embed[0].refused).toBe(false);
    expect(meter.embed[0].bytes).toBeLessThanOrEqual(MAX_EMBED_BYTES);
    expect(meter.embed[0].bytes).toBeGreaterThan(MAX_EMBED_BYTES - 8);
    expect(meter.embed[0].tokens).toBeLessThanOrEqual(FAKE_EMBED_MAX_TOKENS);
    // The start of the text, cut between characters: about 8,000 for English, a third of that at three bytes each.
    expect(result!.embedding).toEqual(fakeEmbedding(cutToBytes(text, MAX_EMBED_BYTES)));
    expect(Math.round(meter.embed[0].bytes / bytesPerCharacter / 100)).toBe(Math.round(MAX_EMBED_BYTES / bytesPerCharacter / 100));
    expect(total()).toEqual(fakeBilled(meter));
    expect(result!.tokens).toBe(fakeBilled(meter).embedding);
  });

  it.each(SCRIPTS)("is sent once more, much shorter, when a model with a smaller limit refuses a text in %s", async (script) => {
    // A model that takes 2,048 tokens, as some do.
    const { adapter, meter, onUsage, total } = fakeAdapter({}, { maxInputTokens: 2048 });
    const text = sampleText(script, 60_000);
    const result = await adapter.embed(text, { onUsage });
    if (script === "english") {
      // 8,000 English characters are 2,000 tokens: no refusal at all.
      expect(meter.embed.map((call) => call.refused)).toEqual([false]);
      return;
    }
    expect(meter.embed.map((call) => call.refused)).toEqual([true, false]);
    expect(meter.embed[1].bytes).toBeLessThanOrEqual(SHORT_EMBED_BYTES);
    expect(result!.embedding).toEqual(fakeEmbedding(cutToBytes(text, SHORT_EMBED_BYTES)));
    // Only the request that was answered is billed and counted.
    expect(result!.tokens).toBe(meter.embed[1].tokens);
    expect(total()).toEqual(fakeBilled(meter));
  });

  it("is given up on after the second refusal: two requests, an error, nothing billed", async () => {
    const { adapter, meter, onUsage, billed } = fakeAdapter({}, { maxInputTokens: 100 });
    await expect(adapter.embed(sampleText("sinhala", 60_000), { onUsage })).rejects.toThrow();
    expect(meter.embed.map((call) => call.refused)).toEqual([true, true]);
    expect(billed).toEqual([]);
  });

  it("is not sent again when it was already short", async () => {
    const { adapter, meter } = fakeAdapter({}, { maxInputTokens: 10 });
    const text = sampleText("sinhala", SHORT_EMBED_BYTES / 3);
    await expect(adapter.embed(text)).rejects.toThrow();
    expect(meter.embed).toHaveLength(1);
  });

  it.each([
    ["a wrong key", 401],
    ["an unknown model", 404],
    ["a busy provider", 429],
    ["a provider that failed", 500],
  ])("is not sent shorter for %s", async (_name, statusCode) => {
    const model = new MockEmbeddingModelV4({
      doEmbed: async () => {
        throw new APICallError({ message: "no", url: "test://embed", requestBodyValues: {}, statusCode, isRetryable: false });
      },
    });
    await expect(createEmbedder({ model, id: "test/embed" }).embed(sampleText("sinhala", 9000))).rejects.toThrow();
    expect(model.doEmbedCalls).toHaveLength(1);
  });

  it.each([400, 413, 422])("is sent shorter for a refusal with status %i, from any kind of error that carries one", async (statusCode) => {
    let calls = 0;
    const model = new MockEmbeddingModelV4({
      doEmbed: async () => {
        // A gateway's errors are not the SDK's own class; they carry a status all the same.
        if (calls++ === 0) throw Object.assign(new Error("input too long"), { statusCode });
        return { embeddings: [[1]], usage: { tokens: 5 }, warnings: [] };
      },
    });
    expect(await createEmbedder({ model, id: "test/embed" }).embed(sampleText("sinhala", 9000), { maxRetries: 0 })).toMatchObject({ tokens: 5 });
    expect(model.doEmbedCalls).toHaveLength(2);
    expect(utf8Length(model.doEmbedCalls[1].values[0])).toBeLessThanOrEqual(SHORT_EMBED_BYTES);
  });

  it("reads the status out of the error the SDK throws after its own retries", async () => {
    let calls = 0;
    const model = new MockEmbeddingModelV4({
      doEmbed: async () => {
        if (calls++ === 0) {
          throw new RetryError({ message: "gave up", reason: "maxRetriesExceeded", errors: [Object.assign(new Error("too long"), { statusCode: 413 })] });
        }
        return { embeddings: [[1]], usage: { tokens: 5 }, warnings: [] };
      },
    });
    expect(await createEmbedder({ model, id: "test/embed" }).embed(sampleText("arabic", 9000), { maxRetries: 0 })).not.toBeNull();
    expect(calls).toBe(2);
  });

  it("is not sent again once the caller has stopped waiting", async () => {
    const stop = new AbortController();
    const model = new MockEmbeddingModelV4({
      doEmbed: async () => {
        stop.abort();
        throw Object.assign(new Error("input too long"), { statusCode: 400 });
      },
    });
    await expect(createEmbedder({ model, id: "test/embed" }).embed(sampleText("sinhala", 9000), { signal: stop.signal, maxRetries: 0 })).rejects.toThrow();
    expect(model.doEmbedCalls).toHaveLength(1);
  });
});

// Search embeds the query a person typed: at most 200 characters (USE-20).
describe("a search query", () => {
  it.each([
    ["sinhala", sampleText("sinhala", 200)],
    ["japanese", sampleText("japanese", 200)],
    ["arabic", sampleText("arabic", 200)],
    ["200 characters of four bytes each", "\u{1F600}".repeat(200)],
  ])("of the greatest length in %s is embedded whole, in one request, far inside the limit", async (_name, query) => {
    const { adapter, meter } = fakeAdapter();
    expect(await adapter.embed(query, { maxRetries: 0 })).not.toBeNull();
    expect(meter.embed).toEqual([{ bytes: utf8Length(query), tokens: fakeTokenCount(query), refused: false }]);
    // At most 800 bytes: under the cap, under the short cap, and a tenth of the token limit.
    expect(meter.embed[0].bytes).toBeLessThanOrEqual(800);
    expect(meter.embed[0].bytes).toBeLessThan(SHORT_EMBED_BYTES);
    expect(meter.embed[0].tokens).toBeLessThan(FAKE_EMBED_MAX_TOKENS / 10);
  });

  it("is never sent a second time, whatever the provider answers: there is nothing shorter to send", async () => {
    const { adapter, meter } = fakeAdapter({}, { maxInputTokens: 1 });
    await expect(adapter.embed("\u{1F600}".repeat(200), { maxRetries: 0 })).rejects.toThrow();
    expect(meter.embed).toHaveLength(1);
  });
});
