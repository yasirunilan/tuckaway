import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { createAiAdapter, type AiAdapter, type DescribeInput } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { AiCallError } from "@/lib/ai/errors";
import { createFakeLanguageModel, createFakeMeter, type FakeFailure } from "@/lib/ai/fake";
import { PROBE_NOTE } from "@/lib/ai/probe";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, sealedItem, type TestUser } from "./helpers";
import { addNote, deleteNotes, getJob, itemStatus, NOTES_ONLY, SEALED_SHAPE, snapshot, usageTotal } from "./queue-helpers";

// USE-52: a saved item whose describe call keeps being answered "a setting is
// wrong" fails on its own after five runs (threats 86 and 128 to 130).
// release_job counts such an answer only when the worker asks it to, and
// claim_jobs leaves out the jobs a run already gave back. Against the local
// database, with fake AI only.
//
// A and B are two accounts. In every cross-account case one account's call
// names the other's job, and the case also shows the right call working, so
// it cannot pass on an empty database.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

let a: TestUser;
let b: TestUser;

const realFetch = globalThis.fetch;

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("answers-alice"), createUserWithData("answers-bob")]);
  await parkQueuedJobs(a, b);
});

beforeEach(() => {
  // Nothing here may reach an AI provider or any other host.
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("a test tried to use the network");
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await deleteNotes(a, b);
  await sql`update public.usage set retries = 0 where user_id in (${a.id}, ${b.id})`;
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Running = { jobId: string; itemId: string; userId: string; lockToken: string };

/** A pending note whose job a worker is holding, as a claim leaves it. Nothing else can claim it. */
async function runningNote(user: TestUser, options: { attempts?: number; configAnswers?: number; runAfter?: string } = {}): Promise<Running> {
  // "Don't analyze" at insert queues no job; it is switched back off at once.
  const item = await admin.from("items").insert(await sealedItem({ user_id: user.id, kind: "note", user_note: "answers test note", skip_ai: true })).select("id").single();
  if (item.error) throw new Error(`note: ${item.error.message}`);
  const pending = await admin.from("items").update({ skip_ai: false, status: "pending" }).eq("id", item.data.id);
  if (pending.error) throw new Error(`pending: ${pending.error.message}`);
  const lockToken = randomUUID();
  const now = new Date().toISOString();
  const job = await admin
    .from("jobs")
    .insert({
      user_id: user.id,
      item_id: item.data.id,
      kind: "enrich",
      status: "running",
      attempts: options.attempts ?? 1,
      max_attempts: 5,
      locked_at: now,
      claimed_at: now,
      lock_token: lockToken,
      config_answers: options.configAnswers ?? 0,
      run_after: options.runAfter ?? now,
    })
    .select("id")
    .single();
  if (job.error) throw new Error(`job: ${job.error.message}`);
  return { jobId: job.data.id, itemId: item.data.id, userId: user.id, lockToken };
}

/** Hand a job that was given back to a worker again, as a claim would, under a new token. */
async function claimAgain(job: Running): Promise<Running> {
  const lockToken = randomUUID();
  await sql`update public.jobs set status = 'running', attempts = attempts + 1, locked_at = now(), claimed_at = now(), lock_token = ${lockToken}
             where id = ${job.jobId} and user_id = ${job.userId} and status = 'queued'`;
  return { ...job, lockToken };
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

/** release_job counting a wrong-setting answer, as the worker calls it. */
async function count(job: Running, overrides: Record<string, unknown> = {}) {
  const { data, error } = await admin.rpc("release_job", releaseArgs(job, { p_count_config_answer: true, ...overrides }));
  if (error) throw new Error(`release_job: ${error.code} ${error.message}`);
  return data as string;
}

type Tx = postgres.TransactionSql;

/**
 * Run inside one transaction that is rolled back, holding the claim lock,
 * with every other account's due job set aside inside it: claims see only
 * these two accounts, and nothing is claimed for real (as in fairness.test.ts).
 */
async function rolledBack(run: (tx: Tx) => Promise<void>) {
  await sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;
  try {
    await sql
      .begin(async (tx) => {
        await tx`update public.jobs set run_after = now() + interval '1 year'
                  where status = 'queued' and run_after <= now() and user_id not in (${a.id}, ${b.id})`;
        await run(tx);
        throw new Error("rollback");
      })
      .catch((error: Error) => {
        if (error.message !== "rollback") throw error;
      });
  } finally {
    await sql`select pg_advisory_unlock(hashtext('tuckaway.claim_jobs'))`;
  }
}

/** A note of `user`'s whose job became due `secondsAgo` seconds ago (negative: not due yet). */
async function txNote(tx: Tx, user: TestUser, secondsAgo: number): Promise<string> {
  // Only claimed, never opened: a value of the sealed shape is enough.
  const [item] = await tx`insert into public.items (user_id, kind, user_note_sealed) values (${user.id}, 'note', ${SEALED_SHAPE}) returning id`;
  const [job] = await tx`update public.jobs set run_after = now() - make_interval(secs => ${secondsAgo}) where item_id = ${item.id} returning id`;
  return job.id;
}

/** One claim of the notes of these two accounts, leaving out `skip`. */
async function txClaim(tx: Tx, options: { limit?: number; perUser?: number; skip?: string[] } = {}): Promise<string[]> {
  const skip = `{${(options.skip ?? []).join(",")}}`;
  const rows = await tx`select job_id from public.claim_jobs(${options.limit ?? 10}, 1000000, ${options.perUser ?? 10}, 300, array['note'], ${skip}::uuid[])`;
  return rows.map((row) => row.job_id as string);
}

/** A visibility timeout no lock in the database is older than, so a claim requeues no other run's job. */
const NO_EXPIRY = 10 * 365 * 24 * 60 * 60;

// ---------------------------------------------------------------------------

describe("release_job counting a wrong-setting answer", () => {
  it("adds one and gives the job back with its attempt, keeping its place in line; the item stays pending", async () => {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const job = await runningNote(a, { runAfter: hourAgo });
    expect(await count(job)).toBe("released");
    expect(await getJob(job.jobId)).toMatchObject({ status: "queued", attempts: 0, config_answers: 1, last_error: "ai_config", lock_token: null, locked_at: null });
    expect(Date.parse((await getJob(job.jobId)).run_after)).toBe(Date.parse(hourAgo));
    expect(await itemStatus(job.itemId)).toBe("pending");
  });

  it("fails the job and its item at the fifth count, with ai_config_repeated, and not before", async () => {
    // Due only next year, which each count keeps, so no other worker can take it between counts.
    let job = await runningNote(a, { runAfter: new Date(Date.now() + 365 * 24 * 3_600_000).toISOString() });
    for (let answer = 1; answer <= 4; answer++) {
      expect(await count(job)).toBe("released");
      expect(await getJob(job.jobId)).toMatchObject({ status: "queued", config_answers: answer, attempts: 0 });
      expect(await itemStatus(job.itemId)).toBe("pending");
      job = await claimAgain(job);
    }
    expect(await count(job)).toBe("failed");
    expect(await getJob(job.jobId)).toMatchObject({ status: "failed", config_answers: 5, last_error: "ai_config_repeated", attempts: 1, lock_token: null, locked_at: null });
    expect(await itemStatus(job.itemId)).toBe("failed");
    // The lock is gone: a sixth call writes nothing.
    expect(await count(job)).toBe("stale");
  });

  it("adds the tokens spent, a settings probe's among them, to the job's own user", async () => {
    const before = await usageTotal(a);
    const job = await runningNote(a);
    await count(job, { p_ai_input_tokens: 31, p_ai_output_tokens: 7 });
    const after = await usageTotal(a);
    expect({ input: after.input - before.input, output: after.output - before.output }).toEqual({ input: 31, output: 7 });
  });

  it("is refused unless it is a give-back with no wait, and then writes nothing", async () => {
    const job = await runningNote(a);
    const before = await snapshot(a);
    for (const wrong of [
      { p_count_config_answer: null },
      { p_count_config_answer: true, p_give_back_attempt: false },
      { p_count_config_answer: true, p_next_utc_day: true },
      { p_count_config_answer: true, p_not_before_seconds: 60 },
      { p_count_config_answer: true, p_not_before_seconds: -5 },
      { p_count_config_answer: true, p_not_before_seconds: null },
    ]) {
      const { error } = await admin.rpc("release_job", releaseArgs(job, { ...wrong, p_ai_input_tokens: 9 }));
      expect(error?.code, JSON.stringify(wrong)).toBe("22023");
    }
    expect(await snapshot(a)).toBe(before);
    // The same job, asked properly, is counted.
    expect(await count(job)).toBe("released");
    expect((await getJob(job.jobId)).config_answers).toBe(1);
  });

  it("counts nothing for an item that is \"don't analyze\" by now: that comes first", async () => {
    const job = await runningNote(a, { configAnswers: 4 });
    const marked = await admin.from("items").update({ skip_ai: true }).eq("id", job.itemId);
    expect(marked.error).toBeNull();
    expect(await count(job)).toBe("not_analyzed");
    expect(await getJob(job.jobId)).toMatchObject({ status: "done", last_error: "not_analyzed", config_answers: 4 });
    expect(await itemStatus(job.itemId)).toBe("ready");
  });
});

describe("release_job and the place in line", () => {
  it("keeps run_after for a give-back with no wait, and sets it as before for one with a wait, to the next day, or for a busy provider", async () => {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const kept = await runningNote(a, { runAfter: hourAgo });
    expect(await count(kept, { p_count_config_answer: false })).toBe("released");
    expect(Date.parse((await getJob(kept.jobId)).run_after)).toBe(Date.parse(hourAgo));

    const waited = await runningNote(a, { runAfter: hourAgo });
    await count(waited, { p_count_config_answer: false, p_not_before_seconds: 120 });
    expect(Date.parse((await getJob(waited.jobId)).run_after) - Date.now()).toBeGreaterThan(110_000);

    const nextDay = await runningNote(a, { runAfter: hourAgo });
    await count(nextDay, { p_count_config_answer: false, p_error_code: "ai_ceiling_user", p_next_utc_day: true });
    expect(Date.parse((await getJob(nextDay.jobId)).run_after)).toBeGreaterThan(Date.now());

    const busy = await runningNote(a, { runAfter: hourAgo });
    expect(await count(busy, { p_count_config_answer: false, p_error_code: "ai_busy", p_give_back_attempt: false, p_not_before_seconds: 600 })).toBe("retry");
    expect(await getJob(busy.jobId)).toMatchObject({ status: "queued", attempts: 1, config_answers: 0, last_error: "ai_busy" });
    expect(Date.parse((await getJob(busy.jobId)).run_after) - Date.now()).toBeGreaterThan(590_000);
  });
});

describe("cross-account (threat 129)", () => {
  it("a count naming the other account, or with a wrong or old token, is stale, and neither account's rows change", async () => {
    const alices = await runningNote(a);
    const bobs = await runningNote(b);
    const [beforeA, beforeB] = [await snapshot(a), await snapshot(b)];

    expect(await count({ ...alices, userId: b.id }, { p_ai_input_tokens: 77 })).toBe("stale");
    expect(await count({ ...bobs, userId: a.id }, { p_ai_input_tokens: 77 })).toBe("stale");
    expect(await count({ ...bobs, userId: a.id, lockToken: alices.lockToken }, { p_ai_input_tokens: 77 })).toBe("stale");
    expect(await count({ ...alices, lockToken: bobs.lockToken }, { p_ai_input_tokens: 77 })).toBe("stale");
    expect(await count({ ...alices, lockToken: randomUUID() }, { p_ai_input_tokens: 77 })).toBe("stale");
    expect(await count(alices, { p_lock_token: null, p_ai_input_tokens: 77 })).toBe("stale");
    expect(await snapshot(a)).toBe(beforeA);
    expect(await snapshot(b)).toBe(beforeB);

    // The right owner and token count once; the same token again is old.
    expect(await count(alices)).toBe("released");
    const afterA = await snapshot(a);
    expect(await count(alices, { p_ai_input_tokens: 77 })).toBe("stale");
    expect(await snapshot(a)).toBe(afterA);
    expect(await snapshot(b)).toBe(beforeB);
    expect((await getJob(alices.jobId)).config_answers).toBe(1);
    expect((await getJob(bobs.jobId)).config_answers).toBe(0);
  });

  it("at A's fifth count only A's item fails; B's job and item, at their fourth, are untouched", async () => {
    const alices = await runningNote(a, { configAnswers: 4 });
    const bobs = await runningNote(b, { configAnswers: 4 });
    const beforeB = await snapshot(b);
    expect(await count(alices)).toBe("failed");
    expect(await itemStatus(alices.itemId)).toBe("failed");
    expect(await snapshot(b)).toBe(beforeB);
    expect(await getJob(bobs.jobId)).toMatchObject({ status: "running", config_answers: 4, lock_token: bobs.lockToken });
    expect(await itemStatus(bobs.itemId)).toBe("pending");
  });

  it("Try again: B's retry of A's failed item is not_found and changes nothing; A's queues a new job that starts at 0", async () => {
    const alices = await runningNote(a, { configAnswers: 4 });
    expect(await count(alices)).toBe("failed");
    const beforeA = await snapshot(a);
    expect((await b.client.rpc("retry_item", { p_item_id: alices.itemId })).data).toBe("not_found");
    expect(await snapshot(a)).toBe(beforeA);

    // Held, so the job the retry queues is parked before anyone can claim it.
    await sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;
    try {
      expect((await a.client.rpc("retry_item", { p_item_id: alices.itemId })).data).toBe("queued");
    } finally {
      await sql`update public.jobs set run_after = now() + interval '1 year' where user_id = ${a.id} and status = 'queued'`;
      await sql`select pg_advisory_unlock(hashtext('tuckaway.claim_jobs'))`;
    }
    const jobs = await sql`select status, config_answers, attempts, max_attempts, last_error from public.jobs where item_id = ${alices.itemId} order by created_at, id`;
    expect(jobs.map((row) => ({ ...row }))).toEqual([
      { status: "failed", config_answers: 5, attempts: 1, max_attempts: 5, last_error: "ai_config_repeated" },
      { status: "queued", config_answers: 0, attempts: 0, max_attempts: 3, last_error: null },
    ]);
    expect(await itemStatus(alices.itemId)).toBe("pending");
  });

  it("B's job named in a claim's skip list is only left out of that claim: nothing is written to it, and the next claim takes it", async () => {
    await rolledBack(async (tx) => {
      const alices = await txNote(tx, a, 60);
      const bobs = await txNote(tx, b, 120);
      const [before] = await tx`select * from public.jobs where id = ${bobs}`;
      expect(await txClaim(tx, { skip: [bobs] })).toEqual([alices]);
      const [after] = await tx`select * from public.jobs where id = ${bobs}`;
      expect({ ...after }).toEqual({ ...before });
      expect(await txClaim(tx)).toEqual([bobs]);
    });
  });
});

describe("claim_jobs and the skip list", () => {
  it("a skipped job takes no place: the account's next job moves up, also under the per-account cap", async () => {
    await rolledBack(async (tx) => {
      const oldest = await txNote(tx, a, 30);
      const next = await txNote(tx, a, 20);
      await txNote(tx, a, 10);
      // One job per account at a time: without the list, the oldest.
      // With it, the next one, which is now first in the account's queue.
      expect(await txClaim(tx, { limit: 1, perUser: 1, skip: [oldest] })).toEqual([next]);
    });
    await rolledBack(async (tx) => {
      const oldest = await txNote(tx, a, 30);
      await txNote(tx, a, 20);
      expect(await txClaim(tx, { limit: 1, perUser: 1 })).toEqual([oldest]);
    });
  });

  it("skipping a job that is not due changes nothing, and cannot make the claim take it", async () => {
    await rolledBack(async (tx) => {
      const later = await txNote(tx, a, -3600);
      const due = await txNote(tx, a, 60);
      const [before] = await tx`select * from public.jobs where id = ${later}`;
      expect(await txClaim(tx, { skip: [later] })).toEqual([due]);
      const [after] = await tx`select * from public.jobs where id = ${later}`;
      expect({ ...after }).toEqual({ ...before });
    });
  });

  it("refuses a null list, a null id, more than 100 ids or a list of more than one dimension, and takes up to 100", async () => {
    const claimWith = (ids: unknown) => admin.rpc("claim_jobs", { p_limit: 0, p_global_max: 0, p_per_user_max: 0, p_visibility_seconds: NO_EXPIRY, p_item_kinds: ["note"], p_skip_job_ids: ids });
    // A nested list reaches the function as a two-dimensional array (USE-67).
    const twoDimensions = [[randomUUID()], [randomUUID()]];
    for (const ids of [null, [null], [randomUUID(), null], Array.from({ length: 101 }, () => randomUUID()), twoDimensions, [[randomUUID()]]]) {
      expect((await claimWith(ids)).error?.code).toBe("22023");
    }
    for (const ids of [[], Array.from({ length: 100 }, () => randomUUID())]) {
      const { data, error } = await claimWith(ids);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    }
  });

  it("works as before when called with five arguments", async () => {
    await rolledBack(async (tx) => {
      const only = await txNote(tx, a, 60);
      const rows = await tx`select job_id from public.claim_jobs(10, 1000000, 10, 300, array['note'])`;
      expect(rows.map((row) => row.job_id)).toEqual([only]);
    });
  });
});

describe("grants", () => {
  it("signed-in users and visitors cannot run the new release_job or claim_jobs, even with a real job and token, and nothing changes", async () => {
    for (const fn of ["public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint, boolean, boolean)", "public.claim_jobs(integer, integer, integer, integer, text[], uuid[], uuid[], uuid[])"]) {
      const [row] = await sql`select has_function_privilege('authenticated', ${fn}, 'execute') as authenticated, has_function_privilege('anon', ${fn}, 'execute') as anon, has_function_privilege('service_role', ${fn}, 'execute') as service_role`;
      expect({ fn, ...row }).toEqual({ fn, authenticated: false, anon: false, service_role: true });
    }
    const job = await runningNote(a, { configAnswers: 4 });
    const before = await snapshot(a);
    for (const client of [a.client, b.client, anon]) {
      expect((await client.rpc("release_job", releaseArgs(job, { p_count_config_answer: true }))).error?.code).toBe("42501");
      expect((await client.rpc("claim_jobs", { p_limit: 1, p_global_max: 1, p_per_user_max: 1, p_visibility_seconds: NO_EXPIRY, p_item_kinds: ["note"], p_skip_job_ids: [] })).error?.code).toBe("42501");
    }
    expect(await snapshot(a)).toBe(before);
  });

  it("signed-in users still cannot read jobs, the count included", async () => {
    await runningNote(a);
    const { data, error } = await a.client.from("jobs").select("id, config_answers");
    expect(error?.code).toBe("42501");
    expect(data).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The whole worker against the real functions
// ---------------------------------------------------------------------------

/** A stand-in whose answer depends on what it is sent. A probe reports 7 and 3 tokens, a saved note 11 and 5. */
function problemAi() {
  const sent: string[] = [];
  const ai: AiAdapter = {
    async describe(input: DescribeInput, options) {
      const text = input.kind === "text" ? input.text : "an image";
      sent.push(text === PROBE_NOTE ? "probe" : text);
      if (text.startsWith("problem")) throw new AiCallError({ kind: "config", setting: "model" });
      const [inputTokens, outputTokens] = text === PROBE_NOTE ? [7, 3] : [11, 5];
      options?.onUsage?.({ inputTokens, outputTokens, embeddingTokens: 0 });
      return { status: "ok", model: "test/describe", inputTokens, outputTokens, description: { title: "A title", summary: "S", itemType: "note", tags: [], extractedText: "" } };
    },
    async embed() {
      return null;
    },
  };
  return { ai, sent };
}

function runOnce(ai: AiAdapter, lines: string[] = []) {
  return runWorker(
    { queue: createQueue(admin), createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger((line) => lines.push(line)), enrichers: NOTES_ONLY },
    { runConcurrency: 1 },
  );
}

describe("the worker with the real queue functions", () => {
  it("counts a problem item once per run, fails it at its fifth run while every other item is described, and Try again queues it again", async () => {
    const problem = await addNote(a, "problem note: made up for this test");
    const { ai, sent } = problemAi();
    for (let attempt = 1; attempt <= 5; attempt++) {
      const other = await addNote(a, `an ordinary note for run ${attempt}`);
      const before = await usageTotal(a);
      const lines: string[] = [];
      const firstSent = sent.length;
      expect((await runOnce(ai, lines)).status).toBe("ok");

      expect(await itemStatus(other.itemId)).toBe("ready");
      const row = await getJob(problem.jobId);
      if (attempt < 5) {
        expect(row).toMatchObject({ status: "queued", config_answers: attempt, attempts: 0, last_error: "ai_config" });
        expect(await itemStatus(problem.itemId)).toBe("pending");
      }
      // The oldest job comes first in every run, keeping its place.
      expect(sent[firstSent]).toBe("problem note: made up for this test");
      // A probe only when the run had no answer yet: the first job of every run is the problem item.
      expect(sent.slice(firstSent).filter((what) => what === "probe")).toEqual(["probe"]);
      // Its tokens are written for the account whose job sent it, with the note's.
      const after = await usageTotal(a);
      expect({ input: after.input - before.input, output: after.output - before.output }).toEqual({ input: 7 + 11, output: 3 + 5 });
      expect(lines.some((line) => line.includes('"counted":true'))).toBe(true);
    }
    expect(await getJob(problem.jobId)).toMatchObject({ status: "failed", config_answers: 5, last_error: "ai_config_repeated" });
    expect(await itemStatus(problem.itemId)).toBe("failed");

    // A sixth run leaves the failed item alone.
    const firstSent = sent.length;
    await addNote(a, "an ordinary note for run 6");
    await runOnce(ai);
    expect(sent.slice(firstSent)).toEqual(["an ordinary note for run 6"]);

    await sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;
    try {
      expect((await a.client.rpc("retry_item", { p_item_id: problem.itemId })).data).toBe("queued");
    } finally {
      await sql`update public.jobs set run_after = now() + interval '1 year' where user_id = ${a.id} and status = 'queued'`;
      await sql`select pg_advisory_unlock(hashtext('tuckaway.claim_jobs'))`;
    }
    const [fresh] = await sql`select config_answers, status from public.jobs where item_id = ${problem.itemId} and status = 'queued'`;
    expect({ ...fresh }).toEqual({ config_answers: 0, status: "queued" });
  });

  function fakeAi(failures: FakeFailure[]) {
    const meter = createFakeMeter();
    const adapter = createAiAdapter({ describe: { model: createFakeLanguageModel({ failures, meter }), id: "fake/describe-v1" }, embed: null });
    const ai: AiAdapter = { describe: (input, call) => adapter.describe(input, { ...call, maxRetries: 0 }), embed: adapter.embed };
    return { ai, meter };
  }

  it("a really wrong key, eight runs in a row: every item waits with no attempt used and nothing counted, and the refused probes cost nothing", async () => {
    const notes = [await addNote(a, "first waiting note"), await addNote(a, "second waiting note")];
    const before = await usageTotal(a);
    const { ai, meter } = fakeAi(Array(100).fill("key"));
    for (let attempt = 0; attempt < 8; attempt++) expect((await runOnce(ai)).status).toBe("ai_config");
    // One saved item and the two probes in each run.
    expect(meter.failed).toHaveLength(24);
    for (const note of notes) {
      expect(await getJob(note.jobId)).toMatchObject({ status: "queued", attempts: 0, config_answers: 0 });
      expect(await itemStatus(note.itemId)).toBe("pending");
    }
    expect(await usageTotal(a)).toEqual(before);
  });

  it("a busy provider: the attempt is used and nothing is counted", async () => {
    const note = await addNote(a, "a note that meets a busy provider");
    const { ai } = fakeAi(["rate_limit"]);
    expect((await runOnce(ai)).status).toBe("ai_busy");
    expect(await getJob(note.jobId)).toMatchObject({ status: "queued", attempts: 1, config_answers: 0, last_error: "ai_busy" });
    await parkQueuedJobs(a);
  });
});
