import type { AiAdapter, CallOptions, EmbedResult } from "@/lib/ai/adapter";
import type { BudgetSettings, BudgetVerdict } from "@/lib/ai/budget";
import { AiCallError, type AiSetting } from "@/lib/ai/errors";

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

/**
 * `released`: back in the queue with the attempt its claim counted given
 * back. `not_analyzed`: the job ended early, and its item was marked "don't
 * analyze" meanwhile, so it is closed and the item is ready (USE-54).
 * `error`: the outcome could not be written; the job stays locked until its
 * lock expires.
 */
export type JobOutcome = "done" | "retry" | "failed" | "stale" | "released" | "not_analyzed" | "error";

/**
 * What one worker run has learned about its AI provider, shared by every job
 * in the run. A wrong setting fails every call made with it, whatever the
 * item, so the first call that meets one decides for the rest of the run.
 */
export type RunState = {
  /** The describe settings are wrong: no describe call is made after this in the run. */
  describeSetting: AiSetting | null;
  /** The embed settings are wrong: no embed call is made after this in the run. */
  embedSetting: AiSetting | null;
  /** A describe call met a busy provider: the run claims no more jobs. */
  busy: boolean;
  /** Users whose own daily ceiling is reached: their later jobs in the run are held without asking the database again. */
  ceilingUsers: Set<string>;
  /**
   * The first job whose describe or embed call was answered "the account
   * cannot pay" (USE-37's `account`): the run records that the AI credit has
   * run out. Null when no call met it.
   */
  creditOut: ClaimedJob | null;
  /**
   * The first job that went through fully: its describe call was answered,
   * and its embed call too when one was made. Both accounts can pay, which is
   * recorded for that job's user. A job whose embed failed is not one: the
   * embed model's account may be the one that cannot pay.
   */
  answered: ClaimedJob | null;
};

export const createRunState = (): RunState => ({ describeSetting: null, embedSetting: null, busy: false, ceilingUsers: new Set(), creditOut: null, answered: null });

export type EnrichDeps = {
  queue: Queue;
  ai: AiAdapter;
  /** The user's daily AI ceiling and the prices, checked before every paid describe call. */
  budget: BudgetSettings;
  log: WorkerLogger;
  now: () => number;
  /** Defaults to the real enrichers. Tests pass ones that use no network. */
  enrichers?: EnricherRegistry;
  /** Shared by the jobs of one run. Defaults to a state of its own. */
  run?: RunState;
};

/** Longest a busy provider can hold a job back. The database caps the wait at the same hour. */
const MAX_HOLD_SECONDS = 3600;

/** Wrong describe settings: the job goes back with its attempt, due at once, so the first run after the fix takes it. */
const settingsWrong = () => new EnrichError("ai_config", false, { giveBackAttempt: true, notBeforeSeconds: 0 });

/** The user's ceiling is reached: the job waits for the next UTC day with its attempt given back. */
const atCeiling = () => new EnrichError("ai_ceiling_user", true, { giveBackAttempt: true, notBeforeSeconds: 0, nextUtcDay: true });

/** How long a job waits when the ceiling could not be checked: the same hold as a lost lock. */
export const CEILING_UNKNOWN_HOLD_SECONDS = 300;

/**
 * Whether a paid call may be made for this job now. A user found at their
 * ceiling stays there for the rest of the run. `unknown`: the check failed,
 * and the caller makes no paid call.
 */
async function budgetVerdict(
  job: ClaimedJob,
  deps: Pick<EnrichDeps, "queue" | "budget"> & { run: RunState },
  pending: TokenUsage,
): Promise<BudgetVerdict | "unknown"> {
  if (deps.run.ceilingUsers.has(job.userId)) return "user";
  let verdict: BudgetVerdict;
  try {
    verdict = await deps.queue.checkBudget(job, { ...pending }, deps.budget);
  } catch {
    return "unknown";
  }
  if (verdict === "user") deps.run.ceilingUsers.add(job.userId);
  return verdict;
}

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
  deps: Pick<EnrichDeps, "queue" | "ai" | "budget" | "enrichers" | "now" | "log"> & { run: RunState },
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
  // Another job of this run already met a wrong setting: nothing is fetched
  // or read for a description that cannot be asked for.
  if (deps.run.describeSetting) throw settingsWrong();

  // The daily ceiling, checked before every paid call. Here first, so that no
  // page is fetched and no file is read for a job that cannot be described.
  const ensureUnderCeiling = async () => {
    const verdict = await budgetVerdict(job, deps, spent);
    if (verdict === "open") return;
    // Fail closed: a check that cannot be made allows no call.
    if (verdict === "unknown") throw new EnrichError("ai_ceiling_unknown", true, { giveBackAttempt: true, notBeforeSeconds: CEILING_UNKNOWN_HOLD_SECONDS });
    throw atCeiling();
  };
  await ensureUnderCeiling();

  const enricher = (deps.enrichers ?? enrichers)[item.kind];
  if (!enricher) throw new EnrichError("unsupported_kind", true);
  const enriched = await enricher(item, {
    signal,
    // Tied to this job, so an enricher cannot read for any other user.
    readFile: (path, maxBytes) => deps.queue.readFile(job, path, { maxBytes, signal }),
  });

  if ((await loadCurrent()).skipAi) return withoutAi();

  // Checked again: a job beside this one may have met the wrong setting
  // while this one fetched its page or read its file.
  if (deps.run.describeSetting) throw settingsWrong();
  // And the ceiling again: spend moves while a page is fetched.
  await ensureUnderCeiling();

  // The adapter has already reduced the provider's error to its kind, and
  // the kind decides what becomes of the job.
  const describeItem = async () => {
    try {
      return await deps.ai.describe(enriched.input, { signal, onUsage });
    } catch (error) {
      if (signal.aborted) throw new EnrichError("timeout", true);
      if (!(error instanceof AiCallError)) throw new EnrichError("ai_error", true);
      const failure = error.failure;
      switch (failure.kind) {
        case "config":
          // Said once per run, naming the kind of setting and never its value.
          if (!deps.run.describeSetting) deps.log({ event: "ai_settings_wrong", step: "describe", setting: failure.setting });
          deps.run.describeSetting ??= failure.setting;
          // The account cannot pay: the AI credit has run out (USE-38). The
          // run records it, for every user's screen and for search. It is
          // not anyone's spending, so it counts against no ceiling.
          if (failure.setting === "account") deps.run.creditOut ??= job;
          throw settingsWrong();
        case "busy":
          deps.run.busy = true;
          throw new EnrichError("ai_busy", true, {
            giveBackAttempt: false,
            notBeforeSeconds: Math.min(Math.ceil((failure.retryAfterMs ?? 0) / 1000), MAX_HOLD_SECONDS),
          });
        case "refused":
          // The same request would be refused again.
          throw new EnrichError("ai_refused", false);
        case "transient":
          throw new EnrichError("ai_error", true);
      }
    }
  };

  const described = await describeItem();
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
    try {
      // Wrong embed settings fail every embed call: after the first, none
      // is made in this run. The description is stored all the same.
      if (deps.run.embedSetting) throw new EnrichError("ai_config", false);
      // No ceiling check here: the description is paid for, and an item
      // must not end without its vector because the ceiling was reached
      // meanwhile (the owner's decision of 6 December 2026). This one embed
      // is counted in the overshoot (threat 110).
      const timeLeft = Math.floor(Math.min(EMBED_MAX_MS, embedBy - deps.now()));
      if (timeLeft < 1) throw new EnrichError("timeout", true);
      embedded = await deps.ai.embed(embedText, { signal: AbortSignal.any([signal, AbortSignal.timeout(timeLeft)]), onUsage });
    } catch (error) {
      // Only the kind is read; the provider's error was dropped in the adapter.
      if (error instanceof AiCallError && error.failure.kind === "config") {
        if (!deps.run.embedSetting) deps.log({ event: "ai_settings_wrong", step: "embed", setting: error.failure.setting });
        deps.run.embedSetting ??= error.failure.setting;
        if (error.failure.setting === "account") deps.run.creditOut ??= job;
      }
      notes.vector = "failed";
    }
    if (embedded) notes.vector = "stored";
  }

  // Describe answered, and embed too when one was made: the AI accounts can pay.
  if (notes.vector !== "failed") deps.run.answered ??= job;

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
  const run = deps.run ?? createRunState();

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
      const work = buildResult(job, { ...deps, run }, spent, notes, controller.signal, started + jobTimeoutMs - Math.min(EMBED_RESERVE_MS, jobTimeoutMs / 10));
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
      // A failure that says nothing about the item, or that the provider
      // asked to be held back, goes through release_job.
      const release = error instanceof EnrichError ? error.release : undefined;
      outcome = release
        ? await deps.queue.releaseJob(job, { code: failure.code, ...release, ...spent })
        : await deps.queue.failJob(job, { ...failure, ...spent });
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
