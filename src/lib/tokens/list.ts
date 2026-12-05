import "server-only";

import type { createClient } from "@/lib/supabase/server";

import type { TokenSummary } from "./types";

type SessionClient = Awaited<ReturnType<typeof createClient>>;

/** Only a database error code is logged. The token, its hash and the label never are. */
export function logTokenFailure(what: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`${what} failed: ${typeof code === "string" && /^[A-Za-z0-9_]{1,20}$/.test(code) ? code : "unknown"}`);
}

/**
 * The user's tokens, newest first, read with their own session client, so
 * the database rules decide what is reached; the filter by user is a second
 * lock. The hash column is not asked for, and the database would refuse it.
 * Null when the read failed.
 *
 * Not a server function: it takes a user id, so it must only ever be called
 * with the id of a session that has already been checked.
 */
export async function readTokens(supabase: SessionClient, userId: string): Promise<TokenSummary[] | null> {
  try {
    const { data, error } = await supabase
      .from("capture_tokens")
      .select("id, label, created_at, last_used_at, revoked_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .order("id");
    if (error) {
      logTokenFailure("Capture token list", error);
      return null;
    }
    return data.map((row) => ({ id: row.id, label: row.label, createdAt: row.created_at, lastUsedAt: row.last_used_at, revokedAt: row.revoked_at }));
  } catch (error) {
    logTokenFailure("Capture token list", error);
    return null;
  }
}
