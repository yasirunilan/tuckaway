import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { budgetArgs, type BudgetSettings, type BudgetVerdict } from "@/lib/ai/budget";
import { isInOwnFolder } from "@/lib/storage-path";
import { createServiceClient } from "@/lib/supabase/service";

// The only worker module that touches the service-key client. The client
// bypasses row-level security, so every call here carries the job's user_id:
// the database functions match on it, loadItem filters by it, and readFile
// reads only inside that user's folder. Nothing else in the worker can reach
// the client.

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
});

const itemSchema = z.object({
  id: z.uuid(),
  user_id: z.uuid(),
  kind: z.enum(ITEM_KINDS),
  source_url: z.string().nullable(),
  file_path: z.string().nullable(),
  user_note: z.string().nullable(),
  skip_ai: z.boolean(),
});

export type ClaimedJob = {
  jobId: string;
  userId: string;
  itemId: string;
  kind: string;
  attempts: number;
  maxAttempts: number;
  lockToken: string;
};

export type WorkerItem = {
  id: string;
  userId: string;
  kind: ItemKind;
  sourceUrl: string | null;
  filePath: string | null;
  userNote: string | null;
  skipAi: boolean;
};

export type ClaimOptions = {
  limit: number;
  globalMax: number;
  perUserMax: number;
  visibilitySeconds: number;
  itemKinds: ItemKind[];
};

export type TokenUsage = { aiInputTokens: number; aiOutputTokens: number; embeddingTokens: number };

export type JobResult = TokenUsage & {
  /** null: finish the job without storing a description ("don't analyze"). */
  content: {
    title: string;
    summary: string | null;
    itemType: string;
    tags: string[];
    extractedText: string | null;
    model: string;
  } | null;
  embedding: { vector: number[]; model: string } | null;
};

export type JobFailure = TokenUsage & { code: string; retryable: boolean };

export type FailOutcome = "retry" | "failed" | "stale";

/**
 * A job handed back to the queue by `release_job`. With `giveBackAttempt`
 * the attempt its claim counted is returned and the job always goes back;
 * without, it is a failed attempt like any other, held back at least
 * `notBeforeSeconds` (at most an hour), and fails when no attempt is left.
 * With `nextUtcDay` (which needs `giveBackAttempt`) the database holds the
 * job until the next UTC midnight and ignores `notBeforeSeconds`.
 */
export type JobRelease = TokenUsage & { code: string; giveBackAttempt: boolean; notBeforeSeconds: number; nextUtcDay?: boolean };

/** `released`: back in the queue with its attempt given back. */
export type ReleaseOutcome = "released" | "retry" | "failed" | "stale";

export type FileRead =
  | { status: "ok"; data: Uint8Array }
  /** The path is not in the job owner's folder. Nothing was asked of storage. */
  | { status: "refused" }
  | { status: "missing" }
  /** The file is longer than the caller allows. Reading stopped at the limit. */
  | { status: "too_large" };

export type ReadFileOptions = { maxBytes: number; signal?: AbortSignal };

/**
 * A database call failed. The message names the operation and nothing more:
 * Postgres puts the failing row, including note text, into an error's
 * details, so the original error is never kept, rethrown or logged.
 */
export class QueueError extends Error {
  constructor(operation: "claim" | "load" | "complete" | "fail" | "release" | "read_file" | "budget") {
    super(`queue ${operation} failed`);
    this.name = "QueueError";
  }
}

export type Queue = {
  claimJobs(options: ClaimOptions): Promise<ClaimedJob[]>;
  /** The job's item, or null when it no longer exists. */
  loadItem(job: ClaimedJob): Promise<WorkerItem | null>;
  /**
   * False when the job's lock was lost: nothing was written. True otherwise.
   * The database drops the description and vector if the item is marked
   * "don't analyze" at that moment, and still finishes the job.
   */
  completeJob(job: ClaimedJob, result: JobResult): Promise<boolean>;
  failJob(job: ClaimedJob, failure: JobFailure): Promise<FailOutcome>;
  releaseJob(job: ClaimedJob, release: JobRelease): Promise<ReleaseOutcome>;
  /**
   * Read one stored file for a job, and only from the folder of the job's
   * user. At most `maxBytes` are ever held in memory. Throws `QueueError`
   * when storage fails or takes too long.
   */
  readFile(job: ClaimedJob, path: string, options: ReadFileOptions): Promise<FileRead>;
  /**
   * Whether the job's user, and the deployment, are under today's ceilings,
   * counting `pending` tokens this job has spent but not written yet. Throws
   * `QueueError` when the check cannot be made; the caller then makes no
   * paid call.
   */
  checkBudget(job: ClaimedJob, pending: TokenUsage, budget: BudgetSettings): Promise<BudgetVerdict>;
};

/** The one bucket that holds saved images. */
const BUCKET = "items";

/** Longest a file read may take: the request and the whole download together. */
export const DEFAULT_FILE_TIMEOUT_MS = 15_000;

// Storage answers "not found" with the status inside the error body, and
// depending on its version with or without the matching HTTP status. It says
// the same 404 when the bucket itself is missing, which is a broken
// deployment and not a missing file. So the answer is read by its error
// code where storage sends one (`NoSuchKey`), and otherwise by a 404 whose
// message names the object. An answer that is not recognised fails safe: it
// is a storage error, and the job is tried again and fails after the fifth
// attempt instead of at once.
function isNotFound(error: unknown): boolean {
  const { status, statusCode, message, code } = (error ?? {}) as { status?: unknown; statusCode?: unknown; message?: unknown; code?: unknown };
  if (typeof code === "string" && code) return code === "NoSuchKey";
  const text = typeof message === "string" ? message.toLowerCase() : "";
  return (status === 404 || String(statusCode) === "404") && text.includes("object") && !text.includes("bucket");
}

/** Longest any one database call may take before the worker gives up on it. */
export const DEFAULT_DB_TIMEOUT_MS = 5_000;

type Operation = ConstructorParameters<typeof QueueError>[0];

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

export function createQueue(
  client: SupabaseClient = createServiceClient(),
  {
    timeoutMs = DEFAULT_DB_TIMEOUT_MS,
    fileTimeoutMs = DEFAULT_FILE_TIMEOUT_MS,
  }: { timeoutMs?: number; fileTimeoutMs?: number } = {},
): Queue {
  return {
    async claimJobs(options) {
      const { data, error } = await bounded("claim", timeoutMs, (signal) => client.rpc("claim_jobs", {
        p_limit: options.limit,
        p_global_max: options.globalMax,
        p_per_user_max: options.perUserMax,
        p_visibility_seconds: options.visibilitySeconds,
        p_item_kinds: options.itemKinds,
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
      }));
    },

    async loadItem(job) {
      const { data, error } = await bounded("load", timeoutMs, (signal) =>
        client
          .from("items")
          .select("id, user_id, kind, source_url, file_path, user_note, skip_ai")
          .eq("id", job.itemId)
          .eq("user_id", job.userId)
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
        sourceUrl: row.data.source_url,
        filePath: row.data.file_path,
        userNote: row.data.user_note,
        skipAi: row.data.skip_ai,
      };
    },

    async completeJob(job, result) {
      const { data, error } = await bounded("complete", timeoutMs, (signal) => client.rpc("complete_enrich_job", {
        p_job_id: job.jobId,
        p_user_id: job.userId,
        p_lock_token: job.lockToken,
        p_store_content: result.content !== null,
        p_title: result.content?.title ?? null,
        p_summary: result.content?.summary ?? null,
        p_item_type: result.content?.itemType ?? null,
        p_tags: result.content?.tags ?? [],
        p_extracted_text: result.content?.extractedText ?? null,
        p_model: result.content?.model ?? null,
        p_embedding: result.embedding?.vector ?? null,
        p_embedding_model: result.embedding?.model ?? null,
        p_ai_input_tokens: result.aiInputTokens,
        p_ai_output_tokens: result.aiOutputTokens,
        p_embedding_tokens: result.embeddingTokens,
      }).abortSignal(signal));
      if (error || typeof data !== "boolean") throw new QueueError("complete");
      return data;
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
      const outcome = z.enum(["retry", "failed", "stale"]).safeParse(data);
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
      }).abortSignal(signal));
      const outcome = z.enum(["released", "retry", "failed", "stale"]).safeParse(data);
      if (error || !outcome.success) throw new QueueError("release");
      return outcome.data;
    },

    async checkBudget(job, pending, budget) {
      // The one service-key read that looks past the job's user: the
      // deployment's total is a sum over every account's row of the day. The
      // function returns only the verdict, never a row or another account's
      // figure (docs/ARCHITECTURE.md, section 6).
      const { data, error } = await bounded("budget", timeoutMs, (signal) => client.rpc("ai_budget_for_job", {
        p_user_id: job.userId,
        p_pending_input: pending.aiInputTokens,
        p_pending_output: pending.aiOutputTokens,
        p_pending_embed: pending.embeddingTokens,
        ...budgetArgs(budget),
      }).abortSignal(signal));
      const verdict = z.enum(["open", "user", "deployment"]).safeParse(data);
      if (error || !verdict.success) throw new QueueError("budget");
      return verdict.data;
    },

    async readFile(job, path, { maxBytes, signal }) {
      // The service key can read every user's files. This check is what
      // confines a job to its own user's folder, so it comes before anything
      // is asked of storage, whatever the caller has already checked.
      if (!isInOwnFolder(job.userId, path)) return { status: "refused" };

      return bounded("read_file", fileTimeoutMs, async (timeout): Promise<FileRead> => {
        const stop = signal ? AbortSignal.any([timeout, signal]) : timeout;
        // As a stream, so that a file larger than the limit is never loaded:
        // storage's own record of the size is not relied on.
        const { data, error } = await client.storage.from(BUCKET).download(path, {}, { signal: stop, cache: "no-store" }).asStream();
        if (error) {
          if (isNotFound(error)) return { status: "missing" };
          throw new QueueError("read_file");
        }
        const reader = data.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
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
    },
  };
}
