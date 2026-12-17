import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

// Each account's image allowance for its billing cycle (USE-166, decision
// 145, threat 240). The database counts it and refuses at it: the image
// route's count (`take_image_units`) and the worker's read (`file_read_budget`)
// both ask before a byte leaves storage. The app only reads it, through
// `data_budget_for_me()` with the caller's own session, to say where the
// account stands. `reached` is the server's word, never worked out here from
// the two numbers. The words are in ./data-budget-words.ts.

/**
 * What `data_budget_for_me()` says, for the signed-in account only.
 * `resetsAt` is always the next turnover, as an ISO time, for the page to
 * show in the browser's own time zone.
 */
export type DataBudget = { usedBytes: number; budgetBytes: number; resetsAt: string; reached: boolean };

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
// PostgREST sends a bigint as a number while it fits, and some drivers as text.
const bigCount = z.union([count, z.string().regex(/^\d{1,16}$/).transform(Number)]);
const instant = z.string().refine((value) => Number.isFinite(Date.parse(value)));

const row = z.object({
  used_bytes: bigCount,
  budget_bytes: bigCount,
  resets_at: instant,
  reached: z.boolean(),
});

/** One row of `data_budget_for_me()`, or null when it is not one. */
export function parseDataBudgetRow(value: unknown): DataBudget | null {
  const parsed = row.safeParse(Array.isArray(value) ? value[0] : value);
  if (!parsed.success || parsed.data.budget_bytes < 1) return null;
  return {
    usedBytes: parsed.data.used_bytes,
    budgetBytes: parsed.data.budget_bytes,
    resetsAt: new Date(Date.parse(parsed.data.resets_at)).toISOString(),
    reached: parsed.data.reached,
  };
}

const sent = z.object({ usedBytes: count, budgetBytes: count.min(1), resetsAt: instant, reached: z.boolean() });

/** A `DataBudget` as the app's own routes send it in JSON, or null. Read on the client, so it trusts nothing. */
export function parseDataBudget(value: unknown): DataBudget | null {
  const parsed = sent.safeParse(value);
  if (!parsed.success) return null;
  return { ...parsed.data, resetsAt: new Date(Date.parse(parsed.data.resetsAt)).toISOString() };
}

/** The longest the read may take before a screen goes on without it. */
export const DATA_BUDGET_TIMEOUT_MS = 5000;

/**
 * The caller's allowance, read with their own session: the function takes
 * no argument and answers for `auth.uid()` only. Null when it could not be
 * read; the screens then show nothing about it. Never throws, and logs
 * nothing: the error is dropped unread, as for `ai_budget_for_me`.
 */
export async function readDataBudget(supabase: SupabaseClient, timeoutMs: number = DATA_BUDGET_TIMEOUT_MS): Promise<DataBudget | null> {
  try {
    const { data, error } = await supabase.rpc("data_budget_for_me").abortSignal(AbortSignal.timeout(timeoutMs));
    if (error) return null;
    return parseDataBudgetRow(data);
  } catch {
    return null;
  }
}

/** The image route's error code at the allowance. Not `slow_down`: no "today's limit" words go with it. */
export const DATA_BUDGET_ERROR = "data_budget";

/** Fixed words for any client of the image route (docs/DESIGN.md, "Image allowance (USE-166)", section 8). */
export const DATA_BUDGET_MESSAGE = "This account's image allowance for this month is reached. Images can be loaded again after the time in resetsAt.";

/**
 * The image route's reply at the allowance: 429 `data_budget`, with the wait
 * as `Retry-After` and the turnover in the body. Never cached, and no byte of
 * the file: nothing was read.
 */
export function dataBudgetResponse(retryAfter: number, resetsAt: string): Response {
  return Response.json(
    { error: DATA_BUDGET_ERROR, message: DATA_BUDGET_MESSAGE, resetsAt },
    { status: 429, headers: { "cache-control": "private, no-store", "retry-after": String(retryAfter) } },
  );
}

const reply = z.object({ error: z.literal(DATA_BUDGET_ERROR), resetsAt: instant });

/** The turnover in an image route reply body that says the allowance is reached, or null for any other body. */
export function parseDataBudgetReply(body: unknown): { resetsAt: string } | null {
  const parsed = reply.safeParse(body);
  return parsed.success ? { resetsAt: new Date(Date.parse(parsed.data.resetsAt)).toISOString() } : null;
}
