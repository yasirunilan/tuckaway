import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { createAiAdapter, type AiAdapter } from "@/lib/ai/adapter";
import type { BudgetSettings } from "@/lib/ai/budget";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter } from "@/lib/ai/fake";
import { enrichNote } from "@/lib/worker/enrichers/note";
import type { Enricher, EnricherRegistry } from "@/lib/worker/enrichers/types";
import { createQueue, type ClaimedJob, type ClaimOptions, type Queue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, sealedItem, type TestUser } from "./helpers";
import { completeArgs, SEALED_SHAPE, type Claimed } from "./queue-helpers";

// USE-56: a big screenshot import leaves room in the day for new saves.
// Imported images (jobs.priority 1) are read only while their owner's spend
// today is under 80% of the ceiling; everything else keeps the whole
// ceiling. One account's import never affects another's reading (threats
// 105, 170 and 173). A and B are two accounts; every case shows the other
// account still read, so none can pass on an empty database.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
// Counted instead of run: whether the import check starts a worker run is what these tests check.
const runs = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => void (runs.count += 1) }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const { POST: checkRoute } = await import("@/app/api/imports/[id]/check/route");
const { readOwnBudgetStatus } = await import("@/lib/budget/status");

const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

let a: SessionUser;
let b: SessionUser;

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("share-a"), createUserWithData("share-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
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
  await sql`delete from public.user_settings where user_id in (${a.id}, ${b.id})`;
  runs.count = 0;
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
  input: { kind: "text", source: "note", text: `an imported screenshot of a receipt ${item.id}` },
  embedText: "an imported screenshot of a receipt",
  fallback: { title: "Saved image", itemType: "image" },
});
const ENRICHERS: EnricherRegistry = { note: enrichNote, image: imageAsWords };

/** Set a user's spend today, in describe input tokens. */
async function setSpend(user: TestUser, tokens: number) {
  await sql`insert into public.usage (user_id, day, ai_input_tokens) values (${user.id}, (now() at time zone 'utc')::date, ${tokens})
            on conflict (user_id, day) do update set ai_input_tokens = ${tokens}`;
}

/** Everything a user has spent today, in tokens. */
async function spentToday(user: TestUser): Promise<number> {
  const [row] = await sql`select coalesce(sum(ai_input_tokens + ai_output_tokens + embedding_tokens), 0)::bigint as n from public.usage
                          where user_id = ${user.id} and day = (now() at time zone 'utc')::date`;
  return Number(row.n);
}

async function newImport(user: TestUser): Promise<string> {
  const id = randomUUID();
  const { error } = await user.client.from("imports").insert({ id, skip_ai: false });
  if (error) throw new Error(`import: ${error.message}`);
  return id;
}

/**
 * `count` imported images of `user`'s import, due a moment ago in the order
 * given. Inserted with the service key: since USE-102 an account adds at most
 * 50 new items a day itself, and these tests need imports of up to 1,000. The
 * insert trigger treats them as any imported image: the import's choice, a
 * background job, the import's 1,000 cap.
 */
async function addImported(user: TestUser, importId: string, count: number): Promise<string[]> {
  const rows = Array.from({ length: count }, () => {
    const id = randomUUID();
    return { id, user_id: user.id, kind: "image", file_path: `${user.id}/${id}.png`, import_id: importId };
  });
  const { error } = await admin.from("items").insert(rows);
  if (error) throw new Error(`add imported: ${error.message}`);
  const ids = rows.map((row) => row.id);
  // Older than anything saved after them, in their own order.
  await sql`update public.jobs j set run_after = now() - make_interval(secs => 3600 - x.n)
              from unnest(${ids}::uuid[]) with ordinality as x(id, n) where j.item_id = x.id and j.status = 'queued'`;
  return ids;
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

/** A note saved with the owner's own session, as the add box saves it. */
async function sessionNote(user: TestUser): Promise<string> {
  const { data, error } = await user.client.from("items").insert(await sessionRow(user.id, { kind: "note", user_note: "saved during the import" })).select("id").single();
  if (error) throw new Error(`note: ${error.message}`);
  return data.id;
}

/** A note saved by the server for its owner, as a capture token's save is made. */
async function serverNote(user: TestUser): Promise<string> {
  const { data, error } = await admin.from("items").insert(await sealedItem({ user_id: user.id, kind: "note", user_note: "shared from the phone" })).select("id").single();
  if (error) throw new Error(`note: ${error.message}`);
  return data.id;
}

type JobState = { item_id: string; status: string; attempts: number; run_after: Date; locked_at: Date | null; lock_token: string | null; last_error: string | null; config_answers: number; priority: number };

async function jobsOf(itemIds: string[]): Promise<JobState[]> {
  const rows = await sql`select item_id, status, attempts, run_after, locked_at, lock_token, last_error, config_answers, priority
                           from public.jobs where item_id = any (${itemIds}::uuid[]) order by run_after, id`;
  return rows.map((row) => ({ ...row }) as JobState);
}

async function statusOf(itemIds: string[]): Promise<string[]> {
  const rows = await sql`select x.id, i.status from unnest(${itemIds}::uuid[]) with ordinality as x(id, n) join public.items i on i.id = x.id order by x.n`;
  return rows.map((row) => row.status);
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

/** One worker run with the real queue and the fake provider, recording each claim and what it took. */
async function workerRun(options: { budget?: BudgetSettings; enrichers?: EnricherRegistry; runConcurrency?: number } = {}) {
  const { ai, meter } = fakeAi();
  const real = createQueue(admin);
  const claims: { options: ClaimOptions; jobs: ClaimedJob[] }[] = [];
  const queue: Queue = {
    ...real,
    async claimJobs(claim) {
      const jobs = await real.claimJobs(claim);
      claims.push({ options: structuredClone(claim), jobs });
      return jobs;
    },
  };
  const lines: Record<string, unknown>[] = [];
  const result = await runWorker(
    { queue, createAi: () => ai, readBudget: () => options.budget ?? BUDGET, now: Date.now, log: (line) => lines.push(line), enrichers: options.enrichers ?? ENRICHERS },
    { runConcurrency: options.runConcurrency ?? 2 },
  );
  const finished = lines.filter((line) => line.event === "job_finished").map((line) => ({ itemId: line.itemId as string, outcome: line.outcome as string, errorCode: line.errorCode as string | undefined }));
  return { result, meter, claims, finished };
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

const pageRequest = (path: string, user: TestUser) =>
  new Request(`http://localhost:3000${path}`, { method: "POST", headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": user.id }, body: "{}" });

async function checkImport(user: SessionUser, id: string): Promise<Response> {
  return withJar(user.jar, () => checkRoute(pageRequest(`/api/imports/${id}/check`, user), { params: Promise.resolve({ id }) }));
}

// ---------------------------------------------------------------------------
// The issue's proof: one user's import never affects another user's reading
// ---------------------------------------------------------------------------

describe("one worker run, two accounts", () => {
  it.each([
    ["A at 85% and B at 0", () => [a, b] as const],
    ["B at 85% and A at 0", () => [b, a] as const],
  ])("%s: the held account's images wait in place; its note, and everything of the other's, is read", async (_name, accounts) => {
    const [held, open] = accounts();
    await setSpend(held, 0.85 * DOLLAR);
    const heldImages = await addImported(held, await newImport(held), 3);
    const openImages = await addImported(open, await newImport(open), 3);
    const heldNote = await sessionNote(held);
    const openNote = await sessionNote(open);
    const before = await jobsOf(heldImages);
    const spent = { held: await spentToday(held), open: await spentToday(open) };

    const { meter, result } = await workerRun();

    expect(result.status).toBe("ok");
    expect(await statusOf([...openImages, openNote, heldNote])).toEqual(["ready", "ready", "ready", "ready", "ready"]);
    expect(await statusOf(heldImages)).toEqual(["pending", "pending", "pending"]);
    // Not failed, no attempt lost, and the same place in line.
    const after = await jobsOf(heldImages);
    expect(after.map((job) => ({ status: job.status, attempts: job.attempts, run_after: job.run_after, config_answers: job.config_answers }))).toEqual(
      before.map((job) => ({ status: "queued", attempts: job.attempts, run_after: job.run_after, config_answers: 0 })),
    );
    // Five descriptions: the open account's four items and the held account's note.
    expect(meter.describe).toHaveLength(5);
    expect(await spentToday(held)).toBeGreaterThan(spent.held);
    expect(await spentToday(open)).toBeGreaterThan(spent.open);
    // The held account's images were never sent: none of them has a description.
    expect(await sql`select item_id from public.item_content where item_id = any (${heldImages}::uuid[])`).toHaveLength(0);
    expect(await sql`select item_id from public.item_content where item_id = any (${openImages}::uuid[])`).toHaveLength(3);
  });

  it("puts the other account's first imported image in the run's first claim, beside a held import of 1,000", async () => {
    await setSpend(a, 0.85 * DOLLAR);
    const many = await addImported(a, await newImport(a), 1000);
    const [theirs] = await addImported(b, await newImport(b), 1);

    const { claims } = await workerRun();

    expect(claims[0].jobs.map((job) => job.itemId)).toContain(theirs);
    expect(await statusOf([theirs])).toEqual(["ready"]);
    // A's import was claimed once in the whole run, and every later claim left it out.
    const [{ claimed }] = await sql`select count(*)::int as claimed from public.jobs where item_id = any (${many}::uuid[]) and last_error is not null`;
    expect(claimed).toBe(1);
    expect(claims.slice(1).every((claim) => claim.options.skipBackgroundUsers.includes(a.id))).toBe(true);
    const [{ waiting }] = await sql`select count(*)::int as waiting from public.items where id = any (${many}::uuid[]) and status = 'pending'`;
    expect(waiting).toBe(1000);
  });
});

// ---------------------------------------------------------------------------
// claim_jobs's list of held users (threat 170)
// ---------------------------------------------------------------------------

describe("claim_jobs with a list of held users", () => {
  it("leaves out the named account's imported images only, writes nothing to them, and the next claim takes them", async () => {
    const mine = await addImported(a, await newImport(a), 2);
    const note = await sessionNote(a);
    const [theirs] = await addImported(b, await newImport(b), 1);
    const before = await jobsOf(mine);

    const { data, error } = await claimRaw({ p_skip_background_users: [a.id] });
    expect(error).toBeNull();
    const claimed = data as (Claimed & { priority: number })[];
    expect(claimed.map((job) => job.item_id).sort()).toEqual([note, theirs].sort());
    expect(await jobsOf(mine)).toEqual(before);
    await finish(claimed);

    const { data: next } = await claimRaw({});
    expect((next as Claimed[]).map((job) => job.item_id).sort()).toEqual([...mine].sort());
    await finish(next as Claimed[]);
  });

  it("with another account's id in it, leaves out only that account's imports, for that claim only", async () => {
    const [mine] = await addImported(a, await newImport(a), 1);
    const [theirs] = await addImported(b, await newImport(b), 1);
    const before = await jobsOf([theirs]);

    const { data } = await claimRaw({ p_skip_background_users: [b.id] });
    expect((data as Claimed[]).map((job) => job.item_id)).toEqual([mine]);
    expect(await jobsOf([theirs])).toEqual(before);
    await finish(data as Claimed[]);

    const { data: next } = await claimRaw({});
    expect((next as Claimed[]).map((job) => job.item_id)).toEqual([theirs]);
    await finish(next as Claimed[]);
  });

  it("returns each job's priority: 0 for a note, 1 for an imported image, 0 for a retried imported image", async () => {
    const note = await sessionNote(a);
    const [image, retried] = await addImported(a, await newImport(a), 2);
    await sql`update public.jobs set status = 'failed', last_error = 'ai_error' where item_id = ${retried}`;
    await sql`update public.items set status = 'failed' where id = ${retried}`;
    expect((await a.client.rpc("retry_item", { p_item_id: retried })).data).toBe("queued");

    const { data } = await claimRaw({});
    const priorities = Object.fromEntries((data as (Claimed & { priority: number })[]).map((job) => [job.item_id, job.priority]));
    expect(priorities).toEqual({ [note]: 0, [image]: 1, [retried]: 0 });
    await finish(data as Claimed[]);
  });

  it("refuses a null list, a null id, 101 ids or a list of more than one dimension, takes 100, and still answers callers with 5 or 6 arguments", async () => {
    for (const list of [null, [a.id, null], Array.from({ length: 101 }, () => randomUUID()), [[a.id], [b.id]]]) {
      const { error } = await claimRaw({ p_skip_background_users: list });
      expect(error?.code).toBe("22023");
    }
    const note = await sessionNote(a);
    const hundred = await claimRaw({ p_skip_background_users: Array.from({ length: 100 }, () => randomUUID()) });
    expect(hundred.error).toBeNull();
    expect((hundred.data as Claimed[]).map((job) => job.item_id)).toEqual([note]);
    await finish(hundred.data as Claimed[]);

    const five = await admin.rpc("claim_jobs", { p_limit: 1, p_global_max: 20, p_per_user_max: 20, p_visibility_seconds: 300, p_item_kinds: ["note"] });
    const six = await admin.rpc("claim_jobs", { p_limit: 1, p_global_max: 20, p_per_user_max: 20, p_visibility_seconds: 300, p_item_kinds: ["note"], p_skip_job_ids: [] });
    expect([five.error, six.error]).toEqual([null, null]);
  });
});

// ---------------------------------------------------------------------------
// The share, in a worker run
// ---------------------------------------------------------------------------

describe("the share", () => {
  it("holds an imported image at exactly 80%, and reads one just under", async () => {
    const [image] = await addImported(a, await newImport(a), 1);
    await setSpend(a, 0.8 * DOLLAR);
    const held = await workerRun();
    expect(held.meter.describe).toHaveLength(0);
    expect(held.finished).toEqual([{ itemId: image, outcome: "released", errorCode: "ai_ceiling_import" }]);

    await setSpend(a, 0.8 * DOLLAR - 1);
    const read = await workerRun();
    expect(read.meter.describe).toHaveLength(1);
    expect(await statusOf([image])).toEqual(["ready"]);
  });

  it("at the whole ceiling, holds a note in its place, and the images keep theirs (USE-69)", async () => {
    await setSpend(a, DOLLAR);
    const images = await addImported(a, await newImport(a), 2);
    const note = await sessionNote(a);
    const before = await jobsOf(images);
    const [noteBefore] = await jobsOf([note]);

    const { meter, claims } = await workerRun();

    expect(meter.describe).toHaveLength(0);
    const [held] = await jobsOf([note]);
    // No wait and not the next UTC midnight: the same place in line.
    expect(held).toMatchObject({ status: "queued", attempts: 0, last_error: "ai_ceiling_user", run_after: noteBefore.run_after });
    expect(claims.slice(1).every((claim) => claim.options.skipUsers.includes(a.id))).toBe(true);
    // The images keep their place and their attempts. The first claim took the
    // note and the first image together; after that the run left every job of
    // the account out, so the second was never claimed.
    const after = await jobsOf(images);
    expect(after.map((job) => ({ status: job.status, attempts: job.attempts, run_after: job.run_after }))).toEqual(
      before.map((job) => ({ status: "queued", attempts: 0, run_after: job.run_after })),
    );
    expect(after.map((job) => job.last_error)).toEqual(["ai_ceiling_import", null]);
  });

  it("reads nothing in either lane with a ceiling of 0", async () => {
    const [image] = await addImported(a, await newImport(a), 1);
    const note = await sessionNote(a);
    const { meter, finished } = await workerRun({ budget: { ...BUDGET, userCeilingUsd: 0 } });
    expect(meter.describe).toHaveLength(0);
    expect(finished.map((line) => line.errorCode).sort()).toEqual(["ai_ceiling_import", "ai_ceiling_user"]);
    expect(await statusOf([image, note])).toEqual(["pending", "pending"]);
  });

  it("at 85%, still reads a retried imported image, a note saved with a session and one saved by the server", async () => {
    await setSpend(a, 0.85 * DOLLAR);
    const [retried, waiting] = await addImported(a, await newImport(a), 2);
    await sql`update public.jobs set status = 'failed', last_error = 'ai_error' where item_id = ${retried}`;
    await sql`update public.items set status = 'failed' where id = ${retried}`;
    expect((await a.client.rpc("retry_item", { p_item_id: retried })).data).toBe("queued");
    const typed = await sessionNote(a);
    const shared = await serverNote(a);

    const { meter } = await workerRun();

    expect(meter.describe).toHaveLength(3);
    expect(await statusOf([retried, typed, shared, waiting])).toEqual(["ready", "ready", "ready", "pending"]);
  });

  it("after the day turns, reads the held images oldest first, with nothing done by anyone", async () => {
    await setSpend(a, 0.85 * DOLLAR);
    const images = await addImported(a, await newImport(a), 3);
    await workerRun();
    expect(await statusOf(images)).toEqual(["pending", "pending", "pending"]);

    // Today's spend becomes yesterday's, as midnight UTC would make it.
    await sql`update public.usage set day = day - 1 where user_id = ${a.id}`;
    const { finished } = await workerRun({ runConcurrency: 1 });
    expect(finished.map((line) => line.itemId)).toEqual(images);
    expect(await statusOf(images)).toEqual(["ready", "ready", "ready"]);
  });

  it("makes no describe call when spend reaches 80% while the image is read, and the image keeps its place", async () => {
    const [image] = await addImported(a, await newImport(a), 1);
    const before = await jobsOf([image]);
    // Another job of the same account is paid for while this image's file is read.
    const slowRead: Enricher = async (item, context) => {
      await setSpend(a, 0.85 * DOLLAR);
      return imageAsWords(item, context);
    };
    const { meter, finished } = await workerRun({ enrichers: { note: enrichNote, image: slowRead } });
    expect(meter.describe).toHaveLength(0);
    expect(finished).toEqual([{ itemId: image, outcome: "released", errorCode: "ai_ceiling_import" }]);
    const [after] = await jobsOf([image]);
    expect({ ...after, last_error: null }).toEqual({ ...before[0], last_error: null });
  });

  it("never counts a hold as a wrong-setting answer (USE-52)", async () => {
    await setSpend(a, 0.85 * DOLLAR);
    const [image] = await addImported(a, await newImport(a), 1);
    for (let run = 0; run < 3; run++) await workerRun();
    expect(await jobsOf([image])).toEqual([expect.objectContaining({ status: "queued", attempts: 0, config_answers: 0, last_error: "ai_ceiling_import" })]);
  });

  it("closes a held import as not analyzed when 'Don't analyze new items' is turned on, and its item is ready (USE-54)", async () => {
    await setSpend(a, 0.85 * DOLLAR);
    const [image] = await addImported(a, await newImport(a), 1);
    await workerRun();
    const { error } = await a.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" });
    expect(error).toBeNull();
    expect(await jobsOf([image])).toEqual([expect.objectContaining({ status: "done", last_error: "not_analyzed" })]);
    expect(await statusOf([image])).toEqual(["ready"]);
  });
});

// ---------------------------------------------------------------------------
// What each account's screens are told (threat 173)
// ---------------------------------------------------------------------------

describe("each account's screens", () => {
  // At the default prices a describe output token is $0.50 a million, so
  // 160,000 of them are $0.08: exactly 80% of the default $0.10 (USE-117).
  const atShare = async (user: TestUser) =>
    sql`insert into public.usage (user_id, day, ai_output_tokens) values (${user.id}, (now() at time zone 'utc')::date, 160000)
        on conflict (user_id, day) do update set ai_output_tokens = 160000`;

  it("at the same moment, A's status says imports and B's nothing; A's check starts no run and B's does", async () => {
    await atShare(a);
    const mine = await newImport(a);
    await addImported(a, mine, 1);
    const theirs = await newImport(b);
    await addImported(b, theirs, 3);

    const [statusA, statusB] = await Promise.all([readOwnBudgetStatus(a.client, Date.now(), { userId: a.id }), readOwnBudgetStatus(b.client, Date.now(), { userId: b.id })]);
    expect(statusA).toMatchObject({ spentUsd: 0.08, paused: "imports" });
    expect(statusB).toMatchObject({ spentUsd: 0, paused: null, resumesAt: null });

    const replyA = await (await checkImport(a, mine)).json();
    expect(replyA.budget).toMatchObject({ spentUsd: 0.08, paused: "imports" });
    expect(runs.count).toBe(0);
    const replyB = await (await checkImport(b, theirs)).json();
    expect(replyB.budget).toMatchObject({ spentUsd: 0, paused: null });
    expect(runs.count).toBe(1);
    // Neither reply holds the other account's amounts.
    expect(JSON.stringify(replyB)).not.toContain("0.08");
  });

  // USE-76: at QA's prices this mix is exactly $0.24 of $0.30. Floating point
  // made it 0.23999999999999996: the screens showed no pause and the check
  // started runs that only claimed A's images and gave them back. QA's
  // ceiling is stated, since the default became $0.10 (USE-117).
  it("at QA's exact 80%, A's status and check say imports and start no run, B's start one, and a run holds A's image only", async () => {
    vi.stubEnv("AI_DAILY_CEILING_PER_USER_USD", "0.3");
    // The whole app's ceiling (USE-100) far away: other files' spend on the stack is not this test's.
    vi.stubEnv("AI_DAILY_CEILING_APP_USD", "1000");
    vi.stubEnv("AI_DESCRIBE_INPUT_PRICE_PER_MTOK", "0.15");
    vi.stubEnv("AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK", "0.6");
    vi.stubEnv("AI_EMBED_PROVIDER", "fake");
    vi.stubEnv("AI_EMBED_PRICE_PER_MTOK", "0.03");
    try {
      const settings = (await import("@/lib/ai/budget")).readBudgetSettings();
      expect(settings).toMatchObject({ userCeilingUsd: 0.3, prices: { describeInput: 0.15, describeOutput: 0.6, embed: 0.03 } });
      await sql`insert into public.usage (user_id, day, ai_input_tokens, ai_output_tokens, embedding_tokens)
                values (${a.id}, (now() at time zone 'utc')::date, 20731, 392883, 38685)
                on conflict (user_id, day) do update set ai_input_tokens = 20731, ai_output_tokens = 392883, embedding_tokens = 38685`;
      const mine = await newImport(a);
      const [image] = await addImported(a, mine, 1);
      const theirs = await newImport(b);
      const [theirImage] = await addImported(b, theirs, 1);

      const [statusA, statusB] = await Promise.all([readOwnBudgetStatus(a.client, Date.now(), { userId: a.id }), readOwnBudgetStatus(b.client, Date.now(), { userId: b.id })]);
      expect(statusA).toMatchObject({ spentUsd: 0.24, paused: "imports", importPace: { today: 0 } });
      expect(statusB).toMatchObject({ spentUsd: 0, paused: null, resumesAt: null });

      const replyA = await (await checkImport(a, mine)).json();
      expect(replyA.budget).toMatchObject({ spentUsd: 0.24, paused: "imports", importPace: { today: 0 } });
      expect(runs.count).toBe(0);
      const replyB = await (await checkImport(b, theirs)).json();
      expect(replyB.budget).toMatchObject({ spentUsd: 0, paused: null });
      expect(runs.count).toBe(1);

      // The worker draws the same line: A's image waits in place, A's note and B's image are read.
      const note = await sessionNote(a);
      const { finished } = await workerRun({ budget: settings });
      expect(finished).toContainEqual({ itemId: image, outcome: "released", errorCode: "ai_ceiling_import" });
      expect(await statusOf([note, theirImage, image])).toEqual(["ready", "ready", "pending"]);
      expect(await jobsOf([image])).toEqual([expect.objectContaining({ status: "queued", attempts: 0, last_error: "ai_ceiling_import" })]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("B's pace and waiting count do not move when A's use, descriptions and imports change", async () => {
    const mine = await newImport(a);
    await addImported(a, mine, 1000);
    const theirs = await newImport(b);
    await addImported(b, theirs, 3);

    const first = await (await checkImport(b, theirs)).json();
    expect(first.importsWaiting).toBe(3);
    expect(first.budget.importPace).toEqual({ today: 50, perDay: 50, basis: "typical" });
    // A's own count is A's.
    expect((await (await checkImport(a, mine)).json()).importsWaiting).toBe(1000);

    await atShare(a);
    await sql`update public.usage set ai_input_tokens = 50000000 where user_id = ${a.id}`;
    const more = await newImport(a);
    await addImported(a, more, 25);
    // 25 of A's described in the window: enough for A's own basis, and none of it B's.
    const described = await sql`select id from public.items where user_id = ${a.id} and import_id = ${more}`;
    for (const { id } of described) {
      await sql`insert into public.item_content (item_id, user_id, title_sealed, item_type_sealed) values (${id}, ${a.id}, ${SEALED_SHAPE}, ${SEALED_SHAPE})`;
    }

    const again = await (await checkImport(b, theirs)).json();
    expect(again.importsWaiting).toBe(3);
    expect(again.budget).toEqual(first.budget);
  });

  it("answers A's check of B's import 404, with no waiting count and nothing of B's", async () => {
    const theirs = await newImport(b);
    await addImported(b, theirs, 3);
    const response = await checkImport(a, theirs);
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body).not.toHaveProperty("importsWaiting");
    expect(body).not.toHaveProperty("budget");
    // B's own check of it answers.
    expect((await (await checkImport(b, theirs)).json()).importsWaiting).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Grants
// ---------------------------------------------------------------------------

describe("grants", () => {
  it("lets neither signed-in users nor visitors run the new claim_jobs, even naming real accounts, and the service role can", async () => {
    const args = { p_limit: 1, p_global_max: 1, p_per_user_max: 1, p_visibility_seconds: 300, p_item_kinds: ["note"], p_skip_job_ids: [], p_skip_background_users: [b.id] };
    for (const client of [a.client, anon]) {
      const { data, error } = await client.rpc("claim_jobs", args);
      expect(data).toBeNull();
      expect(error).not.toBeNull();
    }
    expect((await admin.rpc("claim_jobs", args)).error).toBeNull();
  });

  it("still lets no signed-in user read jobs, while the service role can", async () => {
    await sessionNote(a);
    const { data, error } = await a.client.from("jobs").select("id").eq("user_id", a.id);
    expect(data ?? []).toEqual([]);
    expect(error).not.toBeNull();
    expect((await admin.from("jobs").select("id").eq("user_id", a.id)).data?.length).toBeGreaterThan(0);
  });
});
