import { describe, expect, it } from "vitest";

import { maxDuration as captureMaxDuration } from "@/app/api/capture/route";
import { maxDuration as importCheckMaxDuration } from "@/app/api/imports/[id]/check/route";
import { maxDuration as analyzeMaxDuration } from "@/app/api/items/[id]/analyze/route";
import { maxDuration as retryMaxDuration } from "@/app/api/items/[id]/retry/route";
import { maxDuration as workerMaxDuration } from "@/app/api/worker/run/route";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import type { AiAdapter } from "@/lib/ai/adapter";
import { AiCallError } from "@/lib/ai/errors";

import { cameraPng, PNG_SAMPLE } from "./enrichers/image-samples";
import { QueueError, type ClaimedCleanup, type ClaimedJob, type CleanupQueue, type JobFailure, type JobRelease, type JobResult, type Queue, type WorkerItem } from "./queue";
import { DEFAULT_DB_TIMEOUT_MS, DEFAULT_WORKER_OPTIONS, MAX_RUN_CONCURRENCY, readWorkerOptions, runWorker, WORKER_LIMITS, WorkerConfigError } from "./run";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER = uuid(999);

/** An in-memory queue: just enough to drive the loop without a database. */
function memoryQueue(notes: (string | null)[], overrides: Partial<Queue> = {}) {
  const pending: ClaimedJob[] = notes.map((_, index) => ({
    jobId: uuid(index),
    userId: USER,
    itemId: uuid(100 + index),
    kind: "enrich",
    attempts: 1,
    maxAttempts: 5,
    lockToken: uuid(200 + index),
    priority: 0 as const,
  }));
  const completed: { job: ClaimedJob; result: JobResult }[] = [];
  const failures: { job: ClaimedJob; failure: JobFailure }[] = [];
  const releases: { job: ClaimedJob; release: JobRelease }[] = [];
  let claims = 0;
  const queue: Queue = {
    async claimJobs({ limit }) {
      claims++;
      return pending.splice(0, limit);
    },
    async loadItem(job): Promise<WorkerItem | null> {
      const note = notes[Number(job.jobId.slice(-12))];
      if (note === null) return null;
      return { id: job.itemId, userId: job.userId, kind: "note", sourceUrl: null, filePath: null, userNote: note, skipAi: false };
    },
    async completeJob(job, result) {
      completed.push({ job, result });
      return true;
    },
    async failJob(job, failure) {
      failures.push({ job, failure });
      return failure.retryable ? "retry" : "failed";
    },
    async releaseJob(job, release) {
      releases.push({ job, release });
      return release.giveBackAttempt ? "released" : "retry";
    },
    async readFile() {
      return { status: "missing" };
    },
    async checkBudget() {
      return "open";
    },
    async recordCredit() {},
    ...overrides,
  };
  return { queue, completed, failures, releases, pending, claims: () => claims };
}

const okAi = (overrides: Partial<AiAdapter> = {}): AiAdapter => ({
  async describe(_input, options) {
    // As the adapter does: tokens are reported when the reply is in.
    options?.onUsage?.({ inputTokens: 10, outputTokens: 5, embeddingTokens: 0 });
    return {
      status: "ok",
      model: "test/describe",
      inputTokens: 10,
      outputTokens: 5,
      description: { title: "T", summary: "S", itemType: "note", tags: ["a"], extractedText: "" },
    };
  },
  async embed() {
    return null;
  },
  ...overrides,
});

function deps(queue: Queue, ai: AiAdapter | (() => AiAdapter)) {
  const lines: Record<string, unknown>[] = [];
  return {
    lines,
    deps: { queue, createAi: typeof ai === "function" ? ai : () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: (fields: Record<string, unknown>) => lines.push(fields) },
  };
}

describe("the run budget", () => {
  it("starts a round only when a full job timeout still fits in the budget", () => {
    expect(WORKER_LIMITS.minRemainingMs).toBeGreaterThan(WORKER_LIMITS.jobTimeoutMs);
    expect(WORKER_LIMITS.minRemainingMs).toBeLessThan(WORKER_LIMITS.runBudgetMs);
  });
});

// Every route that starts a run: the scheduler's, and the four that start
// one after their reply. The run inside capture, retry, analyze and the import
// check is bounded by the same maxDuration as their own work, which their backend
// timeouts keep to a few seconds; a run cut short leaves its jobs to the next
// run.
describe.each([
  ["the worker route", workerMaxDuration],
  ["the capture route", captureMaxDuration],
  ["the retry route", retryMaxDuration],
  ["the analyze route", analyzeMaxDuration],
  ["the import check route", importCheckMaxDuration],
])("the fixed time limits, for %s", (_route, maxDuration) => {
  it("keeps the visibility timeout above the route's maxDuration", () => {
    // A lock must not expire while the run that took it can still be alive,
    // or a second worker would start the same job.
    expect(WORKER_LIMITS.visibilitySeconds).toBeGreaterThan(maxDuration);
  });

  it("keeps the run budget inside maxDuration", () => {
    expect(WORKER_LIMITS.runBudgetMs / 1000).toBeLessThan(maxDuration);
  });

  it("ends even the slowest possible last round before maxDuration", () => {
    // The last round may start with only the margin left. It then takes at
    // most: one claim, one job cut off at its timeout, one attempt to store
    // the result and one attempt to record a failure.
    const lastStart = WORKER_LIMITS.runBudgetMs - WORKER_LIMITS.minRemainingMs;
    const slowestRound = DEFAULT_DB_TIMEOUT_MS + WORKER_LIMITS.jobTimeoutMs + 2 * DEFAULT_DB_TIMEOUT_MS;
    expect(lastStart + slowestRound).toBeLessThan(maxDuration * 1000);
  });

  it("ends even the slowest possible last clean-up, and the run's last write, before maxDuration (USE-58)", () => {
    // The lane stops claiming when the rounds do. Its last clean-up then
    // takes at most: one claim, the clean-up cut off at the job timeout, one
    // call to record it and one to remove a file the owner deleted meanwhile.
    // The run waits for the lane and the rounds, and writes what it learned
    // about the AI credit: one more call, which may overlap the lane.
    const lastStart = WORKER_LIMITS.runBudgetMs - WORKER_LIMITS.minRemainingMs;
    const slowestCleanup = DEFAULT_DB_TIMEOUT_MS + WORKER_LIMITS.jobTimeoutMs + 2 * DEFAULT_DB_TIMEOUT_MS;
    const slowestRound = DEFAULT_DB_TIMEOUT_MS + WORKER_LIMITS.jobTimeoutMs + 2 * DEFAULT_DB_TIMEOUT_MS;
    expect(lastStart + Math.max(slowestCleanup, slowestRound) + DEFAULT_DB_TIMEOUT_MS).toBeLessThan(maxDuration * 1000);
  });
});

describe("readWorkerOptions", () => {
  it("uses the defaults when nothing is set or values are blank", () => {
    expect(readWorkerOptions({})).toEqual(DEFAULT_WORKER_OPTIONS);
    expect(readWorkerOptions({ WORKER_RUN_CONCURRENCY: " ", WORKER_GLOBAL_CONCURRENCY: "" })).toEqual(DEFAULT_WORKER_OPTIONS);
    expect(DEFAULT_WORKER_OPTIONS).toMatchObject({ runConcurrency: 2, globalConcurrency: 4, perUserConcurrency: 2 });
  });

  it("reads the three limits", () => {
    expect(
      readWorkerOptions({ WORKER_RUN_CONCURRENCY: "3", WORKER_GLOBAL_CONCURRENCY: "8", WORKER_PER_USER_CONCURRENCY: "8" }),
    ).toMatchObject({ runConcurrency: 3, globalConcurrency: 8, perUserConcurrency: 8 });
  });

  it.each(["0", "-1", "1.5", "many", "5", "50", "51"])("rejects %s jobs side by side in one run", (value) => {
    expect(() => readWorkerOptions({ WORKER_RUN_CONCURRENCY: value })).toThrow(WorkerConfigError);
  });

  it("allows at most four jobs side by side in one run, which is what fits in memory", () => {
    expect(MAX_RUN_CONCURRENCY).toBe(4);
    expect(readWorkerOptions({ WORKER_RUN_CONCURRENCY: "4" }).runConcurrency).toBe(4);
    expect(DEFAULT_WORKER_OPTIONS.runConcurrency).toBeLessThanOrEqual(MAX_RUN_CONCURRENCY);
  });

  it("keeps the wider range for the limits that are counted in the database", () => {
    expect(readWorkerOptions({ WORKER_GLOBAL_CONCURRENCY: "50", WORKER_PER_USER_CONCURRENCY: "50" })).toMatchObject({ globalConcurrency: 50, perUserConcurrency: 50 });
    expect(() => readWorkerOptions({ WORKER_GLOBAL_CONCURRENCY: "51" })).toThrow(WorkerConfigError);
    expect(() => readWorkerOptions({ WORKER_PER_USER_CONCURRENCY: "51" })).toThrow(WorkerConfigError);
  });
});

describe("runWorker", () => {
  it("processes every due job and reports counts", async () => {
    const memory = memoryQueue(["one", "two", "three"]);
    const { deps: workerDeps } = deps(memory.queue, okAi());
    const result = await runWorker(workerDeps);
    // No clean-up queue was given, so the clean-up counts stay at zero (USE-58).
    expect(result).toEqual({ status: "ok", claimed: 3, done: 3, retried: 0, failed: 0, stale: 0, released: 0, errors: 0, cleaned: 0, cleanupFailed: 0 });
    expect(memory.completed).toHaveLength(3);
    expect(memory.completed[0].result).toMatchObject({ content: { title: "T", model: "test/describe" }, embedding: null, aiInputTokens: 10, aiOutputTokens: 5 });
  });

  it("claims nothing when the AI settings are wrong", async () => {
    const memory = memoryQueue(["one"]);
    const { deps: workerDeps, lines } = deps(memory.queue, () => {
      throw new Error("AI_DESCRIBE_API_KEY is not set.");
    });
    const result = await runWorker(workerDeps);
    expect(result).toMatchObject({ status: "ai_config", claimed: 0 });
    expect(memory.claims()).toBe(0);
    expect(memory.pending).toHaveLength(1);
    expect(lines).toEqual([expect.objectContaining({ event: "run_finished", outcome: "ai_config" })]);
  });

  it("reports a claim failure without throwing", async () => {
    const memory = memoryQueue([], {
      async claimJobs() {
        throw new QueueError("claim");
      },
    });
    const result = await runWorker(deps(memory.queue, okAi()).deps);
    expect(result).toMatchObject({ status: "queue_error", claimed: 0 });
  });

  it("fails a job whose item is gone, without retrying", async () => {
    const memory = memoryQueue([null]);
    const result = await runWorker(deps(memory.queue, okAi()).deps);
    expect(result).toMatchObject({ claimed: 1, failed: 1 });
    expect(memory.failures[0].failure).toMatchObject({ code: "item_missing", retryable: false });
  });

  it("fails a note of nothing but spaces with its own code, without retrying or calling the model", async () => {
    const memory = memoryQueue(["  \n\t "]);
    let calls = 0;
    const ai = okAi({
      async describe() {
        calls++;
        throw new Error("must not be called");
      },
    });
    expect(await runWorker(deps(memory.queue, ai).deps)).toMatchObject({ claimed: 1, failed: 1, retried: 0 });
    expect(calls).toBe(0);
    expect(memory.failures[0].failure).toMatchObject({ code: "empty_note", retryable: false });
  });

  it("reads \"don't analyze\" again before the embed call and sends nothing more once it is on", async () => {
    let loads = 0;
    const base = memoryQueue(["a note"]);
    const memory = memoryQueue(["a note"], {
      async loadItem(job) {
        const item = await base.queue.loadItem(job);
        loads++;
        // Off when the job starts and when it is read again just before
        // describe; on by the time describe has returned.
        return item && { ...item, skipAi: loads > 2 };
      },
    });
    let embedCalls = 0;
    const ai = okAi({
      async embed() {
        embedCalls++;
        return { embedding: [1], dimensions: 1, model: "test/embed", tokens: 3 };
      },
    });

    expect(await runWorker(deps(memory.queue, ai).deps)).toMatchObject({ claimed: 1, done: 1 });
    expect(loads).toBe(3);
    expect(embedCalls).toBe(0);
    // No description is handed over, but the describe call's tokens are still reported.
    expect(memory.completed[0].result).toEqual({ content: null, embedding: null, aiInputTokens: 10, aiOutputTokens: 5, embeddingTokens: 0 });
  });

  it("retries with ai_error when the describe call throws, and still reports the tokens of a reply that came before", async () => {
    const memory = memoryQueue(["one"]);
    const ai = okAi({
      // The first request's reply was cut and billed; the second one failed.
      async describe(_input, options) {
        options?.onUsage?.({ inputTokens: 10, outputTokens: 5, embeddingTokens: 0 });
        throw new Error("provider exploded");
      },
    });
    const result = await runWorker(deps(memory.queue, ai).deps);
    expect(result).toMatchObject({ claimed: 1, retried: 1 });
    expect(memory.failures[0].failure).toEqual({ code: "ai_error", retryable: true, aiInputTokens: 10, aiOutputTokens: 5, embeddingTokens: 0 });
  });

  it("reports the tokens of a reply that came before the job ran out of time", async () => {
    const memory = memoryQueue(["one"]);
    const ai = okAi({
      // The first request is answered and billed; the second never returns.
      describe: (_input, options) => {
        options?.onUsage?.({ inputTokens: 10, outputTokens: 5, embeddingTokens: 0 });
        return new Promise(() => {});
      },
    });
    expect(await runWorker(deps(memory.queue, ai).deps, { jobTimeoutMs: 40 })).toMatchObject({ retried: 1 });
    expect(memory.failures[0].failure).toEqual({ code: "timeout", retryable: true, aiInputTokens: 10, aiOutputTokens: 5, embeddingTokens: 0 });
  });

  // USE-36: a failed job is described again, and that is paid for again.
  it("stores the description without a vector when the embed call throws, and does not fail the job", async () => {
    const memory = memoryQueue(["one"]);
    let describes = 0;
    const base = okAi();
    const ai = okAi({
      describe: (input, options) => (describes++, base.describe(input, options)),
      async embed() {
        throw new Error("SENTINEL provider exploded");
      },
    });
    const { deps: workerDeps, lines } = deps(memory.queue, ai);
    expect(await runWorker(workerDeps)).toMatchObject({ claimed: 1, done: 1, retried: 0, failed: 0 });
    expect(describes).toBe(1);
    expect(memory.failures).toEqual([]);
    expect(memory.completed[0].result).toEqual({
      content: { title: "T", summary: "S", itemType: "note", tags: ["a"], extractedText: null, model: "test/describe", finalUrl: null },
      embedding: null,
      aiInputTokens: 10,
      aiOutputTokens: 5,
      embeddingTokens: 0,
    });
    expect(lines.find((line) => line.event === "job_finished")).toMatchObject({ outcome: "done", description: "ok", vector: "failed" });
    expect(JSON.stringify(lines)).not.toContain("SENTINEL");
  });

  it("counts the tokens of an embed request that was billed before a later one failed", async () => {
    const memory = memoryQueue(["one"]);
    const ai = okAi({
      async embed(_text, options) {
        options?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 7 });
        throw new Error("provider exploded");
      },
    });
    expect(await runWorker(deps(memory.queue, ai).deps)).toMatchObject({ done: 1 });
    expect(memory.completed[0].result).toMatchObject({ embedding: null, aiInputTokens: 10, aiOutputTokens: 5, embeddingTokens: 7 });
  });

  it("gives the embed step a time budget of its own and stores the description when it runs out", async () => {
    const memory = memoryQueue(["one"]);
    let aborted = false;
    const ai = okAi({
      embed: (_text, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    });
    const started = Date.now();
    // The budget ends a tenth of the job's time before its deadline.
    expect(await runWorker(deps(memory.queue, ai).deps, { jobTimeoutMs: 400 })).toMatchObject({ done: 1, retried: 0 });
    expect(Date.now() - started).toBeLessThan(400);
    expect(aborted).toBe(true);
    expect(memory.completed[0].result).toMatchObject({ content: { title: "T" }, embedding: null });
  });

  it("does not start the embed step when its time is already gone", async () => {
    const memory = memoryQueue(["one"]);
    let embedCalls = 0;
    let clock = 0;
    const ai = okAi({
      async embed() {
        embedCalls++;
        return null;
      },
    });
    const { deps: workerDeps, lines } = deps(memory.queue, ai);
    // Every look at the clock moves it on by a minute.
    expect(await runWorker({ ...workerDeps, now: () => (clock += 60_000) }, { runBudgetMs: 3_600_000 })).toMatchObject({ done: 1 });
    expect(embedCalls).toBe(0);
    expect(lines.find((line) => line.event === "job_finished")).toMatchObject({ vector: "failed" });
  });

  it("embeds the item's own words and never a fallback title when no reply could be used", async () => {
    const texts: string[] = [];
    const ai: AiAdapter = {
      describe: async () => ({ status: "invalid", model: "test/describe", inputTokens: 0, outputTokens: 0 }),
      async embed(text) {
        texts.push(text);
        return { embedding: [1], dimensions: 1, model: "test/embed", tokens: 2 };
      },
    };
    const memory = memoryQueue(["first line of the note\nsecond line"]);
    const { deps: workerDeps, lines } = deps(memory.queue, ai);
    expect(await runWorker(workerDeps)).toMatchObject({ done: 1 });
    expect(memory.completed[0].result.content).toMatchObject({ title: "first line of the note", summary: null, tags: [] });
    expect(texts).toEqual(["first line of the note\nsecond line"]);
    expect(lines.find((line) => line.event === "job_finished")).toMatchObject({ description: "fallback", vector: "stored" });
  });

  it("cuts a job off at its timeout, aborts the call and writes no result for it", async () => {
    const memory = memoryQueue(["slow"]);
    let aborted = false;
    const ai = okAi({
      describe: (_input, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    });
    const started = Date.now();
    const result = await runWorker(deps(memory.queue, ai).deps, { jobTimeoutMs: 50 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(aborted).toBe(true);
    expect(result).toMatchObject({ claimed: 1, retried: 1, done: 0 });
    expect(memory.failures[0].failure).toMatchObject({ code: "timeout", retryable: true });
    expect(memory.completed).toEqual([]);
  });

  it("times out even when the model ignores the abort signal, and a late reply is not stored", async () => {
    const memory = memoryQueue(["slow"]);
    const base = okAi();
    const ai = okAi({
      describe: async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return base.describe(input);
      },
    });
    const result = await runWorker(deps(memory.queue, ai).deps, { jobTimeoutMs: 30 });
    expect(result).toMatchObject({ retried: 1, done: 0 });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(memory.completed).toEqual([]);
  });

  it("turns a failed write into a retry, and counts an unwritable outcome as an error", async () => {
    const failing = memoryQueue(["one"], {
      async completeJob() {
        throw new QueueError("complete");
      },
    });
    expect(await runWorker(deps(failing.queue, okAi()).deps)).toMatchObject({ retried: 1 });
    expect(failing.failures[0].failure).toMatchObject({ code: "database_error", retryable: true });

    const broken = memoryQueue(["one"], {
      async completeJob() {
        throw new QueueError("complete");
      },
      async failJob() {
        throw new QueueError("fail");
      },
    });
    expect(await runWorker(deps(broken.queue, okAi()).deps)).toMatchObject({ claimed: 1, errors: 1 });
  });

  it("counts a lost lock as stale", async () => {
    const memory = memoryQueue(["one"], {
      async completeJob() {
        return false;
      },
    });
    expect(await runWorker(deps(memory.queue, okAi()).deps)).toMatchObject({ claimed: 1, stale: 1, done: 0 });
  });

  it("stops claiming when too little of the budget is left", async () => {
    const memory = memoryQueue(["a", "b", "c", "d", "e", "f"]);
    let clock = 0;
    const { deps: workerDeps } = deps(memory.queue, okAi());
    // Each look at the clock moves it on by 10 ms, so the budget runs out
    // after a few rounds without any real waiting.
    const result = await runWorker({ ...workerDeps, now: () => (clock += 10) }, { runConcurrency: 1, runBudgetMs: 100, minRemainingMs: 50, jobTimeoutMs: 40 });
    expect(result.status).toBe("ok");
    expect(result.claimed).toBeGreaterThan(0);
    expect(result.claimed).toBeLessThan(6);
    expect(memory.pending.length).toBe(6 - result.claimed);
  });

  it("never passes an error's text to the log", async () => {
    const memory = memoryQueue(["one"]);
    const ai = okAi({
      async describe() {
        throw new Error("SENTINEL provider message");
      },
    });
    const { deps: workerDeps, lines } = deps(memory.queue, ai);
    await runWorker(workerDeps);
    expect(JSON.stringify(lines)).not.toContain("SENTINEL");
    expect(lines.find((line) => line.event === "job_finished")).toMatchObject({ outcome: "retry", errorCode: "ai_error" });
  });
});

describe("a job whose item was marked \"don't analyze\" while it ran (USE-54)", () => {
  it("counts not_analyzed from fail_job or release_job as done, never as failed, retried or released", async () => {
    const stopped = memoryQueue(["first", "second"], {
      async failJob() {
        return "not_analyzed";
      },
      async releaseJob() {
        return "not_analyzed";
      },
    });
    let call = 0;
    const ai = okAi({
      async describe() {
        // One ordinary failure, then one the provider asks to be held back.
        call++;
        if (call === 1) throw new Error("not a provider error");
        throw new AiCallError({ kind: "busy", retryAfterMs: 1000 });
      },
    });
    const { deps: wired } = deps(stopped.queue, ai);
    const result = await runWorker(wired, { runConcurrency: 1 });
    expect(result).toMatchObject({ claimed: 2, done: 2, retried: 0, failed: 0, released: 0, errors: 0 });
  });
});

/**
 * A clean-up queue in memory: `count` stored images of USER, each holding
 * `file`. Every call is recorded; `overrides` change any step.
 */
function memoryCleanups(count: number, { file = PNG_SAMPLE, overrides = {} }: { file?: Uint8Array; overrides?: Partial<CleanupQueue> } = {}) {
  const pending: ClaimedCleanup[] = Array.from({ length: count }, (_, index) => ({ itemId: uuid(500 + index), userId: USER, lockToken: uuid(600 + index), attempts: 1 }));
  const limits: number[] = [];
  const written: Uint8Array[] = [];
  const finished: { claim: ClaimedCleanup; failure: { code: string; retryable: boolean } | null }[] = [];
  const queue: CleanupQueue = {
    async claimCleanups({ limit }) {
      limits.push(limit);
      return pending.splice(0, limit);
    },
    async loadItem(owner) {
      return { id: owner.itemId, userId: owner.userId, kind: "image", sourceUrl: null, filePath: `${owner.userId}/${owner.itemId}.png`, userNote: null, skipAi: false };
    },
    async fileInfo() {
      return { status: "ok", version: "v1", contentType: "image/png", cacheControl: "max-age=3600" };
    },
    async readFile() {
      return { status: "ok", data: file };
    },
    async replaceFile(_owner, _path, data) {
      written.push(data);
      return "replaced";
    },
    async removeFile() {
      return "removed";
    },
    async finishCleanup(claim, _path, failure) {
      finished.push({ claim, failure });
      return failure ? (failure.retryable ? "retry" : "failed") : "done";
    },
    ...overrides,
  };
  return { queue, pending, limits, written, finished };
}

describe("the clean-up lane of a run (USE-58)", () => {
  const events = (lines: Record<string, unknown>[]) => lines.map((line) => `${line.event}:${line.outcome}`);

  it("cleans stored images one at a time beside the rounds, and reports what it did", async () => {
    const memory = memoryQueue(["one"]);
    const cleanups = memoryCleanups(3, { file: cameraPng({ marker: "SENTINEL" }) });
    const { deps: workerDeps, lines } = deps(memory.queue, okAi());
    const result = await runWorker({ ...workerDeps, cleanups: cleanups.queue });
    expect(result).toEqual({ status: "ok", claimed: 1, done: 1, retried: 0, failed: 0, stale: 0, released: 0, errors: 0, cleaned: 3, cleanupFailed: 0 });
    expect(cleanups.limits.every((limit) => limit === 1)).toBe(true);
    expect(cleanups.written).toHaveLength(3);
    expect(events(lines).filter((event) => event.startsWith("image_cleanup"))).toEqual(["image_cleanup:cleaned", "image_cleanup:cleaned", "image_cleanup:cleaned"]);
    expect(JSON.stringify(lines)).not.toContain("SENTINEL");
    expect(JSON.stringify(lines)).not.toContain(".png");
  });

  it.each([
    [
      "the AI settings cannot be read",
      (workerDeps: ReturnType<typeof deps>["deps"]) => ({
        ...workerDeps,
        createAi: () => {
          throw new Error("AI_DESCRIBE_API_KEY is not set.");
        },
      }),
    ],
    [
      "the ceiling's settings cannot be read",
      (workerDeps: ReturnType<typeof deps>["deps"]) => ({
        ...workerDeps,
        readBudget: () => {
          throw new Error("no ceiling");
        },
      }),
    ],
  ])("still cleans when %s, claims no AI job and ends ai_config", async (_name, change) => {
    const memory = memoryQueue(["one"]);
    const cleanups = memoryCleanups(2);
    const { deps: workerDeps, lines } = deps(memory.queue, okAi());
    const result = await runWorker({ ...change(workerDeps), cleanups: cleanups.queue });
    expect(result).toMatchObject({ status: "ai_config", claimed: 0, cleaned: 2 });
    expect(memory.claims()).toBe(0);
    expect(events(lines).at(-1)).toBe("run_finished:ai_config");
  });

  it.each([
    ["a wrong setting", new AiCallError({ kind: "config", setting: "key" }), "ai_config"],
    ["a busy provider", new AiCallError({ kind: "busy", retryAfterMs: 1000 }), "ai_busy"],
  ])("goes on cleaning after the rounds stop for %s, and the run waits for it", async (_name, failure, status) => {
    let stopped!: () => void;
    const roundsStopped = new Promise<void>((resolve) => (stopped = resolve));
    const memory = memoryQueue(["one", "two"]);
    const all = Array.from({ length: 3 }, (_, index) => ({ itemId: uuid(700 + index), userId: USER, lockToken: uuid(800 + index), attempts: 1 }));
    let given = 0;
    const cleanups = memoryCleanups(0, {
      overrides: {
        // The second and third images are claimed only once the rounds have stopped.
        async claimCleanups() {
          if (given > 0) await roundsStopped;
          return all.slice(given, ++given);
        },
      },
    });
    const ai = okAi({
      async describe() {
        stopped();
        throw failure;
      },
    });
    const { deps: workerDeps, lines } = deps(memory.queue, ai);
    const result = await runWorker({ ...workerDeps, cleanups: cleanups.queue }, { runConcurrency: 1 });
    expect(result).toMatchObject({ status, claimed: 1, cleaned: 3 });
    // Three clean-ups, then the end of the run: it waited for the lane.
    const ends = events(lines).filter((event) => event.startsWith("image_cleanup") || event.startsWith("run_finished"));
    expect(ends).toEqual(["image_cleanup:already_clean", "image_cleanup:already_clean", "image_cleanup:already_clean", `run_finished:${status}`]);
  });

  it("goes on cleaning when the rounds stop before claiming, with no kind of item left to claim (USE-52)", async () => {
    // No enricher leaves no kind to claim, as when every input type's
    // settings were found wrong: the rounds stop before their first claim.
    const memory = memoryQueue(["one"]);
    const cleanups = memoryCleanups(2);
    const { deps: workerDeps, lines } = deps(memory.queue, okAi());
    const result = await runWorker({ ...workerDeps, enrichers: {}, cleanups: cleanups.queue });
    expect(result).toMatchObject({ status: "ok", claimed: 0, cleaned: 2 });
    expect(memory.claims()).toBe(0);
    const ends = events(lines).filter((event) => event.startsWith("image_cleanup") || event.startsWith("run_finished"));
    expect(ends).toEqual(["image_cleanup:already_clean", "image_cleanup:already_clean", "run_finished:ok"]);
  });

  it("stops claiming clean-ups when the rounds' window closes, leaving the rest queued", async () => {
    const memory = memoryQueue([]);
    const cleanups = memoryCleanups(100);
    let clock = 0;
    const { deps: workerDeps } = deps(memory.queue, okAi());
    // Each look at the clock moves it on by 10 ms: the window shuts after a few clean-ups.
    const result = await runWorker({ ...workerDeps, cleanups: cleanups.queue, now: () => (clock += 10) }, { runBudgetMs: 300, minRemainingMs: 100 });
    expect(result.cleaned).toBeGreaterThan(0);
    expect(result.cleaned).toBeLessThan(100);
    expect(cleanups.pending).toHaveLength(100 - result.cleaned);
  });

  it("waits for a slow clean-up before it ends, however fast the rounds were", async () => {
    const memory = memoryQueue(["one"]);
    const cleanups = memoryCleanups(1, {
      overrides: {
        readFile: async () => {
          await new Promise((resolve) => setTimeout(resolve, 60));
          return { status: "ok", data: PNG_SAMPLE };
        },
      },
    });
    const { deps: workerDeps, lines } = deps(memory.queue, okAi());
    const result = await runWorker({ ...workerDeps, cleanups: cleanups.queue });
    expect(result).toMatchObject({ status: "ok", done: 1, cleaned: 1 });
    expect(events(lines).slice(-2)).toEqual(["image_cleanup:already_clean", "run_finished:ok"]);
  });

  it("counts a clean-up that did not end clean, and goes on with the next", async () => {
    const memory = memoryQueue([]);
    let reads = 0;
    const cleanups = memoryCleanups(2, {
      overrides: {
        readFile: async () => (++reads === 1 ? { status: "missing" } : { status: "ok", data: PNG_SAMPLE }),
      },
    });
    const { deps: workerDeps } = deps(memory.queue, okAi());
    expect(await runWorker({ ...workerDeps, cleanups: cleanups.queue })).toMatchObject({ status: "ok", cleaned: 1, cleanupFailed: 1 });
    expect(cleanups.finished.map(({ failure }) => failure)).toEqual([{ code: "file_missing", retryable: false }, null]);
  });

  it("says so when the lane cannot claim, and the run's status stays the rounds'", async () => {
    const memory = memoryQueue(["one"]);
    const cleanups = memoryCleanups(1, {
      overrides: {
        claimCleanups: async () => {
          throw new QueueError("claim_cleanups");
        },
      },
    });
    const { deps: workerDeps, lines } = deps(memory.queue, okAi());
    expect(await runWorker({ ...workerDeps, cleanups: cleanups.queue })).toMatchObject({ status: "ok", done: 1, cleaned: 0 });
    expect(events(lines)).toContain("image_cleanup:claim_failed");
  });
});
