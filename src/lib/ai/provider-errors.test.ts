import { describe, expect, it } from "vitest";

import { createAiAdapter, createEmbedder, SHORT_EMBED_BYTES, type BilledTokens } from "./adapter";
import { AiCallError } from "./errors";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter, fakeBilled, type FakeFailure } from "./fake";

// USE-37: what the adapter does when the provider answers with an error, run
// through the fake models so the AI SDK's own handling is part of the test.

function describer(failures: (FakeFailure | null)[], options: { invalidReplies?: number; retryAfterSeconds?: number } = {}) {
  const meter = createFakeMeter();
  const model = createFakeLanguageModel({ failures, meter, ...options });
  const adapter = createAiAdapter({ describe: { model, id: "fake/describe-v1" }, embed: null });
  const billed: BilledTokens[] = [];
  const counted = () => ({
    input: billed.reduce((sum, call) => sum + call.inputTokens, 0),
    output: billed.reduce((sum, call) => sum + call.outputTokens, 0),
    embedding: billed.reduce((sum, call) => sum + call.embeddingTokens, 0),
  });
  return { adapter, meter, billed, counted, onUsage: (tokens: BilledTokens) => billed.push(tokens) };
}

const kindOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "no error",
    (error: unknown) => (error instanceof AiCallError ? error.failure : "not an AiCallError"),
  );

describe("describe, when the provider answers with an error", () => {
  it.each<[FakeFailure, object]>([
    ["key", { kind: "config", setting: "key" }],
    ["model", { kind: "config", setting: "model" }],
    ["permission", { kind: "config", setting: "permission" }],
    ["account", { kind: "config", setting: "account" }],
    ["google_key", { kind: "config", setting: "key" }],
    ["gateway_key", { kind: "config", setting: "key" }],
    ["gateway_only_filter", { kind: "config", setting: "terms" }],
    ["refused", { kind: "refused" }],
  ])("throws %s as %j after one request, which the SDK does not repeat", async (failure, expected) => {
    // The same answer for every request: if anything sent it again, the meter would show it.
    const { adapter, meter, onUsage, billed } = describer(Array(5).fill(failure));
    expect(await kindOf(adapter.describe({ kind: "text", source: "note", text: "a note" }, { onUsage }))).toEqual(expected);
    expect(meter.failed).toHaveLength(1);
    // A refused request bills nothing and nothing is counted for it.
    expect(meter.describe).toEqual([]);
    expect(billed).toEqual([]);
  });

  it("lets the SDK repeat a busy answer, waiting as the provider asks, then throws it as busy", async () => {
    const { adapter, meter } = describer(Array(5).fill("rate_limit"), { retryAfterSeconds: 0 });
    expect(await kindOf(adapter.describe({ kind: "text", source: "note", text: "a note" }))).toEqual({ kind: "busy", retryAfterMs: 0 });
    // The first request and the SDK's two retries.
    expect(meter.failed).toHaveLength(3);
  });

  it("passes on the wait a busy provider asked for", async () => {
    const { adapter } = describer(["overloaded"], { retryAfterSeconds: 120 });
    expect(await kindOf(adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 }))).toEqual({ kind: "busy", retryAfterMs: 120_000 });
  });

  it("describes the item when a busy answer clears within the SDK's own retries", async () => {
    const { adapter, meter } = describer(["rate_limit", null], { retryAfterSeconds: 0 });
    expect(await adapter.describe({ kind: "text", source: "note", text: "a note" })).toMatchObject({ status: "ok" });
    expect(meter.failed).toHaveLength(1);
    expect(meter.describe).toHaveLength(1);
  });

  it.each<FakeFailure>(["server", "network"])("throws %s as transient", async (failure) => {
    const { adapter } = describer([failure]);
    expect(await kindOf(adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 }))).toEqual({ kind: "transient" });
  });

  it("counts the billed tokens of a reply that came before a refused request, and none for the refused one", async () => {
    // The first reply is not JSON and is billed; the second request is answered 401.
    const { adapter, meter, onUsage, counted } = describer([null, "key"], { invalidReplies: 1 });
    expect(await kindOf(adapter.describe({ kind: "text", source: "note", text: "a note" }, { onUsage }))).toEqual({ kind: "config", setting: "key" });
    expect(meter.describe).toHaveLength(1);
    expect(meter.failed).toHaveLength(1);
    expect(counted()).toEqual(fakeBilled(meter));
    expect(counted().input).toBeGreaterThan(0);
  });
});

describe("embed, when the provider answers with an error", () => {
  // Long enough that a shorter request would be possible.
  const long = "word ".repeat(1_000);

  function embedder(failures: (FakeFailure | null)[], options: { retryAfterSeconds?: number } = {}) {
    const meter = createFakeMeter();
    const model = createFakeEmbeddingModel({ failures, meter, ...options });
    return { meter, embedder: createEmbedder({ model, id: "fake/embed-v2" }) };
  }

  it.each<[FakeFailure, object]>([
    ["key", { kind: "config", setting: "key" }],
    ["model", { kind: "config", setting: "model" }],
    ["permission", { kind: "config", setting: "permission" }],
    ["account", { kind: "config", setting: "account" }],
    // A wrong key answered with 400 must not read as a refusal of the input.
    ["google_key", { kind: "config", setting: "key" }],
    ["gateway_key", { kind: "config", setting: "key" }],
    // The gateway's settings leave no company for the model: a shorter text would fail the same way.
    ["gateway_no_zdr", { kind: "config", setting: "terms" }],
    ["gateway_only_filter", { kind: "config", setting: "terms" }],
    ["rate_limit", { kind: "busy" }],
    ["server", { kind: "transient" }],
  ])("does not answer %s with a shorter request", async (failure, expected) => {
    const { embedder: embed, meter } = embedder(Array(5).fill(failure));
    expect(await kindOf(embed.embed(long, { maxRetries: 0 }))).toEqual(expected);
    expect(meter.failed).toHaveLength(1);
    expect(meter.embed).toEqual([]);
  });

  it("answers a refusal of the input with one shorter request", async () => {
    const { embedder: embed, meter } = embedder(["refused", null]);
    const result = await embed.embed(long, { maxRetries: 0 });
    expect(result?.embedding.length).toBeGreaterThan(0);
    expect(meter.failed).toHaveLength(1);
    expect(meter.embed).toHaveLength(1);
    expect(meter.embed[0].bytes).toBeLessThanOrEqual(SHORT_EMBED_BYTES);
  });

  it("throws a second refusal as refused, after exactly two requests", async () => {
    const { embedder: embed, meter } = embedder(["refused", "refused", null]);
    expect(await kindOf(embed.embed(long, { maxRetries: 0 }))).toEqual({ kind: "refused" });
    expect(meter.failed).toHaveLength(2);
  });

  it("does not send a short text a second time", async () => {
    const { embedder: embed, meter } = embedder(["refused", null]);
    expect(await kindOf(embed.embed("short text", { maxRetries: 0 }))).toEqual({ kind: "refused" });
    expect(meter.failed).toHaveLength(1);
  });
});
