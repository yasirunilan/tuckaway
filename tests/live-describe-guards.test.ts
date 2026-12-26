import { describe, expect, it } from "vitest";

import { createAiAdapter, MAX_OUTPUT_TOKENS, type AiAdapter, type DescribeResult } from "@/lib/ai/adapter";
import { AiCallError } from "@/lib/ai/errors";
import { createFakeLanguageModel, type FakeFailure } from "@/lib/ai/fake";
import type { DescribeInput } from "@/lib/ai/item-message";

import {
  DESCRIBE_LIVE_PRICES,
  DESCRIBE_RUN_MAX_USD,
  NOT_APPROVED,
  callBound,
  callUsd,
  failedCallUsd,
  readDescribeLiveSettings,
  usdOf,
  type Tokens,
} from "./live-describe/guards";
import { prepareInputs, runDescribeCheck, type DescribeTarget } from "./live-describe/runner";
import { SET } from "./live-describe/set";

// What the paid run of the live check of descriptions (USE-65) refuses to run
// with, and how it bounds its spend. Every model here is a stand-in or the
// built-in fake: nothing is sent anywhere.

const APPROVED = { AI_DESCRIBE_PROVIDER: "gateway", AI_DESCRIBE_MODEL: "anthropic/claude-haiku-5.5", LIVE_SPEND_CAP_USD: "0.02" };
const PRICES = { input: 0.1, output: 0.5 };
const quiet = () => {};

// The dearest request QA recorded in USE-40's second run, on 7 December 2026:
// 2,564 input tokens (L5) and 473 output tokens (L6).
const USE40_DEAREST: Tokens = { inputTokens: 2_564, outputTokens: 473 };

const description = { title: "A saved item", summary: "Something someone saved.", itemType: "other" as const, tags: ["saved"], extractedText: "" };

/** A stand-in model that bills each request as `bill` says, and answers every one. */
function billing(bill: (input: DescribeInput) => Tokens, sent: DescribeInput[] = []): Pick<AiAdapter, "describe"> {
  return {
    async describe(input, options) {
      sent.push(input);
      const tokens = bill(input);
      options?.onUsage?.({ ...tokens, embeddingTokens: 0 });
      return { status: "ok", description, model: "stand-in", ...tokens };
    },
  };
}

const standIn = (adapter: Pick<AiAdapter, "describe">): DescribeTarget => ({ id: "stand-in", adapter, prices: PRICES });

const fakeFailing = (failure: FakeFailure) =>
  standIn(createAiAdapter({ describe: { model: createFakeLanguageModel({ failures: [failure] }), id: "fake/describe-v1" }, embed: null }));

describe("the live check of descriptions' settings", () => {
  it("takes the approved model at its published price, or at a price set at or above it", () => {
    expect(readDescribeLiveSettings(APPROVED)).toEqual({ capUsd: 0.02, prices: PRICES, rehearsal: false });
    expect(readDescribeLiveSettings({ ...APPROVED, AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "", AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK: "" }).prices).toEqual(PRICES);
    expect(readDescribeLiveSettings({ ...APPROVED, AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "0.1", AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK: "0.50" }).prices).toEqual(PRICES);
    expect(readDescribeLiveSettings({ ...APPROVED, AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "1", AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK: "5" }).prices).toEqual({ input: 1, output: 5 });
    expect(readDescribeLiveSettings({ ...APPROVED, LIVE_SPEND_CAP_USD: ".005" }).capUsd).toBe(0.005);
    expect(DESCRIBE_LIVE_PRICES).toEqual(PRICES);
  });

  it.each([
    ["AI_DESCRIBE_INPUT_PRICE_PER_MTOK", "0.09"],
    ["AI_DESCRIBE_INPUT_PRICE_PER_MTOK", "0"],
    ["AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK", "0.49"],
    ["AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK", "0.1"],
  ])("refuses %s at %s, which would loosen the cap, with a message that holds no value set", (name, price) => {
    expect(() => readDescribeLiveSettings({ ...APPROVED, [name]: price })).toThrow(
      new Error(
        "AI_DESCRIBE_INPUT_PRICE_PER_MTOK under 0.1 or AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK under 0.5 would loosen the spending cap. Leave them blank or set them at least that high.",
      ),
    );
  });

  it("takes the built-in fake model as a free rehearsal, at any price", () => {
    expect(readDescribeLiveSettings({ AI_DESCRIBE_PROVIDER: "fake", LIVE_SPEND_CAP_USD: "0.02" })).toEqual({ capUsd: 0.02, prices: { input: 0, output: 0 }, rehearsal: true });
    expect(readDescribeLiveSettings({ AI_DESCRIBE_PROVIDER: "fake", AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "0.01", LIVE_SPEND_CAP_USD: "0.02" }).prices.input).toBe(0.01);
  });

  it.each([
    ["another model of the gateway", { AI_DESCRIBE_MODEL: "anthropic/claude-sonnet-5.5" }],
    ["the same model through another provider", { AI_DESCRIBE_PROVIDER: "anthropic", AI_DESCRIBE_MODEL: "claude-haiku-5-5" }],
    ["a base URL of its own", { AI_DESCRIBE_BASE_URL: "https://gateway.example/v1" }],
    ["a base URL that isn't one", { AI_DESCRIBE_BASE_URL: "gateway.example" }],
    ["a gateway with no model", { AI_DESCRIBE_MODEL: undefined }],
    ["the app's default model, with no provider or model set", { AI_DESCRIBE_PROVIDER: undefined, AI_DESCRIBE_MODEL: undefined }],
    ["a provider the app doesn't know", { AI_DESCRIBE_PROVIDER: "gateway-two" }],
  ] as [string, Record<string, string | undefined>][])("refuses %s, without naming it", (_what, change) => {
    let error: unknown;
    try {
      readDescribeLiveSettings({ ...APPROVED, ...change });
    } catch (thrown) {
      error = thrown;
    }
    expect((error as Error).message).toBe(NOT_APPROVED);
  });

  it.each([undefined, "", "0", "-0.01", "0.06", "1", "1e-2", "0.01 USD", "NaN", "Infinity", "0.021", "0.03", "0.05"])("refuses a cap of %s", (cap) => {
    expect(() => readDescribeLiveSettings({ ...APPROVED, LIVE_SPEND_CAP_USD: cap })).toThrow(/LIVE_SPEND_CAP_USD/);
    expect(() => readDescribeLiveSettings({ AI_DESCRIBE_PROVIDER: "fake", LIVE_SPEND_CAP_USD: cap })).toThrow(/LIVE_SPEND_CAP_USD/);
  });

  it("allows at most the owner's $0.02 a run", () => {
    expect(DESCRIBE_RUN_MAX_USD).toBe(0.02);
    expect(readDescribeLiveSettings({ ...APPROVED, LIVE_SPEND_CAP_USD: "0.020" }).capUsd).toBe(0.02);
  });
});

describe("the bound before each call", () => {
  it("is above the dearest request of USE-40's second run, for every item", async () => {
    const inputs = await prepareInputs(SET);
    for (const item of SET) {
      const { request } = callBound(inputs.get(item.id)!);
      expect(request.inputTokens, item.id).toBeGreaterThan(USE40_DEAREST.inputTokens);
      expect(request.outputTokens, item.id).toBeGreaterThan(USE40_DEAREST.outputTokens);
    }
  });

  it("counts two requests of the instructions, the item's text, the schema and a picture, and the output limit", async () => {
    const inputs = await prepareInputs(SET);
    const note = callBound(inputs.get("L1")!);
    const picture = callBound(inputs.get("L3")!);
    expect(note.outputTokens).toBe(2 * MAX_OUTPUT_TOKENS.text);
    expect(picture.outputTokens).toBe(2 * MAX_OUTPUT_TOKENS.image);
    expect(note.inputTokens).toBe(2 * note.request.inputTokens);
    // L1's whole note is short, so the rest of the two requests is the same fixed part.
    expect(picture.request.inputTokens - note.request.inputTokens).toBeGreaterThan(9_500);
  });

  it("is under $0.005 for a text item and $0.009 for a picture, at the published prices", async () => {
    const inputs = await prepareInputs(SET);
    for (const item of SET) expect(usdOf(callBound(inputs.get(item.id)!), PRICES), item.id).toBeLessThan(item.kind === "picture" ? 0.009 : 0.005);
  });
});

describe("the spending cap", () => {
  it("lets a run billed like USE-40's dearest request at every call finish under $0.02", async () => {
    const outcome = await runDescribeCheck({ items: SET, targets: [standIn(billing(() => USE40_DEAREST))], capUsd: DESCRIBE_RUN_MAX_USD, print: quiet });
    expect(outcome.stopped).toBeNull();
    expect(outcome.replies).toHaveLength(29);
    expect(outcome.spentUsd).toBeCloseTo(29 * usdOf(USE40_DEAREST, PRICES), 12);
  });

  it("sends the dearest calls first: the eleven calls with a picture", async () => {
    const outcome = await runDescribeCheck({ items: SET, targets: [standIn(billing(() => USE40_DEAREST))], capUsd: DESCRIBE_RUN_MAX_USD, print: quiet });
    const pictures = new Set(SET.filter((item) => item.kind === "picture").map((item) => item.id));
    expect(outcome.replies.slice(0, 11).every((reply) => pictures.has(reply.item))).toBe(true);
    expect(outcome.replies.slice(11).some((reply) => pictures.has(reply.item))).toBe(false);
  });

  it("stops before the call whose worst case would pass the cap", async () => {
    const sent: DescribeInput[] = [];
    // Every request billed at its own bound: the most a request may cost.
    const outcome = await runDescribeCheck({ items: SET, targets: [standIn(billing((input) => callBound(input).request, sent))], capUsd: 0.02, print: quiet });
    const inputs = await prepareInputs(SET);
    expect(outcome.stopped?.reason).toBe("cap");
    expect(sent).toHaveLength(outcome.replies.length);
    expect(outcome.spentUsd).toBeLessThanOrEqual(0.02);
    expect(outcome.spentUsd + usdOf(callBound(inputs.get(outcome.stopped!.item)!), PRICES)).toBeGreaterThan(0.02);
  });

  it("counts every target's calls against the one cap", async () => {
    const targets = [standIn(billing(() => USE40_DEAREST)), { ...standIn(billing(() => USE40_DEAREST)), id: "second stand-in" }];
    const outcome = await runDescribeCheck({ items: SET, targets, capUsd: DESCRIBE_RUN_MAX_USD, print: quiet });
    expect(outcome.stopped?.reason).toBe("cap");
    expect(outcome.spentUsd).toBeLessThanOrEqual(DESCRIBE_RUN_MAX_USD);
  });
});

describe("a failed call", () => {
  it.each([
    ["a server error", "server", "transient", true],
    ["no answer", "network", "transient", true],
    ["a busy provider", "rate_limit", "busy", true],
    ["an overloaded provider", "overloaded", "busy", true],
    ["a refused item", "refused", "refused", false],
    ["a wrong key", "key", "config", false],
  ] as [string, FakeFailure, string, boolean][])("after %s adds %s's worst case or nothing, and stops the run", async (_what, fakeFailure, kind, worstCase) => {
    const inputs = await prepareInputs(SET);
    const lines: string[] = [];
    const outcome = await runDescribeCheck({ items: SET, targets: [fakeFailing(fakeFailure)], capUsd: 0.02, print: (line) => lines.push(line) });
    const [first] = outcome.replies;
    expect(outcome.replies).toHaveLength(1);
    expect(first).toMatchObject({ status: "failed", failure: kind, requests: [] });
    expect(outcome.stopped).toEqual({ reason: "failed", item: first.item, pass: 1 });
    const worst = usdOf(callBound(inputs.get(first.item)!), PRICES);
    expect(outcome.spentUsd).toBe(worstCase ? worst : 0);
    // The kind and the spend so far are printed: one line for the call, one for the totals.
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { event: "reply", status: "failed", failure: kind, usd: outcome.spentUsd },
      { event: "totals", calls: 1, runUsd: outcome.spentUsd, stopped: outcome.stopped },
    ]);
  });

  it("cut off by the run's own deadline adds its worst case, and stops the run", async () => {
    const hanging: Pick<AiAdapter, "describe"> = {
      describe: (_input, options) => new Promise<DescribeResult>((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
    };
    const inputs = await prepareInputs(SET);
    const outcome = await runDescribeCheck({ items: SET, targets: [standIn(hanging)], capUsd: 0.02, timeoutMs: 20, print: quiet });
    const [first] = outcome.replies;
    expect(first).toMatchObject({ status: "failed", failure: "timeout" });
    expect(outcome.stopped).toEqual({ reason: "failed", item: first.item, pass: 1 });
    expect(outcome.spentUsd).toBe(usdOf(callBound(inputs.get(first.item)!), PRICES));
  });

  it.each([
    [new AiCallError({ kind: "config", setting: "key" }), false, 0],
    [new AiCallError({ kind: "refused" }), false, 0],
    [new AiCallError({ kind: "busy", retryAfterMs: 1_000 }), false, 1],
    [new AiCallError({ kind: "transient" }), false, 1],
    [new Error("anything else"), false, 1],
    [new AiCallError({ kind: "refused" }), true, 1],
  ] as [Error, boolean, number][])("%s, timed out %s, adds %s of its worst case", (error, timedOut, share) => {
    expect(failedCallUsd(error, 0.004, timedOut)).toBe(share * 0.004);
  });
});

describe("a request billed over its bound", () => {
  it.each(["inputTokens", "outputTokens"] as const)("stops the run once its %s are counted", async (key) => {
    const over = (input: DescribeInput): Tokens => {
      const { request } = callBound(input);
      return { ...request, [key]: request[key] + 1 };
    };
    const inputs = await prepareInputs(SET);
    const outcome = await runDescribeCheck({ items: SET, targets: [standIn(billing(over))], capUsd: 0.02, print: quiet });
    const [first] = outcome.replies;
    expect(outcome.replies).toHaveLength(1);
    expect(outcome.stopped).toEqual({ reason: "over_bound", item: first.item, pass: 1 });
    expect(outcome.spentUsd).toBe(usdOf(over(inputs.get(first.item)!), PRICES));
  });
});

// QA's finding 2 on USE-65 (qa113, comment 97b46b2b; USE-283): the adapter
// counts usage a provider left out as 0, so a stand-in that reported none ran
// all 29 calls at $0 and never stopped.
describe("a reply without usage", () => {
  /** A stand-in that answers every call and reports no usage: as zeros, the way the adapter counts what a provider left out, or not at all. */
  const silent = (report: boolean): Pick<AiAdapter, "describe"> => ({
    async describe(_input, options) {
      if (report) options?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 0 });
      return { status: "ok", description, model: "stand-in", inputTokens: 0, outputTokens: 0 };
    },
  });

  it.each([
    ["as zeros", true],
    ["by no request at all", false],
  ])("reported %s counts at its worst case, so a $0.02 run stops before what it may have spent passes $0.02, and the report names it", async (_how, report) => {
    const inputs = await prepareInputs(SET);
    const worst = (id: string) => usdOf(callBound(inputs.get(id)!), PRICES);
    const lines: string[] = [];
    const outcome = await runDescribeCheck({ items: SET, targets: [standIn(silent(report))], capUsd: 0.02, print: (line) => lines.push(line) });

    expect(outcome.stopped?.reason).toBe("cap");
    expect(outcome.replies.length).toBeGreaterThan(1);
    for (const reply of outcome.replies) expect(reply).toMatchObject({ status: "ok", usageMissing: true, usd: worst(reply.item) });
    // What the calls sent may have cost: each one's worst case.
    const mayHaveSpent = outcome.replies.reduce((total, reply) => total + worst(reply.item), 0);
    expect(mayHaveSpent).toBeLessThanOrEqual(0.02);
    expect(outcome.spentUsd).toBeCloseTo(mayHaveSpent, 12);
    expect(outcome.spentUsd + worst(outcome.stopped!.item)).toBeGreaterThan(0.02);

    const printed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(printed.filter((line) => line.event === "reply").map((line) => line.usageMissing)).toEqual(outcome.replies.map(() => true));
    expect(printed.at(-1)).toMatchObject({
      event: "totals",
      withoutUsage: outcome.replies.map((reply) => `${reply.item} pass ${reply.pass}`),
      runUsd: outcome.spentUsd,
      stopped: outcome.stopped,
    });
  });

  it("names only the replies without usage, and counts the others as reported", async () => {
    let calls = 0;
    // Every third call reports no output tokens.
    const someSilent = billing(() => (calls++ % 3 === 2 ? { ...USE40_DEAREST, outputTokens: 0 } : USE40_DEAREST));
    const inputs = await prepareInputs(SET);
    const outcome = await runDescribeCheck({ items: SET, targets: [standIn(someSilent)], capUsd: 0.02, print: quiet });
    const missing = outcome.replies.filter((reply) => reply.usageMissing);
    expect(missing.length).toBeGreaterThan(0);
    expect(outcome.replies.findIndex((reply) => reply.usageMissing)).toBe(2);
    for (const reply of outcome.replies) expect(reply.usd).toBe(reply.usageMissing ? usdOf(callBound(inputs.get(reply.item)!), PRICES) : usdOf(USE40_DEAREST, PRICES));
    expect(outcome.spentUsd).toBeLessThanOrEqual(0.02);
  });

  it.each([
    ["usage as reported", [USE40_DEAREST], true, 0, false, usdOf(USE40_DEAREST, PRICES)],
    ["no input tokens", [{ ...USE40_DEAREST, inputTokens: 0 }], true, 0, true, 0.004],
    ["no output tokens", [{ ...USE40_DEAREST, outputTokens: 0 }], true, 0, true, 0.004],
    ["one of two requests without usage", [USE40_DEAREST, { inputTokens: 0, outputTokens: 0 }], true, 0, true, 0.004],
    ["an answer with no request reported", [], true, 0, true, 0.004],
    ["a refused call, which sent no billed request", [], false, 0, false, 0],
    ["a failed call already at its worst case", [{ inputTokens: 0, outputTokens: 0 }], false, 0.004, true, 0.004],
    ["a failed call after a reported request", [USE40_DEAREST], false, 0.004, false, usdOf(USE40_DEAREST, PRICES) + 0.004],
  ] as [string, Tokens[], boolean, number, boolean, number][])("for %s counts what it should", (_what, requests, answered, failedUsd, usageMissing, usd) => {
    const counted = callUsd({ requests, answered, worstUsd: 0.004, failedUsd, prices: PRICES });
    expect(counted.usageMissing).toBe(usageMissing);
    expect(counted.usd).toBeCloseTo(usd, 15);
  });
});
