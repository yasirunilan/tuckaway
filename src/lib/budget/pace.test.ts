import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { IMPORT_SHARE, importCeilingUsd } from "./args";
import { daysLeft, importPace, MIN_OWN_DESCRIPTIONS, PACE_MAX, readPerItem, type PerItem } from "./pace";

// USE-56: how many imported images a day's 80% holds, for "may take about 2
// days". Whole images, rounded up, and no number when there is none to give.

const PRICES = { describeInput: 0.1, describeOutput: 0.5, embed: 0.02 };
const TYPICAL: PerItem = { tokens: { input: 6000, output: 2000, embed: 1000 }, basis: "typical" };
const state = (change: Partial<Parameters<typeof importPace>[0]> = {}) => ({ ceilingUsd: 0.3, prices: PRICES, spentUsd: 0, creditOut: false, ...change });

describe("the share", () => {
  it("is 80% of the ceiling, with no float noise for the database's exact comparison", () => {
    expect(IMPORT_SHARE).toBe(0.8);
    expect(importCeilingUsd(0.3)).toBe(0.24);
    expect(importCeilingUsd(0)).toBe(0);
    expect(importCeilingUsd(1000)).toBe(800);
    expect(importCeilingUsd(0.000000000001)).toBe(8e-13);
  });
});

describe("importPace", () => {
  it("counts whole typical screenshots in a day's share and in today's room, rounded up", () => {
    // 6,000 × 0.1 + 2,000 × 0.5 + 1,000 × 0.02 = 1,620 per million: $0.00162 an image.
    // $0.24 / $0.00162 = 148.1, so 149; today $0.24 - $0.10 = $0.14, 86.4, so 87.
    expect(importPace(state(), TYPICAL)).toEqual({ today: 149, perDay: 149, basis: "typical" });
    expect(importPace(state({ spentUsd: 0.1 }), TYPICAL)).toEqual({ today: 87, perDay: 149, basis: "typical" });
  });

  it("uses the owner's own tokens per item, so a price change moves it at once", () => {
    const own: PerItem = { tokens: { input: 3000, output: 500, embed: 400 }, basis: "own" };
    // 300 + 250 + 8 = 558 per million.
    expect(importPace(state(), own)).toEqual({ today: 431, perDay: 431, basis: "own" });
    // 300 + 500 + 8 = 808 per million: 297.03, so 298.
    expect(importPace(state({ prices: { ...PRICES, describeOutput: 1 } }), own)).toEqual({ today: 298, perDay: 298, basis: "own" });
  });

  it("has nothing left today at 80% and above, and still a day's pace", () => {
    expect(importPace(state({ spentUsd: 0.24 }), TYPICAL)).toEqual({ today: 0, perDay: 149, basis: "typical" });
    expect(importPace(state({ spentUsd: 0.3 }), TYPICAL)).toEqual({ today: 0, perDay: 149, basis: "typical" });
    expect(importPace(state({ spentUsd: 5 }), TYPICAL)?.today).toBe(0);
  });

  it("has no number with a ceiling of 0, prices of 0, or AI credit run out", () => {
    expect(importPace(state({ ceilingUsd: 0 }), TYPICAL)).toBeNull();
    expect(importPace(state({ prices: { describeInput: 0, describeOutput: 0, embed: 0 } }), TYPICAL)).toBeNull();
    expect(importPace(state({ creditOut: true }), TYPICAL)).toBeNull();
    expect(importPace(state(), { tokens: { input: 0, output: 0, embed: 0 }, basis: "own" })).toBeNull();
  });

  it("reads at least one a day, and never more than the browser takes", () => {
    // A ceiling below the cost of one screenshot reads about one a day (threat 171).
    expect(importPace(state({ ceilingUsd: 0.001 }), TYPICAL)).toEqual({ today: 1, perDay: 1, basis: "typical" });
    expect(importPace(state({ ceilingUsd: 1000, prices: { describeInput: 0.000001, describeOutput: 0, embed: 0 } }), TYPICAL)).toEqual({ today: PACE_MAX, perDay: PACE_MAX, basis: "typical" });
  });
});

describe("daysLeft", () => {
  const pace = { today: 10, perDay: 150, basis: "typical" as const };

  it("is 0 while the rest fits in today's room", () => {
    expect(daysLeft(0, pace)).toBe(0);
    expect(daysLeft(10, pace)).toBe(0);
  });

  it("counts the UTC days after today, a part day as a whole one", () => {
    expect(daysLeft(11, pace)).toBe(1);
    expect(daysLeft(160, pace)).toBe(1);
    expect(daysLeft(161, pace)).toBe(2);
    expect(daysLeft(400, { ...pace, today: 0 })).toBe(3);
    // No upper bound: one a day makes 1,000 images 1,000 days.
    expect(daysLeft(1000, { today: 0, perDay: 1, basis: "typical" })).toBe(1000);
  });
});

/** The caller's own client, answering the usage and item_content reads. */
function client(answers: { usage?: () => unknown; described?: () => unknown }) {
  const chain = (answer: () => unknown) => {
    const link = { eq: () => link, gte: () => link, abortSignal: async () => answer() };
    return { select: () => link };
  };
  return {
    from(table: string) {
      if (table === "usage") return chain(answers.usage ?? (() => ({ data: [], error: null })));
      if (table === "item_content") return chain(answers.described ?? (() => ({ count: 0, error: null })));
      throw new Error(`unexpected table ${table}`);
    },
  } as unknown as SupabaseClient;
}

describe("readPerItem", () => {
  const NOW = Date.parse("2026-12-07T12:00:00Z");
  const week = { data: [{ ai_input_tokens: 60_000, ai_output_tokens: "20000", embedding_tokens: 10_000 }, { ai_input_tokens: 40_000, ai_output_tokens: 0, embedding_tokens: 0 }], error: null };

  it("divides the week's tokens by the week's descriptions once there are 20", async () => {
    const found = await readPerItem(client({ usage: () => week, described: () => ({ count: MIN_OWN_DESCRIPTIONS, error: null }) }), "u", TYPICAL.tokens, NOW);
    expect(found).toEqual({ tokens: { input: 5000, output: 1000, embed: 500 }, basis: "own" });
  });

  it("uses the typical screenshot with fewer than 20, and when either read fails, never throwing", async () => {
    const typical = { tokens: TYPICAL.tokens, basis: "typical" };
    expect(await readPerItem(client({ usage: () => week, described: () => ({ count: 19, error: null }) }), "u", TYPICAL.tokens, NOW)).toEqual(typical);
    expect(await readPerItem(client({ usage: () => ({ data: null, error: { message: "x" } }), described: () => ({ count: 40, error: null }) }), "u", TYPICAL.tokens, NOW)).toEqual(typical);
    expect(await readPerItem(client({ usage: () => week, described: () => ({ count: null, error: { message: "x" } }) }), "u", TYPICAL.tokens, NOW)).toEqual(typical);
    expect(await readPerItem(client({ usage: () => ({ data: [{ ai_input_tokens: -1, ai_output_tokens: 0, embedding_tokens: 0 }], error: null }), described: () => ({ count: 40, error: null }) }), "u", TYPICAL.tokens, NOW)).toEqual(typical);
    const throwing = client({
      usage: () => {
        throw new Error("network");
      },
    });
    expect(await readPerItem(throwing, "u", TYPICAL.tokens, NOW)).toEqual(typical);
  });
});
