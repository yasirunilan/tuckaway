import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { BudgetSettings, BudgetVerdict } from "@/lib/ai/budget";

import { nextUtcMidnight } from "./args";
import { reached, spendUnits } from "./lines";
import { importPace, readPerItem, tokenCount, type ImportPace, type PerItem } from "./pace";

// The signed-in user's side of the daily AI ceiling (USE-38), read through
// `ai_budget_for_me` with their own session. The function takes no argument:
// it returns the caller's own token counts for the UTC day and one bit, that
// the worker recorded the AI provider saying the account is out of credit.
// The verdict is worked out here, from those and the app's own settings.
// Never the service key, and never another account's figure.

const rowSchema = z.object({
  input_tokens: tokenCount,
  output_tokens: tokenCount,
  embedding_tokens: tokenCount,
  credit_out: z.boolean(),
});

/**
 * `verdict`: whether the user's own ceiling is reached. `importsHeld`:
 * whether their spend has reached 80% of it, so imported images wait
 * (USE-56). Both are drawn exactly, as the database draws them (USE-76).
 * `usage`: the counts they were drawn from. `spentUsd`: the spend in
 * dollars, rounded down to four decimal places (USE-80), for display only;
 * it decides nothing. `creditOut`: the AI
 * provider said the deployment's account cannot pay, which holds every user
 * back and is never counted against anyone's ceiling.
 */
export type OwnBudget = { verdict: BudgetVerdict; importsHeld: boolean; usage: OwnUsage; spentUsd: number; creditOut: boolean };

/** The caller's counts and the credit bit, as the database sent them. */
export type OwnUsage = { inputTokens: number; outputTokens: number; embeddingTokens: number; creditOut: boolean };

/**
 * The caller's verdict, from their own counts and their own ceiling only.
 * Throws `RangeError` for a count or a setting the lines cannot be drawn
 * from; `readOwnBudget` then answers null, and nothing is called.
 */
export function ownVerdict(usage: OwnUsage, budget: BudgetSettings): OwnBudget {
  return {
    verdict: reached(usage, budget, "whole") ? "user" : "open",
    importsHeld: reached(usage, budget, "imports"),
    usage,
    spentUsd: spentDown(spendUnits(usage, budget.prices)),
    creditOut: usage.creditOut,
  };
}

/** Spend units (10⁻¹⁸ $) in a ten-thousandth of a dollar. */
const UNITS_PER_TEN_THOUSANDTH = 10n ** 14n;

/**
 * Spend in dollars, rounded down to four decimal places, the most a screen
 * shows (USE-80, the owner's decision of 8 December 2026). Rounded to the
 * nearest, one token under a line could show the line's amount while the
 * line is not reached. The cut is made on whole units, so it is exact; the
 * one division after it gives the nearest number to a four-place decimal,
 * which prints as that decimal.
 */
function spentDown(units: bigint): number {
  return Number(units / UNITS_PER_TEN_THOUSANDTH) / 10_000;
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
 * `user` their own ceiling is reached, until `resumesAt` at the latest;
 * `off` their ceiling is 0, so descriptions are switched off rather than
 * paused; `credit` the AI provider said the deployment's account is out of
 * credit, which holds every user back until credit is added; `imports`
 * their spend has reached 80% of their ceiling, so imported images wait
 * until `resumesAt` at the latest while everything else is still read
 * (USE-56). `resumesAt`, the next UTC midnight as an ISO time for the page to
 * show in the browser's time zone, is the latest either pause lasts, not
 * when reading starts: a raised limit or a lower price ends it at the next
 * worker run, and reading then starts at the first run after (USE-69). It is
 * null except for `user` and `imports`. `importPace`, only
 * when it was asked for: how many imported images today and a whole day
 * hold, or null when there is no number to give. No price and no total is
 * ever sent.
 */
export type BudgetStatus = {
  spentUsd: number;
  ceilingUsd: number;
  paused: null | "user" | "off" | "credit" | "imports";
  resumesAt: string | null;
  importPace?: ImportPace | null;
};

/** Read the import pace too (USE-56), for this user, once `when` says it is wanted. */
export type PaceRequest = { userId: string; when?: PromiseLike<boolean> };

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
  pace: PaceRequest | null = null,
): Promise<BudgetStatus | null> {
  let budget: BudgetSettings;
  try {
    budget = await settings();
  } catch {
    return null;
  }
  // Beside the status read, not after it: the pace's two reads need only the settings.
  const perItem = pace
    ? Promise.resolve(pace.when ?? true).then((wanted) => (wanted ? readPerItem(supabase, pace.userId, budget.typicalImageTokens, now, timeoutMs) : undefined))
    : Promise.resolve(undefined);
  const [own, tokens] = await Promise.all([readOwnBudget(supabase, budget, timeoutMs), perItem.catch(() => undefined)]);
  return own ? toBudgetStatus(own, budget, now, tokens) : null;
}

/**
 * `readBudgetStatus` with the deployment's own settings, for pages and routes
 * that hold no AI code of their own. The settings code is loaded only when
 * this runs, so those routes do not load it before they answer.
 */
export function readOwnBudgetStatus(supabase: SupabaseClient, now: number, pace: PaceRequest | null = null): Promise<BudgetStatus | null> {
  return readBudgetStatus(supabase, async () => (await import("@/lib/ai/budget")).readBudgetSettings(), now, undefined, pace);
}

/**
 * The status for a screen. Given `perItem`, it also carries the import pace;
 * without, it has no `importPace` field at all.
 */
export function toBudgetStatus(own: OwnBudget, budget: BudgetSettings, now: number, perItem?: PerItem): BudgetStatus {
  // "off" first: with a ceiling of 0 nothing would be read even with credit.
  // Then credit, which no midnight lifts. Then the user's own ceiling, then
  // its share for imports, both drawn exactly as the worker's check draws them.
  const paused =
    budget.userCeilingUsd === 0
      ? "off"
      : own.creditOut
        ? "credit"
        : own.verdict === "user"
          ? "user"
          : own.importsHeld
            ? "imports"
            : null;
  const status: BudgetStatus = {
    spentUsd: own.spentUsd,
    ceilingUsd: budget.userCeilingUsd,
    paused,
    resumesAt: paused === "user" || paused === "imports" ? nextUtcMidnight(now).toISOString() : null,
  };
  if (perItem) {
    status.importPace = importPace({ budget, usage: own.usage, creditOut: own.creditOut }, perItem);
  }
  return status;
}
