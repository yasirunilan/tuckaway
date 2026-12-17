import type { AiAdapter, CallOptions, DescribeResult, EmbedResult } from "@/lib/ai/adapter";
import type { BudgetSettings, BudgetVerdict } from "@/lib/ai/budget";
import { AiCallError, type AiSetting } from "@/lib/ai/errors";
import { probeDescribe, type InputType, type ProbeOutcome } from "@/lib/ai/probe";
import { AccountKeyError, ContentKeyError, isScramblable, openFile, SealedValueError, type ScrambledVector } from "@/lib/crypto";

import { enrichImage } from "./enrichers/image";
import { enrichLink } from "./enrichers/link";
import { enrichNote } from "./enrichers/note";
import type { EnricherRegistry } from "./enrichers/types";
import { EnrichError } from "./errors";
import type { WorkerLogger } from "./log";
import { MAX_SKIPPED_BACKGROUND_USERS, MAX_SKIPPED_USERS, QueueError, type AdmitVerdict, type ClaimedJob, type ItemKind, type JobResult, type Queue, type TokenUsage } from "./queue";
import { openItem } from "./sealed";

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

/** The describe input each kind of item becomes, which is what a settings probe stands in for (USE-52). */
export const INPUT_TYPES: Readonly<Record<ItemKind, InputType>> = { note: "text", link: "text", image: "image" };

const OTHER_TYPE: Readonly<Record<InputType, InputType>> = { text: "image", image: "text" };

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
 * item, so once the run knows of one it decides for the rest of the run.
 *
 * A describe call answered as if the key, the model, the permission or the
 * terms were wrong may also be about that one item (USE-52, threat 86). The
 * run tells the two apart by evidence: a usable description for a call of the
 * same input type, from this run's own calls or from its settings probe.
 */
export type RunState = {
  /**
   * The describe settings are wrong, for every input type: no describe call
   * is made after this in the run, and the run stops. Set by "the account
   * cannot pay", and by settings probes that found the settings wrong.
   */
  describeSetting: AiSetting | null;
  /**
   * Input types whose settings probe met a wrong setting: no describe call
   * of that type is made after this in the run, and the run claims none of
   * its kinds. When the other type works, the run goes on with it.
   */
  brokenTypes: Set<InputType>;
  /** Input types for which a describe call of this run, or its probe, got a usable description (`status: "ok"`). */
  evidence: Set<InputType>;
  /** The run's settings probe of each input type. Sent at most once in a run. */
  probes: Map<InputType, Promise<ProbeOutcome>>;
  /** Jobs given back for a wrong-setting answer to their own call: no later claim of the run takes them again. */
  suspects: Set<string>;
  /** A probe could not tell whether the settings work: the run claims nothing more. */
  undecided: boolean;
  /** The embed settings are wrong: no embed call is made after this in the run. */
  embedSetting: AiSetting | null;
  /** A describe call met a busy provider: the run claims no more jobs. */
  busy: boolean;
  /**
   * An embed-only job's call met a busy embedding provider (USE-51): the run
   * claims no more embed-only jobs. Its enrich jobs go on.
   */
  embedBusy: boolean;
  /**
   * Users whose own daily ceiling is reached: their jobs are held, keeping
   * their place, and later claims of the run leave every job of theirs out
   * (USE-69). A job of theirs already claimed is held without asking the
   * database again. At most `MAX_SKIPPED_USERS`; a held job whose user
   * cannot be added waits for the next UTC day instead, so no run claims one
   * twice. A user whose content key won't open (USE-137) is held with them.
   */
  ceilingUsers: Set<string>;
  /**
   * Accounts whose content key won't open (USE-137): their jobs still to be
   * checked are held for that, and never recorded as at a ceiling.
   */
  refusedKeys: Set<string>;
  /**
   * Users whose spend today is at 80% of their ceiling or more (USE-56): their
   * imported images are held, keeping their place, and later claims of the
   * run leave those users' imports out. At most
   * `MAX_SKIPPED_BACKGROUND_USERS`; a held import whose user cannot be added
   * waits for the next UTC day instead, so no run claims one twice.
   */
  heldImports: Set<string>;
  /**
   * Users found at their image allowance in this run (USE-166), with when it
   * starts again: their later image jobs in the run are held without asking
   * the database again. Not a hold of the user: their notes and links are
   * still read, so this is never added to `ceilingUsers`.
   */
  overBudget: Map<string, string>;
  /**
   * The whole app's spend today is at its ceiling, or the room left under it
   * is taken by admitted jobs still in flight (USE-100): every job of the run
   * still to be checked is held, keeping its place, the run claims no more
   * AI work, and it says so in its log.
   */
  appHeld: boolean;
  /**
   * The whole app is at 80% of its ceiling (USE-100): background jobs of the
   * run are held as at their user's 80% line, and the run claims no more
   * embed-only jobs.
   */
  appBackground: boolean;
  /** A job of the run whose spend was written since the run last checked the whole app (USE-100). */
  spent: ClaimedJob | null;
  /**
   * The first job whose describe or embed call was answered "the account
   * cannot pay" (USE-37's `account`): the run records that the AI credit has
   * run out. Null when no call met it.
   */
  creditOut: ClaimedJob | null;
  /**
   * The first job whose call the AI Gateway's own daily budget refused
   * (`quota`, USE-100): the run records that, and not that credit is out.
   */
  quotaOut: ClaimedJob | null;
  /**
   * The first job that went through fully: its describe call was answered,
   * and its embed call too when one was made. Both accounts can pay, which is
   * recorded for that job's user. A job whose embed failed is not one: the
   * embed model's account may be the one that cannot pay.
   */
  answered: ClaimedJob | null;
};

export const createRunState = (): RunState => ({
  describeSetting: null,
  brokenTypes: new Set(),
  evidence: new Set(),
  probes: new Map(),
  suspects: new Set(),
  undecided: false,
  embedSetting: null,
  busy: false,
  embedBusy: false,
  ceilingUsers: new Set(),
  refusedKeys: new Set(),
  heldImports: new Set(),
  overBudget: new Map(),
  appHeld: false,
  appBackground: false,
  spent: null,
  creditOut: null,
  quotaOut: null,
  answered: null,
});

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

/**
 * A wrong-setting answer, or a job of a run that knows of one: the job goes
 * back with its attempt and keeps its place in line, so the first run after
 * the fix takes the oldest first. `counted`: the run found the answer to be
 * about the item, and the database counts it (USE-52).
 */
const settingsWrong = (counted = false) =>
  new EnrichError("ai_config", false, { giveBackAttempt: true, notBeforeSeconds: 0, ...(counted ? { countConfigAnswer: true as const } : {}) });

/**
 * The user's whole ceiling is reached (USE-69): the job goes back with its
 * attempt and keeps its place in line, and the run's later claims leave
 * every job of that user out, so the next run checks it again and reads it
 * as soon as the ceiling is raised or a price lowered. Never a hold with no
 * wait for a user the run cannot leave out: the next claim would take the
 * same job again. That one waits for the next UTC day.
 */
const atCeiling = (run: RunState, userId: string) =>
  new EnrichError("ai_ceiling_user", true, { giveBackAttempt: true, notBeforeSeconds: 0, ...(run.ceilingUsers.has(userId) ? {} : { nextUtcDay: true }) });

/**
 * An imported image whose user is at 80% of their ceiling (USE-56): it goes
 * back with its attempt and keeps its place in line, and the run's later
 * claims leave that user's imports out, so the next run checks it again.
 * A user at the whole ceiling is left out altogether (USE-69), which keeps
 * their imports out too. Never a hold with no wait for a user the run cannot
 * leave out: the next claim would take the same job again. That one waits
 * for the next UTC day.
 */
const importHeld = (run: RunState, userId: string, code = "ai_ceiling_import") =>
  new EnrichError(code, true, {
    giveBackAttempt: true,
    notBeforeSeconds: 0,
    ...(run.heldImports.has(userId) || run.ceilingUsers.has(userId) ? {} : { nextUtcDay: true }),
  });

/** Leave the user's imports out of the run's later claims, while the list has room. */
function holdImports(run: RunState, userId: string) {
  if (run.heldImports.size < MAX_SKIPPED_BACKGROUND_USERS) run.heldImports.add(userId);
}

/** Leave every job of the user out of the run's later claims, while the list has room. */
export function holdUser(run: RunState, userId: string) {
  if (run.ceilingUsers.size < MAX_SKIPPED_USERS) run.ceilingUsers.add(userId);
}

/**
 * The whole app is at its ceiling, or the room left is taken by admitted jobs
 * in flight (USE-100): the job goes back with its attempt and keeps its
 * place. The run claims no more AI work, so it never takes the job again; the
 * next run asks again once those jobs have ended.
 */
const appHeldError = (busy: boolean) => new EnrichError(busy ? "ai_ceiling_app_busy" : "ai_ceiling_app", true, { giveBackAttempt: true, notBeforeSeconds: 0 });

/**
 * The account's content key won't open, or none came back (USE-137). Nothing
 * of the item's is at fault, and every job of the account meets it, so the
 * job is held exactly as at its user's whole ceiling.
 */
function keyRefused(run: RunState, userId: string) {
  run.refusedKeys.add(userId);
  holdUser(run, userId);
  return new EnrichError("account_key", true, { giveBackAttempt: true, notBeforeSeconds: 0, ...(run.ceilingUsers.has(userId) ? {} : { nextUtcDay: true }) });
}

/** The job's lock was lost while it waited for its check: nothing is called, and the release answers `stale`. */
const lockLost = () => new EnrichError("lock_lost", true, { giveBackAttempt: true, notBeforeSeconds: 0 });

/** How long a job waits when the ceiling could not be checked: the same hold as a lost lock. */
export const CEILING_UNKNOWN_HOLD_SECONDS = 300;

/** The ceiling could not be checked: no paid call, and the job waits the short hold with its attempt. */
const ceilingUnknown = () => new EnrichError("ai_ceiling_unknown", true, { giveBackAttempt: true, notBeforeSeconds: CEILING_UNKNOWN_HOLD_SECONDS });

/** Whether the run already knows that a describe call of this input type cannot be answered. */
const knownWrong = (run: RunState, type: InputType) => run.describeSetting !== null || run.brokenTypes.has(type);

/**
 * The run met "the account cannot pay" (USE-37's `account`), on a call or a
 * probe. The run records that the AI credit has run out (USE-38), for every
 * user's screen and for search. It is not anyone's spending, so it counts
 * against no ceiling. Said once per run, never with a value.
 */
function cannotPay(run: RunState, job: ClaimedJob, log: WorkerLogger, setting: "account" | "quota" = "account") {
  if (!run.describeSetting) log({ event: "ai_settings_wrong", step: "describe", setting });
  run.describeSetting ??= setting;
  noteCannotPay(run, job, setting);
}

/** Which job to record "cannot pay" for: credit that ran out, or the gateway's daily budget (USE-100). */
export function noteCannotPay(run: RunState, job: ClaimedJob, setting: AiSetting) {
  if (setting === "account") run.creditOut ??= job;
  if (setting === "quota") run.quotaOut ??= job;
}

/** Whether a setting says that nothing can be paid for: credit, or the gateway's daily budget. */
const unpaid = (setting: AiSetting): setting is "account" | "quota" => setting === "account" || setting === "quota";

/** What a check allows. Anything but `open` holds the job (`heldBy`). */
export type Verdict = BudgetVerdict | "imports" | "app_imports" | "app" | "app_busy" | "stale" | "unknown" | "account_key";

/**
 * Whether a paid call may be made for this job now. An imported image
 * (priority 1) is checked against 80% of its user's ceiling, anything else
 * against the whole ceiling: the same spend from the same row, against a
 * lower line (USE-56). `user`: the whole ceiling is reached, and the user
 * stays there for the rest of the run. `imports`: an imported image's user
 * is at 80% or more; their later imports in the run are held without asking
 * the database again. `unknown`: the check failed, and the caller makes no
 * paid call. An embed-only job (USE-51) is background work, priority 1, and
 * is checked as an import is.
 *
 * With `admit`, the check made just before a paid call (USE-100) also asks
 * about the whole app's ceiling: `app` (reached), `app_imports` (a
 * background job, with the app at 80%), `app_busy` (the room left is taken
 * by admitted jobs in flight, told as the ceiling reached), or `stale` (the
 * job's lock was lost). Without, it is a
 * plain read of the user's own line. What the run already knows of the
 * app's ceiling comes before both. `account_key`: the run already asked for
 * the account's content key, and it won't open (USE-137).
 */
export async function budgetVerdict(
  job: ClaimedJob,
  deps: { queue: Pick<Queue, "checkBudget" | "admitJob">; budget: BudgetSettings; run: RunState },
  pending: TokenUsage,
  admit = false,
): Promise<Verdict> {
  const background = job.priority === 1;
  if (deps.run.appHeld) return "app";
  // Before the ceiling's own lists: the account is on one of those too, so
  // that later claims leave it out.
  if (deps.run.refusedKeys.has(job.userId)) return "account_key";
  // Held imports keep their place, even when the whole ceiling is reached too.
  if (background && deps.run.heldImports.has(job.userId)) return "imports";
  if (deps.run.ceilingUsers.has(job.userId)) return background ? "imports" : "user";
  if (background && deps.run.appBackground) {
    holdImports(deps.run, job.userId);
    return "app_imports";
  }
  let verdict: AdmitVerdict;
  try {
    const line = background ? "imports" : "whole";
    verdict = admit ? await deps.queue.admitJob(job, { ...pending }, deps.budget, line) : await deps.queue.checkBudget(job, { ...pending }, deps.budget, line);
  } catch {
    return "unknown";
  }
  switch (verdict) {
    case "open":
    case "stale":
      return verdict;
    case "app":
      deps.run.appHeld = true;
      return "app";
    case "app_busy":
      // Told as the ceiling reached (the database wrote it so too), so the
      // run's log line and everyone's notice say why reading waits.
      deps.run.appHeld = true;
      return "app_busy";
    case "app_background":
      // As at the user's own 80% line: this user's imports are left out of
      // the run's later claims, and every background job still to be checked
      // is held without asking.
      deps.run.appBackground = true;
      holdImports(deps.run, job.userId);
      return "app_imports";
    case "user":
      // 100% is past 80%: a user at the whole ceiling has their imports held too.
      holdImports(deps.run, job.userId);
      if (background) return "imports";
      holdUser(deps.run, job.userId);
      return "user";
  }
}

/** The error that holds a job whose verdict allows no paid call. */
export function heldBy(verdict: Exclude<Verdict, "open">, run: RunState, job: ClaimedJob): EnrichError {
  switch (verdict) {
    case "unknown":
      return ceilingUnknown();
    case "stale":
      return lockLost();
    case "app":
    case "app_busy":
      return appHeldError(verdict === "app_busy");
    case "app_imports":
      return importHeld(run, job.userId, "ai_ceiling_app_import");
    case "imports":
      return importHeld(run, job.userId);
    case "user":
      return atCeiling(run, job.userId);
    case "account_key":
      return keyRefused(run, job.userId);
  }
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
/**
 * The longest a settings probe may take, its own retries included (USE-52).
 * It ends no later than the embed step would, so a slow probe means "cannot
 * tell" and never turns the job that sent it into a timeout.
 */
export const PROBE_MAX_MS = 15_000;

async function buildResult(
  job: ClaimedJob,
  deps: Pick<EnrichDeps, "queue" | "ai" | "budget" | "enrichers" | "now" | "log"> & { run: RunState },
  spent: TokenUsage,
  notes: JobNotes,
  signal: AbortSignal,
  /** When the embed step, or a settings probe, must be over, on the clock of `deps.now`. */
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
  const stored = await loadCurrent();
  if (stored.skipAi) return withoutAi();
  const type = INPUT_TYPES[stored.kind];
  // Another job of this run already found the settings, or this type of
  // input, wrong: nothing is fetched or read for a description that cannot
  // be asked for.
  if (knownWrong(deps.run, type)) throw settingsWrong();

  // The daily ceiling, checked before every paid call. Here first, so that no
  // page is fetched and no file is read for a job that cannot be described.
  const ensureUnderCeiling = async (admit: boolean) => {
    const verdict = await budgetVerdict(job, deps, spent, admit);
    if (verdict === "open") return;
    // Fail closed: a check that cannot be made allows no call.
    throw heldBy(verdict, deps.run, job);
  };
  await ensureUnderCeiling(false);

  // Before anything is fetched or paid for: what a job stores is sealed with
  // its account's key (USE-137).
  const key = await deps.queue.accountKey(job).catch((error: unknown) => {
    if (error instanceof AccountKeyError || error instanceof ContentKeyError) throw keyRefused(deps.run, job.userId);
    throw error;
  });
  // The link and the note, opened once. Every read after this one looks only
  // at "don't analyze".
  const item = await openItem(key, stored);

  const enricher = (deps.enrichers ?? enrichers)[item.kind];
  if (!enricher) throw new EnrichError("unsupported_kind", true);
  const enriched = await enricher(item, {
    signal,
    // Tied to this job, so an enricher cannot read for any other user, and
    // opened with this job's key, bound to this item (USE-140): a file
    // copied from another item or account, or saved before images were
    // sealed, is `unreadable`, and never reaches a model.
    readFile: async (path, maxBytes) => {
      const known = deps.run.overBudget.get(job.userId);
      if (known) return { status: "over_budget", resetsAt: known };
      const read = await deps.queue.readFile(job, path, { maxBytes, signal });
      if (read.status === "over_budget" && deps.run.overBudget.size < MAX_SKIPPED_USERS) deps.run.overBudget.set(job.userId, read.resetsAt);
      if (read.status !== "ok") return read;
      try {
        return { status: "ok", data: openFile(key, job.itemId, read.data) };
      } catch (error) {
        if (error instanceof SealedValueError) return { status: "unreadable" };
        throw error;
      }
    },
  });

  // With nothing yet answered for this type in the run, a probe of it that
  // is on its way is waited for: if it meets a wrong setting, this job makes
  // no call (USE-52). The probe ends before the deadline of the job that sent
  // it, and the jobs of a round start together.
  const pending = deps.run.evidence.has(type) ? undefined : deps.run.probes.get(type);
  if (pending) {
    await pending;
    if (signal.aborted) throw new EnrichError("timeout", true);
  }

  if ((await loadCurrent()).skipAi) return withoutAi();

  // Checked again: a job beside this one may have met the wrong setting
  // while this one fetched its page, read its file or waited.
  if (knownWrong(deps.run, type)) throw settingsWrong();
  // And the ceiling again: spend moves while a page is fetched. This one is
  // the admission (USE-100): it is also asked about the whole app's ceiling,
  // with every other job in flight counted.
  await ensureUnderCeiling(true);

  /**
   * The run's settings probe of `probeType`, sent by this job or by another
   * one before it (USE-52). The job that sends it reads its item again and
   * checks its user's ceiling first, as before any paid call; it pays for
   * the probe, and its release writes the tokens for its own user (rule 2).
   * `skip_ai`: the item became "don't analyze", and nothing was sent.
   */
  const probeOf = async (probeType: InputType): Promise<{ outcome: ProbeOutcome; sentHere: boolean } | "skip_ai"> => {
    const sent = deps.run.probes.get(probeType);
    if (sent) return { outcome: await sent, sentHere: false };
    if ((await loadCurrent()).skipAi) {
      deps.log({ event: "config_probe", jobId: job.jobId, input: probeType, outcome: "skipped" });
      return "skip_ai";
    }
    // An imported image is checked against 80% here too (USE-56), and the
    // whole app's ceiling as before any paid call (USE-100).
    const verdict = await budgetVerdict(job, deps, spent, true);
    if (verdict !== "open") {
      // Another suspect may send it instead.
      deps.log({ event: "config_probe", jobId: job.jobId, input: probeType, outcome: "skipped" });
      throw heldBy(verdict, deps.run, job);
    }
    // Sent by another job while this one checked: at most one per type.
    const sentMeanwhile = deps.run.probes.get(probeType);
    if (sentMeanwhile) return { outcome: await sentMeanwhile, sentHere: false };
    const started = deps.now();
    const probe = probeDescribe(deps.ai, probeType, { timeoutMs: Math.min(PROBE_MAX_MS, embedBy - deps.now()), signal, onUsage }).then((outcome) => {
      // What the probe found holds for the whole run, and is set before any
      // job waiting for it goes on.
      deps.log({ event: "config_probe", jobId: job.jobId, input: probeType, outcome, ms: deps.now() - started });
      if (outcome === "ok") deps.run.evidence.add(probeType);
      if (outcome === "wrong_setting") deps.run.brokenTypes.add(probeType);
      if (outcome === "account" || outcome === "quota") cannotPay(deps.run, job, deps.log, outcome);
      if (outcome === "busy") deps.run.busy = true;
      if (outcome === "unknown") deps.run.undecided = true;
      return outcome;
    });
    deps.run.probes.set(probeType, probe);
    return { outcome: await probe, sentHere: true };
  };

  /**
   * The probe of `brokenType` met a wrong setting. Whether that is this type
   * only, or the settings, is decided by the other type: evidence of it in
   * the run, or else its probe, sent once. Run by the job that sent the
   * first probe, so the conclusion is reached, and said, once.
   */
  const decideBrokenType = async (brokenType: InputType, setting: AiSetting): Promise<"skip_ai" | undefined> => {
    const other = OTHER_TYPE[brokenType];
    let otherWorks = deps.run.evidence.has(other);
    if (!otherWorks) {
      const second = await probeOf(other);
      if (second === "skip_ai") return "skip_ai";
      otherWorks = second.outcome === "ok";
    }
    // "Cannot pay" was met meanwhile, and has been said.
    if (deps.run.describeSetting) return;
    // Named once per run, by the kind of setting and never its value.
    if (otherWorks) {
      deps.log({ event: "ai_settings_wrong", step: "describe", setting, input: brokenType });
    } else {
      deps.log({ event: "ai_settings_wrong", step: "describe", setting });
      deps.run.describeSetting = setting;
    }
  };

  /**
   * Whether a wrong-setting answer to this job's own call is about its item
   * (USE-52). `count`: the run has evidence that calls of this type are
   * answered, so it was. `keep`: it may be the settings; the job keeps its
   * place and is not counted. Nothing is counted once the run met "cannot
   * pay" (on describe or embed) or found the settings, or this input type,
   * wrong: a call answered earlier in the run is no evidence after a probe
   * of the type met a wrong setting (USE-67).
   */
  const judge = async (setting: AiSetting): Promise<"count" | "keep" | "skip_ai"> => {
    const settled = () => deps.run.describeSetting !== null || deps.run.creditOut !== null || deps.run.quotaOut !== null;
    if (settled() || knownWrong(deps.run, type)) return "keep";
    if (deps.run.evidence.has(type)) return "count";
    const probe = await probeOf(type);
    if (probe === "skip_ai") return "skip_ai";
    if (probe.outcome === "wrong_setting") {
      // The job that sent the probe works out what it means for the run.
      if (probe.sentHere && (await decideBrokenType(type, setting)) === "skip_ai") return "skip_ai";
      return "keep";
    }
    return probe.outcome === "ok" && !settled() ? "count" : "keep";
  };

  // The adapter has already reduced the provider's error to its kind, and
  // the kind decides what becomes of the job. A wrong setting other than
  // "cannot pay" comes back as a value, for `judge`.
  const describeItem = async (): Promise<DescribeResult | { status: "wrong_setting"; setting: AiSetting }> => {
    try {
      const reply = await deps.ai.describe(enriched.input, { signal, onUsage });
      if (reply.status === "ok") deps.run.evidence.add(type);
      return reply;
    } catch (error) {
      if (signal.aborted) throw new EnrichError("timeout", true);
      if (!(error instanceof AiCallError)) throw new EnrichError("ai_error", true);
      const failure = error.failure;
      switch (failure.kind) {
        case "config":
          if (!unpaid(failure.setting)) return { status: "wrong_setting", setting: failure.setting };
          cannotPay(deps.run, job, deps.log, failure.setting);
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
  if (described.status === "wrong_setting") {
    // Whatever the verdict, this run does not take the job again.
    deps.run.suspects.add(job.jobId);
    const verdict = await judge(described.setting);
    if (verdict === "skip_ai") return withoutAi();
    throw settingsWrong(verdict === "count");
  }
  // What the enricher read wins, even when it read nothing: text a model
  // returns for a page is not the page's text.
  const ownText = enriched.extractedText;
  let content: NonNullable<JobResult["content"]>;
  if (described.status === "ok") {
    notes.description = described.cut ? "cut" : "ok";
    content = {
      key,
      item,
      title: described.description.title,
      summary: described.description.summary || null,
      itemType: described.description.itemType,
      tags: described.description.tags,
      extractedText: ownText !== undefined ? ownText : readFromReply(item, described.description.extractedText),
      model: described.model,
      finalUrl: enriched.finalUrl ?? null,
    };
  } else {
    // No reply could be used. The item still becomes usable, with the
    // little that is known without the model.
    notes.description = "fallback";
    content = {
      key,
      item,
      title: enriched.fallback.title,
      summary: null,
      itemType: enriched.fallback.itemType,
      tags: [],
      extractedText: ownText ?? null,
      model: described.model,
      finalUrl: enriched.finalUrl ?? null,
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
  let vector: ScrambledVector | null = null;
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
        noteCannotPay(deps.run, job, error.failure.setting);
      }
      notes.vector = "failed";
    }
    // Stored scrambled with the account's key, as the description is sealed
    // with it (USE-139). A vector that can't be scrambled (empty, too long,
    // a number that isn't one) is no vector: the item is found by its words.
    if (embedded) {
      vector = isScramblable(embedded.embedding) ? key.scramble(embedded.embedding) : null;
      notes.vector = vector ? "stored" : "failed";
    }
  }

  // Describe answered, and embed too when one was made: the AI accounts can pay.
  if (notes.vector !== "failed") deps.run.answered ??= job;

  return {
    content,
    embedding: embedded && vector ? { vector, model: embedded.model } : null,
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

/** Whether a job's end was written, and with it the job's spend. */
export const wrote = (outcome: string) => outcome !== "error" && outcome !== "stale";

/** Whether a provider billed the job anything. */
export const spentAny = (spent: TokenUsage) => spent.aiInputTokens > 0 || spent.aiOutputTokens > 0 || spent.embeddingTokens > 0;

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
  let counting = false;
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
      counting = release?.countConfigAnswer === true;
      outcome = release
        ? await deps.queue.releaseJob(job, { code: failure.code, ...release, ...spent })
        : await deps.queue.failJob(job, { ...failure, ...spent });
    } catch {
      outcome = "error";
    }
  }

  // Its spend is written: the run checks the whole app after the round (USE-100).
  if (wrote(outcome) && spentAny(spent)) run.spent = job;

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
    // The database counted a wrong-setting answer as the item's (USE-52):
    // `released` below the limit, `failed` at it.
    ...(counting && (outcome === "released" || outcome === "failed") ? { counted: true as const } : {}),
    attempt: job.attempts,
    ms: deps.now() - started,
  });
  return outcome;
}
