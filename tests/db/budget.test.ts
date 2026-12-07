import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createAiAdapter, type AiAdapter } from "@/lib/ai/adapter";
import type { BudgetSettings } from "@/lib/ai/budget";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter, type FakeFailure } from "@/lib/ai/fake";
import { processJob, createRunState } from "@/lib/worker/enrich";
import { createQueue, type ClaimedJob, type Queue } from "@/lib/worker/queue";
import { DEFAULT_WORKER_OPTIONS, runWorker } from "@/lib/worker/run";

import { admin, anon, createAccount, createUserWithData, deleteUser, parkQueuedJobs, signInWithCode, type TestUser } from "./helpers";
import { deleteNotes, getJob, getJobForItem, itemStatus, NOTES_ONLY } from "./queue-helpers";

// USE-38: the daily AI ceiling, one for each user, in the database.
// ai_budget_for_job is the worker's check (service role only) and reads the
// job's own user's row for the UTC day and no other; record_ai_credit is the
// worker's record, for the job's own user only, of a call answered "the
// account cannot pay" or answered at all; ai_budget_for_me is the
// signed-in user's: no argument, their own counts and that one bit, never
// another account's figure. Prices are 1 dollar per million tokens.

let a: TestUser;
let b: TestUser;
const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("budget-alice"), createUserWithData("budget-bob")]);
  await parkQueuedJobs(a, b);
});

beforeEach(async () => {
  // Each test sets the spend it needs.
  await admin.from("usage").delete().in("user_id", [a.id, b.id]);
});

afterEach(async () => {
  await deleteNotes(a, b);
  // Whether credit has run out is read across every user's row: a later
  // answered call for Alice makes sure no other test or file sees it left
  // out here.
  await credit(false, a);
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

const utcDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

/** Set a user's describe input tokens for a day. At $1 per million, a million tokens is one dollar. */
async function setSpend(user: TestUser, tokens: number, day = utcDay()) {
  const { error } = await admin
    .from("usage")
    .upsert({ user_id: user.id, day, ai_input_tokens: tokens, ai_output_tokens: 0, embedding_tokens: 0 }, { onConflict: "user_id,day" });
  if (error) throw new Error(`set spend: ${error.message}`);
}

const DOLLAR = 1_000_000;

const prices = { p_price_input: 1, p_price_output: 1, p_price_embed: 1 };

const jobArgs = (user: TestUser, ceilings: { user: number }, pending = { input: 0, output: 0, embed: 0 }) => ({
  p_user_id: user.id,
  p_pending_input: pending.input,
  p_pending_output: pending.output,
  p_pending_embed: pending.embed,
  ...prices,
  p_user_ceiling: ceilings.user,
});

/** The worker's record for `user`'s job: a call answered "the account cannot pay" (`out`), or a describe call answered. */
async function credit(out: boolean, user: TestUser) {
  const { error } = await admin.rpc("record_ai_credit", { p_user_id: user.id, p_out: out });
  if (error) throw new Error(`record_ai_credit: ${error.message}`);
}

async function forJob(user: TestUser, ceilings: { user: number }, pending?: { input: number; output: number; embed: number }) {
  const { data, error } = await admin.rpc("ai_budget_for_job", jobArgs(user, ceilings, pending));
  if (error) throw new Error(`ai_budget_for_job: ${error.message}`);
  return data as string;
}

type OwnRow = { input_tokens: number; output_tokens: number; embedding_tokens: number; credit_out: boolean };
const own = (input: number, creditOut = false, output = 0, embedding = 0): OwnRow[] => [{ input_tokens: input, output_tokens: output, embedding_tokens: embedding, credit_out: creditOut }];

/** What a signed-in user is told: asked with no argument, as the app asks. */
async function forMe(user: TestUser) {
  const { data, error } = await user.client.rpc("ai_budget_for_me");
  if (error) throw new Error(`ai_budget_for_me: ${error.message}`);
  return data as OwnRow[];
}

describe("the sums", () => {
  it("count today's UTC row only, and ignore yesterday's", async () => {
    await setSpend(a, 5 * DOLLAR, utcDay(-1));
    expect(await forJob(a, { user: 0.5 })).toBe("open");
    expect(await forMe(a)).toEqual(own(0));
    await setSpend(a, 0.25 * DOLLAR);
    expect(await forMe(a)).toEqual(own(0.25 * DOLLAR));
  });

  it("treat spend exactly at the ceiling as reached", async () => {
    await setSpend(a, 0.3 * DOLLAR);
    expect(await forJob(a, { user: 0.3 })).toBe("user");
    expect(await forJob(a, { user: 0.300001 })).toBe("open");
  });

  it("count pending tokens toward the ceiling", async () => {
    await setSpend(a, 0.2 * DOLLAR);
    expect(await forJob(a, { user: 0.3 }, { input: 50_000, output: 50_000, embed: 0 })).toBe("user");
    expect(await forJob(a, { user: 0.3 }, { input: 50_000, output: 49_999, embed: 0 })).toBe("open");
  });

  it("treat a ceiling of 0 as reached with nothing spent, even when every price is 0", async () => {
    const free = { ...jobArgs(a, { user: 0 }), p_price_input: 0, p_price_output: 0, p_price_embed: 0 };
    expect((await admin.rpc("ai_budget_for_job", free)).data).toBe("user");
  });

  it("are open with prices of 0 and a positive ceiling, whatever was spent", async () => {
    await setSpend(a, 900 * DOLLAR);
    const free = { ...jobArgs(a, { user: 0.01 }), p_price_input: 0, p_price_output: 0, p_price_embed: 0 };
    expect((await admin.rpc("ai_budget_for_job", free)).data).toBe("open");
  });

  it("read the job's own user only: another account's spend, however large, changes nothing", async () => {
    await setSpend(b, 999 * DOLLAR);
    expect(await forJob(a, { user: 0.01 })).toBe("open");
    await setSpend(a, 0.01 * DOLLAR);
    expect(await forJob(a, { user: 0.01 })).toBe("user");
    // There is no ceiling for the whole deployment to pass.
    const { error } = await admin.rpc("ai_budget_for_job", { ...jobArgs(a, { user: 1 }), p_deployment_ceiling: 0 });
    expect(error?.code).toBe("PGRST202");
  });

  it.each([
    ["a null user", { p_user_id: null }],
    ["negative pending tokens", { p_pending_input: -1 }],
    ["a null price", { p_price_output: null }],
    ["a negative price", { p_price_embed: -0.01 }],
    ["a price over 1000", { p_price_input: 1000.01 }],
    ["a negative ceiling", { p_user_ceiling: -1 }],
    ["a ceiling over 1000", { p_user_ceiling: 1001 }],
    ["a null ceiling", { p_user_ceiling: null }],
  ])("refuse %s", async (_name, change) => {
    const { error } = await admin.rpc("ai_budget_for_job", { ...jobArgs(a, { user: 1 }), ...change });
    expect(error?.code).toBe("22023");
  });

  it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])("are not moved to another day by a time zone asked for in the request (%s)", async (zone) => {
    await setSpend(a, 0.2 * DOLLAR);
    await setSpend(a, 3 * DOLLAR, utcDay(1));
    await setSpend(a, 5 * DOLLAR, utcDay(-1));
    const { url, anonKey } = inject("supabase");
    const session = (await a.client.auth.getSession()).data.session;
    const zoned = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Prefer: `timezone=${zone}`, Authorization: `Bearer ${session?.access_token}` } },
    });
    const { data, error } = await zoned.rpc("ai_budget_for_me");
    expect(error).toBeNull();
    expect(data).toEqual(own(0.2 * DOLLAR));
  });
});

describe("one account and another", () => {
  it("ai_budget_for_me returns the caller's own counts only, also when the other spent more", async () => {
    await setSpend(a, 0.1 * DOLLAR);
    await setSpend(b, 0.4 * DOLLAR);
    expect(await forMe(a)).toEqual(own(0.1 * DOLLAR));
    expect(await forMe(b)).toEqual(own(0.4 * DOLLAR));
  });

  it("one user at their ceiling does not stop the other", async () => {
    await setSpend(a, 0.3 * DOLLAR);
    expect(await forJob(a, { user: 0.3 })).toBe("user");
    expect(await forJob(b, { user: 0.3 })).toBe("open");
    expect(await forMe(b)).toEqual(own(0));
  });

  it.each([
    ["a user", (other: TestUser) => ({ p_user_id: other.id })],
    ["prices and ceilings, as QA's attack sent them", () => ({ p_price_input: 1000, p_price_output: 0, p_price_embed: 0, p_user_ceiling: 1000, p_deployment_ceiling: 0.5 })],
    ["one ceiling alone", () => ({ p_user_ceiling: 0.5 })],
  ])("refuses any argument to ai_budget_for_me: %s", async (_name, args) => {
    await setSpend(b, 0.4 * DOLLAR);
    const { data, error } = await a.client.rpc("ai_budget_for_me", args(b));
    expect(error?.code).toBe("PGRST202");
    expect(data).toBeNull();
  });

  it("tells one account nothing that another account's spending changes (QA's attack, again)", async () => {
    // QA recovered Bob's exact counts from Alice's session in 60 calls by
    // choosing prices and ceilings. Now Alice has nothing to choose, and her
    // answer is the same whatever Bob spends.
    await setSpend(a, 777);
    const before = await forMe(a);
    for (const [input, output, embed] of [
      [123_457, 6_543, 789],
      [0, 0, 0],
      [999_999_999, 1, 2],
    ]) {
      const { error } = await admin
        .from("usage")
        .upsert({ user_id: b.id, day: utcDay(), ai_input_tokens: input, ai_output_tokens: output, embedding_tokens: embed }, { onConflict: "user_id,day" });
      expect(error).toBeNull();
      expect(await forMe(a)).toEqual(before);
    }
    expect(before).toEqual(own(777));
  });

  it("answers a live session and refuses one that has ended, under the per-request session check (USE-48)", async () => {
    const email = `budget-session-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    try {
      const client = await signInWithCode(email);
      const live = await client.rpc("ai_budget_for_me");
      expect(live.error).toBeNull();
      expect(live.data).toEqual(own(0));
      const token = (await client.auth.getSession()).data.session?.access_token;
      if (!token) throw new Error("no session");
      const { error: signOutError } = await admin.auth.admin.signOut(token, "local");
      expect(signOutError).toBeNull();
      const ended = await client.rpc("ai_budget_for_me");
      expect(ended.error?.code).toBe("session_ended");
      expect(ended.data).toBeNull();
    } finally {
      await admin.auth.admin.deleteUser(id);
    }
  });

  it("keeps the record of the run-out credit out of every user's reach", async () => {
    for (const client of [a.client, anon]) {
      const { data, error } = await client.schema("private").from("ai_credit_events").select("*");
      expect(error).not.toBeNull();
      expect(data).toBeNull();
    }
    const [grants] = await sql`
      select has_table_privilege('authenticated', 'private.ai_credit_events', 'select, insert, update, delete') as authenticated,
             has_table_privilege('anon', 'private.ai_credit_events', 'select, insert, update, delete') as anon,
             (select relrowsecurity from pg_class where oid = 'private.ai_credit_events'::regclass) as rls,
             (select attnotnull from pg_attribute where attrelid = 'private.ai_credit_events'::regclass and attname = 'user_id') as user_id_not_null`;
    expect({ ...grants }).toEqual({ authenticated: false, anon: false, rls: true, user_id_not_null: true });
  });

  it("a signed-in user and a visitor cannot run the worker's check", async () => {
    await setSpend(b, 0.4 * DOLLAR);
    for (const client of [a.client, anon]) {
      const { data, error } = await client.rpc("ai_budget_for_job", jobArgs(b, { user: 0.3 }));
      expect(error?.code).toBe("42501");
      expect(data).toBeNull();
    }
    // It works for the service role, so the refusal above means something.
    expect(await forJob(b, { user: 0.3 })).toBe("user");
  });

  it("a signed-in user and a visitor cannot write the credit record, for themselves or anyone", async () => {
    await credit(true, b);
    for (const client of [a.client, anon]) {
      for (const out of [true, false]) {
        const { error } = await client.rpc("record_ai_credit", { p_user_id: a.id, p_out: out });
        expect(error?.code).toBe("42501");
      }
    }
    expect(await forMe(a)).toEqual(own(0, true));
  });

  it("a visitor and the service role cannot run ai_budget_for_me, and get no row", async () => {
    for (const client of [anon, admin]) {
      const { data, error } = await client.rpc("ai_budget_for_me");
      expect(error?.code).toBe("42501");
      expect(data).toBeNull();
    }
  });

  it("no user can lower, reset or forge their own count or another's", async () => {
    await setSpend(a, 0.3 * DOLLAR);
    await setSpend(b, 0.3 * DOLLAR);
    for (const target of [a, b]) {
      const update = await a.client.from("usage").update({ ai_input_tokens: 0 }).eq("user_id", target.id).select();
      expect(update.error?.code ?? (update.data?.length === 0 ? "none" : "changed")).not.toBe("changed");
      const removed = await a.client.from("usage").delete().eq("user_id", target.id).select();
      expect(removed.error?.code ?? (removed.data?.length === 0 ? "none" : "changed")).not.toBe("changed");
    }
    const insert = await a.client.from("usage").insert({ user_id: a.id, day: utcDay(), ai_input_tokens: 0 });
    expect(insert.error).not.toBeNull();
    expect(await forJob(a, { user: 0.3 })).toBe("user");
    expect(await forJob(b, { user: 0.3 })).toBe("user");
  });
});

/** The fake models, with an adapter that does not retry. `failures`: the describe calls' answers, in order. */
function fakeAi(failures: (FakeFailure | null)[] = []) {
  const meter = createFakeMeter();
  const adapter = createAiAdapter({
    describe: { model: createFakeLanguageModel({ meter, failures }), id: "fake/describe-v1" },
    embed: { model: createFakeEmbeddingModel({ meter }), id: "fake/embed-v2" },
  });
  const ai: AiAdapter = { describe: (input, call) => adapter.describe(input, { ...call, maxRetries: 0 }), embed: adapter.embed };
  return { ai, meter };
}

/** $1 per million tokens of every kind, and a user ceiling of `user` dollars. */
const ceilings = (user: number): BudgetSettings => ({ userCeilingUsd: user, prices: { describeInput: 1, describeOutput: 1, embed: 1 }, typicalImageTokens: { input: 6000, output: 2000, embed: 1000 } });

/** A note saved by its owner, as the app saves it, and its job. */
async function saveNote(user: TestUser, text = "budget test note about a red bicycle") {
  const { data, error } = await user.client.from("items").insert({ kind: "note", user_note: text }).select("id").single();
  if (error) throw new Error(`save: ${error.message}`);
  return { itemId: data.id as string, job: await getJobForItem(data.id) };
}

/** The real queue, except that the claim hands out only the given jobs, claimed through claim_jobs's own rules by locking them here. */
async function claimOnly(jobIds: string[]): Promise<ClaimedJob[]> {
  const claimed: ClaimedJob[] = [];
  for (const id of jobIds) {
    const lockToken = randomUUID();
    const now = new Date().toISOString();
    const { data, error } = await admin
      .from("jobs")
      .update({ status: "running", attempts: 1, locked_at: now, claimed_at: now, lock_token: lockToken })
      .eq("id", id)
      .eq("status", "queued")
      .select("id, user_id, item_id, kind, attempts, max_attempts, priority")
      .single();
    if (error) throw new Error(`claim: ${error.message}`);
    claimed.push({ jobId: data.id, userId: data.user_id, itemId: data.item_id, kind: data.kind, attempts: data.attempts, maxAttempts: data.max_attempts, lockToken, priority: data.priority });
  }
  return claimed;
}

function queueOf(jobs: ClaimedJob[]): Queue {
  const real = createQueue(admin);
  return { ...real, claimJobs: async ({ limit }) => jobs.splice(0, limit) };
}

describe("the worker against the real functions", () => {
  it("holds the job of a user at the ceiling and describes the other user's, in the same round", async () => {
    await setSpend(a, 1 * DOLLAR);
    const alices = await saveNote(a);
    const bobs = await saveNote(b);
    const jobs = await claimOnly([alices.job.id, bobs.job.id]);
    const { ai, meter } = fakeAi();

    const result = await runWorker(
      { queue: queueOf(jobs), createAi: () => ai, readBudget: () => ceilings(0.5), now: Date.now, log: () => {}, enrichers: NOTES_ONLY },
      { runConcurrency: 2 },
    );

    expect(result).toMatchObject({ status: "ok", claimed: 2, done: 1, released: 1 });
    expect(meter.describe).toHaveLength(1);
    expect(await itemStatus(bobs.itemId)).toBe("ready");
    expect(await itemStatus(alices.itemId)).toBe("pending");
    const held = await getJob(alices.job.id);
    expect(held).toMatchObject({ status: "queued", attempts: 0, last_error: "ai_ceiling_user", lock_token: null });
    const midnight = new Date();
    expect(Date.parse(held.run_after)).toBe(Date.UTC(midnight.getUTCFullYear(), midnight.getUTCMonth(), midnight.getUTCDate() + 1));
  });

  it(`lets at most ${DEFAULT_WORKER_OPTIONS.perUserConcurrency} jobs that checked at the same moment pass the ceiling, by no more than they cost, and refuses the next`, async () => {
    // One job first, to learn what a job of this note costs with the fake models.
    const probe = await saveNote(a);
    const [probeJob] = await claimOnly([probe.job.id]);
    const { ai, meter } = fakeAi();
    expect(await processJob(probeJob, { queue: createQueue(admin), ai, budget: ceilings(1000), log: () => {}, now: Date.now, enrichers: NOTES_ONLY }, 60_000)).toBe("done");
    const perJob = (meter.describe[0].inputTokens + meter.describe[0].outputTokens + (meter.embed[0]?.tokens ?? 0)) / DOLLAR;
    expect(perJob).toBeGreaterThan(0);

    // Just under the ceiling, then as many jobs as one user may run at once, checked side by side.
    const ceiling = 0.5;
    await setSpend(a, Math.round((ceiling - perJob / 10) * DOLLAR));
    const saved = await Promise.all(Array.from({ length: DEFAULT_WORKER_OPTIONS.perUserConcurrency }, () => saveNote(a)));
    const together = await claimOnly(saved.map((note) => note.job.id));
    const run = createRunState();
    const outcomes = await Promise.all(
      together.map((job) => processJob(job, { queue: createQueue(admin), ai, budget: ceilings(ceiling), log: () => {}, now: Date.now, enrichers: NOTES_ONLY, run }, 60_000)),
    );
    // The describe checks of both ran before either wrote: both pass, and
    // each embed is made without a check (threat 110).
    expect(outcomes.filter((outcome) => outcome === "done")).toHaveLength(together.length);

    const { data } = await admin.from("usage").select("ai_input_tokens, ai_output_tokens, embedding_tokens").eq("user_id", a.id).eq("day", utcDay()).single();
    const spent = (Number(data!.ai_input_tokens) + Number(data!.ai_output_tokens) + Number(data!.embedding_tokens)) / DOLLAR;
    expect(spent).toBeGreaterThan(ceiling);
    expect(spent - ceiling).toBeLessThanOrEqual(DEFAULT_WORKER_OPTIONS.perUserConcurrency * perJob);

    // The next job is held.
    const next = await saveNote(a);
    const [nextJob] = await claimOnly([next.job.id]);
    expect(await processJob(nextJob, { queue: createQueue(admin), ai, budget: ceilings(ceiling), log: () => {}, now: Date.now, enrichers: NOTES_ONLY }, 60_000)).toBe("released");
    expect(await getJob(next.job.id)).toMatchObject({ last_error: "ai_ceiling_user", attempts: 0 });
  });
});

describe("AI credit that has run out (USE-38)", () => {
  it("is one bit that every signed-in user sees: the latest 'cannot pay' of any user newer than the latest answered call of any user", async () => {
    expect(await forMe(a)).toEqual(own(0));
    // Bob's job meets "cannot pay": everyone sees it.
    await credit(true, b);
    expect(await forMe(a)).toEqual(own(0, true));
    expect(await forMe(b)).toEqual(own(0, true));
    // Alice's job then has a call answered: the credit is back, for everyone.
    await credit(false, a);
    expect(await forMe(a)).toEqual(own(0));
    expect(await forMe(b)).toEqual(own(0));
    // And out again, from Alice's own row this time.
    await credit(true, a);
    expect(await forMe(b)).toEqual(own(0, true));
  });

  it("writes only the job's own user's row, one row per user, keeping the other time", async () => {
    // Two fresh accounts, so no earlier test's row is in the way.
    const [c, d] = await Promise.all([1, 2].map(() => createAccount(`budget-credit-${randomUUID()}@example.test`)));
    try {
      const record = async (user: string, out: boolean) => expect((await admin.rpc("record_ai_credit", { p_user_id: user, p_out: out })).error).toBeNull();
      await record(d, true);
      await record(c, false);
      await record(c, true);
      const rows = await sql`select user_id, out_at is not null as has_out, ok_at is not null as has_ok from private.ai_credit_events where user_id in (${c}, ${d}) order by user_id = ${c} desc`;
      expect(rows.map((row) => ({ ...row }))).toEqual([
        { user_id: c, has_out: true, has_ok: true },
        { user_id: d, has_out: true, has_ok: false },
      ]);
      // D's row is not touched by C's writes.
      const [before] = await sql`select out_at, ok_at from private.ai_credit_events where user_id = ${d}`;
      await record(c, false);
      const [after] = await sql`select out_at, ok_at from private.ai_credit_events where user_id = ${d}`;
      expect({ ...after }).toEqual({ ...before });
    } finally {
      await Promise.all([c, d].map((id) => admin.auth.admin.deleteUser(id)));
    }
  });

  it("goes with its account", async () => {
    const email = `budget-credit-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    const { error } = await admin.rpc("record_ai_credit", { p_user_id: id, p_out: true });
    expect(error).toBeNull();
    expect((await forMe(a))[0].credit_out).toBe(true);
    await admin.auth.admin.deleteUser(id);
    const [{ n }] = await sql`select count(*)::int as n from private.ai_credit_events where user_id = ${id}`;
    expect(n).toBe(0);
  });

  it("refuses an unset choice, and a record with no user", async () => {
    for (const args of [{ p_user_id: a.id, p_out: null }, { p_user_id: null, p_out: true }]) {
      const { error } = await admin.rpc("record_ai_credit", args);
      expect(error?.code).toBe("22023");
    }
  });

  it("is recorded by a worker run whose describe call is answered 402, leaving the item waiting with its attempt and nobody's count raised", async () => {
    const before = await forMe(a);
    const note = await saveNote(a);
    const { ai } = fakeAi(["account"]);
    const result = await runWorker({ queue: queueOf(await claimOnly([note.job.id])), createAi: () => ai, readBudget: () => ceilings(1000), now: Date.now, log: () => {}, enrichers: NOTES_ONLY });
    expect(result).toMatchObject({ status: "ai_config", released: 1 });
    expect(await itemStatus(note.itemId)).toBe("pending");
    expect(await getJob(note.job.id)).toMatchObject({ status: "queued", attempts: 0, last_error: "ai_config" });
    expect(await forMe(a)).toEqual(own(0, true));
    expect(await forMe(b)).toEqual(own(0, true));
    // Nothing was billed, so no one's ceiling moved.
    expect((await forMe(a))[0].input_tokens).toBe(before[0].input_tokens);

    // Credit added: the next run's call is answered, the item is read, and the record goes.
    await admin.from("jobs").update({ run_after: new Date().toISOString() }).eq("id", note.job.id);
    const { ai: paid } = fakeAi();
    const next = await runWorker({ queue: queueOf(await claimOnly([note.job.id])), createAi: () => paid, readBudget: () => ceilings(1000), now: Date.now, log: () => {}, enrichers: NOTES_ONLY });
    expect(next).toMatchObject({ status: "ok", done: 1 });
    expect(await itemStatus(note.itemId)).toBe("ready");
    expect((await forMe(b))[0].credit_out).toBe(false);
  });
});

describe("an item saved at the ceiling waits, and is described the next day", () => {
  it("stays pending with its attempt, and is described once the day has turned", async () => {
    await setSpend(a, 1 * DOLLAR);
    const note = await saveNote(a);
    expect(await itemStatus(note.itemId)).toBe("pending");

    const { ai } = fakeAi();
    const first = await runWorker({ queue: queueOf(await claimOnly([note.job.id])), createAi: () => ai, readBudget: () => ceilings(0.5), now: Date.now, log: () => {}, enrichers: NOTES_ONLY });
    expect(first).toMatchObject({ released: 1, done: 0 });
    expect(await itemStatus(note.itemId)).toBe("pending");
    expect(await getJob(note.job.id)).toMatchObject({ status: "queued", attempts: 0, last_error: "ai_ceiling_user" });

    // The next day: today's spend becomes yesterday's, and the job is due.
    await admin.from("usage").delete().eq("user_id", a.id).eq("day", utcDay(-1));
    const moved = await admin.from("usage").update({ day: utcDay(-1) }).eq("user_id", a.id).eq("day", utcDay());
    expect(moved.error).toBeNull();
    await admin.from("jobs").update({ run_after: new Date().toISOString() }).eq("id", note.job.id);

    const second = await runWorker({ queue: queueOf(await claimOnly([note.job.id])), createAi: () => ai, readBudget: () => ceilings(0.5), now: Date.now, log: () => {}, enrichers: NOTES_ONLY });
    expect(second).toMatchObject({ status: "ok", done: 1 });
    expect(await itemStatus(note.itemId)).toBe("ready");
  });
});
