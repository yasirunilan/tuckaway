import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import { createAiAdapter, type BilledTokens } from "./adapter";

// The parser the salvage uses throws here for every reply. A cut reply is
// untrusted input, and whatever it does to the code that reads it must end as
// a refused salvage, not as an error that makes the queue pay for the item again.
const parsePartialJson = vi.hoisted(() => vi.fn());
vi.mock("ai", async (original) => ({ ...(await original<typeof import("ai")>()), parsePartialJson }));

const IMAGE = { kind: "image", data: new Uint8Array(4096), mediaType: "image/png" } as const;

function scripted(replies: { text: string; finish?: "stop" | "length"; output: number }[]) {
  let call = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = replies[Math.min(call++, replies.length - 1)];
      return {
        content: [{ type: "text" as const, text: reply.text }],
        finishReason: { unified: reply.finish ?? ("stop" as const), raw: undefined },
        usage: {
          inputTokens: { total: 120, noCache: 120, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: reply.output, text: reply.output, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  return { model, adapter: createAiAdapter({ describe: { model, id: "test/describe" }, embed: null }) };
}

describe("an error inside the salvage of a cut reply", () => {
  it.each([
    ["a range error", new RangeError("Maximum call stack size exceeded")],
    ["any other error", new Error("unexpected")],
  ])("of %s refuses the salvage and asks the short request", async (_name, error) => {
    parsePartialJson.mockReset();
    parsePartialJson.mockImplementation(async () => {
      throw error;
    });
    const cut = '{"title":"Minutes","summary":"Notes.","itemType":"document","tags":["minutes"],"extractedText":"Item one. ';
    const short = JSON.stringify({ title: "Minutes", summary: "Notes.", itemType: "document", tags: ["minutes"] });
    const { adapter, model } = scripted([
      { text: cut, finish: "length", output: 4000 },
      { text: short, output: 60 },
    ]);
    const billed: BilledTokens[] = [];

    const result = await adapter.describe(IMAGE, { onUsage: (tokens) => billed.push(tokens) });

    expect(parsePartialJson).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      status: "ok",
      cut: true,
      model: "test/describe",
      inputTokens: 240,
      outputTokens: 4060,
      description: { title: "Minutes", summary: "Notes.", itemType: "document", tags: ["minutes"], extractedText: "" },
    });
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(billed).toHaveLength(2);
  });
});
