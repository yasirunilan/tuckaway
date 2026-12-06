import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { BudgetSettings, BudgetVerdict } from "@/lib/ai/budget";

import { budgetArgs, nextUtcMidnight } from "./args";

// The signed-in user's side of the daily AI ceiling (USE-38): their own spend
// today and the verdict, read through `ai_budget_for_me` with their own
// session. Never the service key, never another account's figure, and never
// the deployment's total.

const rowSchema = z.object({
  verdict: z.enum(["open", "user", "deployment"]),
  // PostgREST sends numeric as a JSON number; a string is accepted in case a
  // setting changes that.
  spent_usd: z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/)]).transform(Number).pipe(z.number().finite().nonnegative()),
});

export type OwnBudget = { verdict: BudgetVerdict; spentUsd: number };

/** The caller's verdict and spend, or null when the database did not answer usefully. Never throws. */
export async function readOwnBudget(supabase: SupabaseClient, budget: BudgetSettings, timeoutMs: number): Promise<OwnBudget | null> {
  try {
    const { data, error } = await supabase.rpc("ai_budget_for_me", budgetArgs(budget)).abortSignal(AbortSignal.timeout(timeoutMs));
    // The error is dropped unread, as everywhere else.
    if (error) return null;
    const rows = z.array(rowSchema).length(1).safeParse(data);
    if (!rows.success) return null;
    return { verdict: rows.data[0].verdict, spentUsd: rows.data[0].spent_usd };
  } catch {
    return null;
  }
}

/**
 * What the owner's screens are sent about the ceiling. `spentUsd` is the
 * caller's own spend today and `ceilingUsd` their own ceiling. `paused` says
 * which ceiling holds descriptions back; the deployment's comes with no
 * amount of its own (threat 111). `off`: the ceiling that holds them back is
 * set to 0, so descriptions are switched off rather than paused, and nothing
 * resumes at midnight. `resumesAt` is the next UTC midnight as an ISO time,
 * for the page to show in the browser's time zone; null when nothing is
 * paused or it is off. No price and no total is ever sent.
 */
export type BudgetStatus = {
  spentUsd: number;
  ceilingUsd: number;
  paused: null | "user" | "deployment" | "off";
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
  const ceiling = own.verdict === "user" ? budget.userCeilingUsd : budget.deploymentCeilingUsd;
  const paused = own.verdict === "open" ? null : ceiling === 0 ? "off" : own.verdict;
  return {
    // Four decimal places are plenty for a screen, and keep float noise out.
    spentUsd: Math.round(own.spentUsd * 10_000) / 10_000,
    ceilingUsd: budget.userCeilingUsd,
    paused,
    resumesAt: paused === "user" || paused === "deployment" ? nextUtcMidnight(now).toISOString() : null,
  };
}
