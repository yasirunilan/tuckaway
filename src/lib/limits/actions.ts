"use server";

import "server-only";

import { checkCaller, type CallerRefusal } from "@/lib/auth/caller";
import { failedOrSignedOut } from "@/lib/auth/session-live";
import { createClient } from "@/lib/supabase/server";

import type { MyLimits } from "./limits";
import { readMyLimits } from "./read";

export type LimitsResult = { ok: true; value: MyLimits } | { ok: false; error: CallerRefusal | "failed" };

/**
 * The caller's limits as they stand now (USE-102): for Settings' "Try again"
 * and for the import page before it starts. Reachable by a direct request,
 * so it checks its caller itself, as the settings functions do. It reads
 * with the caller's own session: no service key is involved.
 */
export async function getMyLimits(owner: unknown): Promise<LimitsResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: caller.refused };
  const limits = await readMyLimits(await createClient());
  return limits === null ? { ok: false, error: await failedOrSignedOut() } : { ok: true, value: limits };
}
