import { describe, expect, it } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import { BudgetConfigError, readBudgetSettings, type BudgetSettings, type BudgetVerdict } from "@/lib/ai/budget";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { AiCallError } from "@/lib/ai/errors";
import type { Line } from "@/lib/budget/lines";

import { AccountKeyError, ContentKeyError } from "@/lib/crypto";

import { CEILING_UNKNOWN_HOLD_SECONDS } from "./enrich";
import type { Enricher } from "./enrichers/types";
import { MAX_SKIPPED_USERS, QueueError, type ClaimedJob, type JobRelease, type JobResult, type Queue, type TokenUsage } from "./queue";
import { runWorker } from "./run";
import { madeUpKey } from "./testing";

// USE-38: the daily AI ceiling, one for each user, and AI credit that has run
// out, as the worker meets them. Since USE-69 a job held at the ceiling keeps
// its place, and the run leaves its user out of later claims. The database's
// side (the sums, the release, the credit record) is in tests/db/budget.test.ts
// and tests/db/ceiling-keeps-place.test.ts.

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ALICE = uuid(901);
const BOB = uuid(902);

type Check = { userId: string; pending: TokenUsage; budget: BudgetSettings; line: Line };
type Answer = BudgetVerdict | "throw";
type CreditState = Parameters<Queue["recordCredit"]>[0];

/**
 * An in-memory queue whose ceiling check answers from `answer`, given the
 * job's user and how many checks that user has had. A claim leaves out the
 * users it is told to, as the database does, and a released job is not
 * claimed again.
 */
function ceilingQueue(owners: string[], answer: (userId: string, nth: number) => Answer, credit: { fails?: boolean } = {}) {
  const pending: ClaimedJob[] = owners.map((userId, index) => ({
    jobId: uuid(index),
    userId,
    itemId: uuid(100 + index),
    kind: "enrich",
    attempts: 1,
    maxAttempts: 5,
    lockToken: uuid(200 + index),
    priority: 0 as const,
  }));
  const completed: { job: ClaimedJob; result: JobResult }[] = [];
  const releases: { job: ClaimedJob; release: JobRelease }[] = [];
  const checks: Check[] = [];
  const credits: CreditState[] = [];
  const claims: { skipUsers: string[]; taken: ClaimedJob[] }[] = [];
  const queue: Queue = {
    accountKey: madeUpKey,
    async claimJobs({ limit, skipUsers }) {
      const taken = pending.filter((job) => !skipUsers.includes(job.userId)).slice(0, limit);
      for (const job of taken) pending.splice(pending.indexOf(job), 1);
      claims.push({ skipUsers: [...skipUsers], taken });
      return taken;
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
    async checkBudget(job, pendingTokens, budget, line) {
      const nth = checks.filter((check) => check.userId === job.userId).length;
      checks.push({ userId: job.userId, pending: pendingTokens, budget, line });
      const verdict = answer(job.userId, nth);
      if (verdict === "throw") throw new Error("database down");
      return verdict;
    },
    // USE-100: the admission is the user's check here; the whole app has room.
    async admitJob(job, pending, budget, line) {
      return queue.checkBudget(job, pending, budget, line);
    },
    async checkApp() {
      return "open";
    },
    async recordCredit(state) {
      credits.push(state);
      if (credit.fails) throw new Error("database down");
    },
  };
  return { queue, completed, releases, checks, credits, claims, unclaimed: pending };
}

/** A note enricher that counts its calls. */
function countingEnricher() {
  const calls: string[] = [];
  const enricher: Enricher = async (item) => {
    calls.push(item.id);
    return { input: { kind: "text", source: "note", text: "a note" }, embedText: "a note", fallback: { title: "Note", itemType: "note" } };
  };
  return { enricher, calls };
}

/** An adapter that counts its calls, reports tokens as a provider does, and returns a vector. `cannotPay`: every call is answered "the account cannot pay". */
function countingAi(options: { cannotPay?: "describe" | "embed" } = {}) {
  const calls = { describe: 0, embed: 0 };
  const noCredit = () => new AiCallError({ kind: "config", setting: "account" });
  const ai: AiAdapter = {
    async describe(_input, call) {
      calls.describe++;
      if (options.cannotPay === "describe") throw noCredit();
      call?.onUsage?.({ inputTokens: 10, outputTokens: 5, embeddingTokens: 0 });
      return { status: "ok", model: "test/describe", inputTokens: 10, outputTokens: 5, description: { title: "T", summary: "S", itemType: "note", tags: [], extractedText: "" } };
    },
    async embed(_text, call) {
      calls.embed++;
      if (options.cannotPay === "embed") throw noCredit();
      call?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 3 });
      return { embedding: [0.1, 0.2], dimensions: 2, model: "test/embed", tokens: 3 };
    },
  };
  return { ai, calls };
}

async function run(
  memory: ReturnType<typeof ceilingQueue>,
  options: { runConcurrency?: number; readBudget?: () => BudgetSettings; cannotPay?: "describe" | "embed" } = {},
) {
  const { enricher, calls: enriched } = countingEnricher();
  const { ai, calls } = countingAi({ cannotPay: options.cannotPay });
  const lines: Record<string, unknown>[] = [];
  const result = await runWorker(
    { queue: memory.queue, createAi: () => ai, readBudget: options.readBudget ?? (() => FAR_CEILINGS), now: Date.now, log: (fields) => lines.push(fields), enrichers: { note: enricher } },
    { runConcurrency: options.runConcurrency ?? 1 },
  );
  return { result, enriched, calls, lines };
}

const NO_TOKENS = { aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 };

describe("the ceiling at the start of a job", () => {
  it("makes no enricher, describe or embed call, and holds the job in its place with its attempt given back", async () => {
    const memory = ceilingQueue([ALICE], () => "user");
    const { result, enriched, calls, lines } = await run(memory);

    expect(enriched).toEqual([]);
    expect(calls).toEqual({ describe: 0, embed: 0 });
    expect(memory.completed).toEqual([]);
    expect(memory.releases).toHaveLength(1);
    // No wait and not the next UTC day: the job keeps its place (USE-69).
    expect(memory.releases[0].release).toEqual({ code: "ai_ceiling_user", giveBackAttempt: true, notBeforeSeconds: 0, ...NO_TOKENS });
    expect(memory.checks).toEqual([{ userId: ALICE, pending: NO_TOKENS, budget: FAR_CEILINGS, line: "whole" }]);
    // The next claim leaves her out, so the run never takes the job again.
    expect(memory.claims.map((claim) => claim.skipUsers)).toEqual([[], [ALICE]]);
    // A user's own ceiling does not stop the run.
    expect(result).toMatchObject({ status: "ok", claimed: 1, released: 1 });
    expect(lines).toContainEqual(expect.objectContaining({ event: "job_finished", outcome: "released", errorCode: "ai_ceiling_user" }));
    // Nothing was asked of the provider, so nothing is said about credit.
    expect(memory.credits).toEqual([]);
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
    expect(memory.releases[0].release).toMatchObject({ code: "ai_ceiling_user", giveBackAttempt: true, notBeforeSeconds: 0 });
    expect(memory.releases[0].release).not.toHaveProperty("nextUtcDay");
  });

  it("fails closed there too", async () => {
    const memory = ceilingQueue([ALICE], (_user, nth) => (nth === 0 ? "open" : "throw"));
    const { calls } = await run(memory);
    expect(calls.describe).toBe(0);
    expect(memory.releases[0].release.code).toBe("ai_ceiling_unknown");
  });
});

describe("the embed step", () => {
  it("is not checked: a described item always gets its vector, even with the ceiling reached meanwhile", async () => {
    // Any third check would say the ceiling is reached; there is none.
    const memory = ceilingQueue([ALICE], (_user, nth) => (nth < 2 ? "open" : "user"));
    const { calls, lines } = await run(memory);

    expect(calls).toEqual({ describe: 1, embed: 1 });
    expect(memory.checks).toHaveLength(2);
    // Scrambled with the job's key (USE-139): madeUpKey's, so only its shape is known here.
    expect(memory.completed[0].result.embedding).toEqual({ vector: [expect.any(Number), expect.any(Number)], model: "test/embed" });
    expect(memory.completed[0].result.embedding?.vector).not.toEqual([0.1, 0.2]);
    expect(memory.completed[0].result).toMatchObject({ aiInputTokens: 10, aiOutputTokens: 5, embeddingTokens: 3 });
    expect(lines).toContainEqual(expect.objectContaining({ event: "job_finished", outcome: "done", vector: "stored" }));
  });
});

describe("one user's ceiling and another user", () => {
  it("holds the first user's job, describes the second's in the same round, and never claims the first user's other job", async () => {
    const memory = ceilingQueue([ALICE, BOB, ALICE, BOB], (user) => (user === ALICE ? "user" : "open"));
    const { result, calls } = await run(memory, { runConcurrency: 2 });

    expect(memory.completed.map(({ job }) => job.jobId)).toEqual([uuid(1), uuid(3)]);
    expect(memory.releases.map(({ job, release }) => [job.jobId, release.code])).toEqual([[uuid(0), "ai_ceiling_user"]]);
    expect(calls).toEqual({ describe: 2, embed: 2 });
    // Every claim after the first leaves Alice out; Bob is claimed as before.
    expect(memory.claims.map((claim) => claim.skipUsers)).toEqual([[], [ALICE], [ALICE]]);
    expect(memory.claims.map((claim) => claim.taken.map((job) => job.jobId))).toEqual([[uuid(0), uuid(1)], [uuid(3)], []]);
    expect(memory.unclaimed.map((job) => job.jobId)).toEqual([uuid(2)]);
    expect(memory.checks.filter((check) => check.userId === ALICE)).toHaveLength(1);
    expect(result).toMatchObject({ status: "ok", claimed: 3, done: 2, released: 1 });
  });

  it("holds a job of the same round in its place without asking the database again", async () => {
    // Alice's two jobs start together. The first check finds her at the
    // ceiling; the second, made at the same moment, still says open. The
    // second job's next check, before its describe call, is the run's memory.
    const memory = ceilingQueue([ALICE, ALICE], (_user, nth) => (nth === 0 ? "user" : "open"));
    const { calls } = await run(memory, { runConcurrency: 2 });

    expect(calls.describe).toBe(0);
    expect(memory.checks).toHaveLength(2);
    expect(memory.releases.map(({ release }) => release)).toEqual([
      { code: "ai_ceiling_user", giveBackAttempt: true, notBeforeSeconds: 0, ...NO_TOKENS },
      { code: "ai_ceiling_user", giveBackAttempt: true, notBeforeSeconds: 0, ...NO_TOKENS },
    ]);
  });
});

// USE-137: what a job stores is sealed with its account's key.
describe("an account whose content key won't open", () => {
  const refusing = (memory: ReturnType<typeof ceilingQueue>, error: Error) => {
    memory.queue.accountKey = async (job) => {
      if (job.userId === ALICE) throw error;
      return madeUpKey(job);
    };
  };

  it.each([
    ["planted, or wrapped with another key", new AccountKeyError("unwrap_failed")],
    ["no row at all", new AccountKeyError("malformed_row")],
    ["the main key refused since the run began", new ContentKeyError("missing")],
  ])("is held with its attempt, before anything is fetched or paid for, and left out of the run; others go on (%s)", async (_what, error) => {
    const memory = ceilingQueue([ALICE, BOB, ALICE, BOB], () => "open");
    refusing(memory, error);
    const { result, enriched, calls, lines } = await run(memory, { runConcurrency: 2 });

    expect(memory.releases.map(({ job, release }) => ({ id: job.jobId, ...release }))).toEqual([{ id: uuid(0), code: "account_key", giveBackAttempt: true, notBeforeSeconds: 0, ...NO_TOKENS }]);
    expect(memory.claims.map((claim) => claim.skipUsers)).toEqual([[], [ALICE], [ALICE]]);
    expect(memory.unclaimed.map((job) => job.jobId)).toEqual([uuid(2)]);
    // Only Bob's two items were read or described.
    expect(enriched).toEqual([uuid(101), uuid(103)]);
    expect(calls).toEqual({ describe: 2, embed: 2 });
    expect(memory.completed.map(({ job }) => job.jobId)).toEqual([uuid(1), uuid(3)]);
    expect(result).toMatchObject({ status: "ok", claimed: 3, done: 2, released: 1 });
    expect(lines).toContainEqual(expect.objectContaining({ event: "job_finished", jobId: uuid(0), outcome: "released", errorCode: "account_key" }));
  });

  it("holds a job of the same round for the key, not for the ceiling, once another met it", async () => {
    // Alice's two jobs start together; the second reads its item only once
    // the first is back in the queue, so its first check comes after.
    const memory = ceilingQueue([ALICE, ALICE], () => "open");
    refusing(memory, new AccountKeyError("unwrap_failed"));
    const load = memory.queue.loadItem;
    let firstBack: () => void = () => {};
    const back = new Promise<void>((resolve) => (firstBack = resolve));
    memory.queue.loadItem = async (job) => {
      if (job.jobId === uuid(1)) await back;
      return load(job);
    };
    const release = memory.queue.releaseJob;
    memory.queue.releaseJob = async (job, held) => {
      const answer = await release(job, held);
      if (job.jobId === uuid(0)) firstBack();
      return answer;
    };
    const { enriched, calls } = await run(memory, { runConcurrency: 2 });

    expect(memory.releases.map(({ job, release: held }) => [job.jobId, held.code])).toEqual([
      [uuid(0), "account_key"],
      [uuid(1), "account_key"],
    ]);
    // Neither asked the database about the ceiling again, read anything, or paid.
    expect(memory.checks).toHaveLength(1);
    expect([enriched, calls]).toEqual([[], { describe: 0, embed: 0 }]);
  });

  it("waits for the next UTC day when the run's list has no room for the account", async () => {
    const crowd = Array.from({ length: MAX_SKIPPED_USERS }, (_, n) => uuid(1000 + n));
    const memory = ceilingQueue([...crowd, ALICE], (user) => (user === ALICE ? "open" : "user"));
    refusing(memory, new AccountKeyError("unwrap_failed"));
    await run(memory, { runConcurrency: 4 });
    expect(memory.releases.at(-1)).toMatchObject({ job: { userId: ALICE }, release: { code: "account_key", giveBackAttempt: true, nextUtcDay: true } });
  });

  it("is a failed attempt when the key could not be read: the database is at fault, not the key", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    const failures: string[] = [];
    memory.queue.failJob = async (_job, failure) => (failures.push(failure.code), "retry");
    refusing(memory, new QueueError("account_key"));
    const { enriched } = await run(memory);
    expect([failures, memory.releases, enriched]).toEqual([["database_error"], [], []]);
  });

  it("is not asked for by a job that stores nothing: one marked don't analyze, or held at the ceiling", async () => {
    const memory = ceilingQueue([ALICE, BOB], () => "user");
    let asked = 0;
    memory.queue.accountKey = async (job) => (asked++, madeUpKey(job));
    const load = memory.queue.loadItem;
    memory.queue.loadItem = async (job) => ({ ...(await load(job))!, skipAi: job.userId === ALICE });
    const { result } = await run(memory);
    expect(result).toMatchObject({ claimed: 2, done: 1, released: 1 });
    expect(asked).toBe(0);
  });
});

describe("AI credit that has run out", () => {
  it("leaves the item waiting with its attempt, ends the run, and records it with the job that met it", async () => {
    const memory = ceilingQueue([ALICE, BOB], () => "open");
    const { result, lines } = await run(memory, { cannotPay: "describe" });

    expect(result).toMatchObject({ status: "ai_config", claimed: 1, released: 1 });
    expect(memory.releases[0].release).toMatchObject({ code: "ai_config", giveBackAttempt: true });
    expect(memory.credits).toEqual([{ out: true, job: expect.objectContaining({ userId: ALICE }) }]);
    expect(lines).toContainEqual({ event: "ai_settings_wrong", step: "describe", setting: "account" });
    expect(lines).toContainEqual({ event: "ai_credit", outcome: "out" });
  });

  it("is recorded when the embed call meets it too, and the description is kept", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    await run(memory, { cannotPay: "embed" });
    expect(memory.completed).toHaveLength(1);
    expect(memory.completed[0].result.embedding).toBeNull();
    expect(memory.credits).toEqual([{ out: true, job: expect.objectContaining({ userId: ALICE }) }]);
  });

  it("counts against nobody's ceiling: the refused call reports no tokens", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    await run(memory, { cannotPay: "describe" });
    expect(memory.releases[0].release).toMatchObject(NO_TOKENS);
  });

  it("is answered by a run with a job that went through fully, recorded for that job's own user", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    await run(memory);
    expect(memory.credits).toEqual([{ out: false, job: expect.objectContaining({ userId: ALICE }) }]);
  });

  it("is not answered by a job whose describe succeeded but whose embed failed: the embed model's account may be the one out of credit", async () => {
    const memory = ceilingQueue([ALICE, BOB], () => "open");
    const { calls } = await run(memory, { cannotPay: "embed", runConcurrency: 2 });
    expect(calls.describe).toBe(2);
    // Only "out" is written, never an answered call, while every embed is refused.
    expect(memory.credits).toEqual([{ out: true, job: expect.objectContaining({ userId: ALICE }) }]);
  });

  it("is neither recorded nor cleared by a run that asked the provider nothing", async () => {
    const memory = ceilingQueue([], () => "open");
    await run(memory);
    expect(memory.credits).toEqual([]);
  });

  it("does not change the run's outcome when it cannot be written, and says so in the log", async () => {
    const memory = ceilingQueue([ALICE], () => "open", { fails: true });
    const { result, lines } = await run(memory);
    expect(result).toMatchObject({ status: "ok", done: 1 });
    expect(lines).toContainEqual({ event: "ai_credit", outcome: "write_failed" });
  });
});

describe("wrong budget settings", () => {
  it("end the run with ai_config before anything is claimed, naming the setting and never its value", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    const value = "12abc";
    const { result, lines } = await run(memory, { readBudget: () => readBudgetSettings({ AI_DAILY_CEILING_PER_USER_USD: value }) });

    expect(result).toMatchObject({ status: "ai_config", claimed: 0 });
    expect(memory.claims).toEqual([]);
    expect(lines).toContainEqual({ event: "ai_settings_wrong", step: "budget", setting: "ai_daily_ceiling_per_user_usd" });
    expect(JSON.stringify(lines)).not.toContain(value);
  });

  // USE-100, Done when line 1: "a value in the wrong form stops the app with a
  // message that names the setting but not its value", met as the per-user
  // setting meets it: paid calls stop, one log line names the setting.
  it("end the run the same way for the whole app's ceiling in the wrong form", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    const value = "1.00001";
    const { result, lines } = await run(memory, { readBudget: () => readBudgetSettings({ AI_DAILY_CEILING_APP_USD: value }) });

    expect(result).toMatchObject({ status: "ai_config", claimed: 0 });
    expect(memory.claims).toEqual([]);
    expect(lines).toContainEqual({ event: "ai_settings_wrong", step: "budget", setting: "ai_daily_ceiling_app_usd" });
    expect(JSON.stringify(lines)).not.toContain(value);
  });

  it("are refused the same way for a model with no price", async () => {
    const memory = ceilingQueue([ALICE], () => "open");
    const { result, lines } = await run(memory, {
      readBudget: () => readBudgetSettings({ AI_DESCRIBE_PROVIDER: "anthropic", AI_DESCRIBE_MODEL: "some-other-model" }),
    });
    expect(result.status).toBe("ai_config");
    expect(memory.claims).toEqual([]);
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
