import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { BudgetPrices } from "@/lib/ai/budget";
import type { ItemTokens } from "@/lib/ai/prices";

import { lineUnits, roomUsd, unitsToUsd, type LineBudget, type LineTokens } from "./lines";

// How many imported images a day's share of the ceiling reads (USE-56), for
// the screens' "may take about 2 days". Worked out again for every page drawn
// and every import check, from the current prices and ceiling and the
// owner's own recent use, read with their own session. Never stored, and
// never sent as money: only whole numbers of images leave the server.

/**
 * `today`: how many more imported images today's room holds. `perDay`: how
 * many a whole day's share holds. `basis`: the owner's own tokens per
 * described item over the last 7 UTC days, or a typical screenshot while
 * they have fewer than 20 (decision 87).
 */
export type ImportPace = { today: number; perDay: number; basis: "own" | "typical" };

/** The tokens one described item takes, and where that figure came from. */
export type PerItem = { tokens: ItemTokens; basis: ImportPace["basis"] };

/** Descriptions the owner needs in the window before their own average is used. */
export const MIN_OWN_DESCRIPTIONS = 20;
/** The window, in UTC days, today included. */
export const PACE_DAYS = 7;
/** The largest count of images a pace carries. The browser refuses more. */
export const PACE_MAX = 1_000_000;

// A count is a whole number of tokens. PostgREST sends bigint as a JSON
// number; a string of digits is accepted in case a setting changes that.
export const tokenCount = z
  .union([z.number().int(), z.string().regex(/^\d{1,18}$/)])
  .transform(Number)
  .pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER));

const usageRow = z.object({ ai_input_tokens: tokenCount, ai_output_tokens: tokenCount, embedding_tokens: tokenCount });

const costOf = (tokens: ItemTokens, prices: BudgetPrices) => (tokens.input * prices.describeInput + tokens.output * prices.describeOutput + tokens.embed * prices.embed) / 1_000_000;

/** Whole images, rounded up: a check comes before its call, so the last one let through may cross the line. */
const images = (usd: number, cost: number) => Math.min(PACE_MAX, Math.ceil(usd / cost));

/**
 * The pace for a user's counts today, or null when there is no number to
 * give: the ceiling is 0 (reading is off), the AI credit has run out, or an
 * image costs nothing, so the limit never holds imports back. Today's room
 * is 0 exactly when the import line is reached, as the worker's check finds
 * it (USE-76); the dollars after that are an estimate.
 */
export function importPace(state: { budget: LineBudget; usage: LineTokens; creditOut: boolean }, perItem: PerItem): ImportPace | null {
  if (state.creditOut) return null;
  const share = lineUnits(state.budget.userCeilingUsd, "imports");
  const cost = costOf(perItem.tokens, state.budget.prices);
  if (share === 0n || !(cost > 0) || !Number.isFinite(cost)) return null;
  const room = roomUsd(state.usage, state.budget, "imports");
  return { today: room > 0 ? images(room, cost) : 0, perDay: Math.max(1, images(unitsToUsd(share), cost)), basis: perItem.basis };
}

/** The UTC days after today that `waiting` imported images need: 0 when they fit in today's room. */
export function daysLeft(waiting: number, pace: ImportPace): number {
  if (waiting <= pace.today) return 0;
  return Math.ceil((waiting - pace.today) / pace.perDay);
}

/** The first UTC day of the window that ends today, as a midnight. */
function windowStart(now: number): Date {
  const day = new Date(now);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() - (PACE_DAYS - 1)));
}

/**
 * The owner's own tokens per described item over the last 7 UTC days: the
 * sum of their usage rows for those days over the count of their
 * descriptions made in them. The typical screenshot instead when they have
 * fewer than 20, or when either read fails or takes too long: there is
 * still a pace. Both reads use the caller's own session and name their own
 * user, so row-level security and the filter agree. Never throws.
 */
export async function readPerItem(supabase: SupabaseClient, userId: string, typical: Readonly<ItemTokens>, now: number, timeoutMs = 5000): Promise<PerItem> {
  const fallback: PerItem = { tokens: { ...typical }, basis: "typical" };
  try {
    const start = windowStart(now);
    const [usage, described] = await Promise.all([
      supabase
        .from("usage")
        .select("ai_input_tokens, ai_output_tokens, embedding_tokens")
        .eq("user_id", userId)
        .gte("day", start.toISOString().slice(0, 10))
        .abortSignal(AbortSignal.timeout(timeoutMs)),
      supabase
        .from("item_content")
        .select("item_id", { count: "exact", head: true })
        .eq("user_id", userId)
        .gte("created_at", start.toISOString())
        .abortSignal(AbortSignal.timeout(timeoutMs)),
    ]);
    // The errors are dropped unread, as everywhere else.
    if (usage.error || described.error) return fallback;
    const count = described.count;
    if (typeof count !== "number" || !Number.isInteger(count) || count < MIN_OWN_DESCRIPTIONS) return fallback;
    const rows = z.array(usageRow).max(PACE_DAYS + 1).safeParse(usage.data);
    if (!rows.success) return fallback;
    const sum = (pick: (row: z.infer<typeof usageRow>) => number) => rows.data.reduce((total, row) => total + pick(row), 0);
    return {
      tokens: { input: sum((row) => row.ai_input_tokens) / count, output: sum((row) => row.ai_output_tokens) / count, embed: sum((row) => row.embedding_tokens) / count },
      basis: "own",
    };
  } catch {
    return fallback;
  }
}
