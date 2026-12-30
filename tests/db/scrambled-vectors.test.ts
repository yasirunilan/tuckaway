import { createHash, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { createAiAdapter, type AiAdapter, type EmbedResult } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createFakeLanguageModel } from "@/lib/ai/fake";
import { captureItem } from "@/lib/capture/capture";
import { sessionContext } from "@/lib/capture/context";
import { parseCapture } from "@/lib/capture/schema";
import { DEFAULT_SEARCH_SETTINGS } from "@/lib/search/config";
import { searchItems, type Meaning } from "@/lib/search/search";
import type { SearchItem } from "@/lib/search/types";
import { enrichNote } from "@/lib/worker/enrichers/note";
import { createQueue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { scrambleVector } from "../sealed";
import { admin } from "./helpers";
import { accountKeyOf } from "./opened";
import { createSearchUser, deleteSearchUser, KEYWORD_ONLY, seedForApp, seedItems, wordArgs, type Hit, type SearchUser, type Seed } from "./search-helpers";

// Search by meaning on vectors scrambled with each account's key (USE-139).
// Every vector here is made up: the "model" turns text into 1,536 numbers
// from a hash, as text-embedding-3-small's size, and no AI provider is
// called. What is stored is compared with the tests' own copy of the
// rotation (tests/sealed.ts), not the app's.

const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });
const realFetch = globalThis.fetch;

const MODEL = "test/embed-1536";
const SIZE = 1536;
const STORED_SIZE = 2048;

let a: SearchUser;
let b: SearchUser;

beforeAll(async () => {
  // Nothing of another file's may be due: these runs claim whatever is.
  const [{ n }] = await sql`select count(*)::int as n from public.jobs where status = 'queued' and run_after <= now()`;
  expect(n).toBe(0);
});

beforeEach(async () => {
  [a, b] = await Promise.all([createSearchUser("scrambled-a"), createSearchUser("scrambled-b")]);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("a scrambled-vector test tried to use the network");
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all([deleteSearchUser(a), deleteSearchUser(b)]);
});

afterAll(async () => {
  await sql.end();
});

// ---------------------------------------------------------------------------
// Made-up vectors
// ---------------------------------------------------------------------------

/** 1,536 made-up numbers of length 1 from a seed: the same seed, the same vector. */
function unit(seed: string): number[] {
  let state = createHash("sha256").update(seed).digest().readUInt32BE(0);
  const values = Array.from({ length: SIZE }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32 - 0.5;
  });
  const length = Math.hypot(...values);
  return values.map((value) => value / length);
}

const dot = (x: readonly number[], y: readonly number[]) => x.reduce((sum, value, k) => sum + value * (y[k] ?? 0), 0);

/** A vector of length 1 whose similarity to `query` (of length 1) is exactly `similarity`. */
function near(query: number[], similarity: number, seed: string): number[] {
  const random = unit(seed);
  const along = dot(random, query);
  const across = random.map((value, k) => value - along * query[k]);
  const length = Math.hypot(...across);
  return query.map((value, k) => similarity * value + Math.sqrt(1 - similarity * similarity) * (across[k] / length));
}

/** The vector the made-up model returns for `text`. */
const vectorOf = (text: string) => unit(`text:${text}`);

/** The made-up models: the fake describe model, and an embedder that returns `vectorOf` and records each vector it returned. */
function madeUpAi({ embed = true, vary = false } = {}) {
  const returned: number[][] = [];
  const base = createAiAdapter({ describe: { model: createFakeLanguageModel(), id: "fake/describe-v1" }, embed: null });
  const ai: AiAdapter = {
    describe: base.describe,
    embedModel: embed ? MODEL : null,
    async embed(text, options) {
      if (!embed) return null;
      // `vary`: each call returns another vector, as a second description would.
      const vector = vectorOf(vary ? `${text}#${returned.length}` : text);
      options?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 3 });
      returned.push(vector);
      return { embedding: vector, dimensions: SIZE, model: MODEL, tokens: 3 };
    },
  };
  return { ai, returned };
}

// ---------------------------------------------------------------------------
// Saving, running, reading and searching as the app does
// ---------------------------------------------------------------------------

/** Save a note as the app's own session does; its job is queued. */
async function save(user: SearchUser, note: string): Promise<string> {
  const id = randomUUID();
  const input = parseCapture({ kind: "note", id, note });
  if (!input.ok) throw new Error(`save: ${input.code}`);
  const ctx = sessionContext(user.id, user.client);
  const saved = await captureItem(ctx, await ctx.accountKey(), input.value);
  if (saved.outcome !== "created") throw new Error(`save: ${saved.outcome}`);
  return id;
}

/** One worker run over both lanes, as the deployment's run has them. */
async function run(ai: AiAdapter) {
  const queue = createQueue(admin);
  return runWorker({ queue, embedOnly: queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {}, enrichers: { note: enrichNote } });
}

type StoredVector = { model: string; dimensions: number; values: number[] };

/** The item's stored vectors, as the database holds them. */
async function storedVectors(itemId: string): Promise<StoredVector[]> {
  const rows = await sql<{ model: string; dimensions: number; embedding: string }[]>`
    select model, dimensions, embedding::text from public.item_embeddings where item_id = ${itemId} order by model`;
  return rows.map((row) => ({ model: row.model, dimensions: row.dimensions, values: JSON.parse(row.embedding) as number[] }));
}

/** `vector` as the account's own key scrambles it, by the tests' copy of the rotation. */
async function scrambledFor(user: SearchUser, vector: readonly number[]): Promise<number[]> {
  const key = await accountKeyOf(user.id);
  if (!key) throw new Error("the account has no key");
  return scrambleVector(key, vector);
}

/** Equal to `expected`, as the database stores numbers (4-byte floats). */
const storedAs = (expected: readonly number[]) => expected.map((value) => expect.closeTo(value, 5));

/** The client of `user`, counting the database functions it calls. */
function counted(user: SearchUser): { client: SupabaseClient; calls: string[] } {
  const calls: string[] = [];
  const client = new Proxy(user.client, {
    get(target, name) {
      if (name !== "rpc") return Reflect.get(target, name, target);
      return (fn: string, args: Record<string, unknown>) => {
        calls.push(fn);
        return target.rpc(fn, args);
      };
    },
  });
  return { client, calls };
}

/** Search as the app does, with a made-up query embedder that returns `vector`. */
async function searchAs(user: SearchUser, query: string, vector: number[]): Promise<{ items: SearchItem[]; searches: number; embed: string }> {
  const embedder = { model: MODEL, embed: async (): Promise<EmbedResult> => ({ embedding: vector, dimensions: vector.length, model: MODEL, tokens: 1 }) };
  const meaning: Meaning = { state: "on", embedder, settings: DEFAULT_SEARCH_SETTINGS, budget: FAR_CEILINGS };
  const { client, calls } = counted(user);
  const found = await searchItems(client, user.id, query, { meaning, today: new Date().toISOString().slice(0, 10), defer: () => {}, writeLine: () => {} });
  return { items: found.page.items, searches: calls.filter((fn) => fn.startsWith("search")).length, embed: found.embed };
}

// ---------------------------------------------------------------------------
// Done when, line 1: every path that stores a vector scrambles it first
// ---------------------------------------------------------------------------

describe("every path that stores a vector scrambles it first", () => {
  it("describing a new item: the stored numbers are the model's scrambled with the account's key, padded to 2,048", async () => {
    const id = await save(a, "a note about the pier at low tide");
    const { ai, returned } = madeUpAi();
    expect(await run(ai)).toMatchObject({ claimed: 1, done: 1 });
    expect(returned).toHaveLength(1);
    const [stored] = await storedVectors(id);
    expect(stored).toMatchObject({ model: MODEL, dimensions: STORED_SIZE });
    expect(stored.values).toEqual(storedAs(await scrambledFor(a, returned[0])));
    // Not what the model returned, padded or not.
    expect(stored.values.slice(0, SIZE)).not.toEqual(storedAs(returned[0]));
    expect(Math.abs(dot(stored.values, returned[0]))).toBeLessThan(0.15);
  });

  it("re-describing: the vector is replaced by the new one, scrambled", async () => {
    const id = await save(a, "a note to describe twice");
    const { ai, returned } = madeUpAi({ vary: true });
    expect(await run(ai)).toMatchObject({ done: 1 });
    // A second description, as "Try again" and "Analyze this" queue one.
    await sql`insert into public.jobs (user_id, item_id, kind) values (${a.id}, ${id}, 'enrich')`;
    expect(await run(ai)).toMatchObject({ claimed: 1, done: 1 });
    expect(returned).toHaveLength(2);
    expect(returned[1]).not.toEqual(returned[0]);
    const stored = await storedVectors(id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ model: MODEL, dimensions: STORED_SIZE });
    expect(stored[0].values).toEqual(storedAs(await scrambledFor(a, returned[1])));
  });

  it("the embed-only job: a vector added later to a described item is scrambled too", async () => {
    const id = await save(a, "a note described while no embedding model was set");
    expect(await run(madeUpAi({ embed: false }).ai)).toMatchObject({ done: 1 });
    expect(await storedVectors(id)).toEqual([]);
    const { ai, returned } = madeUpAi();
    expect(await run(ai)).toMatchObject({ claimed: 1, done: 1 });
    const [job] = await sql`select kind, status from public.jobs where item_id = ${id} order by created_at desc limit 1`;
    expect(job).toEqual({ kind: "reindex", status: "done" });
    expect(returned).toHaveLength(1);
    const [stored] = await storedVectors(id);
    expect(stored).toMatchObject({ model: MODEL, dimensions: STORED_SIZE });
    expect(stored.values).toEqual(storedAs(await scrambledFor(a, returned[0])));
    expect(stored.values.slice(0, SIZE)).not.toEqual(storedAs(returned[0]));
  });

  it("the same text in two accounts is stored as two different vectors, each its own account's", async () => {
    const note = "the same words saved by two people";
    const [inA, inB] = [await save(a, note), await save(b, note)];
    const { ai, returned } = madeUpAi();
    expect(await run(ai)).toMatchObject({ claimed: 2, done: 2 });
    // The model returned the same numbers for both.
    expect(returned).toHaveLength(2);
    expect(returned[1]).toEqual(returned[0]);
    const [ofA] = await storedVectors(inA);
    const [ofB] = await storedVectors(inB);
    expect(ofA.values).toEqual(storedAs(await scrambledFor(a, returned[0])));
    expect(ofB.values).toEqual(storedAs(await scrambledFor(b, returned[0])));
    expect(ofA.values).not.toEqual(storedAs(ofB.values));
    expect(Math.abs(dot(ofA.values, ofB.values))).toBeLessThan(0.15);
  });
});

// ---------------------------------------------------------------------------
// Done when, line 2: the same items in the same order as before
// ---------------------------------------------------------------------------

/**
 * A fixed library of made-up notes and vectors, and two queries. Each item's
 * similarity to its query is set exactly, on both sides of the 0.30 floor
 * and the 0.45 strong mark. The notes share no word with the queries, except
 * the two "harbour" notes, which are found by their word as well.
 */
function library(): { seeds: Seed[]; queries: { text: string; vector: number[] }[] } {
  const first = unit("query:first");
  const second = unit("query:second");
  // [the query it is near, its similarity to it (none: no vector), its note]
  const plan: [number[], number | null, string][] = [
    [first, 0.93, "quokka anvil"],
    [first, 0.71, "yodel turnip"],
    [first, 0.55, "zircon mitten"],
    [first, 0.452, "plinth gopher"],
    [first, 0.448, "velvet sprocket"],
    [first, 0.4, "harbour lights at dusk"],
    [first, 0.36, "kettle fjord"],
    [first, 0.302, "walrus banjo"],
    [first, 0.298, "lantern quince"],
    [first, 0.1, "teapot glacier"],
    [first, -0.3, "pebble oboe"],
    [first, null, "harbour master"],
    [second, 0.88, "saffron ladder"],
    [second, 0.61, "cobalt hammock"],
    [second, 0.47, "maple tuba"],
    [second, 0.31, "nectar pylon"],
    [second, 0.29, "gravel sonnet"],
  ];
  const start = Date.parse("2026-12-01T00:00:00Z");
  const seeds: Seed[] = plan.map(([query, similarity, note], n) => ({
    note,
    vector: similarity === null ? undefined : { model: MODEL, values: near(query, similarity, `item:${n}`) },
    createdAt: new Date(start + n * 60_000).toISOString(),
  }));
  return { seeds, queries: [{ text: "harbour", vector: first }, { text: "xenon", vector: second }] };
}

describe("search by meaning on a fixed set of made-up vectors", () => {
  it("returns the same items in the same order, for the same reasons, as before the vectors were scrambled", async () => {
    // The floor and the strong mark are the ones measured for the model (USE-27, USE-42).
    expect(DEFAULT_SEARCH_SETTINGS).toMatchObject({ minSimilarity: 0.3, strongSimilarity: 0.45 });
    const { seeds, queries } = library();
    // Before: as main stored and searched, every vector plain. After: as the
    // app stores them now, each scrambled with the account's own key.
    const plainIds = await seedItems(a, seeds);
    const scrambledIds = await seedForApp(b, seeds);
    const indexOf = (ids: string[], id: string) => ids.indexOf(id);

    for (const query of queries) {
      const { data, error } = await a.client.rpc("search_sealed_items", {
        ...wordArgs(query.text),
        ...KEYWORD_ONLY,
        p_embedding: query.vector,
        p_embedding_model: MODEL,
        p_min_similarity: 0.3,
        p_strong_similarity: 0.45,
      });
      expect(error).toBeNull();
      const before = (data as Hit[]).map((hit) => ({
        n: indexOf(plainIds, hit.id),
        meaning: hit.matched.includes("meaning"),
        loose: hit.matched.includes("loose"),
        in: hit.matched.filter((word) => word !== "meaning" && word !== "loose").sort(),
      }));

      const after = await searchAs(b, query.text, query.vector);
      expect(after.embed).toBe("ok");
      // Still one database call for the search itself.
      expect(after.searches).toBe(1);
      expect(after.items.map((item) => ({ n: indexOf(scrambledIds, item.id), meaning: item.match.meaning, loose: item.match.loose, in: [...item.match.in].sort() }))).toEqual(before);

      // The set is what it was built to be: past the floor and only those.
      const byMeaning = before
        .filter((hit) => hit.meaning)
        .map((hit) => hit.n)
        .sort((x, y) => x - y);
      // Found by meaning alone and under the close mark, 0.375: 0.36, 0.302 and 0.31 (USE-92).
      const loose = before.filter((hit) => hit.loose).map((hit) => hit.n);
      if (query.text === "harbour") {
        expect(byMeaning).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(loose).toEqual([6, 7]);
        // The word and a meaning past the floor first; then a full score each
        // for the word alone and for a meaning at or past the strong mark,
        // the word first; then the rest by similarity.
        expect(before.map((hit) => hit.n)).toEqual([5, 11, 0, 1, 2, 3, 4, 6, 7]);
      } else {
        expect(byMeaning).toEqual([12, 13, 14, 15]);
        expect(loose).toEqual([15]);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Done when, line 3: one account's query never finds another's items
// ---------------------------------------------------------------------------

describe("across accounts (cross-account)", () => {
  /** A and B each hold the same note with the same vector, scrambled with their own keys, and A one more note with no vector. */
  async function twoLibraries() {
    const vector = unit("shared");
    const shared: Seed = { note: "quokka anvil", vector: { model: MODEL, values: vector } };
    const [mine, empty] = await seedForApp(a, [shared, { note: "zircon mitten" }]);
    const [theirs] = await seedForApp(b, [shared]);
    return { vector, mine, empty, theirs };
  }

  it("A's search never finds B's item, though both hold the same vector", async () => {
    const { vector, mine, theirs } = await twoLibraries();
    const found = await searchAs(a, "xenon", vector);
    expect(found.items.map((item) => item.id)).toEqual([mine]);
    expect(found.items[0].match.meaning).toBe(true);
    const byB = await searchAs(b, "xenon", vector);
    expect(byB.items.map((item) => item.id)).toEqual([theirs]);
  });

  it("a vector copied from B's row into A's own item is not found by A's search", async () => {
    const { vector, mine, empty, theirs } = await twoLibraries();
    // As someone with the database could: B's stored numbers, in A's row.
    await sql`insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding)
              select ${empty}, ${a.id}, model, dimensions, embedding from public.item_embeddings where item_id = ${theirs}`;
    const found = await searchAs(a, "xenon", vector);
    expect(found.items.map((item) => item.id)).toEqual([mine]);
    expect(found.items.map((item) => item.id)).not.toContain(empty);
  });

  it("B's stored vector sent as A's query, straight to the database, finds none of B's items and nothing of A's by meaning", async () => {
    const { theirs } = await twoLibraries();
    const [copied] = await storedVectors(theirs);
    const { data, error } = await a.client.rpc("search_sealed_items", {
      ...wordArgs("xenon"),
      ...KEYWORD_ONLY,
      p_embedding: copied.values,
      p_embedding_model: MODEL,
      p_min_similarity: 0.3,
      p_strong_similarity: 0.45,
    });
    expect(error).toBeNull();
    expect(data).toEqual([]);
    // B finds its own with the same numbers: the vector itself was fine.
    const byB = await b.client.rpc("search_sealed_items", {
      ...wordArgs("xenon"),
      ...KEYWORD_ONLY,
      p_embedding: copied.values,
      p_embedding_model: MODEL,
      p_min_similarity: 0.3,
      p_strong_similarity: 0.45,
    });
    expect((byB.data as Hit[]).map((hit) => hit.id)).toEqual([theirs]);
  });
});

// ---------------------------------------------------------------------------
// Done when, line 4: every item described from now on is found by meaning
// ---------------------------------------------------------------------------

describe("after this change", () => {
  it("an item saved and described by the app is found by meaning alone, with one search call", async () => {
    const note = "a note that shares no word with the query";
    const id = await save(a, note);
    const { ai, returned } = madeUpAi();
    expect(await run(ai)).toMatchObject({ done: 1 });
    // A query that means much the same: similarity 0.6 to what the model made of the item.
    const found = await searchAs(a, "xenon", near(returned[0], 0.6, "query"));
    expect(found.searches).toBe(1);
    expect(found.items.map((item) => ({ id: item.id, meaning: item.match.meaning, in: item.match.in }))).toEqual([{ id, meaning: true, in: [] }]);
  });

  it("an item whose vector was stored before, plain and 1,536 numbers long, is no longer found by meaning, and is still found by its words", async () => {
    const vector = unit("old");
    const [id] = await seedForApp(a, [{ note: "harbour quokka" }]);
    await sql`insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding)
              values (${id}, ${a.id}, ${MODEL}, ${SIZE}, ${`[${vector.join(",")}]`}::extensions.vector)`;
    expect((await searchAs(a, "xenon", vector)).items).toEqual([]);
    const byWord = await searchAs(a, "harbour", vector);
    expect(byWord.items.map((item) => ({ id: item.id, meaning: item.match.meaning, in: item.match.in }))).toEqual([{ id, meaning: false, in: ["note"] }]);
  });
});
