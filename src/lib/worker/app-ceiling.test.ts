import { describe, expect, it } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { AiCallError } from "@/lib/ai/errors";

import type { Enricher } from "./enrichers/types";
import type { AdmitVerdict, AppLevel, ClaimedJob, ClaimOptions, EmbedQueue, JobRelease, Queue } from "./queue";
import { runWorker } from "./run";
import { madeUpKey } from "./testing";

// USE-100: the whole app's daily AI ceiling, as the worker meets it. The
// database's side (the sum over accounts, the running jobs counted at R, the
// marks the screens read) is in tests/db/app-ceiling.test.ts.

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ALICE = uuid(901);
const BOB = uuid(902);

type Owner = { userId: string; priority?: 0 | 1 };

/**
 * An in-memory queue. `admit` answers each admission, given the job and how
 * many admissions came before; the plain check (`checkBudget`) is always
 * open. `level` answers each check of the whole app made after a round.
 */
function appQueue(owners: Owner[], admit: (job: ClaimedJob, nth: number) => AdmitVerdict, level: () => AppLevel = () => "open") {
  const pending: ClaimedJob[] = owners.map((owner, index) => ({
    jobId: uuid(index),
    userId: owner.userId,
    itemId: uuid(100 + index),
    kind: "enrich",
    attempts: 1,
    maxAttempts: 5,
    lockToken: uuid(200 + index),
    priority: owner.priority ?? 0,
  }));
  const calls: string[] = [];
  const claims: Pick<ClaimOptions, "skipBackgroundUsers" | "skipUsers">[] = [];
  const releases: { job: ClaimedJob; release: JobRelease }[] = [];
  const completed: ClaimedJob[] = [];
  const credits: Parameters<Queue["recordCredit"]>[0][] = [];
  const appChecks: string[] = [];
  let admissions = 0;
  const queue: Queue = {
    accountKey: madeUpKey,
    async claimJobs({ limit, skipBackgroundUsers, skipUsers }) {
      claims.push({ skipBackgroundUsers: [...skipBackgroundUsers], skipUsers: [...skipUsers] });
      const taken = pending.filter((job) => !skipUsers.includes(job.userId) && !(job.priority === 1 && skipBackgroundUsers.includes(job.userId))).slice(0, limit);
      for (const job of taken) pending.splice(pending.indexOf(job), 1);
      return taken;
    },
    async loadItem(job) {
      return { id: job.itemId, userId: job.userId, kind: "note", sourceUrl: null, filePath: null, userNote: "a note", skipAi: false };
    },
    async completeJob(job) {
      completed.push(job);
      return true;
    },
    async failJob() {
      throw new Error("no job fails in these tests");
    },
    async releaseJob(job, release) {
      releases.push({ job, release });
      return release.code === "lock_lost" ? "stale" : "released";
    },
    async readFile() {
      return { status: "missing" };
    },
    async checkBudget(job) {
      calls.push(`check:${job.jobId}`);
      return "open";
    },
    async admitJob(job) {
      calls.push(`admit:${job.jobId}`);
      return admit(job, admissions++);
    },
    async checkApp(job) {
      appChecks.push(job.userId);
      return level();
    },
    async recordCredit(state) {
      credits.push(state);
    },
  };
  return { queue, pending, calls, claims, releases, completed, credits, appChecks };
}

const enricher: Enricher = async () => ({ input: { kind: "text", source: "note", text: "a note" }, embedText: "a note", fallback: { title: "Note", itemType: "note" } });

/** An adapter that reports tokens as a provider does. `refuse`: every describe call is refused with that setting. */
function countingAi(refuse?: "account" | "quota") {
  const calls = { describe: 0, embed: 0 };
  const ai: AiAdapter = {
    embedModel: "test/embed",
    async describe(_input, call) {
      calls.describe++;
      if (refuse) throw new AiCallError({ kind: "config", setting: refuse });
      call?.onUsage?.({ inputTokens: 10, outputTokens: 5, embeddingTokens: 0 });
      return { status: "ok", model: "test/describe", inputTokens: 10, outputTokens: 5, description: { title: "T", summary: "S", itemType: "note", tags: [], extractedText: "" } };
    },
    async embed(_text, call) {
      calls.embed++;
      call?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 3 });
      return { embedding: [0.1, 0.2], dimensions: 2, model: "test/embed", tokens: 3 };
    },
  };
  return { ai, calls };
}

async function run(memory: ReturnType<typeof appQueue>, options: { runConcurrency?: number; refuse?: "account" | "quota"; embedOnly?: EmbedQueue } = {}) {
  const { ai, calls } = countingAi(options.refuse);
  const lines: Record<string, unknown>[] = [];
  const result = await runWorker(
    { queue: memory.queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: (fields) => lines.push(fields), enrichers: { note: enricher }, embedOnly: options.embedOnly },
    { runConcurrency: options.runConcurrency ?? 1 },
  );
  return { result, calls, lines };
}

const NO_TOKENS = { aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 };

describe("the admission before a paid call", () => {
  it("is asked just before the describe call, after the plain check before the enricher", async () => {
    const memory = appQueue([{ userId: ALICE }], () => "open");
    await run(memory);
    expect(memory.calls).toEqual([`check:${uuid(0)}`, `admit:${uuid(0)}`]);
  });
});

describe("the whole app at its ceiling", () => {
  it("makes no describe call, holds the job in its place with its attempt, claims no more, and says so once in the log", async () => {
    const memory = appQueue([{ userId: ALICE }, { userId: BOB }, { userId: BOB }], () => "app");
    const { result, calls, lines } = await run(memory);

    expect(calls).toEqual({ describe: 0, embed: 0 });
    expect(memory.releases.map((r) => r.release)).toEqual([{ code: "ai_ceiling_app", giveBackAttempt: true, notBeforeSeconds: 0, ...NO_TOKENS }]);
    // Not held to the next day: it keeps its place, and the run takes it no more.
    expect(memory.releases[0].release).not.toHaveProperty("nextUtcDay");
    expect(memory.claims).toHaveLength(1);
    expect(memory.pending).toHaveLength(2);
    expect(result).toMatchObject({ status: "ok", claimed: 1, released: 1, failed: 0, retried: 0 });
    // One fixed line, with no user and no amount.
    expect(lines.filter((line) => line.event === "ai_app_ceiling")).toEqual([{ event: "ai_app_ceiling" }]);
  });

  it("holds every job of the round in its place, and the run's line is said once", async () => {
    const memory = appQueue([{ userId: ALICE }, { userId: BOB }, { userId: BOB }], () => "app");
    const { calls, lines } = await run(memory, { runConcurrency: 2 });

    expect(calls.describe).toBe(0);
    expect(memory.releases.map((r) => r.release.code)).toEqual(["ai_ceiling_app", "ai_ceiling_app"]);
    expect(memory.claims).toHaveLength(1);
    expect(lines.filter((line) => line.event === "ai_app_ceiling")).toHaveLength(1);
  });
});

describe("the room left taken by admitted jobs in flight", () => {
  // QA's finding on PR #116: told as the ceiling reached, so the owner and everyone else learn why reading waits.
  it("holds the job in its place, claims no more in this run, and says the ceiling is reached", async () => {
    const memory = appQueue([{ userId: ALICE }, { userId: BOB }], () => "app_busy");
    const { result, calls, lines } = await run(memory);

    expect(calls.describe).toBe(0);
    expect(memory.releases.map((r) => r.release)).toEqual([{ code: "ai_ceiling_app_busy", giveBackAttempt: true, notBeforeSeconds: 0, ...NO_TOKENS }]);
    expect(memory.claims).toHaveLength(1);
    expect(result).toMatchObject({ status: "ok", released: 1 });
    expect(lines.filter((line) => line.event === "ai_app_ceiling")).toEqual([{ event: "ai_app_ceiling" }]);
  });
});

describe("the whole app at 80% of its ceiling", () => {
  it("holds imported images as at their user's own 80% line, and goes on with everything else", async () => {
    const memory = appQueue(
      [{ userId: ALICE, priority: 1 }, { userId: BOB }, { userId: BOB, priority: 1 }],
      (job) => (job.priority === 1 ? "app_background" : "open"),
    );
    const { calls } = await run(memory);

    expect(memory.releases.map((r) => r.release)).toEqual([
      { code: "ai_ceiling_app_import", giveBackAttempt: true, notBeforeSeconds: 0, ...NO_TOKENS },
      { code: "ai_ceiling_app_import", giveBackAttempt: true, notBeforeSeconds: 0, ...NO_TOKENS },
    ]);
    // Bob's note is still read.
    expect(memory.completed.map((job) => job.userId)).toEqual([BOB]);
    expect(calls.describe).toBe(1);
    // Bob's import is held without an admission of its own.
    expect(memory.calls.filter((call) => call === `admit:${uuid(2)}`)).toEqual([]);
    expect(memory.claims.at(-1)?.skipBackgroundUsers.sort()).toEqual([ALICE, BOB].sort());
  });

  it("claims no embed-only jobs", async () => {
    const claimed: string[] = [];
    const embedOnly: EmbedQueue = {
      async claimEmbedJobs() {
        claimed.push("claim");
        return [];
      },
      async loadEmbedSource() {
        return null;
      },
      async finishEmbedJob() {
        return "done";
      },
    };
    const memory = appQueue([{ userId: ALICE, priority: 1 }], () => "app_background");
    await run(memory, { runConcurrency: 2, embedOnly });
    // The first round's claim runs beside the job, before its answer; none after.
    expect(claimed.length).toBeLessThanOrEqual(1);
  });
});

describe("a lock lost while the job waited for its admission", () => {
  it("makes no call, and its release answers stale", async () => {
    const memory = appQueue([{ userId: ALICE }], () => "stale");
    const { result, calls } = await run(memory);
    expect(calls.describe).toBe(0);
    expect(memory.releases[0].release.code).toBe("lock_lost");
    expect(result).toMatchObject({ stale: 1 });
  });
});

describe("the check of the whole app after a job spent", () => {
  it("is made for the user whose job spent, and stops the run when the app is at its ceiling", async () => {
    const memory = appQueue([{ userId: ALICE }, { userId: BOB }], () => "open", () => "app");
    const { result, lines } = await run(memory);

    expect(memory.appChecks).toEqual([ALICE]);
    expect(memory.completed.map((job) => job.userId)).toEqual([ALICE]);
    expect(memory.claims).toHaveLength(1);
    expect(result).toMatchObject({ status: "ok", done: 1 });
    expect(lines.filter((line) => line.event === "ai_app_ceiling")).toHaveLength(1);
  });

  it("is not made when no job spent anything", async () => {
    const memory = appQueue([{ userId: ALICE }], () => "app");
    await run(memory);
    expect(memory.appChecks).toEqual([]);
  });

  it("is said in the log when it fails, and changes nothing else", async () => {
    const memory = appQueue([{ userId: ALICE }, { userId: BOB }], () => "open");
    memory.queue.checkApp = async () => {
      throw new Error("database down");
    };
    const { result, lines } = await run(memory);
    expect(result).toMatchObject({ status: "ok", done: 2 });
    expect(lines).toContainEqual({ event: "ai_app_check", outcome: "write_failed" });
  });
});

describe("the AI Gateway's own daily budget (the owner's decision of 9 December 2026)", () => {
  it("is recorded as the gateway's budget, not as credit that ran out", async () => {
    const memory = appQueue([{ userId: ALICE }], () => "open");
    const { result, lines } = await run(memory, { refuse: "quota" });

    expect(result).toMatchObject({ status: "ai_config", released: 1 });
    expect(memory.releases[0].release).toMatchObject({ code: "ai_config", giveBackAttempt: true, notBeforeSeconds: 0 });
    expect(memory.credits).toEqual([{ out: true, quota: true, job: expect.objectContaining({ userId: ALICE }) }]);
    expect(lines).toContainEqual({ event: "ai_settings_wrong", step: "describe", setting: "quota" });
    expect(lines).toContainEqual({ event: "ai_credit", outcome: "quota" });
  });

  it("gives way to credit that ran out, whose words ask for credit", async () => {
    const memory = appQueue([{ userId: ALICE }], () => "open");
    await run(memory, { refuse: "account" });
    expect(memory.credits).toEqual([{ out: true, job: expect.objectContaining({ userId: ALICE }) }]);
  });
});
