import { createHash, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { createAiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createFakeLanguageModel } from "@/lib/ai/fake";
import { sampleText } from "@/lib/ai/samples";
import { sessionContext } from "@/lib/capture/context";
import { openTokenContext } from "@/lib/capture/token-context";
import { createFakeWeb } from "@/lib/fetcher/testing";
import { aboutText } from "@/lib/search/words";
import { processJob } from "@/lib/worker/enrich";
import { enrichImage } from "@/lib/worker/enrichers/image";
import { createLinkEnricher } from "@/lib/worker/enrichers/link";
import { enrichNote } from "@/lib/worker/enrichers/note";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue, type ClaimedJob, type JobResult } from "@/lib/worker/queue";

import {
  BREAK_RANGES,
  BUDGET_BYTES,
  chineseProse,
  cyrillicProse,
  englishProse,
  hyphenatedCjk,
  INDEX_UNITS,
  japaneseProse,
  longestStretch,
  PIECE_CHARS,
  STRETCH_CHARS,
} from "../fixtures/index-cases";
import { corpusItems } from "../fixtures/search-corpus";
import { repeatTo, tsvectorLimitTexts } from "../fixtures/word-cases";
import { admin } from "./helpers";
import { createSearchUser, deleteSearchUser, found, seedItems, type SearchUser } from "./search-helpers";

// USE-145: text built for Postgres's word parser cannot make a write of an
// item cost the database seconds or minutes, or fail. Since
// 20261210110000_bounded_search_words.sql both search columns cut each field
// with private.search_words before Postgres parses it. This file stores the
// largest hostile texts through the app's own paths (the worker's store, the
// two ways of saving a note, the owner's note and correction) and times each,
// checks that ordinary text gets the same words as before, and that one
// account's slow store neither slows nor shows another's.
//
// Each time is one call through the Data API, as the app makes it. The bounds
// are about four times the slowest store measured on a laptop (0.9 s) and
// several times the slowest note (well under 0.2 s), and the store's stays
// under the worker's 5-second limit on a call. Before USE-145 the slowest
// stores ran into the 8-second statement timeout and the slowest notes took
// 1.5 s. The local stack is shared, so no test here starts a worker run or
// leaves a job waiting: each item is saved with no job and given one that
// this file holds already, as in long-items.test.ts. Every text is made up.

const sql = postgres(inject("supabase").dbUrl, { max: 2, onnotice: () => {} });

/** The longest page or image text an item keeps (item_content.extracted_text). */
const PAGE_CHARS = 200_000;
/** The longest note (items.user_note). */
const NOTE_CHARS = 10_000;
const STORE_BOUND_MS = 4_000;
const NOTE_BOUND_MS = 1_000;

// a: the worker's stores and the owner's correction and searches. b: the
// other account. s and t save notes, by session and by capture token, each
// fewer than the 50 new items an account may add in a day.
let a: SearchUser;
let b: SearchUser;
let s: SearchUser;
let t: SearchUser;
let tokenHash: string;
let addedItems: string[] = [];

const realFetch = globalThis.fetch;

beforeAll(async () => {
  [a, b, s, t] = await Promise.all([createSearchUser("words-alice"), createSearchUser("words-bob"), createSearchUser("words-sam"), createSearchUser("words-tess")]);
  // A live token of t's. Only its hash is stored; the token itself is never needed.
  tokenHash = createHash("sha256").update(randomUUID()).digest("hex");
  const token = await admin.from("capture_tokens").insert({ user_id: t.id, token_hash: tokenHash, label: "words phone" });
  if (token.error) throw new Error(`token: ${token.error.message}`);
});

beforeEach(() => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("a test tried to use the network");
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  for (let from = 0; from < addedItems.length; from += 100) {
    const { error } = await admin.from("items").delete().in("id", addedItems.slice(from, from + 100));
    if (error) throw new Error(`delete items: ${error.message}`);
  }
  addedItems = [];
});

afterAll(async () => {
  // Nothing of this file may be left in the shared queue.
  const left = await admin.from("jobs").select("id").in("user_id", [a.id, b.id, s.id, t.id]);
  expect(left.data).toEqual([]);
  await Promise.all([a, b, s, t].map((user) => deleteSearchUser(user)));
  await sql.end();
});

/** Milliseconds `call` took, and what it gave. */
async function timed<T>(call: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const started = performance.now();
  const value = await call();
  return { ms: performance.now() - started, value };
}

/**
 * A link of `user`'s and a job for it that this file holds. The item is saved
 * as "don't analyze", which queues nothing, then made an ordinary pending
 * item with a job that is already running under this file's lock token.
 */
async function saveAndClaim(user: SearchUser, url?: string): Promise<ClaimedJob> {
  const itemId = randomUUID();
  const item = await admin.from("items").insert({ id: itemId, user_id: user.id, kind: "link", source_url: url ?? `https://pages.test/${itemId}`, skip_ai: true });
  if (item.error) throw new Error(`save item: ${item.error.message}`);
  addedItems.push(itemId);
  const pending = await admin.from("items").update({ skip_ai: false, status: "pending" }).eq("id", itemId);
  if (pending.error) throw new Error(`make pending: ${pending.error.message}`);
  const lockToken = randomUUID();
  const job = await admin
    .from("jobs")
    .insert({ user_id: user.id, item_id: itemId, kind: "enrich", status: "running", attempts: 1, locked_at: new Date().toISOString(), lock_token: lockToken })
    .select("id, max_attempts")
    .single();
  if (job.error) throw new Error(`claim job: ${job.error.message}`);
  return { jobId: job.data.id, userId: user.id, itemId, kind: "enrich", attempts: 1, maxAttempts: job.data.max_attempts, lockToken, priority: 0 };
}

type Content = { title: string; summary: string; tags: string[]; text: string };

/** The largest description of `unit` the database takes: every field that feeds a search column, full. */
function hostileContent(unit: string, start = ""): Content {
  return {
    title: repeatTo(unit, 500),
    summary: repeatTo(unit, 4_000),
    tags: Array.from({ length: 20 }, () => repeatTo(unit, 40)),
    text: start + repeatTo(unit, PAGE_CHARS - start.length),
  };
}

/** What the worker hands the database for a described link with no vector. */
function described(content: Content): JobResult {
  return {
    content: { title: content.title, summary: content.summary, itemType: "article", tags: content.tags, extractedText: content.text, model: "fake/describe-v1", finalUrl: null },
    embedding: null,
    aiInputTokens: 0,
    aiOutputTokens: 0,
    embeddingTokens: 0,
  };
}

/** Store a description through the worker's own queue module, with its real 5-second limit on the call. */
async function store(job: ClaimedJob, content: Content) {
  return timed(() => createQueue(admin).completeJob(job, described(content)));
}

const statusOf = async (itemId: string) => (await admin.from("items").select("status").eq("id", itemId).single()).data?.status;

/** The stored words of an item's description: how many lexemes, and their size in bytes as Postgres counts it for its limit. */
async function storedWords(itemId: string): Promise<{ lexemes: number; bytes: number }> {
  // `|| ''` makes a new value in memory, so pg_column_size measures it whole,
  // not as stored and compressed.
  const [row] = await sql`
    select pg_catalog.length(c.search_text)::int as lexemes, pg_catalog.pg_column_size(c.search_text || ''::tsvector)::int as bytes
      from public.item_content c where c.item_id = ${itemId}`;
  return row as { lexemes: number; bytes: number };
}

describe("the break characters", () => {
  it("each end a word, as Postgres's parser reads them", async () => {
    const lows = BREAK_RANGES.map(([low]) => low);
    const highs = BREAK_RANGES.map(([, high]) => high);
    const rows = await sql`
      with chars as (
        select c, pg_catalog.chr(c) as ch
          from unnest(${lows}::int[], ${highs}::int[]) as r(low, high),
               pg_catalog.generate_series(r.low, r.high) as c
      )
      select c, array(
               select p.token from pg_catalog.ts_parse('default', 'ab' || ch || 'cd') with ordinality as p(tokid, token, n)
                where p.tokid <> 12 order by p.n
             ) as words
        from chars`;
    expect(rows).toHaveLength(140);
    expect(rows.filter((row) => JSON.stringify(row.words) !== '["ab","cd"]').map((row) => row.c.toString(16))).toEqual([]);
  });

  it("are exactly the function's, with its three numbers", async () => {
    const [fn] = await sql`select pg_catalog.pg_get_functiondef('private.search_words(text[])'::regprocedure) as def`;
    const breaks = (fn.def as string).match(/c_breaks\s+constant text := '([^']*)';/)?.[1];
    expect(breaks).toBeDefined();
    // Every code point the regex engine takes for one of the class, grouped
    // into ranges: the class as Postgres reads it, escapes and all.
    const ranges = await sql`
      with matched as (
        select c from pg_catalog.generate_series(1, 1114111) as c
         where c not between 55296 and 57343 and pg_catalog.chr(c) ~ ('[' || ${breaks!} || ']')
      )
      select pg_catalog.min(c)::int as low, pg_catalog.max(c)::int as high
        from (select c, c - pg_catalog.row_number() over (order by c) as island from matched) as m
       group by island order by 1`;
    expect(ranges.map((row) => [row.low, row.high])).toEqual([...BREAK_RANGES].map(([low, high]) => [low, high]).sort((x, y) => x[0] - y[0]));
    expect(fn.def).toContain(`']{${STRETCH_CHARS}}'`);
    expect(fn.def).toMatch(new RegExp(`c_piece\\s+constant integer := ${PIECE_CHARS};`));
    expect(fn.def).toMatch(new RegExp(`c_budget\\s+constant integer := ${BUDGET_BYTES};`));
  }, 60_000);

  it("make the prose of every fixture break within a stretch, so its words are the same as before", () => {
    // The precondition of "ordinary text is unchanged" below.
    for (const text of [englishProse(50_000), cyrillicProse(50_000), chineseProse(50_000), japaneseProse(50_000)]) {
      expect(longestStretch(text)).toBeLessThan(STRETCH_CHARS);
    }
  });
});

describe("the worker's store of the largest hostile description", () => {
  it.each(INDEX_UNITS)("takes under 4 seconds for %j, and the item is ready", async (unit) => {
    const job = await saveAndClaim(a);
    const { ms, value: stored } = await store(job, hostileContent(unit));
    expect(stored).toBe(true);
    expect(ms).toBeLessThanOrEqual(STORE_BOUND_MS);
    expect(await statusOf(job.itemId)).toBe("ready");
    expect((await storedWords(job.itemId)).bytes).toBeLessThanOrEqual(BUDGET_BYTES);
  });

  it("is done by the whole job, fetch and description included, for a page of 200,000 characters of /.", async () => {
    const url = `https://pages.test/${randomUUID()}`;
    const job = await saveAndClaim(a, url);
    const web = createFakeWeb({ [url]: { body: repeatTo("/.", PAGE_CHARS), contentType: "text/plain; charset=utf-8" } });
    const ai = createAiAdapter({ describe: { model: createFakeLanguageModel(), id: "fake/describe-v1" }, embed: null });
    const lines: string[] = [];
    const outcome = await processJob(
      job,
      {
        queue: createQueue(admin),
        ai,
        budget: FAR_CEILINGS,
        log: createWorkerLogger((line) => lines.push(line)),
        now: Date.now,
        enrichers: { note: enrichNote, link: createLinkEnricher(web.fetchPage), image: enrichImage },
      },
      60_000,
    );
    // Before USE-145 the store ran out of time: `retry` with `database_error`.
    expect(outcome).toBe("done");
    expect(JSON.parse(lines[0])).toMatchObject({ outcome: "done" });
    expect(await statusOf(job.itemId)).toBe("ready");
    const content = await admin.from("item_content").select("extracted_text").eq("item_id", job.itemId).single();
    expect(content.data?.extracted_text).toHaveLength(PAGE_CHARS);
  });
});

describe("a note of 10,000 characters", () => {
  it.each(INDEX_UNITS)("of %j is saved by session and by capture token, and set again by its owner, each in under a second", async (unit) => {
    const note = repeatTo(unit, NOTE_CHARS);

    // Saved from the app: the user's own client inserts, as sessionContext does.
    const bySession = randomUUID();
    const session = await timed(() => sessionContext(s.id, s.client).insertItem({ id: bySession, kind: "note", user_note: note, skip_ai: true }));
    addedItems.push(bySession);
    expect(session.value).toMatchObject({ outcome: "created" });
    expect(session.ms).toBeLessThanOrEqual(NOTE_BOUND_MS);

    // Saved with a capture token: capture_with_token, as token-context.ts calls it.
    const byToken = randomUUID();
    const context = await openTokenContext(tokenHash, { client: admin, dailyCap: 50, requestLimit: { perMinute: 9_999_999, perDay: 9_999_999 } });
    expect(context?.userId).toBe(t.id);
    const token = await timed(() => context!.insertItem({ id: byToken, kind: "note", user_note: note, skip_ai: true }));
    addedItems.push(byToken);
    expect(token.value).toMatchObject({ outcome: "created" });
    expect(token.ms).toBeLessThanOrEqual(NOTE_BOUND_MS);

    // The owner sets it again through the Data API.
    const again = await timed(async () => s.client.from("items").update({ user_note: `again ${repeatTo(unit, NOTE_CHARS - 6)}` }).eq("id", bySession));
    expect(again.value.error).toBeNull();
    expect(again.ms).toBeLessThanOrEqual(NOTE_BOUND_MS);

    const saved = await admin.from("items").select("user_id, status").in("id", [bySession, byToken]).order("user_id");
    expect(saved.data).toEqual([s.id, t.id].sort().map((id) => ({ user_id: id, status: "ready" })));
  });
});

describe("the owner's correction", () => {
  it("of an item whose page text is 200,000 characters of /. takes under 4 seconds", async () => {
    const job = await saveAndClaim(a);
    expect((await store(job, hostileContent("/."))).value).toBe(true);
    const corrected = await timed(async () =>
      a.client.rpc("correct_item", { p_item_id: job.itemId, p_title: "Kestrel survey notes", p_tags_added: ["birds"], p_tags_removed: null }),
    );
    expect(corrected.value.error).toBeNull();
    expect(corrected.value.data).toBe("saved");
    expect(corrected.ms).toBeLessThanOrEqual(STORE_BOUND_MS);
    expect((await found(a.client, "kestrel")).map((hit) => hit.id)).toEqual([job.itemId]);
  });
});

describe("a page text whose words pass Postgres's 1 MB limit", () => {
  const plain = (text: string): Content => ({ title: "Compound words", summary: "A page of long compound words.", tags: ["words"], text });

  it.each([
    ["200,000 characters of hyphenated compounds", hyphenatedCjk(PAGE_CHARS)],
    ...tsvectorLimitTexts().map(({ text }, i): [string, string] => [`the parity test's text ${i + 1} past the limit`, text]),
  ])("is stored, ready, with words up to the budget: %s", async (_name, text) => {
    const job = await saveAndClaim(a);
    const { ms, value: stored } = await store(job, plain(text));
    expect(stored).toBe(true);
    expect(ms).toBeLessThanOrEqual(STORE_BOUND_MS);
    expect(await statusOf(job.itemId)).toBe("ready");
    const words = await storedWords(job.itemId);
    expect(words.bytes).toBeLessThanOrEqual(BUDGET_BYTES);
    // Close to the budget: the pieces are joined until the next would pass it.
    expect(words.bytes).toBeGreaterThan(BUDGET_BYTES - 50_000);
  });

  it("is found by its start and not by its end, by its owner", async () => {
    const text = hyphenatedCjk(PAGE_CHARS);
    const job = await saveAndClaim(a);
    expect((await store(job, plain(text))).value).toBe(true);
    const compounds = text.split(" ");
    const first = compounds[0].slice(0, 10);
    const last = compounds[compounds.length - 2].slice(0, 10);
    expect((await found(a.client, first)).map((hit) => hit.id)).toEqual([job.itemId]);
    expect(await found(a.client, last)).toEqual([]);
  });

  it("is indexed to its end when it fits the budget whole: 200,000 characters of dense Chinese-like prose", async () => {
    const text = chineseProse(PAGE_CHARS);
    const job = await saveAndClaim(a);
    expect((await store(job, plain(text))).value).toBe(true);
    const clauses = text.split(/[，。]/);
    const lastWhole = clauses[clauses.length - 2];
    expect(lastWhole.length).toBeGreaterThan(5);
    expect((await found(a.client, lastWhole)).map((hit) => hit.id)).toEqual([job.itemId]);
    // Every word of the text is kept, at weight C.
    const [row] = await sql`
      select (select pg_catalog.count(*) from pg_catalog.unnest(c.search_text) as u where 'C' = any(u.weights))::int as kept,
             pg_catalog.length(pg_catalog.to_tsvector('english', c.extracted_text))::int as whole
        from public.item_content c where c.item_id = ${job.itemId}`;
    expect(row.whole).toBeGreaterThan(5_000);
    expect(row.kept).toBe(row.whole);
  });
});

describe("ordinary text", () => {
  /**
   * Each text cut by the function (weight C) and by to_tsvector whole, as
   * the column did before. One evaluation of each: `offset 0` keeps the
   * planner from repeating the function for every column that names it.
   */
  async function compare(texts: string[]) {
    return sql`
      with v as (
        select t.i::int as i,
               pg_catalog.setweight(pg_catalog.to_tsvector('english', t.txt), 'C') as whole,
               private.search_words(array['', '', t.txt]) as mine
          from pg_catalog.unnest(${texts}::text[]) with ordinality as t(txt, i)
        offset 0
      )
      select i,
             whole = mine as identical,
             pg_catalog.length(whole)::int as lexemes,
             (select pg_catalog.array_agg(u.lexeme || ':' || pg_catalog.array_to_string(array(select distinct w from pg_catalog.unnest(u.weights) as w order by 1), '') order by u.lexeme)
                from pg_catalog.unnest(whole) as u)
               is not distinct from
             (select pg_catalog.array_agg(u.lexeme || ':' || pg_catalog.array_to_string(array(select distinct w from pg_catalog.unnest(u.weights) as w order by 1), '') order by u.lexeme)
                from pg_catalog.unnest(mine) as u) as same_lexemes,
             (select pg_catalog.array_agg(u.lexeme || ':' || pg_catalog.cardinality(u.positions) order by u.lexeme) from pg_catalog.unnest(whole) as u)
               is not distinct from
             (select pg_catalog.array_agg(u.lexeme || ':' || pg_catalog.cardinality(u.positions) order by u.lexeme) from pg_catalog.unnest(mine) as u) as same_counts,
             (select coalesce(pg_catalog.bool_and(pg_catalog.ts_rank(whole, q.q, 1) = pg_catalog.ts_rank(mine, q.q, 1)), true)
                from (select (pg_catalog.quote_literal(u.lexeme) || ':*')::tsquery as q
                        from pg_catalog.unnest(whole) as u order by pg_catalog.md5(u.lexeme) limit 40) as q) as same_rank,
             coalesce((select pg_catalog.max(p) from pg_catalog.unnest(whole) as u, pg_catalog.unnest(u.positions) as p), 0)::int as last_position,
             coalesce((select pg_catalog.max(pg_catalog.cardinality(u.positions)) from pg_catalog.unnest(whole) as u), 0)::int as most_positions
        from v
       order by i`;
  }

  const CORPUS_FIELDS = corpusItems.flatMap((item) => [item.title, aboutText(item.summary, item.tags), item.text, item.note ?? ""]).filter(Boolean);
  const SAMPLES = (["sinhala", "arabic", "english"] as const).map((script) => sampleText(script, 2_000));

  it("of up to 2,048 characters gets exactly the same words as before: the study's corpus and sample texts", async () => {
    const texts = [...CORPUS_FIELDS, ...SAMPLES];
    for (const text of texts) expect(text.length).toBeLessThanOrEqual(PIECE_CHARS);
    const rows = await compare(texts);
    expect(rows.filter((row) => !row.identical).map((row) => texts[row.i - 1].slice(0, 80))).toEqual([]);
    expect(rows.filter((row) => row.lexemes > 0)).toHaveLength(texts.length);
  });

  it("of 50,000 characters gets the same words, weights, number of positions and rank in four scripts", async () => {
    const texts = [englishProse(50_000), cyrillicProse(50_000), chineseProse(50_000), japaneseProse(50_000)];
    const rows = await compare(texts);
    for (const row of rows) {
      const name = texts[row.i - 1].slice(0, 20);
      // Where these hold, to_tsvector kept every position, and so does the join.
      expect(row.last_position, name).toBeLessThan(16_383);
      expect(row.most_positions, name).toBeLessThan(255);
      expect(row.lexemes, name).toBeGreaterThan(1_000);
      expect({ name, same_lexemes: row.same_lexemes, same_counts: row.same_counts, same_rank: row.same_rank }).toEqual({ name, same_lexemes: true, same_counts: true, same_rank: true });
    }
  });

  it("of 200,000 characters gets the same words and weights", async () => {
    const texts = [englishProse(PAGE_CHARS), cyrillicProse(PAGE_CHARS), chineseProse(PAGE_CHARS), japaneseProse(PAGE_CHARS)];
    const rows = await compare(texts);
    expect(rows.map((row) => ({ name: texts[row.i - 1].slice(0, 20), same: row.same_lexemes }))).toEqual(texts.map((text) => ({ name: text.slice(0, 20), same: true })));
  }, 60_000);

  it("stored as the study's 40 items gets exactly the search words the columns made before", async () => {
    const ids = await seedItems(
      a,
      corpusItems.map((item) => ({ kind: item.kind, url: item.url, note: item.note, content: { title: item.title, summary: item.summary, tags: item.tags, text: item.text } })),
    );
    addedItems.push(...ids);
    // The expressions of 20261207070000_owner_corrections.sql and
    // 20261208030000_final_address.sql, which this migration replaced.
    const rows = await sql`
      select i.id,
             i.search_text = (
               pg_catalog.setweight(pg_catalog.to_tsvector('english', coalesce(i.user_note, '')), 'A')
               || pg_catalog.setweight(pg_catalog.to_tsvector('english',
                    pg_catalog.regexp_replace(pg_catalog.regexp_replace(coalesce(i.source_url, ''), '^https?://(www\\.)?', '', 'i'), '[^a-zA-Z0-9]+', ' ', 'g')
                    || ' ' ||
                    pg_catalog.regexp_replace(pg_catalog.regexp_replace(coalesce(i.final_url, ''), '^https?://(www\\.)?', '', 'i'), '[^a-zA-Z0-9]+', ' ', 'g')), 'D')
             ) as same_item,
             c.search_text = (
               pg_catalog.setweight(pg_catalog.to_tsvector('english', coalesce(c.owner_title, c.title, '')), 'A')
               || pg_catalog.setweight(pg_catalog.to_tsvector('english', coalesce(c.summary, '') || ' '
                    || private.tags_to_text(private.effective_tags(c.tags, c.owner_tags_added, c.owner_tags_removed))), 'B')
               || pg_catalog.setweight(pg_catalog.to_tsvector('english', coalesce(c.extracted_text, '')), 'C')
             ) as same_content
        from public.items i join public.item_content c on c.item_id = i.id
       where i.id = any(${ids}::uuid[])`;
    expect(rows).toHaveLength(corpusItems.length);
    expect(rows.filter((row) => !row.same_item || !row.same_content)).toEqual([]);
  });
});

describe("the differences, on purpose", () => {
  it("a literal <style> no longer hides every word after it: only the rest of its piece", async () => {
    const text = `intro <style> ${englishProse(3_000)} zebrafinch`;
    const [row] = await sql`
      select pg_catalog.to_tsvector('english', ${text}) @@ pg_catalog.to_tsquery('english', 'zebrafinch') as before,
             private.search_words(array[${text}]) @@ pg_catalog.to_tsquery('english', 'zebrafinch') as now`;
    expect(row).toEqual({ before: false, now: true });
    const [id] = await seedItems(a, [{ url: "https://pages.test/style", content: { title: "A page that shows its markup", text } }]);
    addedItems.push(id);
    expect((await found(a.client, "zebrafinch")).map((hit) => hit.id)).toEqual([id]);
  });

  it("a piece is 2,048 characters: after <style>, the words of the next piece are the first kept", async () => {
    // "<style> " and 1,020 "b " fill the first piece exactly; 80 "b " follow.
    const text = `<style> ${"b ".repeat(1_100)}zebra`;
    const [row] = await sql`
      select (select pg_catalog.cardinality(u.positions) from pg_catalog.unnest(private.search_words(array[${text}])) as u where u.lexeme = 'b')::int as kept`;
    expect(row.kept).toBe(1_100 - (PIECE_CHARS - "<style> ".length) / 2);
  });

  it("a stretch of 600 characters with no break is cut after the 255th and the 510th", async () => {
    // Japanese with no punctuation: one word to Postgres, three to the function.
    const text = sampleText("japanese", 600);
    expect(longestStretch(text)).toBe(600);
    const [row] = await sql`
      select (select pg_catalog.array_agg(pg_catalog.char_length(u.lexeme) order by u.positions[1]) from pg_catalog.unnest(private.search_words(array[${text}])) as u) as now,
             (select pg_catalog.array_agg(pg_catalog.char_length(u.lexeme)) from pg_catalog.unnest(pg_catalog.to_tsvector('english', ${text})) as u) as before`;
    expect(row).toEqual({ now: [STRETCH_CHARS, STRETCH_CHARS, 600 - 2 * STRETCH_CHARS], before: [600] });
  });

  it("takes at most four texts, and says so without quoting any", async () => {
    await expect(sql`select private.search_words(array['quince', 'b', 'c', 'd', 'e'])`).rejects.toMatchObject({ code: "22023", message: "search_words takes at most four texts" });
    const [row] = await sql`select private.search_words(array[]::text[])::text as none, private.search_words(null)::text as missing`;
    expect(row).toEqual({ none: "", missing: "" });
  });
});

describe("two accounts", () => {
  it("another account's search and save stay quick while one account's slowest store runs, and the store succeeds", async () => {
    const job = await saveAndClaim(a);
    let storeEnded = 0;
    const pending = createQueue(admin)
      .completeJob(job, described(hostileContent("1e@", "heronfield ")))
      .finally(() => (storeEnded = performance.now()));
    // Awaited below; this only keeps a failure before then from going unhandled.
    pending.catch(() => {});
    // Long enough for the store to reach the database, well short of its end.
    await new Promise((resolve) => setTimeout(resolve, 150));

    const search = await timed(() => found(b.client, "heronfield"));
    expect(search.value).toEqual([]);
    expect(search.ms).toBeLessThanOrEqual(NOTE_BOUND_MS);
    const noteId = randomUUID();
    const save = await timed(() => sessionContext(b.id, b.client).insertItem({ id: noteId, kind: "note", user_note: repeatTo("1e@", NOTE_CHARS), skip_ai: true }));
    addedItems.push(noteId);
    expect(save.value).toMatchObject({ outcome: "created" });
    expect(save.ms).toBeLessThanOrEqual(NOTE_BOUND_MS);
    const bDone = performance.now();

    expect(await pending).toBe(true);
    // B's two calls ran while A's store was still running.
    expect(storeEnded).toBeGreaterThan(bDone);
  });

  it("finds a word of one account's hostile page for its owner only", async () => {
    const job = await saveAndClaim(a);
    expect((await store(job, hostileContent("a1@", "marshwren "))).value).toBe(true);
    expect((await found(a.client, "marshwren")).map((hit) => hit.id)).toEqual([job.itemId]);
    expect(await found(b.client, "marshwren")).toEqual([]);
    // And B's own word is B's alone.
    const [mine] = await seedItems(b, [{ note: "marshwren sighting by the reeds" }]);
    addedItems.push(mine);
    expect((await found(b.client, "marshwren")).map((hit) => hit.id)).toEqual([mine]);
    expect((await found(a.client, "marshwren")).map((hit) => hit.id)).toEqual([job.itemId]);
  });
});
