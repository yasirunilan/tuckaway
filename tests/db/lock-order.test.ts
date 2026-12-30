import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem, waiterOf, type TestUser } from "./helpers";
import { completeArgs as resultArgs, completeIn, SEALED_SHAPE } from "./queue-helpers";

// USE-30: the queue functions and the owner's delete never deadlock.
//
// Every writer of a job takes the item, then the job: complete_enrich_job,
// fail_job, release_job, retry_item, analyze_item (USE-61), and delete_item (USE-45), which locks
// the item and reaches its jobs through the foreign key. claim_jobs used to take an expired job, then
// its item, and QA saw Postgres abort one side with 40P01 in about a third of
// rounds. Now a claim waits for no row at all: it takes expired jobs' items
// and jobs with SKIP LOCKED and leaves a busy one for the next claim.
//
// The local stack is shared with other test runs, whose workers claim any due
// job. Every claim here runs on `sql`'s one connection while that connection
// holds the claim lock (`heldQueue`), so no other claim runs in between, and
// whatever a round leaves queued is parked before the lock is let go. Our
// jobs are locked at the start of 2000 and a claim here is given a timeout
// that reaches back only to the start of 2001, so it takes no other run's
// expired job. It is given no room (limit 0), so it hands out nothing.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
// A second connection that holds row locks open while a claim runs.
const other = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const RACES = 50;
const LOCKED_AT = new Date(Date.UTC(2000, 0, 1)).toISOString();
const visibility = () => Math.floor((Date.now() - Date.UTC(2001, 0, 1)) / 1000);

let a: TestUser;

beforeAll(async () => {
  a = await createUserWithData("lock-order-alice");
  await parkQueuedJobs(a);
});

// One account does here within seconds what nobody does in a day, so each case
// starts with nothing counted (USE-398).
beforeEach(async () => {
  await sql`select setval(c.oid::regclass, 1, false) from pg_class c where c.relnamespace = 'private'::regnamespace and c.relkind = 'S' and c.relname like 'write\\_pace\\_%'`;
});

afterAll(async () => {
  await deleteUser(a);
  await Promise.all([sql.end(), other.end()]);
});

type Outcomes = Record<string, number>;
const tally = (outcomes: Outcomes, key: string) => void (outcomes[key] = (outcomes[key] ?? 0) + 1);

/** Run with `claim_jobs` held off for every other session, then park what the run left queued for our user. */
async function heldQueue<T>(run: () => Promise<T>): Promise<T> {
  await sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;
  try {
    return await run();
  } finally {
    if (a) await sql`update public.jobs set run_after = now() + interval '1 year' where user_id = ${a.id} and status = 'queued'`;
    await sql`select pg_advisory_unlock(hashtext('tuckaway.claim_jobs'))`;
  }
}

/** The expired-lock step of a claim, with no room to hand anything out. Never throws, so a deadlock is seen. */
function reclaim(lockTimeout?: string): Promise<string> {
  return sql
    .begin(async (tx) => {
      if (lockTimeout) await tx`select set_config('lock_timeout', ${lockTimeout}, true)`;
      const [row] = await tx`select count(*)::int as n from public.claim_jobs(0, 0, 0, ${visibility()}, array['link', 'image', 'note'])`;
      return `claimed:${row.n}`;
    })
    .catch((error: { code?: string }) => `error:${error.code}`);
}

type Running = { itemId: string; jobId: string; lockToken: string };

/** A pending note whose job a worker that died in 2000 still holds. Nothing else can claim it. */
async function expiredItem(maxAttempts: number, configAnswers = 0): Promise<Running> {
  // "Don't analyze" at insert queues no job; it is switched back off at once.
  const item = await admin.from("items").insert(await sealedItem({ user_id: a.id, kind: "note", user_note: "lock order note", skip_ai: true })).select("id").single();
  if (item.error) throw new Error(`item: ${item.error.message}`);
  const pending = await admin.from("items").update({ skip_ai: false, status: "pending" }).eq("id", item.data.id).eq("user_id", a.id);
  if (pending.error) throw new Error(`pending: ${pending.error.message}`);
  const lockToken = randomUUID();
  const job = await admin
    .from("jobs")
    .insert({ user_id: a.id, item_id: item.data.id, kind: "enrich", status: "running", attempts: 1, max_attempts: maxAttempts, locked_at: LOCKED_AT, claimed_at: LOCKED_AT, lock_token: lockToken, config_answers: configAnswers })
    .select("id")
    .single();
  if (job.error) throw new Error(`job: ${job.error.message}`);
  return { itemId: item.data.id, jobId: job.data.id, lockToken };
}

type State = { item: string | null; jobs: { status: string; lock_token: string | null }[]; content: number };

async function stateOf(running: Running): Promise<State> {
  const [item] = await sql`select status from public.items where id = ${running.itemId}`;
  const jobs = await sql`select status, lock_token from public.jobs where item_id = ${running.itemId} order by created_at, id`;
  const [content] = await sql`select count(*)::int as n from public.item_content where item_id = ${running.itemId}`;
  return { item: item?.status ?? null, jobs: jobs.map((job) => ({ status: job.status, lock_token: job.lock_token })), content: content.n };
}

async function removeItem(itemId: string) {
  await sql`delete from public.items where id = ${itemId} and user_id = ${a.id}`;
}

/**
 * Open a transaction on the other connection, run `lock` in it, and keep it
 * open until `commit` is called. Resolves once `lock` has run, with the
 * transaction's process id.
 */
async function holdOpen<T>(lock: (tx: postgres.TransactionSql) => Promise<T>) {
  let commit!: () => void;
  const gate = new Promise<void>((resolve) => (commit = resolve));
  let held!: (value: T) => void;
  const ready = new Promise<T>((resolve) => (held = resolve));
  let pid = 0;
  const done = other.begin(async (tx) => {
    [{ pid }] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
    const value = await lock(tx);
    held(value);
    await gate;
    return value;
  });
  const value = await ready;
  return {
    value,
    pid,
    commit: async () => {
      commit();
      return done;
    },
  };
}

/** Call and keep the error code instead of throwing. */
async function rpcOutcome(call: PromiseLike<{ data: unknown; error: { code?: string } | null }>): Promise<string> {
  const { data, error } = await call;
  return error ? `error:${error.code}` : String(data);
}

/** A description of the running job's note, with no vector. */
const completeArgs = (running: Running, change: Record<string, unknown> = {}) =>
  resultArgs({ job_id: running.jobId, user_id: a.id, lock_token: running.lockToken }, { p_embedding: null, p_embedding_model: null, p_ai_input_tokens: 1, p_ai_output_tokens: 1, p_embedding_tokens: 0, ...change });

const failArgs = (running: Running, retryable: boolean) => ({
  p_job_id: running.jobId,
  p_user_id: a.id,
  p_lock_token: running.lockToken,
  p_error_code: "ai_error",
  p_retryable: retryable,
  p_ai_input_tokens: 0,
  p_ai_output_tokens: 0,
  p_embedding_tokens: 0,
});

const releaseArgs = (running: Running, giveBack: boolean, count = false) => ({
  p_job_id: running.jobId,
  p_user_id: a.id,
  p_lock_token: running.lockToken,
  p_error_code: "ai_config",
  p_give_back_attempt: giveBack,
  p_not_before_seconds: 0,
  p_ai_input_tokens: 0,
  p_ai_output_tokens: 0,
  p_embedding_tokens: 0,
  p_next_utc_day: false,
  p_count_config_answer: count,
});

// ---------------------------------------------------------------------------

describe("a claim never waits for a row lock", () => {
  // With a lock timeout of 1 second, a claim that waited for the held row
  // would end in 55P03. The old claim did, for a job out of attempts, whose
  // item it went on to fail.
  const KINDS = [
    ["with attempts left", 5, "queued"],
    ["out of attempts", 1, "failed"],
  ] as const;

  it.each(KINDS)("leaves an expired job %s alone while another transaction holds its item", async (_name, maxAttempts, after) => {
    const running = await expiredItem(maxAttempts);
    await heldQueue(async () => {
      const blocker = await holdOpen((tx) => tx`select id from public.items where id = ${running.itemId} for update`);
      expect(await reclaim("1s")).toBe("claimed:0");
      expect((await stateOf(running)).jobs).toEqual([{ status: "running", lock_token: running.lockToken }]);
      await blocker.commit();
      // The next claim, with the item free, takes it.
      expect(await reclaim("1s")).toBe("claimed:0");
    });
    expect((await stateOf(running)).jobs).toEqual([{ status: after, lock_token: null }]);
    await removeItem(running.itemId);
  });

  it.each(KINDS)("leaves an expired job %s alone while another transaction holds the job row", async (_name, maxAttempts, after) => {
    const running = await expiredItem(maxAttempts);
    await heldQueue(async () => {
      const blocker = await holdOpen((tx) => tx`select id from public.jobs where id = ${running.jobId} for update`);
      expect(await reclaim("1s")).toBe("claimed:0");
      expect((await stateOf(running)).jobs).toEqual([{ status: "running", lock_token: running.lockToken }]);
      // The claim took the item and let it go when it ended: it is free now.
      const free = await sql.begin((tx) => tx`select id from public.items where id = ${running.itemId} for update nowait`);
      expect(free).toHaveLength(1);
      await blocker.commit();
      expect(await reclaim("1s")).toBe("claimed:0");
    });
    expect((await stateOf(running)).jobs).toEqual([{ status: after, lock_token: null }]);
    await removeItem(running.itemId);
  });

  it("leaves an expired job alone while its worker is storing the result, and the result is stored", async () => {
    const running = await expiredItem(5);
    const stored = await heldQueue(async () => {
      // The worker came back just in time: complete_enrich_job has run and not yet committed.
      const worker = await holdOpen((tx) => completeIn(tx, completeArgs(running)));
      expect(await reclaim("1s")).toBe("claimed:0");
      return worker.commit();
    });
    expect(stored).toBe("done");
    expect(await stateOf(running)).toEqual({ item: "ready", jobs: [{ status: "done", lock_token: null }], content: 1 });
    await removeItem(running.itemId);
  });
});

// ---------------------------------------------------------------------------

type Op = { name: string; maxAttempts: number; configAnswers?: number; call: (running: Running) => Promise<string>; results: string[] };

// Each worker call, with the job either out of attempts (the claim fails it)
// or with attempts left (the claim puts it back). The results each call may
// give: its own, or "the lock is no longer mine".
const OPS: Op[] = [1, 5].flatMap((maxAttempts) => [
  { name: `complete_enrich_job (max ${maxAttempts})`, maxAttempts, call: (r: Running) => rpcOutcome(admin.rpc("complete_enrich_job", completeArgs(r))), results: ["done", "stale"] },
  { name: `final fail_job (max ${maxAttempts})`, maxAttempts, call: (r: Running) => rpcOutcome(admin.rpc("fail_job", failArgs(r, false))), results: ["failed", "stale"] },
  { name: `retryable fail_job (max ${maxAttempts})`, maxAttempts, call: (r: Running) => rpcOutcome(admin.rpc("fail_job", failArgs(r, true))), results: ["retry", "failed", "stale"] },
  { name: `release_job giving the attempt back (max ${maxAttempts})`, maxAttempts, call: (r: Running) => rpcOutcome(admin.rpc("release_job", releaseArgs(r, true))), results: ["released", "stale"] },
  { name: `release_job keeping the attempt (max ${maxAttempts})`, maxAttempts, call: (r: Running) => rpcOutcome(admin.rpc("release_job", releaseArgs(r, false))), results: ["retry", "failed", "stale"] },
  // USE-52: a count below the limit gives the job back; the fifth fails the job and its item.
  { name: `release_job counting a wrong-setting answer (max ${maxAttempts})`, maxAttempts, call: (r: Running) => rpcOutcome(admin.rpc("release_job", releaseArgs(r, true, true))), results: ["released", "stale"] },
  { name: `release_job counting the fifth wrong-setting answer (max ${maxAttempts})`, maxAttempts, configAnswers: 4, call: (r: Running) => rpcOutcome(admin.rpc("release_job", releaseArgs(r, true, true))), results: ["failed", "stale"] },
]);

/** The owner deletes the item through their own session, as the app does: with delete_item (USE-45). */
const ownerDelete = (itemId: string) =>
  a.client.rpc("delete_item", { p_item_id: itemId }).then(({ data, error }) => (error ? `error:${error.code}` : data === "deleted" ? "deleted:1" : `answer:${String(data)}`));

describe("the owner's delete and a worker storing its result, one held open", () => {
  /** delete_item as the owner's session runs it, on the other connection, kept open until `commit`. */
  const heldDelete = (itemId: string) =>
    holdOpen(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: a.id, role: "authenticated" })}, true)`;
      const [row] = await tx`select public.delete_item(${itemId}) as answer`;
      return row.answer as string;
    });

  it("a delete that waits for complete_enrich_job removes what it stored", async () => {
    const running = await expiredItem(5);
    const result = await heldQueue(async () => {
      const worker = await holdOpen((tx) => completeIn(tx, completeArgs(running, { p_embedding: [0.1, 0.2, 0.3], p_embedding_model: "fake/embed" })));
      try {
        const deleting = Promise.resolve(ownerDelete(running.itemId));
        // The delete is waiting on the item now.
        await waiterOf(sql, worker.pid, deleting, "authenticator");
        return { stored: await worker.commit(), deleted: await deleting };
      } finally {
        await worker.commit();
      }
    });
    expect(result).toEqual({ stored: "done", deleted: "deleted:1" });
    expect(await stateOf(running)).toEqual({ item: null, jobs: [], content: 0 });
    const [vectors] = await sql`select count(*)::int as n from public.item_embeddings where item_id = ${running.itemId}`;
    expect(vectors.n).toBe(0);
  });

  it("complete_enrich_job that waits for a delete stores nothing", async () => {
    const running = await expiredItem(5);
    const result = await heldQueue(async () => {
      const deleting = await heldDelete(running.itemId);
      try {
        const storing = rpcOutcome(admin.rpc("complete_enrich_job", completeArgs(running)));
        await waiterOf(sql, deleting.pid, storing, "authenticator");
        await deleting.commit();
        return { deleted: deleting.value, stored: await storing };
      } finally {
        await deleting.commit();
      }
    });
    expect(result).toEqual({ deleted: "deleted", stored: "stale" });
    expect(await stateOf(running)).toEqual({ item: null, jobs: [], content: 0 });
  });
});

// The consistent pairs of item and job a race can end in.
const PAIRS = ["ready/done", "pending/queued", "failed/failed"];

describe("races between a claim, the owner's delete and the worker", () => {
  // Half the rounds of each call have the job out of attempts, so the claim
  // takes the path that fails the item as well as the one that requeues.
  it.each(OPS)(`claim, the owner's delete and $name together, ${RACES / 2} times: no deadlock, nothing left`, async (op) => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < RACES / 2; round++) {
      const running = await expiredItem(op.maxAttempts, op.configAnswers);
      const [claimed, deleted, worker] = await heldQueue(() => Promise.all([reclaim(), ownerDelete(running.itemId), op.call(running)]));
      tally(outcomes, `${claimed}/${deleted}/${worker}`);
      expect(claimed).toBe("claimed:0");
      expect(deleted).toBe("deleted:1");
      expect(op.results).toContain(worker);
      // The delete always ends last or first; either way nothing of the item is left.
      expect(await stateOf(running)).toEqual({ item: null, jobs: [], content: 0 });
    }
    console.info(`[race] claim + delete + ${op.name}: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it.each(OPS)(`claim and $name together, ${RACES / 2} times: one consistent pair`, async (op) => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < RACES / 2; round++) {
      const running = await expiredItem(op.maxAttempts, op.configAnswers);
      const [claimed, worker] = await heldQueue(() => Promise.all([reclaim(), op.call(running)]));
      const state = await stateOf(running);
      const pair = `${state.item}/${state.jobs.map((job) => job.status).join(",")}`;
      tally(outcomes, `${claimed}/${worker} -> ${pair}`);
      expect(claimed).toBe("claimed:0");
      expect(op.results).toContain(worker);
      expect(PAIRS).toContain(pair);
      expect(state.jobs[0].lock_token).toBeNull();
      // A stored result is a ready item, and only a stored result is.
      expect(worker === "done").toBe(pair === "ready/done");
      expect(state.content).toBe(worker === "done" ? 1 : 0);
      await removeItem(running.itemId);
    }
    console.info(`[race] claim + ${op.name}: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`claim failing an expired job, the owner's delete and a retry together, ${RACES} times`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < RACES; round++) {
      // The day's retries start unused, so the account limit is not what answers.
      await sql`update public.usage set retries = 0 where user_id = ${a.id}`;
      const running = await expiredItem(1);
      const [claimed, deleted, retried] = await heldQueue(() =>
        Promise.all([reclaim(), ownerDelete(running.itemId), rpcOutcome(a.client.rpc("retry_item", { p_item_id: running.itemId }))]),
      );
      tally(outcomes, `${claimed}/${deleted}/${retried}`);
      expect(claimed).toBe("claimed:0");
      expect(deleted).toBe("deleted:1");
      // Before the claim failed it: pending. After: queued again. After the delete: gone.
      expect(["already_pending", "queued", "not_found"]).toContain(retried);
      expect(await stateOf(running)).toEqual({ item: null, jobs: [], content: 0 });
    }
    console.info(`[race] claim + delete + retry: ${JSON.stringify(outcomes)}`);
  }, 300_000);
});

// ---------------------------------------------------------------------------
// USE-58: finishing a clean-up takes the item, then its clean-up row, as every
// writer of a job takes the item, then the job. The owner's delete reaches the
// row through the cascade. A claim takes clean-up rows only, skipping any that
// are held. None of them may deadlock with any other writer of the item.

describe("finishing a clean-up against every other writer of the same image", () => {
  const CLEANUP_RACES = 25;
  type RunningImage = Running & { cleanupToken: string; path: string };

  /** A pending image whose AI job and clean-up are both running, each with a token of its own. */
  async function runningImage(): Promise<RunningImage> {
    const itemId = randomUUID();
    const path = `${a.id}/${itemId}.png`;
    // "Don't analyze" at insert queues no AI job; it is switched back off at once.
    const item = await admin.from("items").insert({ id: itemId, user_id: a.id, kind: "image", file_path: path, skip_ai: true });
    if (item.error) throw new Error(`image: ${item.error.message}`);
    await admin.from("items").update({ skip_ai: false, status: "pending" }).eq("id", itemId).eq("user_id", a.id);
    const lockToken = randomUUID();
    const now = new Date().toISOString();
    const job = await admin.from("jobs").insert({ user_id: a.id, item_id: itemId, kind: "enrich", status: "running", attempts: 1, max_attempts: 5, locked_at: now, claimed_at: now, lock_token: lockToken }).select("id").single();
    if (job.error) throw new Error(`job: ${job.error.message}`);
    const cleanupToken = randomUUID();
    await sql`update public.image_cleanups set status = 'running', attempts = 1, locked_at = now(), lock_token = ${cleanupToken} where item_id = ${itemId}`;
    return { itemId, jobId: job.data.id, lockToken, cleanupToken, path };
  }

  const finishCleanup = (image: RunningImage) =>
    rpcOutcome(admin.rpc("finish_image_cleanup", { p_item_id: image.itemId, p_user_id: a.id, p_lock_token: image.cleanupToken, p_file_path: image.path, p_error_code: null, p_retryable: false }));

  async function endOf(image: RunningImage) {
    const [item] = await sql`select status, skip_ai from public.items where id = ${image.itemId}`;
    const jobs = await sql`select status from public.jobs where item_id = ${image.itemId} order by created_at, id`;
    const [cleanup] = await sql`select status, lock_token from public.image_cleanups where item_id = ${image.itemId}`;
    return { item: item ? `${item.status}${item.skip_ai ? "/skip" : ""}` : null, jobs: jobs.map((job) => job.status).join(","), cleanup: cleanup ? `${cleanup.status}${cleanup.lock_token ? "/locked" : ""}` : null };
  }

  const OTHERS: { name: string; prepare?: (image: RunningImage) => Promise<void>; call: (image: RunningImage) => PromiseLike<string>; results: string[]; ends: string[] }[] = [
    { name: "the owner's delete", call: (image) => ownerDelete(image.itemId), results: ["deleted:1"], ends: ['{"item":null,"jobs":"","cleanup":null}'] },
    {
      name: "complete_enrich_job",
      call: (image) => rpcOutcome(admin.rpc("complete_enrich_job", completeArgs(image))),
      results: ["done"],
      ends: ['{"item":"ready","jobs":"done","cleanup":"done"}'],
    },
    { name: "a retryable fail_job", call: (image) => rpcOutcome(admin.rpc("fail_job", failArgs(image, true))), results: ["retry"], ends: ['{"item":"pending","jobs":"queued","cleanup":"done"}'] },
    {
      name: "turning \"Don't analyze new items\" on",
      call: () => a.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" }).then(({ error }) => (error ? `error:${error.code}` : "on")),
      results: ["on"],
      // The sweep leaves a running job to the worker.
      ends: ['{"item":"ready/skip","jobs":"running","cleanup":"done"}'],
    },
    {
      name: "a retry",
      // A failed image whose last job failed in a way that can pass.
      prepare: async (image) => {
        await sql`update public.jobs set status = 'failed', locked_at = null, lock_token = null, last_error = 'ai_error' where id = ${image.jobId}`;
        await sql`update public.items set status = 'failed' where id = ${image.itemId}`;
        await sql`update public.usage set retries = 0 where user_id = ${a.id}`;
      },
      call: (image) => rpcOutcome(a.client.rpc("retry_item", { p_item_id: image.itemId })),
      results: ["queued"],
      ends: ['{"item":"pending","jobs":"failed,queued","cleanup":"done"}'],
    },
  ];

  it.each(OTHERS)(`with $name, ${CLEANUP_RACES} times: no deadlock, and one consistent end`, async (other) => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < CLEANUP_RACES; round++) {
      await sql`delete from public.user_settings where user_id = ${a.id}`;
      const image = await runningImage();
      await other.prepare?.(image);
      const [finished, theirs] = await Promise.all([finishCleanup(image), other.call(image)]);
      const end = JSON.stringify(await endOf(image));
      tally(outcomes, `${finished}/${theirs} -> ${end}`);
      // Before the delete: done. After it: the item is gone, and so is the row.
      expect(other.name === "the owner's delete" ? ["done", "gone"] : ["done"]).toContain(finished);
      expect(other.results).toContain(theirs);
      expect(other.ends).toContain(end);
      await removeItem(image.itemId);
    }
    await sql`delete from public.user_settings where user_id = ${a.id}`;
    console.info(`[race] finish_image_cleanup + ${other.name}: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`a claim and the owner's delete, ${CLEANUP_RACES} times: no deadlock, nothing left`, async () => {
    const outcomes: Outcomes = {};
    // Only this test's row is due: the account's other clean-ups wait.
    await sql`update public.image_cleanups set run_after = now() + interval '1 year' where user_id = ${a.id} and status = 'queued'`;
    for (let round = 0; round < CLEANUP_RACES; round++) {
      const itemId = randomUUID();
      const item = await admin.from("items").insert({ id: itemId, user_id: a.id, kind: "image", file_path: `${a.id}/${itemId}.png`, skip_ai: true });
      if (item.error) throw new Error(`image: ${item.error.message}`);
      const [claimed, deleted] = await Promise.all([
        sql`select item_id from public.claim_image_cleanups(1, 300)`.then((rows) => `claimed:${rows.filter((row) => row.item_id === itemId).length}`).catch((error: { code?: string }) => `error:${error.code}`),
        ownerDelete(itemId),
      ]);
      tally(outcomes, `${claimed}/${deleted}`);
      expect(["claimed:0", "claimed:1"]).toContain(claimed);
      expect(deleted).toBe("deleted:1");
      expect((await sql`select count(*)::int as n from public.image_cleanups where item_id = ${itemId}`)[0].n).toBe(0);
    }
    console.info(`[race] claim_image_cleanups + delete: ${JSON.stringify(outcomes)}`);
  }, 300_000);
});

// ---------------------------------------------------------------------------
// USE-54: turning "Don't analyze new items" on takes the account's lock, then
// the owner's waiting items, their queued jobs and their batches. Saves and
// retries take the same lock, shared, before anything else; the worker's
// functions take no account lock. None of them may deadlock with the change.

describe("turning the setting on, against every other writer at once", () => {
  /** The owner turns the setting on through the database API, as any session could. */
  const turnOn = () =>
    a.client
      .from("user_settings")
      .upsert({ skip_ai_by_default: true }, { onConflict: "user_id" })
      .then(({ error }) => (error ? `error:${error.code}` : "on"));

  /** A failed note with one failed job that can pass, so a retry may queue it. */
  async function failedNote(): Promise<string> {
    const id = randomUUID();
    const inserted = await admin.from("items").insert(await sealedItem({ id, user_id: a.id, kind: "note", user_note: "lock order failed", skip_ai: true }));
    if (inserted.error) throw new Error(`failed note: ${inserted.error.message}`);
    const failed = await admin.from("items").update({ status: "failed", skip_ai: false }).eq("id", id).eq("user_id", a.id);
    if (failed.error) throw new Error(`failed note: ${failed.error.message}`);
    const job = await admin.from("jobs").insert({ user_id: a.id, item_id: id, kind: "enrich", status: "failed", attempts: 5, last_error: "ai_error" });
    if (job.error) throw new Error(`failed note: ${job.error.message}`);
    return id;
  }

  it.each(OPS)(`the change, $name, the owner's delete, a retry, an import save and a new batch together, ${RACES} times: no deadlock, nothing left waiting`, async (op) => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < RACES; round++) {
      await sql`delete from public.user_settings where user_id = ${a.id}`;
      // The day's new items too (USE-102): each round's set-up adds items with the service key, which counts them.
      await sql`update public.usage set retries = 0, captures = 0, imported = 0 where user_id = ${a.id}`;
      const running = await expiredItem(op.maxAttempts, op.configAnswers);
      const toDelete = await expiredItem(5);
      const failed = await failedNote();
      const batch = randomUUID();
      const created = await a.client.from("imports").insert({ id: batch, skip_ai: false });
      if (created.error) throw new Error(`import: ${created.error.message}`);
      const imageId = randomUUID();

      const newBatch = randomUUID();
      const [changed, worker, deleted, retried, imported, started] = await heldQueue(() =>
        Promise.all([
          turnOn(),
          op.call(running),
          ownerDelete(toDelete.itemId),
          rpcOutcome(a.client.rpc("retry_item", { p_item_id: failed })),
          a.client
            .from("items")
            .insert({ id: imageId, kind: "image", file_path: `${a.id}/${imageId}.png`, import_id: batch })
            .then(({ error }) => (error ? `error:${error.code}` : "saved")),
          // A new batch that leaves its choice to the setting.
          a.client
            .from("imports")
            .insert({ id: newBatch })
            .then(({ error }) => (error ? `error:${error.code}` : "started")),
        ]),
      );
      tally(outcomes, `${worker}/${retried}`);
      expect(changed).toBe("on");
      expect(deleted).toBe("deleted:1");
      expect(imported).toBe("saved");
      expect(started).toBe("started");
      // Before the change: turned by it. After: it read the setting on.
      expect((await sql`select skip_ai from public.imports where id = ${newBatch}`)[0].skip_ai).toBe(true);
      expect(worker).not.toMatch(/^error:/);
      // Before the change: queued, and then stopped by it. After: refused.
      expect(["queued", "setting_on"]).toContain(retried);
      // Whatever the order, nothing of the owner's waits to be read any more.
      const [left] = await sql`
        select (select count(*)::int from public.items where user_id = ${a.id} and status = 'pending') as pending,
               (select count(*)::int from public.jobs where user_id = ${a.id} and status = 'queued') as queued`;
      expect({ ...left }).toEqual({ pending: 0, queued: 0 });
      await sql`delete from public.items where user_id = ${a.id} and id = any (${[running.itemId, failed, imageId]}::uuid[])`;
      // The round's batches too (USE-395): an account has at most 100 that no item names.
      await sql`delete from public.imports where user_id = ${a.id} and id = any (${[batch, newBatch]}::uuid[])`;
    }
    console.info(`[race] setting change + ${op.name} + delete + retry + import: ${JSON.stringify(outcomes)}`);
  }, 300_000);
});

// ---------------------------------------------------------------------------
// USE-61: "Analyze this" takes the account's lock (shared), then the item,
// then the caller's usage row, as a retry does, and locks no existing job.
// None of the other writers of the same item may deadlock with it.

describe('"Analyze this" against every other writer of the same item', () => {
  const ANALYZE_RACES = RACES / 2;
  const analyze = (itemId: string) => rpcOutcome(a.client.rpc("analyze_item", { p_item_id: itemId }));

  /** A ready note the owner saved "don't analyze": no job at all. */
  async function markedNote(): Promise<string> {
    const item = await admin.from("items").insert(await sealedItem({ user_id: a.id, kind: "note", user_note: "lock order kept", skip_ai: true })).select("id, status").single();
    if (item.error) throw new Error(`marked note: ${item.error.message}`);
    expect(item.data.status).toBe("ready");
    return item.data.id;
  }

  /** A note whose job was running when the setting stopped it: ready, "don't analyze", the job still held by a worker that died in 2000. */
  async function stoppedWhileRunning(): Promise<Running> {
    const running = await expiredItem(5);
    await sql`update public.items set status = 'ready', skip_ai = true where id = ${running.itemId}`;
    return running;
  }

  async function endOf(itemId: string) {
    const [item] = await sql`select status, skip_ai from public.items where id = ${itemId}`;
    const jobs = await sql`select status from public.jobs where item_id = ${itemId} order by created_at, id`;
    return { item: item ? `${item.status}${item.skip_ai ? "/skip" : ""}` : null, jobs: jobs.map((job) => job.status).join(",") };
  }

  const reset = async () => {
    await sql`delete from public.user_settings where user_id = ${a.id}`;
    await sql`update public.usage set retries = 0 where user_id = ${a.id}`;
  };

  it(`with turning the setting on, ${ANALYZE_RACES} times: either stopped again or refused, nothing left waiting`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < ANALYZE_RACES; round++) {
      await reset();
      const itemId = await markedNote();
      const [analyzed, changed] = await heldQueue(() =>
        Promise.all([
          analyze(itemId),
          a.client
            .from("user_settings")
            .upsert({ skip_ai_by_default: true }, { onConflict: "user_id" })
            .then(({ error }) => (error ? `error:${error.code}` : "on")),
        ]),
      );
      const end = await endOf(itemId);
      tally(outcomes, `${analyzed}/${changed} -> ${JSON.stringify(end)}`);
      expect(changed).toBe("on");
      // Before the change: queued, then stopped by it. After: refused, and nothing written.
      expect(["queued", "setting_on"]).toContain(analyzed);
      expect(end).toEqual(analyzed === "queued" ? { item: "ready/skip", jobs: "done" } : { item: "ready/skip", jobs: "" });
      await removeItem(itemId);
    }
    await reset();
    console.info(`[race] analyze + setting change: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`with the owner's delete, ${ANALYZE_RACES} times: nothing left`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < ANALYZE_RACES; round++) {
      await reset();
      const itemId = await markedNote();
      const [analyzed, deleted] = await heldQueue(() => Promise.all([analyze(itemId), ownerDelete(itemId)]));
      tally(outcomes, `${analyzed}/${deleted}`);
      expect(deleted).toBe("deleted:1");
      expect(["queued", "not_found"]).toContain(analyzed);
      expect(await endOf(itemId)).toEqual({ item: null, jobs: "" });
    }
    console.info(`[race] analyze + delete: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`with a claim failing the expired job of an item the setting stopped, ${ANALYZE_RACES} times: busy or queued, one consistent end`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < ANALYZE_RACES; round++) {
      await reset();
      const [analyzed, claimed, itemId] = await heldQueue(async () => {
        const running = await stoppedWhileRunning();
        const answers = await Promise.all([analyze(running.itemId), reclaim()]);
        return [...answers, running.itemId] as const;
      });
      const end = await endOf(itemId);
      tally(outcomes, `${analyzed}/${claimed} -> ${JSON.stringify(end)}`);
      expect(claimed).toBe("claimed:0");
      if (analyzed === "queued") {
        // The claim closed the job first, and the analyze queued a new one after it.
        expect(end).toEqual({ item: "pending", jobs: "done,queued" });
      } else {
        expect(analyzed).toBe("busy");
        // The job is still open, or the claim closed it after the analyze let the item go.
        expect([{ item: "ready/skip", jobs: "running" }, { item: "ready/skip", jobs: "done" }]).toContainEqual(end);
      }
      await removeItem(itemId);
    }
    console.info(`[race] analyze + claim reclaim: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  const WORKER: { name: string; call: (running: Running) => Promise<string>; results: string[] }[] = [
    { name: "complete_enrich_job", call: (r) => rpcOutcome(admin.rpc("complete_enrich_job", completeArgs(r))), results: ["done"] },
    { name: "a final fail_job", call: (r) => rpcOutcome(admin.rpc("fail_job", failArgs(r, false))), results: ["not_analyzed"] },
    { name: "a retryable fail_job", call: (r) => rpcOutcome(admin.rpc("fail_job", failArgs(r, true))), results: ["not_analyzed"] },
  ];

  it.each(WORKER)(`with $name of the running job the setting stopped, ${ANALYZE_RACES} times: busy or queued, one consistent end`, async (op) => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < ANALYZE_RACES; round++) {
      await reset();
      const running = await stoppedWhileRunning();
      const [analyzed, worker] = await heldQueue(() => Promise.all([analyze(running.itemId), op.call(running)]));
      const end = await endOf(running.itemId);
      tally(outcomes, `${analyzed}/${worker} -> ${JSON.stringify(end)}`);
      expect(op.results).toContain(worker);
      // The worker always closes its job without storing anything: the item was "don't analyze".
      const [content] = await sql`select count(*)::int as n from public.item_content where item_id = ${running.itemId}`;
      expect(content.n).toBe(0);
      if (analyzed === "queued") expect(end).toEqual({ item: "pending", jobs: "done,queued" });
      else {
        expect(analyzed).toBe("busy");
        expect(end).toEqual({ item: "ready/skip", jobs: "done" });
      }
      await removeItem(running.itemId);
    }
    console.info(`[race] analyze + ${op.name}: ${JSON.stringify(outcomes)}`);
  }, 300_000);
});

// ---------------------------------------------------------------------------
// USE-51: finish_embed_job takes the item, then the job, as every other end of
// a job does, and never writes the item. claim_embed_jobs takes candidate
// items FOR KEY SHARE SKIP LOCKED before it queues their jobs, so it never
// waits for a row lock. None of them may deadlock with any other writer.

describe("an embed-only job against every other writer of the same item", () => {
  const EMBED_RACES = RACES / 2;

  /** A ready note with a description and no vector. */
  async function candidate(): Promise<string> {
    const item = await admin.from("items").insert(await sealedItem({ user_id: a.id, kind: "note", user_note: "lock order embed", skip_ai: true })).select("id").single();
    if (item.error) throw new Error(`candidate: ${item.error.message}`);
    await sql`update public.items set skip_ai = false where id = ${item.data.id}`;
    // Never opened by these races: values of the sealed shape are enough.
    await sql`insert into public.item_content (item_id, user_id, title_sealed, summary_sealed, model) values (${item.data.id}, ${a.id}, ${SEALED_SHAPE}, ${SEALED_SHAPE}, 'test/describe')`;
    return item.data.id;
  }

  /** A candidate whose embed-only job a worker that died in 2000 still holds. */
  async function runningEmbed(): Promise<Running> {
    const itemId = await candidate();
    const lockToken = randomUUID();
    const [job] = await sql`
      insert into public.jobs (user_id, item_id, kind, priority, status, attempts, locked_at, claimed_at, lock_token)
      values (${a.id}, ${itemId}, 'reindex', 1, 'running', 1, ${LOCKED_AT}, ${LOCKED_AT}, ${lockToken}) returning id`;
    return { itemId, jobId: job.id, lockToken };
  }

  const finishEmbed = (running: Running, outcome: "store" | "done" | "retry" | "hold") =>
    rpcOutcome(
      admin.rpc("finish_embed_job", {
        p_job_id: running.jobId,
        p_user_id: a.id,
        p_lock_token: running.lockToken,
        p_outcome: outcome,
        p_error_code: outcome === "store" ? null : "ai_error",
        p_wait_seconds: 0,
        p_next_utc_day: false,
        p_embedding: outcome === "store" ? [0.6, 0.8] : null,
        p_embedding_model: outcome === "store" ? "test/embed" : null,
        p_embedding_tokens: 1,
      }),
    );

  const FINISHES = [
    { outcome: "store", answer: "stored" },
    { outcome: "done", answer: "done" },
    { outcome: "retry", answer: "retry" },
    { outcome: "hold", answer: "held" },
  ] as const;

  async function endOf(itemId: string) {
    const [item] = await sql`select status, skip_ai from public.items where id = ${itemId}`;
    const jobs = await sql`select kind, status from public.jobs where item_id = ${itemId} order by created_at, id`;
    const [vectors] = await sql`select count(*)::int as n from public.item_embeddings where item_id = ${itemId}`;
    return { item: item ? `${item.status}${item.skip_ai ? "/skip" : ""}` : null, jobs: jobs.map((job) => `${job.kind}:${job.status}`).join(","), vectors: vectors.n };
  }

  /** claim_embed_jobs on the claim lock's connection, with room for one. Never throws, so a deadlock or a wait is seen. */
  function embedClaim(lockTimeout?: string): Promise<string> {
    return sql
      .begin(async (tx) => {
        if (lockTimeout) await tx`select set_config('lock_timeout', ${lockTimeout}, true)`;
        const rows = await tx`select user_id, item_id from public.claim_embed_jobs(1, 100, 100)`;
        // Only this test's account has candidates on the stack.
        for (const row of rows) expect(row.user_id).toBe(a.id);
        return `claimed:${rows.length}`;
      })
      .catch((error: { code?: string }) => `error:${error.code}`);
  }

  it.each(FINISHES)(`finish_embed_job ($outcome) and the owner's delete, ${EMBED_RACES} times: no deadlock, nothing left`, async ({ outcome, answer }) => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < EMBED_RACES; round++) {
      const running = await runningEmbed();
      const [finished, deleted] = await Promise.all([finishEmbed(running, outcome), ownerDelete(running.itemId)]);
      tally(outcomes, `${finished}/${deleted}`);
      expect(deleted).toBe("deleted:1");
      expect([answer, "stale"]).toContain(finished);
      expect(await endOf(running.itemId)).toEqual({ item: null, jobs: "", vectors: 0 });
    }
    console.info(`[race] finish_embed_job ${outcome} + delete: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it.each(FINISHES)(`finish_embed_job ($outcome) and a claim reclaiming its expired lock, ${EMBED_RACES} times: one consistent end, the item ready`, async ({ outcome, answer }) => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < EMBED_RACES; round++) {
      const running = await runningEmbed();
      const [claimed, finished] = await heldQueue(() => Promise.all([reclaim(), finishEmbed(running, outcome)]));
      const end = await endOf(running.itemId);
      tally(outcomes, `${claimed}/${finished} -> ${JSON.stringify(end)}`);
      expect(claimed).toBe("claimed:0");
      expect([answer, "stale"]).toContain(finished);
      // Whoever came second found the lock gone: the claim queued it again, or the end closed it.
      expect(end.item).toBe("ready");
      expect(end.vectors).toBe(finished === "stored" ? 1 : 0);
      if (finished === "stale") expect(end.jobs).toBe("reindex:queued");
      await removeItem(running.itemId);
    }
    console.info(`[race] finish_embed_job ${outcome} + reclaim: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`finish_embed_job and "Analyze this" on an item the owner marked meanwhile, ${EMBED_RACES} times: busy or queued, one consistent end`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < EMBED_RACES; round++) {
      await sql`update public.usage set retries = 0 where user_id = ${a.id}`;
      const running = await runningEmbed();
      await sql`update public.items set skip_ai = true where id = ${running.itemId}`;
      const [finished, analyzed] = await Promise.all([finishEmbed(running, "store"), rpcOutcome(a.client.rpc("analyze_item", { p_item_id: running.itemId }))]);
      const end = await endOf(running.itemId);
      tally(outcomes, `${finished}/${analyzed} -> ${JSON.stringify(end)}`);
      // Nothing is stored for a "don't analyze" item.
      expect(finished).toBe("not_analyzed");
      expect(end.vectors).toBe(0);
      if (analyzed === "queued") expect(end).toEqual({ item: "pending", jobs: "reindex:done,enrich:queued", vectors: 0 });
      else {
        expect(analyzed).toBe("busy");
        expect(end).toEqual({ item: "ready/skip", jobs: "reindex:done", vectors: 0 });
      }
      await removeItem(running.itemId);
    }
    console.info(`[race] finish_embed_job + analyze: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`finish_embed_job and turning "Don't analyze new items" on, ${EMBED_RACES} times: the ready item keeps its vector`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < EMBED_RACES; round++) {
      await sql`delete from public.user_settings where user_id = ${a.id}`;
      const running = await runningEmbed();
      const [finished, changed] = await Promise.all([
        finishEmbed(running, "store"),
        a.client
          .from("user_settings")
          .upsert({ skip_ai_by_default: true }, { onConflict: "user_id" })
          .then(({ error }) => (error ? `error:${error.code}` : "on")),
      ]);
      tally(outcomes, `${finished}/${changed}`);
      expect(changed).toBe("on");
      // The setting covers waiting items only; a described item still gets its vector (decision 111).
      expect(finished).toBe("stored");
      expect(await endOf(running.itemId)).toEqual({ item: "ready", jobs: "reindex:done", vectors: 1 });
      await removeItem(running.itemId);
    }
    await sql`delete from public.user_settings where user_id = ${a.id}`;
    console.info(`[race] finish_embed_job + setting change: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`claim_embed_jobs and the owner's delete, ${EMBED_RACES} times: no deadlock, nothing left`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < EMBED_RACES; round++) {
      const itemId = await candidate();
      const [claimed, deleted] = await heldQueue(() => Promise.all([embedClaim(), ownerDelete(itemId)]));
      tally(outcomes, `${claimed}/${deleted}`);
      expect(["claimed:0", "claimed:1"]).toContain(claimed);
      expect(deleted).toBe("deleted:1");
      expect(await endOf(itemId)).toEqual({ item: null, jobs: "", vectors: 0 });
    }
    console.info(`[race] claim_embed_jobs + delete: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it("the top-up passes over an item another transaction holds, without waiting, and takes it once it is free", async () => {
    const itemId = await candidate();
    await heldQueue(async () => {
      // As delete_item holds it.
      const blocker = await holdOpen((tx) => tx`select id from public.items where id = ${itemId} for update`);
      expect(await embedClaim("1s")).toBe("claimed:0");
      expect((await endOf(itemId)).jobs).toBe("");
      await blocker.commit();
      expect(await embedClaim("1s")).toBe("claimed:1");
    });
    expect(await endOf(itemId)).toEqual({ item: "ready", jobs: "reindex:running", vectors: 0 });
    await removeItem(itemId);
  });
});
