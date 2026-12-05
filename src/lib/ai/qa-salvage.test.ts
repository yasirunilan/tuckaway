import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import { createAiAdapter, type BilledTokens } from "./adapter";

// QA attacks on the cut-reply salvage (USE-36). Replies are untrusted input: a cut
// reply must never store a malformed, escaped-half or polluted value.

const IMAGE = { kind: "image", data: new Uint8Array(4096), mediaType: "image/png" } as const;

function scripted(replies: { text: string; finish?: "stop" | "length"; output?: number }[]) {
  let call = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = replies[Math.min(call++, replies.length - 1)];
      const output = reply.output ?? 40;
      return {
        content: reply.text ? [{ type: "text" as const, text: reply.text }] : [],
        finishReason: { unified: reply.finish ?? ("stop" as const), raw: undefined },
        usage: {
          inputTokens: { total: 120, noCache: 120, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: output, text: output, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  return { model, adapter: createAiAdapter({ describe: { model, id: "test/describe" }, embed: null }) };
}

const head = '{"title":"Whole title","summary":"Whole summary.","itemType":"document","tags":["alpha","beta"],"extractedText":"read so far';
const short = JSON.stringify({ title: "Short title", summary: "Short summary.", itemType: "document", tags: ["gamma"] });

async function run(text: string) {
  const { adapter, model } = scripted([{ text, finish: "length", output: 4000 }, { text: short, output: 60 }]);
  const billed: BilledTokens[] = [];
  const result = await adapter.describe(IMAGE, { onUsage: (tokens) => billed.push(tokens) });
  return { result, calls: model.doGenerateCalls.length, billed };
}

describe("QA: a cut reply never stores half a field as whole", () => {
  it("an earlier field that is malformed", async () => {
    const { result, calls } = await run('{"title":"T","summary":5,"itemType":"document","tags":["a"],"extractedText":"abc');
    expect(calls).toBe(2);
    expect(result).toMatchObject({ status: "ok", description: { title: "Short title", extractedText: "" } });
  });

  it("an object where the text should be", async () => {
    const { result, calls } = await run(head.replace('"read so far', '{"a":"b'));
    expect(calls).toBe(2);
    expect(result).toMatchObject({ status: "ok", description: { title: "Short title" } });
  });

  it("a prototype key", async () => {
    const { result } = await run(`{"__proto__":{"polluted":true},${head.slice(1)}`);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(Object.prototype.hasOwnProperty.call(result.description, "polluted")).toBe(false);
  });

  it("a constructor.prototype key", async () => {
    await run(`{"constructor":{"prototype":{"polluted":true}},${head.slice(1)}`);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("a whole, valid reply marked as cut is used once, as it is", async () => {
    const whole = JSON.stringify({ title: "T", summary: "S", itemType: "document", tags: ["a"], extractedText: "all" });
    const { result, calls } = await run(whole);
    expect(calls).toBe(1);
    expect(result).toMatchObject({ status: "ok", cut: true, description: { extractedText: "all" } });
  });

  it.each([
    ["a lone backslash", "\\"],
    ["half a \\u escape", "\\u0D"],
    ["a \\u escape with no digits", "\\u"],
    ["a high surrogate escape", "\\ud83d"],
    ["a high surrogate and half the low one", "\\ud83d\\ude"],
  ])("a cut inside %s stores clean text", async (_name, tail) => {
    const { result } = await run(`${head} ${tail}`);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const read = result.description.extractedText;
    expect(read.startsWith("read so far")).toBe(true);
    expect(read).not.toMatch(/\\|�/);
    expect(/[\ud800-\udbff]$/.test(read)).toBe(false);
  });

  it("a title only valid after cutting (over the limit, whole) is cut by the same cleaning", async () => {
    const { result } = await run(head.replace("Whole title", "x".repeat(900)));
    if (result.status === "ok") expect(result.description.title.length).toBeLessThanOrEqual(500);
  });

  it("an item type cut halfway that would match another value", async () => {
    const { result } = await run('{"title":"T","summary":"S","itemType":"docu');
    expect(result).toMatchObject({ status: "ok", description: { title: "Short title" } });
  });

  it("counts each billed request once", async () => {
    const { billed, result } = await run('{"title":"Half');
    expect(billed).toEqual([
      { inputTokens: 120, outputTokens: 4000, embeddingTokens: 0 },
      { inputTokens: 120, outputTokens: 60, embeddingTokens: 0 },
    ]);
    expect(result).toMatchObject({ inputTokens: 240, outputTokens: 4060 });
  });

  it("a short reply that is itself cut ends invalid after two requests", async () => {
    const { adapter, model } = scripted([
      { text: '{"title":"Half', finish: "length", output: 4000 },
      { text: '{"title":"T","summary":"S","itemType":"document","tags":["ga', finish: "length", output: 4000 },
    ]);
    expect(await adapter.describe(IMAGE)).toMatchObject({ status: "invalid", inputTokens: 240, outputTokens: 8000 });
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("a short reply that writes extractedText anyway stores no text", async () => {
    const { adapter } = scripted([
      { text: '{"title":"Half', finish: "length" },
      { text: JSON.stringify({ title: "T", summary: "S", itemType: "document", tags: ["a"], extractedText: "smuggled" }) },
    ]);
    expect(await adapter.describe(IMAGE)).toMatchObject({ status: "ok", description: { extractedText: "" } });
  });
});
