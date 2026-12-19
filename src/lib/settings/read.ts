import "server-only";

import type { createClient } from "@/lib/supabase/server";

import type { SkipAiValue } from "./version";

type SessionClient = Awaited<ReturnType<typeof createClient>>;

/** Only a database error code is logged, never a value. */
export function logSettingFailure(what: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`${what} failed: ${typeof code === "string" && /^[A-Za-z0-9_]{1,20}$/.test(code) ? code : "unknown"}`);
}

/** A row as the database returned it, or null when it is not one. */
export function toSkipAiValue(row: unknown): SkipAiValue | null {
  const { skip_ai_by_default: value, updated_at: updatedAt } = (row ?? {}) as { skip_ai_by_default?: unknown; updated_at?: unknown };
  if (typeof value !== "boolean" || typeof updatedAt !== "string") return null;
  return { skipAiByDefault: value, updatedAt };
}

/**
 * The owner's "Don't analyze new items" setting, with when it was last
 * changed, read with their own session client, so the database rules decide
 * what is reached; the filter by user is a second lock. No row means the
 * setting was never changed: off. Null when it could not be read, which a
 * screen must never draw as "off".
 *
 * Not a server function: it takes a user id, so it must only ever be called
 * with the id of a session that has already been checked.
 */
export async function readSkipAiByDefault(supabase: SessionClient, userId: string): Promise<SkipAiValue | null> {
  try {
    const { data, error } = await supabase.from("user_settings").select("skip_ai_by_default, updated_at").eq("user_id", userId).maybeSingle();
    if (error) {
      logSettingFailure("Setting read", error);
      return null;
    }
    if (data === null) return { skipAiByDefault: false, updatedAt: null };
    return toSkipAiValue(data);
  } catch (error) {
    logSettingFailure("Setting read", error);
    return null;
  }
}

/** A database error's code when it is one, or "unknown": the code is all that is logged, never a message, which can quote a value. */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,20}$/.test(code) ? code : "unknown";
}

/**
 * Whether the owner has closed the invitation to the Play test (USE-174),
 * read with their own session client like the setting above, and in a query
 * of its own: until USE-174's migration is pushed the column is not there,
 * and a read that named it beside "Don't analyze new items" would make that
 * setting unreadable too. No row means not closed. Null when it could not be
 * read, which only hides the invitation; one line with the code is logged.
 */
export async function readPlayTestNoticeClosed(supabase: SessionClient, userId: string): Promise<boolean | null> {
  const unread = (error: unknown) => {
    console.log(JSON.stringify({ source: "settings", event: "play_test_notice", outcome: "unread", code: errorCode(error) }));
    return null;
  };
  try {
    const { data, error } = await supabase.from("user_settings").select("play_test_notice_closed").eq("user_id", userId).maybeSingle();
    if (error) return unread(error);
    if (data === null) return false;
    const closed = (data as { play_test_notice_closed?: unknown }).play_test_notice_closed;
    return typeof closed === "boolean" ? closed : unread(null);
  } catch (error) {
    return unread(error);
  }
}
