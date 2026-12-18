import { describe, expect, it } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";

import { enrichImage } from "./enrichers/image";
import type { Enricher } from "./enrichers/types";
import type { ClaimedJob, FileOwner, JobRelease, Queue } from "./queue";
import { runWorker } from "./run";
import { madeUpKey } from "./testing";

// USE-166: an image job whose owner is at their image allowance. Nothing is
// read and no model is asked; the job goes back with its attempt and waits
// for the next UTC day. The run remembers the owner, so their later image
// jobs are held without asking the database again, and their notes and
// links are still read: the owner is not held as at the AI ceiling. The
// database's side is in tests/db/data-budget.test.ts.

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ALICE = uuid(901);
const BOB = uuid(902);
const RESETS_AT = "2027-01-24T00:00:00.000Z";
const NO_TOKENS = { aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 };

type Kind = "image" | "note";

function memoryQueue(jobs: { userId: string; kind: Kind }[], atAllowance: Set<string>) {
  const pending: (ClaimedJob & { itemKind: Kind })[] = jobs.map(({ userId, kind }, index) => ({
    jobId: uuid(index),
    userId,
    itemId: uuid(100 + index),
    kind: "enrich",
    attempts: 1,
    maxAttempts: 5,
    lockToken: uuid(200 + index),
    priority: 0 as const,
    itemKind: kind,
  }));
  const kinds = new Map(pending.map((job) => [job.itemId, job.itemKind]));
  const completed: ClaimedJob[] = [];
  const releases: { job: ClaimedJob; release: JobRelease }[] = [];
  const reads: string[] = [];
  const failed: string[] = [];
  const claims: string[][] = [];
  const queue: Queue = {
    accountKey: madeUpKey,
    async claimJobs({ limit, skipUsers }) {
      claims.push([...skipUsers]);
      const taken = pending.filter((job) => !skipUsers.includes(job.userId)).slice(0, limit);
      for (const job of taken) pending.splice(pending.indexOf(job), 1);
      return taken.map((job) => ({ jobId: job.jobId, userId: job.userId, itemId: job.itemId, kind: job.kind, attempts: job.attempts, maxAttempts: job.maxAttempts, lockToken: job.lockToken, priority: job.priority }));
    },
    async loadItem(job) {
      const kind = kinds.get(job.itemId) ?? "note";
      return kind === "image"
        ? { id: job.itemId, userId: job.userId, kind, sourceUrl: null, filePath: `${job.userId}/${job.itemId}.png`, userNote: null, skipAi: false }
        : { id: job.itemId, userId: job.userId, kind, sourceUrl: null, filePath: null, userNote: "a note", skipAi: false };
    },
    async completeJob(job: ClaimedJob) {
      completed.push(job);
      return true;
    },
    async failJob(job, failure) {
      failed.push(`${job.jobId} ${failure.code}`);
      return "failed";
    },
    async releaseJob(job, release) {
      releases.push({ job, release });
      return "released";
    },
    async readFile(owner: FileOwner) {
      reads.push(owner.userId);
      if (atAllowance.has(owner.userId)) return { status: "over_budget", resetsAt: RESETS_AT };
      return { status: "missing" };
    },
    async checkBudget() {
      return "open";
    },
    async admitJob() {
      return "open";
    },
    async checkApp() {
      return "open";
    },
    async recordCredit() {},
  };
  return { queue, completed, releases, reads, failed, claims };
}

const note: Enricher = async () => ({ input: { kind: "text", source: "note", text: "a note" }, embedText: "a note", fallback: { title: "Note", itemType: "note" } });

function countingAi() {
  const calls = { describe: 0, embed: 0 };
  const ai: AiAdapter = {
    async describe() {
      calls.describe++;
      return { status: "ok", model: "test/describe", inputTokens: 0, outputTokens: 0, description: { title: "T", summary: "S", itemType: "note", tags: [], extractedText: "" } };
    },
    async embed() {
      calls.embed++;
      return { embedding: [0.1, 0.2], dimensions: 2, model: "test/embed", tokens: 0 };
    },
  };
  return { ai, calls };
}

async function run(memory: ReturnType<typeof memoryQueue>) {
  const { ai, calls } = countingAi();
  const result = await runWorker(
    { queue: memory.queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {}, enrichers: { note, image: enrichImage } },
    { runConcurrency: 1 },
  );
  return { result, calls };
}

describe("an image job at its owner's image allowance", () => {
  it("is held with its attempt until the next UTC day, makes no AI call, and the run's later image jobs of that owner ask nothing", async () => {
    const memory = memoryQueue(
      [
        { userId: ALICE, kind: "image" },
        { userId: ALICE, kind: "image" },
        { userId: ALICE, kind: "note" },
      ],
      new Set([ALICE]),
    );
    const { calls } = await run(memory);

    // One question for Alice in the whole run, by the first image job.
    expect(memory.reads).toEqual([ALICE]);
    expect(memory.releases.map(({ job, release }) => [job.jobId, release])).toEqual([
      [uuid(0), { code: "data_budget", giveBackAttempt: true, notBeforeSeconds: 0, nextUtcDay: true, ...NO_TOKENS }],
      [uuid(1), { code: "data_budget", giveBackAttempt: true, notBeforeSeconds: 0, nextUtcDay: true, ...NO_TOKENS }],
    ]);
    // Her note is still described: she is not held as at the AI ceiling.
    expect(memory.completed.map((job) => job.jobId)).toEqual([uuid(2)]);
    expect(calls.describe).toBe(1);
    expect(memory.claims.every((skip) => !skip.includes(ALICE))).toBe(true);
  });

  it("holds only that owner: another account's image is read", async () => {
    const memory = memoryQueue(
      [
        { userId: ALICE, kind: "image" },
        { userId: BOB, kind: "image" },
      ],
      new Set([ALICE]),
    );
    await run(memory);
    expect(memory.reads).toEqual([ALICE, BOB]);
    // Bob's file is "missing" in this pretend storage: his job ends for that reason, not the allowance.
    expect(memory.failed).toEqual([`${uuid(1)} file_missing`]);
    expect(memory.releases.map(({ job }) => job.jobId)).toEqual([uuid(0)]);
  });
});
