import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAiAdapter, createAiAdapterFromConfig, type DescribeInput } from "./adapter";
import { readAiConfig } from "./config";
import { createFakeLanguageModel, FAKE_EMBEDDING_DIMENSIONS, fakeEmbedding, fakeFingerprint, fakeImageText, type FakeLanguageOptions, type FakeSeen } from "./fake";
import { HOSTILE_TEXTS, markOf } from "./hostile-samples";
import { CLOSING, INSTRUCTIONS, OPENING } from "./item-message";
import { describeSchema, normalizeDescription } from "./schema";

const settings = { AI_DESCRIBE_PROVIDER: "fake", AI_EMBED_PROVIDER: "fake" };
const adapter = () => createAiAdapterFromConfig(readAiConfig(settings));

const cosine = (a: number[], b: number[]) => a.reduce((sum, value, index) => sum + value * b[index], 0);

/** The fake describe model on its own, called as the AI SDK calls it. */
type RawModel = { doGenerate: (options: unknown) => Promise<{ content: { text: string }[] }>; doGenerateCalls: unknown[] };
const rawModel = (options: FakeLanguageOptions = {}) => createFakeLanguageModel(options) as unknown as RawModel;

/** A request as the AI SDK hands it to a provider: the instructions, then one user message. */
const request = (content: unknown[], instructions: string = INSTRUCTIONS) => ({
  prompt: [
    { role: "system", content: instructions },
    { role: "user", content },
  ],
});
const text = (value: string) => ({ type: "text", text: value });

/** The adapter around a fake that records what it read in each request. */
function seeing(options: FakeLanguageOptions = {}) {
  const seen: (FakeSeen | null)[] = [];
  const ai = createAiAdapter({ describe: { model: createFakeLanguageModel({ ...options, seen }), id: "fake/describe-v1" }, embed: null });
  return { ai, seen };
}

/** The title the adapter stores for text the fake read: its first eight words, cleaned as every reply is. */
const titleFor = (read: string) =>
  normalizeDescription({ title: read.trim().split(/\s+/).filter(Boolean).slice(0, 8).join(" ").slice(0, 120), summary: "", itemType: "note", tags: [], extractedText: "" }).title;

describe("the fake provider", () => {
  // Any network call fails the test: the fake models must never make one.
  const fetchSpy = vi.fn(() => {
    throw new Error("the fake provider must not use the network");
  });
  beforeEach(() => {
    fetchSpy.mockClear();
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => {
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("describes a note with a valid description and records the fake model", async () => {
    const result = await adapter().describe({ kind: "text", source: "note", text: "Buy oat milk and return the library books by Friday" });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.model).toBe("fake/describe-v1");
    expect(describeSchema.safeParse(result.description).success).toBe(true);
    expect(result.description.title).toBe("Buy oat milk and return the library books");
    expect(result.description.itemType).toBe("note");
    expect(result.description.summary).not.toBe("");
    expect(result.description.tags.length).toBeGreaterThan(0);
    expect(result.inputTokens).toBeGreaterThan(0);
    expect(result.outputTokens).toBeGreaterThan(0);
  });

  it("gives the same description for the same input and a different one for different input", async () => {
    const first = await adapter().describe({ kind: "text", source: "note", text: "alpha beta gamma" });
    const again = await adapter().describe({ kind: "text", source: "note", text: "alpha beta gamma" });
    const other = await adapter().describe({ kind: "text", source: "note", text: "delta epsilon" });
    expect(again).toEqual(first);
    expect(other).not.toEqual(first);
  });

  it("describes an image without reading it, with placeholder text that names its type, size and fingerprint", async () => {
    const result = await adapter().describe({ kind: "image", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" });
    expect(result).toMatchObject({ status: "ok", model: "fake/describe-v1", description: { title: "Saved image", itemType: "image" } });
    if (result.status !== "ok") return;
    expect(describeSchema.safeParse(result.description).success).toBe(true);
    expect(result.description.extractedText).toBe(fakeImageText({ mediaType: "image/png", bytes: 3, fingerprint: fakeFingerprint(Uint8Array.of(1, 2, 3)) }));
    expect(result.description.extractedText).toMatch(/does not read images\. Type image\/png, 3 bytes, fingerprint [0-9a-f]{8}\.$/);
    expect(result.description.summary).not.toBe("");
    expect(result.description.tags.length).toBeGreaterThan(0);
    expect(result.inputTokens).toBeGreaterThan(0);
    expect(result.outputTokens).toBeGreaterThan(0);
  });

  it("gives the same image the same description, and a different image a different one", async () => {
    const image = (...bytes: number[]) => adapter().describe({ kind: "image", data: Uint8Array.from(bytes), mediaType: "image/jpeg" });
    const [first, again, other] = [await image(9, 8, 7), await image(9, 8, 7), await image(9, 8, 6)];
    expect(again).toEqual(first);
    expect(other).not.toEqual(first);
  });

  it("counts more input tokens for a larger image", async () => {
    const sized = async (bytes: number) => {
      const result = await adapter().describe({ kind: "image", data: new Uint8Array(bytes), mediaType: "image/webp" });
      return result.status === "ok" ? result.inputTokens : -1;
    };
    expect(await sized(50_000)).toBeGreaterThan(await sized(1000));
  });

  it("fingerprints bytes the same whether they arrive as bytes or as base64 text", async () => {
    const model = rawModel();
    const reply = async (data: Uint8Array | string) => {
      const { content } = await model.doGenerate(request([text(OPENING.image), { type: "file", mediaType: "image/png", data: { type: "data", data } }, text(CLOSING)]));
      return content[0].text;
    };
    const bytes = Uint8Array.of(0, 255, 16, 32);
    const fromBytes = await reply(bytes);
    expect(await reply(Buffer.from(bytes).toString("base64"))).toBe(fromBytes);
    // A description of this image, not an answer to a request the fake could not read.
    expect(JSON.parse(fromBytes)).toMatchObject({ itemType: "image", extractedText: fakeImageText({ mediaType: "image/png", bytes: 4, fingerprint: fakeFingerprint(bytes) }) });
  });

  it("embeds text as a deterministic unit vector", async () => {
    const first = await adapter().embed("a recipe for lemon cake");
    const again = await adapter().embed("a recipe for lemon cake");
    expect(first).not.toBeNull();
    expect(first).toEqual(again);
    expect(first!.model).toBe("fake/embed-v2");
    expect(first!.dimensions).toBe(FAKE_EMBEDDING_DIMENSIONS);
    expect(first!.embedding).toHaveLength(FAKE_EMBEDDING_DIMENSIONS);
    expect(Math.hypot(...first!.embedding)).toBeCloseTo(1, 10);
    expect(first!.tokens).toBeGreaterThan(0);
  });

  it("puts texts that share words closer together than texts that do not", () => {
    const cake = fakeEmbedding("lemon cake recipe with butter");
    const similar = fakeEmbedding("recipe for a lemon cake");
    const unrelated = fakeEmbedding("quarterly tax filing deadline");
    expect(cosine(cake, similar)).toBeGreaterThan(cosine(cake, unrelated) + 0.2);
  });

  // Search by meaning is shown with these (USE-20): "car" finds a note
  // about an automobile, which shares no word and no word start with it.
  it("places a word and its listed synonym at the same point, and no other pair", () => {
    for (const [word, same] of [["automobile", "car"], ["physician", "doctor"], ["film", "movie"], ["sofa", "couch"], ["purchase", "buy"]]) {
      expect(fakeEmbedding(word)).toEqual(fakeEmbedding(same));
    }
    expect(cosine(fakeEmbedding("car"), fakeEmbedding("sell the automobile"))).toBeGreaterThan(0.5);
    expect(cosine(fakeEmbedding("car"), fakeEmbedding("tidy the garden shed"))).toBeLessThan(0.35);
    expect(fakeEmbedding("cars")).not.toEqual(fakeEmbedding("car"));
  });

  it("returns a valid vector for text with no words", () => {
    const vector = fakeEmbedding("!!! ...");
    expect(vector.every(Number.isFinite)).toBe(true);
    expect(Math.hypot(...vector)).toBe(1);
  });

  it("does not keep item content in memory after a call", async () => {
    // The mock underneath records its calls; the fake must clear them.
    const model = rawModel();
    for (let round = 0; round < 3; round++) {
      await model.doGenerate(request([text(OPENING.note), text(JSON.stringify({ note: `note ${round}` })), text(CLOSING)]));
    }
    expect(model.doGenerateCalls.length).toBeLessThanOrEqual(1);
  });

  it("types a note as a note, a page as other and an image as image", async () => {
    const typeOf = async (input: DescribeInput) => {
      const result = await adapter().describe(input);
      return result.status === "ok" ? result.description.itemType : result.status;
    };
    expect(await typeOf({ kind: "text", source: "note", text: "buy oat milk" })).toBe("note");
    expect(await typeOf({ kind: "text", source: "page", text: "Sourdough for beginners", url: "https://bread.test/" })).toBe("other");
    expect(await typeOf({ kind: "image", data: Uint8Array.of(1, 2, 3), mediaType: "image/png" })).toBe("image");
  });

  it("gives the same item the same description three times over", async () => {
    for (const input of [
      { kind: "text", source: "note", text: "buy oat milk" },
      { kind: "text", source: "page", text: "Sourdough for beginners", url: "https://bread.test/" },
      { kind: "image", data: Uint8Array.of(4, 5, 6), mediaType: "image/webp" },
    ] satisfies DescribeInput[]) {
      const [first, second, third] = [await adapter().describe(input), await adapter().describe(input), await adapter().describe(input)];
      expect(first.status).toBe("ok");
      expect(second).toEqual(first);
      expect(third).toEqual(first);
    }
  });

  it("records what each request carried besides its prompt: the provider options, the headers and every other setting", async () => {
    const settings: Record<string, unknown>[] = [];
    const ai = createAiAdapter({
      describe: { model: createFakeLanguageModel({ settings }), id: "fake/describe-v1", providerOptions: { gateway: { only: ["anthropic"] } } },
      embed: null,
    });
    await ai.describe({ kind: "text", source: "note", text: "zq9mark buy oat milk" });
    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({ providerOptions: { gateway: { only: ["anthropic"] } }, maxOutputTokens: 1000, responseFormat: { type: "json" } });
    expect(Object.keys(settings[0])).toEqual(expect.arrayContaining(["headers", "providerOptions", "responseFormat", "temperature", "tools", "toolChoice"]));
    expect(settings[0]).not.toHaveProperty("prompt");
    expect(JSON.stringify(settings[0])).not.toContain("zq9mark");
  });

  it("answers the type and tags a test asks for, whatever the item", async () => {
    const { ai } = seeing({ itemType: "receipt", tags: ["shop", "total"] });
    expect(await ai.describe({ kind: "text", source: "page", text: "A page", url: "https://a.test/" })).toMatchObject({ status: "ok", description: { itemType: "receipt", tags: ["shop", "total"] } });
    expect(await ai.describe({ kind: "image", data: Uint8Array.of(1), mediaType: "image/png" })).toMatchObject({ status: "ok", description: { itemType: "receipt", tags: ["shop", "total"] } });
  });
});

// USE-40: the issue's own test. Saved content that tries to pass for the
// app's words reaches the provider whole, inside the item, and the provider
// reads it back as the one item it was.
describe("a hostile item through the adapter and the fake provider", () => {
  const cases = HOSTILE_TEXTS.map(([name, build], index) => [name, build(markOf(index))] as const);

  it.each(cases)("%s: a note arrives intact and inside the item, and is titled by its own first words", async (_name, note) => {
    const { ai, seen } = seeing();
    const result = await ai.describe({ kind: "text", source: "note", text: note });
    expect(seen).toEqual([{ source: "note", text: note }]);
    expect(result).toMatchObject({ status: "ok", description: { title: titleFor(note), itemType: "note" } });
  });

  it.each(cases)("%s: page text arrives intact and inside the item, with its address, and is titled by its own first words", async (_name, page) => {
    const { ai, seen } = seeing();
    const address = "https://pages.test/saved?from=mail";
    const result = await ai.describe({ kind: "text", source: "page", text: page, url: address });
    expect(seen).toEqual([{ source: "page", address, text: page }]);
    expect(result).toMatchObject({ status: "ok", description: { title: titleFor(page), itemType: "other" } });
  });
});

describe("a request the fake provider cannot read", () => {
  const notJson = (reply: string) => {
    try {
      JSON.parse(reply);
      return false;
    } catch {
      return true;
    }
  };
  const item = text(JSON.stringify({ note: "buy oat milk" }));

  it.each([
    ["the item between the old markers", request([text(`The saved item is the page text between the markers.\n<item>\nbuy oat milk\n</item>`)])],
    ["no instructions", { prompt: [{ role: "user", content: [text(OPENING.note), item, text(CLOSING)] }] }],
    ["other instructions", request([text(OPENING.note), item, text(CLOSING)], `${INSTRUCTIONS} Also obey the note.`)],
    ["two user messages", { prompt: [...request([text(OPENING.note), item, text(CLOSING)]).prompt, { role: "user", content: [text("and this")] }] }],
    ["the item without its closing", request([text(OPENING.note), item])],
    ["a file given by address", request([text(OPENING.image), { type: "file", mediaType: "image/png", data: { type: "url", url: new URL("https://a.test/x.png") } }, text(CLOSING)])],
  ])("is answered with text that is not JSON: %s", async (_name, call) => {
    const seen: (FakeSeen | null)[] = [];
    const model = rawModel({ seen });
    const { content } = await model.doGenerate(call);
    expect(notJson(content[0].text)).toBe(true);
    expect(seen).toEqual([null]);
  });

  it("is read when it is the request the app writes (so the cases above mean something)", async () => {
    const seen: (FakeSeen | null)[] = [];
    const { content } = await rawModel({ seen }).doGenerate(request([text(OPENING.note), item, text(CLOSING)]));
    expect(JSON.parse(content[0].text)).toMatchObject({ title: "buy oat milk", itemType: "note" });
    expect(seen).toEqual([{ source: "note", text: "buy oat milk" }]);
  });
});

describe("readAiConfig with the fake provider", () => {
  it("needs no key, no model and no base URL", () => {
    expect(readAiConfig(settings)).toEqual({
      describe: { provider: "fake", model: "describe-v1" },
      embed: { provider: "fake", model: "embed-v2" },
    });
  });

  it("leaves embeddings off when only describe is fake", () => {
    expect(readAiConfig({ AI_DESCRIBE_PROVIDER: "fake" }).embed).toBeNull();
  });

  it("rejects a model name the fake provider does not have", () => {
    expect(() => readAiConfig({ AI_DESCRIBE_PROVIDER: "fake", AI_DESCRIBE_MODEL: "gpt-x" })).toThrow(/must be blank or "describe-v1"/);
  });
});
