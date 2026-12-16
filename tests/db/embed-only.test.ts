import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { createAiAdapter, createAiAdapterFromConfig, type AiAdapter } from "@/lib/ai/adapter";
import type { BudgetSettings } from "@/lib/ai/budget";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { readAiConfig } from "@/lib/ai/config";
import { AiCallError } from "@/lib/ai/errors";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter, FAKE_EMBEDDING_DIMENSIONS, fakeBilled, fakeEmbedding } from "@/lib/ai/fake";
import { embedOnlyText } from "@/lib/worker/embed-only";
import type { EnricherRegistry } from "@/lib/worker/enrichers/types";
import { createQueue, type ClaimedJob, type Queue } from "@/lib/worker/queue";
import { runWorker, type WorkerOptions } from "@/lib/worker/run";

import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, sealedContent, sealedFor, sealedItem, type TestUser } from "./helpers";
import { correctAs, openedContent, openedItem, scrambledFor } from "./opened";
import { addNote, ageLock, claim, failArgs, NOTES_ONLY, snapshot, usageTotal } from "./queue-helpers";

// USE-51: an item that has a description and no vector gets one at a later
// worker run, through an embed-only job: one embed call made from what is
// stored, no page fetch, no file read and no describe call. Two accounts, A
// and B; every case that shows something left alone also shows the other
// account's work done, so none can pass on an empty database.
//
// The embed-only claim queues work for every account on the stack that has a
// candidate item. Test accounts are made and deleted by the files that use
// them; an account that is not a test account must not be written to, so the
// file stops first if one has a candidate (see `beforeAll`).

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

let a: TestUser;
let b: TestUser;

const realFetch = globalThis.fetch;

/** Items of accounts that are not test accounts that the embed-only claim would queue work for. */
async function otherAccountsCandidates(): Promise<number> {
  const [row] = await sql`
    select count(*)::int as n
      from public.items i
      join public.item_content ic on ic.item_id = i.id and ic.user_id = i.user_id
     where i.status = 'ready' and not i.skip_ai and ic.model is not null
       and not exists (select 1 from public.item_embeddings e where e.item_id = i.id)
       and not exists (select 1 from auth.users u where u.id = i.user_id and u.email like '%@example.test')`;
  return row.n;
}

beforeAll(async () => {
  const others = await otherAccountsCandidates();
  if (others > 0) {
    throw new Error(`Accounts that are not test accounts have ${others} items an embed-only claim would queue work for. Run these tests on a stack of your own.`);
  }
  [a, b] = await Promise.all([createUserWithData("embed-only-a"), createUserWithData("embed-only-b")]);
});

beforeEach(async () => {
  // The seeded image items' jobs: no run here reads them.
  await parkQueuedJobs(a, b);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("an embed-only test tried to use the network");
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  // Every item a test added, with its jobs, content and vectors; the seeded ones stay.
  for (const user of [a, b]) {
    await admin.from("items").delete().eq("user_id", user.id).not("id", "in", `(${user.itemId},${user.imageItemId})`);
  }
  await sql`delete from public.queue_served where user_id in (${a.id}, ${b.id})`;
  await sql`delete from public.usage where user_id in (${a.id}, ${b.id})`;
  await sql`delete from public.user_settings where user_id in (${a.id}, ${b.id})`;
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const EMBED_MODEL = "fake/embed-v2";

type Described = { title?: string | null; summary?: string | null; tags?: string[]; text?: string | null; model?: string | null };

/**
 * A ready item with a description and no vector, as one saved while no
 * embedding model was set ends up. Saved "don't analyze", so no job is
 * queued, and then switched back through a privileged connection: signed-in
 * users cannot write the mark (USE-85).
 */
async function described(user: TestUser, seed: { kind?: "note" | "link"; note?: string | null; content?: Described | null; skipAi?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  const kind = seed.kind ?? "note";
  const note = seed.note === undefined ? `a note of ${id}` : seed.note;
  // Sealed with the account's own key, as the app stores them (USE-143).
  const item = await admin.from("items").insert(await sealedItem({ id, user_id: user.id, kind, user_note: note, source_url: kind === "link" ? `https://example.com/${id}` : null, skip_ai: true }));
  if (item.error) throw new Error(`item: ${item.error.message}`);
  if (!seed.skipAi) await sql`update public.items set skip_ai = false where id = ${id}`;
  if (seed.content !== null) {
    const content = { title: "An AI title", summary: "An AI summary", tags: ["alpha"], text: null, model: "fake/describe-v1", ...seed.content };
    const written = await admin
      .from("item_content")
      .insert(await sealedContent({ item_id: id, user_id: user.id, title: content.title, summary: content.summary, tags: content.tags, extracted_text: content.text, model: content.model }));
    if (written.error) throw new Error(`content: ${written.error.message}`);
  }
  return id;
}

/** A metered adapter with the fake models: the meter counts every describe and embed request. */
function metered(embed: Parameters<typeof createFakeEmbeddingModel>[0] = {}) {
  const meter = createFakeMeter();
  const ai = createAiAdapter({
    describe: { model: createFakeLanguageModel({ meter }), id: "fake/describe-v1" },
    embed: { model: createFakeEmbeddingModel({ meter, ...embed }), id: EMBED_MODEL },
  });
  return { ai, meter };
}

/** An enricher registry that only counts: an embed-only job must never reach it. */
function spyEnrichers() {
  let calls = 0;
  const registry: EnricherRegistry = {
    note: async () => {
      calls++;
      throw new Error("an embed-only job reached an enricher");
    },
  };
  return { registry, calls: () => calls };
}

/** A worker run with the embed-only lane, as the deployment's run has it. */
function run(ai: AiAdapter, options: { queue?: ReturnType<typeof createQueue>; budget?: BudgetSettings; enrichers?: EnricherRegistry; worker?: Partial<WorkerOptions> } = {}) {
  const lines: Record<string, unknown>[] = [];
  const queue = options.queue ?? createQueue(admin);
  const result = runWorker(
    { queue, embedOnly: queue, createAi: () => ai, readBudget: () => options.budget ?? FAR_CEILINGS, now: Date.now, log: (fields) => void lines.push({ ...fields }), enrichers: options.enrichers ?? NOTES_ONLY },
    options.worker,
  );
  return { result, lines };
}

type EmbedClaimed = { job_id: string; user_id: string; item_id: string; kind: string; attempts: number; max_attempts: number; lock_token: string; priority: number };

/** The embed-only claim, through the database API, as the worker calls it. */
async function claimEmbeds(args: Record<string, unknown> = {}): Promise<EmbedClaimed[]> {
  const { data, error } = await admin.rpc("claim_embed_jobs", { p_limit: 10, p_global_max: 10, p_per_user_max: 2, p_skip_background_users: [], p_skip_users: [], ...args });
  if (error) throw new Error(`claim_embed_jobs: ${error.code}`);
  return data as EmbedClaimed[];
}

const finishArgs = (job: Pick<EmbedClaimed, "job_id" | "user_id" | "lock_token">, overrides: Record<string, unknown> = {}) => ({
  p_job_id: job.job_id,
  p_user_id: job.user_id,
  p_lock_token: job.lock_token,
  p_outcome: "done",
  p_error_code: "nothing_to_embed",
  p_wait_seconds: 0,
  p_next_utc_day: false,
  p_embedding: null,
  p_embedding_model: null,
  p_embedding_tokens: 0,
  ...overrides,
});

async function finish(args: Record<string, unknown>): Promise<string> {
  const { data, error } = await admin.rpc("finish_embed_job", args);
  if (error) return `error:${error.code}`;
  return data as string;
}

type JobRow = { id: string; user_id: string; item_id: string; status: string; attempts: number; priority: number; last_error: string | null; run_after: Date; lock_token: string | null };

async function reindexJobs(user: TestUser): Promise<JobRow[]> {
  return (await sql`select id, user_id, item_id, status, attempts, priority, last_error, run_after, lock_token from public.jobs where user_id = ${user.id} and kind = 'reindex' order by created_at, id`) as unknown as JobRow[];
}

async function vectorsOf(itemId: string) {
  return sql`select user_id, model, dimensions, embedding::text as embedding from public.item_embeddings where item_id = ${itemId}`;
}

async function contentRow(itemId: string) {
  const [row] = await sql`select * from public.item_content where item_id = ${itemId}`;
  return row;
}

async function itemRow(itemId: string) {
  const [row] = await sql`select * from public.items where id = ${itemId}`;
  return row;
}

/** The text an embed-only job sends for an item, from what is stored now. */
async function storedText(itemId: string): Promise<string> {
  const item = (await openedItem(itemId))!;
  const content = await openedContent(itemId);
  return embedOnlyText({
    item: { id: item.id, userId: item.user_id, kind: item.kind, status: item.status, skipAi: item.skip_ai, userNote: item.user_note ?? null },
    content: content ? { title: content.title, summary: content.summary, tags: content.tags, extractedText: content.extracted_text, model: content.model } : null,
  });
}

const parseVector = (text: string) => JSON.parse(text) as number[];

/**
 * A search by meaning alone, as `client`: no words, so only the vector can
 * find anything. "car", the query these tests stand for, shares no word with
 * any note here.
 */
function meaningOnly(client: SupabaseClient, vector: number[], floor: number) {
  const none: number[] = [];
  return client.rpc("search_sealed_items", {
    p_title: none,
    p_about: none,
    p_text: none,
    p_note: none,
    p_link: none,
    p_embedding: vector,
    p_embedding_model: EMBED_MODEL,
    p_min_similarity: floor,
    p_strong_similarity: null,
    p_limit: 51,
  });
}

const cosine = (x: number[], y: number[]) => {
  const dot = x.reduce((sum, value, n) => sum + value * y[n], 0);
  return dot / (Math.hypot(...x) * Math.hypot(...y));
};

/** Make a user's spend today `tokens` describe input tokens. */
async function setSpend(user: TestUser, tokens: number) {
  await sql`insert into public.usage (user_id, day, ai_input_tokens) values (${user.id}, (now() at time zone 'utc')::date, ${tokens})
            on conflict (user_id, day) do update set ai_input_tokens = ${tokens}`;
}

/** $1 per million tokens of every kind and a ceiling of $1: a million tokens is the whole day, 800,000 the 80% line. */
const BUDGET: BudgetSettings = { userCeilingUsd: 1, prices: { describeInput: 1, describeOutput: 1, embed: 1 }, appCeilingUsd: 1000, typicalImageTokens: { input: 6000, output: 2000, embed: 1000 } };

// ---------------------------------------------------------------------------
// Done when, line 1: a ready item with no vector gets one later, without
// being described again.
// ---------------------------------------------------------------------------

describe("a ready item with a description and no vector", () => {
  it("saved while no embedding model was set, gets its vector at a later run, and is then found by meaning", async () => {
    const note = await addNote(a, "sell the automobile before winter");
    // No embedding model: the note is described and stored without a vector,
    // and the lane queues nothing, even when it is given.
    const first = run(createAiAdapterFromConfig(readAiConfig({ AI_DESCRIBE_PROVIDER: "fake" })));
    expect(await first.result).toMatchObject({ status: "ok", claimed: 1, done: 1 });
    expect(await itemRow(note.itemId)).toMatchObject({ status: "ready", skip_ai: false });
    expect(await vectorsOf(note.itemId)).toEqual([]);
    expect(await reindexJobs(a)).toEqual([]);

    // The query as A's search sends it: scrambled with A's key (USE-139).
    const query = await scrambledFor(a.id, fakeEmbedding("car"));
    const byMeaning = (floor: number) => meaningOnly(a.client, query, floor);
    expect((await byMeaning(0.01)).data).toEqual([]);

    const contentBefore = await contentRow(note.itemId);
    const itemBefore = await itemRow(note.itemId);
    const text = await storedText(note.itemId);
    const usageA = await usageTotal(a);
    const usageB = await usageTotal(b);
    const otherB = await snapshot(b);

    const { ai, meter } = metered();
    const enrichers = spyEnrichers();
    const queue = createQueue(admin);
    let reads = 0;
    const counted = { ...queue, readFile: (...args: Parameters<Queue["readFile"]>) => (reads++, queue.readFile(...args)) };
    const later = run(ai, { queue: counted, enrichers: enrichers.registry });
    expect(await later.result).toMatchObject({ status: "ok", claimed: 1, done: 1, failed: 0, errors: 0 });

    // One embed call, and nothing else: no describe call, no enricher, no file read.
    expect(meter.describe).toEqual([]);
    expect(meter.embed).toHaveLength(1);
    expect(enrichers.calls()).toBe(0);
    expect(reads).toBe(0);

    const vectors = await vectorsOf(note.itemId);
    expect(vectors.map(({ user_id, model, dimensions }) => ({ user_id, model, dimensions }))).toEqual([{ user_id: a.id, model: EMBED_MODEL, dimensions: FAKE_EMBEDDING_DIMENSIONS }]);
    // Stored scrambled with A's key (USE-139), never as the model made it.
    expect(parseVector(vectors[0].embedding)).toEqual((await scrambledFor(a.id, fakeEmbedding(text))).map((value) => expect.closeTo(value, 5)));
    expect(parseVector(vectors[0].embedding)).not.toEqual(fakeEmbedding(text).map((value) => expect.closeTo(value, 5)));
    // The description and the item are as they were, field by field.
    expect(await contentRow(note.itemId)).toEqual(contentBefore);
    expect(await itemRow(note.itemId)).toEqual(itemBefore);
    expect(await reindexJobs(a)).toEqual([expect.objectContaining({ user_id: a.id, item_id: note.itemId, status: "done", attempts: 1, priority: 1, last_error: null, lock_token: null })]);

    // Its tokens are counted for A, as embedding tokens only. B's rows do not move.
    const billed = fakeBilled(meter).embedding;
    expect(billed).toBeGreaterThan(0);
    expect(await usageTotal(a)).toEqual({ ...usageA, embedding: usageA.embedding + billed });
    expect(await usageTotal(b)).toEqual(usageB);
    expect(await snapshot(b)).toBe(otherB);

    // Found by meaning now: "car" shares no word with the note.
    const similarity = cosine(query, parseVector(vectors[0].embedding));
    expect(similarity).toBeGreaterThan(0);
    const hits = (await byMeaning(similarity - 1e-6)).data as { id: string }[];
    expect(hits.map((hit) => hit.id)).toEqual([note.itemId]);
    // And never by B.
    // Not with A's query copied, nor with the model's own vector.
    for (const vector of [query, fakeEmbedding("car")]) {
      const byB = await meaningOnly(b.client, vector, 0.01);
      expect((byB.data as { id: string }[]).map((hit) => hit.id)).not.toContain(note.itemId);
    }
  });

  it("whose embed call failed when it was described, gets its vector at a later run", async () => {
    const note = await addNote(b, "the embed call failed for this note");
    const { ai: base } = metered();
    const failing: AiAdapter = {
      embedModel: EMBED_MODEL,
      describe: base.describe,
      async embed() {
        throw new AiCallError({ kind: "transient" });
      },
    };
    // Without the lane: the enrich job's own embed fails, and it is stored without a vector.
    const first = runWorker({ queue: createQueue(admin), createAi: () => failing, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {}, enrichers: NOTES_ONLY });
    expect(await first).toMatchObject({ status: "ok", done: 1 });
    expect(await vectorsOf(note.itemId)).toEqual([]);
    const contentBefore = await contentRow(note.itemId);

    const { ai, meter } = metered();
    expect(await run(ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(meter.describe).toEqual([]);
    expect((await vectorsOf(note.itemId)).map((row) => row.user_id)).toEqual([b.id]);
    expect(await contentRow(note.itemId)).toEqual(contentBefore);
  });

  it("a link keeps its final address and description, and its vector is made from the stored page text", async () => {
    const link = await described(a, { kind: "link", note: null, content: { title: "Page title", summary: "Page summary", tags: ["web"], text: "the page's own words" } });
    await sql`update public.items set final_url_sealed = ${await sealedFor(a.id, "items.final_url", link, "https://example.com/landed")} where id = ${link}`;
    const itemBefore = await itemRow(link);
    const contentBefore = await contentRow(link);
    const { ai, meter } = metered();
    expect(await run(ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(meter.embed).toHaveLength(1);
    const [vector] = await vectorsOf(link);
    expect(parseVector(vector.embedding)).toEqual((await scrambledFor(a.id, fakeEmbedding("Page title\nPage summary\nweb\nthe page's own words"))).map((value) => expect.closeTo(value, 5)));
    expect(await itemRow(link)).toEqual(itemBefore);
    expect(await contentRow(link)).toEqual(contentBefore);
  });

  it("never sends the owner's corrections: the AI's title and tags are embedded, not the owner's", async () => {
    const id = await described(a, { content: { title: "The AI's own title", tags: ["aitag"] } });
    expect(await correctAs(a, id, { title: "Ownerword title", added: ["ownertag"], removed: ["aitag"] })).toBe("saved");
    const sent: string[] = [];
    const { ai: base } = metered();
    const ai: AiAdapter = { ...base, embed: (text, options) => (sent.push(text), base.embed(text, options)) };
    expect(await run(ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("The AI's own title");
    expect(sent[0]).toContain("aitag");
    expect(sent[0]).not.toMatch(/ownerword|ownertag/i);
    expect(await vectorsOf(id)).toHaveLength(1);
  });

  it("is left alone when it already has a vector of another model, or has no description", async () => {
    const other = await described(a);
    await admin.from("item_embeddings").insert({ item_id: other, user_id: a.id, model: "old/embed", dimensions: 3, embedding: "[0.1,0.2,0.3]" });
    const undescribed = await described(a, { content: null });
    const noModel = await described(a, { content: { model: null } });
    const positive = await described(b);
    const { ai, meter } = metered();
    expect(await run(ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(meter.embed).toHaveLength(1);
    expect(await reindexJobs(a)).toEqual([]);
    expect((await vectorsOf(other)).map((row) => row.model)).toEqual(["old/embed"]);
    expect(await vectorsOf(undescribed)).toEqual([]);
    expect(await vectorsOf(noModel)).toEqual([]);
    expect(await vectorsOf(positive)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Done when, line 3: an item marked "don't analyze" never gets a vector.
// ---------------------------------------------------------------------------

describe("an item marked \"don't analyze\"", () => {
  it("never gets an embed-only job, while another account's item does", async () => {
    const marked = await described(a, { skipAi: true });
    const positive = await described(b);
    const { ai, meter } = metered();
    expect(await run(ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(meter.embed).toHaveLength(1);
    expect(await reindexJobs(a)).toEqual([]);
    expect(await vectorsOf(marked)).toEqual([]);
    expect(await vectorsOf(positive)).toHaveLength(1);
  });

  it("when marked after its job was queued: the job is claimed and closed with no call, and \"Analyze this\" answers busy until then", async () => {
    const id = await described(a);
    // Queue A's job without claiming it.
    expect(await claimEmbeds({ p_skip_users: [a.id] })).toEqual([]);
    const [queued] = await reindexJobs(a);
    expect(queued).toMatchObject({ item_id: id, status: "queued" });
    await sql`update public.items set skip_ai = true where id = ${id}`;
    expect((await a.client.rpc("analyze_item", { p_item_id: id })).data).toBe("busy");

    const { ai, meter } = metered();
    expect(await run(ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(meter.embed).toEqual([]);
    expect(await reindexJobs(a)).toEqual([expect.objectContaining({ status: "done", last_error: "not_analyzed" })]);
    expect(await vectorsOf(id)).toEqual([]);
    expect(await itemRow(id)).toMatchObject({ status: "ready", skip_ai: true });
    // Closed: the owner can ask for it again.
    expect((await a.client.rpc("analyze_item", { p_item_id: id })).data).toBe("queued");
  });

  it("when marked between the job's first read and its call: the second read catches it", async () => {
    const id = await described(a);
    const queue = createQueue(admin);
    // The ceiling check comes between the two reads. Since USE-100 it is the admission.
    const marking = { ...queue, admitJob: async (...args: Parameters<Queue["admitJob"]>) => (await sql`update public.items set skip_ai = true where id = ${id}`, queue.admitJob(...args)) };
    const { ai, meter } = metered();
    expect(await run(ai, { queue: marking }).result).toMatchObject({ claimed: 1, done: 1 });
    expect(meter.embed).toEqual([]);
    expect(await reindexJobs(a)).toEqual([expect.objectContaining({ status: "done", last_error: "not_analyzed" })]);
    expect(await vectorsOf(id)).toEqual([]);
  });

  it("when marked during the call: the end stores no vector, and the tokens are still counted", async () => {
    const id = await described(a);
    const { ai: base, meter } = metered();
    const ai: AiAdapter = {
      ...base,
      async embed(text, options) {
        const made = await base.embed(text, options);
        await sql`update public.items set skip_ai = true where id = ${id}`;
        return made;
      },
    };
    const before = await usageTotal(a);
    expect(await run(ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(meter.embed).toHaveLength(1);
    expect(await vectorsOf(id)).toEqual([]);
    expect(await reindexJobs(a)).toEqual([expect.objectContaining({ status: "done", last_error: "not_analyzed" })]);
    expect((await usageTotal(a)).embedding).toBe(before.embedding + fakeBilled(meter).embedding);
  });

  it("while \"Don't analyze new items\" is on, an item described earlier still gets its vector (decision 111)", async () => {
    const id = await described(a);
    await a.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" });
    const { ai } = metered();
    expect(await run(ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(await vectorsOf(id)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Done when, line 4: bounded per run and per account, and one account's
// backlog does not hold up another's new items.
// ---------------------------------------------------------------------------

describe("the bounds and the order", () => {
  it("keeps one embed-only job open per account, whatever its backlog", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 30; n++) ids.push(await described(a));
    // One claim with no room for A tops up and takes nothing.
    expect(await claimEmbeds({ p_skip_users: [a.id] })).toEqual([]);
    const jobs = await reindexJobs(a);
    // The oldest candidate.
    expect(jobs).toEqual([expect.objectContaining({ item_id: ids[0], user_id: a.id, status: "queued", priority: 1 })]);
    // A second open one is refused, even when written by hand.
    await expect(sql`insert into public.jobs (user_id, item_id, kind, priority) values (${a.id}, ${ids[1]}, 'reindex', 1)`).rejects.toMatchObject({ code: "23505" });
    // And it is background work.
    await expect(sql`insert into public.jobs (user_id, item_id, kind, priority) values (${a.id}, ${ids[1]}, 'reindex', 0)`).rejects.toMatchObject({ code: "23514" });
    // Claimed, one stays one.
    expect(await claimEmbeds()).toEqual([expect.objectContaining({ item_id: ids[0], kind: "reindex", priority: 1 })]);
    expect(await reindexJobs(a)).toHaveLength(1);
  });

  it("claims at most 20 embed-only jobs in one run, one account's items one at a time", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 25; n++) ids.push(await described(a));
    const { ai, meter } = metered();
    expect(await run(ai, { worker: { runConcurrency: 4 } }).result).toMatchObject({ status: "ok", claimed: 20, done: 20 });
    expect(meter.embed).toHaveLength(20);
    const withVector = (await sql`select item_id from public.item_embeddings where user_id = ${a.id} and item_id = any (${ids}::uuid[])`).map((row) => row.item_id);
    // Oldest first.
    expect(new Set(withVector)).toEqual(new Set(ids.slice(0, 20)));
    // The next run goes on with the rest.
    expect(await run(ai, { worker: { runConcurrency: 4 } }).result).toMatchObject({ claimed: 5, done: 5 });
  });

  it("takes another account's new item before any embed-only job, while it is due", async () => {
    for (let n = 0; n < 3; n++) await described(a);
    const note = await addNote(b, "a new note from B");
    const { ai } = metered();
    const { result, lines } = run(ai, { worker: { runConcurrency: 1 } });
    expect(await result).toMatchObject({ status: "ok", claimed: 4, done: 4 });
    const finished = lines.filter((line) => line.event === "job_finished");
    expect(finished.map((line) => line.kind)).toEqual(["enrich", "reindex", "reindex", "reindex"]);
    expect(finished[0].itemId).toBe(note.itemId);
  });

  it("serves every account's backlog before any account's second item", async () => {
    for (let n = 0; n < 3; n++) await described(a);
    for (let n = 0; n < 3; n++) await described(b);
    const first = await claimEmbeds();
    expect(first.map((job) => job.user_id).sort()).toEqual([a.id, b.id].sort());
    for (const job of first) expect(await finish(finishArgs(job))).toBe("done");
    // One at a time now: each account's next item, one each, before either gets a third.
    const second = await claimEmbeds({ p_limit: 1 });
    expect(second).toHaveLength(1);
    const third = await claimEmbeds({ p_limit: 1 });
    expect([second[0].user_id, third[0].user_id].sort()).toEqual([a.id, b.id].sort());
  });

  it("leaves out the users in either of the run's lists, and claims the other account's job", async () => {
    await described(a);
    await described(b);
    expect((await claimEmbeds({ p_skip_users: [a.id] })).map((job) => job.user_id)).toEqual([b.id]);
    expect((await claimEmbeds({ p_skip_background_users: [a.id] })).map((job) => job.user_id)).toEqual([]);
    await sql`update public.jobs set status = 'done', locked_at = null, lock_token = null where user_id = ${b.id} and kind = 'reindex'`;
    await described(b);
    expect((await claimEmbeds({ p_skip_background_users: [b.id] })).map((job) => job.user_id)).toEqual([a.id]);
  });

  it("refuses lists and limits that claim_jobs refuses, and takes 100 ids", async () => {
    await described(a);
    const hundred = Array.from({ length: 100 }, () => randomUUID());
    for (const args of [
      { p_limit: null },
      { p_global_max: null },
      { p_per_user_max: null },
      { p_skip_users: null },
      { p_skip_background_users: null },
      { p_skip_users: [a.id, null] },
      { p_skip_background_users: [null] },
      { p_skip_users: [...hundred, randomUUID()] },
      { p_skip_background_users: [...hundred, randomUUID()] },
      { p_skip_users: [[a.id], [b.id]] },
    ]) {
      const { error } = await admin.rpc("claim_embed_jobs", { p_limit: 10, p_global_max: 10, p_per_user_max: 2, p_skip_background_users: [], p_skip_users: [], ...args });
      expect(error?.code, JSON.stringify(Object.keys(args))).toBe("22023");
    }
    // Nothing was queued by a refused call.
    expect(await reindexJobs(a)).toEqual([]);
    expect((await claimEmbeds({ p_skip_users: hundred, p_skip_background_users: hundred })).map((job) => job.user_id)).toEqual([a.id]);
  });

  it("counts running jobs of both kinds against each account's caps and the global cap", async () => {
    await described(a);
    await described(b);
    // A has a normal job running.
    const running = await addNote(a, "a running note");
    await sql`update public.jobs set status = 'running', locked_at = now(), claimed_at = now(), lock_token = gen_random_uuid(), attempts = 1 where id = ${running.jobId}`;
    expect((await claimEmbeds({ p_per_user_max: 1 })).map((job) => job.user_id)).toEqual([b.id]);
    await sql`update public.jobs set status = 'done', locked_at = null, lock_token = null where user_id = ${b.id} and kind = 'reindex'`;
    // A background job of A's running: the lane's cap is one.
    await sql`update public.jobs set priority = 1 where id = ${running.jobId}`;
    expect(await claimEmbeds({ p_per_user_max: 2 })).toEqual([]);
    // Room globally: none while the global cap is reached.
    await sql`update public.jobs set priority = 0 where id = ${running.jobId}`;
    expect(await claimEmbeds({ p_global_max: 1 })).toEqual([]);
    expect((await claimEmbeds({ p_global_max: 2 })).map((job) => job.user_id)).toEqual([a.id]);
    await sql`update public.jobs set status = 'done', locked_at = null, lock_token = null where id = ${running.jobId}`;
  });
});

// ---------------------------------------------------------------------------
// The daily AI limit: embed-only work is checked at 80% of the ceiling.
// ---------------------------------------------------------------------------

describe("the daily limit", () => {
  it("holds a job past 80% in its place, with its attempt, and embeds the other account", async () => {
    const heldItem = await described(a);
    const other = await described(b);
    // 85%: past the 80% line, under the whole ceiling.
    await setSpend(a, 850_000);
    const { ai, meter } = metered();
    const { result } = run(ai, { budget: BUDGET });
    expect(await result).toMatchObject({ status: "ok", claimed: 2, done: 1, released: 1 });
    expect(meter.embed).toHaveLength(1);
    expect(await vectorsOf(other)).toHaveLength(1);
    expect(await vectorsOf(heldItem)).toEqual([]);
    const [held] = await reindexJobs(a);
    expect(held).toMatchObject({ status: "queued", attempts: 0, last_error: "ai_ceiling_import" });
    // Its place: due at once, as before.
    expect(held.run_after.getTime()).toBeLessThanOrEqual(Date.now());

    // A raised ceiling: the next run embeds it.
    expect(await run(ai, { budget: { ...BUDGET, userCeilingUsd: 2 } }).result).toMatchObject({ claimed: 1, done: 1 });
    expect(await vectorsOf(heldItem)).toHaveLength(1);
  });

  it("holds the job for five minutes when the limit cannot be checked, and makes no call", async () => {
    await described(a);
    const queue = createQueue(admin);
    // Since USE-100 the check before an embed-only call is the admission.
    const unchecked = {
      ...queue,
      admitJob: async () => {
        throw new Error("no answer");
      },
    };
    const { ai, meter } = metered();
    expect(await run(ai, { queue: unchecked }).result).toMatchObject({ claimed: 1, released: 1 });
    expect(meter.embed).toEqual([]);
    const [held] = await reindexJobs(a);
    expect(held).toMatchObject({ status: "queued", attempts: 0, last_error: "ai_ceiling_unknown" });
    const wait = (held.run_after.getTime() - Date.now()) / 1000;
    expect(wait).toBeGreaterThan(250);
    expect(wait).toBeLessThanOrEqual(300);
  });
});

// ---------------------------------------------------------------------------
// The end of an embed-only job, and the other ends of a job.
// ---------------------------------------------------------------------------

describe("finish_embed_job", () => {
  async function claimedFor(user: TestUser) {
    const id = await described(user);
    const [job] = (await claimEmbeds()).filter((row) => row.user_id === user.id);
    expect(job).toBeDefined();
    return { id, job };
  }

  it("refuses arguments that do not fit together, before it reads anything", async () => {
    const { job } = await claimedFor(a);
    const vector = { p_outcome: "store", p_error_code: null, p_embedding: [0.6, 0.8], p_embedding_model: "test/embed" };
    for (const overrides of [
      { p_outcome: "nonsense" },
      { p_outcome: null },
      { p_next_utc_day: null },
      { p_next_utc_day: true },
      { p_embedding: [0.6, 0.8] },
      { p_error_code: "Not a code" },
      { p_error_code: null },
      { ...vector, p_embedding: null },
      { ...vector, p_embedding_model: null },
      { ...vector, p_error_code: "nothing_to_embed" },
      { ...vector, p_embedding: [0.6, null] },
    ]) {
      expect(await finish(finishArgs(job, overrides)), JSON.stringify(overrides)).toBe("error:22023");
    }
    // Nothing was written: the job still runs, and the last call ends it.
    expect(await reindexJobs(a)).toEqual([expect.objectContaining({ status: "running" })]);
    expect(await finish(finishArgs(job, vector))).toBe("stored");
  });

  it("answers stale, and changes nothing of either account, for another user, a wrong lock or an enrich job", async () => {
    const { id, job } = await claimedFor(a);
    const enrich = await addNote(b, "an enrich job");
    const [enrichJob] = (await claim()).filter((row) => row.job_id === enrich.jobId);
    expect(enrichJob).toBeDefined();
    const [beforeA, beforeB] = [await snapshot(a), await snapshot(b)];
    const store = { p_outcome: "store", p_error_code: null, p_embedding: [0.6, 0.8], p_embedding_model: "test/embed", p_embedding_tokens: 100 };
    expect(await finish(finishArgs({ ...job, user_id: b.id }, store))).toBe("stale");
    expect(await finish(finishArgs({ ...job, lock_token: randomUUID() }, store))).toBe("stale");
    expect(await finish(finishArgs(enrichJob, store))).toBe("stale");
    expect(await finish(finishArgs({ ...enrichJob, job_id: job.job_id }, store))).toBe("stale");
    expect([await snapshot(a), await snapshot(b)]).toEqual([beforeA, beforeB]);
    // The right one stores, for A.
    expect(await finish(finishArgs(job, store))).toBe("stored");
    expect((await vectorsOf(id)).map((row) => row.user_id)).toEqual([a.id]);
    expect((await usageTotal(a)).embedding).toBe(100);
    expect(await snapshot(b)).toBe(beforeB);
    await admin.rpc("fail_job", failArgs(enrichJob));
  });

  it("holds with the attempt given back: in place, after a wait of at most an hour, or to the next UTC day", async () => {
    const { job } = await claimedFor(a);
    const [before] = await reindexJobs(a);
    expect(await finish(finishArgs(job, { p_outcome: "hold", p_error_code: "ai_config", p_wait_seconds: 0 }))).toBe("held");
    const [kept] = await reindexJobs(a);
    expect(kept).toMatchObject({ status: "queued", attempts: 0, last_error: "ai_config" });
    expect(kept.run_after).toEqual(before.run_after);

    let [again] = (await claimEmbeds()).filter((row) => row.user_id === a.id);
    expect(await finish(finishArgs(again, { p_outcome: "hold", p_error_code: "ai_busy", p_wait_seconds: 99_999 }))).toBe("held");
    const [waited] = await reindexJobs(a);
    expect((waited.run_after.getTime() - Date.now()) / 1000).toBeLessThanOrEqual(3600);
    expect((waited.run_after.getTime() - Date.now()) / 1000).toBeGreaterThan(3500);

    await sql`update public.jobs set run_after = now() where id = ${job.job_id}`;
    [again] = (await claimEmbeds()).filter((row) => row.user_id === a.id);
    expect(await finish(finishArgs(again, { p_outcome: "hold", p_error_code: "ai_ceiling_import", p_next_utc_day: true }))).toBe("held");
    const [tomorrow] = await reindexJobs(a);
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    expect(tomorrow.run_after.getTime()).toBe(midnight.getTime());
  });

  it("retries after about an hour, then two, and fails the job after the fifth attempt while the item stays ready", async () => {
    const { id } = await claimedFor(a);
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 5; attempt++) {
      if (attempt > 1) await sql`update public.jobs set run_after = now() where user_id = ${a.id} and kind = 'reindex' and status = 'queued'`;
      const [job] = attempt === 1 ? (await sql`select id as job_id, user_id, lock_token from public.jobs where user_id = ${a.id} and kind = 'reindex'`) as unknown as EmbedClaimed[] : (await claimEmbeds()).filter((row) => row.user_id === a.id);
      const answer = await finish(finishArgs(job, { p_outcome: "retry", p_error_code: "ai_error" }));
      expect(answer).toBe(attempt < 5 ? "retry" : "failed");
      if (attempt < 5) waits.push(((await reindexJobs(a))[0].run_after.getTime() - Date.now()) / 3_600_000);
    }
    // 1, 2, 4 and 8 hours, give or take a fifth.
    [1, 2, 4, 8].forEach((hours, n) => {
      expect(waits[n]).toBeGreaterThan(hours * 0.79);
      expect(waits[n]).toBeLessThan(hours * 1.21);
    });
    expect(await reindexJobs(a)).toEqual([expect.objectContaining({ status: "failed", attempts: 5, last_error: "ai_error" })]);
    expect(await itemRow(id)).toMatchObject({ status: "ready" });
    // Not queued again, until the item is described again.
    expect(await claimEmbeds()).toEqual([]);
    await sql`update public.item_content set summary_sealed = ${await sealedFor(a.id, "item_content.summary", id, "described again")} where item_id = ${id}`;
    expect((await claimEmbeds()).map((job) => job.item_id)).toEqual([id]);
  });

  it("is never refused into a failed item: fail_job and release_job answer stale for an embed-only job", async () => {
    const { id, job } = await claimedFor(a);
    expect((await admin.rpc("fail_job", failArgs(job, { p_retryable: false }))).data).toBe("stale");
    const release = { p_job_id: job.job_id, p_user_id: a.id, p_lock_token: job.lock_token, p_error_code: "ai_config", p_give_back_attempt: false, p_not_before_seconds: 0, p_ai_input_tokens: 0, p_ai_output_tokens: 0, p_embedding_tokens: 0, p_next_utc_day: false, p_count_config_answer: false };
    expect((await admin.rpc("release_job", release)).data).toBe("stale");
    expect(await itemRow(id)).toMatchObject({ status: "ready" });
    expect(await reindexJobs(a)).toEqual([expect.objectContaining({ status: "running" })]);
    expect(await finish(finishArgs(job, { p_outcome: "fail", p_error_code: "ai_refused" }))).toBe("failed");
    expect(await itemRow(id)).toMatchObject({ status: "ready" });
  });
});

describe("claim_jobs and an embed-only job", () => {
  it("never hands out an embed-only job", async () => {
    await described(a);
    await claimEmbeds({ p_skip_users: [a.id] });
    const note = await addNote(b, "an enrich job beside it");
    const claimed = await claim({ p_item_kinds: ["note", "link", "image"] });
    expect(claimed.map((job) => job.kind)).not.toContain("reindex");
    expect(claimed.map((job) => job.job_id)).toContain(note.jobId);
    for (const job of claimed) await admin.rpc("fail_job", failArgs(job));
  });

  it.each([
    ["with no attempt left", 5, false, "failed", "timed_out"],
    ["with attempts left", 1, false, "queued", "timed_out"],
    ["whose item became \"don't analyze\"", 1, true, "done", "not_analyzed"],
  ])("reclaims an expired lock %s, and the item stays ready", async (_name, attempts, skip, status, code) => {
    const id = await described(a);
    const [job] = (await claimEmbeds()).filter((row) => row.user_id === a.id);
    await sql`update public.jobs set attempts = ${attempts} where id = ${job.job_id}`;
    if (skip) await sql`update public.items set skip_ai = true where id = ${id}`;
    await ageLock(job.job_id, 400);
    await claim();
    expect(await reindexJobs(a)).toEqual([expect.objectContaining({ status, last_error: code, lock_token: null })]);
    expect(await itemRow(id)).toMatchObject({ status: "ready", skip_ai: skip });
    // The worker's late end finds the lock gone.
    expect(await finish(finishArgs(job))).toBe("stale");
  });
});

// ---------------------------------------------------------------------------
// Cross-account: only the service role reaches the two functions, and every
// read and write is tied to the job's user.
// ---------------------------------------------------------------------------

describe("across accounts", () => {
  it("refuses both functions to visitors and to signed-in users, even naming real accounts", async () => {
    const { job } = await (async () => {
      await described(a);
      const [row] = await claimEmbeds();
      return { job: row };
    })();
    for (const client of [anon, a.client, b.client]) {
      expect((await client.rpc("claim_embed_jobs", { p_limit: 10, p_global_max: 10, p_per_user_max: 2 })).error?.code).toBe("42501");
      expect((await client.rpc("finish_embed_job", finishArgs(job, { p_outcome: "store", p_error_code: null, p_embedding: [1, 0], p_embedding_model: "x" }))).error?.code).toBe("42501");
    }
    expect(await reindexJobs(a)).toEqual([expect.objectContaining({ status: "running" })]);
    expect(await finish(finishArgs(job))).toBe("done");
  });

  it("queues each job with its item's own user, and loads nothing for a job whose ids belong to two accounts", async () => {
    const aItem = await described(a);
    const bItem = await described(b);
    await claimEmbeds({ p_skip_users: [a.id, b.id] });
    const rows = await sql`select j.user_id as job_user, i.user_id as item_user from public.jobs j join public.items i on i.id = j.item_id where j.kind = 'reindex' and j.item_id in (${aItem}, ${bItem})`;
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.job_user).toBe(row.item_user);

    // A's job, claimed for real: the account's key is given only to the job
    // that holds the claim (USE-143: every description is sealed).
    const [mine] = (await claimEmbeds()).filter((row) => row.item_id === aItem);
    expect(mine).toBeDefined();
    const queue = createQueue(admin);
    const forged: ClaimedJob = { jobId: mine.job_id, userId: b.id, itemId: aItem, kind: "reindex", attempts: 1, maxAttempts: 5, lockToken: mine.lock_token, priority: 1 };
    expect(await queue.loadEmbedSource(forged)).toBeNull();
    // The real pair loads.
    expect(await queue.loadEmbedSource({ ...forged, userId: a.id })).toMatchObject({ item: { id: aItem, userId: a.id }, content: { model: "fake/describe-v1", title: "An AI title" } });
  });
});
