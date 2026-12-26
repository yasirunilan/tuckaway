import { AccountKeyError, ContentKeyError, openFile, requireMainKey, sealFile, SealedValueError, type AccountKey } from "@/lib/crypto";
import { isInOwnFolder } from "@/lib/storage-path";

import { MAX_IMAGE_BYTES } from "./enrichers/image";
import { cleanStoredImage, type StoredImageClean } from "@/lib/images/image-bytes";
import type { WorkerLogger } from "./log";
import type { ClaimedCleanup, CleanupFinish, CleanupQueue, FileInfo } from "./queue";

// The clean-up of stored images (USE-58, threats 48 and 134 to 138). Every
// image item has a row in `image_cleanups`, queued when it is saved, by any
// route and whether it is analyzed or not. A worker run takes them one at a
// time beside its AI rounds: it reads the file, builds a clean copy of the
// same picture (`cleanStoredImage`), and writes the copy over the original,
// at the same path, with the cache setting storage recorded for it.
//
// Since USE-140 the file is sealed with its account's key, bound to its item:
// it is opened with the key `cleanup_account_key` gives this claim, cleaned,
// and the clean copy sealed again before it is written. A file that won't
// open is left byte for byte as it is.
//
// Storage keeps each write as a new version of the object and switches to it
// in one step, so a reader gets the original or the clean copy, never a mix.
// The items bucket keeps no earlier version (its versioning is off, which the
// USE-140 migration requires), so the replaced bytes are deleted.
// A failure at any step leaves one of the two whole, and the clean-up is
// tried again later. A file that is clean already is not written, and a file
// that is not a whole JPEG, PNG or WebP is never changed.
//
// No AI call is made here, so a clean-up runs whatever the AI settings or the
// provider's state. Every outcome is logged as fixed codes and the item's id:
// never a path, a size or a byte.

/** How one clean-up ended, as logged. `error`: its outcome could not be written; its lease expires and it is tried again. */
export type CleanupOutcome = "cleaned" | "already_clean" | "retry" | "failed" | "stale" | "gone" | "error";

type FailureCode =
  // The file will not change by trying again: kept as it is.
  | "missing_file"
  | "file_outside_folder"
  | "file_missing"
  | "file_too_large"
  | "not_an_image"
  | "clean_unverified"
  // The file won't open with the account's key (USE-140).
  | "unreadable"
  // The account has no key, or its stored key won't open.
  | "account_key"
  // The owner is at their image allowance (USE-166): nothing was read, and
  // the clean-up waits for the next UTC day with its attempt given back.
  | "data_budget"
  // Something that can pass: tried again with the queue's usual waits.
  | "file_unreadable"
  | "file_changed"
  | "file_write_failed"
  | "content_key"
  | "database_error"
  | "timeout"
  | "internal";

/** A clean-up that ended without a clean file. A fixed code, and nothing from storage or the file. */
class Failure extends Error {
  constructor(
    readonly code: FailureCode,
    readonly retryable: boolean,
  ) {
    super(code);
  }
}

export type CleanupDeps = {
  queue: CleanupQueue;
  log: WorkerLogger;
  now: () => number;
  /** Builds and checks the clean copy. Tests pass their own. */
  clean?: (bytes: Uint8Array) => StoredImageClean;
};

/**
 * Clean one stored image, record how it ended, and log it. Never throws.
 * The whole clean-up is cut off at `timeoutMs`, like a job; recording the
 * outcome, and removing a file the owner deleted meanwhile, come after.
 */
export async function cleanOne(claim: ClaimedCleanup, deps: CleanupDeps, timeoutMs: number): Promise<CleanupOutcome> {
  const started = deps.now();
  const clean = deps.clean ?? cleanStoredImage;
  const { queue } = deps;
  // The path of the item this clean-up loaded, for the database's check of
  // a deleted item. Null until it is loaded.
  let path: string | null = null;
  // Set before the write is asked for: once it is, storage may hold the
  // clean copy even if the call failed or was given up.
  let wrote = false;
  let replaced = false;

  const lookUp = async (filePath: string): Promise<Extract<FileInfo, { status: "ok" }>> => {
    let info: FileInfo;
    try {
      info = await queue.fileInfo(claim, filePath);
    } catch {
      throw new Failure("file_unreadable", true);
    }
    if (info.status === "refused") throw new Failure("file_outside_folder", false);
    // Capture saves an item only once its file exists, and only the owner's
    // delete or this clean-up removes it, so a file that is gone stays gone.
    if (info.status === "missing") throw new Failure("file_missing", false);
    return info;
  };

  const work = async (signal: AbortSignal) => {
    let item;
    try {
      item = await queue.loadItem(claim);
    } catch {
      throw new Failure("database_error", true);
    }
    // Deleted, or never there: the database decides what that means.
    if (!item) return;
    // The database requires an image to have a file, so this is a row that
    // was changed behind the app's back. Trying again would not help.
    if (item.kind !== "image" || !item.filePath) throw new Failure("missing_file", false);
    path = item.filePath;
    // The first of two checks before storage is asked anything with the
    // service key; the queue makes the second with the clean-up's own user.
    if (!isInOwnFolder(claim.userId, path)) throw new Failure("file_outside_folder", false);

    // Before any storage read: the file opens only with this key.
    let key: AccountKey | null;
    try {
      key = await queue.cleanupKey(claim);
    } catch (error) {
      if (error instanceof AccountKeyError) throw new Failure("account_key", false);
      if (error instanceof ContentKeyError) throw new Failure("content_key", true);
      throw new Failure("database_error", true);
    }
    if (!key) throw new Failure("account_key", false);

    const before = await lookUp(path);
    let file;
    try {
      file = await queue.readFile(claim, path, { maxBytes: MAX_IMAGE_BYTES, signal });
    } catch {
      throw new Failure("file_unreadable", true);
    }
    if (file.status === "refused") throw new Failure("file_outside_folder", false);
    if (file.status === "missing") throw new Failure("file_missing", false);
    if (file.status === "too_large") throw new Failure("file_too_large", false);
    // Only a reader that opens what it reads says this; this one doesn't.
    if (file.status === "unreadable") throw new Failure("unreadable", false);
    if (file.status === "over_budget") throw new Failure("data_budget", true);

    let opened: Uint8Array;
    try {
      opened = openFile(key, claim.itemId, file.data);
    } catch (error) {
      if (error instanceof SealedValueError) throw new Failure("unreadable", false);
      throw error;
    }
    const result = clean(opened);
    // Not a whole image, or a copy that did not pass the check: the file is
    // left exactly as it is.
    if (result.status === "not_an_image") throw new Failure("not_an_image", false);
    if (result.status === "unverified") throw new Failure("clean_unverified", false);
    if (!result.changed) return;
    const sealed = sealFile(key, claim.itemId, result.data);
    // A WebP can gain one padding byte, which the bucket would refuse at its limit.
    if (sealed.length > MAX_IMAGE_BYTES) throw new Failure("file_too_large", false);

    // Just before writing: the file must still be the version that was read.
    // The owner may have deleted it, or deleted it and saved again at the
    // same path; nothing is written over anything but the file read. A
    // clean-up already cut off writes nothing: its outcome may be recorded.
    if (signal.aborted) throw new Failure("timeout", true);
    const now = await lookUp(path);
    if (now.version !== before.version) throw new Failure("file_changed", true);
    if (signal.aborted) throw new Failure("timeout", true);
    wrote = true;
    let answer;
    try {
      answer = await queue.replaceFile(claim, path, sealed, { cacheControl: before.cacheControl });
    } catch {
      throw new Failure("file_write_failed", true);
    }
    if (answer === "refused") throw new Failure("file_outside_folder", false);
    replaced = true;
  };

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Failure("timeout", true));
    }, timeoutMs);
  });

  let failure: { code: FailureCode; retryable: boolean } | null = null;
  try {
    const running = work(controller.signal);
    // If the deadline wins, the work may still fail later: only this
    // function records an outcome, so that failure is dropped.
    running.catch(() => {});
    await Promise.race([running, deadline]);
  } catch (error) {
    failure = error instanceof Failure ? { code: error.code, retryable: error.retryable } : { code: "internal", retryable: true };
  } finally {
    clearTimeout(timer);
  }

  let finished: CleanupFinish | "error";
  try {
    finished = await queue.finishCleanup(claim, path, failure);
  } catch {
    finished = "error";
  }

  let removeFailed = false;
  if (finished === "gone" && wrote && path) {
    // The owner deleted the item while this ran, and the write may have put
    // its file back. No item of theirs names the path, so it goes.
    try {
      await queue.removeFile(claim, path);
    } catch {
      removeFailed = true;
    }
  }

  const outcome: CleanupOutcome = finished === "done" ? (replaced ? "cleaned" : "already_clean") : finished;
  deps.log({
    event: "image_cleanup",
    itemId: claim.itemId,
    outcome,
    errorCode: removeFailed ? "file_remove_failed" : (failure?.code ?? undefined),
    attempt: claim.attempts,
    ms: deps.now() - started,
  });
  return outcome;
}

export type LaneCounts = { cleaned: number; cleanupFailed: number };

export type LaneOptions = {
  /** Whether the run still starts work. Checked before every claim. */
  open: () => boolean;
  timeoutMs: number;
  visibilitySeconds: number;
};

/**
 * The clean-up lane of one worker run: one image at a time, for as long as
 * the run claims work and clean-ups are due. Adds to `counts` as it goes.
 * Never throws.
 */
export async function runCleanupLane(deps: CleanupDeps, options: LaneOptions, counts: LaneCounts): Promise<void> {
  try {
    // No file opens without the main key (USE-140), and a claim uses one of
    // a clean-up's attempts: with a wrong key nothing is claimed, so every
    // clean-up is left as it was (USE-153). src/lib/crypto has said why in
    // the log, once per process.
    try {
      requireMainKey();
    } catch (error) {
      if (error instanceof ContentKeyError) return;
      throw error;
    }
    while (options.open()) {
      let claims: ClaimedCleanup[];
      try {
        claims = await deps.queue.claimCleanups({ limit: 1, visibilitySeconds: options.visibilitySeconds });
      } catch {
        deps.log({ event: "image_cleanup", outcome: "claim_failed" });
        return;
      }
      if (claims.length === 0) return;
      for (const claim of claims) {
        const outcome = await cleanOne(claim, deps, options.timeoutMs);
        if (outcome === "cleaned" || outcome === "already_clean") counts.cleaned++;
        else if (outcome === "retry" || outcome === "failed" || outcome === "error") counts.cleanupFailed++;
      }
    }
  } catch {
    // Only a logger that throws gets here. The run must still end.
  }
}
