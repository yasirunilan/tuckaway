import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAiAdapterFromConfig } from "./adapter";
import { readAiConfig } from "./config";
import { createFakeLanguageModel, FAKE_EMBEDDING_DIMENSIONS, fakeEmbedding, fakeFingerprint, fakeImageText } from "./fake";
import { describeSchema } from "./schema";

const settings = { AI_DESCRIBE_PROVIDER: "fake", AI_EMBED_PROVIDER: "fake" };
const adapter = () => createAiAdapterFromConfig(readAiConfig(settings));

const cosine = (a: number[], b: number[]) => a.reduce((sum, value, index) => sum + value * b[index], 0);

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
    const result = await adapter().describe({ kind: "text", text: "Buy oat milk and return the library books by Friday" });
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
    const first = await adapter().describe({ kind: "text", text: "alpha beta gamma" });
    const again = await adapter().describe({ kind: "text", text: "alpha beta gamma" });
    const other = await adapter().describe({ kind: "text", text: "delta epsilon" });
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
    const model = createFakeLanguageModel() as unknown as { doGenerate: (o: unknown) => Promise<{ content: { text: string }[] }> };
    const reply = async (data: Uint8Array | string) => {
      const prompt = [{ role: "user", content: [{ type: "file", mediaType: "image/png", data: { type: "data", data } }] }];
      return (await model.doGenerate({ prompt })).content[0].text;
    };
    const bytes = Uint8Array.of(0, 255, 16, 32);
    expect(await reply(Buffer.from(bytes).toString("base64"))).toBe(await reply(bytes));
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
    const model = createFakeLanguageModel() as unknown as { doGenerateCalls: unknown[]; doGenerate: (o: unknown) => Promise<unknown> };
    for (let round = 0; round < 3; round++) {
      await model.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: `note ${round}` }] }] });
    }
    expect(model.doGenerateCalls.length).toBeLessThanOrEqual(1);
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
