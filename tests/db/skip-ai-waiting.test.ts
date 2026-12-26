import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { enrichImage } from "@/lib/worker/enrichers/image";
import { cameraPng } from "@/lib/worker/enrichers/image-samples";
import { enrichNote } from "@/lib/worker/enrichers/note";
import type { EnricherRegistry } from "@/lib/worker/enrichers/types";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, sealedFor, sealedItem, type TestUser } from "./helpers";
import { completeArgs } from "./queue-helpers";
import { openStoredImage, SEALED_LABEL, sealImage } from "./sealed-files";

// USE-54: turning "Don't analyze new items" on also stops items still
// waiting, the rest of an import in progress, and "Try again" (threats 103
// and 125 to 127). The trigger on user_settings, the worker's end-of-job
// functions, claim_jobs, retry_item and the routes in front of them, against
// the local database, with fake AI only.
//
// A and B are two accounts. In the cross-account cases A changes the
// setting and B is the one whose rows must not move, or B is the one trying.
// Every case also shows the change working for its own account, so it cannot
// pass on an empty database.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const { POST: retryRoute } = await import("@/app/api/items/[id]/retry/route");
const { loadItemPage } = await import("@/lib/items/deps");

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
// A second connection that holds a transaction open while the first acts.
const other = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

let a: SessionUser;
let b: SessionUser;

const realFetch = globalThis.fetch;

/** A user whose seeded items are ready, the link one with content, and who has no job. */
async function seed(name: string): Promise<SessionUser> {
  const user = await createUserWithData(name);
  const jobs = await admin.from("jobs").delete().eq("user_id", user.id);
  if (jobs.error) throw new Error(`seed: ${jobs.error.message}`);
  const ready = await admin.from("items").update({ status: "ready" }).eq("user_id", user.id);
  if (ready.error) throw new Error(`seed: ${ready.error.message}`);
  return signIn(user);
}

beforeAll(async () => {
  [a, b] = await Promise.all([seed("waiting-alice"), seed("waiting-bob")]);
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

/** The owner's own write through the database API, as any session could make it. */
async function setSetting(user: TestUser, value: boolean) {
  const { error } = await user.client.from("user_settings").upsert({ skip_ai_by_default: value }, { onConflict: "user_id" });
  if (error) throw new Error(`setting: ${error.code} ${error.message}`);
}

/** Make the user's queued jobs not due for a year, so no worker here claims them by surprise. */
async function park(user: TestUser) {
  await sql`update public.jobs set run_after = now() + interval '1 year' where user_id = ${user.id} and status = 'queued'`;
}

type Kind = "note" | "link" | "image";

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

/** A pending item of `user`'s with its queued job, saved as the owner's session saves it. */
async function pendingItem(user: TestUser, kind: Kind = "note", extra: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  const payload = kind === "note" ? { user_note: "waiting note" } : kind === "link" ? { source_url: "https://example.com/waiting" } : { file_path: `${user.id}/${id}.png` };
  // The link or note sealed with the account's own key, as the app saves it (USE-143).
  const { error } = await user.client.from("items").insert(await sessionRow(user.id, { id, kind, ...payload, ...extra }));
  if (error) throw new Error(`pending item: ${error.code} ${error.message}`);
  await park(user);
  return id;
}

/**
 * A failed item with one failed job, written directly so no job is ever due.
 * `readFailure` is the value fail_job would have kept with it, which
 * retry_item decides by since USE-207; none unless given.
 */
async function failedItem(user: TestUser, lastError = "ai_error", readFailure: string | null = null): Promise<string> {
  const id = randomUUID();
  const inserted = await admin.from("items").insert(await sealedItem({ id, user_id: user.id, kind: "note", user_note: "failed note", skip_ai: true }));
  if (inserted.error) throw new Error(`failed item: ${inserted.error.message}`);
  const failed = await admin.from("items").update({ status: "failed", skip_ai: false, read_failure: readFailure }).eq("id", id).eq("user_id", user.id);
  if (failed.error) throw new Error(`failed item: ${failed.error.message}`);
  const job = await admin.from("jobs").insert({ user_id: user.id, item_id: id, kind: "enrich", status: "failed", attempts: 5, last_error: lastError });
  if (job.error) throw new Error(`failed item: ${job.error.message}`);
  return id;
}

type Running = { itemId: string; jobId: string; lockToken: string };

/** An item being read right now: pending, with a running job that holds `lockToken`. */
async function runningItem(user: TestUser, options: { attempts?: number; maxAttempts?: number; lockedSecondsAgo?: number } = {}): Promise<Running> {
  const id = randomUUID();
  const inserted = await admin.from("items").insert(await sealedItem({ id, user_id: user.id, kind: "note", user_note: "being read", skip_ai: true }));
  if (inserted.error) throw new Error(`running item: ${inserted.error.message}`);
  const pending = await admin.from("items").update({ status: "pending", skip_ai: false }).eq("id", id).eq("user_id", user.id);
  if (pending.error) throw new Error(`running item: ${pending.error.message}`);
  const lockToken = randomUUID();
  const lockedAt = new Date(Date.now() - (options.lockedSecondsAgo ?? 0) * 1000).toISOString();
  const job = await admin
    .from("jobs")
    .insert({ user_id: user.id, item_id: id, kind: "enrich", status: "running", attempts: options.attempts ?? 1, max_attempts: options.maxAttempts ?? 3, locked_at: lockedAt, claimed_at: lockedAt, lock_token: lockToken })
    .select("id")
    .single();
  if (job.error) throw new Error(`running item: ${job.error.message}`);
  return { itemId: id, jobId: job.data.id, lockToken };
}

async function itemRow(id: string) {
  const [row] = await sql`select id, user_id, status, skip_ai, updated_at from public.items where id = ${id}`;
  return row ? { ...row } : null;
}

async function jobRows(itemId: string) {
  return (await sql`select id, status, attempts, run_after, locked_at, lock_token, last_error, updated_at from public.jobs where item_id = ${itemId} order by created_at, id`).map((row) => ({ ...row }));
}

async function contentCount(itemId: string): Promise<{ content: number; vectors: number }> {
  const [row] = await sql`
    select (select count(*)::int from public.item_content where item_id = ${itemId}) as content,
           (select count(*)::int from public.item_embeddings where item_id = ${itemId}) as vectors`;
  return { content: row.content, vectors: row.vectors };
}

/** What turning the setting on leaves of a waiting item: ready, "don't analyze", nothing described, its queued job closed. */
async function expectStopped(itemId: string) {
  expect(await itemRow(itemId)).toMatchObject({ status: "ready", skip_ai: true });
  expect(await contentCount(itemId)).toEqual({ content: 0, vectors: 0 });
  const jobs = await jobRows(itemId);
  expect(jobs.length).toBeGreaterThan(0);
  for (const job of jobs) expect(job).toMatchObject({ status: "done", last_error: "not_analyzed", lock_token: null, locked_at: null });
}

/** Everything of one account a sweep could touch, with the times rows were last changed. */
async function everything(user: TestUser): Promise<string> {
  const rows = {
    items: await sql`select * from public.items where user_id = ${user.id} order by id`,
    content: await sql`select * from public.item_content where user_id = ${user.id} order by item_id`,
    embeddings: await sql`select item_id, model, dimensions from public.item_embeddings where user_id = ${user.id} order by item_id`,
    jobs: await sql`select * from public.jobs where user_id = ${user.id} order by id`,
    imports: await sql`select * from public.imports where user_id = ${user.id} order by id`,
    usage: await sql`select * from public.usage where user_id = ${user.id} order by day`,
    queueServed: await sql`select * from public.queue_served where user_id = ${user.id}`,
    settings: await sql`select * from public.user_settings where user_id = ${user.id}`,
  };
  return JSON.stringify(rows);
}

async function usageTokens(user: TestUser) {
  const [row] = await sql`select coalesce(sum(ai_input_tokens), 0)::int as input, coalesce(sum(ai_output_tokens), 0)::int as output, coalesce(sum(embedding_tokens), 0)::int as embed, coalesce(sum(retries), 0)::int as retries from public.usage where user_id = ${user.id}`;
  return { ...row };
}

/** Transactions held open on the other connection and not yet let go. */
const stillHeld: (() => Promise<unknown>)[] = [];

/**
 * Open a transaction on the other connection, run `lock` in it, and keep it
 * open until `commit` is called. Resolves once `lock` has run.
 */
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

/**
 * Act as `user`'s session inside a transaction on the other connection, with
 * the claims the database API sets: a live session's id among them, as every
 * token the sign-in service issues carries one. Since USE-49 a guard policy
 * on every table refuses a signed-in token without a live session.
 */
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

const okDescribe: AiAdapter["describe"] = async (_input, options) => {
  options?.onUsage?.({ inputTokens: 11, outputTokens: 3, embeddingTokens: 0 });
  return { status: "ok", model: "test/describe", inputTokens: 11, outputTokens: 3, description: { title: "A title", summary: "A summary", itemType: "note", tags: ["t"], extractedText: "" } };
};

/** A model stand-in that counts its calls, and embeds with a fixed vector. */
function countingAi(describeStep: AiAdapter["describe"] = okDescribe) {
  const calls = { describe: 0, embed: 0 };
  const ai: AiAdapter = {
    describe(input, options) {
      calls.describe++;
      return describeStep(input, options);
    },
    async embed(_text, options) {
      calls.embed++;
      options?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 5 });
      return { embedding: [0.6, 0.8], dimensions: 2, model: "test/embed", tokens: 5 };
    },
  };
  return { ai, calls };
}

const NOTES: EnricherRegistry = { note: enrichNote };

function runOnce(ai: AiAdapter, enrichers: EnricherRegistry = NOTES) {
  return runWorker({ queue: createQueue(admin), createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger(() => {}), enrichers });
}

/** Due now: for the one test that runs a worker on them. */
async function makeDue(user: TestUser) {
  await sql`update public.jobs set run_after = now() - interval '1 second' where user_id = ${user.id} and status = 'queued'`;
}

// ---------------------------------------------------------------------------

describe("turning the setting on stops the owner's waiting items", () => {
  it.each([
    ["an update of an existing row", true],
    ["the first row ever written", false],
  ])("through %s: waiting notes, links, images and imported images become ready and \"don't analyze\", and their queued jobs close", async (_how, rowFirst) => {
    if (rowFirst) await setSetting(a, false);
    const note = await pendingItem(a, "note");
    const link = await pendingItem(a, "link");
    const image = await pendingItem(a, "image");
    const batch = randomUUID();
    expect((await a.client.from("imports").insert({ id: batch, skip_ai: false })).error).toBeNull();
    const imported = await pendingItem(a, "image", { import_id: batch });
    for (const id of [note, link, image, imported]) {
      expect(await itemRow(id)).toMatchObject({ status: "pending", skip_ai: false });
      expect((await jobRows(id))[0]).toMatchObject({ status: "queued" });
    }

    await setSetting(a, true);
    for (const id of [note, link, image, imported]) await expectStopped(id);
  });

  it("leaves ready items, with a description and without, and failed items exactly as they were", async () => {
    const failed = await failedItem(a);
    // The seeded link item is ready with content; the seeded image is ready without.
    expect(await contentCount(a.itemId)).toEqual({ content: 1, vectors: 1 });
    expect(await contentCount(a.imageItemId)).toEqual({ content: 0, vectors: 0 });
    const kept = [a.itemId, a.imageItemId, failed];
    const before = await Promise.all(kept.map(async (id) => ({ item: await itemRow(id), jobs: await jobRows(id), content: await contentCount(id) })));
    // Positive case: a waiting item beside them is stopped.
    const waiting = await pendingItem(a);

    await setSetting(a, true);
    await expectStopped(waiting);
    expect(await Promise.all(kept.map(async (id) => ({ item: await itemRow(id), jobs: await jobRows(id), content: await contentCount(id) })))).toEqual(before);
  });

  it("through the settings page's server function too", async () => {
    const { setSkipAiByDefault } = await import("@/lib/settings/manage");
    const waiting = await pendingItem(a);
    expect(await withJar(a.jar, () => setSkipAiByDefault(a.id, true))).toMatchObject({ ok: true, value: true });
    await expectStopped(waiting);
  });

  it("on to on stops nothing: an item the owner chose to analyze while the setting was on stays waiting", async () => {
    await setSetting(a, true);
    const chosen = await pendingItem(a, "note", { skip_ai: false });
    const before = { item: await itemRow(chosen), jobs: await jobRows(chosen) };
    expect(before.item).toMatchObject({ status: "pending", skip_ai: false });
    // A stale tab saving "on" again.
    await setSetting(a, true);
    expect({ item: await itemRow(chosen), jobs: await jobRows(chosen) }).toEqual(before);
  });

  it("turning it off changes nothing already saved", async () => {
    const stopped = await pendingItem(a);
    await setSetting(a, true);
    await expectStopped(stopped);
    await pendingItem(a, "note", { skip_ai: false });
    const before = await everything(a);
    await setSetting(a, false);
    // Only the setting row itself changed.
    const strip = (text: string) => ({ ...JSON.parse(text), settings: null });
    expect(strip(await everything(a))).toEqual(strip(before));
  });
});

describe("imports in progress", () => {
  it("turns a batch that still analyzes to \"don't analyze\": later images are saved ready with no job, and nothing waits", async () => {
    const batch = randomUUID();
    expect((await a.client.from("imports").insert({ id: batch, skip_ai: false })).error).toBeNull();
    const first = await pendingItem(a, "image", { import_id: batch });
    // A batch that already does not analyze stays as it is.
    const quiet = randomUUID();
    expect((await a.client.from("imports").insert({ id: quiet, skip_ai: true })).error).toBeNull();

    await setSetting(a, true);
    expect((await a.client.from("imports").select("id, skip_ai").in("id", [batch, quiet]).order("id")).data).toEqual([{ id: batch, skip_ai: true }, { id: quiet, skip_ai: true }].sort((x, y) => x.id.localeCompare(y.id)));
    await expectStopped(first);

    // The rest of the import: even an image that asks for analysis takes the batch's choice.
    const later = randomUUID();
    const saved = await a.client.from("items").insert({ id: later, kind: "image", file_path: `${a.id}/${later}.png`, import_id: batch, skip_ai: false }).select("status, skip_ai").single();
    expect(saved.data).toEqual({ status: "ready", skip_ai: true });
    expect(await jobRows(later)).toEqual([]);

    const check = await a.client.rpc("check_import", { p_import_id: batch });
    expect(check.data).toEqual([{ pending: 0, ready: 2, failed: 0, run: false }]);
    expect((await a.client.rpc("import_backlog")).data).toEqual([{ waiting: 0, total: 0, latest: null }]);
  });

  it("a batch started after the change with an explicit \"analyze\" still analyzes", async () => {
    await setSetting(a, true);
    const batch = randomUUID();
    expect((await a.client.from("imports").insert({ id: batch, skip_ai: false })).error).toBeNull();
    const image = await pendingItem(a, "image", { import_id: batch });
    expect(await itemRow(image)).toMatchObject({ status: "pending", skip_ai: false });
    expect((await jobRows(image))[0]).toMatchObject({ status: "queued" });
  });
});

describe("the worker, with fake AI only", () => {
  it("claims none of the owner's jobs after the change, and makes no AI call", async () => {
    const notes = [await pendingItem(a), await pendingItem(a)];
    await makeDue(a);
    await setSetting(a, true);
    const { ai, calls } = countingAi();
    const result = await runOnce(ai);
    expect(result.claimed).toBe(0);
    expect(calls).toEqual({ describe: 0, embed: 0 });
    for (const id of notes) await expectStopped(id);
  });

  it("stops a job before its describe call when the setting is turned on while the item is read", async () => {
    const note = await pendingItem(a);
    await makeDue(a);
    const turningOn: EnricherRegistry = {
      note: async (item, context) => {
        await setSetting(a, true);
        return enrichNote(item, context);
      },
    };
    const { ai, calls } = countingAi();
    const result = await runOnce(ai, turningOn);
    expect(result).toMatchObject({ claimed: 1, done: 1, failed: 0, retried: 0 });
    expect(calls).toEqual({ describe: 0, embed: 0 });
    expect(await itemRow(note)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await contentCount(note)).toEqual({ content: 0, vectors: 0 });
    expect(await jobRows(note)).toEqual([expect.objectContaining({ status: "done", lock_token: null })]);
  });

  it("stops a job before its embed call when the setting is turned on during describe, stores nothing, and still counts the tokens", async () => {
    const note = await pendingItem(a);
    await makeDue(a);
    const { ai, calls } = countingAi(async (input, options) => {
      await setSetting(a, true);
      return okDescribe(input, options);
    });
    const result = await runOnce(ai);
    expect(result).toMatchObject({ claimed: 1, done: 1 });
    expect(calls).toEqual({ describe: 1, embed: 0 });
    expect(await itemRow(note)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await contentCount(note)).toEqual({ content: 0, vectors: 0 });
    expect(await jobRows(note)).toEqual([expect.objectContaining({ status: "done" })]);
    expect(await usageTokens(a)).toMatchObject({ input: 11, output: 3, embed: 0 });
  });

  // USE-58: what the setting stops is the AI step. The stored file still
  // loses its location, time and device details.
  it("leaves a waiting image's clean-up queued, and the next run cleans its file with no AI call", async () => {
    const image = await pendingItem(a, "image");
    const path = `${a.id}/${image}.png`;
    const marker = `PRIVATE-${randomUUID()}`;
    // Sealed with A's key for the item, as the app stores it (USE-140).
    const uploaded = await admin.storage.from("items").upload(path, await sealImage(a.id, image, cameraPng({ marker })), { contentType: SEALED_LABEL });
    expect(uploaded.error).toBeNull();
    try {
      await setSetting(a, true);
      await expectStopped(image);
      const [row] = await sql`select status from public.image_cleanups where item_id = ${image}`;
      expect(row.status).toBe("queued");

      // Only this image's clean-up is due; the seeded images of both accounts wait.
      await sql`update public.image_cleanups set run_after = now() + interval '1 year' where user_id in (${a.id}, ${b.id}) and item_id <> ${image}`;
      const { ai, calls } = countingAi();
      const queue = createQueue(admin);
      const result = await runWorker({ queue, cleanups: queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger(() => {}), enrichers: { image: enrichImage } });
      expect(result).toMatchObject({ claimed: 0, cleaned: 1 });
      expect(calls).toEqual({ describe: 0, embed: 0 });
      const stored = await admin.storage.from("items").download(path);
      const opened = await openStoredImage(a.id, image, Buffer.from(await stored.data!.arrayBuffer()));
      expect(opened.toString("latin1")).not.toContain(marker);
      expect(opened.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
      expect((await sql`select status from public.image_cleanups where item_id = ${image}`)[0].status).toBe("done");
      await expectStopped(image);
    } finally {
      await admin.storage.from("items").remove([path]);
    }
  });
});

describe("a running job whose item the setting stopped", () => {
  const args = (running: Running, change: Record<string, unknown> = {}) => ({ p_job_id: running.jobId, p_user_id: a.id, p_lock_token: running.lockToken, p_ai_input_tokens: 7, p_ai_output_tokens: 2, p_embedding_tokens: 0, ...change });
  const fail = (running: Running, retryable: boolean, change: Record<string, unknown> = {}) => admin.rpc("fail_job", { ...args(running, change), p_error_code: "ai_error", p_retryable: retryable });
  const release = (running: Running, giveBack: boolean, nextDay: boolean, change: Record<string, unknown> = {}) =>
    admin.rpc("release_job", { ...args(running, change), p_error_code: "ai_busy", p_give_back_attempt: giveBack, p_not_before_seconds: 60, p_next_utc_day: nextDay, p_count_config_answer: false });
  // USE-52: a give-back that counts a wrong-setting answer as the item's.
  const count = (running: Running) =>
    admin.rpc("release_job", { ...args(running), p_error_code: "ai_config", p_give_back_attempt: true, p_not_before_seconds: 0, p_next_utc_day: false, p_count_config_answer: true });

  it("is not touched by the change itself: it keeps its lock, and its item is already ready", async () => {
    const running = await runningItem(a);
    const job = (await jobRows(running.itemId))[0];
    await setSetting(a, true);
    expect(await itemRow(running.itemId)).toMatchObject({ status: "ready", skip_ai: true });
    expect((await jobRows(running.itemId))[0]).toEqual(job);
  });

  it.each([
    ["fail_job, retryable with attempts left", (r: Running) => fail(r, true)],
    ["fail_job, final", (r: Running) => fail(r, false)],
    ["release_job, giving the attempt back", (r: Running) => release(r, true, false)],
    ["release_job, keeping the attempt", (r: Running) => release(r, false, false)],
    ["release_job, to the next UTC day", (r: Running) => release(r, true, true)],
    ["release_job, counting a wrong-setting answer", (r: Running) => count(r)],
  ])("%s: answers not_analyzed, closes the job, keeps the item ready, and counts the tokens", async (_name, call) => {
    const running = await runningItem(a);
    await setSetting(a, true);
    const { data, error } = await call(running);
    expect(error).toBeNull();
    expect(data).toBe("not_analyzed");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await jobRows(running.itemId)).toEqual([expect.objectContaining({ status: "done", last_error: "not_analyzed", lock_token: null, locked_at: null })]);
    expect(await usageTokens(a)).toMatchObject({ input: 7, output: 2 });
  });

  it("with a wrong lock token is still stale, and nothing is written", async () => {
    const running = await runningItem(a);
    await setSetting(a, true);
    const before = await everything(a);
    for (const call of [fail(running, true, { p_lock_token: randomUUID() }), release(running, true, false, { p_lock_token: randomUUID() })]) {
      const { data } = await call;
      expect(data).toBe("stale");
    }
    expect(await everything(a)).toBe(before);
  });

  it("without the setting, fail_job still retries: the positive case for the rule above", async () => {
    const running = await runningItem(a);
    expect((await fail(running, true)).data).toBe("retry");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "pending", skip_ai: false });
  });

  it.each([
    ["with attempts left", 1, 3],
    ["with none left", 3, 3],
  ])("whose lock expired %s: the claim closes it and the item stays ready, never failed or queued", async (_name, attempts, maxAttempts) => {
    const running = await runningItem(a, { attempts, maxAttempts, lockedSecondsAgo: 3600 });
    await setSetting(a, true);
    const { error } = await admin.rpc("claim_jobs", { p_limit: 0, p_global_max: 0, p_per_user_max: 0, p_visibility_seconds: 300, p_item_kinds: ["note"] });
    expect(error).toBeNull();
    expect(await itemRow(running.itemId)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await jobRows(running.itemId)).toEqual([expect.objectContaining({ status: "done", last_error: "not_analyzed", lock_token: null })]);
  });
});

describe("retry_item while the setting is on (the owner's decision of 6 December 2026)", () => {
  it("answers setting_on, and writes and counts nothing; the item stays failed", async () => {
    const failed = await failedItem(a);
    await setSetting(a, true);
    const before = { item: await itemRow(failed), jobs: await jobRows(failed), usage: await usageTokens(a) };
    expect((await a.client.rpc("retry_item", { p_item_id: failed })).data).toBe("setting_on");
    expect({ item: await itemRow(failed), jobs: await jobRows(failed), usage: await usageTokens(a) }).toEqual(before);
    expect(before.item).toMatchObject({ status: "failed" });
  });

  it("still answers not_retryable for a failure that cannot change, so turning the setting off is never suggested", async () => {
    const permanent = await failedItem(a, "file_missing", "missing");
    await setSetting(a, true);
    expect((await a.client.rpc("retry_item", { p_item_id: permanent })).data).toBe("not_retryable");
  });

  it("queues the item again once the setting is off", async () => {
    const failed = await failedItem(a);
    await setSetting(a, true);
    expect((await a.client.rpc("retry_item", { p_item_id: failed })).data).toBe("setting_on");
    await setSetting(a, false);
    expect((await a.client.rpc("retry_item", { p_item_id: failed })).data).toBe("queued");
    await park(a);
    expect(await itemRow(failed)).toMatchObject({ status: "pending" });
    expect((await usageTokens(a)).retries).toBe(1);
  });

  it("the route answers 409 setting_on with fixed words", async () => {
    const failed = await failedItem(a);
    await setSetting(a, true);
    const request = new Request(`http://localhost:3000/api/items/${failed}/retry`, {
      method: "POST",
      headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": a.id },
      body: "{}",
    });
    const response = await withJar(a.jar, () => retryRoute(request, { params: Promise.resolve({ id: failed }) }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "setting_on", message: "Trying again is paused while “Don't analyze new items” is on." });
    expect(await itemRow(failed)).toMatchObject({ status: "failed" });
  });

  it("the item page is told whether Try again is paused: the owner's own setting", async () => {
    const failed = await failedItem(a);
    expect((await withJar(a.jar, () => loadItemPage(failed))).retryPaused).toBe(false);
    await setSetting(a, true);
    expect((await withJar(a.jar, () => loadItemPage(failed))).retryPaused).toBe(true);
    // B's page knows nothing of A's setting.
    expect((await withJar(b.jar, () => loadItemPage(b.itemId))).retryPaused).toBe(false);
  });
});

describe("races with a second connection (threat 125)", () => {
  it("a save open first: turning the setting on waits for it, then stops it", async () => {
    const id = randomUUID();
    // Sealed before the race, so the save holds nothing but its own insert.
    const note = await sealedFor(a.id, "items.user_note", id, "racing save");
    const save = await holdOpen(async (tx) => {
      await asSession(tx, a);
      await tx`set local role authenticated`;
      await tx`insert into public.items (id, kind, user_note_sealed) values (${id}, 'note', ${note})`;
    });
    const turning = setSetting(a, true);
    expect(await settlesWithin(turning, 500)).toBe(false);
    await save.commit();
    await turning;
    await expectStopped(id);
  });

  it("the setting change open first: a save waits for it, then is saved \"don't analyze\" with no job", async () => {
    const change = await holdOpen(async (tx) => {
      await tx`insert into public.user_settings (user_id, skip_ai_by_default) values (${a.id}, true) on conflict (user_id) do update set skip_ai_by_default = true`;
    });
    const id = randomUUID();
    const row = await sessionRow(a.id, { id, kind: "note", user_note: "saved during the change" });
    // Sent once: each `then` of a query builder sends it again.
    const saving = Promise.resolve(a.client.from("items").insert(row));
    expect(await settlesWithin(saving, 500)).toBe(false);
    await change.commit();
    expect((await saving).error).toBeNull();
    expect(await itemRow(id)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await jobRows(id)).toEqual([]);
  });

  // QA's finding on the first build: a batch that leaves out "don't analyze" read the setting without the lock.
  it("a new import batch open first: the change waits for it, then turns it to \"don't analyze\", and its later images are not analyzed", async () => {
    const batch = randomUUID();
    const starting = await holdOpen(async (tx) => {
      await asSession(tx, a);
      await tx`set local role authenticated`;
      await tx`insert into public.imports (id) values (${batch})`;
    });
    const turning = setSetting(a, true);
    expect(await settlesWithin(turning, 500)).toBe(false);
    await starting.commit();
    await turning;
    expect((await sql`select skip_ai from public.imports where id = ${batch}`)[0].skip_ai).toBe(true);
    const image = randomUUID();
    const saved = await a.client.from("items").insert({ id: image, kind: "image", file_path: `${a.id}/${image}.png`, import_id: batch }).select("status, skip_ai").single();
    expect(saved.data).toEqual({ status: "ready", skip_ai: true });
    expect(await jobRows(image)).toEqual([]);
  });

  it("the setting change open first: a new import batch waits for it, then follows the setting", async () => {
    const change = await holdOpen(async (tx) => {
      await tx`insert into public.user_settings (user_id, skip_ai_by_default) values (${a.id}, true) on conflict (user_id) do update set skip_ai_by_default = true`;
    });
    const batch = randomUUID();
    const starting = Promise.resolve(a.client.from("imports").insert({ id: batch }).select("skip_ai").single());
    expect(await settlesWithin(starting, 500)).toBe(false);
    await change.commit();
    expect((await starting).data).toEqual({ skip_ai: true });
  });

  it("a retry open first: the change waits for it, then stops the retried item", async () => {
    const failed = await failedItem(a);
    const retrying = await holdOpen(async (tx) => {
      await asSession(tx, a);
      const [row] = await tx`select public.retry_item(${failed}) as answer`;
      return row.answer as string;
    });
    expect(retrying.value).toBe("queued");
    const turning = setSetting(a, true);
    expect(await settlesWithin(turning, 500)).toBe(false);
    await retrying.commit();
    await turning;
    expect(await itemRow(failed)).toMatchObject({ status: "ready", skip_ai: true });
    expect((await jobRows(failed)).at(-1)).toMatchObject({ status: "done", last_error: "not_analyzed" });
  });

  it("the setting change open first: a retry waits for it, then answers setting_on", async () => {
    const failed = await failedItem(a);
    const change = await holdOpen(async (tx) => {
      await tx`insert into public.user_settings (user_id, skip_ai_by_default) values (${a.id}, true) on conflict (user_id) do update set skip_ai_by_default = true`;
    });
    const retrying = Promise.resolve(a.client.rpc("retry_item", { p_item_id: failed }));
    expect(await settlesWithin(retrying, 500)).toBe(false);
    await change.commit();
    expect((await retrying).data).toBe("setting_on");
    expect(await itemRow(failed)).toMatchObject({ status: "failed" });
  });

  it("a claim committed first: the job stays running, the item is ready, and the worker ends it done with nothing stored", async () => {
    const note = await pendingItem(a);
    await makeDue(a);
    const { data: claimed, error } = await admin.rpc("claim_jobs", { p_limit: 20, p_global_max: 20, p_per_user_max: 20, p_visibility_seconds: 300, p_item_kinds: ["note"] });
    expect(error).toBeNull();
    const job = (claimed as { item_id: string; job_id: string; user_id: string; lock_token: string }[]).find((row) => row.item_id === note);
    expect(job).toBeDefined();
    await setSetting(a, true);
    expect(await itemRow(note)).toMatchObject({ status: "ready", skip_ai: true });
    expect((await jobRows(note))[0]).toMatchObject({ status: "running", lock_token: job!.lock_token });
    const stored = await admin.rpc("complete_enrich_job", completeArgs(job!));
    expect(stored.data).toBe("done");
    expect(await itemRow(note)).toMatchObject({ status: "ready", skip_ai: true });
    expect(await contentCount(note)).toEqual({ content: 0, vectors: 0 });
    expect((await jobRows(note))[0]).toMatchObject({ status: "done" });
  });
});

// ---------------------------------------------------------------------------

describe("cross-account (threat 126)", () => {
  it("A turning the setting on changes nothing of B's: waiting items, queued and running jobs, imports, usage and queue_served", async () => {
    await pendingItem(b);
    await pendingItem(b, "image");
    const batch = randomUUID();
    expect((await b.client.from("imports").insert({ id: batch, skip_ai: false })).error).toBeNull();
    await pendingItem(b, "image", { import_id: batch });
    await runningItem(b);
    await failedItem(b);
    await sql`insert into public.usage (user_id, day, captures) values (${b.id}, current_date, 4) on conflict (user_id, day) do update set captures = 4`;
    await sql`insert into public.queue_served (user_id, last_served_at) values (${b.id}, now()) on conflict (user_id) do nothing`;
    const before = await everything(b);
    // Positive case: A's own waiting item is stopped by the same change.
    const mine = await pendingItem(a);

    await setSetting(a, true);
    await expectStopped(mine);
    expect(await everything(b)).toBe(before);
  });

  it("A's setting on, a worker run still reads B's waiting note", async () => {
    const theirs = await pendingItem(b);
    const mine = await pendingItem(a);
    await makeDue(a);
    await makeDue(b);
    await setSetting(a, true);
    const { ai, calls } = countingAi();
    const result = await runOnce(ai);
    expect(result).toMatchObject({ claimed: 1, done: 1 });
    expect(calls.describe).toBe(1);
    expect(await itemRow(theirs)).toMatchObject({ status: "ready", skip_ai: false });
    expect(await contentCount(theirs)).toEqual({ content: 1, vectors: 1 });
    await expectStopped(mine);
  });

  it("B's update without a filter turns on only B's setting and stops only B's items", async () => {
    const mine = await pendingItem(a);
    const theirs = await pendingItem(b);
    await setSetting(a, false);
    await setSetting(b, false);
    const aBefore = await everything(a);
    const all = await b.client.from("user_settings").update({ skip_ai_by_default: true }).neq("user_id", randomUUID()).select("user_id");
    expect(all.data).toEqual([{ user_id: b.id }]);
    await expectStopped(theirs);
    expect(await everything(a)).toBe(aBefore);
    expect(await itemRow(mine)).toMatchObject({ status: "pending", skip_ai: false });
  });

  it("B's insert or upsert naming A is refused and stops nothing of A's", async () => {
    const mine = await pendingItem(a);
    const before = await everything(a);
    for (const write of [
      b.client.from("user_settings").insert({ user_id: a.id, skip_ai_by_default: true }),
      b.client.from("user_settings").upsert({ user_id: a.id, skip_ai_by_default: true }, { onConflict: "user_id" }),
    ]) {
      expect((await write).error?.code).toBe("42501");
    }
    expect(await everything(a)).toBe(before);
    expect(await itemRow(mine)).toMatchObject({ status: "pending" });
  });

  it("while A's change is held open, B's save and B's retry do not wait: the two accounts' lock keys differ", async () => {
    const [keys] = await sql`select private.skip_ai_lock_key(${a.id}) as a, private.skip_ai_lock_key(${b.id}) as b`;
    expect(keys.a).not.toBe(keys.b);
    const failed = await failedItem(b);
    // Sealed before A's change is held, so neither save waits on anything but the change.
    const theirs = await sessionRow(b.id, { kind: "note", user_note: "B saves during A's change" });
    const ours = await sessionRow(a.id, { kind: "note", user_note: "A saves during A's change" });
    const change = await holdOpen(async (tx) => {
      await tx`insert into public.user_settings (user_id, skip_ai_by_default) values (${a.id}, true) on conflict (user_id) do update set skip_ai_by_default = true`;
    });
    try {
      const saving = Promise.resolve(b.client.from("items").insert(theirs));
      const retrying = Promise.resolve(b.client.rpc("retry_item", { p_item_id: failed }));
      expect(await settlesWithin(Promise.all([saving, retrying]), 3000)).toBe(true);
      expect((await saving).error).toBeNull();
      expect((await retrying).data).toBe("queued");
      // Positive case: A's own save does wait.
      const mine = Promise.resolve(a.client.from("items").insert(ours));
      expect(await settlesWithin(mine, 500)).toBe(false);
      await change.commit();
      expect((await mine).error).toBeNull();
    } finally {
      await change.commit();
      await park(b);
    }
  });

  it("B's retry of A's failed item is not_found whether A's setting is on or off: it never reveals A's setting", async () => {
    const theirs = await failedItem(a);
    expect((await b.client.rpc("retry_item", { p_item_id: theirs })).data).toBe("not_found");
    await setSetting(a, true);
    expect((await b.client.rpc("retry_item", { p_item_id: theirs })).data).toBe("not_found");
    expect(await itemRow(theirs)).toMatchObject({ status: "failed" });
    // Positive case: A's own retry is answered with the setting.
    expect((await a.client.rpc("retry_item", { p_item_id: theirs })).data).toBe("setting_on");
  });

  it("B and a visitor cannot run the sweep, the lock key or the worker's functions", async () => {
    const private_ = ["private.user_settings_after_write()", "private.skip_ai_lock_key(uuid)"];
    const worker = [
      "public.fail_job(uuid, uuid, uuid, text, boolean, bigint, bigint, bigint)",
      "public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint, boolean, boolean)",
      "public.claim_jobs(integer, integer, integer, integer, text[], uuid[], uuid[], uuid[])",
    ];
    for (const fn of [...private_, ...worker]) {
      const [row] = await sql`select has_function_privilege('authenticated', ${fn}, 'execute') as authenticated, has_function_privilege('anon', ${fn}, 'execute') as anon`;
      expect({ fn, ...row }).toEqual({ fn, authenticated: false, anon: false });
    }
    for (const client of [b.client, anon]) {
      const { error } = await client.rpc("fail_job", { p_job_id: randomUUID(), p_user_id: a.id, p_lock_token: randomUUID(), p_error_code: "ai_error", p_retryable: true, p_ai_input_tokens: 0, p_ai_output_tokens: 0, p_embedding_tokens: 0 });
      expect(error?.code).toBe("42501");
    }
  });
});

describe("the catalog", () => {
  it("has the trigger on user_settings, after insert or update of the setting, for each row", async () => {
    const [trigger] = await sql`
      select t.tgenabled as enabled, pg_get_triggerdef(t.oid) as definition
        from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = 'user_settings' and t.tgname = 'user_settings_after_write'`;
    expect(trigger.enabled).toBe("O");
    expect(trigger.definition).toBe(
      "CREATE TRIGGER user_settings_after_write AFTER INSERT OR UPDATE OF skip_ai_by_default ON public.user_settings FOR EACH ROW EXECUTE FUNCTION private.user_settings_after_write()",
    );
  });

  it("runs the sweep with its owner's rights and a pinned search path; nobody else runs either new function", async () => {
    const rows = await sql`
      select p.proname as name, p.prosecdef as definer, p.proconfig::text[] as config,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('service_role', p.oid, 'execute') as service_role
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname in ('user_settings_after_write', 'skip_ai_lock_key')
       order by p.proname`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { name: "skip_ai_lock_key", definer: false, config: ['search_path=""'], authenticated: false, anon: false, service_role: false },
      { name: "user_settings_after_write", definer: true, config: ['search_path=""'], authenticated: false, anon: false, service_role: false },
    ]);
  });

  it("takes the account's lock in every database function that reads the setting, except the change itself", async () => {
    const readers = await sql`
      select n.nspname || '.' || p.proname as name, p.prosrc ~ 'skip_ai_lock_key' as locks
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and p.prosrc ~ 'public\.user_settings'
       order by 1`;
    expect(readers.map((row) => ({ ...row }))).toEqual([
      // Deleting an account (USE-105) makes the settings row if it is missing (USE-181) and locks it before it takes the account's lock, exclusive, as a change does.
      { name: "private.delete_account_now", locks: true },
      { name: "private.imports_before_insert", locks: true },
      { name: "private.items_before_insert", locks: true },
      // The owner's stop of an account (USE-116) locks the settings row
      // (USE-195) and turns the setting on as the settings page does, with a
      // write; the change's own trigger then takes the lock, exclusive,
      // before it looks for waiting items.
      { name: "private.stop_account", locks: false },
      // The change itself reads the row it was fired for (`new`), not the table.
      { name: "public.analyze_item", locks: true },
      { name: "public.retry_item", locks: true },
    ]);
  });

  it("keeps the grants of the functions it replaced", async () => {
    const check = async (fn: string) => {
      const [row] = await sql`select has_function_privilege('authenticated', ${fn}, 'execute') as authenticated, has_function_privilege('anon', ${fn}, 'execute') as anon, has_function_privilege('service_role', ${fn}, 'execute') as service_role`;
      return { ...row };
    };
    expect(await check("public.retry_item(uuid)")).toEqual({ authenticated: true, anon: false, service_role: false });
    // release_job as USE-52 replaced it, and claim_jobs as USE-56 did; their old signatures are gone (tests/db/catalog.test.ts).
    for (const fn of ["public.fail_job(uuid, uuid, uuid, text, boolean, bigint, bigint, bigint)", "public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint, boolean, boolean)", "public.claim_jobs(integer, integer, integer, integer, text[], uuid[], uuid[], uuid[])"]) {
      expect(await check(fn)).toEqual({ authenticated: false, anon: false, service_role: true });
    }
    const [insert] = await sql`
      select p.prosecdef as definer, p.proconfig::text[] as config, has_function_privilege('authenticated', p.oid, 'execute') as authenticated
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = 'items_before_insert'`;
    expect({ ...insert }).toEqual({ definer: true, config: ['search_path=""'], authenticated: false });
  });
});
