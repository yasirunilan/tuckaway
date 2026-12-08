import { describe, expect, it } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import type { BudgetSettings } from "@/lib/ai/budget";
import { AiCallError } from "@/lib/ai/errors";
import { reached, type Line } from "@/lib/budget/lines";

import type { Enricher } from "./enrichers/types";
import { MAX_SKIPPED_BACKGROUND_USERS, type ClaimedJob, type ClaimOptions, type JobRelease, type Queue } from "./queue";
import { runWorker } from "./run";

// USE-56: imported images (priority 1) are read only while their user's
// spend today is under 80% of the ceiling; everything else keeps the whole
// ceiling. A held import keeps its place, and the run leaves that user's
// imports out of its later claims. The database's side is in
// tests/db/import-share.test.ts.

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ALICE = uuid(901);
const BOB = uuid(902);

const BUDGET: BudgetSettings = { userCeilingUsd: 0.3, prices: { describeInput: 1, describeOutput: 1, embed: 1 }, typicalImageTokens: { input: 6000, output: 2000, embed: 1000 } };

// Spend today, in describe input tokens: at $1 per million, 240,000 is $0.24.
const AT_80 = 240_000;
const AT_100 = 300_000;
const PAST_80 = 250_000;

/** What the database answers for `tokens` against `line`, drawn exactly as it draws it. */
const verdictFor = (tokens: number, budget: BudgetSettings, line: Line) => (reached({ inputTokens: tokens, outputTokens: 0, embeddingTokens: 0 }, budget, line) ? "user" : "open");

type Row = { job: ClaimedJob; status: "queued" | "running" | "done"; due: boolean };

/**
 * An in-memory queue that claims as the database does for these tests: due
 * queued jobs in order, leaving out the skip list and held users' imports.
 * The ceiling check answers from each user's spend in tokens, against the
 * line the worker named.
 */
function memoryQueue(jobs: { userId: string; priority: 0 | 1 }[], spend: Record<string, number>) {
  const rows: Row[] = jobs.map((job, index) => ({
    job: { jobId: uuid(index), userId: job.userId, itemId: uuid(100 + index), kind: "enrich", attempts: 0, maxAttempts: 5, lockToken: uuid(200 + index), priority: job.priority },
    status: "queued",
    due: true,
  }));
  const claims: ClaimOptions[] = [];
  const checks: { userId: string; priority: 0 | 1; line: Line }[] = [];
  const releases: { job: ClaimedJob; release: JobRelease }[] = [];
  const claimedIds: string[] = [];
  const queue: Queue = {
    async claimJobs(options) {
      claims.push(structuredClone(options));
      const taken = rows
        .filter((row) => row.status === "queued" && row.due && !options.skipJobIds.includes(row.job.jobId))
        .filter((row) => !(row.job.priority === 1 && options.skipBackgroundUsers.includes(row.job.userId)))
        .slice(0, options.limit);
      for (const row of taken) {
        row.status = "running";
        row.job.attempts += 1;
        claimedIds.push(row.job.jobId);
      }
      return taken.map((row) => ({ ...row.job }));
    },
    async loadItem(job) {
      return { id: job.itemId, userId: job.userId, kind: "note", sourceUrl: null, filePath: null, userNote: "a note", skipAi: false };
    },
    async completeJob(job) {
      rows.find((row) => row.job.jobId === job.jobId)!.status = "done";
      return true;
    },
    async failJob() {
      throw new Error("no job fails in these tests");
    },
    async releaseJob(job, release) {
      releases.push({ job, release });
      const row = rows.find((candidate) => candidate.job.jobId === job.jobId)!;
      row.status = "queued";
      if (release.giveBackAttempt) row.job.attempts -= 1;
      // A give-back with no wait is due again at once; the next UTC day is not.
      row.due = !release.nextUtcDay && release.notBeforeSeconds === 0;
      return "released";
    },
    async readFile() {
      return { status: "missing" };
    },
    async checkBudget(job, _pending, budget, line) {
      checks.push({ userId: job.userId, priority: job.priority, line });
      return verdictFor(spend[job.userId] ?? 0, budget, line);
    },
    async recordCredit() {},
  };
  return { queue, rows, claims, checks, releases, claimedIds };
}

const enricher: Enricher = async () => ({ input: { kind: "text", source: "note", text: "a note" }, embedText: "a note", fallback: { title: "Note", itemType: "note" } });

function countingAi(describe?: () => never) {
  const calls = { describe: 0, embed: 0 };
  const ai: AiAdapter = {
    async describe(_input, call) {
      calls.describe++;
      if (describe) describe();
      call?.onUsage?.({ inputTokens: 10, outputTokens: 5, embeddingTokens: 0 });
      return { status: "ok", model: "test/describe", inputTokens: 10, outputTokens: 5, description: { title: "T", summary: "S", itemType: "note", tags: [], extractedText: "" } };
    },
    async embed(_text, call) {
      calls.embed++;
      call?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 3 });
      return { embedding: [0.1], dimensions: 1, model: "test/embed", tokens: 3 };
    },
  };
  return { ai, calls };
}

async function run(memory: ReturnType<typeof memoryQueue>, options: { runConcurrency?: number; ai?: ReturnType<typeof countingAi> } = {}) {
  const ai = options.ai ?? countingAi();
  const lines: Record<string, unknown>[] = [];
  const result = await runWorker(
    { queue: memory.queue, createAi: () => ai.ai, readBudget: () => BUDGET, now: Date.now, log: (fields) => lines.push(fields), enrichers: { note: enricher } },
    { runConcurrency: options.runConcurrency ?? 1 },
  );
  return { result, calls: ai.calls, lines };
}

const HELD = { code: "ai_ceiling_import", giveBackAttempt: true, notBeforeSeconds: 0, aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 };

describe("which line a job is checked against", () => {
  it("checks an imported image against 80% of the ceiling and anything else against the whole ceiling", async () => {
    const memory = memoryQueue([{ userId: ALICE, priority: 1 }, { userId: ALICE, priority: 0 }], {});
    await run(memory);
    // Twice each: before the enricher and before the describe call.
    expect(memory.checks).toEqual([
      { userId: ALICE, priority: 1, line: "imports" },
      { userId: ALICE, priority: 1, line: "imports" },
      { userId: ALICE, priority: 0, line: "whole" },
      { userId: ALICE, priority: 0, line: "whole" },
    ]);
  });

  it("holds an imported image at 80%, gives its attempt back with no wait, counts nothing, and still reads the user's note", async () => {
    const memory = memoryQueue([{ userId: ALICE, priority: 1 }, { userId: ALICE, priority: 0 }], { [ALICE]: PAST_80 });
    const { calls, result } = await run(memory);
    expect(memory.releases).toEqual([{ job: expect.objectContaining({ priority: 1 }), release: HELD }]);
    // Not the next UTC day, and no wrong-setting answer counted (USE-52).
    expect(memory.releases[0].release).not.toHaveProperty("nextUtcDay");
    expect(memory.releases[0].release).not.toHaveProperty("countConfigAnswer");
    expect(memory.rows[0]).toMatchObject({ status: "queued", due: true, job: { attempts: 0 } });
    expect(memory.rows[1].status).toBe("done");
    expect(calls.describe).toBe(1);
    expect(result).toMatchObject({ status: "ok", released: 1, done: 1 });
  });

  it("reads an imported image just under 80%, and holds one at exactly 80%", async () => {
    const under = memoryQueue([{ userId: ALICE, priority: 1 }], { [ALICE]: AT_80 - 1 });
    await run(under);
    expect(under.rows[0].status).toBe("done");
    const at = memoryQueue([{ userId: ALICE, priority: 1 }], { [ALICE]: AT_80 });
    await run(at);
    expect(at.releases.map((entry) => entry.release.code)).toEqual(["ai_ceiling_import"]);
  });

  it("holds both lanes with a ceiling of 0", async () => {
    const memory = memoryQueue([{ userId: ALICE, priority: 1 }, { userId: ALICE, priority: 0 }], {});
    const ai = countingAi();
    await runWorker(
      { queue: memory.queue, createAi: () => ai.ai, readBudget: () => ({ ...BUDGET, userCeilingUsd: 0 }), now: Date.now, log: () => {}, enrichers: { note: enricher } },
      { runConcurrency: 1 },
    );
    expect(ai.calls.describe).toBe(0);
    expect(memory.releases.map((entry) => entry.release.code)).toEqual(["ai_ceiling_import", "ai_ceiling_user"]);
  });
});

describe("the run's list of held imports", () => {
  it("leaves a held user's imports out of later claims, and still claims their other jobs and everyone else's", async () => {
    const memory = memoryQueue(
      [
        { userId: ALICE, priority: 1 },
        { userId: ALICE, priority: 1 },
        { userId: ALICE, priority: 0 },
        { userId: BOB, priority: 1 },
      ],
      { [ALICE]: PAST_80 },
    );
    await run(memory);
    // The first claim had no list; every later one names Alice.
    expect(memory.claims.map((claim) => claim.skipBackgroundUsers)).toEqual([[], [ALICE], [ALICE], [ALICE]]);
    // Alice's import was claimed once, her second never; her note and Bob's image were read.
    expect(memory.claimedIds).toEqual([uuid(0), uuid(2), uuid(3)]);
    expect(memory.rows.map((row) => row.status)).toEqual(["queued", "queued", "done", "done"]);
    // No run claims one held job twice.
    expect(new Set(memory.claimedIds).size).toBe(memory.claimedIds.length);
  });

  it("holds a held user's later imports without asking the database again, and still checks their normal jobs", async () => {
    const memory = memoryQueue(
      [
        { userId: ALICE, priority: 1 },
        { userId: ALICE, priority: 1 },
        { userId: ALICE, priority: 0 },
      ],
      { [ALICE]: PAST_80 },
    );
    // Two jobs a round: both imports are claimed together, before the list exists.
    await run(memory, { runConcurrency: 2 });
    const importChecks = memory.checks.filter((check) => check.priority === 1);
    // At most one check per import, and the note is checked at the whole ceiling.
    expect(importChecks.length).toBeLessThanOrEqual(2);
    expect(memory.checks.filter((check) => check.priority === 0)).toEqual([
      { userId: ALICE, priority: 0, line: "whole" },
      { userId: ALICE, priority: 0, line: "whole" },
    ]);
    expect(memory.releases.map((entry) => entry.release)).toEqual([HELD, HELD]);
  });

  it("holds a user found at the whole ceiling by a normal job in both lanes, and their imports keep their place", async () => {
    const memory = memoryQueue(
      [
        { userId: ALICE, priority: 0 },
        { userId: ALICE, priority: 1 },
      ],
      { [ALICE]: AT_100 },
    );
    await run(memory);
    expect(memory.releases.map((entry) => entry.release.code)).toEqual(["ai_ceiling_user"]);
    expect(memory.releases[0].release.nextUtcDay).toBe(true);
    // 100% is past 80%: the import is left out of the next claim, never read.
    expect(memory.claims.map((claim) => claim.skipBackgroundUsers)).toEqual([[], [ALICE]]);
    expect(memory.rows[1]).toMatchObject({ status: "queued", due: true, job: { attempts: 0 } });
  });

  it("holds a 101st user's import to the next UTC day, so the list never grows past what the database takes", async () => {
    const users = Array.from({ length: MAX_SKIPPED_BACKGROUND_USERS + 1 }, (_, index) => uuid(1000 + index));
    const memory = memoryQueue(
      users.map((userId) => ({ userId, priority: 1 as const })),
      Object.fromEntries(users.map((userId) => [userId, PAST_80])),
    );
    await run(memory, { runConcurrency: 4 });
    expect(memory.claims.every((claim) => claim.skipBackgroundUsers.length <= MAX_SKIPPED_BACKGROUND_USERS)).toBe(true);
    const codes = memory.releases.map((entry) => ({ code: entry.release.code, nextUtcDay: entry.release.nextUtcDay === true }));
    expect(codes.filter((code) => !code.nextUtcDay)).toHaveLength(MAX_SKIPPED_BACKGROUND_USERS);
    expect(codes.filter((code) => code.nextUtcDay)).toEqual([{ code: "ai_ceiling_import", nextUtcDay: true }]);
    expect(new Set(memory.claimedIds).size).toBe(memory.claimedIds.length);
  });
});

describe("the settings probe (USE-52)", () => {
  it("sends no probe for an imported image whose user reached 80% meanwhile, and holds it in place", async () => {
    // The job's own describe call is answered as if the key were wrong; by
    // then its user's spend is at 80%.
    const memory = memoryQueue([{ userId: ALICE, priority: 1 }], {});
    const spend: Record<string, number> = {};
    const checkBudget = memory.queue.checkBudget;
    let seen = 0;
    memory.queue.checkBudget = async (job, pending, budget, line) => {
      seen += 1;
      if (seen > 2) spend[job.userId] = PAST_80;
      return verdictFor(spend[job.userId] ?? 0, budget, line) === "user" ? "user" : await checkBudget(job, pending, budget, line);
    };
    const ai = countingAi(() => {
      throw new AiCallError({ kind: "config", setting: "key" });
    });
    const { lines } = await run(memory, { ai });
    // Its own call only: no probe was sent.
    expect(ai.calls.describe).toBe(1);
    expect(lines).toContainEqual(expect.objectContaining({ event: "config_probe", outcome: "skipped" }));
    expect(memory.releases.map((entry) => entry.release)).toEqual([HELD]);
  });
});
