import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { BudgetSettings } from "@/lib/ai/budget";

import { mayCall, readOwnBudget, toBudgetStatus } from "./status";

const TYPICAL = { input: 6000, output: 2000, embed: 1000 };
const NOW = Date.parse("2026-12-06T15:30:00Z");
const MIDNIGHT = "2026-12-07T00:00:00.000Z";
const budget = (user: number): BudgetSettings => ({ userCeilingUsd: user, prices: { describeInput: 0.1, describeOutput: 0.5, embed: 0.02 }, typicalImageTokens: TYPICAL });

describe("toBudgetStatus", () => {
  it("is not paused while open, with the caller's own spend and ceiling", () => {
    expect(toBudgetStatus({ verdict: "open", spentUsd: 0.123456789, creditOut: false }, budget(0.3), NOW)).toEqual({ spentUsd: 0.1235, ceilingUsd: 0.3, paused: null, resumesAt: null });
  });

  it("is paused by the user's own ceiling until the next UTC midnight", () => {
    expect(toBudgetStatus({ verdict: "user", spentUsd: 0.3, creditOut: false }, budget(0.3), NOW)).toEqual({ spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: MIDNIGHT });
  });

  it("is off, with no time to resume, when the ceiling is 0, even with credit run out", () => {
    expect(toBudgetStatus({ verdict: "user", spentUsd: 0, creditOut: false }, budget(0), NOW)).toEqual({ spentUsd: 0, ceilingUsd: 0, paused: "off", resumesAt: null });
    expect(toBudgetStatus({ verdict: "user", spentUsd: 0, creditOut: true }, budget(0), NOW).paused).toBe("off");
  });

  it("says the credit has run out, with no time, whatever the user's own spend", () => {
    expect(toBudgetStatus({ verdict: "open", spentUsd: 0.01, creditOut: true }, budget(0.3), NOW)).toEqual({ spentUsd: 0.01, ceilingUsd: 0.3, paused: "credit", resumesAt: null });
    // Their own ceiling is reached too: credit is what midnight will not lift.
    expect(toBudgetStatus({ verdict: "user", spentUsd: 0.3, creditOut: true }, budget(0.3), NOW).paused).toBe("credit");
  });

  // USE-56: imported images wait at 80% of the ceiling.
  it("holds imports from exactly 80% of the ceiling until the next UTC midnight, and not just under it", () => {
    expect(toBudgetStatus({ verdict: "open", spentUsd: 0.24, creditOut: false }, budget(0.3), NOW)).toEqual({ spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: MIDNIGHT });
    expect(toBudgetStatus({ verdict: "open", spentUsd: 0.2399, creditOut: false }, budget(0.3), NOW).paused).toBeNull();
  });

  it("ranks the pauses off, credit, user, imports", () => {
    expect(toBudgetStatus({ verdict: "open", spentUsd: 0.25, creditOut: true }, budget(0.3), NOW).paused).toBe("credit");
    expect(toBudgetStatus({ verdict: "user", spentUsd: 0.3, creditOut: false }, budget(0.3), NOW).paused).toBe("user");
    expect(toBudgetStatus({ verdict: "user", spentUsd: 0, creditOut: false }, budget(0), NOW).paused).toBe("off");
  });

  it("carries the import pace only when it was asked for, as whole images and never a price", () => {
    const own = { verdict: "open" as const, spentUsd: 0.1, creditOut: false };
    expect(toBudgetStatus(own, budget(0.3), NOW)).not.toHaveProperty("importPace");
    const status = toBudgetStatus(own, budget(0.3), NOW, { tokens: TYPICAL, basis: "typical" });
    expect(status.importPace).toEqual({ today: 87, perDay: 149, basis: "typical" });
    expect(toBudgetStatus({ ...own, creditOut: true }, budget(0.3), NOW, { tokens: TYPICAL, basis: "typical" }).importPace).toBeNull();
    expect(toBudgetStatus(own, budget(0), NOW, { tokens: TYPICAL, basis: "typical" }).importPace).toBeNull();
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
    expect(own?.spentUsd).toBeCloseTo(0.31, 10);
    expect(own?.creditOut).toBe(false);
    expect(db.asked).toEqual([{ name: "ai_budget_for_me", args: undefined }]);
  });

  it("works the verdict out from the caller's own counts and ceiling, and passes the credit bit on", async () => {
    const read = (change: Record<string, unknown>, settings = budget(0.3)) => readOwnBudget(client(() => ({ data: [row(change)], error: null })).client, settings, 100);
    expect((await read({ input_tokens: 2_999_999 }))?.verdict).toBe("open");
    expect((await read({ input_tokens: 3_000_000 }))?.verdict).toBe("user");
    expect(await read({ credit_out: true })).toEqual({ verdict: "open", spentUsd: 0, creditOut: true });
    expect((await read({}, budget(0)))?.verdict).toBe("user");
    // Counts sent as digit strings are read the same.
    expect((await read({ input_tokens: "3000000" }))?.verdict).toBe("user");
  });

  it("allows a paid call only under the ceiling and with credit", () => {
    expect(mayCall({ verdict: "open", spentUsd: 0, creditOut: false })).toBe(true);
    expect(mayCall({ verdict: "user", spentUsd: 1, creditOut: false })).toBe(false);
    expect(mayCall({ verdict: "open", spentUsd: 0, creditOut: true })).toBe(false);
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
