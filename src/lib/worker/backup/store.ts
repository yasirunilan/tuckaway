// Where the backup's objects go (USE-47, decision 152). The job needs four
// things of a store, and nothing more: upload a new version of a name, hide a
// name, list the names it holds with each one's newest version, and list every
// version under runs/ for the tamper check (decision 162). It never reads an
// object back, never deletes a version and never sets a lock: the bucket's
// own lifecycle rules and default retention do that (README, "Backups"). B2 is behind it in production (./b2.ts); a versioned fake
// (./fake-store.ts) is behind it in the tests and the restore drill.

/** The newest visible version of one name. */
export type StoredVersion = { versionId: string; size: number; uploadedAt: number };

/**
 * One version under a prefix, as b2_list_file_versions lists it: an upload,
 * or a hide marker, whose time is when the name was hidden. `sha1` is the
 * upload's SHA-1 as the store keeps it, null for a hide marker or when the
 * store has none.
 */
export type ListedVersion = { versionId: string; name: string; action: "upload" | "hide"; size: number; sha1: string | null; uploadedAt: number };

/** The most versions one listing reads: 5 pages of 1,000. More than that under runs/ is itself tampering. */
export const VERSION_LIST_LIMIT = 5_000;

// Each call may be given the time left before the run's hard stop
// (`withinMs`). One that has not finished by then gives up with `deadline`,
// whatever its own time-outs, so that a slow store cannot keep the run past
// the host's limit before its log line and alert. With none, only the
// store's own time-outs apply.
export type BackupStore = {
  /** Stores `bytes` as a new version of `name` and returns that version's id. */
  put(name: string, bytes: Uint8Array, withinMs?: number): Promise<{ versionId: string }>;
  /** Hides `name`, so it no longer lists; its versions are kept until the lifecycle rule removes them. A name that is not there is no error. */
  hide(name: string, withinMs?: number): Promise<void>;
  /** Every name under `prefix` that is not hidden, with its newest version. */
  list(prefix: string, withinMs?: number): Promise<Map<string, StoredVersion>>;
  /**
   * Every version under `prefix`, uploads and hide markers, by name and each
   * name's newest first, up to `VERSION_LIST_LIMIT`; `complete` is false
   * when there were more.
   */
  listVersions(prefix: string, withinMs?: number): Promise<{ versions: ListedVersion[]; complete: boolean }>;
};

/**
 * Why the store or the job stopped, as a fixed code. The message is the code
 * and nothing else: no address, name, id or reply text is ever kept.
 *
 * - `store_auth`: the key was refused or its reply could not be read.
 * - `key_scope`: the key is not restricted to exactly the configured bucket,
 *   lacks listFiles or writeFiles, has a name prefix, or can do more than the
 *   job needs (read, delete, change locks, buckets or keys).
 * - `store_address`: a reply named an address that is not https on
 *   backblazeb2.com.
 * - `cap_or_denied`: an upload was refused with 403, which is what B2
 *   answers at a usage cap or for a key that may not write.
 * - `store_reply`: a reply was not in the expected form.
 * - `deadline`: the call was cut off at the time it was given.
 * - `store_error`: anything else from the store, a request's own time-out
 *   included.
 */
export const STORE_ERRORS = ["store_auth", "key_scope", "store_address", "cap_or_denied", "store_reply", "deadline", "store_error"] as const;
export type StoreErrorCode = (typeof STORE_ERRORS)[number];

export class StoreError extends Error {
  constructor(readonly code: StoreErrorCode) {
    super(code);
    this.name = "StoreError";
  }
}

/** The two prefixes the job writes under: objects, and the daily snapshots. */
export const OBJECT_PREFIX = "o/";
export const SNAPSHOT_PREFIX = "runs/";
