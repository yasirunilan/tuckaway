import type { AiAdapter, CallOptions } from "@/lib/ai/adapter";
import type { BudgetSettings } from "@/lib/ai/budget";
import { AiCallError } from "@/lib/ai/errors";
import { AccountKeyError, ContentKeyError, isScramblable, type AccountKey } from "@/lib/crypto";
import { isUnreadable, type Unreadable } from "@/lib/items/sealed-read";

import { budgetVerdict, EMBED_MAX_MS, EMBED_RESERVE_MS, heldBy, holdUser, noteCannotPay, spentAny, wrote, type RunState } from "./enrich";
import { EnrichError } from "./errors";
import type { WorkerLogger } from "./log";
import { QueueError, type ClaimedJob, type EmbedDecision, type EmbedFinishAnswer, type EmbedQueue, type EmbedSource, type Queue, type TokenUsage } from "./queue";

// Embed-only jobs (USE-51): a ready item that has a description and no vector
// gets one embed call, made from what is stored. No page is fetched, no file
// is read and no describe call is made.

/**
 * One embed-only job is cut off after this long. Its round starts it after
 * the round's enrich jobs and a second claim, so it must end no later than
 * they do (see run.ts).
 */
export const EMBED_JOB_TIMEOUT_MS = 20_000;

/** Longest a busy embedding provider holds a job back, and the least: a provider that names no wait is not asked again at once. */
const BUSY_HOLD_SECONDS = { min: 60, max: 3600 } as const;

/**
 * The text an item's vector is made from, in the order the enrich job sends
 * it, so the title, summary and tags come first and survive the adapter's
 * byte cut. With a real description: the AI's title, its summary, its tags,
 * the owner's note and the text stored for the item (a page's text, the words
 * in an image). Never the owner's corrections, which are never sent to a
 * provider, and never a link's page description, which is not stored.
 * Without one (no usable reply when the item was described), only the
 * owner's note and the stored text: the fallback title is not the model's
 * and may be a placeholder ("Saved image") that many items share.
 */
export function embedOnlyText(source: EmbedSource): string {
  const content = source.content;
  const note = source.item.userNote;
  const described = content !== null && (content.summary !== null || content.tags.length > 0);
  const parts = described ? [content.title, content.summary, content.tags.join(" "), note, content.extractedText] : [note, content?.extractedText ?? null];
  return parts.filter((part): part is string => typeof part === "string" && part.trim() !== "").join("\n");
}

export type EmbedDeps = {
  /** For the daily ceilings, checked for the job's own user, and the key its vector is scrambled with. */
  queue: Pick<Queue, "checkBudget" | "admitJob" | "accountKey">;
  embeds: EmbedQueue;
  ai: AiAdapter;
  budget: BudgetSettings;
  log: WorkerLogger;
  now: () => number;
  run: RunState;
};

/** `error`: the end could not be written; the job stays locked until its lock expires. */
export type EmbedJobOutcome = EmbedFinishAnswer | "error";

const done = (code: string): EmbedDecision => ({ outcome: "done", code });
const retry = (code: string): EmbedDecision => ({ outcome: "retry", code });
const hold = (code: string, waitSeconds: number, nextUtcDay = false): EmbedDecision => ({ outcome: "hold", code, waitSeconds, nextUtcDay });

/** A job the ceiling holds: as an enrich job would be held (USE-56, USE-69). */
function heldDecision(error: EnrichError): EmbedDecision {
  const release = error.release;
  return hold(error.code, release?.notBeforeSeconds ?? 0, release?.nextUtcDay === true);
}

async function decide(job: ClaimedJob, deps: EmbedDeps, spent: TokenUsage, signal: AbortSignal, embedBy: number, callFailed: () => void): Promise<EmbedDecision> {
  // Each request's tokens are added the moment its reply is in.
  const onUsage: CallOptions["onUsage"] = (tokens) => {
    spent.embeddingTokens += tokens.embeddingTokens;
  };

  // A note or a description that won't open has no text to make a vector
  // from. A key that can't be had says nothing about the item: the job is
  // held, as an enrich job is, and the run's later checks of the account's
  // jobs say so too (USE-137).
  const unreadable = ({ unreadable: code }: Unreadable): EmbedDecision => {
    if (code === "unreadable") return done(code);
    deps.run.refusedKeys.add(job.userId);
    holdUser(deps.run, job.userId);
    return hold("account_key", 0, !deps.run.ceilingUsers.has(job.userId));
  };

  const source = await deps.embeds.loadEmbedSource(job);
  // Gone: the job went with it, and the end answers `stale`.
  if (!source) return done("item_missing");
  if (isUnreadable(source)) return unreadable(source);
  if (source.item.skipAi) return done("not_analyzed");
  if (source.item.status !== "ready" || source.content?.model == null) return done("not_described");
  const text = embedOnlyText(source);
  if (!text) return done("nothing_to_embed");

  // Another job of this run met a wrong embed setting or a busy provider: no
  // call that would meet the same answer. A wrong setting keeps the job's
  // place, for the first run after the fix.
  if (deps.run.embedSetting) return hold("ai_config", 0);
  if (deps.run.embedBusy) return hold("ai_busy", BUSY_HOLD_SECONDS.min);

  // A new paid call: checked against 80% of the user's ceiling, as an import
  // is, and against the whole app's ceiling (USE-100).
  const verdict = await budgetVerdict(job, deps, spent, true);
  if (verdict !== "open") return heldDecision(heldBy(verdict, deps.run, job));

  // "Don't analyze" may have been switched on, or the item deleted, while the
  // ceiling was checked. The end checks once more under the item's lock.
  const now = await deps.embeds.loadEmbedSource(job);
  if (!now) return done("item_missing");
  if (isUnreadable(now)) return unreadable(now);
  if (now.item.skipAi) return done("not_analyzed");
  if (deps.run.embedSetting) return hold("ai_config", 0);

  // The vector is stored scrambled with the account's key (USE-139), so the
  // key is read before anything is paid for, even for a description stored
  // readable, which opened without it. One that can't be had holds the job.
  let key: AccountKey;
  try {
    key = await deps.queue.accountKey(job);
  } catch (error) {
    if (error instanceof ContentKeyError) return unreadable({ unreadable: "content_key" });
    if (error instanceof AccountKeyError) return unreadable({ unreadable: "account_key" });
    throw error;
  }

  const timeLeft = Math.floor(Math.min(EMBED_MAX_MS, embedBy - deps.now()));
  if (timeLeft < 1) return retry("timeout");
  const callSignal = AbortSignal.any([signal, AbortSignal.timeout(timeLeft)]);
  let made;
  try {
    made = await deps.ai.embed(text, { signal: callSignal, onUsage });
  } catch (error) {
    callFailed();
    if (callSignal.aborted) return retry("timeout");
    // Only the kind is read; the provider's error was dropped in the adapter.
    if (!(error instanceof AiCallError)) return retry("ai_error");
    const failure = error.failure;
    switch (failure.kind) {
      case "config":
        // Said once per run, by the kind of setting and never its value.
        if (!deps.run.embedSetting) deps.log({ event: "ai_settings_wrong", step: "embed", setting: failure.setting });
        deps.run.embedSetting ??= failure.setting;
        noteCannotPay(deps.run, job, failure.setting);
        return hold("ai_config", 0);
      case "busy":
        deps.run.embedBusy = true;
        return hold("ai_busy", Math.min(Math.max(Math.ceil((failure.retryAfterMs ?? 0) / 1000), BUSY_HOLD_SECONDS.min), BUSY_HOLD_SECONDS.max));
      case "refused":
        // The adapter already sent the shorter text once. The same text would be refused again.
        return { outcome: "fail", code: "ai_refused" };
      case "transient":
        return retry("ai_error");
    }
  }
  if (!made) return done("embeddings_off");
  // A reply that is no usable vector is a failed call, tried again later.
  if (!isScramblable(made.embedding)) {
    callFailed();
    return retry("ai_error");
  }
  return { outcome: "store", vector: key.scramble(made.embedding), model: made.model };
}

/**
 * Take one claimed embed-only job to its end. Never throws. A success does not
 * record that the AI credit works (`run.answered`): only a job that was
 * described and embedded shows that both accounts can pay.
 */
export async function processEmbedJob(job: ClaimedJob, deps: EmbedDeps, timeoutMs: number): Promise<EmbedJobOutcome> {
  const started = deps.now();
  const spent: TokenUsage = { aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 };
  let failedCall = false;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new EnrichError("timeout", true));
    }, timeoutMs);
  });

  let decision: EmbedDecision;
  try {
    const embedBy = started + timeoutMs - Math.min(EMBED_RESERVE_MS, timeoutMs / 10);
    const work = decide(job, deps, spent, controller.signal, embedBy, () => (failedCall = true));
    // If the deadline wins, the work may still reject later. It writes nothing.
    work.catch(() => {});
    decision = await Promise.race([work, deadline]);
  } catch (error) {
    decision = retry(error instanceof EnrichError ? error.code : error instanceof QueueError ? "database_error" : "internal");
  } finally {
    clearTimeout(timer);
  }

  let outcome: EmbedJobOutcome;
  try {
    outcome = await deps.embeds.finishEmbedJob(job, { ...decision, embeddingTokens: spent.embeddingTokens });
  } catch {
    outcome = "error";
  }

  // Its spend is written: the run checks the whole app after the round (USE-100).
  if (wrote(outcome) && spentAny(spent)) deps.run.spent = job;

  deps.log({
    event: "job_finished",
    jobId: job.jobId,
    itemId: job.itemId,
    kind: job.kind,
    outcome,
    errorCode: decision.outcome === "store" ? undefined : decision.code,
    vector: outcome === "stored" ? "stored" : failedCall ? "failed" : "none",
    attempt: job.attempts,
    ms: deps.now() - started,
  });
  return outcome;
}
