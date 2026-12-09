import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { readBudgetSettings, type BudgetSettings } from "@/lib/ai/budget";

import { lineUnits, settingUnits } from "./lines";
import { formatSpend, formatUsd, noticeText } from "./notice";
import { mayCall, ownVerdict, readOwnBudget, toBudgetStatus, type OwnUsage } from "./status";

const TYPICAL = { input: 6000, output: 2000, embed: 1000 };
const NOW = Date.parse("2026-12-06T15:30:00Z");
const MIDNIGHT = "2026-12-07T00:00:00.000Z";
const budget = (user: number): BudgetSettings => ({ userCeilingUsd: user, prices: { describeInput: 0.1, describeOutput: 0.5, embed: 0.02 }, appCeilingUsd: 1000, typicalImageTokens: TYPICAL });

// Every status starts from token counts, as the database sends them: at
// these prices 100,000 input tokens are $0.01 and 100,000 output tokens $0.05.
const usage = (change: Partial<OwnUsage> = {}): OwnUsage => ({ inputTokens: 0, outputTokens: 0, embeddingTokens: 0, creditOut: false, ...change });
const status = (change: Partial<OwnUsage>, settings: BudgetSettings, perItem?: Parameters<typeof toBudgetStatus>[3]) => toBudgetStatus(ownVerdict(usage(change), settings), settings, NOW, perItem);

describe("toBudgetStatus", () => {
  it("is not paused while open, with the caller's own spend, rounded down to four places, and ceiling", () => {
    // $0.1234568: rounded down since USE-80.
    expect(status({ inputTokens: 1_234_568 }, budget(0.3))).toEqual({ spentUsd: 0.1234, ceilingUsd: 0.3, paused: null, resumesAt: null });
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

  // USE-100: the whole app's ceiling, from the bits ai_budget_for_me sends.
  it("ranks the pauses off, credit, app, user, app_imports, imports (the designer's order)", () => {
    const atCeiling = { outputTokens: 600_000 };
    const at80 = { outputTokens: 480_000 };
    expect(status({ appPaused: true, creditOut: true }, budget(0)).paused).toBe("off");
    expect(status({ appPaused: true, creditOut: true }, budget(0.3)).paused).toBe("credit");
    expect(status({ appPaused: true, ...atCeiling }, budget(0.3)).paused).toBe("app");
    expect(status({ appQuota: true, ...atCeiling }, budget(0.3)).paused).toBe("app");
    expect(status({ appHeldImports: true, ...atCeiling }, budget(0.3)).paused).toBe("user");
    expect(status({ appHeldImports: true, ...at80 }, budget(0.3)).paused).toBe("app_imports");
    expect(status({ ...at80 }, budget(0.3)).paused).toBe("imports");
  });

  it("is off when the whole app's ceiling is 0", () => {
    expect(status({}, { ...budget(0.3), appCeilingUsd: 0 })).toEqual({ spentUsd: 0, ceilingUsd: 0.3, paused: "off", resumesAt: null });
  });

  it("pauses the app's reading until the next UTC midnight, and the gateway's budget with no time", () => {
    expect(status({ appPaused: true }, budget(0.3))).toEqual({ spentUsd: 0, ceilingUsd: 0.3, paused: "app", resumesAt: MIDNIGHT });
    expect(status({ appHeldImports: true }, budget(0.3))).toEqual({ spentUsd: 0, ceilingUsd: 0.3, paused: "app_imports", resumesAt: MIDNIGHT });
    // The gateway's own budget resets by itself, at a time the app does not know.
    expect(status({ appQuota: true }, budget(0.3))).toEqual({ spentUsd: 0, ceilingUsd: 0.3, paused: "app", resumesAt: null });
    expect(status({ appQuota: true, appPaused: true }, budget(0.3)).resumesAt).toBeNull();
  });

  it("allows no paid call while the whole app is at its ceiling or the gateway refuses, and allows one at the app's 80%", () => {
    expect(mayCall(ownVerdict(usage({ appPaused: true }), budget(0.3)))).toBe(false);
    expect(mayCall(ownVerdict(usage({ appQuota: true }), budget(0.3)))).toBe(false);
    expect(mayCall(ownVerdict(usage({ appHeldImports: true }), budget(0.3)))).toBe(true);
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
  const QA: BudgetSettings = { userCeilingUsd: 0.3, prices: { describeInput: 0.15, describeOutput: 0.6, embed: 0.03 }, appCeilingUsd: 1000, typicalImageTokens: TYPICAL };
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

// USE-80: the spend shown rounds down (the owner's decision of 8 December
// 2026), so a line's amount is never shown before the line is reached.
// Rounded to the nearest, one token under the ceiling showed "$0.30 of your
// $0.30" while reading went on.
describe("the spend shown, one token under a line (USE-80)", () => {
  const QA: BudgetSettings = { userCeilingUsd: 0.3, prices: { describeInput: 0.15, describeOutput: 0.6, embed: 0.03 }, appCeilingUsd: 1000, typicalImageTokens: TYPICAL };
  const AT_80 = { inputTokens: 20_731, outputTokens: 392_883, embeddingTokens: 38_685 };
  const AT_100 = { inputTokens: 202_874, outputTokens: 442_126, embeddingTokens: 143_110 };
  const shown = (tokens: Partial<OwnUsage>, settings = QA) => toBudgetStatus(ownVerdict(usage(tokens), settings), settings, NOW);
  const oneUnder = (tokens: typeof AT_80) => ({ ...tokens, embeddingTokens: tokens.embeddingTokens - 1 });

  it("never shows the ceiling's amount one token under the ceiling", () => {
    const status = shown(oneUnder(AT_100));
    expect(status.paused).toBe("imports");
    expect(status.spentUsd).toBe(0.2999);
    const line2 = noticeText(status, "imports", { place: "home" }, NOW, false).line2;
    expect(line2).toContain("Today's AI use: $0.29 of your $0.30.");
    expect(line2).not.toContain("$0.30 of your $0.30");
  });

  it("never shows the 80% line's amount one token under it", () => {
    const status = shown(oneUnder(AT_80));
    expect(status.paused).toBeNull();
    expect(status.spentUsd).toBe(0.2399);
    expect(formatSpend(status.spentUsd, status.ceilingUsd)).toBe("$0.23");
  });

  it("shows each line's amount once it is reached", () => {
    const imports = shown(AT_80);
    expect(noticeText(imports, "imports", { place: "home" }, NOW, false).line2).toContain("Today's AI use: $0.24 of your $0.30.");
    const user = shown(AT_100);
    expect(noticeText(user, "user", { place: "home" }, NOW, false).line2).toContain("Today's AI use: $0.30 of your $0.30 daily limit.");
  });

  // At these prices 1,000 input tokens are $0.0001.
  it.each([
    [0.005, 49_999, "$0.004", "$0.005"],
    [0.0005, 4_999, "$0.0004", "$0.0005"],
    [0.3, 2_999_999, "$0.29", "$0.30"],
  ])("one input token under a ceiling of %s shows its spend, %i tokens, as %s, under %s", (ceiling, tokens, under, at) => {
    const settings = budget(ceiling);
    const below = shown({ inputTokens: tokens }, settings);
    expect(below.paused).not.toBe("user");
    expect(formatSpend(below.spentUsd, ceiling)).toBe(under);
    const at100 = shown({ inputTokens: tokens + 1 }, settings);
    expect(at100.paused).toBe("user");
    expect(formatSpend(at100.spentUsd, ceiling)).toBe(at);
  });

  it("rounds down exactly at the largest ceiling, with no floating point error", () => {
    const settings: BudgetSettings = { ...budget(1000), prices: { describeInput: 0, describeOutput: 1000, embed: 0 } };
    const below = shown({ outputTokens: 999_999 }, settings);
    expect(below.paused).toBe("imports");
    expect(formatSpend(below.spentUsd, 1000)).toBe("$999.99");
    expect(formatSpend(shown({ outputTokens: 1_000_000 }, settings).spentUsd, 1000)).toBe("$1000.00");
  });

  // USE-81: the finest ceiling the settings take. With 0.30005, allowed
  // before, the paused notice read "$0.3000 of your $0.3001".
  it("shows a ceiling of four places as it is, with spend under it until it is reached", () => {
    const settings: BudgetSettings = { ...budget(0.3001), prices: { describeInput: 1, describeOutput: 0, embed: 0 } };
    const under = shown({ inputTokens: 300_099 }, settings);
    expect(under.paused).toBe("imports");
    expect(noticeText(under, "imports", { place: "home" }, NOW, false).line2).toContain("Today's AI use: $0.3000 of your $0.3001.");
    const at = shown({ inputTokens: 300_100 }, settings);
    expect(at.paused).toBe("user");
    expect(noticeText(at, "user", { place: "home" }, NOW, false).line2).toContain("Today's AI use: $0.3001 of your $0.3001 daily limit.");
  });

  // Since USE-81 the ceiling has at most four decimal places, so neither side
  // needs a clamp: spend is cut to the places the ceiling is shown with.
  it("shows spend under the ceiling just under it, and at or over it once reached, for every ceiling the settings take", () => {
    const random = seeded(81);
    const steps = (text: string) => BigInt(text.slice(1).replace(".", ""));
    let checked = 0;
    for (let i = 0; i < 5_000; i++) {
      const places = 1 + Math.floor(random() * 4);
      // A last digit that is not 0, so the ceiling has exactly `places` decimals, under $1000.
      const scaled = Math.floor((random() * 10 ** (places + 3)) / 10) * 10 + 1 + Math.floor(random() * 9);
      const text = `${Math.floor(scaled / 10 ** places)}.${String(scaled % 10 ** places).padStart(places, "0")}`;
      // Read as the app reads it, so only a ceiling it takes is checked.
      const ceiling = readBudgetSettings({ AI_DAILY_CEILING_PER_USER_USD: text }).userCeilingUsd;
      // A price from $0.000001 to $1000 per million tokens, so the token count stays a safe integer.
      const price = (1 + Math.floor(random() * 1_000_000)) / 10 ** (3 + Math.floor(random() * 4));
      if (!isSetting(price)) continue;
      const settings: BudgetSettings = { ...budget(ceiling), prices: { describeInput: price, describeOutput: 0, embed: 0 } };
      const limit = formatUsd(ceiling, ceiling);
      // Shown as written, with at least two places, as money is.
      expect(limit).toBe(`$${places === 1 ? `${text}0` : text}`);
      // The most tokens that stay under the ceiling, and the fewest that reach it, worked out exactly.
      const line = lineUnits(ceiling, "whole");
      const under = Number((line - 1n) / settingUnits(price));
      const below = shown({ inputTokens: under }, settings);
      expect(below.paused).not.toBe("user");
      const spend = formatSpend(below.spentUsd, ceiling);
      expect(steps(spend) < steps(limit), `${under} tokens at $${price}/Mtok under ${text}: ${spend} of ${limit}`).toBe(true);
      if (below.paused === "imports") {
        expect(noticeText(below, "imports", { place: "home" }, NOW, false).line2).toContain(`Today's AI use: ${spend} of your ${limit}.`);
      }
      const at = shown({ inputTokens: under + 1 }, settings);
      expect(at.paused).toBe("user");
      const atSpend = formatSpend(at.spentUsd, ceiling);
      expect(steps(atSpend) >= steps(limit), `${under + 1} tokens at $${price}/Mtok at ${text}: ${atSpend} of ${limit}`).toBe(true);
      expect(noticeText(at, "user", { place: "home" }, NOW, false).line2).toContain(`Today's AI use: ${atSpend} of your ${limit} daily limit.`);
      checked++;
    }
    expect(checked).toBeGreaterThan(4_000);
  });
});

/** Whether the app accepts `value` as a setting today. */
function isSetting(value: number): boolean {
  try {
    settingUnits(value);
    return true;
  } catch {
    return false;
  }
}

/** A small seeded generator (mulberry32), so a failing case can be found again. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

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

const row = (change: Record<string, unknown> = {}) => ({ input_tokens: 0, output_tokens: 0, embedding_tokens: 0, credit_out: false, app_paused: false, app_held_imports: false, app_quota: false, ...change });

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
    expect(await read({ credit_out: true })).toEqual({
      verdict: "open",
      importsHeld: false,
      usage: usage({ creditOut: true, appPaused: false, appHeldImports: false, appQuota: false }),
      spentUsd: 0,
      creditOut: true,
      app: null,
    });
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
