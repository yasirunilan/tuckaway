import { describe, expect, it } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import { BudgetConfigError, readBudgetSettings, type BudgetSettings, type BudgetVerdict } from "@/lib/ai/budget";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";

import { CEILING_UNKNOWN_HOLD_SECONDS } from "./enrich";
import type { Enricher } from "./enrichers/types";
import type { ClaimedJob, JobRelease, JobResult, Queue, TokenUsage } from "./queue";
import { runWorker } from "./run";

// USE-38: the daily AI ceiling as the worker meets it. The database's side
// (the sums, the next-day release) is in tests/db/budget.test.ts.

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ALICE = uuid(901);
const BOB = uuid(902);

type Check = { userId: string; pending: TokenUsage; budget: BudgetSettings };
type Answer = BudgetVerdict | "throw";

/**
 * An in-memory queue whose ceiling check answers from `answer`, given the
 * job's user and how many checks that user has had.
 */
function ceilingQueue(owners: string[], answer: (userId: string, nth: number) => Answer) {
  const pending: ClaimedJob[] = owners.map((userId, index) => ({
    jobId: uuid(index),
    userId,
    itemId: uuid(100 + index),
    kind: "enrich",
    attempts: 1,
    maxAttempts: 5,
    lockToken: uuid(200 + index),
  }));
  const completed: { job: ClaimedJob; result: JobResult }[] = [];
  const releases: { job: ClaimedJob; release: JobRelease }[] = [];
  const checks: Check[] = [];
  let claims = 0;
  const queue: Queue = {
    async claimJobs({ limit }) {
      claims++;
      return pending.splice(0, limit);
    },
    async loadItem(job) {
      return { id: job.itemId, userId: job.userId, kind: "note", sourceUrl: null, filePath: null, userNote: "a note", skipAi: false };
    },
    async completeJob(job, result) {
      completed.push({ job, result });
      return true;
    },
    async failJob() {
      throw new Error("no job fails in these tests");
    },
    async releaseJob(job, release) {
      releases.push({ job, release });
      return "released";
    },
    async readFile() {
      return { status: "missing" };
    },
    async checkBudget(job, pendingTokens, budget) {
      const nth = checks.filter((check) => check.userId === job.userId).length;
      checks.push({ userId: job.userId, pending: pendingTokens, budget });
      const verdict = answer(job.userId, nth);
      if (verdict === "throw") throw new Error("database down");
      return verdict;
    },
  };
  return { queue, completed, releases, checks, claims: () => claims };
}

/** A note enricher that counts its calls. */
function countingEnricher() {
  const calls: string[] = [];
  const enricher: Enricher = async (item) => {
    calls.push(item.id);
    return { input: { kind: "text", text: "a note" }, embedText: "a note", fallback: { title: "Note", itemType: "note" } };
  };
  return { enricher, calls };
}

/** An adapter that counts its calls, reports tokens as a provider does, and returns a vector. */
function countingAi() {
  const calls = { describe: 0, embed: 0 };
  const ai: AiAdapter = {
    async describe(_input, options) {
      calls.describe++;
      options?.onUsage?.({ inputTokens: 10, outputTokens: 5, embeddingTokens: 0 });
      return { status: "ok", model: "test/describe", inputTokens: 10, outputTokens: 5, description: { title: "T", summary: "S", itemType: "note", tags: [], extractedText: "" } };
    },
    async embed(_text, options) {
      calls.embed++;
      options?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 3 });
      return { embedding: [0.1, 0.2], dimensions: 2, model: "test/embed", tokens: 3 };
    },
  };
  return { ai, calls };
}

async function run(memory: ReturnType<typeof ceilingQueue>, options: { runConcurrency?: number; readBudget?: () => BudgetSettings } = {}) {
  const { enricher, calls: enriched } = countingEnricher();
  const { ai, calls } = countingAi();
  const lines: Record<string, unknown>[] = [];
  const result = await runWorker(
    { queue: memory.queue, createAi: () => ai, readBudget: options.readBudget ?? (() => FAR_CEILINGS), now: Date.now, log: (fields) => lines.push(fields), enrichers: { note: enricher } },
    { runConcurrency: options.runConcurrency ?? 1 },
  );
  return { result, enriched, calls, lines };
}

const NO_TOKENS = { aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 };

describe("the ceiling at the start of a job", () => {
  it("makes no enricher, describe or embed call, and holds the job to the next UTC day with its attempt given back", async () => {
    const memory = ceilingQueue([ALICE], () => "user");
    const { result, enriched, calls, lines } = await run(memory);

    expect(enriched).toEqual([]);
    expect(calls).toEqual({ describe: 0, embed: 0 });
    expect(memory.completed).toEqual([]);
    expect(memory.releases).toHaveLength(1);
    expect(memory.releases[0].release).toEqual({ code: "ai_ceiling_user", giveBackAttempt: true, notBeforeSeconds: 0, nextUtcDay: true, ...NO_TOKENS });
    expect(memory.checks).toEqual([{ userId: ALICE, pending: NO_TOKENS, budget: FAR_CEILINGS }]);
    // A user's own ceiling does not stop the run.
    expect(result).toMatchObject({ status: "ok", claimed: 1, released: 1 });
    expect(lines).toContainEqual(expect.objectContaining({ event: "job_finished", outcome: "released", errorCode: "ai_ceiling_user" }));
  });

  it("fails closed when the check cannot be made: no call, and the job waits the short hold with its attempt", async () => {
    const memory = ceilingQueue([ALICE], () => "throw");
    const { enriched, calls } = await run(memory);

    expect(enriched).toEqual([]);
    expect(calls).toEqual({ describe: 0, embed: 0 });
    expect(memory.releases[0].release).toEqual({ code: "ai_ceiling_unknown", giveBackAttempt: true, notBeforeSeconds: CEILING_UNKNOWN_HOLD_SECONDS, ...NO_TOKENS });
  });
});

describe("the ceiling reached while the page was fetched", () => {
  it("makes no describe call", async () => {
    const memory = ceilingQueue([ALICE], (_user, nth) => (nth === 0 ? "open" : "user"));
    const { enriched, calls } = await run(memory);

    expect(enriched).toHaveLength(1);
    expect(calls).toEqual({ describe: 0, embed: 0 });
    expect(memory.releases[0].release).toMatchObject({ code: "ai_ceiling_user", nextUtcDay: true, giveBackAttempt: true });
  });

  it("fails closed there too", async () => {
    const memory = ceilingQueue([ALICE], (_user, nth) => (nth === 0 ? "open" : "throw"));
    const { calls } = await run(memory);
    expect(calls.describe).toBe(0);
    expect(memory.releases[0].release.code).toBe("ai_ceiling_unknown");
  });
});

describe("the ceiling at the embed step", () => {
  it("stores the paid description without a vector and makes no embed call", async () => {
    const memory = ceilingQueue([ALICE], (_user, nth) => (nth < 2 ? "open" : "user"));
    const { calls, lines } = await run(memory);

    expect(calls).toEqual({ describe: 1, embed: 0 });
    expect(memory.releases).toEqual([]);
    expect(memory.completed).toHaveLength(1);
    expect(memory.completed[0].result.content?.title).toBe("T");
    expect(memory.completed[0].result.embedding).toBeNull();
    expect(memory.completed[0].result).toMatchObject({ aiInputTokens: 10, aiOutputTokens: 5, embeddingTokens: 0 });
    expect(lines).toContainEqual(expect.objectContaining({ event: "job_finished", outcome: "done", vector: "ceiling" }));
  });

  it("counts the job's describe tokens, not written yet, as pending", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    const { calls } = await run(memory);

    expect(calls).toEqual({ describe: 1, embed: 1 });
    expect(memory.checks.map((check) => check.pending)).toEqual([NO_TOKENS, NO_TOKENS, { aiInputTokens: 10, aiOutputTokens: 5, embeddingTokens: 0 }]);
  });

  it("makes no vector when the check fails", async () => {
    const memory = ceilingQueue([ALICE], (_user, nth) => (nth < 2 ? "open" : "throw"));
    const { calls, lines } = await run(memory);

    expect(calls).toEqual({ describe: 1, embed: 0 });
    expect(memory.completed[0].result.embedding).toBeNull();
    expect(lines).toContainEqual(expect.objectContaining({ outcome: "done", vector: "failed" }));
  });
});

describe("one user's ceiling and another user", () => {
  it("holds the first user's jobs and describes the second's in the same round", async () => {
    const memory = ceilingQueue([ALICE, BOB, ALICE], (user) => (user === ALICE ? "user" : "open"));
    const { result, calls } = await run(memory, { runConcurrency: 2 });

    expect(memory.completed.map(({ job }) => job.userId)).toEqual([BOB]);
    expect(memory.releases.map(({ job, release }) => [job.userId, release.code])).toEqual([
      [ALICE, "ai_ceiling_user"],
      [ALICE, "ai_ceiling_user"],
    ]);
    expect(calls).toEqual({ describe: 1, embed: 1 });
    // The run remembers Alice: her second job is held without asking again.
    expect(memory.checks.filter((check) => check.userId === ALICE)).toHaveLength(1);
    expect(result).toMatchObject({ status: "ok", claimed: 3, done: 1, released: 2 });
  });
});

describe("the deployment's ceiling", () => {
  it("holds the job, stops claiming after the round, and ends the run with ai_ceiling", async () => {
    const memory = ceilingQueue([ALICE, BOB, ALICE], () => "deployment");
    const { result, calls } = await run(memory, { runConcurrency: 1 });

    expect(calls).toEqual({ describe: 0, embed: 0 });
    expect(memory.claims()).toBe(1);
    expect(memory.releases.map(({ release }) => release)).toEqual([
      { code: "ai_ceiling_deployment", giveBackAttempt: true, notBeforeSeconds: 0, nextUtcDay: true, ...NO_TOKENS },
    ]);
    expect(result).toMatchObject({ status: "ai_ceiling", claimed: 1, released: 1 });
  });

  it("ends the run once any job of a round meets it", async () => {
    const memory = ceilingQueue([ALICE, BOB, BOB], (user) => (user === ALICE ? "deployment" : "open"));
    const { result } = await run(memory, { runConcurrency: 2 });
    expect(memory.claims()).toBe(1);
    expect(memory.releases.map(({ release }) => release.code)).toContain("ai_ceiling_deployment");
    expect(result.status).toBe("ai_ceiling");
  });
});

describe("wrong budget settings", () => {
  it("end the run with ai_config before anything is claimed, naming the setting and never its value", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    const value = "12abc";
    const { result, lines } = await run(memory, { readBudget: () => readBudgetSettings({ AI_DAILY_CEILING_PER_USER_USD: value }) });

    expect(result).toMatchObject({ status: "ai_config", claimed: 0 });
    expect(memory.claims()).toBe(0);
    expect(lines).toContainEqual({ event: "ai_settings_wrong", step: "budget", setting: "ai_daily_ceiling_per_user_usd" });
    expect(JSON.stringify(lines)).not.toContain(value);
  });

  it("are refused the same way for a model with no price", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    const { result, lines } = await run(memory, {
      readBudget: () => readBudgetSettings({ AI_DESCRIBE_PROVIDER: "anthropic", AI_DESCRIBE_MODEL: "some-other-model" }),
    });
    expect(result.status).toBe("ai_config");
    expect(memory.claims()).toBe(0);
    expect(lines).toContainEqual({ event: "ai_settings_wrong", step: "budget", setting: "ai_describe_input_price_per_mtok" });
  });

  it("are said even when the error is not a budget error", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    const { result, lines } = await run(memory, {
      readBudget: () => {
        throw new Error("something else");
      },
    });
    expect(result.status).toBe("ai_config");
    expect(lines).toContainEqual({ event: "ai_settings_wrong", step: "budget", setting: "unknown" });
    expect(new BudgetConfigError("AI_EMBED_PRICE_PER_MTOK").setting).toBe("ai_embed_price_per_mtok");
  });
});
