import "server-only";

import type { createClient } from "@/lib/supabase/server";

type SessionClient = Awaited<ReturnType<typeof createClient>>;

/** Only a database error code is logged, never a value. */
export function logSettingFailure(what: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`${what} failed: ${typeof code === "string" && /^[A-Za-z0-9_]{1,20}$/.test(code) ? code : "unknown"}`);
}

/**
 * The owner's "Don't analyze new items" setting, read with their own session
 * client, so the database rules decide what is reached; the filter by user is
 * a second lock. No row means the setting was never changed: off. Null when it
 * could not be read, which a screen must never draw as "off".
 *
 * Not a server function: it takes a user id, so it must only ever be called
 * with the id of a session that has already been checked.
 */
export async function readSkipAiByDefault(supabase: SessionClient, userId: string): Promise<boolean | null> {
  try {
    const { data, error } = await supabase.from("user_settings").select("skip_ai_by_default").eq("user_id", userId).maybeSingle();
    if (error) {
      logSettingFailure("Setting read", error);
      return null;
    }
    if (data === null) return false;
    const value: unknown = data.skip_ai_by_default;
    return typeof value === "boolean" ? value : null;
  } catch (error) {
    logSettingFailure("Setting read", error);
    return null;
  }
}
