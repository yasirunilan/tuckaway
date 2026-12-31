import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { MyLimits } from "./limits";
import { parseMyLimits } from "./my-limits";

/**
 * The signed-in account's limits, read with its own session client:
 * `my_limits()` takes no argument and answers for `auth.uid()` only. Null
 * when it could not be read. Only a database error code is logged.
 */
export async function readMyLimits(supabase: SupabaseClient): Promise<MyLimits | null> {
  try {
    const { data, error } = await supabase.rpc("my_limits");
    if (error) {
      logLimitsFailure(error);
      return null;
    }
    return parseMyLimits(data);
  } catch (error) {
    logLimitsFailure(error);
    return null;
  }
}

function logLimitsFailure(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`Limits read failed: ${typeof code === "string" && /^[A-Za-z0-9_]{1,20}$/.test(code) ? code : "unknown"}`);
}
