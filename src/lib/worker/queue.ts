import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { createServiceClient } from "@/lib/supabase/service";

// The only worker module that touches the service-key client. The client
// bypasses row-level security, so every call here carries the job's user_id:
// the database functions match on it and loadItem filters by it. Nothing
// else in the worker can reach the client.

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
 * A database call failed. The message names the operation and nothing more:
 * Postgres puts the failing row, including note text, into an error's
 * details, so the original error is never kept, rethrown or logged.
 */
export class QueueError extends Error {
  constructor(operation: "claim" | "load" | "complete" | "fail") {
    super(`queue ${operation} failed`);
    this.name = "QueueError";
  }
}

export type Queue = {
  claimJobs(options: ClaimOptions): Promise<ClaimedJob[]>;
  /** The job's item, or null when it no longer exists. */
  loadItem(job: ClaimedJob): Promise<WorkerItem | null>;
  /** False when the job's lock was lost: nothing was written. */
  completeJob(job: ClaimedJob, result: JobResult): Promise<boolean>;
  failJob(job: ClaimedJob, failure: JobFailure): Promise<FailOutcome>;
};

export function createQueue(client: SupabaseClient = createServiceClient()): Queue {
  return {
    async claimJobs(options) {
      const { data, error } = await client.rpc("claim_jobs", {
        p_limit: options.limit,
        p_global_max: options.globalMax,
        p_per_user_max: options.perUserMax,
        p_visibility_seconds: options.visibilitySeconds,
        p_item_kinds: options.itemKinds,
      });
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
      const { data, error } = await client
        .from("items")
        .select("id, user_id, kind, source_url, file_path, user_note, skip_ai")
        .eq("id", job.itemId)
        .eq("user_id", job.userId)
        .maybeSingle();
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
      const { data, error } = await client.rpc("complete_enrich_job", {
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
      });
      if (error || typeof data !== "boolean") throw new QueueError("complete");
      return data;
    },

    async failJob(job, failure) {
      const { data, error } = await client.rpc("fail_job", {
        p_job_id: job.jobId,
        p_user_id: job.userId,
        p_lock_token: job.lockToken,
        p_error_code: failure.code,
        p_retryable: failure.retryable,
        p_ai_input_tokens: failure.aiInputTokens,
        p_ai_output_tokens: failure.aiOutputTokens,
        p_embedding_tokens: failure.embeddingTokens,
      });
      const outcome = z.enum(["retry", "failed", "stale"]).safeParse(data);
      if (error || !outcome.success) throw new QueueError("fail");
      return outcome.data;
    },
  };
}
