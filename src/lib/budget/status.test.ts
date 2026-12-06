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

  it("is off, with no time to resume, when the ceiling that holds it is 0", () => {
    expect(toBudgetStatus({ verdict: "user", spentUsd: 0 }, budget(0, 0.6), NOW)).toEqual({ spentUsd: 0, ceilingUsd: 0, paused: "off", resumesAt: null });
    expect(toBudgetStatus({ verdict: "deployment", spentUsd: 0 }, budget(0.3, 0), NOW)).toEqual({ spentUsd: 0, ceilingUsd: 0.3, paused: "off", resumesAt: null });
    // A 0 that is not the one holding it back changes nothing.
    expect(toBudgetStatus({ verdict: "user", spentUsd: 0.3 }, budget(0.3, 0), NOW).paused).toBe("user");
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

describe("readOwnBudget", () => {
  it("reads the caller's verdict and spend, naming no user", async () => {
    const db = client(() => ({ data: [{ verdict: "user", spent_usd: 0.31 }], error: null }));
    expect(await readOwnBudget(db.client, budget(0.3, 0.6), 100)).toEqual({ verdict: "user", spentUsd: 0.31 });
    expect(db.asked).toEqual([
      { name: "ai_budget_for_me", args: { p_price_input: 0.1, p_price_output: 0.5, p_price_embed: 0.02, p_user_ceiling: 0.3, p_deployment_ceiling: 0.6 } },
    ]);
  });

  it.each([
    ["an error", { data: null, error: { message: "x" } }],
    ["no row (signed out)", { data: [], error: null }],
    ["an unknown verdict", { data: [{ verdict: "maybe", spent_usd: 0 }], error: null }],
    ["a negative spend", { data: [{ verdict: "open", spent_usd: -1 }], error: null }],
    ["two rows", { data: [{ verdict: "open", spent_usd: 0 }, { verdict: "open", spent_usd: 0 }], error: null }],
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
