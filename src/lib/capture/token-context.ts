import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { AccountKeyError, bytesForDatabase, keyRowFromDatabase, newWrappedCandidate, openAccountKey, requireMainKey, type WrappedKey } from "@/lib/crypto";
import { requestLimitOrReport, verdictOfWait, type RequestLimit } from "@/lib/limits/requests";
import { isWritePaceRefusal } from "@/lib/limits/write-pace";
import { isInOwnFolder } from "@/lib/storage-path";
import { createServiceClient } from "@/lib/supabase/service";

import { BACKEND_TIMEOUT_MS, CaptureBackendError, CaptureRefused, fileSpaceOf, storageSteps, type CaptureContext } from "./context";

// Capture for a request that carries a capture token. A token is not a
// database session, so this is one of the two places outside the worker that
// use the service key (CLAUDE.md, rule 2). It is tied to one user in two ways:
//
//   * saving goes through `capture_with_token`, which is given the token's
//     hash and no user id: the database finds the owner itself and refuses a
//     token that is unknown or revoked, in the same transaction as the insert;
//   * storage calls are made only for a path inside the folder of the user
//     that `verify_capture_token` returned for this hash.
//
// `verify_capture_token` also counts the request against its owner's capture
// limits (USE-116), in the same call, for that one user.
//
// The owner's content key (USE-134) comes from `token_account_key`, which is
// given the token's hash and no user id: the database finds the owner from a
// live token. This module asks first with no offer, and offers a new wrapped
// key only when the owner has none (USE-153). The database keeps the first key
// the owner was ever offered and returns it, and that one is opened. The
// item's link and note are sealed with it before they reach `insertItem`
// (USE-137), so they open for that owner only.
//
// The service key is not what keeps this to one account. The service role
// cannot read `account_keys`, but it can read every live token's hash and every
// running job's lock, so through `token_account_key` and `job_account_key` it
// could fetch any account's wrapped key, and plant a first key on an account
// that has none. A wrapped key opens only with the main key, which the
// database never sees, and only for the account it was wrapped for (threats
// 209 and 212). This module passes only the hash of the token its request
// carried, and opens the answer only for that token's owner.
//
// The client never leaves this module, and the context offers these things
// only: insert one item, store one image, look one file up, ask whether
// an id is one of the owner's deleted items, read the owner's space used
// and its limit (two numbers, USE-101), and the owner's content key. It
// cannot read item content, list, change or delete anything.

// The same as the 50 new items a day every account may add however it saves
// (USE-102), sized for many accounts: the owner's decision of 9 December 2026
// (USE-117). It was 500 for one owner. A setting lower than the daily item
// limit stops token saves first; a higher one never binds, because the
// database refuses the save at the daily item limit.
export const DEFAULT_DAILY_CAP = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;

/**
 * The most captures an account may make in a day before the token path stops
 * saving. It is the one ceiling on what a leaked token can cost in AI spend.
 * A value that is not a whole number is a fault, not a reason to drop the
 * ceiling, so it throws and token captures fail until it is fixed.
 *
 * Accepted: nothing or blanks (the default), or a number from 0 to 9999999
 * written in plain digits, with blanks around it ignored. 0 turns saving with
 * a token off. Everything else is refused, including a sign, a decimal point,
 * an exponent and leading zeros: `007` is more likely a slip than a seven.
 */
export function readDailyCap(env: Record<string, string | undefined> = process.env): number {
  const raw = env.CAPTURE_TOKEN_DAILY_CAP?.trim();
  if (!raw) return DEFAULT_DAILY_CAP;
  if (!/^(?:0|[1-9]\d{0,6})$/.test(raw)) throw new Error(BAD_DAILY_CAP);
  return Number(raw);
}

const BAD_DAILY_CAP = "CAPTURE_TOKEN_DAILY_CAP is not a whole number from 0 to 9999999. Saving with a capture token is refused until it is corrected.";

let badCapReported = false;

/**
 * The ceiling for this request. A bad setting still throws, and is named in
 * the log so an operator can find it. The line is fixed text: it has neither
 * the value nor anything from the request. It is written once per process,
 * because anyone can cause this path to run by sending a token-shaped header.
 */
function dailyCapOrReport(): number {
  try {
    return readDailyCap();
  } catch (error) {
    if (!badCapReported) {
      badCapReported = true;
      console.error(BAD_DAILY_CAP);
    }
    throw error;
  }
}

export type TokenContextOptions = {
  /** Tests pass their own. The app's is made here and goes nowhere else. */
  client?: SupabaseClient;
  dailyCap?: number;
  /** The capture requests a minute and a day (USE-116). The app's comes from REQUEST_LIMIT_CAPTURE. */
  requestLimit?: RequestLimit;
  timeoutMs?: number;
};

const INSERT_RESULTS = ["created", "duplicate", "conflict", "upload_expired"] as const;

/**
 * The context for the holder of a live token, or null when the hash belongs
 * to no token or to a revoked one. Database errors are never passed on or
 * logged, as in the session context.
 */
export async function openTokenContext(tokenHash: string, options: TokenContextOptions = {}): Promise<CaptureContext | null> {
  // Only a digest is ever sent to the database, never a token.
  if (!HASH.test(tokenHash)) return null;
  const timeoutMs = options.timeoutMs ?? BACKEND_TIMEOUT_MS;
  const dailyCap = options.dailyCap ?? dailyCapOrReport();
  const requestLimit = options.requestLimit ?? requestLimitOrReport("capture");
  const client = options.client ?? createServiceClient();

  // Finds the owner and counts this request for them, in one call.
  const verified = await client
    .rpc("verify_capture_token", { p_token_hash: tokenHash, p_per_minute: requestLimit.perMinute, p_per_day: requestLimit.perDay })
    .abortSignal(AbortSignal.timeout(timeoutMs));
  if (verified.error) throw new CaptureBackendError("lookup");
  const found = (Array.isArray(verified.data) ? verified.data[0] : verified.data) as { user_id?: unknown; retry_after_seconds?: unknown } | null | undefined;
  const userId = found?.user_id;
  if (typeof userId !== "string" || !UUID.test(userId)) return null;
  const wait = found?.retry_after_seconds;
  if (typeof wait !== "number" || !Number.isSafeInteger(wait) || wait < 0) throw new CaptureBackendError("lookup");
  const verdict = verdictOfWait(wait);

  const storage = storageSteps(client, timeoutMs);
  // The service key is not held to the folder rules, so this check is what
  // keeps a token inside its owner's folder. It is the same rule the worker
  // applies before it reads a file, not a second one. The core builds every
  // path from `userId` already; a path that fails here is a fault in the caller.
  const ownFolder = (path: string) => isInOwnFolder(userId, path);

  /**
   * The number a limit refusal names (USE-102), asked only after a refusal.
   * The owner comes from the token inside the database. Null when it cannot
   * be read: the refusal stands without it.
   */
  async function tokenLimit(which: "daily_limit" | "item_limit"): Promise<number | null> {
    try {
      const { data, error } = await client.rpc("capture_token_limits", { p_token_hash: tokenHash }).abortSignal(AbortSignal.timeout(timeoutMs));
      const row = (Array.isArray(data) ? data[0] : data) as { items_max?: unknown; items_per_day?: unknown } | null | undefined;
      const value = which === "daily_limit" ? row?.items_per_day : row?.items_max;
      return !error && typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
    } catch {
      return null;
    }
  }

  return {
    auth: "token",
    userId,

    // Counted already, when the token was looked up, with the whole minute
    // whatever the request carries: a token never imports (threat 107), so
    // the import's mark (USE-194) changes nothing here.
    takeRequest: async () => verdict,

    async accountKey() {
      // A wrong main key makes nothing, and asks the database nothing.
      requireMainKey();
      /** The owner's stored row, offering `candidate` first if there is one. Null: no row. */
      const ask = async (candidate: WrappedKey | null): Promise<unknown> => {
        const { data, error } = await client
          .rpc("token_account_key", {
            p_token_hash: tokenHash,
            p_kek_id: candidate?.kekId ?? null,
            p_wrapped: candidate ? bytesForDatabase(candidate.wrapped) : null,
          })
          .abortSignal(AbortSignal.timeout(timeoutMs));
        if (error) throw new CaptureBackendError("key");
        const found: unknown = Array.isArray(data) ? data[0] : data;
        return found ?? null;
      };
      // Read first: an owner who has a key gets it in one call, and the main
      // key wraps nothing. Only an owner with no key is offered one.
      const found = (await ask(null)) ?? (await ask(newWrappedCandidate(userId)));
      // No row even after the offer: the token was revoked after the request was let in.
      if (found === null) throw new CaptureRefused("unauthorized");
      const row = keyRowFromDatabase(found);
      if (!row) throw new AccountKeyError("malformed_row");
      // The owner's id binds the wrap, so a key the database found for
      // anyone else would not open here.
      return openAccountKey(userId, row);
    },

    async insertItem(row) {
      // The handler refuses a token request that names an import or a shared
      // title (USE-209) before this is reached; `capture_with_token` has no
      // way to pass either. A shared title would otherwise be dropped here
      // while its words were kept in own_words.
      if (row.import_id !== undefined || row.shared_title_sealed !== undefined) throw new CaptureBackendError("insert");
      const { data, error } = await client
        .rpc("capture_with_token", {
          p_token_hash: tokenHash,
          p_id: row.id,
          p_kind: row.kind,
          p_source_url_sealed: row.source_url_sealed ?? null,
          p_file_path: row.file_path ?? null,
          p_user_note_sealed: row.user_note_sealed ?? null,
          p_own_words: row.own_words,
          p_words_version: row.words_version,
          // "Don't analyze" or nothing: a token cannot ask for analysis, so
          // the owner's setting decides. The database applies the same rule.
          p_skip_ai: row.skip_ai === true ? true : null,
          p_daily_cap: dailyCap,
        })
        .abortSignal(AbortSignal.timeout(timeoutMs));
      if (isWritePaceRefusal(error)) return { outcome: "slow_down" };
      if (error) throw new CaptureBackendError("insert");
      // Revoked since the request was let in, or over today's ceiling.
      if (data === "unauthorized") throw new CaptureRefused(data);
      // The token's own ceiling, lower than the account's daily limit: the reply names it.
      if (data === "over_limit") throw new CaptureRefused(data, dailyCap);
      if (data === "daily_limit" || data === "item_limit") return { outcome: data, limit: await tokenLimit(data) };
      const outcome = INSERT_RESULTS.find((known) => known === data);
      if (!outcome) throw new CaptureBackendError("insert");
      // A token's holder is never told what was stored: it would tell them the owner's setting.
      return outcome === "conflict" || outcome === "upload_expired" ? { outcome } : { outcome, skipAi: null };
    },

    async storeFile(path, sealed) {
      // Into the token owner's folder only, checked before storage is asked.
      if (!ownFolder(path)) throw new CaptureBackendError("store");
      return storage.storeFile(path, sealed);
    },

    async idDeleted(id) {
      // The owner comes from the token inside the database, never from here.
      const { data, error } = await client.rpc("capture_id_deleted", { p_token_hash: tokenHash, p_id: id }).abortSignal(AbortSignal.timeout(timeoutMs));
      if (error || typeof data !== "boolean") throw new CaptureBackendError("lookup");
      return data;
    },

    async fileInfo(path) {
      if (!ownFolder(path)) throw new CaptureBackendError("file_info");
      return storage.fileInfo(path);
    },

    async fileSpace() {
      // The owner comes from the token inside the database, never from here.
      // A failure is not passed on: the image is then sent, and storage's
      // trigger decides.
      try {
        const { data, error } = await client.rpc("capture_token_space", { p_token_hash: tokenHash }).abortSignal(AbortSignal.timeout(timeoutMs));
        return error ? null : fileSpaceOf(data);
      } catch {
        return null;
      }
    },
  };
}
