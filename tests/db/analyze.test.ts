import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { createAiAdapter, createAiAdapterFromConfig, type AiAdapter } from "@/lib/ai/adapter";
import type { BudgetSettings } from "@/lib/ai/budget";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { readAiConfig } from "@/lib/ai/config";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter } from "@/lib/ai/fake";
import { createFakeWeb, type FakePage } from "@/lib/fetcher/testing";
import { createLinkEnricher } from "@/lib/worker/enrichers/link";
import { enrichNote } from "@/lib/worker/enrichers/note";
import type { EnricherRegistry } from "@/lib/worker/enrichers/types";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, sealedItem, type TestUser } from "./helpers";
import { correctAs, openedContent, openedFinalUrl } from "./opened";
import { completeArgs } from "./queue-helpers";

// USE-61: "Analyze this" on a single item that was not analyzed (threat 188).
// The database function `analyze_item`, called the way the app calls it (the
// owner's own session through the database API), the route in front of it,
// and the worker that reads what it queues, against the local database, with
// fake AI and a pretend web only.
//
// A and B are two accounts. In the cross-account cases B is the one trying and
// A the one whose rows must not move. Every case also shows the call working
// for its own account, so none can pass on an empty database.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// Analyze must work with no service key in reach.
delete process.env.SUPABASE_SECRET_KEY;

const { POST: analyzeRoute } = await import("@/app/api/items/[id]/analyze/route");

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
// A second connection that holds a transaction open while the first acts.
const other = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const realFetch = globalThis.fetch;

let a: SessionUser;
let b: SessionUser;

/** A user whose seeded items are ready and who has no job. */
async function seed(name: string): Promise<SessionUser> {
  const user = await createUserWithData(name);
  const jobs = await admin.from("jobs").delete().eq("user_id", user.id);
  if (jobs.error) throw new Error(`seed: ${jobs.error.message}`);
  const ready = await admin.from("items").update({ status: "ready" }).eq("user_id", user.id);
  if (ready.error) throw new Error(`seed: ${ready.error.message}`);
  return signIn(user);
}

beforeAll(async () => {
  [a, b] = await Promise.all([seed("analyze-alice"), seed("analyze-bob")]);
}, 120_000);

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
  // A test that failed before letting its held transaction go would stall every later one.
  await Promise.allSettled(stillHeld.splice(0).map((release) => release()));
  for (const user of [a, b]) {
    // Every item a test added, with its jobs; the seeded ones stay, ready.
    await sql`delete from public.items where user_id = ${user.id} and id not in (${user.itemId}, ${user.imageItemId})`;
    await sql`update public.items set status = 'ready', skip_ai = false where user_id = ${user.id}`;
    await sql`delete from public.jobs where user_id = ${user.id}`;
    await sql`delete from public.user_settings where user_id = ${user.id}`;
    await sql`delete from public.usage where user_id = ${user.id}`;
    await sql`delete from public.queue_served where user_id = ${user.id}`;
  }
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await Promise.all([sql.end(), other.end()]);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The owner's own call through the database API, as the app makes it. */
async function analyze(user: TestUser, itemId: string): Promise<string> {
  const { data, error } = await user.client.rpc("analyze_item", { p_item_id: itemId });
  if (error) throw new Error(`analyze_item: ${error.code} ${error.message}`);
  return data as string;
}

async function retry(user: TestUser, itemId: string): Promise<string> {
  const { data, error } = await user.client.rpc("retry_item", { p_item_id: itemId });
  if (error) throw new Error(`retry_item: ${error.code} ${error.message}`);
  return data as string;
}

/** The owner's own write through the database API, as any session could make it. */
async function setSetting(user: TestUser, value: boolean) {
  const { error } = await user.client.from("user_settings").upsert({ skip_ai_by_default: value }, { onConflict: "user_id" });
  if (error) throw new Error(`setting: ${error.code} ${error.message}`);
}

/** Make the user's queued jobs not due for a year, so no worker here claims them by surprise. */
async function park(user: TestUser) {
  await sql`update public.jobs set run_after = now() + interval '1 year' where user_id = ${user.id} and status = 'queued'`;
}

/** Due now: for the tests that run a worker on them. */
async function makeDue(user: TestUser) {
  await sql`update public.jobs set run_after = now() - interval '1 second' where user_id = ${user.id} and status = 'queued'`;
}

type Kind = "note" | "link" | "image";

/** A row for `user`'s own session to insert, its link and note sealed with the account's key as the app saves them (USE-143). */
async function ownRow(user: TestUser, row: Record<string, unknown>): Promise<Record<string, unknown>> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the session's insert names no user: the database fills it in
  const { user_id, ...sealed } = await sealedItem({ ...row, user_id: user.id });
  return sealed;
}

/** An item the owner saved with "Don't analyze" on, with their own session: ready, marked, no job. */
async function markedAtSave(user: TestUser, kind: Kind = "note", extra: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  const payload = kind === "note" ? { user_note: "a note kept from the AI" } : kind === "link" ? { source_url: "https://example.com/kept" } : { file_path: `${user.id}/${id}.png` };
  const { error } = await user.client.from("items").insert(await ownRow(user, { id, kind, skip_ai: true, ...payload, ...extra }));
  if (error) throw new Error(`marked item: ${error.code} ${error.message}`);
  return id;
}

/** An item saved to be analyzed, then stopped while it waited when the owner turned the setting on (USE-54). The setting is left on. */
async function stoppedBySetting(user: TestUser): Promise<string> {
  const id = randomUUID();
  const { error } = await user.client.from("items").insert(await ownRow(user, { id, kind: "note", user_note: "stopped while waiting" }));
  if (error) throw new Error(`stopped item: ${error.code} ${error.message}`);
  await park(user);
  await setSetting(user, true);
  return id;
}

/** A failed item with one failed job, written directly so no job is ever due. */
async function failedItem(user: TestUser): Promise<string> {
  const id = randomUUID();
  const inserted = await admin.from("items").insert(await sealedItem({ id, user_id: user.id, kind: "note", user_note: "failed note", skip_ai: true }));
  if (inserted.error) throw new Error(`failed item: ${inserted.error.message}`);
  const failed = await admin.from("items").update({ status: "failed", skip_ai: false }).eq("id", id).eq("user_id", user.id);
  if (failed.error) throw new Error(`failed item: ${failed.error.message}`);
  const job = await admin.from("jobs").insert({ user_id: user.id, item_id: id, kind: "enrich", status: "failed", attempts: 5, last_error: "ai_error" });
  if (job.error) throw new Error(`failed item: ${job.error.message}`);
  return id;
}

type Running = { itemId: string; jobId: string; lockToken: string };

/** An item being read right now: pending, with a running job that holds `lockToken`. */
async function runningItem(user: TestUser): Promise<Running> {
  const id = randomUUID();
  const inserted = await admin.from("items").insert(await sealedItem({ id, user_id: user.id, kind: "note", user_note: "being read", skip_ai: true }));
  if (inserted.error) throw new Error(`running item: ${inserted.error.message}`);
  const pending = await admin.from("items").update({ status: "pending", skip_ai: false }).eq("id", id).eq("user_id", user.id);
  if (pending.error) throw new Error(`running item: ${pending.error.message}`);
  const lockToken = randomUUID();
  const now = new Date().toISOString();
  const job = await admin
    .from("jobs")
    .insert({ user_id: user.id, item_id: id, kind: "enrich", status: "running", attempts: 1, max_attempts: 3, locked_at: now, claimed_at: now, lock_token: lockToken })
    .select("id")
    .single();
  if (job.error) throw new Error(`running item: ${job.error.message}`);
  return { itemId: id, jobId: job.data.id, lockToken };
}

async function itemRow(id: string) {
  const [row] = await sql`select id, user_id, status, skip_ai, final_url_sealed, updated_at from public.items where id = ${id}`;
  return row ? { ...row } : null;
}

async function jobRows(itemId: string) {
  return (await sql`select id, kind, status, attempts, max_attempts, priority, run_after, locked_at, lock_token, last_error, created_at, updated_at from public.jobs where item_id = ${itemId} order by created_at, id`).map((row) => ({ ...row }));
}

async function retriesToday(user: TestUser): Promise<number> {
  const [row] = await sql`select retries from public.usage where user_id = ${user.id} and day = (now() at time zone 'utc')::date`;
  return row ? Number(row.retries) : 0;
}

async function setRetriesToday(user: TestUser, retries: number) {
  await sql`
    insert into public.usage (user_id, day, retries) values (${user.id}, (now() at time zone 'utc')::date, ${retries})
    on conflict (user_id, day) do update set retries = excluded.retries`;
}

async function usageTokens(user: TestUser) {
  const [row] = await sql`select coalesce(sum(ai_input_tokens), 0)::int as input, coalesce(sum(ai_output_tokens), 0)::int as output, coalesce(sum(embedding_tokens), 0)::int as embed, coalesce(sum(retries), 0)::int as retries from public.usage where user_id = ${user.id}`;
  return { ...row };
}

/** Everything of one account an analyze could touch, with the times rows were last changed. */
async function everything(user: TestUser): Promise<string> {
  const rows = {
    items: await sql`select * from public.items where user_id = ${user.id} order by id`,
    content: await sql`select * from public.item_content where user_id = ${user.id} order by item_id`,
    embeddings: await sql`select item_id, model, dimensions from public.item_embeddings where user_id = ${user.id} order by item_id`,
    jobs: await sql`select * from public.jobs where user_id = ${user.id} order by id`,
    usage: await sql`select * from public.usage where user_id = ${user.id} order by day`,
    queueServed: await sql`select * from public.queue_served where user_id = ${user.id}`,
    settings: await sql`select * from public.user_settings where user_id = ${user.id}`,
  };
  return JSON.stringify(rows);
}

/** What turning the setting on leaves of a waiting item: ready, "don't analyze", its newest job closed. */
async function expectStopped(itemId: string) {
  expect(await itemRow(itemId)).toMatchObject({ status: "ready", skip_ai: true });
  expect((await jobRows(itemId)).at(-1)).toMatchObject({ status: "done", last_error: "not_analyzed", lock_token: null });
}

/** Transactions held open on the other connection and not yet let go. */
const stillHeld: (() => Promise<unknown>)[] = [];

/** Open a transaction on the other connection, run `lock` in it, and keep it open until `commit` is called. */
async function holdOpen<T>(lock: (tx: postgres.TransactionSql) => Promise<T>) {
  let commit!: () => void;
  const gate = new Promise<void>((resolve) => (commit = resolve));
  stillHeld.push(async () => {
    commit();
    return done;
  });
  let held!: (value: T) => void;
  const ready = new Promise<T>((resolve) => (held = resolve));
  const done = other.begin(async (tx) => {
    const value = await lock(tx);
    held(value);
    await gate;
    return value;
  });
  const value = await ready;
  return {
    value,
    commit: async () => {
      commit();
      return done;
    },
  };
}

/** Act as `user`'s session inside a transaction, with the claims the database API sets. */
async function asSession(tx: postgres.TransactionSql, user: TestUser) {
  const [session] = await tx`select id from auth.sessions where user_id = ${user.id} order by created_at desc limit 1`;
  return tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.id, role: "authenticated", session_id: session.id, aal: "aal1" })}, true)`;
}

/** Whether the promise settles within `ms`. */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let settled = false;
  void promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  await new Promise((resolve) => setTimeout(resolve, ms));
  return settled;
}

/** The fake models, counting what they are asked, with an adapter that does not retry. */
function fakeAi() {
  const meter = createFakeMeter();
  const adapter = createAiAdapter({
    describe: { model: createFakeLanguageModel({ meter }), id: "fake/describe-v1" },
    embed: { model: createFakeEmbeddingModel({ meter }), id: "fake/embed-v2" },
  });
  const ai: AiAdapter = { describe: (input, call) => adapter.describe(input, { ...call, maxRetries: 0 }), embed: adapter.embed };
  return { ai, meter };
}

const NOTES: EnricherRegistry = { note: enrichNote };

function runOnce(ai: AiAdapter, options: { enrichers?: EnricherRegistry; budget?: BudgetSettings } = {}) {
  const lines: Record<string, unknown>[] = [];
  const result = runWorker({ queue: createQueue(admin), createAi: () => ai, readBudget: () => options.budget ?? FAR_CEILINGS, now: Date.now, log: (line) => lines.push(line), enrichers: options.enrichers ?? NOTES });
  return { result, lines };
}

/** The route, as the item page calls it, with the user's session cookies. */
function askRoute(user: SessionUser | null, id: string, headers: Record<string, string> = {}): Promise<Response> {
  const request = new Request(`http://localhost:3000/api/items/${encodeURIComponent(id)}/analyze`, {
    method: "POST",
    headers: { ...PAGE_HEADERS, "content-type": "application/json", ...(user ? { "x-tuckaway-account": user.id } : {}), ...headers },
    body: "{}",
  });
  return withJar(user?.jar, () => analyzeRoute(request, { params: Promise.resolve({ id }) }));
}

/** Status, body and every header but the date: all a caller could tell two replies apart by. */
async function whole(response: Response) {
  return { status: response.status, body: await response.text(), headers: [...response.headers].filter(([name]) => name !== "date").sort() };
}

// ---------------------------------------------------------------------------

describe("analyze_item: what it does with each state", () => {
  it.each(["note", "link", "image"] as const)("queues a %s marked at save: pending, no longer marked, one normal job, one count", async (kind) => {
    const id = await markedAtSave(a, kind);
    expect(await itemRow(id)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await jobRows(id)).toEqual([]);
    const before = await retriesToday(a);

    expect(await analyze(a, id)).toBe("queued");
    await park(a);
    expect(await itemRow(id)).toMatchObject({ status: "pending", skip_ai: false });
    const jobs = await jobRows(id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ kind: "enrich", status: "queued", attempts: 0, max_attempts: 3, priority: 0, lock_token: null, last_error: null });
    expect(await retriesToday(a)).toBe(before + 1);
  });

  it("queues an imported image at normal priority: the owner asked for it now", async () => {
    const batch = randomUUID();
    expect((await a.client.from("imports").insert({ id: batch, skip_ai: true })).error).toBeNull();
    const id = await markedAtSave(a, "image", { import_id: batch });
    expect(await analyze(a, id)).toBe("queued");
    await park(a);
    expect((await jobRows(id))[0]).toMatchObject({ status: "queued", priority: 0 });
  });

  it("queues an item the setting stopped, once the setting is off, and leaves the closed job as it was", async () => {
    const id = await stoppedBySetting(a);
    await expectStopped(id);
    const [closed] = await jobRows(id);
    await setSetting(a, false);

    expect(await analyze(a, id)).toBe("queued");
    await park(a);
    expect(await itemRow(id)).toMatchObject({ status: "pending", skip_ai: false });
    const jobs = await jobRows(id);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toEqual(closed);
    expect(jobs[1]).toMatchObject({ status: "queued", attempts: 0, max_attempts: 3, priority: 0 });
  });

  it("20 presses at once queue one job and count one: one queued, the rest already_pending", async () => {
    const id = await markedAtSave(a);
    const before = await retriesToday(a);
    const answers = await Promise.all(Array.from({ length: 20 }, () => analyze(a, id)));
    await park(a);
    expect(answers.filter((word) => word === "queued")).toHaveLength(1);
    expect(answers.filter((word) => word === "already_pending")).toHaveLength(19);
    expect((await jobRows(id)).filter((job) => job.status === "queued" || job.status === "running")).toHaveLength(1);
    expect(await retriesToday(a)).toBe(before + 1);
  });

  it("answers ready for an analyzed item, failed for a failed one, already_pending for a waiting one and not_found for a deleted one, and writes nothing", async () => {
    const failed = await failedItem(a);
    const waiting = await markedAtSave(a);
    expect(await analyze(a, waiting)).toBe("queued");
    await park(a);
    const deleted = await markedAtSave(a);
    expect((await a.client.rpc("delete_item", { p_item_id: deleted })).data).toBe("deleted");
    const before = await everything(a);
    expect(await analyze(a, a.itemId)).toBe("ready");
    expect(await analyze(a, failed)).toBe("failed");
    expect(await analyze(a, waiting)).toBe("already_pending");
    expect(await analyze(a, deleted)).toBe("not_found");
    expect(await analyze(a, randomUUID())).toBe("not_found");
    const { data, error } = await a.client.rpc("analyze_item", { p_item_id: null });
    expect(error).toBeNull();
    expect(data).toBe("not_found");
    expect(await everything(a)).toBe(before);
  });

  it("answers failed for a failed item marked don't analyze too: Try again is that item's way, and it has none", async () => {
    const id = await failedItem(a);
    await sql`update public.items set skip_ai = true where id = ${id}`;
    const before = await everything(a);
    expect(await analyze(a, id)).toBe("failed");
    expect(await everything(a)).toBe(before);
  });

  it("keeps its decisions inside the function: one item id, its owner's rights, a pinned search path", async () => {
    const [row] = await sql`select pg_get_function_identity_arguments('public.analyze_item'::regproc) as args, prosecdef, proconfig from pg_proc where oid = 'public.analyze_item'::regproc`;
    expect(row.args).toBe("p_item_id uuid");
    expect(row.prosecdef).toBe(true);
    expect(row.proconfig).toEqual(["search_path=\"\""]);
  });
});

describe("analyze_item while \"Don't analyze new items\" is on", () => {
  it("answers setting_on, writes and counts nothing, and a worker run afterwards sends nothing of the account's to a provider", async () => {
    const mine = await markedAtSave(a);
    await setSetting(a, true);
    const before = await everything(a);
    expect(await analyze(a, mine)).toBe("setting_on");
    expect(await everything(a)).toBe(before);

    // Positive case: B's note, waiting beside it, is read by the same run.
    const { data: theirs } = await b.client.from("items").insert(await ownRow(b, { kind: "note", user_note: "B's note" })).select("id").single();
    await makeDue(b);
    const { ai, meter } = fakeAi();
    const { result } = runOnce(ai);
    expect(await result).toMatchObject({ claimed: 1, done: 1 });
    expect(meter.describe).toHaveLength(1);
    expect(await itemRow(theirs!.id)).toMatchObject({ status: "ready" });
    expect(await itemRow(mine)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await jobRows(mine)).toEqual([]);
    expect(await usageTokens(a)).toEqual({ input: 0, output: 0, embed: 0, retries: 0 });
  });

  it("the route answers 409 setting_on with fixed words, and starts nothing", async () => {
    const id = await markedAtSave(a);
    await setSetting(a, true);
    const response = await askRoute(a, id);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "setting_on", message: "Analyzing is paused while “Don't analyze new items” is on." });
    expect(await itemRow(id)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await jobRows(id)).toEqual([]);
  });

  it("an analyze open first: the change waits for it, then stops the item again", async () => {
    const id = await markedAtSave(a);
    const analyzing = await holdOpen(async (tx) => {
      await asSession(tx, a);
      const [row] = await tx`select public.analyze_item(${id}) as answer`;
      return row.answer as string;
    });
    expect(analyzing.value).toBe("queued");
    const turning = setSetting(a, true);
    expect(await settlesWithin(turning, 500)).toBe(false);
    await analyzing.commit();
    await turning;
    await expectStopped(id);
  });

  it("the setting change open first: an analyze waits for it, then answers setting_on and writes nothing", async () => {
    const id = await markedAtSave(a);
    const change = await holdOpen(async (tx) => {
      await tx`insert into public.user_settings (user_id, skip_ai_by_default) values (${a.id}, true) on conflict (user_id) do update set skip_ai_by_default = true`;
    });
    // Sent once: each `then` of a query builder sends it again.
    const analyzing = Promise.resolve(a.client.rpc("analyze_item", { p_item_id: id }));
    expect(await settlesWithin(analyzing, 500)).toBe(false);
    await change.commit();
    expect((await analyzing).data).toBe("setting_on");
    expect(await itemRow(id)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await jobRows(id)).toEqual([]);
    expect(await retriesToday(a)).toBe(0);
  });
});

describe("analyze_item and a job the setting stopped while it ran", () => {
  it("answers busy until the worker closes the job, then queues the item", async () => {
    const running = await runningItem(a);
    // The setting stops the item while its job runs, then is turned off again.
    await setSetting(a, true);
    await setSetting(a, false);
    expect(await itemRow(running.itemId)).toMatchObject({ status: "ready", skip_ai: true });
    const before = await everything(a);
    expect(await analyze(a, running.itemId)).toBe("busy");
    expect(await everything(a)).toBe(before);

    // The worker finishes. The item was "don't analyze" when it did, so nothing is stored.
    const { data: stored } = await admin.rpc("complete_enrich_job", completeArgs({ job_id: running.jobId, user_id: a.id, lock_token: running.lockToken }, { p_embedding: null, p_embedding_model: null }));
    expect(stored).toBe("done");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "ready", skip_ai: true });

    expect(await analyze(a, running.itemId)).toBe("queued");
    await park(a);
    expect(await itemRow(running.itemId)).toMatchObject({ status: "pending", skip_ai: false });
    expect((await jobRows(running.itemId)).map((job) => job.status)).toEqual(["done", "queued"]);
  });

  it("the route answers 409 busy with fixed words", async () => {
    const running = await runningItem(a);
    await setSetting(a, true);
    await setSetting(a, false);
    const response = await askRoute(a, running.itemId);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "busy", message: "An earlier read of this item is still finishing." });
  });
});

// ---------------------------------------------------------------------------
// The limits: retry_item's, counted together with it (decision 109, taken on
// the owner's behalf under the 30-minute rule on 8 December 2026).
// ---------------------------------------------------------------------------

/** Analyze, then stop it again with the setting, as an owner who changes their mind would. Returns the answer. */
async function analyzeAndStop(user: TestUser, id: string): Promise<string> {
  const answer = await analyze(user, id);
  if (answer === "queued") {
    await setSetting(user, true);
    await setSetting(user, false);
  }
  return answer;
}

describe("analyze_item's limits, shared with retry_item", () => {
  it("allows an item stopped by the setting three reads again in 24 hours, its save's job being its first, and refuses the fourth without counting it", async () => {
    const id = await stoppedBySetting(a);
    await setSetting(a, false);
    const answers = [];
    for (let round = 0; round < 4; round++) answers.push(await analyzeAndStop(a, id));
    expect(answers).toEqual(["queued", "queued", "queued", "limit"]);
    expect(await retriesToday(a)).toBe(3);
    expect(await jobRows(id)).toHaveLength(4);
  });

  it("counts an item saved don't analyze the same way: its first analyze is its first reading, then three more", async () => {
    const id = await markedAtSave(a);
    const answers = [];
    for (let round = 0; round < 5; round++) answers.push(await analyzeAndStop(a, id));
    expect(answers).toEqual(["queued", "queued", "queued", "queued", "limit"]);
    expect(await jobRows(id)).toHaveLength(4);
  });

  it("counts retries and analyzes of one item together", async () => {
    const id = await stoppedBySetting(a);
    await setSetting(a, false);
    // Two reads again by analyze, the second of which fails...
    expect(await analyzeAndStop(a, id)).toBe("queued");
    expect(await analyze(a, id)).toBe("queued");
    await sql`update public.jobs set status = 'failed', last_error = 'ai_error', attempts = 3 where item_id = ${id} and status = 'queued'`;
    await sql`update public.items set status = 'failed' where id = ${id}`;
    // ...then one by Try again, which is the third.
    expect(await retry(a, id)).toBe("queued");
    await sql`update public.jobs set status = 'failed', last_error = 'ai_error', attempts = 3 where item_id = ${id} and status = 'queued'`;
    await sql`update public.items set status = 'failed' where id = ${id}`;
    expect(await retry(a, id)).toBe("limit");
  });

  it("refuses the 51st of the day on an account, retries and analyzes together, without counting it", async () => {
    const first = await markedAtSave(a);
    const second = await markedAtSave(a);
    await setRetriesToday(a, 50);
    const before = await everything(a);
    expect(await analyze(a, first)).toBe("limit");
    expect(await everything(a)).toBe(before);

    // 49 retries and one analyze use the day up: Try again is then refused.
    await setRetriesToday(a, 49);
    expect(await analyze(a, second)).toBe("queued");
    await park(a);
    expect(await retriesToday(a)).toBe(50);
    const failed = await failedItem(a);
    expect(await retry(a, failed)).toBe("limit");
  });

  it("the route answers 429 analyze_limit with fixed words", async () => {
    const id = await markedAtSave(a);
    await setRetriesToday(a, 50);
    const response = await askRoute(a, id);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "analyze_limit", message: "The limit for sending items to be read has been reached for now." });
  });

  it("has the same limit numbers and the same per-item count as retry_item, word for word", async () => {
    const [row] = await sql`select (select prosrc from pg_proc where oid = 'public.analyze_item'::regproc) as analyze, (select prosrc from pg_proc where oid = 'public.retry_item'::regproc) as retry`;
    const constant = (source: string, name: string) => source.match(new RegExp(`${name}\\s+constant integer := (\\d+);`))?.[1];
    for (const name of ["c_retries_per_item", "c_account_per_day", "c_attempts"]) {
      expect(constant(row.analyze, name), name).toBeDefined();
      expect(constant(row.analyze, name), name).toBe(constant(row.retry, name));
    }
    const count = (source: string) => source.match(/select count\(\*\) into v_retries[\s\S]*?limit 1\);/)?.[0];
    expect(count(row.analyze)).toBeDefined();
    expect(count(row.analyze)).toBe(count(row.retry));
    const account = (source: string) => source.match(/insert into public\.usage \(user_id, day, retries\)[\s\S]*?where public\.usage\.retries < c_account_per_day;/)?.[0];
    expect(account(row.analyze)).toBeDefined();
    expect(account(row.analyze)).toBe(account(row.retry));
  });
});

// ---------------------------------------------------------------------------
// The worker reads what it queues
// ---------------------------------------------------------------------------

describe("an analyzed item and the worker", () => {
  const FAKE_AI = () => createAiAdapterFromConfig(readAiConfig({ AI_DESCRIBE_PROVIDER: "fake", AI_EMBED_PROVIDER: "fake" }));
  const PAGE = (word: string): FakePage => ({ body: `<html><head><title>${word} title</title></head><body><p>${word} body</p></body></html>` });

  it("a link saved don't analyze with no final address, as every link saved before USE-57, gets its description, its vector and the address it led to, and keeps the owner's title and tags", async () => {
    const tag = randomUUID().slice(0, 8);
    const saved = `https://short.test/s${tag}`;
    const landing = `https://www.landing${tag}.test/article`;
    const id = await markedAtSave(a, "link", { source_url: saved });
    expect(await itemRow(id)).toMatchObject({ status: "ready", skip_ai: true, final_url_sealed: null });
    // The owner corrects the title and tags before analyzing (decision 92: they are kept).
    expect(await correctAs(a, id, { title: "Owner's title", added: ["owner-tag"] })).toBe("saved");
    const tokensBefore = await usageTokens(a);

    expect(await analyze(a, id)).toBe("queued");
    await makeDue(a);
    const web = createFakeWeb({ [saved]: { status: 301, headers: { location: landing } }, [landing]: PAGE("Landing") });
    const result = await runWorker({ queue: createQueue(admin), createAi: FAKE_AI, readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger(() => {}), enrichers: { note: enrichNote, link: createLinkEnricher(web.fetchPage) } }, {});
    expect(result).toMatchObject({ claimed: 1, done: 1 });

    expect(await itemRow(id)).toMatchObject({ status: "ready", skip_ai: false });
    expect(await openedFinalUrl(id)).toBe(landing);
    const content = (await openedContent(id))!;
    expect(content.summary).toBeTruthy();
    expect(content.title).toBeTruthy();
    expect(content.extracted_text).toContain("Landing body");
    expect(content.owner_title).toBe("Owner's title");
    expect(content.owner_tags_added).toEqual(["owner-tag"]);
    const [vectors] = await sql`select count(*)::int as n from public.item_embeddings where item_id = ${id}`;
    expect(vectors.n).toBe(1);
    const tokensAfter = await usageTokens(a);
    expect(tokensAfter.input).toBeGreaterThan(tokensBefore.input);
    expect(tokensAfter.embed).toBeGreaterThan(tokensBefore.embed);
    // The owner's page shows the corrected title over the model's.
    const page = await withJar(a.jar, async () => (await import("@/lib/items/deps")).loadItemPage(id));
    expect(page.result).toMatchObject({ title: "Owner's title", titleChanged: true, skipAi: false, finalUrl: landing });
  });

  it("at the owner's whole daily AI limit: still queued, no paid call, and the job keeps its place with its attempt given back", async () => {
    const DOLLAR = 1_000_000;
    const budget: BudgetSettings = { userCeilingUsd: 1, prices: { describeInput: 1, describeOutput: 1, embed: 1 }, appCeilingUsd: 1000, typicalImageTokens: { input: 6000, output: 2000, embed: 1000 } };
    await sql`insert into public.usage (user_id, day, ai_input_tokens) values (${a.id}, (now() at time zone 'utc')::date, ${DOLLAR})
              on conflict (user_id, day) do update set ai_input_tokens = ${DOLLAR}`;
    const id = await markedAtSave(a);
    expect(await analyze(a, id)).toBe("queued");
    await makeDue(a);
    const [before] = await jobRows(id);

    const { ai, meter } = fakeAi();
    const { result, lines } = runOnce(ai, { budget });
    expect((await result).status).toBe("ok");
    expect(meter.describe).toHaveLength(0);
    expect(meter.embed).toHaveLength(0);
    expect(lines.filter((line) => line.event === "job_finished" && line.itemId === id)).toEqual([expect.objectContaining({ outcome: "released", errorCode: "ai_ceiling_user" })]);
    const [after] = await jobRows(id);
    expect(after).toEqual({ ...before, last_error: "ai_ceiling_user", updated_at: after.updated_at });
    expect(await itemRow(id)).toMatchObject({ status: "pending", skip_ai: false });
  });
});

// ---------------------------------------------------------------------------
// Cross-account (threat 188)
// ---------------------------------------------------------------------------

describe("cross-account: B never reaches A's item", () => {
  it("B's analyze of A's not-analyzed item is not_found with A's setting off and on, and nothing of A's or B's changes", async () => {
    const theirs = await markedAtSave(a);
    await sql`insert into public.queue_served (user_id, last_served_at) values (${a.id}, now() - interval '1 hour') on conflict (user_id) do nothing`;
    for (const settingOn of [false, true]) {
      await setSetting(a, settingOn);
      const [aBefore, bBefore] = [await everything(a), await everything(b)];
      expect(await analyze(b, theirs)).toBe("not_found");
      expect(await everything(a)).toBe(aBefore);
      expect(await everything(b)).toBe(bBefore);
    }
    // Positive case: A's own call is answered by A's setting, then queues.
    expect(await analyze(a, theirs)).toBe("setting_on");
    await setSetting(a, false);
    expect(await analyze(a, theirs)).toBe("queued");
    await park(a);
  });

  it.each([
    ["an extra user_id", (item: string) => ({ p_item_id: item, user_id: a.id })],
    ["an extra p_user_id", (item: string) => ({ p_item_id: item, p_user_id: a.id })],
    ["a user in place of the item", () => ({ p_user_id: a.id })],
  ])("refuses a call with %s, and changes nothing", async (_what, args) => {
    const theirs = await markedAtSave(a);
    const [aBefore, bBefore] = [await everything(a), await everything(b)];
    const { data, error } = await b.client.rpc("analyze_item", args(theirs));
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(await everything(a)).toBe(aBefore);
    expect(await everything(b)).toBe(bBefore);
  });

  it("refuses a visitor and the service role with 42501, and changes nothing", async () => {
    const theirs = await markedAtSave(a);
    const before = await everything(a);
    for (const caller of [anon, admin]) {
      const { data, error } = await caller.rpc("analyze_item", { p_item_id: theirs });
      expect(data).toBeNull();
      expect(error?.code).toBe("42501");
    }
    expect(await everything(a)).toBe(before);
  });

  it("through the route: A's item gives B the reply of an id that never existed, byte for byte, and A's rows do not change", async () => {
    const theirs = await markedAtSave(a);
    const before = await everything(a);
    const reference = await whole(await askRoute(b, randomUUID()));
    expect(reference.status).toBe(404);
    expect(JSON.parse(reference.body)).toEqual({ error: "not_found", message: "There is nothing at this address." });
    expect(reference.headers).toContainEqual(["cache-control", "private, no-store"]);
    expect(await whole(await askRoute(b, theirs))).toEqual(reference);
    expect(await everything(a)).toBe(before);
    // Positive case: A's own press through the same route queues it.
    const own = await askRoute(a, theirs);
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({ result: "queued", owner: a.id });
    await park(a);
  });

  it("through the route: the account header naming A gets 409 account_changed, and reaches nothing of A's", async () => {
    const theirs = await markedAtSave(a);
    const before = await everything(a);
    const response = await askRoute(b, theirs, { "x-tuckaway-account": a.id });
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("account_changed");
    expect(text).not.toContain(a.id);
    expect(await everything(a)).toBe(before);
  });

  it("through the route: a signed-out caller gets 401, and nothing changes", async () => {
    const theirs = await markedAtSave(a);
    const before = await everything(a);
    expect((await askRoute(null, theirs)).status).toBe(401);
    expect(await everything(a)).toBe(before);
  });

  it("checks the owner inside the function itself: without its user filter, B's call would reach A's item", async () => {
    const theirs = await markedAtSave(a);
    const own = await markedAtSave(b);
    const answers = await sql
      .begin(async (tx) => {
        await asSession(tx, b);
        const [kept] = await tx`select public.analyze_item(${theirs}) as answer`;
        const [mine] = await tx`select public.analyze_item(${own}) as answer`;
        // The same function with the owner left out of its item read, in this transaction only.
        const [definition] = await tx`select pg_get_functiondef('public.analyze_item'::regproc) as text`;
        const filter = "where i.id = p_item_id and i.user_id = v_uid";
        expect(definition.text).toContain(filter);
        await tx.unsafe(definition.text.replace(filter, "where i.id = p_item_id"));
        await tx`savepoint before_mutant`;
        let mutant: string;
        try {
          const [row] = await tx`select public.analyze_item(${theirs}) as answer`;
          mutant = row.answer;
        } catch (error) {
          mutant = `error:${(error as { code?: string }).code}`;
          await tx`rollback to savepoint before_mutant`;
        }
        throw Object.assign(new Error("rollback"), { answers: [kept.answer, mine.answer, mutant] });
      })
      .catch((error: Error & { answers?: string[] }) => {
        if (error.message !== "rollback") throw error;
        return error.answers ?? [];
      });
    expect(answers[0]).toBe("not_found");
    expect(answers[1]).toBe("queued");
    // The filter is what answered not_found: without it the call no longer does.
    expect(answers[2]).not.toBe("not_found");
    // Everything above was rolled back.
    expect(await itemRow(theirs)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await itemRow(own)).toMatchObject({ status: "ready", skip_ai: true });
    const [definition] = await sql`select pg_get_functiondef('public.analyze_item'::regproc) as text`;
    expect(definition.text).toContain("where i.id = p_item_id and i.user_id = v_uid");
  });

  it("while A's setting change is held open, B's analyze does not wait: the two accounts' locks differ", async () => {
    const mine = await markedAtSave(b);
    const theirs = await markedAtSave(a);
    const change = await holdOpen(async (tx) => {
      await tx`insert into public.user_settings (user_id, skip_ai_by_default) values (${a.id}, true) on conflict (user_id) do update set skip_ai_by_default = true`;
    });
    try {
      const analyzing = Promise.resolve(b.client.rpc("analyze_item", { p_item_id: mine }));
      expect(await settlesWithin(analyzing, 3000)).toBe(true);
      expect((await analyzing).data).toBe("queued");
      // Positive case: A's own analyze does wait, and then reads the setting on.
      const waiting = Promise.resolve(a.client.rpc("analyze_item", { p_item_id: theirs }));
      expect(await settlesWithin(waiting, 500)).toBe(false);
      await change.commit();
      expect((await waiting).data).toBe("setting_on");
    } finally {
      await change.commit();
      await park(b);
    }
  });
});
