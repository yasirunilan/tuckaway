import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createAiAdapter, type AiAdapter } from "@/lib/ai/adapter";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter, type FakeFailure } from "@/lib/ai/fake";
import { createQueue, type ClaimedJob, type Queue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, sealedItem, type TestUser } from "./helpers";
import { claim, deleteNotes, getJob, itemStatus, NOTES_ONLY, snapshot, usageTotal, type JobRow } from "./queue-helpers";

// USE-37: release_job, the fourth function that changes a job.
//
// The local database is shared with other test runs, whose workers claim any
// due job. So these tests never queue a job that could be claimed: each one
// writes its job already running, under a lock token of its own, as a claim
// would have left it. A running job with a fresh lock is never handed out.
let a: TestUser;
let b: TestUser;

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("release-alice"), createUserWithData("release-bob")]);
  await parkQueuedJobs(a, b);
});

afterEach(() => deleteNotes(a, b));

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
});

type Running = { jobId: string; itemId: string; userId: string; lockToken: string };

/** A pending note whose job a worker is holding, with `attempts` counted. Nothing else can claim it. */
async function runningNote(user: TestUser, attempts = 1, maxAttempts = 5): Promise<Running> {
  // "Don't analyze" at insert queues no job; it is switched back off at once.
  const item = await admin.from("items").insert(await sealedItem({ user_id: user.id, kind: "note", user_note: "release test note", skip_ai: true })).select("id").single();
  if (item.error) throw new Error(`note: ${item.error.message}`);
  const pending = await admin.from("items").update({ skip_ai: false, status: "pending" }).eq("id", item.data.id);
  if (pending.error) throw new Error(`pending: ${pending.error.message}`);
  const lockToken = randomUUID();
  const now = new Date().toISOString();
  const job = await admin
    .from("jobs")
    .insert({ user_id: user.id, item_id: item.data.id, kind: "enrich", status: "running", attempts, max_attempts: maxAttempts, locked_at: now, claimed_at: now, lock_token: lockToken })
    .select("id")
    .single();
  if (job.error) throw new Error(`job: ${job.error.message}`);
  return { jobId: job.data.id, itemId: item.data.id, userId: user.id, lockToken };
}

const releaseArgs = (job: Running, overrides: Record<string, unknown> = {}) => ({
  p_job_id: job.jobId,
  p_user_id: job.userId,
  p_lock_token: job.lockToken,
  p_error_code: "ai_config",
  p_give_back_attempt: true,
  p_not_before_seconds: 0,
  p_ai_input_tokens: 0,
  p_ai_output_tokens: 0,
  p_embedding_tokens: 0,
  p_next_utc_day: false,
  p_count_config_answer: false,
  ...overrides,
});

async function release(job: Running, overrides: Record<string, unknown> = {}) {
  const { data, error } = await admin.rpc("release_job", releaseArgs(job, overrides));
  if (error) throw new Error(`release_job: ${error.message}`);
  return data as string;
}

/** Seconds from now until the job is due. */
const dueIn = (row: JobRow) => (Date.parse(row.run_after) - Date.now()) / 1000;

describe("release_job, giving the attempt back", () => {
  it("puts the job back with its run_after unchanged (USE-52: it keeps its place in line), with the attempt its claim counted returned and the item still pending", async () => {
    const job = await runningNote(a, 1);
    const before = await getJob(job.jobId);
    expect(await release(job)).toBe("released");
    const row = await getJob(job.jobId);
    expect(row).toMatchObject({ status: "queued", attempts: 0, lock_token: null, locked_at: null, last_error: "ai_config" });
    expect(row.run_after).toBe(before.run_after);
    expect(dueIn(row)).toBeLessThanOrEqual(1);
    expect(await itemStatus(job.itemId)).toBe("pending");
  });

  it("never fails the job, even on its last attempt", async () => {
    const job = await runningNote(a, 5, 5);
    expect(await release(job)).toBe("released");
    expect(await getJob(job.jobId)).toMatchObject({ status: "queued", attempts: 4 });
    expect(await itemStatus(job.itemId)).toBe("pending");
  });

  it("holds the job back for the wait asked for, at most an hour and never less than nothing", async () => {
    const asked = await runningNote(a);
    await release(asked, { p_not_before_seconds: 120 });
    expect(dueIn(await getJob(asked.jobId))).toBeGreaterThan(118);

    const capped = await runningNote(a);
    await release(capped, { p_not_before_seconds: 86_400 });
    const wait = dueIn(await getJob(capped.jobId));
    expect(wait).toBeGreaterThan(3_590);
    expect(wait).toBeLessThanOrEqual(3_600);

    // Less than nothing is no wait: run_after is left as it was (USE-52).
    const negative = await runningNote(a);
    const before = await getJob(negative.jobId);
    await release(negative, { p_not_before_seconds: -500 });
    expect((await getJob(negative.jobId)).run_after).toBe(before.run_after);
  });

  it("adds the tokens spent before the failure to the owner's usage", async () => {
    const before = await usageTotal(a);
    const job = await runningNote(a);
    await release(job, { p_ai_input_tokens: 40, p_ai_output_tokens: 6, p_embedding_tokens: 3 });
    const after = await usageTotal(a);
    expect({ input: after.input - before.input, output: after.output - before.output, embedding: after.embedding - before.embedding }).toEqual({ input: 40, output: 6, embedding: 3 });
  });
});

describe("release_job, keeping the attempt (a busy provider)", () => {
  it("waits as long as the provider asked when that is longer than the usual wait", async () => {
    const job = await runningNote(a, 1);
    expect(await release(job, { p_error_code: "ai_busy", p_give_back_attempt: false, p_not_before_seconds: 600 })).toBe("retry");
    const row = await getJob(job.jobId);
    expect(row).toMatchObject({ status: "queued", attempts: 1, last_error: "ai_busy", lock_token: null });
    expect(dueIn(row)).toBeGreaterThan(598);
  });

  it("waits the usual time when the provider asked for less", async () => {
    const job = await runningNote(a, 2);
    await release(job, { p_error_code: "ai_busy", p_give_back_attempt: false, p_not_before_seconds: 5 });
    // fail_job's second wait: about 2 minutes, give or take a fifth.
    const wait = dueIn(await getJob(job.jobId));
    expect(wait).toBeGreaterThan(95);
    expect(wait).toBeLessThan(145);
  });

  it("fails the job and its item on the last attempt, as fail_job does", async () => {
    const job = await runningNote(a, 5, 5);
    expect(await release(job, { p_error_code: "ai_busy", p_give_back_attempt: false, p_not_before_seconds: 60 })).toBe("failed");
    expect(await getJob(job.jobId)).toMatchObject({ status: "failed", attempts: 5, last_error: "ai_busy", lock_token: null });
    expect(await itemStatus(job.itemId)).toBe("failed");
  });
});

/** The next UTC midnight, as the database will have worked it out a moment ago. */
const nextUtcMidnight = () => {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
};

describe("release_job to the next UTC day (USE-38, a daily AI ceiling)", () => {
  it("holds the job until the next UTC midnight, with its attempt given back and the item still pending", async () => {
    const job = await runningNote(a, 2);
    expect(await release(job, { p_error_code: "ai_ceiling_user", p_next_utc_day: true })).toBe("released");
    const row = await getJob(job.jobId);
    expect(row).toMatchObject({ status: "queued", attempts: 1, lock_token: null, locked_at: null, last_error: "ai_ceiling_user" });
    expect(Date.parse(row.run_after)).toBe(nextUtcMidnight());
    expect(await itemStatus(job.itemId)).toBe("pending");
  });

  it("chooses the time itself: a caller's own wait is ignored, and a session time zone changes nothing", async () => {
    const job = await runningNote(a, 5, 5);
    // The last attempt: it still does not fail.
    expect(await release(job, { p_error_code: "ai_ceiling_user", p_next_utc_day: true, p_not_before_seconds: 3600 })).toBe("released");
    expect(Date.parse((await getJob(job.jobId)).run_after)).toBe(nextUtcMidnight());

    const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });
    try {
      const other = await runningNote(a);
      const [answer] = await sql.begin(async (tx) => {
        await tx`set local time zone 'Pacific/Kiritimati'`;
        return tx`select public.release_job(${other.jobId}, ${a.id}, ${other.lockToken}, 'ai_ceiling_user', true, 0, 0, 0, 0, true, false) as outcome`;
      });
      expect(answer.outcome).toBe("released");
      expect(Date.parse((await getJob(other.jobId)).run_after)).toBe(nextUtcMidnight());
    } finally {
      await sql.end();
    }
  });

  it("is not handed out by claim_jobs before then", async () => {
    const job = await runningNote(a);
    await release(job, { p_next_utc_day: true });
    const claimed = await claim();
    expect(claimed.map((row) => row.job_id)).not.toContain(job.jobId);
    expect(await getJob(job.jobId)).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("refuses a next-day hold that keeps the attempt, or an unset choice, and writes nothing", async () => {
    const job = await runningNote(a);
    const before = await snapshot(a);
    const keeping = await admin.rpc("release_job", releaseArgs(job, { p_give_back_attempt: false, p_next_utc_day: true, p_ai_input_tokens: 9 }));
    expect(keeping.error?.code).toBe("22023");
    const unset = await admin.rpc("release_job", releaseArgs(job, { p_next_utc_day: null, p_ai_input_tokens: 9 }));
    expect(unset.error?.code).toBe("22023");
    expect(await snapshot(a)).toBe(before);
    expect(await getJob(job.jobId)).toMatchObject({ status: "running", lock_token: job.lockToken });
  });

  it("is stale for another account's job or a wrong token, and neither account's rows change", async () => {
    const alices = await runningNote(a);
    const bobs = await runningNote(b);
    const [beforeA, beforeB] = [await snapshot(a), await snapshot(b)];
    expect(await release({ ...alices, userId: b.id }, { p_next_utc_day: true, p_ai_input_tokens: 5 })).toBe("stale");
    expect(await release({ ...bobs, lockToken: alices.lockToken }, { p_next_utc_day: true, p_ai_input_tokens: 5 })).toBe("stale");
    expect(await snapshot(a)).toBe(beforeA);
    expect(await snapshot(b)).toBe(beforeB);
  });
});

describe("release_job refuses", () => {
  it("a wrong or missing lock token, a second call, and a job that is not running, changing nothing", async () => {
    const job = await runningNote(a);
    const before = await snapshot(a);
    expect(await release(job, { p_lock_token: randomUUID(), p_ai_input_tokens: 50 })).toBe("stale");
    expect(await release(job, { p_lock_token: null, p_ai_input_tokens: 50 })).toBe("stale");
    expect(await snapshot(a)).toBe(before);

    expect(await release(job)).toBe("released");
    const after = await snapshot(a);
    expect(await release(job, { p_ai_input_tokens: 50 })).toBe("stale");
    expect(await snapshot(a)).toBe(after);
  });

  it("a job id that does not exist", async () => {
    const before = await snapshot(a);
    expect(await release({ jobId: randomUUID(), itemId: randomUUID(), userId: a.id, lockToken: randomUUID() }, { p_ai_input_tokens: 9 })).toBe("stale");
    expect(await snapshot(a)).toBe(before);
  });

  it("a missing choice about the attempt, and an error code that is not a fixed code, with nothing written", async () => {
    const job = await runningNote(a);
    const before = await snapshot(a);
    const unset = await admin.rpc("release_job", releaseArgs(job, { p_give_back_attempt: null, p_ai_input_tokens: 9 }));
    expect(unset.error?.code).toBe("22023");
    const text = await admin.rpc("release_job", releaseArgs(job, { p_error_code: "the key sk-SENTINEL is wrong", p_ai_input_tokens: 9 }));
    expect(text.error).not.toBeNull();
    expect(await snapshot(a)).toBe(before);
  });
});

describe("another account's job", () => {
  it("cannot be released by naming a different user, and neither account's rows change", async () => {
    const alices = await runningNote(a);
    const bobs = await runningNote(b);
    const [beforeA, beforeB] = [await snapshot(a), await snapshot(b)];

    // Alice's job and token under Bob's id; Bob's job under Alice's id with
    // her token and with his; and Bob's job with Alice's token under his id.
    expect(await release({ ...alices, userId: b.id }, { p_ai_input_tokens: 77 })).toBe("stale");
    expect(await release({ ...bobs, userId: a.id, lockToken: alices.lockToken }, { p_ai_input_tokens: 77 })).toBe("stale");
    expect(await release({ ...bobs, userId: a.id }, { p_ai_input_tokens: 77 })).toBe("stale");
    expect(await release({ ...bobs, lockToken: alices.lockToken }, { p_ai_input_tokens: 77 })).toBe("stale");

    expect(await snapshot(a)).toBe(beforeA);
    expect(await snapshot(b)).toBe(beforeB);

    // The right owner with the right token is released, and only that job.
    expect(await release(bobs, { p_ai_input_tokens: 77 })).toBe("released");
    expect(await getJob(bobs.jobId)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await getJob(alices.jobId)).toMatchObject({ status: "running", attempts: 1, lock_token: alices.lockToken });
    expect(await snapshot(a)).toBe(beforeA);
  });
});

describe("release_job is closed to users", () => {
  it("the service role can call it (so the refusals below mean something)", async () => {
    expect(await release(await runningNote(a))).toBe("released");
  });

  it.each(["a signed-out visitor", "a signed-in user"])("%s is refused, even with the real job and token, and nothing changes", async (who) => {
    const client = who === "a signed-in user" ? a.client : anon;
    const job = await runningNote(a, 3);
    const before = await snapshot(a);
    const { data, error } = await client.rpc("release_job", releaseArgs(job));
    expect(error?.code).toBe("42501");
    expect(data).toBeNull();
    expect(await snapshot(a)).toBe(before);
    expect(await getJob(job.jobId)).toMatchObject({ status: "running", attempts: 3 });
  });
});

describe("the worker with the real queue functions", () => {
  /**
   * The real queue, except that the claim hands out the jobs made here, as
   * claim_jobs would have, instead of whatever is due on the shared database.
   */
  function queueFor(jobs: Running[]): Queue {
    const real = createQueue(admin);
    const pending: ClaimedJob[] = jobs.map((job) => ({ jobId: job.jobId, userId: job.userId, itemId: job.itemId, kind: "enrich", attempts: 1, maxAttempts: 5, lockToken: job.lockToken, priority: 0 as const }));
    return { ...real, claimJobs: async ({ limit }) => pending.splice(0, limit) };
  }

  function fakeAi(describe: (FakeFailure | null)[], options: { retryAfterSeconds?: number } = {}) {
    const meter = createFakeMeter();
    const adapter = createAiAdapter({
      describe: { model: createFakeLanguageModel({ failures: describe, meter, ...options }), id: "fake/describe-v1" },
      embed: { model: createFakeEmbeddingModel({ meter }), id: "fake/embed-v2" },
    });
    const ai: AiAdapter = { describe: (input, call) => adapter.describe(input, { ...call, maxRetries: 0 }), embed: adapter.embed };
    return { ai, meter };
  }

  it("leaves every item of a run that met a wrong key waiting, with no attempt used and no tokens counted", async () => {
    const jobs = [await runningNote(a), await runningNote(a), await runningNote(b)];
    const usageBefore = await usageTotal(a);
    const { ai, meter } = fakeAi(Array(10).fill("key"));
    const lines: Record<string, unknown>[] = [];
    const result = await runWorker({ queue: queueFor(jobs), createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: (line) => lines.push(line), enrichers: NOTES_ONLY }, { runConcurrency: 1 });

    expect(result).toMatchObject({ status: "ai_config", claimed: 1, released: 1, failed: 0 });
    // The saved item, then the two settings probes (USE-52), each refused.
    expect(meter.failed).toHaveLength(3);
    expect(lines.filter((line) => line.event === "ai_settings_wrong")).toEqual([{ event: "ai_settings_wrong", step: "describe", setting: "key" }]);
    // The one claimed is back with its attempt and uncounted; the two never claimed still hold theirs as made here.
    expect(await getJob(jobs[0].jobId)).toMatchObject({ status: "queued", attempts: 0, last_error: "ai_config", config_answers: 0 });
    expect(await itemStatus(jobs[0].itemId)).toBe("pending");
    expect(await usageTotal(a)).toEqual(usageBefore);
    // Not claimed in this run, so left to the cleanup.
    expect((await getJob(jobs[2].jobId)).status).toBe("running");
  });

  it("puts an item back for as long as a busy provider asked, keeping the attempt", async () => {
    const job = await runningNote(a);
    const { ai } = fakeAi(["rate_limit"], { retryAfterSeconds: 900 });
    const result = await runWorker({ queue: queueFor([job]), createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {}, enrichers: NOTES_ONLY });
    expect(result).toMatchObject({ status: "ai_busy", retried: 1 });
    const row = await getJob(job.jobId);
    expect(row).toMatchObject({ status: "queued", attempts: 1, last_error: "ai_busy" });
    expect(dueIn(row)).toBeGreaterThan(898);
  });

  it("fails an item the provider refused, without repeating the request", async () => {
    const job = await runningNote(a);
    const { ai, meter } = fakeAi(["refused", null]);
    expect(await runWorker({ queue: queueFor([job]), createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {}, enrichers: NOTES_ONLY })).toMatchObject({ status: "ok", failed: 1 });
    expect(meter.failed).toHaveLength(1);
    expect(await getJob(job.jobId)).toMatchObject({ status: "failed", last_error: "ai_refused" });
  });
});
