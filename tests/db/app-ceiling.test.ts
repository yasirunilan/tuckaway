import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import type { BudgetSettings } from "@/lib/ai/budget";
import { createRunState, processJob } from "@/lib/worker/enrich";
import { createQueue, type ClaimedJob, type Queue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { admin, anon, blockedBy, createUserWithData, deleteUser, parkQueuedJobs, sealedItem, type TestUser } from "./helpers";
import { deleteNotes, getJob, getJobForItem, itemStatus, NOTES_ONLY } from "./queue-helpers";

// USE-100: the whole app's daily AI ceiling, in the database.
// ai_admit_job is the worker's check just before a paid call (service role
// only): the job's own user's line, then the sum of every account's spend
// today against the app's ceiling, with every other running job counted at R.
// ai_check_app is the same reading after a job spent. Both write what they
// found on the job's own user's row of private.ai_credit_events, and
// ai_budget_for_me turns the latest of today into bits for everyone.
// Prices are $1 per million tokens of every kind.
//
// The whole app's spend includes every account on the stack, so each test
// works from the spend already there today (`base`). The file runs alone
// (tests/db/stack-alone.json): the marks it sets are read across accounts.

let a: TestUser;
let b: TestUser;
const sql = postgres(inject("supabase").dbUrl, { max: 2, onnotice: () => {} });

const DOLLAR = 1_000_000;
const PRICES = { p_price_input: 1, p_price_output: 1, p_price_embed: 1 };

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("app-alice"), createUserWithData("app-bob")]);
  await parkQueuedJobs(a, b);
});

beforeEach(async () => {
  await admin.from("usage").delete().in("user_id", [a.id, b.id]);
  await clearMarks();
});

afterEach(async () => {
  await deleteNotes(a, b);
  await clearMarks();
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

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

/** What these tests wrote of the whole app: nothing of theirs is left for another file to read. */
async function clearMarks() {
  await sql`update private.ai_credit_events set app_level = null, app_checked_at = null, app_held_at = null, quota_at = null where user_id in (${a.id}, ${b.id})`;
}

/** Every account's spend today, in dollars, at $1 per million tokens. */
async function appSpend(): Promise<number> {
  const [row] = await sql`select coalesce(sum(ai_input_tokens + ai_output_tokens + embedding_tokens), 0)::bigint as tokens from public.usage where day = (now() at time zone 'utc')::date`;
  return Number(row.tokens) / DOLLAR;
}

async function setSpend(user: TestUser, tokens: number) {
  const { error } = await admin
    .from("usage")
    .upsert({ user_id: user.id, day: new Date().toISOString().slice(0, 10), ai_input_tokens: tokens, ai_output_tokens: 0, embedding_tokens: 0 }, { onConflict: "user_id,day" });
  if (error) throw new Error(`set spend: ${error.message}`);
}

/** A note saved by its owner, and its job claimed as claim_jobs would: running, with a lock of its own. */
async function claimedNote(user: TestUser, priority: 0 | 1 = 0): Promise<ClaimedJob & { itemId: string }> {
  const item = await user.client.from("items").insert(await sessionRow(user.id, { kind: "note", user_note: "app ceiling note about a green kite" })).select("id").single();
  if (item.error) throw new Error(`save: ${item.error.message}`);
  const job = await getJobForItem(item.data.id);
  const lockToken = randomUUID();
  const now = new Date().toISOString();
  const claimed = await admin
    .from("jobs")
    .update({ status: "running", attempts: 1, locked_at: now, claimed_at: now, lock_token: lockToken, priority })
    .eq("id", job.id)
    .select("id, user_id, item_id, kind, attempts, max_attempts, priority")
    .single();
  if (claimed.error) throw new Error(`claim: ${claimed.error.message}`);
  const row = claimed.data;
  return { jobId: row.id, userId: row.user_id, itemId: row.item_id, kind: row.kind, attempts: row.attempts, maxAttempts: row.max_attempts, lockToken, priority: row.priority };
}

/** Other jobs running on the stack, besides the given ones. */
async function othersRunning(mine: string[]): Promise<number> {
  const [row] = await sql`select count(*)::int as n from public.jobs where status = 'running' and not (id = any(${mine}::uuid[]))`;
  return row.n;
}

type Admit = { userCeiling?: number; appCeiling: number; reserve?: number; pending?: { input: number; output: number; embed: number } };

async function admit(job: ClaimedJob, options: Admit, as: { userId?: string; lockToken?: string } = {}) {
  const { data, error } = await admin.rpc("ai_admit_job", {
    p_user_id: as.userId ?? job.userId,
    p_job_id: job.jobId,
    p_lock_token: as.lockToken ?? job.lockToken,
    p_pending_input: options.pending?.input ?? 0,
    p_pending_output: options.pending?.output ?? 0,
    p_pending_embed: options.pending?.embed ?? 0,
    ...PRICES,
    p_user_ceiling: options.userCeiling ?? 1000,
    p_app_ceiling: options.appCeiling,
    p_reserve: options.reserve ?? 0,
  });
  if (error) throw new Error(`ai_admit_job: ${error.message}`);
  return data as string;
}

async function checkApp(user: TestUser, appCeiling: number, reserve = 0) {
  const { data, error } = await admin.rpc("ai_check_app", { p_user_id: user.id, ...PRICES, p_app_ceiling: appCeiling, p_reserve: reserve });
  if (error) throw new Error(`ai_check_app: ${error.message}`);
  return data as string;
}

type Bits = { app_paused: boolean; app_held_imports: boolean; app_quota: boolean };

async function bitsFor(user: TestUser): Promise<Bits & { input_tokens: number }> {
  const { data, error } = await user.client.rpc("ai_budget_for_me");
  if (error) throw new Error(`ai_budget_for_me: ${error.message}`);
  const [row] = data as (Bits & { input_tokens: number })[];
  return { input_tokens: row.input_tokens, app_paused: row.app_paused, app_held_imports: row.app_held_imports, app_quota: row.app_quota };
}

async function marks(user: TestUser) {
  const [row] = await sql`select app_level, app_checked_at, app_held_at, quota_at from private.ai_credit_events where user_id = ${user.id}`;
  // No row yet: nothing written.
  return row ?? { app_level: null, app_checked_at: null, app_held_at: null, quota_at: null };
}

// Rounded to six places, as the tests' spend is whole tokens at $1 a million.
const dollars = (value: number) => Math.round(value * DOLLAR) / DOLLAR;

describe("ai_admit_job", () => {
  it("sums every account's spend: Alice under her own ceiling is held when the app is at its ceiling", async () => {
    const base = await appSpend();
    await setSpend(a, 0.1 * DOLLAR);
    await setSpend(b, 0.3 * DOLLAR);
    const job = await claimedNote(a);
    const others = await othersRunning([job.jobId]);
    expect(others, "nothing else runs while this file holds the stack").toBe(0);
    const ceiling = dollars(base + 0.4);
    // Her own ceiling of $0.50 is far off; the app's $0.40 above the rest is reached.
    expect(await admit(job, { userCeiling: 0.5, appCeiling: ceiling })).toBe("app");
    // One token under the line is open: the sum is exact.
    expect(await admit(job, { userCeiling: 0.5, appCeiling: dollars(ceiling + 0.000001) })).toBe("open");
    // And without Bob's spend it would be open: his row is in the sum.
    await setSpend(b, 0);
    expect(await admit(job, { userCeiling: 0.5, appCeiling: ceiling })).toBe("open");
  });

  it("answers the user's own ceiling first", async () => {
    const base = await appSpend();
    await setSpend(a, 0.5 * DOLLAR);
    const job = await claimedNote(a);
    expect(await admit(job, { userCeiling: 0.5, appCeiling: dollars(base + 0.5) })).toBe("user");
    // A user's verdict writes nothing of the app.
    expect(await marks(a)).toMatchObject({ app_level: null });
  });

  it("counts the job's pending tokens", async () => {
    const base = await appSpend();
    const job = await claimedNote(a);
    expect(await admit(job, { appCeiling: dollars(base + 0.2), pending: { input: 100_000, output: 100_000, embed: 0 } })).toBe("app");
    expect(await admit(job, { appCeiling: dollars(base + 0.2), pending: { input: 100_000, output: 99_999, embed: 0 } })).toBe("open");
  });

  it("holds background work from 80% of the app's ceiling, and nothing else", async () => {
    const base = await appSpend();
    const ceiling = dollars(base + 1);
    await setSpend(b, 0.8 * DOLLAR);
    const imported = await claimedNote(a, 1);
    const saved = await claimedNote(a, 0);
    expect(await admit(imported, { appCeiling: ceiling })).toBe("app_background");
    expect(await admit(saved, { appCeiling: ceiling })).toBe("open");
    await setSpend(b, 0.8 * DOLLAR - 1);
    expect(await admit(imported, { appCeiling: ceiling })).toBe("open");
  });

  it("counts every other admitted job still running at R, of any account, and never the job itself", async () => {
    const base = await appSpend();
    const ceiling = dollars(base + 0.5);
    const mine = await claimedNote(a);
    const theirs = await claimedNote(b);
    // Bob's job is claimed but not admitted: it reserves nothing (QA's finding on PR #116).
    expect(await admit(mine, { appCeiling: ceiling, reserve: 0.5 })).toBe("open");
    // Mine is admitted now, and reserves R for Bob's admission, never for its own.
    expect(await admit(theirs, { appCeiling: ceiling, reserve: 0.5 })).toBe("app_busy");
    expect(await admit(theirs, { appCeiling: ceiling, reserve: 0.499999 })).toBe("open");
    expect(await admit(mine, { appCeiling: ceiling, reserve: 0.5 })).toBe("app_busy");
    // A new claim of the same job is a new lock: the old admission no longer counts.
    await admin.from("jobs").update({ lock_token: randomUUID() }).eq("id", theirs.jobId);
    expect(await admit(mine, { appCeiling: ceiling, reserve: 0.5 })).toBe("open");
    // Once a job ends, it no longer counts.
    const bobs = await claimedNote(b);
    expect(await admit(bobs, { appCeiling: ceiling, reserve: 0.4 })).toBe("open");
    expect(await admit(mine, { appCeiling: ceiling, reserve: 0.5 })).toBe("app_busy");
    await admin.from("jobs").update({ status: "done", locked_at: null, lock_token: null }).eq("id", bobs.jobId);
    expect(await admit(mine, { appCeiling: ceiling, reserve: 0.5 })).toBe("open");
  });

  it("tells everyone the ceiling is reached when the room left is taken by jobs in flight", async () => {
    const base = await appSpend();
    const ceiling = dollars(base + 0.5);
    const mine = await claimedNote(a);
    const theirs = await claimedNote(b);
    expect(await admit(theirs, { appCeiling: ceiling, reserve: 0.5 })).toBe("open");
    expect((await bitsFor(b)).app_paused).toBe(false);
    expect(await admit(mine, { appCeiling: ceiling, reserve: 0.5 })).toBe("app_busy");
    expect(await bitsFor(b)).toMatchObject({ app_paused: true, app_held_imports: true });
    expect((await marks(a)).app_held_at).not.toBeNull();
    // The check after Bob's job ended finds room again, and says so.
    await admin.from("jobs").update({ status: "done", locked_at: null, lock_token: null }).eq("id", theirs.jobId);
    expect(await checkApp(b, ceiling, 0.5)).toBe("open");
    expect((await bitsFor(a)).app_paused).toBe(false);
  });

  it("counts admitted jobs in flight in the check after a round, too", async () => {
    const base = await appSpend();
    const ceiling = dollars(base + 0.5);
    const theirs = await claimedNote(b);
    expect(await checkApp(a, ceiling, 0.5)).toBe("open");
    expect(await admit(theirs, { appCeiling: ceiling, reserve: 0.5 })).toBe("open");
    expect(await checkApp(a, ceiling, 0.5)).toBe("app");
    expect(await checkApp(a, ceiling, 0.39)).toBe("open");
    expect(await checkApp(a, ceiling, 0.4)).toBe("app_background");
  });

  it("answers stale for another claim's token, or for another account's id, and writes nothing", async () => {
    const base = await appSpend();
    const job = await claimedNote(a);
    expect(await admit(job, { appCeiling: base }, { lockToken: randomUUID() })).toBe("stale");
    expect(await admit(job, { appCeiling: base }, { userId: b.id })).toBe("stale");
    expect(await marks(a)).toMatchObject({ app_level: null });
    expect(await marks(b)).toMatchObject({ app_level: null });
  });

  it("writes what it found on the job's own user's row only", async () => {
    const base = await appSpend();
    await setSpend(b, 0.2 * DOLLAR);
    const job = await claimedNote(a);
    expect(await admit(job, { appCeiling: dollars(base + 0.2) })).toBe("app");
    expect(await marks(a)).toMatchObject({ app_level: 2 });
    expect((await marks(a))!.app_held_at).not.toBeNull();
    expect(await marks(b)).toMatchObject({ app_level: null, app_held_at: null });
  });

  it.each([
    ["a negative reserve", { p_reserve: -1 }],
    ["a reserve over 1000", { p_reserve: 1001 }],
    ["no app ceiling", { p_app_ceiling: null }],
    ["an app ceiling over 1000", { p_app_ceiling: 1000.01 }],
    ["a negative pending count", { p_pending_input: -1 }],
  ])("refuses %s", async (_name, change) => {
    const job = await claimedNote(a);
    const { error } = await admin.rpc("ai_admit_job", {
      p_user_id: job.userId,
      p_job_id: job.jobId,
      p_lock_token: job.lockToken,
      p_pending_input: 0,
      p_pending_output: 0,
      p_pending_embed: 0,
      ...PRICES,
      p_user_ceiling: 1,
      p_app_ceiling: 1,
      p_reserve: 0,
      ...change,
    });
    expect(error?.code).toBe("22023");
  });
});

describe("what every signed-in user is told", () => {
  it("Bob learns that reading is paused for everyone after Alice's job was held, with his own counts only, and it clears at the next open admission", async () => {
    const base = await appSpend();
    await setSpend(a, 0.3 * DOLLAR);
    await setSpend(b, 0.01 * DOLLAR);
    const job = await claimedNote(a);
    expect(await bitsFor(b)).toEqual({ input_tokens: 0.01 * DOLLAR, app_paused: false, app_held_imports: false, app_quota: false });

    expect(await admit(job, { appCeiling: dollars(base + 0.31) })).toBe("app");
    // A bit, never a total: Bob sees his own counts.
    expect(await bitsFor(b)).toEqual({ input_tokens: 0.01 * DOLLAR, app_paused: true, app_held_imports: true, app_quota: false });

    // The ceiling raised: the next admission, for anyone, clears it.
    expect(await admit(job, { appCeiling: dollars(base + 10) })).toBe("open");
    expect(await bitsFor(b)).toMatchObject({ app_paused: false, app_held_imports: false });
  });

  it("at 80%: only imported images are held", async () => {
    const base = await appSpend();
    await setSpend(a, 0.8 * DOLLAR);
    expect(await checkApp(a, dollars(base + 1))).toBe("app_background");
    expect(await bitsFor(b)).toMatchObject({ app_paused: false, app_held_imports: true });
  });

  it("ai_check_app: the latest reading of today, written for the user named", async () => {
    const base = await appSpend();
    await setSpend(a, 0.5 * DOLLAR);
    expect(await checkApp(b, dollars(base + 0.5))).toBe("app");
    expect(await marks(b)).toMatchObject({ app_level: 2 });
    expect(await marks(a)).toMatchObject({ app_level: null });
    expect((await bitsFor(a)).app_paused).toBe(true);
    expect(await checkApp(a, dollars(base + 5))).toBe("open");
    expect((await bitsFor(b)).app_paused).toBe(false);
  });

  it("ends with the UTC day", async () => {
    const base = await appSpend();
    await setSpend(a, 0.5 * DOLLAR);
    expect(await checkApp(a, dollars(base + 0.5))).toBe("app");
    expect((await bitsFor(b)).app_paused).toBe(true);
    await sql`update private.ai_credit_events set app_checked_at = app_checked_at - interval '1 day' where user_id = ${a.id}`;
    expect(await bitsFor(b)).toMatchObject({ app_paused: false, app_held_imports: false });
    // The day it was reached is kept, for the owner's warning (USE-108).
    expect((await marks(a))!.app_held_at).not.toBeNull();
  });

  it("the AI Gateway's own budget: told to everyone, until a job goes through fully or the UTC day ends", async () => {
    const recorded = await admin.rpc("record_ai_quota", { p_user_id: a.id });
    expect(recorded.error).toBeNull();
    expect(await bitsFor(b)).toMatchObject({ app_paused: false, app_quota: true });
    // Not credit that ran out.
    const { data } = await b.client.rpc("ai_budget_for_me");
    expect((data as { credit_out: boolean }[])[0].credit_out).toBe(false);
    // A job that went through, for anyone, ends it.
    expect((await admin.rpc("record_ai_credit", { p_user_id: b.id, p_out: false })).error).toBeNull();
    expect((await bitsFor(a)).app_quota).toBe(false);
    // And so does the day's end.
    await admin.rpc("record_ai_quota", { p_user_id: a.id });
    expect((await bitsFor(b)).app_quota).toBe(true);
    await sql`update private.ai_credit_events set quota_at = quota_at - interval '1 day', ok_at = ok_at - interval '2 days' where user_id in (${a.id}, ${b.id})`;
    expect((await bitsFor(b)).app_quota).toBe(false);
  });
});

describe("who may call what", () => {
  it.each([
    ["ai_admit_job", () => ({ p_user_id: randomUUID(), p_job_id: randomUUID(), p_lock_token: randomUUID(), p_pending_input: 0, p_pending_output: 0, p_pending_embed: 0, ...PRICES, p_user_ceiling: 1, p_app_ceiling: 1, p_reserve: 0 })],
    ["ai_check_app", () => ({ p_user_id: randomUUID(), ...PRICES, p_app_ceiling: 1, p_reserve: 0 })],
    ["record_ai_quota", () => ({ p_user_id: randomUUID() })],
  ])("%s is the service role's only", async (name, args) => {
    for (const client of [anon, a.client]) {
      const { error } = await client.rpc(name, args());
      expect(error?.code).toBe("42501");
    }
    expect(await marks(a)).toMatchObject({ app_level: null, quota_at: null });
  });
});

/** A provider that bills `tokens` input tokens for every describe call, and nothing else. */
function billing(tokens: number): AiAdapter & { described: () => number } {
  let described = 0;
  return {
    described: () => described,
    async describe(_input, call) {
      described++;
      call?.onUsage?.({ inputTokens: tokens, outputTokens: 0, embeddingTokens: 0 });
      return { status: "ok", model: "test/describe", inputTokens: tokens, outputTokens: 0, description: { title: "T", summary: "S", itemType: "note", tags: [], extractedText: "" } };
    },
    async embed() {
      return null;
    },
  };
}

const settings = (appCeilingUsd: number): BudgetSettings => ({
  userCeilingUsd: 1000,
  appCeilingUsd,
  prices: { describeInput: 1, describeOutput: 1, embed: 1 },
  typicalImageTokens: { input: 6000, output: 2000, embed: 1000 },
});

function queueOf(jobs: ClaimedJob[]): Queue {
  const real = createQueue(admin);
  return { ...real, claimJobs: async ({ limit }) => jobs.splice(0, limit) };
}

/** R at $1 a million tokens: the job bound in dollars. */
const R = (240_000 + 24_000 + 9_200) / DOLLAR;

describe("two accounts saving at the same moment near the ceiling (Done when, line 5)", () => {
  it("one job alone just under the line is admitted, and passes it by no more than its own cost", async () => {
    const base = await appSpend();
    const ceiling = dollars(base + 0.001);
    const job = await claimedNote(a);
    const ai = billing(0.15 * DOLLAR);
    expect(await processJob(job, { queue: createQueue(admin), ai, budget: settings(ceiling), log: () => {}, now: Date.now, enrichers: NOTES_ONLY }, 60_000)).toBe("done");
    expect(ai.described()).toBe(1);
    const after = await appSpend();
    expect(after).toBeGreaterThan(ceiling);
    expect(after).toBeLessThan(ceiling + R);
  });

  // The lock's own test is "the admission lock (USE-129)", which can't miss.
  // This one checks what the worker does with the job it holds.
  it("jobs of two accounts checked at once cannot together pass it by more than R, and one of them is read, every time", async () => {
    const held: string[] = [];
    for (let round = 0; round < 8; round++) {
      await admin.from("usage").delete().in("user_id", [a.id, b.id]);
      const base = await appSpend();
      // Just under the line, and each job bills 0.6 R: two together would pass ceiling + R.
      const ceiling = dollars(base + 0.001);
      const jobs = await Promise.all([claimedNote(a), claimedNote(b)]);
      const ai = billing(Math.round(0.6 * R * DOLLAR));
      const run = createRunState();
      const outcomes = await Promise.all(jobs.map((job) => processJob(job, { queue: createQueue(admin), ai, budget: settings(ceiling), log: () => {}, now: Date.now, enrichers: NOTES_ONLY, run }, 60_000)));
      const after = await appSpend();
      expect(after, `round ${round}`).toBeLessThan(ceiling + R);
      // Admissions are one at a time, so the first is read and the other held (QA's finding on PR #116).
      expect(outcomes.filter((outcome) => outcome === "done"), `round ${round}`).toHaveLength(1);
      for (const [index, outcome] of outcomes.entries()) {
        if (outcome === "released") held.push((await getJob(jobs[index].jobId)).last_error ?? "");
      }
      await deleteNotes(a, b);
    }
    // What held the other was the first one's reservation, or its spend once it had ended.
    expect(held).toHaveLength(8);
    for (const code of held) expect(["ai_ceiling_app_busy", "ai_ceiling_app"]).toContain(code);
  });
});

// QA's finding 1 on PR #116: two jobs claimed together each reserved R for
// the other, both were held, the next run claimed the same pair, and nobody
// was told. Default prices and concurrency, $0.98 of $1.00 spent.
describe("QA's repro: $0.98 of $1.00, three accounts each with one note, four runs", () => {
  const real = (appCeilingUsd: number): BudgetSettings => ({
    userCeilingUsd: 0.1,
    appCeilingUsd,
    prices: { describeInput: 0.1, describeOutput: 0.5, embed: 0.02 },
    typicalImageTokens: { input: 6000, output: 2000, embed: 1000 },
  });
  let c: TestUser;
  let d: TestUser;

  beforeAll(async () => {
    [c, d] = await Promise.all([createUserWithData("app-carol"), createUserWithData("app-dave")]);
    await parkQueuedJobs(c, d);
  });

  afterAll(async () => {
    await sql`update private.ai_credit_events set app_level = null, app_checked_at = null, app_held_at = null where user_id in (${c.id}, ${d.id})`;
    await Promise.all([deleteUser(c), deleteUser(d)]);
  });

  /** Total spend today at the default prices, in dollars. */
  async function spendAtDefaults(): Promise<number> {
    const [row] = await sql`select coalesce(sum(ai_input_tokens * 0.1 + ai_output_tokens * 0.5 + embedding_tokens * 0.02), 0)::float8 / 1000000 as usd from public.usage where day = (now() at time zone 'utc')::date`;
    return row.usd;
  }

  async function at98() {
    await admin.from("usage").delete().in("user_id", [a.id, b.id, c.id, d.id]);
    const base = await spendAtDefaults();
    // $0.98 in all, on Dave's row: no one with a note is at their own $0.10.
    await sql`insert into public.usage (user_id, day, ai_input_tokens) values (${d.id}, (now() at time zone 'utc')::date, ${Math.round((0.98 - base) * 10 * DOLLAR)})`;
  }

  async function notes() {
    const ids: string[] = [];
    for (const owner of [a, b, c]) {
      const item = await owner.client.from("items").insert(await sessionRow(owner.id, { kind: "note", user_note: "app ceiling note about a yellow boat" })).select("id").single();
      if (item.error) throw new Error(`save: ${item.error.message}`);
      ids.push(item.data.id);
    }
    return ids;
  }

  it("each run either reads a job or tells everyone why it waits, and no pair stays stuck", async () => {
    await at98();
    const ids = await notes();
    // A small note bills a few thousand tokens, about $0.001.
    const ai = billing(2000);
    for (let run = 0; run < 4; run++) {
      const before = ai.described();
      const lines: Record<string, unknown>[] = [];
      await runWorker({ queue: createQueue(admin), createAi: () => ai, readBudget: () => real(1), now: Date.now, log: (line) => lines.push(line), enrichers: NOTES_ONLY });
      const read = ai.described() - before;
      const paused = (await bitsFor(d)).app_paused;
      const waiting = (await Promise.all(ids.map(itemStatus))).filter((status) => status === "pending").length;
      if (waiting > 0) expect(read > 0 || paused, `run ${run}: read ${read}, paused ${paused}`).toBe(true);
      if (read === 0 && waiting > 0) expect(lines).toContainEqual({ event: "ai_app_ceiling" });
    }
    // At about $0.001 each, all three fit under $1.00: none is left waiting.
    expect(await Promise.all(ids.map(itemStatus))).toEqual(["ready", "ready", "ready"]);
    expect(await spendAtDefaults()).toBeLessThan(1);
  }, 120_000);

  it("at the ceiling itself, says so to everyone and in the log, and reads nothing", async () => {
    await at98();
    await sql`update public.usage set ai_input_tokens = ai_input_tokens + ${0.03 * 10 * DOLLAR} where user_id = ${d.id} and day = (now() at time zone 'utc')::date`;
    const ids = await notes();
    const ai = billing(2000);
    const lines: Record<string, unknown>[] = [];
    await runWorker({ queue: createQueue(admin), createAi: () => ai, readBudget: () => real(1), now: Date.now, log: (line) => lines.push(line), enrichers: NOTES_ONLY });
    expect(ai.described()).toBe(0);
    expect((await bitsFor(c)).app_paused).toBe(true);
    expect(lines).toContainEqual({ event: "ai_app_ceiling" });
    expect(await Promise.all(ids.map(itemStatus))).toEqual(["pending", "pending", "pending"]);
    for (const id of ids) await admin.from("items").delete().eq("id", id);
  }, 60_000);
});

// USE-129: the admission lock, tested so that it cannot be missed. Alice's
// admission is answered and held open in a transaction (H); Bob's (W) must
// then wait for H on the advisory lock, and once H commits, count Alice's job
// at R. Without the lock, or with it shared, tried or keyed per account, W
// answers at once; with the lock after the read, W waits but reads from
// before H committed, and answers open. Two accounts, so that the admission
// lock is the only lock the two share: one account's two admissions would
// also wait on its own row of private.ai_credit_events.
describe("the admission lock (USE-129)", () => {
  it("a second admission waits for one held open, then counts it", async () => {
    // H, W and the watcher each hold a connection at once; the file's `sql` has two.
    const own = postgres(inject("supabase").dbUrl, { max: 3, onnotice: () => {} });
    let commitH = () => {};
    let held: Promise<unknown> = Promise.resolve();
    let waiting: Promise<unknown> = Promise.resolve();
    try {
      const base = await appSpend();
      const ceiling = dollars(base + 0.5);
      const reserve = 0.5;
      const mine = await claimedNote(a);
      const theirs = await claimedNote(b);
      expect(await othersRunning([mine.jobId, theirs.jobId])).toBe(0);
      const admission = (tx: postgres.TransactionSql, job: ClaimedJob) =>
        tx`select public.ai_admit_job(${job.userId}, ${job.jobId}, ${job.lockToken}, 0, 0, 0, 1, 1, 1, 1000, ${ceiling}, ${reserve}) as v`.then((rows) => rows[0].v as string);

      // H: Alice's admission, answered, and its transaction left open.
      const commit = new Promise<void>((resolve) => (commitH = resolve));
      let answeredH!: (value: { pid: number; answer: string }) => void;
      const h = new Promise<{ pid: number; answer: string }>((resolve) => (answeredH = resolve));
      held = own.begin(async (tx) => {
        await tx`set local lock_timeout = '20s'`;
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        answeredH({ pid: pid as number, answer: await admission(tx, mine) });
        await commit;
      });
      const first = await Promise.race([h, held.then(() => null)]);
      if (!first) throw new Error("the held admission ended before it answered");
      expect(first.answer).toBe("open");

      // W: Bob's admission, its pid handed over before it is sent.
      let startedW!: (pid: number) => void;
      const w = new Promise<number>((resolve) => (startedW = resolve));
      const answerW = own.begin(async (tx) => {
        await tx`set local lock_timeout = '20s'`;
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        startedW(pid as number);
        return admission(tx, theirs);
      });
      waiting = answerW;
      const waiter = await Promise.race([w, answerW]);
      if (typeof waiter === "string") throw new Error(`the second admission ended before it was sent: ${waiter}`);

      // W waits for H, on the advisory lock; it fails at once if W answers first.
      await blockedBy(own, waiter, first.pid, answerW, { event: "advisory", what: "the second admission" });

      // H commits: W reads after it, and counts Alice's admitted job at R.
      commitH();
      await held;
      expect(await answerW).toBe("app_busy");
    } finally {
      // H ends even when a step above failed, or every later admission in the file would wait for it.
      commitH();
      await Promise.allSettled([held, waiting]);
      await own.end();
    }
  });
});

// QA's finding 3 on PR #116: the spend and the count are read in one
// statement. A job that ends while an admission waits to read must be seen
// either as running or as spent, never as neither. The test holds the jobs
// table locked while the admission waits, ends the other job (its spend
// written in the same transaction, as release_job does), and lets go. With
// the spend read in a statement of its own before the count, the spend is
// read before the lock and the count after it, and the admission answers
// open with the day already over: this test fails (checked on purpose). A
// split that reads the jobs table first waits at the lock before either read,
// so this lock cannot tell it apart. No lock can: the first read's table locks
// are held to the end of the transaction, a plain read never waits for a row
// lock, and each statement takes its snapshot after its locks. So the next
// test pins the one statement in the function's text (USE-129).
describe("the admission's one read, while another job ends", () => {
  it("sees the ended job's spend, and never misses it", async () => {
    const side = postgres(inject("supabase").dbUrl, { max: 3, onnotice: () => {} });
    try {
      const base = await appSpend();
      const ceiling = dollars(base + 1);
      const reserve = 0.3;
      // $0.85 spent: with Bob's admitted job at R it is full; with his $0.20 spent too.
      await setSpend(a, 0.85 * DOLLAR);
      const theirs = await claimedNote(b);
      expect(await admit(theirs, { appCeiling: ceiling, reserve })).toBe("open");
      const mine = await claimedNote(a);

      let verdict: Promise<string> | undefined;
      await side.begin(async (tx) => {
        await tx`lock table public.jobs in access exclusive mode`;
        verdict = side`select public.ai_admit_job(${mine.userId}, ${mine.jobId}, ${mine.lockToken}, 0, 0, 0, 1, 1, 1, 1000, ${ceiling}, ${reserve}) as v`.then((rows) => rows[0].v as string);
        // Wait until the admission is waiting on the lock.
        for (let tries = 0; tries < 100; tries++) {
          const [row] = await side`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like '%ai_admit_job%' and pid <> pg_backend_pid()`;
          if (row.n > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        // Bob's job ends, its spend written with it.
        await tx`insert into public.usage as u (user_id, day, ai_input_tokens) values (${b.id}, (now() at time zone 'utc')::date, ${0.2 * DOLLAR})
                 on conflict (user_id, day) do update set ai_input_tokens = u.ai_input_tokens + excluded.ai_input_tokens`;
        await tx`update public.jobs set status = 'done', locked_at = null, lock_token = null where id = ${theirs.jobId}`;
      });
      // $1.05 spent with nothing in flight: the ceiling is reached.
      expect(await verdict).toBe("app");
    } finally {
      await side.end();
    }
  });

  it("reads the spend and the count in one statement, after the lock", async () => {
    const WHY =
      "the spend and the count must be one statement, one snapshot, after the lock; no lock can pause the function between two reads of the same table (USE-129)";
    const LOCK = "perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tuckaway.ai_admit_job'))";
    // The function's statements, without comments, with uniform spacing and case. Its strings hold no ";".
    const statements = async (signature: string) => {
      const [row] = await sql`select prosrc from pg_proc where oid = ${signature}::regprocedure`;
      return (row.prosrc as string)
        .replace(/--[^\n]*/g, "")
        .split(";")
        .map((statement) => statement.replace(/\s+/g, " ").trim().toLowerCase())
        .filter(Boolean);
    };
    const admission = await statements("public.ai_admit_job(uuid, uuid, uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric, numeric, numeric)");
    const indexes = (holds: (statement: string) => boolean) => admission.flatMap((statement, index) => (holds(statement) ? [index] : []));

    const spend = indexes((statement) => statement.includes("public.usage"));
    const count = indexes((statement) => statement.includes("count(") && statement.includes("public.jobs"));
    expect(spend, WHY).toHaveLength(1);
    expect(count, WHY).toEqual(spend);
    const lock = indexes((statement) => statement === LOCK);
    expect(lock, WHY).toHaveLength(1);
    expect(lock[0], WHY).toBeLessThan(spend[0]);
    // The deletion's step 4 takes the same lock, so that an admission in progress finishes before the account goes (threat 92).
    expect(await statements("private.delete_account_now(uuid)"), "private.delete_account_now's step 4 must take the admission lock, with the same key (threat 92)").toContain(LOCK);
  });
});

describe("a job held at the whole app's ceiling", () => {
  it("keeps its place and its attempt, is never failed, and is read once the day's spend is gone", async () => {
    const base = await appSpend();
    await setSpend(b, 0.4 * DOLLAR);
    const job = await claimedNote(a);
    const due = (await getJob(job.jobId)).run_after;
    const ai = billing(10);
    const ceiling = dollars(base + 0.4);

    const lines: Record<string, unknown>[] = [];
    const held = await runWorker({ queue: queueOf([job]), createAi: () => ai, readBudget: () => settings(ceiling), now: Date.now, log: (line) => lines.push(line), enrichers: NOTES_ONLY });
    expect(held).toMatchObject({ status: "ok", claimed: 1, released: 1, failed: 0 });
    expect(ai.described()).toBe(0);
    expect(await getJob(job.jobId)).toMatchObject({ status: "queued", attempts: 0, last_error: "ai_ceiling_app", lock_token: null, run_after: due });
    expect(await itemStatus(job.itemId)).toBe("pending");
    expect(lines).toContainEqual({ event: "ai_app_ceiling" });
    expect((await bitsFor(a)).app_paused).toBe(true);

    // The next UTC day, simulated: Bob's spend moves to yesterday.
    await sql`update public.usage set day = day - 1 where user_id = ${b.id} and day = (now() at time zone 'utc')::date`;
    const [again] = await sql`
      update public.jobs set status = 'running', attempts = attempts + 1, locked_at = now(), claimed_at = now(), lock_token = gen_random_uuid()
       where id = ${job.jobId} returning lock_token`;
    const read = await runWorker({
      queue: queueOf([{ ...job, attempts: 1, lockToken: again.lock_token }]),
      createAi: () => ai,
      readBudget: () => settings(ceiling),
      now: Date.now,
      log: () => {},
      enrichers: NOTES_ONLY,
    });
    expect(read).toMatchObject({ claimed: 1, done: 1 });
    expect(await itemStatus(job.itemId)).toBe("ready");
    // The check after the job wrote the app's state again.
    expect((await bitsFor(b)).app_paused).toBe(false);
  });
});

// Threat 204: the one usage writer a signed-in person can call is bounded, so
// it cannot be used to reach the whole app's ceiling.
describe("record_search_embedding, bounded", () => {
  async function searches(user: TestUser) {
    const [row] = await sql`select search_embeddings, embedding_tokens from public.usage where user_id = ${user.id} and day = (now() at time zone 'utc')::date`;
    return row ? { searches: Number(row.search_embeddings), tokens: Number(row.embedding_tokens) } : { searches: 0, tokens: 0 };
  }

  it("takes up to 1,000 tokens a call, and refuses more, adding nothing", async () => {
    expect((await a.client.rpc("record_search_embedding", { p_tokens: 1000 })).error).toBeNull();
    expect(await searches(a)).toEqual({ searches: 1, tokens: 1000 });
    const refused = await a.client.rpc("record_search_embedding", { p_tokens: 1001 });
    expect(refused.error).not.toBeNull();
    expect(await searches(a)).toEqual({ searches: 1, tokens: 1000 });
  });

  it("takes 1,000 calls a day per account, refuses the next, and never touches another account's count", async () => {
    await sql`insert into public.usage (user_id, day, search_embeddings, embedding_tokens) values (${a.id}, (now() at time zone 'utc')::date, 999, 0)`;
    expect((await a.client.rpc("record_search_embedding", { p_tokens: 3 })).error).toBeNull();
    expect(await searches(a)).toEqual({ searches: 1000, tokens: 3 });
    const refused = await a.client.rpc("record_search_embedding", { p_tokens: 3 });
    expect(refused.error).not.toBeNull();
    expect(await searches(a)).toEqual({ searches: 1000, tokens: 3 });
    // Bob's calls are his own.
    expect((await b.client.rpc("record_search_embedding", { p_tokens: 5 })).error).toBeNull();
    expect(await searches(b)).toEqual({ searches: 1, tokens: 5 });
    expect(await searches(a)).toEqual({ searches: 1000, tokens: 3 });
  });

  it("counts many calls at once exactly up to the bound", async () => {
    await sql`insert into public.usage (user_id, day, search_embeddings, embedding_tokens) values (${a.id}, (now() at time zone 'utc')::date, 990, 0)`;
    const results = await Promise.all(Array.from({ length: 20 }, () => a.client.rpc("record_search_embedding", { p_tokens: 1 })));
    expect(results.filter((result) => result.error === null)).toHaveLength(10);
    expect(await searches(a)).toEqual({ searches: 1000, tokens: 10 });
  });
});
