import type { AiAdapter, CallOptions, EmbedResult } from "@/lib/ai/adapter";

import { enrichImage } from "./enrichers/image";
import { enrichLink } from "./enrichers/link";
import { enrichNote } from "./enrichers/note";
import type { EnricherRegistry } from "./enrichers/types";
import { EnrichError } from "./errors";
import type { WorkerLogger } from "./log";
import { QueueError, type ClaimedJob, type ItemKind, type JobResult, type Queue, type TokenUsage } from "./queue";

/**
 * One enricher per kind of item. The worker claims only jobs whose item kind
 * is listed here.
 */
export const enrichers: EnricherRegistry = {
  note: enrichNote,
  link: enrichLink,
  image: enrichImage,
};

export const supportedItemKinds = (registry: EnricherRegistry = enrichers) => Object.keys(registry) as ItemKind[];

/** `error`: the outcome could not be written; the job stays locked until its lock expires. */
export type JobOutcome = "done" | "retry" | "failed" | "stale" | "error";

export type EnrichDeps = {
  queue: Queue;
  ai: AiAdapter;
  log: WorkerLogger;
  now: () => number;
  /** Defaults to the real enrichers. Tests pass ones that use no network. */
  enrichers?: EnricherRegistry;
};

/**
 * What became of the two AI steps of a job, as fixed codes for the log.
 * `description`: `ok`, `cut` (the reply ran into the output limit, see the
 * adapter) or `fallback` (no usable reply). `vector`: `stored`, `none`
 * (embeddings are off, or there was nothing real to embed) or `failed` (the
 * call failed, was refused twice, or there was no time left for it).
 */
export type JobNotes = { description?: "ok" | "cut" | "fallback"; vector?: "stored" | "none" | "failed" };

/** Time kept back from the embed step, so the result can still be stored before the job's deadline. A tenth of a shorter deadline. */
export const EMBED_RESERVE_MS = 3_000;
/** The longest the embed step may take, its own retries included. A live embed call took under a second. */
export const EMBED_MAX_MS = 15_000;

async function buildResult(
  job: ClaimedJob,
  deps: Pick<EnrichDeps, "queue" | "ai" | "enrichers" | "now">,
  spent: TokenUsage,
  notes: JobNotes,
  signal: AbortSignal,
  /** When the embed step must be over, on the clock of `deps.now`. */
  embedBy: number,
): Promise<JobResult> {
  // Every request a provider reports tokens for is added the moment its
  // reply is in: a reply that is thrown away was billed all the same, and so
  // was the first request of a call whose second one fails.
  const onUsage: CallOptions["onUsage"] = (tokens) => {
    spent.aiInputTokens += tokens.inputTokens;
    spent.aiOutputTokens += tokens.outputTokens;
    spent.embeddingTokens += tokens.embeddingTokens;
  };

  // The item as it is now, read with the job's user. Gone: the job stops.
  const loadCurrent = async () => {
    const current = await deps.queue.loadItem(job);
    if (!current) throw new EnrichError("item_missing", false);
    return current;
  };

  // "Don't analyze" may be switched on, or the item deleted, at any time
  // after the job was queued. The item is read again immediately before each
  // call that sends content to a provider: an enricher can take many seconds
  // (a page fetch, a file read), and nothing may be sent for an item whose owner has
  // since said no. The database checks the switch once more when the result
  // is stored, which is the check that cannot be raced.
  const withoutAi = (): JobResult => ({ content: null, embedding: null, ...spent });
  const item = await loadCurrent();
  if (item.skipAi) return withoutAi();

  const enricher = (deps.enrichers ?? enrichers)[item.kind];
  if (!enricher) throw new EnrichError("unsupported_kind", true);
  const enriched = await enricher(item, {
    signal,
    // Tied to this job, so an enricher cannot read for any other user.
    readFile: (path, maxBytes) => deps.queue.readFile(job, path, { maxBytes, signal }),
  });

  if ((await loadCurrent()).skipAi) return withoutAi();

  // A provider's error can quote the request, so it is reduced to a code here
  // and the original is dropped.
  const callAi = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch {
      throw new EnrichError(signal.aborted ? "timeout" : "ai_error", true);
    }
  };

  const described = await callAi(() => deps.ai.describe(enriched.input, { signal, onUsage }));
  // What the enricher read wins, even when it read nothing: text a model
  // returns for a page is not the page's text.
  const ownText = enriched.extractedText;
  let content: NonNullable<JobResult["content"]>;
  if (described.status === "ok") {
    notes.description = described.cut ? "cut" : "ok";
    content = {
      title: described.description.title,
      summary: described.description.summary || null,
      itemType: described.description.itemType,
      tags: described.description.tags,
      extractedText: ownText !== undefined ? ownText : readFromReply(item, described.description.extractedText),
      model: described.model,
    };
  } else {
    // No reply could be used. The item still becomes usable, with the
    // little that is known without the model.
    notes.description = "fallback";
    content = {
      title: enriched.fallback.title,
      summary: null,
      itemType: enriched.fallback.itemType,
      tags: [],
      extractedText: ownText ?? null,
      model: described.model,
    };
  }

  if ((await loadCurrent()).skipAi) return withoutAi();

  // The words in an image are embedded too. A link's page text and a note's
  // own text are already in embedText. A fallback title is not the model's
  // and may be a placeholder ("Saved image") that many items share, so with
  // no usable reply only the item's own words are embedded. When there are
  // none, there is no vector.
  const readByModel = item.kind === "image" ? content.extractedText : null;
  const embedText = (
    described.status === "ok"
      ? [content.title, content.summary, content.tags.join(" "), enriched.embedText, readByModel]
      : [enriched.embedText]
  )
    .filter(Boolean)
    .join("\n");

  // From here on the description is paid for, and nothing about the vector
  // may cost it. A failed job is done again from the start, with a second
  // paid description, so the embed step never fails the job: it gets a time
  // budget of its own that ends before the job's deadline, and when the
  // vector cannot be made the item is stored without one. Keyword search
  // still finds it.
  let embedded: EmbedResult | null = null;
  notes.vector = "none";
  if (embedText.trim()) {
    const budget = Math.floor(Math.min(EMBED_MAX_MS, embedBy - deps.now()));
    try {
      if (budget < 1) throw new EnrichError("timeout", true);
      embedded = await deps.ai.embed(embedText, { signal: AbortSignal.any([signal, AbortSignal.timeout(budget)]), onUsage });
    } catch {
      // The provider's error can quote the request, so it is dropped here.
      notes.vector = "failed";
    }
    if (embedded) notes.vector = "stored";
  }

  return {
    content,
    embedding: embedded ? { vector: embedded.embedding, model: embedded.model } : null,
    ...spent,
  };
}

/**
 * The text a reply claims to have read, for the one kind where a reply is
 * the only source of it: an image. A note is its own text and a link's text
 * comes from the fetcher, so whatever a model returns as "text" for those is
 * neither stored nor embedded (threat 19).
 */
function readFromReply(item: { kind: string }, text: string): string | null {
  return item.kind === "image" ? text || null : null;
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
  const notes: JobNotes = {};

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
      const work = buildResult(job, deps, spent, notes, controller.signal, started + jobTimeoutMs - Math.min(EMBED_RESERVE_MS, jobTimeoutMs / 10));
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
    // Only for a job that stored a result: a failed job's steps say nothing
    // about the item, which is described again on the next try.
    ...(outcome === "done" ? notes : {}),
    attempt: job.attempts,
    ms: deps.now() - started,
  });
  return outcome;
}
