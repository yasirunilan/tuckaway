import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { BudgetSettings, BudgetVerdict } from "@/lib/ai/budget";

import { nextUtcMidnight } from "./args";

// The signed-in user's side of the daily AI ceiling (USE-38), read through
// `ai_budget_for_me` with their own session. The function takes no argument:
// it returns the caller's own token counts for the UTC day and one bit, that
// the worker recorded the AI provider saying the account is out of credit.
// The verdict is worked out here, from those and the app's own settings.
// Never the service key, and never another account's figure.

// A count is a whole number of tokens. PostgREST sends bigint as a JSON
// number; a string of digits is accepted in case a setting changes that.
const count = z.union([z.number().int(), z.string().regex(/^\d{1,18}$/)]).transform(Number).pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER));

const rowSchema = z.object({
  input_tokens: count,
  output_tokens: count,
  embedding_tokens: count,
  credit_out: z.boolean(),
});

/**
 * `verdict`: whether the user's own ceiling is reached. `creditOut`: the AI
 * provider said the deployment's account cannot pay, which holds every user
 * back and is never counted against anyone's ceiling.
 */
export type OwnBudget = { verdict: BudgetVerdict; spentUsd: number; creditOut: boolean };

/** The caller's counts and the credit bit, as the database sent them. */
export type OwnUsage = { inputTokens: number; outputTokens: number; embeddingTokens: number; creditOut: boolean };

/** The caller's verdict, from their own counts and their own ceiling only. */
export function ownVerdict(usage: OwnUsage, budget: BudgetSettings): OwnBudget {
  const { prices } = budget;
  const spentUsd = (usage.inputTokens * prices.describeInput + usage.outputTokens * prices.describeOutput + usage.embeddingTokens * prices.embed) / 1_000_000;
  return { verdict: spentUsd >= budget.userCeilingUsd ? "user" : "open", spentUsd, creditOut: usage.creditOut };
}

/** Whether a paid call may be made for the caller: under their ceiling, and credit not run out. */
export const mayCall = (own: OwnBudget) => own.verdict === "open" && !own.creditOut;

/** The caller's verdict and spend, or null when the database did not answer usefully. Never throws. */
export async function readOwnBudget(supabase: SupabaseClient, budget: BudgetSettings, timeoutMs: number): Promise<OwnBudget | null> {
  try {
    // No argument: nothing sent here can change what the database reveals.
    const { data, error } = await supabase.rpc("ai_budget_for_me").abortSignal(AbortSignal.timeout(timeoutMs));
    // The error is dropped unread, as everywhere else.
    if (error) return null;
    const rows = z.array(rowSchema).length(1).safeParse(data);
    if (!rows.success) return null;
    const row = rows.data[0];
    return ownVerdict({ inputTokens: row.input_tokens, outputTokens: row.output_tokens, embeddingTokens: row.embedding_tokens, creditOut: row.credit_out }, budget);
  } catch {
    return null;
  }
}

/**
 * What the owner's screens are sent about the ceiling. `spentUsd` is the
 * caller's own spend today and `ceilingUsd` their own ceiling. `paused`:
 * `user` their own ceiling is reached, until `resumesAt`, the next UTC
 * midnight as an ISO time, for the page to show in the browser's time zone;
 * `off` their ceiling is 0, so descriptions are switched off rather than
 * paused; `credit` the AI provider said the deployment's account is out of
 * credit, which holds every user back until credit is added. `resumesAt` is
 * null except for `user`. No price and no total is ever sent.
 */
export type BudgetStatus = {
  spentUsd: number;
  ceilingUsd: number;
  paused: null | "user" | "off" | "credit";
  resumesAt: string | null;
};

/**
 * The caller's status for a screen, read with their own session, or null
 * when the settings are wrong or the database did not answer: the screens
 * then show no notice. Never throws.
 */
export async function readBudgetStatus(
  supabase: SupabaseClient,
  settings: () => BudgetSettings | Promise<BudgetSettings>,
  now: number,
  timeoutMs = 5000,
): Promise<BudgetStatus | null> {
  let budget: BudgetSettings;
  try {
    budget = await settings();
  } catch {
    return null;
  }
  const own = await readOwnBudget(supabase, budget, timeoutMs);
  return own ? toBudgetStatus(own, budget, now) : null;
}

/**
 * `readBudgetStatus` with the deployment's own settings, for pages and routes
 * that hold no AI code of their own. The settings code is loaded only when
 * this runs, so those routes do not load it before they answer.
 */
export function readOwnBudgetStatus(supabase: SupabaseClient, now: number): Promise<BudgetStatus | null> {
  return readBudgetStatus(supabase, async () => (await import("@/lib/ai/budget")).readBudgetSettings(), now);
}

export function toBudgetStatus(own: OwnBudget, budget: BudgetSettings, now: number): BudgetStatus {
  // "off" first: with a ceiling of 0 nothing would be read even with credit.
  // Then credit, which no midnight lifts. Then the user's own ceiling.
  const paused = budget.userCeilingUsd === 0 ? "off" : own.creditOut ? "credit" : own.verdict === "user" ? "user" : null;
  return {
    // Four decimal places are plenty for a screen, and keep float noise out.
    spentUsd: Math.round(own.spentUsd * 10_000) / 10_000,
    ceilingUsd: budget.userCeilingUsd,
    paused,
    resumesAt: paused === "user" ? nextUtcMidnight(now).toISOString() : null,
  };
}
