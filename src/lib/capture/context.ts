import type { SupabaseClient } from "@supabase/supabase-js";

import { SEALED_FILE_LABEL, type AccountKey, type SealedFile, type SealedHex } from "@/lib/crypto";
import { sessionAccountKey } from "@/lib/keys/session";
import { readDataBudget, type DataBudget } from "@/lib/limits/data-budget";
import { importCaptureLimit, requestLimitOrReport, takeRequest, type RequestVerdict } from "@/lib/limits/requests";
import { isWritePaceRefusal } from "@/lib/limits/write-pace";

/**
 * The columns a capture may set. The owner and the status are not among
 * them, and neither is a readable link or note (USE-137).
 */
export type NewItem = {
  id: string;
  kind: "link" | "note" | "image";
  source_url_sealed?: SealedHex<"items.source_url">;
  file_path?: string;
  user_note_sealed?: SealedHex<"items.user_note">;
  /**
   * The title the sharing app sent with a link, cleaned (USE-209). Sessions
   * only, and the column takes no update: it is written here or never.
   */
  shared_title_sealed?: SealedHex<"items.shared_title">;
  /** The words of the link, the shared title and the note, as fingerprints, and the version of the cutter that cut them. */
  own_words: number[];
  words_version: number;
  /**
   * Left out, the database follows the owner's "Don't analyze new items"
   * setting (the items insert trigger). Only a session may send false.
   */
  skip_ai?: boolean;
  /**
   * The import this image comes in with (USE-24). Sessions only: the database
   * takes "don't analyze" from the import, and `skip_ai` is then never set.
   */
  import_id?: string;
};

/**
 * What one insert did. `skipAi` is the value the database stored, so a page
 * can draw the saved row as it is; null when the caller is not told, as a
 * capture token never is. `upload_expired`: the file was uploaded more than
 * 23 hours ago and can no longer become an item (USE-28).
 */
export type Inserted =
  | { outcome: "created" | "duplicate"; skipAi: boolean | null }
  | { outcome: "conflict" | "unknown_import" | "import_full" | "upload_expired" }
  /** The account's large writes are over their pace (USE-398). Nothing was stored; the same save works after a minute. */
  | { outcome: "slow_down" }
  | LimitReached;

/**
 * The account has reached a limit of USE-102, and nothing was stored:
 * `daily_limit` is today's new items, `item_limit` the items it holds.
 * `import_cap`: an imported image, once today's new items reached the part
 * of the day imports may use (USE-189). `limit` is the number that was
 * passed, or null when it could not be read.
 */
export type LimitReached = { outcome: "daily_limit" | "item_limit" | "import_cap"; limit: number | null };

export type StoredFile = { size: number; contentType: string };

/** The space the account's files use now and its limit, in bytes (USE-101). */
export type FileSpace = { used: number; max: number };

/**
 * Everything the capture core needs from whoever is saving. The core never
 * learns how the caller was authenticated. There are two contexts: the session
 * one below and the capture-token one in `token-context.ts`.
 */
export type CaptureContext = {
  auth: "session" | "token";
  userId: string;
  /**
   * Whether this request is within the account's capture limits (USE-116).
   * A session's request is counted here, with its own client; a token's was
   * counted when the token was looked up, and this gives that answer. The
   * endpoints ask before anything else is read or stored. Throws when the
   * count could not be taken. `"import"`: a session's request marked as the
   * import's (USE-194), counted against the import's part of the minute on
   * the same count; a token's context has no import and ignores it.
   */
  takeRequest(part?: "import"): Promise<RequestVerdict>;
  /**
   * The account's own content key (USE-134), made the first time the account
   * saves. The endpoints ask for it after `takeRequest` and before anything
   * is stored. Throws `ContentKeyError` when the main key is missing or wrong,
   * and `AccountKeyError` when the stored key does not open: nothing is then
   * made or stored. The link and the note are sealed with it (USE-137).
   */
  accountKey(): Promise<AccountKey>;
  /**
   * `duplicate`: the caller already has an item with this id. `conflict`: the
   * id is taken and not the caller's. Throws `CaptureRefused` when the caller
   * may not save at all.
   */
  insertItem(row: NewItem): Promise<Inserted>;
  /**
   * Store one sealed image at exactly this path, in one request, never over
   * a file already there (USE-101), labelled `application/octet-stream`
   * (USE-140): only a `SealedFile` is taken, so a plain picture cannot be
   * stored. `exists`: a file is already there. Throws
   * `CaptureBackendError("store")` when storage refuses it otherwise, the
   * account's space included.
   */
  storeFile(path: string, sealed: SealedFile): Promise<"stored" | "exists">;
  /** True when `id` is one of the caller's own deleted items (USE-45): no file may be uploaded for it again. */
  idDeleted(id: string): Promise<boolean>;
  /** What storage holds at this path, or null when there is no file the caller can see. */
  fileInfo(path: string): Promise<StoredFile | null>;
  /**
   * The space the caller's files use and its limit (USE-101), or null when
   * it could not be read. Only for the upload route's check, which is a
   * courtesy: the trigger on storage.objects holds the limit. Never throws.
   */
  fileSpace(): Promise<FileSpace | null>;
  /**
   * Whether the account's large writes are over their pace now (USE-398).
   * Asked only after storage has refused a file, because storage's own error
   * doesn't say why. Only the session context has it: a file stored for a
   * token's request isn't held to the pace. False when it could not be read.
   * Never throws.
   */
  overWritePace?(): Promise<boolean>;
  /**
   * The account's image allowance (USE-166), read with the session's own
   * client (`data_budget_for_me`). Only the session context has it: a token's
   * request never reads it, which would be a new use of the service key
   * (CLAUDE.md rule 2), and its reply never says it (threat 101). Null when
   * it could not be read. Never throws.
   */
  dataBudget?(): Promise<DataBudget | null>;
};

/** Thrown when the database or storage answers in a way capture cannot use. Carries nothing from the answer. */
export class CaptureBackendError extends Error {
  constructor(readonly step: "insert" | "lookup" | "store" | "file_info" | "key") {
    super(`capture backend failed: ${step}`);
    this.name = "CaptureBackendError";
  }
}

/**
 * Thrown by `insertItem` when the caller is turned away at the moment of
 * saving: a token that was revoked after the request was let in, or an
 * account that has reached the token path's daily ceiling. Nothing was saved.
 * `limit` is that ceiling, for `over_limit`, so the reply can name it; null
 * when it is not known.
 */
export class CaptureRefused extends Error {
  constructor(
    readonly reason: "unauthorized" | "over_limit",
    readonly limit: number | null = null,
  ) {
    super(`capture refused: ${reason}`);
    this.name = "CaptureRefused";
  }
}

const BUCKET = "items";
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
// Raised by the items insert trigger when an import already holds 1,000 images.
const IMPORT_FULL = "TI001";
// Raised by the same trigger when the file was uploaded more than 23 hours
// ago: the sweep of unconfirmed uploads may remove it soon (USE-28).
const UPLOAD_EXPIRED = "TI002";
// Raised by the same trigger when the account has reached its new items for
// today (TI003) or the items it may hold (TI004), USE-102, or when an
// imported image's save is past the part of the day imports may use (TI005),
// USE-189. Its DETAIL is the number that was passed: the account's own
// limit, nothing from the row.
const LIMITS: Readonly<Record<string, LimitReached["outcome"]>> = { TI003: "daily_limit", TI004: "item_limit", TI005: "import_cap" };

/** The trigger's DETAIL as a limit, or null when it is not a plain whole number. */
export function limitFromDetail(detail: unknown): number | null {
  return typeof detail === "string" && /^\d{1,9}$/.test(detail) ? Number(detail) : null;
}
// Capture is one small write. A database or a storage service that has not
// answered by now is not going to in time for "saved in under a second", so
// give up and say so.
export const BACKEND_TIMEOUT_MS = 5000;
// Storing an image sends up to MAX_FILE_BYTES from the app's region to
// storage's, which is longer than a small write.
export const STORE_TIMEOUT_MS = 15_000;

/**
 * Give up on a storage call after `ms`. The storage client takes no abort
 * signal, so the call itself is left to finish or fail on its own; what
 * matters is that the request waiting on it gets an answer.
 */
async function within<T>(call: PromiseLike<T>, ms: number, step: CaptureBackendError["step"]): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new CaptureBackendError(step)), ms);
  });
  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Storage reports its own status as a string inside the error body.
function storageStatus(error: unknown): string {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === "string" || typeof status === "number" ? String(status) : "";
}

/**
 * The storage half of a context. With the caller's own client, storage applies
 * the folder policy to both calls. A context built on any other client must
 * check that the path is inside the right folder before it calls these.
 */
export function storageSteps(supabase: SupabaseClient, timeoutMs: number, storeTimeoutMs: number = STORE_TIMEOUT_MS): Pick<CaptureContext, "storeFile" | "fileInfo"> {
  return {
    async storeFile(path, sealed) {
      // `upsert` is never set, so a file already there is never overwritten.
      // The bytes go up in one request, which storage records with its size
      // in one transaction: the account's space is held there (USE-101). The
      // label is fixed: storage is never told what the picture is (USE-140).
      const { error } = await within(supabase.storage.from(BUCKET).upload(path, sealed, { contentType: SEALED_FILE_LABEL, upsert: false }), storeTimeoutMs, "store");
      if (error) {
        if (storageStatus(error) === "409") return "exists";
        throw new CaptureBackendError("store");
      }
      return "stored";
    },

    async fileInfo(path) {
      const { data, error } = await within(supabase.storage.from(BUCKET).info(path), timeoutMs, "file_info");
      if (error) {
        // Storage answers "not found" both for a missing file and for one the
        // caller may not read.
        if (storageStatus(error) === "404") return null;
        throw new CaptureBackendError("file_info");
      }
      if (typeof data.size !== "number" || typeof data.contentType !== "string") return null;
      return { size: data.size, contentType: data.contentType };
    },
  };
}

/**
 * The two space columns of a database row (`my_limits` or
 * `capture_token_space`), or null when they are not plain whole numbers.
 * PostgREST sends a bigint as a number while it fits.
 */
export function fileSpaceOf(value: unknown): FileSpace | null {
  const row = (Array.isArray(value) ? value[0] : value) as { files_bytes?: unknown; files_bytes_max?: unknown } | null | undefined;
  const used = row?.files_bytes;
  const max = row?.files_bytes_max;
  if (typeof used !== "number" || typeof max !== "number") return null;
  if (!Number.isSafeInteger(used) || !Number.isSafeInteger(max) || used < 0 || max < 0) return null;
  return { used, max };
}

function storedSkipAi(row: unknown): boolean | null {
  const value = (row as { skip_ai?: unknown } | null)?.skip_ai;
  return typeof value === "boolean" ? value : null;
}

/**
 * Capture for a signed-in session. `supabase` must be the caller's own client:
 * every call below runs as that user, so row-level security, the column grants
 * and the storage policies decide what is allowed. No service key is involved.
 *
 * Errors from the database and storage are never passed on or logged: Postgres
 * puts the failing row, note text included, into its error details.
 */
export function sessionContext(userId: string, supabase: SupabaseClient, timeoutMs: number = BACKEND_TIMEOUT_MS, storeTimeoutMs: number = STORE_TIMEOUT_MS): CaptureContext {
  return {
    auth: "session",
    userId,

    // The deployment's limit, read for each request. A wrong setting throws,
    // and the request fails rather than going on uncounted. An import's
    // request is counted on the same row with a smaller minute (USE-194), so
    // it is let in only while the minute's count, every way of saving
    // included, leaves room for other saves.
    takeRequest: (part) => {
      const limit = requestLimitOrReport("capture");
      return takeRequest(supabase, "capture", part === "import" ? importCaptureLimit(limit) : limit, timeoutMs);
    },

    dataBudget: () => readDataBudget(supabase, timeoutMs),

    // Read, and made the first time, with the session's own client.
    async accountKey() {
      const key = await sessionAccountKey(supabase, userId, { create: true, timeoutMs });
      if (!key) throw new CaptureBackendError("key");
      return key;
    },

    async insertItem(row) {
      // Only the stored "don't analyze" comes back, because the database may
      // have filled it from the owner's setting. No content does.
      const { data, error } = await supabase.from("items").insert(row).select("skip_ai").abortSignal(AbortSignal.timeout(timeoutMs)).single();
      if (!error) return { outcome: "created", skipAi: storedSkipAi(data) };
      // The import is not one of the caller's: another account's, or none.
      // One answer for both, so it says nothing about the other account.
      if (error.code === FOREIGN_KEY_VIOLATION && row.import_id !== undefined) return { outcome: "unknown_import" };
      if (error.code === IMPORT_FULL && row.import_id !== undefined) return { outcome: "import_full" };
      if (error.code === UPLOAD_EXPIRED && row.file_path !== undefined) return { outcome: "upload_expired" };
      if (isWritePaceRefusal(error)) return { outcome: "slow_down" };
      const limit = Object.hasOwn(LIMITS, error.code) ? LIMITS[error.code] : undefined;
      if (limit) return { outcome: limit, limit: limitFromDetail(error.details) };
      if (error.code !== UNIQUE_VIOLATION) throw new CaptureBackendError("insert");

      // The id is taken. Row-level security shows the row only to its owner,
      // so finding it means this is a repeat of the caller's own request.
      const existing = await supabase
        .from("items")
        .select("id, skip_ai")
        .eq("id", row.id)
        .abortSignal(AbortSignal.timeout(timeoutMs))
        .maybeSingle();
      if (existing.error) throw new CaptureBackendError("lookup");
      return existing.data ? { outcome: "duplicate", skipAi: storedSkipAi(existing.data) } : { outcome: "conflict" };
    },

    async idDeleted(id) {
      // Row-level security shows the caller's own tombstones only.
      const { data, error } = await supabase.from("item_deletions").select("item_id").eq("item_id", id).abortSignal(AbortSignal.timeout(timeoutMs)).maybeSingle();
      if (error) throw new CaptureBackendError("lookup");
      return data !== null;
    },

    async fileSpace() {
      // my_limits() answers for auth.uid() only. A failure is not passed on:
      // the image is then sent, and storage's trigger decides.
      try {
        const { data, error } = await supabase.rpc("my_limits").abortSignal(AbortSignal.timeout(timeoutMs));
        return error ? null : fileSpaceOf(data);
      } catch {
        return null;
      }
    },

    async overWritePace() {
      // write_pace_wait() answers for auth.uid() only: the seconds to wait.
      try {
        const { data, error } = await supabase.rpc("write_pace_wait").abortSignal(AbortSignal.timeout(timeoutMs));
        return !error && typeof data === "number" && data > 0;
      } catch {
        return false;
      }
    },

    // Stored and looked up with the user's own rights: storage applies the
    // folder policy to both.
    ...storageSteps(supabase, timeoutMs, storeTimeoutMs),
  };
}
