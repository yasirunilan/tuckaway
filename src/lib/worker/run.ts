import { z } from "zod";

import type { AiAdapter } from "@/lib/ai/adapter";
import { BudgetConfigError, type BudgetSettings } from "@/lib/ai/budget";
import { ContentKeyError, requireMainKey } from "@/lib/crypto";

import { runCapacityLane, type CapacityLaneDeps } from "./capacity";
import { runCleanupLane } from "./cleanup";
import { EMBED_JOB_TIMEOUT_MS, processEmbedJob, type EmbedJobOutcome } from "./embed-only";
import { createRunState, enrichers as defaultEnrichers, INPUT_TYPES, processJob, supportedItemKinds, type JobOutcome, type RunState } from "./enrich";
import type { EnricherRegistry } from "./enrichers/types";
import type { WorkerLogger } from "./log";
import { runOrphanLane } from "./orphans";
import { MAX_SKIPPED_JOBS, type ClaimedJob, type CleanupQueue, type EmbedQueue, type OrphanQueue, type Queue, type RewrapQueue, type SignUpQueue } from "./queue";
import { runRewrapLane } from "./rewrap";
import { runSignUpLane } from "./sign-ups";

/**
 * Fixed time limits. They depend on each other:
 *   the last round can start when the stop-claiming margin is all that is
 *   left of the budget, and then takes at most one claim, one job timeout and
 *   two more database calls (store the result; record a failure if that
 *   fails). Its enrich jobs start as soon as their claim returns; the
 *   embed-only claim (USE-51) runs beside them, and its jobs, with a shorter
 *   timeout of their own, end no later than the enrich jobs do. The clean-up lane stops claiming at the same moment, and its last
 *   clean-up takes at most one claim, one job timeout and two more calls
 *   (record the outcome; remove a file the owner deleted meanwhile). The
 *   sweep of unconfirmed uploads (USE-28) also starts no step after that
 *   moment, and its slowest step is one listing (a database call) and one
 *   removal (its own 10 s limit), well inside the clean-up's. Then
 *   the run records what it learned about the AI credit, one more call, with
 *   its check of the whole app's ceiling (USE-100) beside it; after a round
 *   that ends with less than the margin left, that check waits for this. That
 *   worst case must end before the route's maxDuration, and maxDuration <
 *   visibility timeout, so a lock can only expire after the run that took it
 *   is certainly over. A unit test checks these relations.
 */
export const WORKER_LIMITS = {
  /** A run stops starting work after this long. */
  runBudgetMs: 100_000,
  /**
   * One job is cut off after this long and retried later. It has to cover the
   * slowest kind: reading an image and a describe call that writes out all
   * the text in it, possibly twice when the first reply is invalid.
   */
  jobTimeoutMs: 60_000,
  /** No new jobs are claimed with less than this left in the budget. */
  minRemainingMs: 65_000,
  /** A lock older than this is treated as abandoned. */
  visibilitySeconds: 300,
} as const;

/**
 * One database call is given up after this long. Not a per-run option: it
 * belongs to the queue, which the route builds with its default.
 */
export { DEFAULT_DB_TIMEOUT_MS } from "./queue";

export type WorkerOptions = {
  /** Jobs claimed per round and run side by side. */
  runConcurrency: number;
  /** Most jobs running at once across all workers. */
  globalConcurrency: number;
  /** Most jobs running at once for one user. */
  perUserConcurrency: number;
  runBudgetMs: number;
  jobTimeoutMs: number;
  minRemainingMs: number;
  visibilitySeconds: number;
};

export const DEFAULT_WORKER_OPTIONS: WorkerOptions = {
  runConcurrency: 2,
  globalConcurrency: 4,
  perUserConcurrency: 2,
  ...WORKER_LIMITS,
};

/**
 * Most jobs one run may work on side by side. Every job in a round holds its
 * item in memory at once. Measured: the server about 130 MB at rest, a link
 * job up to about 130 MiB while a hostile page is parsed, an image job about
 * 32 MB with the fake model (a real provider call is estimated to add about
 * 27 MB; see docs/ARCHITECTURE.md). Four of the worst case fit in 1 GB; the
 * default of two fits in 512 MB.
 */
export const MAX_RUN_CONCURRENCY = 4;

/**
 * Most embed-only jobs one run claims (USE-51). With one open per account at
 * a time, a backlog of 1,000 items takes about half a day of scheduled runs.
 */
export const MAX_EMBED_ONLY_PER_RUN = 20;

// A blank value means "use the default", as in the AI settings.
const concurrency = (fallback: number, max = 50) =>
  z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? Number(value) : fallback))
    .pipe(z.number().int().min(1).max(max));

export class WorkerConfigError extends Error {
  constructor() {
    super(`WORKER_RUN_CONCURRENCY must be a whole number from 1 to ${MAX_RUN_CONCURRENCY}; WORKER_GLOBAL_CONCURRENCY and WORKER_PER_USER_CONCURRENCY from 1 to 50.`);
    this.name = "WorkerConfigError";
  }
}

/** Read the concurrency settings. The time limits are not settings. */
export function readWorkerOptions(env: Record<string, string | undefined> = process.env): WorkerOptions {
  const parsed = z
    .object({
      runConcurrency: concurrency(DEFAULT_WORKER_OPTIONS.runConcurrency, MAX_RUN_CONCURRENCY),
      globalConcurrency: concurrency(DEFAULT_WORKER_OPTIONS.globalConcurrency),
      perUserConcurrency: concurrency(DEFAULT_WORKER_OPTIONS.perUserConcurrency),
    })
    .safeParse({
      runConcurrency: env.WORKER_RUN_CONCURRENCY,
      globalConcurrency: env.WORKER_GLOBAL_CONCURRENCY,
      perUserConcurrency: env.WORKER_PER_USER_CONCURRENCY,
    });
  if (!parsed.success) throw new WorkerConfigError();
  return { ...DEFAULT_WORKER_OPTIONS, ...parsed.data };
}

export type WorkerDeps = {
  queue: Queue;
  /** Called once per run, before any job is claimed. May throw on bad settings. */
  createAi: () => AiAdapter;
  /**
   * The daily AI ceilings and prices. Called once per run, before any job is
   * claimed. Throws `BudgetConfigError` on a wrong or missing setting.
   */
  readBudget: () => BudgetSettings;
  now: () => number;
  log: WorkerLogger;
  /**
   * Which kinds of item this run handles, and how. Defaults to the real
   * enrichers. Tests pass their own so that no run reaches the network.
   */
  enrichers?: EnricherRegistry;
  /**
   * The clean-up of stored images (USE-58): given, the run cleans them one at
   * a time beside its AI rounds. The deployment's run always gives it (see
   * start.ts). A test that is not about clean-up leaves it out, so its runs
   * never take clean-ups from the queue the whole local stack shares.
   */
  cleanups?: CleanupQueue;
  /**
   * The embed-only lane (USE-51): given, and with an embedding model set,
   * each round fills the room its enrich claim left with embed-only jobs.
   * The deployment's run always gives it (see start.ts). A test that is not
   * about this lane leaves it out, so its runs never queue or take embed-only
   * work from the queue the whole local stack shares.
   */
  embedOnly?: EmbedQueue;
  /**
   * The sweep of uploaded files that never became items (USE-28): given, the
   * run removes them beside its other work. Only the secret-protected worker
   * route gives it (start.ts), so runs started after a capture, a retry or an
   * import check never sweep, and neither does a test that leaves it out.
   */
  orphans?: OrphanQueue;
  /**
   * The removal of sign-ups nobody claimed within an hour (USE-106): given,
   * the run removes them after the sweep of unconfirmed uploads. Only the
   * secret-protected worker route gives it (start.ts), as for the sweep.
   */
  signUps?: SignUpQueue;
  /**
   * The capacity check and its warning (USE-108): given, the run measures the
   * free limits once, beside its other work, and closes sign-ups past the
   * share. Only the secret-protected worker route gives it (start.ts), so it
   * runs on the schedule, which is also what keeps the warning's pings
   * coming.
   */
  capacity?: Omit<CapacityLaneDeps, "log" | "now">;
  /**
   * Moving account keys to the next main key (USE-142): given, and with
   * a next main key set, the run moves up to 50 accounts' keys across,
   * beside its other work. Only the secret-protected worker route gives it
   * (start.ts), as for the sweep.
   */
  rewrap?: RewrapQueue;
};

/**
 * `released`: jobs handed back with their attempt, because the AI settings
 * are wrong or a daily AI ceiling is reached (or could not be checked).
 * `cleaned`: stored images found clean, or made clean, by the clean-up lane.
 * `cleanupFailed`: clean-ups that ended without a clean file (tried again
 * later or failed for good), or whose outcome could not be recorded.
 * `orphansRemoved`: unconfirmed uploads the sweep removed (USE-28).
 * `orphansNotRemoved`: ones it sent to storage that were not removed.
 * `signUpsRemoved`: sign-ups nobody claimed within an hour, removed (USE-106).
 */
export type WorkerCounts = {
  claimed: number;
  done: number;
  retried: number;
  failed: number;
  stale: number;
  released: number;
  errors: number;
  cleaned: number;
  cleanupFailed: number;
  orphansRemoved: number;
  orphansNotRemoved: number;
  signUpsRemoved: number;
};

export type WorkerResult = WorkerCounts & {
  /**
   * `ai_config`: the AI settings are wrong. Either they could not be read and
   * nothing was claimed, or the provider said so and the run stopped after
   * the round in which it did: the jobs of that round that could not be
   * described were handed back with their attempt. Also when a settings
   * probe found one input type's settings wrong, after the run went on with
   * the other type, and when a probe could not tell (USE-52).
   * `ai_busy`: the provider was rate-limiting or overloaded; the run stopped
   * claiming after that round.
   * `queue_error`: claiming failed; jobs already claimed were still finished.
   * `content_key`: the content main key is refused (USE-137), and no job was
   * claimed, so none lost an attempt.
   */
  status: "ok" | "ai_config" | "ai_busy" | "queue_error" | "content_key";
};

const COUNTED: Record<JobOutcome, keyof WorkerCounts> = {
  done: "done",
  retry: "retried",
  failed: "failed",
  stale: "stale",
  released: "released",
  // Finished, without a description: the item is ready (USE-54).
  not_analyzed: "done",
  error: "errors",
};

// An embed-only job (USE-51) is counted with the enrich jobs: stored, or
// closed without a vector, is done; held is released.
const EMBED_COUNTED: Record<EmbedJobOutcome, keyof WorkerCounts> = {
  stored: "done",
  done: "done",
  not_analyzed: "done",
  held: "released",
  retry: "retried",
  failed: "failed",
  stale: "stale",
  error: "errors",
};

/**
 * One worker run: claim due jobs in small rounds and process them until the
 * queue is empty or the time budget is nearly used, and beside them clean
 * stored images one at a time. Work it does not reach stays queued for the
 * next run.
 */
export async function runWorker(deps: WorkerDeps, options: Partial<WorkerOptions> = {}): Promise<WorkerResult> {
  const settings = { ...DEFAULT_WORKER_OPTIONS, ...options };
  const counts: WorkerCounts = { claimed: 0, done: 0, retried: 0, failed: 0, stale: 0, released: 0, errors: 0, cleaned: 0, cleanupFailed: 0, orphansRemoved: 0, orphansNotRemoved: 0, signUpsRemoved: 0 };
  const started = deps.now();
  // Whether the run still starts work: the rounds and the clean-up lane stop
  // claiming at the same moment.
  const open = () => settings.runBudgetMs - (deps.now() - started) >= settings.minRemainingMs;
  // The clean-up lane starts with the run and makes no AI call, so it runs
  // whatever the AI settings, a daily ceiling or the provider's state: a run
  // that stops for any of them still cleans until its window closes.
  const lane = deps.cleanups
    ? runCleanupLane({ queue: deps.cleanups, log: deps.log, now: deps.now }, { open, timeoutMs: settings.jobTimeoutMs, visibilitySeconds: settings.visibilitySeconds }, counts)
    : Promise.resolve();
  // The sweep (USE-28) follows the same rules: no AI call, so it runs
  // whatever the AI's state, and it stops starting steps when the window
  // closes. It spends nothing, so the held-import and ceiling skip lists do
  // not apply to it.
  // Unclaimed sign-ups (USE-106) follow the sweep, under the same rules.
  const signUps = deps.signUps;
  const sweep = (deps.orphans ? runOrphanLane({ queue: deps.orphans, log: deps.log, now: deps.now }, { open }, counts) : Promise.resolve()).then(() =>
    signUps ? runSignUpLane({ queue: signUps, log: deps.log, now: deps.now }, { open }, counts) : undefined,
  );
  // The capacity check (USE-108) makes no AI call and starts no work, so it
  // runs whatever the AI's state, the content key or the window. Its two
  // calls have their own time limits, well inside the clean-up's.
  const capacity = deps.capacity ? runCapacityLane({ ...deps.capacity, log: deps.log, now: deps.now }) : Promise.resolve();
  // Moving account keys (USE-142) makes no AI call and only rewrites the
  // wrapping of keys, so it runs whatever the AI's state, and stops starting
  // steps when the window closes. With a main key refused it does nothing.
  const rewrap = deps.rewrap ? runRewrapLane({ queue: deps.rewrap, log: deps.log, now: deps.now }, { open }) : Promise.resolve();
  const finish = async (status: WorkerResult["status"]): Promise<WorkerResult> => {
    await Promise.all([lane, sweep, capacity, rewrap]);
    deps.log({ event: "run_finished", outcome: status, ms: deps.now() - started });
    return { status, ...counts };
  };

  // Without the main key no account's key opens, so nothing could be stored
  // (USE-137). src/lib/crypto has said why in the log, once per process.
  try {
    requireMainKey();
  } catch (error) {
    if (!(error instanceof ContentKeyError)) throw error;
    return finish("content_key");
  }

  // Built before claiming: a claim uses up one of a job's attempts, and a bad
  // setting must not burn attempts on jobs that never had a chance.
  let ai: AiAdapter;
  try {
    ai = deps.createAi();
  } catch {
    return finish("ai_config");
  }
  // The same rule for the ceiling's settings: a wrong one stops paid calls,
  // and never lifts the ceiling. Said once, by name and never by value.
  let budget: BudgetSettings;
  try {
    budget = deps.readBudget();
  } catch (error) {
    deps.log({ event: "ai_settings_wrong", step: "budget", setting: error instanceof BudgetConfigError ? error.setting : "unknown" });
    return finish("ai_config");
  }

  const enrichers = deps.enrichers ?? defaultEnrichers;
  const itemKinds = supportedItemKinds(enrichers);
  // Shared by every job of this run. A wrong setting or a busy provider met
  // by one job stops the run from claiming more: each claim counts an
  // attempt, and the next call would meet the same answer.
  const run = createRunState();
  // Before the run ends: what this run learned about the AI credit (USE-38),
  // written for the job's own user only. A call answered "the account cannot
  // pay" records `out` for that job's user; otherwise a job that went
  // through fully (describe answered, and embed too when made) records `ok`
  // for its user. Whether the credit has
  // run out is worked out from all users' latest times, in the database
  // function signed-in users call, never here. A write that fails is said in
  // the log and changes nothing else: the next run tries again. The run then
  // waits for the clean-up lane (`finish`).
  const settle = async (status: WorkerResult["status"]): Promise<WorkerResult> => {
    // Credit that ran out wins over the gateway's daily budget (USE-100):
    // its words ask for credit to be added.
    const state = run.creditOut
      ? { out: true, job: run.creditOut }
      : run.quotaOut
        ? { out: true, quota: true as const, job: run.quotaOut }
        : run.answered
          ? { out: false, job: run.answered }
          : null;
    const credit = async () => {
      if (!state) return;
      try {
        await deps.queue.recordCredit(state);
        if (state.out) deps.log({ event: "ai_credit", outcome: "quota" in state ? "quota" : "out" });
      } catch {
        deps.log({ event: "ai_credit", outcome: "write_failed" });
      }
    };
    // Side by side, so the run's last writes take no longer than before.
    await Promise.all([credit(), checkApp(deps.queue, budget, run, deps.log)]);
    // USE-100: one fixed line when the run found the whole app at its
    // ceiling, with no user and no amount, so the owner can see it the same
    // day in the hosting logs.
    if (run.appHeld) deps.log({ event: "ai_app_ceiling" });
    return finish(status);
  };
  const embedLane = deps.embedOnly;
  let embedClaimed = 0;
  while (open()) {
    // USE-52: no kind whose input type a probe found wrong, and no job this
    // run already gave back for a wrong-setting answer, is claimed again.
    // Stopping here stops the AI rounds only: the clean-up lane goes on
    // until the window closes, and `settle` waits for it.
    const kinds = itemKinds.filter((kind) => !run.brokenTypes.has(INPUT_TYPES[kind]));
    if (kinds.length === 0 || run.suspects.size > MAX_SKIPPED_JOBS) break;
    // USE-100: the whole app is at its ceiling, or the room left is taken by
    // jobs in flight: no more AI work is claimed in this run. Held jobs kept
    // their place, for the next run.
    if (run.appHeld) break;
    let jobs;
    try {
      jobs = await deps.queue.claimJobs({
        limit: settings.runConcurrency,
        globalMax: settings.globalConcurrency,
        perUserMax: settings.perUserConcurrency,
        visibilitySeconds: settings.visibilitySeconds,
        itemKinds: kinds,
        skipJobIds: [...run.suspects],
        // USE-56: imports held at 80% of their user's ceiling are not taken
        // again in this run; their users' other jobs still are.
        skipBackgroundUsers: [...run.heldImports],
        // USE-69: users found at their whole ceiling are not taken again in
        // this run, in either lane; the next run checks their oldest job.
        skipUsers: [...run.ceilingUsers],
      });
    } catch {
      return settle("queue_error");
    }
    counts.claimed += jobs.length;
    // Started at once: the embed-only claim below must not delay them, or
    // the last round would no longer end before maxDuration.
    const working = Promise.all(
      jobs.map((job) => processJob(job, { queue: deps.queue, ai, budget, log: deps.log, now: deps.now, enrichers, run }, settings.jobTimeoutMs)),
    );

    // USE-51: the room the enrich claim left goes to embed-only jobs, so one
    // never takes a slot that a due enrich job could use.
    let embedding: Promise<EmbedJobOutcome[]> = Promise.resolve([]);
    let embedClaimFailed = false;
    const room = Math.min(settings.runConcurrency - jobs.length, MAX_EMBED_ONLY_PER_RUN - embedClaimed);
    // Embed-only jobs are background work: none while the whole app is at 80%
    // of its ceiling or more (USE-100).
    const appClosed = run.appHeld || run.appBackground;
    if (embedLane && room > 0 && typeof ai.embedModel === "string" && !run.embedSetting && !run.embedBusy && !appClosed) {
      let embedJobs: ClaimedJob[] = [];
      try {
        embedJobs = await embedLane.claimEmbedJobs({
          limit: room,
          globalMax: settings.globalConcurrency,
          perUserMax: settings.perUserConcurrency,
          // Background work: left out for users whose imports are held, and
          // for users at their whole ceiling, as their imports are.
          skipBackgroundUsers: [...run.heldImports],
          skipUsers: [...run.ceilingUsers],
        });
      } catch {
        // The enrich jobs already started are still finished.
        embedClaimFailed = true;
      }
      embedClaimed += embedJobs.length;
      counts.claimed += embedJobs.length;
      embedding = Promise.all(
        embedJobs.map((job) => processEmbedJob(job, { queue: deps.queue, embeds: embedLane, ai, budget, log: deps.log, now: deps.now, run }, EMBED_JOB_TIMEOUT_MS)),
      );
    }

    const [outcomes, embedOutcomes] = await Promise.all([working, embedding]);
    for (const outcome of outcomes) counts[COUNTED[outcome]] += 1;
    for (const outcome of embedOutcomes) counts[EMBED_COUNTED[outcome]] += 1;
    // While another round can start; otherwise `settle` checks, beside its
    // other write, so the last round ends in time.
    if (open()) await checkApp(deps.queue, budget, run, deps.log);
    if (embedClaimFailed) return settle("queue_error");
    if (outcomes.length === 0 && embedOutcomes.length === 0) break;
    if (run.describeSetting || run.undecided) return settle("ai_config");
    if (run.busy) return settle("ai_busy");
  }

  return settle(run.brokenTypes.size > 0 ? "ai_config" : "ok");
}

/**
 * After a job's spend is written, the whole app's spend against its ceiling
 * (USE-100), recorded on that job's user's row: the screens then learn of the
 * ceiling as soon as the spend that reached it lands, not only at the next
 * admission. What it finds holds for the rest of the run, as an admission's
 * answer would. A check that fails is said in the log and changes nothing:
 * every paid call is still admitted first.
 */
async function checkApp(queue: Queue, budget: BudgetSettings, run: RunState, log: WorkerLogger): Promise<void> {
  const job = run.spent;
  if (!job) return;
  run.spent = null;
  try {
    const level = await queue.checkApp(job, budget);
    if (level === "app") run.appHeld = true;
    if (level !== "open") run.appBackground = true;
  } catch {
    log({ event: "ai_app_check", outcome: "write_failed" });
  }
}
