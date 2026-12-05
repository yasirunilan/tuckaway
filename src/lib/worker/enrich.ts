import type { AiAdapter } from "@/lib/ai/adapter";

import { enrichNote } from "./enrichers/note";
import type { Enricher } from "./enrichers/types";
import { EnrichError } from "./errors";
import type { WorkerLogger } from "./log";
import { QueueError, type ClaimedJob, type ItemKind, type JobResult, type Queue, type TokenUsage } from "./queue";

/**
 * One enricher per kind of item. The worker claims only jobs whose item kind
 * is listed here, so link and image jobs wait in the queue until their
 * enrichers are added.
 */
export const enrichers: Partial<Record<ItemKind, Enricher>> = {
  note: enrichNote,
};

export const supportedItemKinds = () => Object.keys(enrichers) as ItemKind[];

/** `error`: the outcome could not be written; the job stays locked until its lock expires. */
export type JobOutcome = "done" | "retry" | "failed" | "stale" | "error";

export type EnrichDeps = { queue: Queue; ai: AiAdapter; log: WorkerLogger; now: () => number };

async function buildResult(
  job: ClaimedJob,
  deps: Pick<EnrichDeps, "queue" | "ai">,
  spent: TokenUsage,
  signal: AbortSignal,
): Promise<JobResult> {
  const item = await deps.queue.loadItem(job);
  if (!item) throw new EnrichError("item_missing", false);

  // "Don't analyze" may be switched on at any time after the job was queued.
  // The switch is read again before each call that sends content to a
  // provider. The database checks it once more when the result is stored,
  // which is the check that cannot be raced.
  const withoutAi = (): JobResult => ({ content: null, embedding: null, ...spent });
  if (item.skipAi) return withoutAi();

  const enricher = enrichers[item.kind];
  if (!enricher) throw new EnrichError("unsupported_kind", true);
  const enriched = await enricher(item, { signal });

  // A provider's error can quote the request, so it is reduced to a code here
  // and the original is dropped.
  const callAi = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch {
      throw new EnrichError(signal.aborted ? "timeout" : "ai_error", true);
    }
  };

  const described = await callAi(() => deps.ai.describe(enriched.input, { signal }));
  let content: NonNullable<JobResult["content"]>;
  if (described.status === "ok") {
    spent.aiInputTokens += described.inputTokens;
    spent.aiOutputTokens += described.outputTokens;
    content = {
      title: described.description.title,
      summary: described.description.summary || null,
      itemType: described.description.itemType,
      tags: described.description.tags,
      extractedText: enriched.extractedText ?? (described.description.extractedText || null),
      model: described.model,
    };
  } else {
    // The reply was invalid twice. The item still becomes usable, with the
    // little that is known without the model.
    content = {
      title: enriched.fallback.title,
      summary: null,
      itemType: enriched.fallback.itemType,
      tags: [],
      extractedText: enriched.extractedText ?? null,
      model: described.model,
    };
  }

  const current = await deps.queue.loadItem(job);
  if (!current) throw new EnrichError("item_missing", false);
  if (current.skipAi) return withoutAi();

  const embedText = [content.title, content.summary, content.tags.join(" "), enriched.embedText]
    .filter(Boolean)
    .join("\n");
  const embedded = await callAi(() => deps.ai.embed(embedText, { signal }));
  if (embedded) spent.embeddingTokens += embedded.tokens;

  return {
    content,
    embedding: embedded ? { vector: embedded.embedding, model: embedded.model } : null,
    ...spent,
  };
}

function toFailure(error: unknown): { code: string; retryable: boolean } {
  if (error instanceof EnrichError) return { code: error.code, retryable: error.retryable };
  if (error instanceof QueueError) return { code: "database_error", retryable: true };
  return { code: "internal", retryable: true };
}

/** Take one claimed job from item to stored result, or to a recorded failure. */
export async function processJob(job: ClaimedJob, deps: EnrichDeps, jobTimeoutMs: number): Promise<JobOutcome> {
  const started = deps.now();
  // Filled in as calls succeed, so a later failure still reports what was spent.
  const spent: TokenUsage = { aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 };

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new EnrichError("timeout", true));
    }, jobTimeoutMs);
  });

  let outcome: JobOutcome;
  let errorCode: string | undefined;
  try {
    let result: JobResult;
    try {
      const work = buildResult(job, deps, spent, controller.signal);
      // If the deadline wins, the work may still reject later. It writes
      // nothing (only this function writes), so that rejection is dropped.
      work.catch(() => {});
      result = await Promise.race([work, deadline]);
    } finally {
      clearTimeout(timer);
    }
    outcome = (await deps.queue.completeJob(job, result)) ? "done" : "stale";
  } catch (error) {
    const failure = toFailure(error);
    errorCode = failure.code;
    try {
      outcome = await deps.queue.failJob(job, { ...failure, ...spent });
    } catch {
      outcome = "error";
    }
  }

  deps.log({
    event: "job_finished",
    jobId: job.jobId,
    itemId: job.itemId,
    kind: job.kind,
    outcome,
    errorCode,
    attempt: job.attempts,
    ms: deps.now() - started,
  });
  return outcome;
}
