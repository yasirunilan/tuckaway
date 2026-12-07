import { describe, expect, it } from "vitest";

import { checkImage } from "@/lib/worker/enrichers/image-bytes";

import { createAiAdapter, type AiAdapter, type BilledTokens, type CallOptions } from "./adapter";
import { AiCallError } from "./errors";
import { createFakeLanguageModel, createFakeMeter, fakeBilled, fakeFingerprint, type FakeFailure, type FakeLanguageOptions, type FakeSeen } from "./fake";
import { PROBE_NOTE, probeDescribe, probeInput, type InputType, type ProbeOutcome } from "./probe";

// USE-52: the settings probe, on the fake models only. The adapter is the
// real one, so the way it sorts a provider's answer is part of every case.

function fakeAdapter(failures: (FakeFailure | null)[] = [], options: FakeLanguageOptions = {}) {
  const meter = createFakeMeter();
  const seen: (FakeSeen | null)[] = [];
  const adapter = createAiAdapter({ describe: { model: createFakeLanguageModel({ ...options, failures, meter, seen }), id: "fake/describe-v1" }, embed: null });
  // No waiting between the SDK's own tries; the adapter tests cover those.
  const ai: AiAdapter = { describe: (input, call) => adapter.describe(input, { ...call, maxRetries: 0 }), embed: adapter.embed };
  return { ai, meter, seen };
}

const TYPES: InputType[] = ["text", "image"];

describe("the probe's fixed inputs", () => {
  it("is a short made-up note for text", () => {
    expect(probeInput("text")).toEqual({ kind: "text", source: "note", text: PROBE_NOTE });
    expect(PROBE_NOTE.length).toBeLessThan(200);
  });

  it("is a small, whole PNG that the worker's own image check accepts as it is, for images", () => {
    const input = probeInput("image");
    if (input.kind !== "image") throw new Error("the image probe is an image");
    expect(input.mediaType).toBe("image/png");
    expect(input.data.length).toBeLessThan(4096);
    const checked = checkImage(input.data);
    expect(checked).toMatchObject({ status: "ok", mediaType: "image/png", width: 240, height: 128 });
  });

  it("is a new copy each time, so nothing can change what a later probe sends", () => {
    const first = probeInput("image");
    if (first.kind !== "image") throw new Error("the image probe is an image");
    const before = fakeFingerprint(first.data);
    first.data.fill(0);
    const second = probeInput("image");
    if (second.kind !== "image") throw new Error("the image probe is an image");
    expect(fakeFingerprint(second.data)).toBe(before);
  });
});

describe("what a probe says", () => {
  it.each<[FakeFailure | null, ProbeOutcome]>([
    [null, "ok"],
    ["key", "wrong_setting"],
    ["model", "wrong_setting"],
    ["permission", "wrong_setting"],
    ["google_key", "wrong_setting"],
    ["gateway_key", "wrong_setting"],
    ["gateway_no_zdr", "wrong_setting"],
    ["gateway_only_filter", "wrong_setting"],
    ["account", "account"],
    ["rate_limit", "busy"],
    ["overloaded", "busy"],
    // A refusal (as for an over-size input), a 5xx and no answer say nothing about the settings.
    ["refused", "unknown"],
    ["server", "unknown"],
    ["network", "unknown"],
  ])("answered with %s: %s, for both types", async (failure, outcome) => {
    for (const type of TYPES) {
      const { ai } = fakeAdapter([failure]);
      expect(await probeDescribe(ai, type, { timeoutMs: 5_000 })).toBe(outcome);
    }
  });

  it("is unknown when neither of the adapter's two replies could be used", async () => {
    for (const type of TYPES) {
      const { ai, meter } = fakeAdapter([], { invalidReplies: 2 });
      expect(await probeDescribe(ai, type, { timeoutMs: 5_000 })).toBe("unknown");
      expect(meter.describe).toHaveLength(2);
    }
  });

  it("is ok for a reply cut at the output limit that the adapter kept, and for the short second form", async () => {
    // The image's text runs past the output limit: the cut reply is kept.
    const salvaged = fakeAdapter([], { imageText: "made-up words ".repeat(3_000) });
    expect(await probeDescribe(salvaged.ai, "image", { timeoutMs: 5_000 })).toBe("ok");
    expect(salvaged.meter.describe.map((call) => [call.form, call.finish])).toEqual([["full", "length"]]);
    // Hidden reasoning fills the first reply: the short form answers.
    const short = fakeAdapter([], { minReasoningTokens: [995, 0] });
    expect(await probeDescribe(short.ai, "text", { timeoutMs: 5_000 })).toBe("ok");
    expect(short.meter.describe.map((call) => [call.form, call.finish])).toEqual([["full", "length"], ["short", "stop"]]);
  });

  it("sends the fixed input of its type and nothing else", async () => {
    const text = fakeAdapter();
    await probeDescribe(text.ai, "text", { timeoutMs: 5_000 });
    expect(text.seen).toEqual([{ source: "note", text: PROBE_NOTE }]);

    const image = fakeAdapter();
    await probeDescribe(image.ai, "image", { timeoutMs: 5_000 });
    const sent = probeInput("image");
    if (sent.kind !== "image") throw new Error("the image probe is an image");
    expect(image.seen).toEqual([{ source: "image", image: { mediaType: "image/png", bytes: sent.data.length, fingerprint: fakeFingerprint(sent.data) } }]);
  });

  it("hands back one fixed word and nothing of the reply", async () => {
    const { ai } = fakeAdapter([], { imageText: "MADE-UP-SENTINEL read out of the picture" });
    const outcome = await probeDescribe(ai, "image", { timeoutMs: 5_000 });
    expect(outcome).toBe("ok");
    expect(JSON.stringify(outcome)).not.toContain("SENTINEL");
  });

  it("reports the tokens of every request it made, as any describe call does", async () => {
    for (const type of TYPES) {
      // The first reply is unusable, so there are two billed requests.
      const { ai, meter } = fakeAdapter([], { invalidReplies: 1 });
      const reported: BilledTokens[] = [];
      expect(await probeDescribe(ai, type, { timeoutMs: 5_000, onUsage: (tokens) => reported.push(tokens) })).toBe("ok");
      expect(reported).toHaveLength(2);
      const billed = fakeBilled(meter);
      expect({ input: reported.reduce((sum, t) => sum + t.inputTokens, 0), output: reported.reduce((sum, t) => sum + t.outputTokens, 0) }).toEqual({ input: billed.input, output: billed.output });
      expect(billed.input).toBeGreaterThan(0);
    }
  });

  it("reports no tokens when the provider refuses it", async () => {
    const { ai } = fakeAdapter(["key"]);
    const reported: BilledTokens[] = [];
    expect(await probeDescribe(ai, "text", { timeoutMs: 5_000, onUsage: (tokens) => reported.push(tokens) })).toBe("wrong_setting");
    expect(reported).toEqual([]);
  });
});

describe("the probe's time", () => {
  /** A describe call that never answers, whatever its stop signal says. */
  function hanging() {
    const signals: AbortSignal[] = [];
    const ai: Pick<AiAdapter, "describe"> = {
      describe: (_input, options?: CallOptions) => {
        if (options?.signal) signals.push(options.signal);
        return new Promise(() => {});
      },
    };
    return { ai, signals };
  }

  it("is unknown at its time limit, and stops the call, even one that ignores its stop signal", async () => {
    const { ai, signals } = hanging();
    const started = Date.now();
    expect(await probeDescribe(ai, "text", { timeoutMs: 60 })).toBe("unknown");
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);
  });

  it.each([0, 0.5, -5, Number.NaN])("sends nothing and is unknown with no time left (%s ms)", async (timeoutMs) => {
    let calls = 0;
    const ai: Pick<AiAdapter, "describe"> = {
      async describe() {
        calls++;
        throw new Error("must not be called");
      },
    };
    expect(await probeDescribe(ai, "image", { timeoutMs })).toBe("unknown");
    expect(calls).toBe(0);
  });

  it("stops with the job that sent it", async () => {
    const signals: AbortSignal[] = [];
    const ai: Pick<AiAdapter, "describe"> = {
      describe: (_input, options) =>
        new Promise((_resolve, reject) => {
          if (options?.signal) signals.push(options.signal);
          options?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    };
    const job = new AbortController();
    const answered = probeDescribe(ai, "text", { timeoutMs: 10_000, signal: job.signal });
    setTimeout(() => job.abort(), 20);
    const started = Date.now();
    expect(await answered).toBe("unknown");
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(signals[0].aborted).toBe(true);
  });

  it("never throws, whatever the call throws", async () => {
    for (const thrown of [new Error("SENTINEL provider message"), new AiCallError({ kind: "transient" }), "not an error"]) {
      const ai: Pick<AiAdapter, "describe"> = {
        async describe() {
          throw thrown;
        },
      };
      expect(await probeDescribe(ai, "text", { timeoutMs: 1_000 })).toBe("unknown");
    }
  });
});
