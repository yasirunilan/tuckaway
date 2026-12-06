import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { BudgetSettings } from "@/lib/ai/budget";

import { readOwnBudget, toBudgetStatus } from "./status";

const NOW = Date.parse("2026-12-06T15:30:00Z");
const MIDNIGHT = "2026-12-07T00:00:00.000Z";
const budget = (user: number, deployment: number): BudgetSettings => ({
  userCeilingUsd: user,
  deploymentCeilingUsd: deployment,
  prices: { describeInput: 0.1, describeOutput: 0.5, embed: 0.02 },
});

describe("toBudgetStatus", () => {
  it("is not paused while open, with the caller's own spend and ceiling", () => {
    expect(toBudgetStatus({ verdict: "open", spentUsd: 0.123456789 }, budget(0.3, 0.6), NOW)).toEqual({ spentUsd: 0.1235, ceilingUsd: 0.3, paused: null, resumesAt: null });
  });

  it.each(["user", "deployment"] as const)("is paused by the %s ceiling until the next UTC midnight", (verdict) => {
    expect(toBudgetStatus({ verdict, spentUsd: 0.3 }, budget(0.3, 0.6), NOW)).toEqual({ spentUsd: 0.3, ceilingUsd: 0.3, paused: verdict, resumesAt: MIDNIGHT });
  });

  it("is off, with no time to resume, when either ceiling is 0, whichever ceiling the verdict names", () => {
    expect(toBudgetStatus({ verdict: "user", spentUsd: 0 }, budget(0, 0.6), NOW)).toEqual({ spentUsd: 0, ceilingUsd: 0, paused: "off", resumesAt: null });
    expect(toBudgetStatus({ verdict: "deployment", spentUsd: 0 }, budget(0.3, 0), NOW)).toEqual({ spentUsd: 0, ceilingUsd: 0.3, paused: "off", resumesAt: null });
    // The user's own ceiling is reached too, but the deployment's is 0: "off" wins.
    expect(toBudgetStatus({ verdict: "user", spentUsd: 0.3 }, budget(0.3, 0), NOW)).toEqual({ spentUsd: 0.3, ceilingUsd: 0.3, paused: "off", resumesAt: null });
    expect(toBudgetStatus({ verdict: "deployment", spentUsd: 0 }, budget(0, 0.6), NOW).paused).toBe("off");
    // Open stays open.
    expect(toBudgetStatus({ verdict: "open", spentUsd: 0 }, budget(0.3, 0.6), NOW).paused).toBeNull();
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

const row = (change: Record<string, unknown> = {}) => ({ input_tokens: 0, output_tokens: 0, embedding_tokens: 0, deployment_paused: false, ...change });

describe("readOwnBudget", () => {
  it("asks with no argument at all, so nothing the app sends can change what the database reveals", async () => {
    const db = client(() => ({ data: [row({ input_tokens: 1_000_000, output_tokens: 400_000, embedding_tokens: 500_000 })], error: null }));
    // $0.10 + $0.20 + $0.01 = $0.31 at these prices.
    const own = await readOwnBudget(db.client, budget(0.3, 0.6), 100);
    expect(own?.verdict).toBe("user");
    expect(own?.spentUsd).toBeCloseTo(0.31, 10);
    expect(db.asked).toEqual([{ name: "ai_budget_for_me", args: undefined }]);
  });

  it("works the verdict out from the caller's own counts and the deployment's one bit", async () => {
    const read = (change: Record<string, unknown>, settings = budget(0.3, 0.6)) => readOwnBudget(client(() => ({ data: [row(change)], error: null })).client, settings, 100);
    expect((await read({ input_tokens: 2_999_999 }))?.verdict).toBe("open");
    expect((await read({ input_tokens: 3_000_000 }))?.verdict).toBe("user");
    expect((await read({ deployment_paused: true }))?.verdict).toBe("deployment");
    // Their own ceiling is named first.
    expect((await read({ input_tokens: 3_000_000, deployment_paused: true }))?.verdict).toBe("user");
    // A deployment ceiling of 0 stops everything with no record needed.
    expect((await read({}, budget(0.3, 0)))?.verdict).toBe("deployment");
    expect((await read({}, budget(0, 0.6)))?.verdict).toBe("user");
    // Counts sent as digit strings are read the same.
    expect((await read({ input_tokens: "3000000" }))?.verdict).toBe("user");
  });

  it.each([
    ["an error", { data: null, error: { message: "x" } }],
    ["no row (signed out)", { data: [], error: null }],
    ["a negative count", { data: [row({ input_tokens: -1 })], error: null }],
    ["a count that is not whole", { data: [row({ output_tokens: 1.5 })], error: null }],
    ["a missing bit", { data: [{ input_tokens: 0, output_tokens: 0, embedding_tokens: 0 }], error: null }],
    ["two rows", { data: [row(), row()], error: null }],
  ])("answers null for %s", async (_name, answer) => {
    expect(await readOwnBudget(client(() => answer).client, budget(0.3, 0.6), 100)).toBeNull();
  });

  it("answers null when the call throws", async () => {
    const db = client(() => {
      throw new Error("down");
    });
    expect(await readOwnBudget(db.client, budget(0.3, 0.6), 100)).toBeNull();
  });
});
