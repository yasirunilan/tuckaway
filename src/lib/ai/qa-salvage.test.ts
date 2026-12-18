import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import { cpuTimed } from "../../../tests/cpu-time";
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

describe("QA re-check: the raw-text check before the salvage", () => {
  const refused = async (text: string) => {
    const { result, calls } = await run(text);
    expect(calls).toBe(2);
    expect(result).toMatchObject({ status: "ok", description: { title: "Short title", extractedText: "" } });
  };

  it.each([
    ["a duplicate title after the text", `${head}","title":"Half of a ti`],
    ["a duplicate summary after the text", `${head}","summary":"Half a summ`],
    ["duplicate tags after the text", `${head}","tags":["gam`],
    ["a duplicate hidden by an escape", `${head}","\\u0074itle":"Half`],
    ["a duplicate hidden by an escape before the text", head.replace('"summary"', '"\\u0074itle":"x","summary"')],
    ["a __proto__ key twice", `{"__proto__":{},"__proto__":{},${head.slice(1)}`],
    ["a duplicate inside an object in an array", head.replace('["alpha","beta"]', '[{"a":1,"a":2}]')],
    ["a key after the text, after spaces and newlines", `${head}" \n\t ,"title":"x`],
    ["a key after the text, after a BOM", `${head}"﻿,"title":"x`],
    ["a key after the text, after a no-break space", `${head}" ,"title":"x`],
    ["a second top-level value", `${head}"} {"title":"Half`],
    ["a second top-level value with no space", `${head}"}{"title":"Half`],
    ["a cut right after the key's colon", head.slice(0, head.indexOf('"read so far'))],
  ])("refuses %s", async (_name, text) => {
    await refused(text);
  });

  it("does not take a mixed-case duplicate for the real field", async () => {
    const { result } = await run(`${head}","Title":"Half`);
    // A different key: refused anyway, because something follows the text.
    expect(result).toMatchObject({ description: { title: "Short title" } });
  });

  it("accepts text that holds the words of a key as content", async () => {
    const tricky = '{"title":"T \\"extractedText\\": x","summary":"S","itemType":"document","tags":["a"],"extractedText":"says \\"title\\":\\"no\\" and more';
    const { result, calls } = await run(tricky);
    expect(calls).toBe(1);
    expect(result).toMatchObject({ status: "ok", description: { title: 'T "extractedText": x', extractedText: 'says "title":"no" and more' } });
  });

  it("accepts the shape the live model gave: fields in order, cut inside the text", async () => {
    const live = JSON.stringify({ title: "Allotment club minutes", summary: "Minutes of a meeting.", itemType: "document", tags: ["minutes", "club"], extractedText: "Item 1. The committee agreed. Item 2. The treasurer" });
    const { result, calls } = await run(live.slice(0, -10));
    expect(calls).toBe(1);
    expect(result).toMatchObject({ status: "ok", cut: true, description: { title: "Allotment club minutes" } });
  });

  // "Quickly" below is this thread's CPU time, which a busy machine does not
  // stretch as it does the wall clock (USE-158).
  it.each([1_000, 3_000, 6_000, 10_000, 20_000, 100_000, 200_000])("survives %i open levels of nesting before the text, quickly", async (depth) => {
    const text = `{"title":"T","summary":"S","itemType":"document","tags":${"[".repeat(depth)}`;
    const [{ result, calls }, ms] = await cpuTimed(() => run(text));
    expect(ms).toBeLessThan(2_000);
    expect(calls).toBe(2);
    expect(result).toMatchObject({ status: "ok", inputTokens: 240, outputTokens: 4060, description: { title: "Short title" } });
  });

  it.each([
    ["objects", (n: number) => `{"title":"T","summary":"S","itemType":"document","tags":${'{"a":'.repeat(n)}`],
    ["objects and arrays mixed", (n: number) => `{"title":"T","summary":"S","itemType":"document","tags":${'[{"a":'.repeat(n)}`],
    ["closed objects, then the text", (n: number) => `{"title":"T","summary":"S","itemType":"document","x":${'{"a":'.repeat(n)}1${"}".repeat(n)},"tags":["a"],"extractedText":"abc`],
    ["right after the text", (n: number) => `${head}",${"[".repeat(n)}`],
    ["inside the first key's value", (n: number) => `{"title":${"[".repeat(n)}`],
    ["deep and long: nesting then 2 MB of text", (n: number) => `{"title":"T","x":${"[".repeat(n)}${"]".repeat(n)},"summary":"S","itemType":"document","tags":["a"],"extractedText":"${"\\u00e9 ".repeat(300_000)}`],
  ])("survives 100,000 levels of %s, quickly, with one short request", async (_name, build) => {
    const [{ result, calls }, ms] = await cpuTimed(() => run(build(100_000)));
    expect(ms).toBeLessThan(2_000);
    expect(calls).toBe(2);
    expect(result).toMatchObject({ status: "ok", inputTokens: 240, outputTokens: 4060, description: { title: "Short title" } });
  });

  it("scans a wide reply quickly: one object with 100,000 keys before the text", async () => {
    const wide = Array.from({ length: 100_000 }, (_, i) => `"k${i}":${i}`).join(",");
    const text = `{"title":"T","summary":"S","itemType":"document","tags":["a"],"x":{${wide}},"extractedText":"abc`;
    const [{ result, calls }, ms] = await cpuTimed(() => run(text));
    expect(ms).toBeLessThan(2_000);
    expect(calls).toBe(1);
    expect(result).toMatchObject({ status: "ok", description: { title: "T", extractedText: "abc" } });
  });

  it("uses a reply nested exactly as the schema needs, from one request", async () => {
    const { result, calls } = await run(head);
    expect(calls).toBe(1);
    expect(result).toMatchObject({ status: "ok", cut: true, inputTokens: 120, outputTokens: 4000, description: { title: "Whole title", tags: ["alpha", "beta"] } });
  });

  it.each([1_000, 3_000])("survives %i closed levels of nesting before the text, quickly", async (depth) => {
    const text = `{"title":"T","summary":"S","itemType":"document","tags":${"[".repeat(depth)}${"]".repeat(depth)},"extractedText":"abc`;
    const [{ result }, ms] = await cpuTimed(() => run(text));
    expect(ms).toBeLessThan(2_000);
    expect(result.status).toBe("ok");
  });

  it("scans a very long reply quickly: 200,000 numbers before the text", async () => {
    const text = `{"title":"T","summary":"S","itemType":"document","tags":[${"1,".repeat(200_000)}1],"extractedText":"abc`;
    const [, ms] = await cpuTimed(() => run(text));
    expect(ms).toBeLessThan(2_000);
  });

  it("scans a very long reply quickly: 2 MB of text with many escapes", async () => {
    const text = `${head}${"\\n\\u00e9 ".repeat(200_000)}`;
    const [{ result }, ms] = await cpuTimed(() => run(text));
    expect(ms).toBeLessThan(2_000);
    expect(result.status).toBe("ok");
  });
});
