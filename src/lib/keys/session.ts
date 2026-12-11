import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { AccountKeyError, bytesForDatabase, keyRowFromDatabase, newWrappedCandidate, openAccountKey, requireMainKey, type AccountKey } from "@/lib/crypto";

// A signed-in account's own key (USE-134). Everything here runs with the
// session's own client, never the service key (CLAUDE.md, rule 2): row-level
// security shows the account its own row in `account_keys` and nothing else,
// and the one way to add a row is `create_account_key`, which takes no user.

/** One small read or write. A database that has not answered by now will not in time. */
export const KEY_TIMEOUT_MS = 5000;

/** The database did not answer usefully. Carries nothing from its answer. */
export class KeyStoreError extends Error {
  constructor(readonly step: "read" | "create") {
    super(`account key ${step} failed`);
    this.name = "KeyStoreError";
  }
}

const firstRow = (data: unknown) => (Array.isArray(data) ? data[0] : data);

/**
 * The account's key. With `create`, an account that has none gets one: a new
 * key is offered to `create_account_key`, which keeps the first key the
 * account was ever offered, and the key the database returns is opened, never
 * the one offered. Null only without `create`, for an account with no key.
 *
 * The main key is checked before the database is asked anything, so a wrong
 * one (`ContentKeyError`) makes no key. A stored key that does not open
 * throws `AccountKeyError`.
 */
export async function sessionAccountKey(
  supabase: SupabaseClient,
  userId: string,
  { create, timeoutMs = KEY_TIMEOUT_MS }: { create: boolean; timeoutMs?: number },
): Promise<AccountKey | null> {
  requireMainKey();
  const stored = await supabase.from("account_keys").select("kek_id, wrapped").eq("user_id", userId).abortSignal(AbortSignal.timeout(timeoutMs)).maybeSingle();
  if (stored.error) throw new KeyStoreError("read");
  if (stored.data !== null) {
    const row = keyRowFromDatabase(stored.data);
    if (!row) throw new AccountKeyError("malformed_row");
    return openAccountKey(userId, row);
  }
  if (!create) return null;

  const candidate = newWrappedCandidate(userId);
  const created = await supabase
    .rpc("create_account_key", { p_kek_id: candidate.kekId, p_wrapped: bytesForDatabase(candidate.wrapped) })
    .abortSignal(AbortSignal.timeout(timeoutMs));
  if (created.error) throw new KeyStoreError("create");
  // Another request of the account's may have stored its key a moment
  // earlier: that one is what comes back, and what is opened.
  const row = keyRowFromDatabase(firstRow(created.data));
  if (!row) throw new KeyStoreError("create");
  return openAccountKey(userId, row);
}
