import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { createEmbedderFromConfig, type Embedder } from "@/lib/ai/adapter";
import { readBudgetSettings } from "@/lib/ai/budget";
import { readEmbedConfig, readEmbedModel } from "@/lib/ai/config";
import { utf8Length } from "@/lib/text";

import { admin } from "../db/helpers";
import { createSearchUser, deleteSearchUser, found, seedItems, type SearchUser } from "../db/search-helpers";
import { CONTROLS, embedText, LIBRARY, PAIRS, UNRELATED, WORD_FILLERS, type LibraryEntry } from "./search-ranking-library";

// The live check of search order (USE-42, plan section 6). Run it only by
// hand, against a private local stack, never the shared one:
//
//   pnpm test:live                                   the free dry run: no AI call
//   LIVE_SPEND_CAP_USD=0.01 pnpm test:live           the paid check: needs the owner's approval
//
// `pnpm test:live` reads `.env.local`. The paid check embeds the 300 made-up
// items in search-ranking-library.ts and 18 made-up queries with the embedding
// model set there, once each, through the app's own AI adapter
// (`createEmbedderFromConfig`), and stops before its spend would pass
// LIVE_SPEND_CAP_USD. It accepts only openai/text-embedding-3-small through
// Vercel AI Gateway, the model the defaults were measured with, or the
// built-in fake model as a free rehearsal of the harness. It prints numbers
// only: positions, similarities, tokens and dollars.
//
// No `pnpm check`, `pnpm test:db` or `pnpm test:built` runs this file: it
// belongs to the `live` project in vitest.config.ts, which only
// `vitest run --project live` names.

const FLOOR = 0.3;
const MARKS = [0.45, 0.4, 0.5] as const;
const DEFAULT_MARK = 0.45;
/** The most a run may be allowed to spend, whatever LIVE_SPEND_CAP_USD says, so a typo cannot lift it. */
const MAX_CAP_USD = 0.05;
const LIVE_MODEL = { provider: "gateway", model: "openai/text-embedding-3-small" } as const;
const SHARED_STACK_PORT = "54321";

const report = (fields: Record<string, number | string | boolean | (number | null)[]>) => console.log(JSON.stringify({ source: "live-search-ranking", ...fields }));

function refuseSharedStack() {
  const url = new URL(inject("supabase").url);
  if (url.port === SHARED_STACK_PORT) throw new Error("The live check seeds 300 items: run it on a private stack, not the shared one (port 54321).");
}

/** The ids of the library's items, in LIBRARY's order. */
async function seedLibrary(user: SearchUser): Promise<string[]> {
  return seedItems(
    user,
    LIBRARY.map(({ item }) => ({ note: item.title, content: { title: item.title, summary: item.summary, tags: item.tags } })),
  );
}

/** The words a query is made of, as typed. Stop words find nothing, so they count for no item. */
const wordsOf = (query: string) => query.split(/\s+/).filter(Boolean);

/**
 * The free part: what the keyword half finds, with no vector. Returns the
 * problems found, as fixed text with numbers; empty when the library is as
 * the plan says.
 */
async function dryRun(user: SearchUser, ids: string[]): Promise<string[]> {
  const problems: string[] = [];
  const roleOf = new Map(ids.map((id, n) => [id, LIBRARY[n]]));
  const idOf = (match: (entry: LibraryEntry) => boolean) => ids.filter((_id, n) => match(LIBRARY[n]));

  // For each paraphrase query, how many of its words find each item.
  const hits: Map<string, number>[] = [];
  for (const [n, pair] of PAIRS.entries()) {
    const count = new Map<string, number>();
    for (const word of wordsOf(pair.query)) {
      const rows = await found(user.client, word);
      if (rows.length > 50) problems.push(`query ${n + 1}: a word finds more than 50 items, so the counts below are incomplete`);
      for (const row of rows) count.set(row.id, (count.get(row.id) ?? 0) + 1);
    }
    hits.push(count);
  }

  for (const [n, pair] of PAIRS.entries()) {
    const count = hits[n];
    const [target] = idOf((e) => e.role === "target" && e.pair === n);
    const [distractor] = idOf((e) => e.role === "distractor" && e.pair === n);
    if ((count.get(target) ?? 0) !== 0) problems.push(`query ${n + 1}: its target holds ${count.get(target)} of its words`);
    if ((count.get(distractor) ?? 0) !== 1) problems.push(`query ${n + 1}: its distractor holds ${count.get(distractor) ?? 0} of its words, not 1`);
    for (const id of idOf((e) => e.role === "word-filler" && e.word === pair.word)) {
      if ((count.get(id) ?? 0) !== 1) problems.push(`query ${n + 1}: a filler for its word holds ${count.get(id) ?? 0} of its words, not 1`);
    }
  }
  // A filler holds a word of no query but, for the 48, its own one.
  for (const [index, id] of ids.entries()) {
    const entry = LIBRARY[index];
    if (entry.role !== "filler" && entry.role !== "word-filler") continue;
    const total = hits.reduce((sum, count) => sum + (count.get(id) ?? 0), 0);
    const allowed = entry.role === "word-filler" ? 1 : 0;
    if (total !== allowed) problems.push(`library item ${index + 1} (${entry.role}) holds ${total} words of the 12 queries, not ${allowed}`);
  }
  // Targets and distractors that hold a word of another query: allowed, and reported.
  const crossHits = PAIRS.map((_pair, n) => [...hits[n].keys()].filter((id) => {
    const entry = roleOf.get(id)!;
    return (entry.role === "target" || entry.role === "distractor") && entry.pair !== n;
  }).length);
  report({ event: "dry_run_cross_hits", perQuery: crossHits });

  for (const [n, control] of CONTROLS.entries()) {
    const rows = await found(user.client, control.query);
    const [holder] = idOf((e) => e.role === "distractor" && e.pair === control.pair);
    if (rows[0]?.id !== holder) problems.push(`control ${n + 13}: the item holding every word is not first by keyword`);
  }
  for (const [n, query] of UNRELATED.entries()) {
    if ((await found(user.client, query)).length !== 0) problems.push(`unrelated query ${n + 17}: finds an item by keyword`);
  }
  return problems;
}

describe("the live check of search order: the free dry run", () => {
  let user: SearchUser;
  let ids: string[];

  beforeAll(async () => {
    refuseSharedStack();
    user = await createSearchUser("live-ranking-dry");
    ids = await seedLibrary(user);
  }, 120_000);

  afterAll(async () => {
    await deleteSearchUser(user);
  });

  it("holds 300 items: 12 targets, 12 distractors and 276 fillers, 48 of them holding one common word", () => {
    expect(LIBRARY).toHaveLength(300);
    expect(LIBRARY.filter((e) => e.role === "target")).toHaveLength(12);
    expect(LIBRARY.filter((e) => e.role === "distractor")).toHaveLength(12);
    expect(LIBRARY.filter((e) => e.role === "word-filler" || e.role === "filler")).toHaveLength(276);
    expect(Object.keys(WORD_FILLERS).sort()).toEqual(PAIRS.map((pair) => pair.word).sort());
    for (const items of Object.values(WORD_FILLERS)) expect(items).toHaveLength(4);
    expect(new Set(LIBRARY.map((e) => embedText(e.item))).size).toBe(300);
  });

  it("finds by keyword exactly what the plan says: no word in a target, one in a distractor and in its 4 fillers, none in any other filler", async () => {
    const problems = await dryRun(user, ids);
    report({ event: "dry_run", problems: problems.length });
    expect(problems).toEqual([]);
  }, 120_000);
});

type Spend = { tokens: number; usd: number; calls: number };

/** The embedding model, checked: the measured model, or the fake one as a free rehearsal. */
function liveEmbedder(): { embedder: Embedder; price: number; rehearsal: boolean } {
  const ref = readEmbedModel(process.env);
  const rehearsal = ref?.provider === "fake";
  if (!ref || (!rehearsal && (ref.provider !== LIVE_MODEL.provider || ref.model !== LIVE_MODEL.model))) {
    throw new Error("The live check is approved for openai/text-embedding-3-small through Vercel AI Gateway only. For another model, stop and ask the owner.");
  }
  const embedder = createEmbedderFromConfig(readEmbedConfig(process.env));
  if (!embedder) throw new Error("No embedding model is set.");
  return { embedder, price: readBudgetSettings(process.env).prices.embed, rehearsal };
}

function readCap(): number {
  const text = process.env.LIVE_SPEND_CAP_USD?.trim() ?? "";
  const cap = /^\d*\.?\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(cap > 0 && cap <= MAX_CAP_USD)) throw new Error(`LIVE_SPEND_CAP_USD must be a plain decimal above 0 and at most ${MAX_CAP_USD}.`);
  return cap;
}

const cosine = (x: number[], y: number[]) => {
  let dot = 0;
  let xx = 0;
  let yy = 0;
  for (let i = 0; i < x.length; i++) {
    dot += x[i] * y[i];
    xx += x[i] * x[i];
    yy += y[i] * y[i];
  }
  return dot / Math.sqrt(xx * yy);
};
const round = (value: number) => Math.round(value * 1000) / 1000;

/** The order reciprocal rank fusion (k = 60) gave before USE-42, rebuilt from a keyword-only list and a meaning-only list. Ties go to the keyword list. */
function rrf(keyword: string[], meaning: string[]): string[] {
  const score = new Map<string, { score: number; keyword: boolean }>();
  keyword.forEach((id, n) => score.set(id, { score: 1 / (61 + n), keyword: true }));
  meaning.forEach((id, n) => {
    const had = score.get(id);
    score.set(id, { score: (had?.score ?? 0) + 1 / (61 + n), keyword: had?.keyword ?? false });
  });
  return [...score.entries()].sort(([, x], [, y]) => y.score - x.score || Number(y.keyword) - Number(x.keyword)).map(([id]) => id);
}

describe.skipIf(!process.env.LIVE_SPEND_CAP_USD)("the live check of search order: the paid part", () => {
  let user: SearchUser;
  let ids: string[];
  const spend: Spend = { tokens: 0, usd: 0, calls: 0 };

  beforeAll(async () => {
    refuseSharedStack();
    user = await createSearchUser("live-ranking-paid");
    ids = await seedLibrary(user);
  }, 120_000);

  afterAll(async () => {
    report({ event: "spend", calls: spend.calls, tokens: spend.tokens, usd: spend.usd });
    await deleteSearchUser(user);
  });

  it("puts each paraphrase's target first, above the item sharing one word", async () => {
    const cap = readCap();
    const { embedder, price, rehearsal } = liveEmbedder();
    report({ event: "start", rehearsal, capUsd: cap, pricePerMTok: price });

    // The free check first: nothing is paid for on a library that is not as planned.
    const problems = await dryRun(user, ids);
    if (problems.length > 0) throw new Error(`The dry run found ${problems.length} problems; nothing was embedded.`);

    /** One call, refused before it is sent if its most possible cost would pass the cap. Tokens never exceed UTF-8 bytes. */
    const embed = async (text: string): Promise<number[]> => {
      const most = (utf8Length(text) * price) / 1e6;
      if (spend.usd + most > cap) throw new Error(`Stopped before the spending cap: ${spend.calls} calls, ${spend.tokens} tokens, ${spend.usd} USD so far.`);
      const result = await embedder.embed(text, { maxRetries: 0 });
      if (!result) throw new Error("The embedding model returned nothing.");
      spend.calls += 1;
      spend.tokens += result.tokens;
      spend.usd += (result.tokens * price) / 1e6;
      return result.embedding;
    };

    // Each item once, stored as the worker would store it.
    const vectors: number[][] = [];
    for (const [n, entry] of LIBRARY.entries()) {
      const values = await embed(embedText(entry.item));
      vectors.push(values);
      const written = await admin
        .from("item_embeddings")
        .insert({ item_id: ids[n], user_id: user.id, model: embedder.model, dimensions: values.length, embedding: `[${values.join(",")}]` });
      if (written.error) throw new Error(`store vector: ${written.error.code}`);
    }
    report({ event: "items_embedded", calls: spend.calls, tokens: spend.tokens, usd: spend.usd });

    const queries = [...PAIRS.map((pair) => pair.query), ...CONTROLS.map((control) => control.query), ...UNRELATED];
    const queryVectors: number[][] = [];
    for (const query of queries) queryVectors.push(await embed(query));
    report({ event: "queries_embedded", calls: spend.calls, tokens: spend.tokens, usd: spend.usd });

    const position = (rows: { id: string }[], id: string) => {
      const at = rows.findIndex((row) => row.id === id);
      return at === -1 ? null : at + 1;
    };
    const withVector = (n: number, strong: number) => ({ p_embedding: queryVectors[n], p_embedding_model: embedder.model, p_min_similarity: FLOOR, p_strong_similarity: strong });

    const results: Record<number, { first: number; top3: number; aboveDistractor: number; controlsFirst: number; unrelatedMeaningRows: number[] }> = {};
    for (const strong of MARKS) {
      const tally = { first: 0, top3: 0, aboveDistractor: 0, controlsFirst: 0, unrelatedMeaningRows: [] as number[] };
      for (const [n] of PAIRS.entries()) {
        const rows = await found(user.client, queries[n], withVector(n, strong));
        const target = ids[LIBRARY.findIndex((e) => e.role === "target" && e.pair === n)];
        const distractor = ids[LIBRARY.findIndex((e) => e.role === "distractor" && e.pair === n)];
        const t = position(rows, target);
        const d = position(rows, distractor);
        if (t === 1) tally.first += 1;
        if (t !== null && t <= 3) tally.top3 += 1;
        if (t !== null && (d === null || t < d)) tally.aboveDistractor += 1;
        report({
          event: "query",
          strong,
          query: n + 1,
          targetAt: t ?? 0,
          distractorAt: d ?? 0,
          targetSimilarity: round(cosine(queryVectors[n], vectors[ids.indexOf(target)])),
          distractorSimilarity: round(cosine(queryVectors[n], vectors[ids.indexOf(distractor)])),
          meaningRows: rows.filter((row) => row.matched.includes("meaning")).length,
        });
      }
      for (const [c, control] of CONTROLS.entries()) {
        const n = PAIRS.length + c;
        const rows = await found(user.client, queries[n], withVector(n, strong));
        const holder = ids[LIBRARY.findIndex((e) => e.role === "distractor" && e.pair === control.pair)];
        if (rows[0]?.id === holder) tally.controlsFirst += 1;
        report({ event: "control", strong, query: n + 1, holderAt: position(rows, holder) ?? 0 });
      }
      for (const [u] of UNRELATED.entries()) {
        const n = PAIRS.length + CONTROLS.length + u;
        const rows = await found(user.client, queries[n], withVector(n, strong));
        const meaningRows = rows.filter((row) => row.matched.includes("meaning"));
        tally.unrelatedMeaningRows.push(meaningRows.length);
        const best = Math.max(0, ...vectors.map((vector) => cosine(queryVectors[n], vector)));
        report({ event: "unrelated", strong, query: n + 1, meaningRows: meaningRows.length, bestSimilarity: round(best) });
      }
      results[strong] = tally;
      report({ event: "summary", strong, ...tally });
    }

    // The old order, from two free calls per query: keyword only, and meaning only (an empty query).
    let oldWrong = 0;
    for (const [n] of PAIRS.entries()) {
      const keyword = await found(user.client, queries[n]);
      const meaning = await found(user.client, "", withVector(n, DEFAULT_MARK));
      const old = rrf(
        keyword.map((row) => row.id),
        meaning.map((row) => row.id),
      );
      const target = ids[LIBRARY.findIndex((e) => e.role === "target" && e.pair === n)];
      if (old[0] !== target) oldWrong += 1;
      report({ event: "old_order", query: n + 1, targetAt: old.indexOf(target) + 1 });
    }
    report({ event: "old_order_summary", wrong: oldWrong, of: PAIRS.length });

    if (rehearsal) {
      // The fake model knows five synonyms, not paraphrases: its numbers only show the harness runs.
      report({ event: "rehearsal_done" });
      return;
    }
    const at = results[DEFAULT_MARK];
    expect(at.aboveDistractor).toBe(12);
    expect(at.first).toBeGreaterThanOrEqual(10);
    expect(at.top3).toBe(12);
    expect(at.controlsFirst).toBe(4);
    expect(at.unrelatedMeaningRows).toEqual([0, 0]);
  }, 600_000);
});
