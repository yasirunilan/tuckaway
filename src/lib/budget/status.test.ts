import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { BudgetSettings } from "@/lib/ai/budget";

import { mayCall, ownVerdict, readOwnBudget, toBudgetStatus, type OwnUsage } from "./status";

const TYPICAL = { input: 6000, output: 2000, embed: 1000 };
const NOW = Date.parse("2026-12-06T15:30:00Z");
const MIDNIGHT = "2026-12-07T00:00:00.000Z";
const budget = (user: number): BudgetSettings => ({ userCeilingUsd: user, prices: { describeInput: 0.1, describeOutput: 0.5, embed: 0.02 }, typicalImageTokens: TYPICAL });

// Every status starts from token counts, as the database sends them: at
// these prices 100,000 input tokens are $0.01 and 100,000 output tokens $0.05.
const usage = (change: Partial<OwnUsage> = {}): OwnUsage => ({ inputTokens: 0, outputTokens: 0, embeddingTokens: 0, creditOut: false, ...change });
const status = (change: Partial<OwnUsage>, settings: BudgetSettings, perItem?: Parameters<typeof toBudgetStatus>[3]) => toBudgetStatus(ownVerdict(usage(change), settings), settings, NOW, perItem);

describe("toBudgetStatus", () => {
  it("is not paused while open, with the caller's own spend and ceiling", () => {
    expect(status({ inputTokens: 1_234_568 }, budget(0.3))).toEqual({ spentUsd: 0.1235, ceilingUsd: 0.3, paused: null, resumesAt: null });
  });

  it("is paused by the user's own ceiling until the next UTC midnight", () => {
    expect(status({ outputTokens: 600_000 }, budget(0.3))).toEqual({ spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: MIDNIGHT });
  });

  it("is off, with no time to resume, when the ceiling is 0, even with credit run out", () => {
    expect(status({}, budget(0))).toEqual({ spentUsd: 0, ceilingUsd: 0, paused: "off", resumesAt: null });
    expect(status({ creditOut: true }, budget(0)).paused).toBe("off");
  });

  it("says the credit has run out, with no time, whatever the user's own spend", () => {
    expect(status({ inputTokens: 100_000, creditOut: true }, budget(0.3))).toEqual({ spentUsd: 0.01, ceilingUsd: 0.3, paused: "credit", resumesAt: null });
    // Their own ceiling is reached too: credit is what midnight will not lift.
    expect(status({ outputTokens: 600_000, creditOut: true }, budget(0.3)).paused).toBe("credit");
  });

  // USE-56: imported images wait at 80% of the ceiling.
  it("holds imports from exactly 80% of the ceiling until the next UTC midnight, and not just under it", () => {
    expect(status({ outputTokens: 480_000 }, budget(0.3))).toEqual({ spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: MIDNIGHT });
    expect(status({ outputTokens: 479_999 }, budget(0.3)).paused).toBeNull();
  });

  it("ranks the pauses off, credit, user, imports", () => {
    expect(status({ outputTokens: 500_000, creditOut: true }, budget(0.3)).paused).toBe("credit");
    expect(status({ outputTokens: 600_000 }, budget(0.3)).paused).toBe("user");
    expect(status({}, budget(0)).paused).toBe("off");
  });

  it("carries the import pace only when it was asked for, as whole images and never a price", () => {
    const perItem = { tokens: TYPICAL, basis: "typical" as const };
    expect(status({ inputTokens: 1_000_000 }, budget(0.3))).not.toHaveProperty("importPace");
    expect(status({ inputTokens: 1_000_000 }, budget(0.3), perItem).importPace).toEqual({ today: 87, perDay: 149, basis: "typical" });
    expect(status({ inputTokens: 1_000_000, creditOut: true }, budget(0.3), perItem).importPace).toBeNull();
    expect(status({ inputTokens: 1_000_000 }, budget(0), perItem).importPace).toBeNull();
  });
});

// USE-76: the screens draw the lines exactly as the database does. With
// floating point, QA's mix came out as 0.23999999999999996 and no pause.
describe("QA's example (USE-76)", () => {
  const QA: BudgetSettings = { userCeilingUsd: 0.3, prices: { describeInput: 0.15, describeOutput: 0.6, embed: 0.03 }, typicalImageTokens: TYPICAL };
  const AT_80 = { inputTokens: 20_731, outputTokens: 392_883, embeddingTokens: 38_685 };
  const AT_100 = { inputTokens: 202_874, outputTokens: 442_126, embeddingTokens: 143_110 };

  it("holds imports at exactly $0.24 of $0.30, until the next UTC midnight", () => {
    const own = ownVerdict(usage(AT_80), QA);
    expect(own).toMatchObject({ verdict: "open", importsHeld: true, spentUsd: 0.24 });
    expect(mayCall(own)).toBe(true);
    expect(toBudgetStatus(own, QA, NOW)).toEqual({ spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: MIDNIGHT });
    // Today's room is gone, as the worker's check finds it.
    expect(toBudgetStatus(own, QA, NOW, { tokens: TYPICAL, basis: "typical" }).importPace?.today).toBe(0);
  });

  it("is not paused one embedding token under it", () => {
    const own = ownVerdict(usage({ ...AT_80, embeddingTokens: AT_80.embeddingTokens - 1 }), QA);
    expect(toBudgetStatus(own, QA, NOW).paused).toBeNull();
    expect(toBudgetStatus(own, QA, NOW, { tokens: TYPICAL, basis: "typical" }).importPace?.today).toBeGreaterThanOrEqual(1);
  });

  it("is paused, with no paid call, at exactly the whole $0.30", () => {
    const own = ownVerdict(usage(AT_100), QA);
    expect(own.verdict).toBe("user");
    expect(mayCall(own)).toBe(false);
    expect(toBudgetStatus(own, QA, NOW)).toEqual({ spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: MIDNIGHT });
    const under = ownVerdict(usage({ ...AT_100, embeddingTokens: AT_100.embeddingTokens - 1 }), QA);
    expect(toBudgetStatus(under, QA, NOW).paused).toBe("imports");
  });

  it("answers null, so nothing is called, for settings the lines cannot be drawn from", async () => {
    const read = client(() => ({ data: [row()], error: null }));
    expect(await readOwnBudget(read.client, { ...QA, userCeilingUsd: 0.1 + 0.2 }, 100)).toBeNull();
  });
});

function client(answer: () => unknown): { client: SupabaseClient; asked: unknown[] } {
  const asked: unknown[] = [];
  return {
    asked,
    client: {
      rpc(name: string, args: unknown) {
        asked.push({ name, args });
        return { abortSignal: async () => answer() };
      },
    } as unknown as SupabaseClient,
  };
}

const row = (change: Record<string, unknown> = {}) => ({ input_tokens: 0, output_tokens: 0, embedding_tokens: 0, credit_out: false, ...change });

describe("readOwnBudget", () => {
  it("asks with no argument at all, so nothing the app sends can change what the database reveals", async () => {
    const db = client(() => ({ data: [row({ input_tokens: 1_000_000, output_tokens: 400_000, embedding_tokens: 500_000 })], error: null }));
    // $0.10 + $0.20 + $0.01 = $0.31 at these prices.
    const own = await readOwnBudget(db.client, budget(0.3), 100);
    expect(own?.verdict).toBe("user");
    expect(own?.spentUsd).toBe(0.31);
    expect(own?.creditOut).toBe(false);
    expect(db.asked).toEqual([{ name: "ai_budget_for_me", args: undefined }]);
  });

  it("works the verdict out from the caller's own counts and ceiling, and passes the credit bit on", async () => {
    const read = (change: Record<string, unknown>, settings = budget(0.3)) => readOwnBudget(client(() => ({ data: [row(change)], error: null })).client, settings, 100);
    expect((await read({ input_tokens: 2_999_999 }))?.verdict).toBe("open");
    expect((await read({ input_tokens: 3_000_000 }))?.verdict).toBe("user");
    expect(await read({ credit_out: true })).toEqual({ verdict: "open", importsHeld: false, usage: usage({ creditOut: true }), spentUsd: 0, creditOut: true });
    expect((await read({ input_tokens: 2_400_000 }))?.importsHeld).toBe(true);
    expect((await read({ input_tokens: 2_399_999 }))?.importsHeld).toBe(false);
    expect((await read({}, budget(0)))?.verdict).toBe("user");
    // Counts sent as digit strings are read the same.
    expect((await read({ input_tokens: "3000000" }))?.verdict).toBe("user");
  });

  it("allows a paid call only under the ceiling and with credit", () => {
    expect(mayCall(ownVerdict(usage(), budget(0.3)))).toBe(true);
    // Imports held at 80% still leave room for what the owner saves.
    expect(mayCall(ownVerdict(usage({ outputTokens: 480_000 }), budget(0.3)))).toBe(true);
    expect(mayCall(ownVerdict(usage({ outputTokens: 600_000 }), budget(0.3)))).toBe(false);
    expect(mayCall(ownVerdict(usage({ creditOut: true }), budget(0.3)))).toBe(false);
  });

  it.each([
    ["an error", { data: null, error: { message: "x" } }],
    ["no row (signed out)", { data: [], error: null }],
    ["a negative count", { data: [row({ input_tokens: -1 })], error: null }],
    ["a count that is not whole", { data: [row({ output_tokens: 1.5 })], error: null }],
    ["a missing bit", { data: [{ input_tokens: 0, output_tokens: 0, embedding_tokens: 0 }], error: null }],
    ["two rows", { data: [row(), row()], error: null }],
  ])("answers null for %s", async (_name, answer) => {
    expect(await readOwnBudget(client(() => answer).client, budget(0.3), 100)).toBeNull();
  });

  it("answers null when the call throws", async () => {
    const db = client(() => {
      throw new Error("down");
    });
    expect(await readOwnBudget(db.client, budget(0.3), 100)).toBeNull();
  });
});
