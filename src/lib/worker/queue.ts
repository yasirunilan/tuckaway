import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { budgetArgs, type BudgetSettings, type BudgetVerdict } from "@/lib/ai/budget";
import { JOB_TOKEN_BOUND } from "@/lib/ai/job-bound";
import { appArgs, priceArgs, type Line } from "@/lib/budget/lines";
import { AccountKeyError, bytesForDatabase, ContentKeyError, keyRowFromDatabase, newWrappedCandidate, openAccountKey, requireMainKey, SEALED_FILE_LABEL, type AccountKey, type ScrambledVector, type SealedFile, type WrappedKey } from "@/lib/crypto";
import { isUnreadable, openFields, type KeyAnswer, type Unreadable } from "@/lib/items/sealed-read";
import { isObjectNotFound } from "@/lib/storage-errors";
import { isInOwnFolder } from "@/lib/storage-path";
import { createServiceClient } from "@/lib/supabase/service";

import { createWorkerLogger, type WorkerLogger } from "./log";
import { openOwnerValues, sealDescription, shownWords, type SealedDescription } from "./sealed";

// The only worker module that touches the service-key client. The client
// bypasses row-level security, so every call here carries the user of the
// job, clean-up or sweep step it is for: the database functions match on it,
// loadItem filters by it, and every storage call (read, look up, write,
// remove) is refused before storage is asked unless its path is in that
// user's folder. The calls that hand out work (the claims, and the sweep's
// list of accounts) return each piece of it with its own user. A job's
// content key (USE-137) comes from job_account_key, which answers only for the
// job's own id, user and lock token, and a clean-up's (USE-140) from
// cleanup_account_key, which answers only for the clean-up's own item, user
// and lock token; each opens only for that user. One call carries no user:
// the scheduled run's capacity check (USE-108), which reads whole-project
// totals and answers four numbers (the owner's decision of 16 December 2026).
// The count of the worker's file reads (count_file_read, USE-108) names the
// read's user, as the read does, and so does the question asked before each
// read, whether that user is at their image allowance (file_read_budget,
// USE-166).
// While the main key is being replaced (USE-142), the scheduled run lists the
// accounts whose key is still under the old main key (ids only, as the
// sweep's list), then reads and rewrites each one's row with calls that name
// that one account.
// The daily backup (USE-47) keeps its bookkeeping through calls that each
// name one account, counts what it read for that account into the egress
// estimate, and reads an account's stored images with the same check that
// confines every read to the account's own folder. It reads the rows
// themselves through its own read-only role, not this client (dump.ts).
// Nothing else in the worker can reach the client.

export const ITEM_KINDS = ["note", "link", "image"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

const claimedJobSchema = z.object({
  job_id: z.uuid(),
  user_id: z.uuid(),
  item_id: z.uuid(),
  kind: z.string(),
  attempts: z.number().int(),
  max_attempts: z.number().int(),
  lock_token: z.uuid(),
  priority: z.union([z.literal(0), z.literal(1)]),
});

const claimedCleanupSchema = z.object({
  item_id: z.uuid(),
  user_id: z.uuid(),
  lock_token: z.uuid(),
  attempts: z.number().int(),
});

// What storage recorded for a file. The type and the cache setting are sent
// back unchanged when the file is replaced, so they must be header-safe.
const headerValue = z.string().regex(/^[\x20-\x7e]{1,255}$/);
const fileInfoSchema = z.object({ version: z.string().min(1).max(100), contentType: headerValue, cacheControl: headerValue });

const itemSchema = z.object({
  id: z.uuid(),
  user_id: z.uuid(),
  kind: z.enum(ITEM_KINDS),
  source_url_sealed: z.string().nullable(),
  file_path: z.string().nullable(),
  user_note_sealed: z.string().nullable(),
  skip_ai: z.boolean(),
});

// An embed-only job's item and stored description (USE-51). Never the
// owner's corrections (owner_title, owner_tags_*) or the final address: a
// correction is never sent to an AI provider (threats 161 to 163).
const embedItemSchema = z.object({
  id: z.uuid(),
  user_id: z.uuid(),
  kind: z.enum(ITEM_KINDS),
  status: z.enum(["pending", "ready", "failed"]),
  skip_ai: z.boolean(),
  user_note_sealed: z.string().nullable(),
});

const embedContentSchema = z.object({
  title_sealed: z.string().nullable(),
  summary_sealed: z.string().nullable(),
  tags_sealed: z.string().nullable(),
  extracted_text_sealed: z.string().nullable(),
  model: z.string().nullable(),
});

// The owner's side of a content row, read only as a description is stored,
// because the words that find the item follow the title and tags shown
// (USE-137). `owner_changed_at` goes back as the exact text it came in: a
// Date would drop its microseconds, and every store would look overtaken.
const ownerRowSchema = z.object({
  owner_title_sealed: z.string().nullable(),
  owner_tags_added_sealed: z.string().nullable(),
  owner_tags_removed_sealed: z.string().nullable(),
  owner_changed_at: z.string().nullable(),
});

/** How often, in all, a description's store is tried while its owner keeps correcting the item. */
const STORE_TRIES = 3;

export type ClaimedJob = {
  jobId: string;
  userId: string;
  itemId: string;
  kind: string;
  attempts: number;
  maxAttempts: number;
  lockToken: string;
  /**
   * 1: background work, an imported image (USE-24), read only while its
   * user's spend today is under 80% of their ceiling (USE-56). 0: anything
   * else, a retried imported image included, which keeps the whole ceiling.
   */
  priority: 0 | 1;
};

export type WorkerItem = {
  id: string;
  userId: string;
  kind: ItemKind;
  /** The link and the note opened: null until `openItem` (sealed.ts) opens them, and when there is none. */
  sourceUrl: string | null;
  filePath: string | null;
  userNote: string | null;
  skipAi: boolean;
  /** The link and the note as they are stored, sealed (USE-137, USE-143). */
  sourceUrlSealed?: string | null;
  userNoteSealed?: string | null;
};

export type ClaimOptions = {
  limit: number;
  globalMax: number;
  perUserMax: number;
  visibilitySeconds: number;
  itemKinds: ItemKind[];
  /**
   * Jobs this run has already given back for a wrong-setting answer (USE-52):
   * left out of this claim only, so the run never takes one twice. At most
   * `MAX_SKIPPED_JOBS`.
   */
  skipJobIds: string[];
  /**
   * Users whose imported images this run has held at 80% of their ceiling
   * (USE-56): their background jobs are left out of this claim only, and
   * their other jobs are claimed as before. At most
   * `MAX_SKIPPED_BACKGROUND_USERS`.
   */
  skipBackgroundUsers: string[];
  /**
   * Users this run found at their whole daily ceiling (USE-69): every job of
   * theirs is left out of this claim only, so a held job keeps its place and
   * the run never takes one of theirs again. At most `MAX_SKIPPED_USERS`.
   */
  skipUsers: string[];
};

/** The most jobs one claim may be told to leave out. The database refuses more. */
export const MAX_SKIPPED_JOBS = 100;

/** The most users whose imports one claim may be told to leave out. The database refuses more. */
export const MAX_SKIPPED_BACKGROUND_USERS = 100;

/** The most users at their whole ceiling one claim may be told to leave out. The database refuses more. */
export const MAX_SKIPPED_USERS = 100;

/** The embed-only lane's claim (USE-51): claim_jobs' caps and the run's two lists of users. */
export type EmbedClaimOptions = Pick<ClaimOptions, "limit" | "globalMax" | "perUserMax" | "skipBackgroundUsers" | "skipUsers">;

/** What an embed-only job reads: its item, and the description stored for it, if any. */
export type EmbedSource = {
  item: { id: string; userId: string; kind: ItemKind; status: "pending" | "ready" | "failed"; skipAi: boolean; userNote: string | null };
  content: { title: string | null; summary: string | null; tags: string[]; extractedText: string | null; model: string | null } | null;
};

/**
 * How an embed-only job ends, for `finish_embed_job`. `store`: the vector,
 * made with `model`. `done`: closed with a code and no vector. `hold`: back
 * with its attempt, after `waitSeconds` (0 keeps its place) or at the next UTC
 * midnight. `retry`: a failed attempt; the database picks the wait. `fail`:
 * failed for good.
 */
export type EmbedDecision =
  | { outcome: "store"; vector: ScrambledVector; model: string }
  | { outcome: "done" | "retry" | "fail"; code: string }
  | { outcome: "hold"; code: string; waitSeconds: number; nextUtcDay: boolean };

/** The decision, and the embedding tokens to count for the job's own user. */
export type EmbedFinish = EmbedDecision & { embeddingTokens: number };

/**
 * What the database made of it. `stored`: the vector is stored. `not_analyzed`:
 * the item was "don't analyze" at commit, and nothing was stored. `held`: back
 * in the queue with its attempt. `stale`: the lock was lost; nothing written.
 */
export const EMBED_FINISH_ANSWERS = ["stored", "done", "not_analyzed", "held", "retry", "failed", "stale"] as const;
export type EmbedFinishAnswer = (typeof EMBED_FINISH_ANSWERS)[number];

export type TokenUsage = { aiInputTokens: number; aiOutputTokens: number; embeddingTokens: number };

export type JobResult = TokenUsage & {
  /** null: finish the job without storing a description ("don't analyze"). */
  content: {
    /** The account's own key, which all of this is sealed with. */
    key: AccountKey;
    /** The job's item as it was read: the words of its note and link are stored with the description. */
    item: Pick<WorkerItem, "userNote" | "sourceUrl">;
    title: string;
    summary: string | null;
    itemType: string;
    tags: string[];
    extractedText: string | null;
    model: string;
    /**
     * Links: the address the page led to, or null when it is the saved one.
     * Written with the description, so a job that stores none leaves the
     * item's value as it was.
     */
    finalUrl: string | null;
  } | null;
  /** The item's meaning vector, scrambled with the same key (USE-139). */
  embedding: { vector: ScrambledVector; model: string } | null;
};

export type JobFailure = TokenUsage & { code: string; retryable: boolean };

/**
 * `not_analyzed`: the item was marked "don't analyze" while the job ran
 * (USE-54). The job is closed and the item is ready, never failed or queued
 * again.
 */
export type FailOutcome = "retry" | "failed" | "stale" | "not_analyzed";

/**
 * A job handed back to the queue by `release_job`. With `giveBackAttempt`
 * the attempt its claim counted is returned and the job always goes back;
 * without, it is a failed attempt like any other, held back at least
 * `notBeforeSeconds` (at most an hour), and fails when no attempt is left.
 * With `nextUtcDay` (which needs `giveBackAttempt`) the database holds the
 * job until the next UTC midnight and ignores `notBeforeSeconds`; the worker
 * asks for it only when the run cannot leave the job's user out of its later
 * claims (USE-56, USE-69).
 * A give-back with no wait keeps the job's place in line: it is due at once,
 * behind the jobs that were due before it. With `countConfigAnswer` (which
 * needs a give-back with no wait) the database counts a wrong-setting answer
 * that was about the item, and fails the job and its item at the fifth
 * (USE-52).
 */
export type JobRelease = TokenUsage & { code: string; giveBackAttempt: boolean; notBeforeSeconds: number; nextUtcDay?: boolean; countConfigAnswer?: true };

/** `released`: back in the queue with its attempt given back. `not_analyzed`: as for `FailOutcome`. */
export type ReleaseOutcome = "released" | "retry" | "failed" | "stale" | "not_analyzed";

export type FileRead =
  | { status: "ok"; data: Uint8Array }
  /** The path is not in the job owner's folder. Nothing was asked of storage. */
  | { status: "refused" }
  | { status: "missing" }
  /** The file is longer than the caller allows. Reading stopped at the limit. */
  | { status: "too_large" }
  /**
   * The file was read and won't open with the account's key (USE-140):
   * another account's or item's, changed, or saved before images were
   * sealed. Only a reader that opens what it reads answers this.
   */
  | { status: "unreadable" }
  /**
   * The owner is at their image allowance for the billing cycle (USE-166)
   * until `resetsAt`, an ISO time. Nothing was asked of storage and nothing
   * was counted.
   */
  | { status: "over_budget"; resetsAt: string };

export type ReadFileOptions = { maxBytes: number; signal?: AbortSignal };

/** Whose item, and which one: a job's or a clean-up's. */
export type ItemOwner = { itemId: string; userId: string };
/**
 * Whose folder a storage call is confined to. For the sweep (USE-89) the
 * account may have been deleted; `userId` is then the id its folder names.
 */
export type FileOwner = { userId: string };

/** One stored image to clean (USE-58), claimed with a lease of its own. */
export type ClaimedCleanup = { itemId: string; userId: string; lockToken: string; attempts: number };

/**
 * How `finish_image_cleanup` recorded a clean-up. `gone`: the item was
 * deleted by its owner while the clean-up ran, and no other item of theirs
 * names the file, so a file put back by the clean-up's write is removed.
 */
export type CleanupFinish = "done" | "retry" | "failed" | "stale" | "gone";

export type FileInfo =
  /** `version` changes whenever the file is written; the other two are sent back when it is replaced. */
  | { status: "ok"; version: string; contentType: string; cacheControl: string }
  /** The path is not in the owner's folder. Nothing was asked of storage. */
  | { status: "refused" }
  | { status: "missing" };

/**
 * A database or storage call failed. The message names the operation and
 * nothing more: Postgres puts the failing row, including note text, into an
 * error's details, and storage's errors can name a path, so the original
 * error is never kept, rethrown or logged.
 */
export class QueueError extends Error {
  constructor(
    operation:
      | "claim"
      | "claim_embeds"
      | "load"
      | "account_key"
      | "load_embed"
      | "finish_embed"
      | "complete"
      | "fail"
      | "release"
      | "read_file"
      | "budget"
      | "credit"
      | "claim_cleanups"
      | "cleanup_key"
      | "finish_cleanup"
      | "file_info"
      | "replace_file"
      | "remove_file"
      | "orphan_owners"
      | "list_orphans"
      | "remove_orphans"
      | "unclaimed_sign_ups"
      | "remove_sign_up"
      | "capacity"
      | "count_file_read"
      | "backup_objects"
      | "backup_record"
      | "count_backup_read"
      | "read_backup_file"
      | "rewrap_list"
      | "rewrap_read"
      | "rewrap_write",
  ) {
    super(`queue ${operation} failed`);
    this.name = "QueueError";
  }
}

/**
 * What `ai_admit_job` answered (USE-100), beside the user's own verdict.
 * `app`: the whole app's spend today is at its ceiling. `app_background`: a
 * background job, with the app at 80% of its ceiling counting the jobs in
 * flight. `app_busy`: spend is under the ceiling, but not with every other
 * admitted job still running counted at the most one job can spend; the
 * database records it as the ceiling reached. `stale`: the job is no longer
 * this claim's. `open`: admitted, and the job now reserves that much until
 * its claim ends.
 */
export type AdmitVerdict = BudgetVerdict | "app" | "app_background" | "app_busy" | "stale";

/** What `ai_check_app` found the whole app's spend to be against its ceiling. */
export type AppLevel = "open" | "app_background" | "app";

export type Queue = {
  claimJobs(options: ClaimOptions): Promise<ClaimedJob[]>;
  /** The job's item, or null when it no longer exists. */
  loadItem(job: ClaimedJob): Promise<WorkerItem | null>;
  /**
   * The content key of the job's account, while the job is still this
   * claim's (USE-137). Throws `AccountKeyError` when the account's key won't
   * open or none comes back, `ContentKeyError` when the main key is refused,
   * and `QueueError` when the database fails.
   */
  accountKey(job: ClaimedJob): Promise<AccountKey>;
  /**
   * False when the job's lock was lost: nothing was written. True otherwise.
   * The database drops the description and vector if the item is marked
   * "don't analyze" at that moment, and still finishes the job. When the
   * owner corrects the item while its description is being stored, their
   * correction is read again and the store tried again, three times in all.
   */
  completeJob(job: ClaimedJob, result: JobResult): Promise<boolean>;
  failJob(job: ClaimedJob, failure: JobFailure): Promise<FailOutcome>;
  releaseJob(job: ClaimedJob, release: JobRelease): Promise<ReleaseOutcome>;
  /**
   * Read one stored file for a job, and only from the folder of the job's
   * user, and only while that user is under their image allowance (USE-166):
   * otherwise it answers `over_budget` and storage is not asked. At most
   * `maxBytes` are ever held in memory. Throws `QueueError` when the
   * allowance cannot be checked, or storage fails or takes too long. The
   * bytes taken from storage are counted in the egress estimate and against
   * the user's allowance (`FileReadCount`), whatever the result.
   */
  readFile(job: ClaimedJob, path: string, options: ReadFileOptions): Promise<FileRead>;
  /**
   * Whether the job's user is under `line` today: their whole ceiling, or
   * the 80% imported images are read up to (USE-56), counting `pending`
   * tokens this job has spent but not written yet. `user` means the line is
   * reached. Throws `QueueError` when the check cannot be made; the caller
   * then makes no paid call.
   */
  checkBudget(job: ClaimedJob, pending: TokenUsage, budget: BudgetSettings, line: Line): Promise<BudgetVerdict>;
  /**
   * The check made just before a paid call (USE-100): the user's line as in
   * `checkBudget`, then the whole app's ceiling, with every other job in
   * flight counted at the most one job can spend. Records on the job's own
   * user's row what it found of the whole app. Throws `QueueError` when the
   * check cannot be made; the caller then makes no paid call.
   */
  admitJob(job: ClaimedJob, pending: TokenUsage, budget: BudgetSettings, line: Line): Promise<AdmitVerdict>;
  /**
   * The whole app's spend today against its ceiling, recorded on `job`'s
   * user's row: made after a job of theirs spent, so the screens learn of
   * the ceiling as soon as that spend is written. Throws `QueueError`.
   */
  checkApp(job: ClaimedJob, budget: BudgetSettings): Promise<AppLevel>;
  /**
   * Record, for the job's own user only, that a call of theirs was answered
   * "the account cannot pay" (`out`), that the AI Gateway's own daily budget
   * refused it (`out` and `quota`, USE-100), or that a describe call of
   * theirs was answered (`!out`). Throws `QueueError` when it cannot be
   * written.
   */
  recordCredit(state: { out: boolean; quota?: true; job: ClaimedJob }): Promise<void>;
};

/**
 * What the clean-up of stored images uses (USE-58), apart from the AI queue.
 * Every storage call is confined to the owner's folder, as `readFile` is,
 * and has a time limit of its own. `replaceFile` is the worker's only write
 * to storage. `removeFile` is one of its two removals; the other is the
 * sweep's `removeFiles` (USE-28, `OrphanQueue` below).
 */
export type CleanupQueue = {
  /** Up to `limit` due clean-ups, each with its own user and lease. Throws `QueueError`. */
  claimCleanups(options: { limit: number; visibilitySeconds: number }): Promise<ClaimedCleanup[]>;
  /** The item, read with its owner, or null when it no longer exists. Throws `QueueError`. */
  loadItem(owner: ItemOwner): Promise<WorkerItem | null>;
  /**
   * The content key of the clean-up's account, while the clean-up is still
   * this claim's (USE-140). Never makes one. Null when no row comes back: the
   * account has no key, or the claim was lost. Throws `AccountKeyError` when
   * the row won't open, `ContentKeyError` when the main key is refused, and
   * `QueueError` when the database fails.
   */
  cleanupKey(claim: ClaimedCleanup): Promise<AccountKey | null>;
  /** What storage recorded for the file. Throws `QueueError` when storage fails or takes too long. */
  fileInfo(owner: FileOwner, path: string): Promise<FileInfo>;
  /** As `Queue.readFile`. */
  readFile(owner: FileOwner, path: string, options: ReadFileOptions): Promise<FileRead>;
  /**
   * Write a sealed file over the file, labelled `application/octet-stream`
   * as every sealed file is, with the cache setting storage recorded for it.
   * Only a `SealedFile` is taken, so a plain picture cannot be written
   * (USE-140). Throws `QueueError` when storage fails or takes too long; the
   * write may still have happened.
   */
  replaceFile(owner: FileOwner, path: string, sealed: SealedFile, recorded: { cacheControl: string }): Promise<"replaced" | "refused">;
  /** Remove the file. Removing one that is not there is not an error. Throws `QueueError`. */
  removeFile(owner: FileOwner, path: string): Promise<"removed" | "refused">;
  /**
   * Record how a clean-up ended: `failure` null when the file is clean.
   * `filePath` is the path of the item the clean-up loaded, or null when it
   * loaded none. Throws `QueueError`.
   */
  finishCleanup(claim: ClaimedCleanup, filePath: string | null, failure: { code: string; retryable: boolean } | null): Promise<CleanupFinish>;
};

/**
 * The embed-only lane (USE-51): an item that has a description and no vector
 * gets one embed call, made from what is stored. Every call names the job's
 * user, as the rest of the queue does.
 */
export type EmbedQueue = {
  /** Up to `limit` due embed-only jobs, queued first for accounts that have none open. Throws `QueueError`. */
  claimEmbedJobs(options: EmbedClaimOptions): Promise<ClaimedJob[]>;
  /**
   * The job's item and its stored description, read with the job's user and
   * opened with its account's key, or null when the item is gone. The note is
   * null when there is no description. `unreadable`: the note or the
   * description can't be read, and why. Throws `QueueError`.
   */
  loadEmbedSource(job: ClaimedJob): Promise<EmbedSource | Unreadable | null>;
  /** End the job. Throws `QueueError` when there is no answer. */
  finishEmbedJob(job: ClaimedJob, finish: EmbedFinish): Promise<EmbedFinishAnswer>;
};

/**
 * The sweep of uploaded files that never became items (USE-28), and of the
 * folders of deleted accounts (USE-89). The database decides what may go
 * (`list_orphan_files`); the worker only removes. Every listing and every
 * removal names one user, live or deleted, and `removeFiles` drops any path
 * outside that user's folder before storage is asked.
 */
export type OrphanQueue = {
  /** Up to `limit` accounts, live or deleted, that have a file to sweep, oldest candidate first. Ids only. Throws `QueueError`. */
  orphanOwners(limit: number): Promise<string[]>;
  /** Up to `limit` of the owner's files to sweep, by name, after `after` (null: from the start). Throws `QueueError`. */
  listOrphans(owner: FileOwner, after: string | null, limit: number): Promise<string[]>;
  /**
   * Remove the files. `refused`: paths outside the owner's folder, never sent
   * to storage. `removed`: how many storage reports it deleted. Throws
   * `QueueError` when storage fails or takes too long; some files may still
   * have gone.
   */
  removeFiles(owner: FileOwner, paths: readonly string[]): Promise<{ removed: number; refused: number }>;
};

/**
 * The removal of sign-ups nobody claimed within an hour (USE-106). The
 * database lists them and checks each again before it deletes; every
 * removal names one account.
 */
export type SignUpQueue = {
  /** Up to `limit` (1 to 50) unclaimed sign-ups, oldest first. Ids only. Throws `QueueError`. */
  unclaimedSignUps(limit: number): Promise<string[]>;
  /** Removes the one account if it is still an unclaimed sign-up with no items. True when it was removed. Throws `QueueError`. */
  removeUnclaimedSignUp(userId: string): Promise<boolean>;
};

/**
 * The capacity check of the scheduled run (USE-108, decision 140). The one
 * call made with the service key that is tied to no account (the owner's
 * decision of 16 December 2026, question 2, as for `ai_admit_job`): it reads
 * whole-project totals and answers four numbers, never a row or an id.
 */
export type CapacityQueue = {
  /** Measures, stores, and closes sign-ups past `share`. Whole percents of each limit. Throws `QueueError`. */
  checkCapacity(args: CapacityCheckArgs): Promise<CapacityAnswer>;
};

/**
 * The egress estimate's count of the worker's file reads (USE-108, threat
 * 235). `readFile` is the worker's only storage download and calls it with
 * the bytes it took; exposed so tests can see it.
 */
export type FileReadCount = {
  /**
   * Adds `bytes` to the cycle's count, for the owner's account; 0 sends
   * nothing. Never throws: a failed count, or one the database refuses (more
   * than 16 MiB, which a read never reaches), logs one fixed line and
   * changes nothing else.
   */
  countFileRead(owner: FileOwner, bytes: number): Promise<void>;
};

/** One row of the backup's bookkeeping (USE-47): an object in the bucket, by its opaque name. */
export type BackupObjectRow = {
  kind: "account" | "item" | "file";
  itemId: string | null;
  name: string;
  /** SHA-256 of what the copy was made from, hex. */
  fingerprint: string;
  /** SHA-256 of the stored copy, hex. */
  contentSha256: string;
  versionId: string;
  size: number;
  /** On the account row: when a run last finished the whole account, in ms. */
  checkedAt: number | null;
};

export type BackupObjectPut = Omit<BackupObjectRow, "checkedAt">;

/**
 * The daily backup's calls (USE-47, decision 153). Each names one account:
 * its bookkeeping, what its run read, and its stored images.
 */
export type BackupQueue = {
  /** Every bookkeeping row of the account. Throws `QueueError`. */
  backupObjectsOf(owner: FileOwner): Promise<BackupObjectRow[]>;
  /**
   * Records what was stored for the account, forgets the names hidden, and
   * with `checked` marks the account finished now. Throws `QueueError`.
   */
  backupRecord(owner: FileOwner, put: readonly BackupObjectPut[], forget: readonly string[], checked: boolean): Promise<void>;
  /**
   * Adds `bytes` to the cycle's egress count and answers the cycle's
   * estimate so far in bytes, before the share for everything else. Never
   * the person's image allowance. Throws `QueueError`.
   */
  countBackupRead(owner: FileOwner, bytes: number): Promise<number>;
  /**
   * One stored image, for the backup: confined to the account's folder as
   * `readFile` is, but not held at the person's image allowance (USE-166),
   * which is for what they look at, and not counted here: `tally` is given
   * every byte taken, which the run passes to `countBackupRead`.
   */
  readFileForBackup(owner: FileOwner, path: string, options: ReadFileOptions & { tally: (bytes: number) => void }): Promise<FileRead>;
};

const backupRowSchema = z.object({
  kind: z.enum(["account", "item", "file"]),
  item_id: z.uuid().nullable(),
  name: z.string().regex(/^o\/[a-z2-7]{52}$/),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  content_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  version_id: z.string().regex(/^[\x21-\x7e]{1,1024}$/),
  size: z.number().int().min(0),
  checked_at: z.string().nullable(),
});

/** The most rows one bookkeeping call reads or writes: the database's own limit. */
const BACKUP_PAGE = 1000;

/**
 * Moving account keys to the next main key (USE-142, decision 141). The
 * database lists the accounts (ids only) and replaces a row only while it
 * still holds what was read; every other call names one account.
 */
export type RewrapQueue = {
  /** Up to `limit` (1 to 100) accounts whose key is wrapped with the main key `kekId`, oldest key first. Ids only. Throws `QueueError`. */
  accountKeysToRewrap(kekId: string, limit: number): Promise<string[]>;
  /** The account's stored row, null when it has none. Throws `QueueError`, and `AccountKeyError` for a row that is not a wrapped key. */
  accountKeyForRewrap(userId: string): Promise<WrappedKey | null>;
  /** Replaces the account's row with `next` if it still holds exactly `old`. True when it was replaced. Throws `QueueError`. */
  rewrapAccountKey(userId: string, old: WrappedKey, next: WrappedKey): Promise<boolean>;
};

export type CapacityCheckArgs = { share: number; dbLimit: number; storageLimit: number; egressLimit: number; otherPercent: number };
export type CapacityAnswer = { db: number; storage: number; egress: number; closed: boolean };

const capacityAnswerSchema = z
  .array(
    z.strictObject({
      db_percent: z.number().int().min(0),
      storage_percent: z.number().int().min(0),
      egress_percent: z.number().int().min(0),
      closed: z.boolean(),
    }),
  )
  .length(1);

/** The one bucket that holds saved images. */
const BUCKET = "items";

/** Longest a file read may take: the request and the whole download together. */
export const DEFAULT_FILE_TIMEOUT_MS = 15_000;

// A storage answer that is not recognised as "not found" (see
// storage-errors.ts) fails safe: it is a storage error, and the job is tried
// again and fails after the fifth attempt instead of at once.
const isNotFound = isObjectNotFound;

/** Longest one removal of a page of unconfirmed uploads may take (USE-28). */
export const DEFAULT_ORPHAN_REMOVE_TIMEOUT_MS = 10_000;

/** Longest any one database call may take before the worker gives up on it. */
export const DEFAULT_DB_TIMEOUT_MS = 5_000;

type Operation = ConstructorParameters<typeof QueueError>[0];

/** What `complete_enrich_job` gets in place of a description from a job that stores none. */
const NOTHING_SEALED: Record<keyof SealedDescription, null> = {
  p_title_sealed: null,
  p_summary_sealed: null,
  p_item_type_sealed: null,
  p_tags_sealed: null,
  p_extracted_text_sealed: null,
  p_final_url_sealed: null,
  p_model: null,
  p_own_words: null,
  p_text_words: null,
  p_words_version: null,
};

/**
 * Bound one database call. The signal cancels the request; the race covers a
 * connection that ignores the signal. Without this a database that stops
 * answering would hold a worker run until the host kills it.
 */
async function bounded<T>(operation: Operation, timeoutMs: number, call: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new QueueError(operation));
    }, timeoutMs);
  });
  try {
    const work = Promise.resolve(call(controller.signal));
    work.catch(() => {});
    return await Promise.race([work, deadline]);
  } catch {
    // Whatever went wrong, only the operation's name leaves this module.
    throw new QueueError(operation);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The worker's queue. `timeoutMs` bounds each database call, and the storage
 * calls that move no file (looking a file up, removing one); `fileTimeoutMs`
 * bounds each read or write of a whole file; `orphanRemoveTimeoutMs` bounds
 * each removal of a page of unconfirmed uploads.
 */
export function createQueue(
  client: SupabaseClient = createServiceClient(),
  {
    timeoutMs = DEFAULT_DB_TIMEOUT_MS,
    fileTimeoutMs = DEFAULT_FILE_TIMEOUT_MS,
    orphanRemoveTimeoutMs = DEFAULT_ORPHAN_REMOVE_TIMEOUT_MS,
    log = createWorkerLogger(),
  }: { timeoutMs?: number; fileTimeoutMs?: number; orphanRemoveTimeoutMs?: number; log?: WorkerLogger } = {},
): Queue & CleanupQueue & EmbedQueue & OrphanQueue & SignUpQueue & CapacityQueue & FileReadCount & RewrapQueue & BackupQueue {
  /** `FileReadCount.countFileRead`, below. */
  async function countFileRead(owner: FileOwner, bytes: number): Promise<void> {
    if (bytes === 0) return;
    try {
      const { error } = await bounded("count_file_read", timeoutMs, (signal) =>
        client.rpc("count_file_read", { p_user_id: owner.userId, p_bytes: bytes }).abortSignal(signal),
      );
      if (error) throw new QueueError("count_file_read");
    } catch {
      // The read's own result stands. Only a fixed line leaves: no path, no
      // account, no size and no error text.
      log({ event: "capacity", outcome: "count_failed" });
    }
  }

  /**
   * One file from the bucket, as a stream, so that a file larger than the
   * limit is never loaded: storage's own record of the size is not relied
   * on. `taken` hears every byte as it arrives. The caller has checked the
   * path is in the owner's folder.
   */
  async function download(operation: "read_file" | "read_backup_file", path: string, maxBytes: number, signal: AbortSignal | undefined, taken: (bytes: number) => void): Promise<FileRead> {
    return bounded(operation, fileTimeoutMs, async (timeout): Promise<FileRead> => {
      const stop = signal ? AbortSignal.any([timeout, signal]) : timeout;
      const { data, error } = await client.storage.from(BUCKET).download(path, {}, { signal: stop, cache: "no-store" }).asStream();
      if (error) {
        if (isNotFound(error)) return { status: "missing" };
        throw new QueueError(operation);
      }
      const reader = data.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          taken(value.byteLength);
          if (size > maxBytes) return { status: "too_large" };
          chunks.push(value);
        }
      } finally {
        // Ends the download when reading stopped early; harmless otherwise.
        reader.cancel().catch(() => {});
      }
      const bytes = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.byteLength;
      }
      return { status: "ok", data: bytes };
    });
  }

  /** `Queue.accountKey`, below. */
  async function accountKey(job: ClaimedJob): Promise<AccountKey> {
    // A wrong main key makes nothing, and asks the database nothing.
    requireMainKey();
    /** The account's stored row, offering `candidate` first if there is one. Null: no row. */
    const ask = async (candidate: WrappedKey | null): Promise<unknown> => {
      const { data, error } = await bounded("account_key", timeoutMs, (signal) => client.rpc("job_account_key", {
        p_job_id: job.jobId,
        p_user_id: job.userId,
        p_lock_token: job.lockToken,
        p_kek_id: candidate?.kekId ?? null,
        p_wrapped: candidate ? bytesForDatabase(candidate.wrapped) : null,
      }).abortSignal(signal));
      if (error) throw new QueueError("account_key");
      const found: unknown = Array.isArray(data) ? data[0] : data;
      return found ?? null;
    };
    // Read first, as a capture token's save does (USE-153): only an account
    // with no key is offered one. No row even after the offer means the job's
    // lock was lost, which its release then says.
    const row = keyRowFromDatabase((await ask(null)) ?? (await ask(newWrappedCandidate(job.userId))));
    if (!row) throw new AccountKeyError("malformed_row");
    // The account's id binds the wrap, so another account's key would not
    // open here.
    return openAccountKey(job.userId, row);
  }

  return {
    accountKey,

    async claimJobs(options) {
      const { data, error } = await bounded("claim", timeoutMs, (signal) => client.rpc("claim_jobs", {
        p_limit: options.limit,
        p_global_max: options.globalMax,
        p_per_user_max: options.perUserMax,
        p_visibility_seconds: options.visibilitySeconds,
        p_item_kinds: options.itemKinds,
        p_skip_job_ids: options.skipJobIds,
        p_skip_background_users: options.skipBackgroundUsers,
        p_skip_users: options.skipUsers,
      }).abortSignal(signal));
      const rows = z.array(claimedJobSchema).safeParse(data);
      if (error || !rows.success) throw new QueueError("claim");
      return rows.data.map((row) => ({
        jobId: row.job_id,
        userId: row.user_id,
        itemId: row.item_id,
        kind: row.kind,
        attempts: row.attempts,
        maxAttempts: row.max_attempts,
        lockToken: row.lock_token,
        priority: row.priority,
      }));
    },

    async loadItem(owner: ItemOwner) {
      // Never final_url: the address a page led to must not reach the
      // fetcher or a model, and every read starts from the saved address.
      // Never shared_title_sealed: the title another app sent with a link
      // must not reach a model either (USE-209, threat 273).
      const { data, error } = await bounded("load", timeoutMs, (signal) =>
        client
          .from("items")
          .select("id, user_id, kind, source_url_sealed, file_path, user_note_sealed, skip_ai")
          .eq("id", owner.itemId)
          .eq("user_id", owner.userId)
          .abortSignal(signal)
          .maybeSingle(),
      );
      if (error) throw new QueueError("load");
      if (data === null) return null;
      const row = itemSchema.safeParse(data);
      if (!row.success) throw new QueueError("load");
      return {
        id: row.data.id,
        userId: row.data.user_id,
        kind: row.data.kind,
        sourceUrl: null,
        filePath: row.data.file_path,
        userNote: null,
        skipAi: row.data.skip_ai,
        sourceUrlSealed: row.data.source_url_sealed,
        userNoteSealed: row.data.user_note_sealed,
      };
    },

    async completeJob(job, result) {
      const { content } = result;
      // Sealed once, for the job's own item: only the words of the title and
      // tags depend on what the owner may be changing meanwhile.
      const sealed = content ? sealDescription(job.itemId, content) : NOTHING_SEALED;
      return bounded("complete", timeoutMs, async (signal) => {
        for (let tries = 0; tries < STORE_TRIES; tries += 1) {
          let headWords: number[] | null = null;
          let ownerChangedAt: string | null = null;
          if (content) {
            const stored = await client
              .from("item_content")
              .select("owner_title_sealed, owner_tags_added_sealed, owner_tags_removed_sealed, owner_changed_at")
              .eq("item_id", job.itemId)
              .eq("user_id", job.userId)
              .abortSignal(signal)
              .maybeSingle();
            const owner = ownerRowSchema.nullable().safeParse(stored.data);
            if (stored.error || !owner.success) throw new QueueError("complete");
            headWords = shownWords(content, openOwnerValues(content.key, job.itemId, owner.data));
            ownerChangedAt = owner.data?.owner_changed_at ?? null;
          }
          const { data, error } = await client
            .rpc("complete_enrich_job", {
              p_job_id: job.jobId,
              p_user_id: job.userId,
              p_lock_token: job.lockToken,
              p_store_content: content !== null,
              ...sealed,
              p_head_words: headWords,
              p_owner_changed_at: ownerChangedAt,
              p_embedding: result.embedding?.vector ?? null,
              p_embedding_model: result.embedding?.model ?? null,
              p_ai_input_tokens: result.aiInputTokens,
              p_ai_output_tokens: result.aiOutputTokens,
              p_embedding_tokens: result.embeddingTokens,
            })
            .abortSignal(signal);
          const answer = z.enum(["done", "stale", "owner_changed"]).safeParse(data);
          if (error || !answer.success) throw new QueueError("complete");
          if (answer.data !== "owner_changed") return answer.data === "done";
        }
        throw new QueueError("complete");
      });
    },

    async failJob(job, failure) {
      const { data, error } = await bounded("fail", timeoutMs, (signal) => client.rpc("fail_job", {
        p_job_id: job.jobId,
        p_user_id: job.userId,
        p_lock_token: job.lockToken,
        p_error_code: failure.code,
        p_retryable: failure.retryable,
        p_ai_input_tokens: failure.aiInputTokens,
        p_ai_output_tokens: failure.aiOutputTokens,
        p_embedding_tokens: failure.embeddingTokens,
      }).abortSignal(signal));
      const outcome = z.enum(["retry", "failed", "stale", "not_analyzed"]).safeParse(data);
      if (error || !outcome.success) throw new QueueError("fail");
      return outcome.data;
    },

    async releaseJob(job, release) {
      const { data, error } = await bounded("release", timeoutMs, (signal) => client.rpc("release_job", {
        p_job_id: job.jobId,
        p_user_id: job.userId,
        p_lock_token: job.lockToken,
        p_error_code: release.code,
        p_give_back_attempt: release.giveBackAttempt,
        p_not_before_seconds: release.notBeforeSeconds,
        p_ai_input_tokens: release.aiInputTokens,
        p_ai_output_tokens: release.aiOutputTokens,
        p_embedding_tokens: release.embeddingTokens,
        p_next_utc_day: release.nextUtcDay === true,
        p_count_config_answer: release.countConfigAnswer === true,
      }).abortSignal(signal));
      const outcome = z.enum(["released", "retry", "failed", "stale", "not_analyzed"]).safeParse(data);
      if (error || !outcome.success) throw new QueueError("release");
      return outcome.data;
    },

    async checkBudget(job, pending, budget, line) {
      // The job's own user's row for the UTC day, and no other. The amounts
      // go as exact decimal text (USE-76).
      const { data, error } = await bounded("budget", timeoutMs, (signal) => client.rpc("ai_budget_for_job", {
        p_user_id: job.userId,
        p_pending_input: pending.aiInputTokens,
        p_pending_output: pending.aiOutputTokens,
        p_pending_embed: pending.embeddingTokens,
        ...budgetArgs(budget, line),
      }).abortSignal(signal));
      const verdict = z.enum(["open", "user"]).safeParse(data);
      if (error || !verdict.success) throw new QueueError("budget");
      return verdict.data;
    },

    async admitJob(job, pending, budget, line) {
      // The job's own claim, its user's line, and the whole app's ceiling
      // with R for every other job in flight. The amounts as exact decimal
      // text.
      const { data, error } = await bounded("budget", timeoutMs, (signal) => client.rpc("ai_admit_job", {
        p_user_id: job.userId,
        p_job_id: job.jobId,
        p_lock_token: job.lockToken,
        p_pending_input: pending.aiInputTokens,
        p_pending_output: pending.aiOutputTokens,
        p_pending_embed: pending.embeddingTokens,
        ...budgetArgs(budget, line),
        ...appArgs(budget, JOB_TOKEN_BOUND),
      }).abortSignal(signal));
      const verdict = z.enum(["open", "user", "app", "app_background", "app_busy", "stale"]).safeParse(data);
      if (error || !verdict.success) throw new QueueError("budget");
      return verdict.data;
    },

    async checkApp(job, budget) {
      const { data, error } = await bounded("budget", timeoutMs, (signal) => client.rpc("ai_check_app", {
        p_user_id: job.userId,
        ...priceArgs(budget.prices),
        ...appArgs(budget, JOB_TOKEN_BOUND),
      }).abortSignal(signal));
      const level = z.enum(["open", "app_background", "app"]).safeParse(data);
      if (error || !level.success) throw new QueueError("budget");
      return level.data;
    },

    async recordCredit(state) {
      const { error } = await bounded("credit", timeoutMs, (signal) =>
        state.out && state.quota
          ? client.rpc("record_ai_quota", { p_user_id: state.job.userId }).abortSignal(signal)
          : client.rpc("record_ai_credit", { p_user_id: state.job.userId, p_out: state.out }).abortSignal(signal),
      );
      if (error) throw new QueueError("credit");
    },

    // --- The embed-only lane (USE-51) ------------------------------------

    async claimEmbedJobs(options) {
      const { data, error } = await bounded("claim_embeds", timeoutMs, (signal) => client.rpc("claim_embed_jobs", {
        p_limit: options.limit,
        p_global_max: options.globalMax,
        p_per_user_max: options.perUserMax,
        p_skip_background_users: options.skipBackgroundUsers,
        p_skip_users: options.skipUsers,
      }).abortSignal(signal));
      const rows = z.array(claimedJobSchema).safeParse(data);
      if (error || !rows.success) throw new QueueError("claim_embeds");
      return rows.data.map((row) => ({
        jobId: row.job_id,
        userId: row.user_id,
        itemId: row.item_id,
        kind: row.kind,
        attempts: row.attempts,
        maxAttempts: row.max_attempts,
        lockToken: row.lock_token,
        priority: row.priority,
      }));
    },

    async loadEmbedSource(job) {
      // Both reads carry the job's user: a job whose ids do not belong
      // together finds nothing.
      const [item, content] = await Promise.all([
        bounded("load_embed", timeoutMs, (signal) =>
          client.from("items").select("id, user_id, kind, status, skip_ai, user_note_sealed").eq("id", job.itemId).eq("user_id", job.userId).abortSignal(signal).maybeSingle(),
        ),
        bounded("load_embed", timeoutMs, (signal) =>
          client.from("item_content").select("title_sealed, summary_sealed, tags_sealed, extracted_text_sealed, model").eq("item_id", job.itemId).eq("user_id", job.userId).abortSignal(signal).maybeSingle(),
        ),
      ]);
      if (item.error || content.error) throw new QueueError("load_embed");
      if (item.data === null) return null;
      const row = embedItemSchema.safeParse(item.data);
      const stored = content.data === null ? null : embedContentSchema.safeParse(content.data);
      if (!row.success || (stored !== null && !stored.success)) throw new QueueError("load_embed");
      const found = { id: row.data.id, userId: row.data.user_id, kind: row.data.kind, status: row.data.status, skipAi: row.data.skip_ai };
      // No description: no vector is made, so the note is not opened.
      if (!stored?.data) return { item: { ...found, userNote: null }, content: null };
      const columns = stored.data;
      const key = async (): Promise<KeyAnswer> => {
        try {
          return await accountKey(job);
        } catch (error) {
          if (error instanceof ContentKeyError) return "content_key";
          if (error instanceof AccountKeyError) return "account_key";
          throw error;
        }
      };
      // Nothing is written here for one that can't be read: the job's own
      // line in the log says it.
      const opened = await openFields(
        job.itemId,
        {
          note: { field: "items.user_note", sealed: row.data.user_note_sealed },
          title: { field: "item_content.title", sealed: columns.title_sealed },
          summary: { field: "item_content.summary", sealed: columns.summary_sealed },
          tags: { field: "item_content.tags", sealed: columns.tags_sealed },
          text: { field: "item_content.extracted_text", sealed: columns.extracted_text_sealed },
        },
        key,
        () => {},
      );
      if (isUnreadable(opened)) return opened;
      return { item: { ...found, userNote: opened.note }, content: { title: opened.title, summary: opened.summary, tags: opened.tags ?? [], extractedText: opened.text, model: columns.model } };
    },

    async finishEmbedJob(job, finish) {
      const { data, error } = await bounded("finish_embed", timeoutMs, (signal) => client.rpc("finish_embed_job", {
        p_job_id: job.jobId,
        p_user_id: job.userId,
        p_lock_token: job.lockToken,
        p_outcome: finish.outcome,
        p_error_code: finish.outcome === "store" ? null : finish.code,
        p_wait_seconds: finish.outcome === "hold" ? finish.waitSeconds : 0,
        p_next_utc_day: finish.outcome === "hold" && finish.nextUtcDay,
        p_embedding: finish.outcome === "store" ? finish.vector : null,
        p_embedding_model: finish.outcome === "store" ? finish.model : null,
        p_embedding_tokens: finish.embeddingTokens,
      }).abortSignal(signal));
      const answer = z.enum(EMBED_FINISH_ANSWERS).safeParse(data);
      if (error || !answer.success) throw new QueueError("finish_embed");
      return answer.data;
    },

    async readFile(owner: FileOwner, path: string, { maxBytes, signal }: ReadFileOptions) {
      // The service key can read every user's files. This check is what
      // confines a job to its own user's folder, so it comes before anything
      // is asked of storage, whatever the caller has already checked.
      if (!isInOwnFolder(owner.userId, path)) return { status: "refused" };

      // Before the download, for the same user (USE-166): an account at its
      // image allowance reads nothing until the cycle turns. A check that
      // fails or takes too long fails the read, as a storage failure does,
      // so nothing is read unchecked.
      const { data: reached, error: budgetError } = await bounded("read_file", timeoutMs, (signal) =>
        client.rpc("file_read_budget", { p_user_id: owner.userId }).abortSignal(signal),
      );
      if (budgetError) throw new QueueError("read_file");
      if (reached !== null) {
        const at = z.string().refine((value) => Number.isFinite(Date.parse(value))).safeParse(reached);
        if (!at.success) throw new QueueError("read_file");
        return { status: "over_budget", resetsAt: new Date(Date.parse(at.data)).toISOString() };
      }

      // Every byte taken from storage left Supabase, so it is egress
      // (USE-108): counted after the read however it ended, too large or
      // broken off part way included, and outside the read's own time limit,
      // so a slow count never fails a read. A missing file reads no body.
      let size = 0;
      try {
        return await download("read_file", path, maxBytes, signal, (bytes) => {
          size += bytes;
        });
      } finally {
        if (size > 0) await countFileRead(owner, size);
      }
    },

    countFileRead,

    // --- The clean-up of stored images (USE-58) ---------------------------
    //
    // The storage client takes no cancel signal for these calls, so each is
    // given up at its time limit; a write given up that way may still land,
    // and then holds the clean copy (threat 136).

    async claimCleanups({ limit, visibilitySeconds }) {
      const { data, error } = await bounded("claim_cleanups", timeoutMs, (signal) =>
        client.rpc("claim_image_cleanups", { p_limit: limit, p_visibility_seconds: visibilitySeconds }).abortSignal(signal),
      );
      const rows = z.array(claimedCleanupSchema).safeParse(data);
      if (error || !rows.success) throw new QueueError("claim_cleanups");
      return rows.data.map((row) => ({ itemId: row.item_id, userId: row.user_id, lockToken: row.lock_token, attempts: row.attempts }));
    },

    async cleanupKey(claim) {
      // A wrong main key asks the database nothing.
      requireMainKey();
      const { data, error } = await bounded("cleanup_key", timeoutMs, (signal) =>
        client.rpc("cleanup_account_key", { p_item_id: claim.itemId, p_user_id: claim.userId, p_lock_token: claim.lockToken }).abortSignal(signal),
      );
      if (error) throw new QueueError("cleanup_key");
      const found: unknown = Array.isArray(data) ? data[0] : data;
      if (found === undefined || found === null) return null;
      const row = keyRowFromDatabase(found);
      if (!row) throw new AccountKeyError("malformed_row");
      // The clean-up's user binds the wrap, so another account's key would not open here.
      return openAccountKey(claim.userId, row);
    },

    async fileInfo(owner, path) {
      // As for a read: the folder first, before storage is asked anything.
      if (!isInOwnFolder(owner.userId, path)) return { status: "refused" };
      return bounded("file_info", timeoutMs, async (): Promise<FileInfo> => {
        const { data, error } = await client.storage.from(BUCKET).info(path);
        if (error) {
          if (isNotFound(error)) return { status: "missing" };
          throw new QueueError("file_info");
        }
        const recorded = fileInfoSchema.safeParse(data);
        if (!recorded.success) throw new QueueError("file_info");
        return { status: "ok", ...recorded.data };
      });
    },

    async replaceFile(owner, path, sealed, recorded) {
      // The worker's one write. Only into the owner's folder, only sealed,
      // with the one label every sealed file has, and with the cache setting
      // storage recorded for the file, sent back as it was.
      if (!isInOwnFolder(owner.userId, path)) return "refused";
      return bounded("replace_file", fileTimeoutMs, async () => {
        const { error } = await client.storage.from(BUCKET).update(path, sealed, { contentType: SEALED_FILE_LABEL, headers: { "cache-control": recorded.cacheControl } });
        if (error) throw new QueueError("replace_file");
        return "replaced" as const;
      });
    },

    async removeFile(owner, path) {
      if (!isInOwnFolder(owner.userId, path)) return "refused";
      return bounded("remove_file", timeoutMs, async () => {
        const { error } = await client.storage.from(BUCKET).remove([path]);
        if (error) throw new QueueError("remove_file");
        return "removed" as const;
      });
    },

    // --- The sweep of unconfirmed uploads (USE-28) ------------------------

    async orphanOwners(limit) {
      const { data, error } = await bounded("orphan_owners", timeoutMs, (signal) => client.rpc("orphan_file_owners", { p_limit: limit }).abortSignal(signal));
      const rows = z.array(z.uuid()).safeParse(data);
      if (error || !rows.success) throw new QueueError("orphan_owners");
      return rows.data;
    },

    async listOrphans(owner, after, limit) {
      const { data, error } = await bounded("list_orphans", timeoutMs, (signal) =>
        client.rpc("list_orphan_files", { p_user_id: owner.userId, p_after: after, p_limit: limit }).abortSignal(signal),
      );
      const rows = z.array(z.string()).safeParse(data);
      if (error || !rows.success) throw new QueueError("list_orphans");
      return rows.data;
    },

    async removeFiles(owner, paths) {
      // The database listed these for this owner. This check is still what
      // confines the service key to the owner's folder, so it comes first,
      // for every path, whatever the caller has checked.
      const allowed = paths.filter((path) => isInOwnFolder(owner.userId, path));
      const refused = paths.length - allowed.length;
      if (allowed.length === 0) return { removed: 0, refused };
      return bounded("remove_orphans", orphanRemoveTimeoutMs, async () => {
        const { data, error } = await client.storage.from(BUCKET).remove(allowed);
        // Only how many storage says it deleted is kept: its rows and its
        // errors name paths.
        const rows = z.array(z.unknown()).safeParse(data);
        if (error || !rows.success) throw new QueueError("remove_orphans");
        return { removed: Math.min(rows.data.length, allowed.length), refused };
      });
    },

    // --- Sign-ups nobody claimed (USE-106) -------------------------------

    async unclaimedSignUps(limit) {
      const { data, error } = await bounded("unclaimed_sign_ups", timeoutMs, (signal) => client.rpc("unclaimed_sign_ups", { p_limit: limit }).abortSignal(signal));
      const rows = z.array(z.uuid()).safeParse(data);
      if (error || !rows.success) throw new QueueError("unclaimed_sign_ups");
      return rows.data;
    },

    async removeUnclaimedSignUp(userId) {
      const { data, error } = await bounded("remove_sign_up", timeoutMs, (signal) => client.rpc("remove_unclaimed_sign_up", { p_user_id: userId }).abortSignal(signal));
      if (error || typeof data !== "boolean") throw new QueueError("remove_sign_up");
      return data;
    },

    // --- Moving account keys to the next main key (USE-142) -----------------

    async accountKeysToRewrap(kekId, limit) {
      const { data, error } = await bounded("rewrap_list", timeoutMs, (signal) =>
        client.rpc("account_keys_to_rewrap", { p_kek_id: kekId, p_limit: limit }).abortSignal(signal),
      );
      const rows = z.array(z.uuid()).safeParse(data);
      if (error || !rows.success) throw new QueueError("rewrap_list");
      return rows.data;
    },

    async accountKeyForRewrap(userId) {
      const { data, error } = await bounded("rewrap_read", timeoutMs, (signal) => client.rpc("account_key_for_rewrap", { p_user_id: userId }).abortSignal(signal));
      if (error || !Array.isArray(data) || data.length > 1) throw new QueueError("rewrap_read");
      if (data.length === 0) return null;
      const row = keyRowFromDatabase(data[0]);
      if (!row) throw new AccountKeyError("malformed_row");
      return row;
    },

    async rewrapAccountKey(userId, old, next) {
      const { data, error } = await bounded("rewrap_write", timeoutMs, (signal) =>
        client
          .rpc("rewrap_account_key", {
            p_user_id: userId,
            p_old_kek_id: old.kekId,
            p_old_wrapped: bytesForDatabase(old.wrapped),
            p_new_kek_id: next.kekId,
            p_new_wrapped: bytesForDatabase(next.wrapped),
          })
          .abortSignal(signal),
      );
      if (error || typeof data !== "boolean") throw new QueueError("rewrap_write");
      return data;
    },

    // --- The capacity check (USE-108) ---------------------------------------

    async checkCapacity(args) {
      const { data, error } = await bounded("capacity", timeoutMs, (signal) =>
        client
          .rpc("check_capacity", {
            p_share: args.share,
            p_db_limit: args.dbLimit,
            p_storage_limit: args.storageLimit,
            p_egress_limit: args.egressLimit,
            p_other_percent: args.otherPercent,
          })
          .abortSignal(signal),
      );
      const rows = capacityAnswerSchema.safeParse(data);
      if (error || !rows.success) throw new QueueError("capacity");
      const [row] = rows.data;
      return { db: row.db_percent, storage: row.storage_percent, egress: row.egress_percent, closed: row.closed };
    },

    async finishCleanup(claim, filePath, failure) {
      const { data, error } = await bounded("finish_cleanup", timeoutMs, (signal) =>
        client
          .rpc("finish_image_cleanup", {
            p_item_id: claim.itemId,
            p_user_id: claim.userId,
            p_lock_token: claim.lockToken,
            p_file_path: filePath,
            p_error_code: failure?.code ?? null,
            p_retryable: failure?.retryable ?? false,
          })
          .abortSignal(signal),
      );
      const outcome = z.enum(["done", "retry", "failed", "stale", "gone"]).safeParse(data);
      if (error || !outcome.success) throw new QueueError("finish_cleanup");
      return outcome.data;
    },

    // --- The daily backup (USE-47) -----------------------------------------

    async backupObjectsOf(owner) {
      const rows: BackupObjectRow[] = [];
      let after: string | null = null;
      for (;;) {
        const from = after;
        const { data, error } = await bounded("backup_objects", timeoutMs, (signal) =>
          client.rpc("backup_objects_of", { p_user_id: owner.userId, p_after: from, p_limit: BACKUP_PAGE }).abortSignal(signal),
        );
        const page = z.array(backupRowSchema).max(BACKUP_PAGE).safeParse(data);
        if (error || !page.success) throw new QueueError("backup_objects");
        for (const row of page.data) {
          const checkedAt = row.checked_at === null ? null : Date.parse(row.checked_at);
          if (checkedAt !== null && !Number.isFinite(checkedAt)) throw new QueueError("backup_objects");
          rows.push({ kind: row.kind, itemId: row.item_id, name: row.name, fingerprint: row.fingerprint, contentSha256: row.content_sha256, versionId: row.version_id, size: row.size, checkedAt });
        }
        if (page.data.length < BACKUP_PAGE) return rows;
        after = page.data[page.data.length - 1].name;
      }
    },

    async backupRecord(owner, put, forget, checked) {
      // In pieces the database takes; the account is marked finished only
      // with the last one, after everything is recorded.
      const pieces = Math.max(1, Math.ceil(put.length / BACKUP_PAGE), Math.ceil(forget.length / BACKUP_PAGE));
      for (let piece = 0; piece < pieces; piece++) {
        const entries = put.slice(piece * BACKUP_PAGE, (piece + 1) * BACKUP_PAGE).map((entry) => ({
          kind: entry.kind,
          item_id: entry.itemId,
          name: entry.name,
          fingerprint: entry.fingerprint,
          content_sha256: entry.contentSha256,
          version_id: entry.versionId,
          size: String(entry.size),
        }));
        const { error } = await bounded("backup_record", timeoutMs, (signal) =>
          client
            .rpc("backup_record", {
              p_user_id: owner.userId,
              p_put: entries,
              p_forget: forget.slice(piece * BACKUP_PAGE, (piece + 1) * BACKUP_PAGE),
              p_checked: checked && piece === pieces - 1,
            })
            .abortSignal(signal),
        );
        if (error) throw new QueueError("backup_record");
      }
    },

    async countBackupRead(owner, bytes) {
      const { data, error } = await bounded("count_backup_read", timeoutMs, (signal) =>
        client.rpc("count_backup_read", { p_user_id: owner.userId, p_bytes: Math.ceil(bytes) }).abortSignal(signal),
      );
      const estimate = z.number().int().min(0).safeParse(data);
      if (error || !estimate.success) throw new QueueError("count_backup_read");
      return estimate.data;
    },

    async readFileForBackup(owner, path, { maxBytes, signal, tally }) {
      // As for readFile: nothing is asked of storage outside the folder.
      if (!isInOwnFolder(owner.userId, path)) return { status: "refused" };
      return download("read_backup_file", path, maxBytes, signal, tally);
    },
  };
}
