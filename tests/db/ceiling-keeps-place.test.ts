import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createAiAdapter, type AiAdapter } from "@/lib/ai/adapter";
import type { BudgetSettings } from "@/lib/ai/budget";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter } from "@/lib/ai/fake";
import { enrichNote } from "@/lib/worker/enrichers/note";
import type { Enricher, EnricherRegistry } from "@/lib/worker/enrichers/types";
import { createQueue, type ClaimedJob, type ClaimOptions, type Queue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, sealedItem, type TestUser } from "./helpers";
import { completeArgs, type Claimed } from "./queue-helpers";

// USE-69: a job held at its user's whole daily AI ceiling keeps its place in
// line, and is read at the next run after the ceiling is raised or prices
// fall, not only after midnight UTC. A run leaves that user out of its later
// claims through claim_jobs's third list, p_skip_users (threat 186). A and B
// are two accounts; every case shows the other account's work claimed and
// read, so none can pass on an empty database.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

let a: TestUser;
let b: TestUser;

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("keeps-a"), createUserWithData("keeps-b")]);
});

beforeEach(async () => {
  // The seeded items' jobs: no run here should read them.
  await parkQueuedJobs(a, b);
});

afterEach(async () => {
  // Every item a test added, with its jobs; the seeded ones stay.
  for (const user of [a, b]) {
    await admin.from("items").delete().eq("user_id", user.id).not("id", "in", `(${user.itemId},${user.imageItemId})`);
  }
  await sql`delete from public.queue_served where user_id in (${a.id}, ${b.id})`;
  await sql`delete from public.usage where user_id in (${a.id}, ${b.id})`;
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DOLLAR = 1_000_000;
/** $1 per million tokens of every kind, and a ceiling of $1: a million tokens is the whole day. */
const BUDGET: BudgetSettings = { userCeilingUsd: 1, prices: { describeInput: 1, describeOutput: 1, embed: 1 }, appCeilingUsd: 1000, typicalImageTokens: { input: 6000, output: 2000, embed: 1000 } };

/** An imported image needs no file here: its enricher hands the model words, as a note's does. */
const imageAsWords: Enricher = async (item) => ({
  input: { kind: "text", source: "note", text: `an imported screenshot ${item.id}` },
  embedText: "an imported screenshot",
  fallback: { title: "Saved image", itemType: "image" },
});
const ENRICHERS: EnricherRegistry = { note: enrichNote, image: imageAsWords };

/** Set a user's spend today, in describe input tokens. */
async function setSpend(user: TestUser, tokens: number) {
  await sql`insert into public.usage (user_id, day, ai_input_tokens) values (${user.id}, (now() at time zone 'utc')::date, ${tokens})
            on conflict (user_id, day) do update set ai_input_tokens = ${tokens}`;
}

/**
 * A row for the owner's own session to insert, sealed as `sealedItem` seals
 * it: without `user_id`, which a session may not name (its default is the
 * session's own account).
 */
async function sessionRow(userId: string, row: Record<string, unknown>): Promise<Record<string, unknown>> {
  const sealed: Record<string, unknown> = await sealedItem({ user_id: userId, ...row });
  delete sealed.user_id;
  return sealed;
}

/** A note saved with the owner's own session, due `secondsAgo` seconds ago, so the order in line is known. */
async function noteDue(user: TestUser, secondsAgo: number): Promise<string> {
  const { data, error } = await user.client.from("items").insert(await sessionRow(user.id, { kind: "note", user_note: "saved at the ceiling" })).select("id").single();
  if (error) throw new Error(`note: ${error.message}`);
  await sql`update public.jobs set run_after = now() - make_interval(secs => ${secondsAgo}) where item_id = ${data.id} and status = 'queued'`;
  return data.id;
}

/** One imported image, inserted with the owner's client, due `secondsAgo` seconds ago. */
async function importedDue(user: TestUser, secondsAgo: number): Promise<string> {
  const importId = randomUUID();
  const made = await user.client.from("imports").insert({ id: importId, skip_ai: false });
  if (made.error) throw new Error(`import: ${made.error.message}`);
  const id = randomUUID();
  const { error } = await user.client.from("items").insert({ id, kind: "image", file_path: `${user.id}/${id}.png`, import_id: importId });
  if (error) throw new Error(`imported: ${error.message}`);
  await sql`update public.jobs set run_after = now() - make_interval(secs => ${secondsAgo}) where item_id = ${id} and status = 'queued'`;
  return id;
}

type JobState = { status: string; attempts: number; run_after: Date; last_error: string | null; lock_token: string | null };

/** Each item's job, in the order given. */
async function jobsOf(itemIds: string[]): Promise<JobState[]> {
  const rows = await sql`select j.status, j.attempts, j.run_after, j.last_error, j.lock_token
                           from unnest(${itemIds}::uuid[]) with ordinality as x(id, n) join public.jobs j on j.item_id = x.id order by x.n`;
  return rows.map((row) => ({ ...row }) as JobState);
}

async function statusOf(itemIds: string[]): Promise<string[]> {
  const rows = await sql`select i.status from unnest(${itemIds}::uuid[]) with ordinality as x(id, n) join public.items i on i.id = x.id order by x.n`;
  return rows.map((row) => row.status);
}

async function described(itemIds: string[]): Promise<number> {
  const [{ n }] = await sql`select count(*)::int as n from public.item_content where item_id = any (${itemIds}::uuid[])`;
  return n;
}

/** The fake models, with an adapter that does not retry. */
function fakeAi() {
  const meter = createFakeMeter();
  const adapter = createAiAdapter({
    describe: { model: createFakeLanguageModel({ meter }), id: "fake/describe-v1" },
    embed: { model: createFakeEmbeddingModel({ meter }), id: "fake/embed-v2" },
  });
  const ai: AiAdapter = { describe: (input, call) => adapter.describe(input, { ...call, maxRetries: 0 }), embed: adapter.embed };
  return { ai, meter };
}

/**
 * One worker run with the real queue and the fake provider, recording each
 * claim and what it took, and each ceiling check by the job's item.
 */
async function workerRun(options: { budget?: BudgetSettings; runConcurrency?: number } = {}) {
  const { ai, meter } = fakeAi();
  const real = createQueue(admin);
  const claims: { options: ClaimOptions; jobs: ClaimedJob[] }[] = [];
  const checks: string[] = [];
  const queue: Queue = {
    ...real,
    async claimJobs(claim) {
      const jobs = await real.claimJobs(claim);
      claims.push({ options: structuredClone(claim), jobs });
      return jobs;
    },
    async checkBudget(job, pending, budget, line) {
      checks.push(job.itemId);
      return real.checkBudget(job, pending, budget, line);
    },
  };
  const lines: Record<string, unknown>[] = [];
  const result = await runWorker(
    { queue, createAi: () => ai, readBudget: () => options.budget ?? BUDGET, now: Date.now, log: (line) => lines.push(line), enrichers: ENRICHERS },
    { runConcurrency: options.runConcurrency ?? 2 },
  );
  const finished = lines.filter((line) => line.event === "job_finished").map((line) => ({ itemId: line.itemId as string, outcome: line.outcome as string, errorCode: line.errorCode as string | undefined }));
  const claimed = claims.flatMap((claim) => claim.jobs.map((job) => job.itemId));
  return { result, meter, claims, claimed, checks, finished };
}

async function claimRaw(args: Record<string, unknown>) {
  return admin.rpc("claim_jobs", { p_limit: 20, p_global_max: 20, p_per_user_max: 20, p_visibility_seconds: 300, p_item_kinds: ["note", "image"], ...args });
}

async function finish(jobs: Claimed[]) {
  for (const job of jobs) {
    const { error } = await admin.rpc("complete_enrich_job", completeArgs(job, { p_embedding: null, p_embedding_model: null }));
    if (error) throw new Error(`complete: ${error.message}`);
  }
}

const count = (list: string[], id: string) => list.filter((entry) => entry === id).length;

// ---------------------------------------------------------------------------
// claim_jobs's list of users at their whole ceiling (threat 186)
// ---------------------------------------------------------------------------

describe("claim_jobs with a list of users at their whole ceiling", () => {
  it("refuses a null list, a null id, 101 ids or a list of more than one dimension, takes 100, and still answers callers with 5, 6 or 7 arguments", async () => {
    for (const list of [null, [a.id, null], Array.from({ length: 101 }, () => randomUUID()), [[a.id], [b.id]]]) {
      const { error } = await claimRaw({ p_skip_users: list });
      expect(error?.code).toBe("22023");
    }
    const note = await noteDue(a, 10);
    const hundred = await claimRaw({ p_skip_users: Array.from({ length: 100 }, () => randomUUID()) });
    expect(hundred.error).toBeNull();
    expect((hundred.data as Claimed[]).map((job) => job.item_id)).toEqual([note]);
    await finish(hundred.data as Claimed[]);

    const base = { p_limit: 1, p_global_max: 20, p_per_user_max: 20, p_visibility_seconds: 300, p_item_kinds: ["note"] };
    const five = await admin.rpc("claim_jobs", base);
    const six = await admin.rpc("claim_jobs", { ...base, p_skip_job_ids: [] });
    const seven = await admin.rpc("claim_jobs", { ...base, p_skip_job_ids: [], p_skip_background_users: [] });
    expect([five.error, six.error, seven.error]).toEqual([null, null, null]);
  });

  it("leaves out every job of the named account, writes nothing to them, and the next claim takes them", async () => {
    const mine = [await noteDue(a, 30), await importedDue(a, 20)];
    const theirs = await noteDue(b, 10);
    const before = await jobsOf(mine);

    const { data, error } = await claimRaw({ p_skip_users: [a.id] });
    expect(error).toBeNull();
    expect((data as Claimed[]).map((job) => job.item_id)).toEqual([theirs]);
    // Field by field: no claim, no attempt, no lock, no error, the same place.
    expect(await jobsOf(mine)).toEqual(before);
    await finish(data as Claimed[]);

    const { data: next } = await claimRaw({});
    expect((next as Claimed[]).map((job) => job.item_id).sort()).toEqual([...mine].sort());
    await finish(next as Claimed[]);
  });

  it("gives a left-out account no place: one claim of one job takes the other account's, though it is newer", async () => {
    const mine = await noteDue(a, 60);
    const theirs = await noteDue(b, 1);
    const { data } = await claimRaw({ p_limit: 1, p_skip_users: [a.id] });
    expect((data as Claimed[]).map((job) => job.item_id)).toEqual([theirs]);
    await finish(data as Claimed[]);
    const { data: next } = await claimRaw({ p_limit: 1 });
    expect((next as Claimed[]).map((job) => job.item_id)).toEqual([mine]);
    await finish(next as Claimed[]);
  });

  it("with another account's id in it, leaves out only that account's jobs, for that claim only", async () => {
    const mine = await noteDue(a, 10);
    const theirs = await noteDue(b, 20);
    const before = await jobsOf([theirs]);

    const { data } = await claimRaw({ p_skip_users: [b.id] });
    expect((data as Claimed[]).map((job) => job.item_id)).toEqual([mine]);
    expect(await jobsOf([theirs])).toEqual(before);
    await finish(data as Claimed[]);

    const { data: next } = await claimRaw({});
    expect((next as Claimed[]).map((job) => job.item_id)).toEqual([theirs]);
    await finish(next as Claimed[]);
  });

  it("still puts a left-out account's job back in the queue when its lock has expired, and does not claim it", async () => {
    const mine = await noteDue(a, 10);
    const theirs = await noteDue(b, 5);
    // A's job was claimed by a worker that died ten minutes ago.
    await sql`update public.jobs set status = 'running', attempts = 1, locked_at = now() - interval '600 seconds', claimed_at = now() - interval '600 seconds', lock_token = ${randomUUID()}
              where item_id = ${mine}`;

    const { data } = await claimRaw({ p_skip_users: [a.id] });
    expect((data as Claimed[]).map((job) => job.item_id)).toEqual([theirs]);
    expect(await jobsOf([mine])).toEqual([expect.objectContaining({ status: "queued", attempts: 1, last_error: "timed_out", lock_token: null })]);
    await finish(data as Claimed[]);

    const { data: next } = await claimRaw({});
    expect((next as Claimed[]).map((job) => job.item_id)).toEqual([mine]);
    await finish(next as Claimed[]);
  });
});

// ---------------------------------------------------------------------------
// In a worker run: one account at its whole ceiling, the other not
// ---------------------------------------------------------------------------

describe("one worker run, two accounts", () => {
  it("A at the whole ceiling: A's oldest job is claimed once and keeps its place, A's others are never claimed, and B's are read", async () => {
    await setSpend(a, DOLLAR);
    const aNotes = [await noteDue(a, 300), await noteDue(a, 200)];
    const aImage = await importedDue(a, 100);
    const bNotes = [await noteDue(b, 250), await noteDue(b, 150)];
    const before = await jobsOf([...aNotes, aImage]);

    const { result, meter, claimed, finished } = await workerRun();

    expect(result.status).toBe("ok");
    // Two descriptions, both of B's.
    expect(meter.describe).toHaveLength(2);
    expect(await statusOf(bNotes)).toEqual(["ready", "ready"]);
    expect(await described(bNotes)).toBe(2);
    expect(await described([...aNotes, aImage])).toBe(0);
    expect(await statusOf([...aNotes, aImage])).toEqual(["pending", "pending", "pending"]);

    // A's first job: given back with its attempt, in the same place.
    const after = await jobsOf([...aNotes, aImage]);
    expect(after[0]).toEqual({ ...before[0], last_error: "ai_ceiling_user" });
    // A's other jobs: never claimed, nothing written.
    expect(after.slice(1)).toEqual(before.slice(1));

    // At most one claim and one outcome for each of A's jobs, and only the first was claimed.
    expect(claimed.filter((id) => [...aNotes, aImage].includes(id))).toEqual([aNotes[0]]);
    expect(finished.filter((line) => [...aNotes, aImage].includes(line.itemId))).toEqual([{ itemId: aNotes[0], outcome: "released", errorCode: "ai_ceiling_user" }]);
    expect(finished.filter((line) => bNotes.includes(line.itemId)).map((line) => line.outcome)).toEqual(["done", "done"]);
  });

  it("B's outcome is the same whether A is at the ceiling or not", async () => {
    const outcomeOfB = async (aSpend: number) => {
      await setSpend(a, aSpend);
      await noteDue(a, 300);
      const bNotes = [await noteDue(b, 250), await noteDue(b, 150)];
      await workerRun();
      const outcome = { status: await statusOf(bNotes), described: await described(bNotes), jobs: (await jobsOf(bNotes)).map((job) => [job.status, job.attempts, job.last_error]) };
      // Clear this round's work for the next.
      for (const user of [a, b]) await admin.from("items").delete().eq("user_id", user.id).not("id", "in", `(${user.itemId},${user.imageItemId})`);
      return outcome;
    };
    const paused = await outcomeOfB(DOLLAR);
    const open = await outcomeOfB(0);
    expect(paused).toEqual(open);
    expect(open).toEqual({ status: ["ready", "ready"], described: 2, jobs: [["done", 1, null], ["done", 1, null]] });
  });

  it("every run checks A's oldest jobs again: at most two of them, each with one claim, one check and one release, and they stay in place", async () => {
    await setSpend(a, DOLLAR);
    const aNotes = [await noteDue(a, 300), await noteDue(a, 200), await noteDue(a, 100)];
    const bNote = await noteDue(b, 100);
    const before = await jobsOf(aNotes);

    const first = await workerRun();
    expect(first.claimed.filter((id) => aNotes.includes(id))).toEqual([aNotes[0]]);
    expect(await statusOf([bNote])).toEqual(["ready"]);

    // Nothing of B's is left: the first claim takes as many of A's as one
    // user may run at once (2), oldest first, and then leaves A out.
    for (let run = 0; run < 2; run++) {
      const again = await workerRun();
      const ofA = again.claimed.filter((id) => aNotes.includes(id));
      // One claim returns its jobs in no set order.
      expect([...ofA].sort()).toEqual([aNotes[0], aNotes[1]].sort());
      for (const id of ofA) expect(count(again.checks, id)).toBe(1);
      // The two of one round finish in either order.
      expect(again.finished.map((line) => [line.itemId, line.outcome, line.errorCode]).sort()).toEqual(
        [
          [aNotes[0], "released", "ai_ceiling_user"],
          [aNotes[1], "released", "ai_ceiling_user"],
        ].sort(),
      );
      expect(again.meter.describe).toHaveLength(0);
      expect(again.claims.slice(1).every((claim) => claim.options.skipUsers.includes(a.id) && claim.jobs.length === 0)).toBe(true);
    }
    // In place, with no attempt used; the third was never claimed.
    expect(await jobsOf(aNotes)).toEqual([{ ...before[0], last_error: "ai_ceiling_user" }, { ...before[1], last_error: "ai_ceiling_user" }, before[2]]);
  });
});

// ---------------------------------------------------------------------------
// When the pause ends: sooner, or at the turn of the day
// ---------------------------------------------------------------------------

describe("the pause ends", () => {
  // A has spent $1 today; B $5, past every ceiling below, so B's note waits
  // in every case and nothing of B's changes.
  const sooner: [string, BudgetSettings][] = [
    ["with the ceiling raised", { ...BUDGET, userCeilingUsd: 2 }],
    ["with lower prices", { ...BUDGET, prices: { describeInput: 0.5, describeOutput: 0.5, embed: 0.5 } }],
  ];

  it.each(sooner)("on the same UTC day %s: the next run reads A's items oldest first, and B's waiting note is untouched", async (_name, budget) => {
    await setSpend(a, DOLLAR);
    await setSpend(b, 5 * DOLLAR);
    const aItems = [await noteDue(a, 300), await noteDue(a, 200), await importedDue(a, 400)];
    const bNote = await noteDue(b, 250);

    const held = await workerRun();
    expect(held.meter.describe).toHaveLength(0);
    expect(await statusOf(aItems)).toEqual(["pending", "pending", "pending"]);
    const bBefore = await jobsOf([bNote]);

    const { finished, meter } = await workerRun({ budget, runConcurrency: 1 });

    // Notes first, oldest first, then the import: A's own order in line.
    expect(finished.filter((line) => aItems.includes(line.itemId)).map((line) => [line.itemId, line.outcome])).toEqual(aItems.map((id) => [id, "done"]));
    expect(meter.describe).toHaveLength(3);
    expect(await statusOf(aItems)).toEqual(["ready", "ready", "ready"]);
    // B's note was claimed once, checked, and given back in its place.
    expect(finished.filter((line) => line.itemId === bNote)).toEqual([{ itemId: bNote, outcome: "released", errorCode: "ai_ceiling_user" }]);
    expect(await jobsOf([bNote])).toEqual(bBefore);
    expect(await statusOf([bNote])).toEqual(["pending"]);
  });

  it("after the day turns, with nothing done by anyone, A's items are read oldest first", async () => {
    await setSpend(a, DOLLAR);
    await setSpend(b, 5 * DOLLAR);
    const aItems = [await noteDue(a, 300), await noteDue(a, 200), await importedDue(a, 400)];
    const bNote = await noteDue(b, 250);
    await workerRun();
    expect(await statusOf(aItems)).toEqual(["pending", "pending", "pending"]);

    // A's spend becomes yesterday's, as midnight UTC would make it. B's stays today's.
    await sql`update public.usage set day = day - 1 where user_id = ${a.id}`;
    const { finished } = await workerRun({ runConcurrency: 1 });
    expect(finished.filter((line) => aItems.includes(line.itemId)).map((line) => line.itemId)).toEqual(aItems);
    expect(await statusOf(aItems)).toEqual(["ready", "ready", "ready"]);
    expect(await statusOf([bNote])).toEqual(["pending"]);
  });
});

// ---------------------------------------------------------------------------
// Grants
// ---------------------------------------------------------------------------

describe("grants", () => {
  it("lets neither signed-in users nor visitors run the new claim_jobs, even naming real accounts, and the service role can", async () => {
    const theirs = await noteDue(b, 10);
    const args = { p_limit: 5, p_global_max: 5, p_per_user_max: 5, p_visibility_seconds: 300, p_item_kinds: ["note"], p_skip_job_ids: [], p_skip_background_users: [], p_skip_users: [a.id] };
    const before = await jobsOf([theirs]);
    for (const client of [a.client, anon]) {
      const { data, error } = await client.rpc("claim_jobs", args);
      expect(data).toBeNull();
      expect(error).not.toBeNull();
    }
    expect(await jobsOf([theirs])).toEqual(before);
    const [row] = await sql`select has_function_privilege('authenticated', 'public.claim_jobs(integer, integer, integer, integer, text[], uuid[], uuid[], uuid[])', 'execute') as authenticated,
                                   has_function_privilege('anon', 'public.claim_jobs(integer, integer, integer, integer, text[], uuid[], uuid[], uuid[])', 'execute') as anon,
                                   has_function_privilege('service_role', 'public.claim_jobs(integer, integer, integer, integer, text[], uuid[], uuid[], uuid[])', 'execute') as service_role`;
    expect({ ...row }).toEqual({ authenticated: false, anon: false, service_role: true });
    const { data, error } = await admin.rpc("claim_jobs", args);
    expect(error).toBeNull();
    expect((data as Claimed[]).map((job) => job.item_id)).toEqual([theirs]);
    await finish(data as Claimed[]);
  });
});
