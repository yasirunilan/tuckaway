import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fakeEmbedding } from "@/lib/ai/fake";

import { admin, anon } from "./helpers";
import { SEARCH_FUNCTIONS, searchWith, seedForBoth } from "./search-both";
import { createSearchUser, deleteItems, deleteSearchUser, searchUsage, type Hit, type SearchUser, type Seed } from "./search-helpers";

// The database functions of search that a signed-in user can call (USE-20,
// and USE-138's by fingerprints), tried the way an attacker would: straight
// through the database API with a valid session, with any arguments. User A
// is the attacker and user B the victim. B owns a copy of everything A owns,
// word for word, so every query that finds something of A's would find the
// same of B's if the rules failed.

const MODEL = "fake/embed-v2";
const BOBS_MODEL = "bob/private-model";

let a: SearchUser;
let b: SearchUser;
let aIds: Record<string, string>;
let bIds: Record<string, string>;

// A vector that shares nothing with any query used below.
const UNRELATED = fakeEmbedding("zzzunrelatedzzz");

function library(): Record<string, Seed> {
  return {
    enriched: {
      url: "https://example.org/reports/q3",
      content: { title: "Quarterly zebrafish report", summary: "About heliotrope budgets", tags: ["marmalade"], text: "The xylophone was invoiced twice" },
      vector: { model: MODEL, values: UNRELATED },
    },
    note: { note: "remember the kumquat recipe" },
    link: { url: "https://www.example.com/blog/pricing-guide?ref=wombat" },
    pending: { url: "https://example.net/aardvark-page", note: "pending narwhal words", state: "pending" },
    failed: { url: "https://example.net/platypus-page", note: "failed ocelot words", state: "failed" },
    skipped: { url: "https://example.net/capybara-page", note: "private quokka words", state: "skipped" },
    sinhala: { note: "ශ්‍රී ලංකා ක්‍රිකට් කණ්ඩායම" },
    // Found by "car" through the fake model's synonym list only: no word of it starts with "car".
    meaning: { note: "sell the automobile", vector: { model: MODEL, values: fakeEmbedding("sell the automobile") } },
    far: { note: "tidy the garden shed", vector: { model: MODEL, values: UNRELATED } },
    image: { kind: "image", content: { title: "Saved image", text: "Boarding pass gate flamingo" } },
  };
}

async function seedLibrary(user: SearchUser): Promise<Record<string, string>> {
  const seeds = library();
  const names = Object.keys(seeds);
  const ids = await seedForBoth(user, Object.values(seeds));
  return Object.fromEntries(names.map((name, n) => [name, ids[n]]));
}

const idsOf = (rows: Hit[]) => rows.map((row) => row.id);
const car = () => ({ p_embedding: fakeEmbedding("car"), p_embedding_model: MODEL });

function expectNothingOfB(rows: Hit[]) {
  const theirs = new Set(Object.values(bIds));
  for (const row of rows) expect(theirs.has(row.id), "a row of the other user").toBe(false);
  expect(JSON.stringify(rows)).not.toContain(b.id);
}

function expectOnlyOwn(rows: Hit[]) {
  const own = new Set(Object.values(aIds));
  for (const row of rows) expect(own.has(row.id), "a row that is not the caller's").toBe(true);
  expectNothingOfB(rows);
}

beforeAll(async () => {
  a = await createSearchUser("search-alice");
  b = await createSearchUser("search-bob");
  aIds = await seedLibrary(a);
  bIds = await seedLibrary(b);
  // B alone has vectors under a second model, identical to the query vector.
  const extra = await admin.from("item_embeddings").insert({ item_id: bIds.note, user_id: b.id, model: BOBS_MODEL, dimensions: 64, embedding: `[${fakeEmbedding("car").join(",")}]` });
  if (extra.error) throw new Error(`seed: ${extra.error.message}`);
});

afterAll(async () => {
  await deleteSearchUser(a);
  await deleteSearchUser(b);
});

describe.each(SEARCH_FUNCTIONS)("%s", (name) => {
  const { search, found } = searchWith(name);

  describe("a word in any field finds the item (line 1), for its owner only (line 5)", () => {
    it.each([
      ["the title", "zebrafish", "enriched", "title"],
      ["the summary", "heliotrope", "enriched", "description"],
      ["a tag", "marmalade", "enriched", "description"],
      ["the extracted text", "xylophone", "enriched", "text"],
      ["the note", "kumquat", "note", "note"],
      ["the link", "pricing", "link", "link"],
      ["the link's host", "example.com", "link", "link"],
      ["the text read out of an image", "flamingo", "image", "text"],
    ])("a word from %s", async (_field, word, item, reason) => {
      const rows = await found(a.client, word);
      expect(idsOf(rows)).toContain(aIds[item]);
      expect(rows.find((row) => row.id === aIds[item])?.matched).toContain(reason);
      expectOnlyOwn(rows);

      // The same word finds B's copy for B: the check above cannot pass on an empty table.
      const theirs = await found(b.client, word);
      expect(idsOf(theirs)).toContain(bIds[item]);
      for (const row of theirs) expect(Object.values(aIds)).not.toContain(row.id);
    });

    it("finds a word by its start and by another form of it, but not by its middle", async () => {
      expect(idsOf(await found(a.client, "pric"))).toContain(aIds.link);
      expect(idsOf(await found(a.client, "prices"))).toContain(aIds.link);
      expect(idsOf(await found(a.client, "invoice"))).toContain(aIds.enriched);
      expect(await found(a.client, "icing")).toEqual([]);
    });

    it("puts items holding every word before items holding some", async () => {
      const rows = await found(a.client, "kumquat recipe narwhal");
      expect(idsOf(rows).slice(0, 2)).toEqual([aIds.note, aIds.pending]);
    });

    it("returns the row a list needs and no more of the note than a row shows", async () => {
      const long = await seedForBoth(a, [{ note: `tamarillo ${"x".repeat(5000)}` }]);
      try {
        const [row] = await found(a.client, "tamarillo");
        expect(row.id).toBe(long[0]);
        expect(row.user_note).toHaveLength(1200);
        // USE-136 adds the sealed values and the two titles apart. A readable note's row carries no sealed note.
        expect(Object.keys(row).sort()).toEqual([
          "ai_title",
          "created_at",
          "file_path",
          "id",
          "kind",
          "matched",
          "owner_title",
          "owner_title_sealed",
          "skip_ai",
          "source_url",
          "source_url_sealed",
          "status",
          // The deployment before USE-136's read it, from search_items.
          ...(name === "search_items" ? ["title"] : []),
          "title_sealed",
          "user_note",
          "user_note_sealed",
        ]);
        expect(row).toMatchObject({ user_note_sealed: null, source_url_sealed: null });
      } finally {
        await deleteItems(long);
      }
    });

    it("says so plainly when nothing matches", async () => {
      expect(await found(a.client, "qqqnomatchqqq")).toEqual([]);
      // Stop words and punctuation leave no term at all.
      expect(await found(a.client, "the and of")).toEqual([]);
      expect(await found(a.client, "?!... ---")).toEqual([]);
      expect(await found(a.client, "")).toEqual([]);
    });

    it("finds Sinhala by a whole word and by the start of one", async () => {
      expect(idsOf(await found(a.client, "ක්‍රිකට්"))).toEqual([aIds.sinhala]);
      expect(idsOf(await found(a.client, "කණ්ඩා"))).toEqual([aIds.sinhala]);
      expectOnlyOwn(await found(a.client, "ශ්‍රී ලංකා"));
    });
  });

  describe("items that were never described are found by what was typed (line 4)", () => {
    it.each([
      ["pending", "narwhal", "aardvark"],
      ["failed", "ocelot", "platypus"],
      ["skipped", "quokka", "capybara"],
    ])("a %s item, by a word of its note and by a word of its link", async (item, noteWord, linkWord) => {
      const byNote = await found(a.client, noteWord);
      expect(idsOf(byNote)).toEqual([aIds[item]]);
      expect(byNote[0].matched).toEqual(["note"]);

      const byLink = await found(a.client, linkWord);
      expect(idsOf(byLink)).toEqual([aIds[item]]);
      expect(byLink[0].matched).toEqual(["link"]);
      expect(byLink[0].status).toBe(item === "skipped" ? "ready" : item);
      expectOnlyOwn([...byNote, ...byLink]);
    });
  });

  describe("search by meaning (lines 2 and 3)", () => {
    it("returns an item that matches on meaning only, flagged as such and with no field", async () => {
      const rows = await found(a.client, "car", car());
      expect(idsOf(rows)).toEqual([aIds.meaning]);
      expect(rows[0].matched).toEqual(["meaning"]);
      expectOnlyOwn(rows);
    });

    it("returns nothing for the same query when no vector is passed", async () => {
      expect(await found(a.client, "car")).toEqual([]);
    });

    it("leaves out an item below the similarity floor", async () => {
      const rows = await found(a.client, "car", { ...car(), p_min_similarity: 0.35 });
      expect(idsOf(rows)).not.toContain(aIds.far);
      expect(idsOf(rows)).not.toContain(aIds.enriched);
      // A floor above the match's own similarity (about 0.58) leaves it out too.
      expect(await found(a.client, "car", { ...car(), p_min_similarity: 0.9 })).toEqual([]);
    });

    it("merges keyword and meaning matches into one list, an item on both lists first", async () => {
      const both = await seedForBoth(a, [{ note: "car hire receipt", vector: { model: MODEL, values: fakeEmbedding("car hire receipt") } }]);
      try {
        const rows = await found(a.client, "car", car());
        expect(idsOf(rows)).toEqual([both[0], aIds.meaning]);
        expect(rows[0].matched).toEqual(["note", "meaning"]);
        expect(rows[1].matched).toEqual(["meaning"]);
      } finally {
        await deleteItems(both);
      }
    });

    it("ignores vectors of another model, of another size, and a vector it cannot use", async () => {
      const keyword = idsOf(await found(a.client, "kumquat"));
      for (const [what, args] of [
        ["another model", { p_embedding: fakeEmbedding("car"), p_embedding_model: "fake/embed-v1" }],
        ["no model", { p_embedding: fakeEmbedding("car"), p_embedding_model: null }],
        ["the wrong size", { p_embedding: [1, 0, 0], p_embedding_model: MODEL }],
        ["empty", { p_embedding: [], p_embedding_model: MODEL }],
        ["5,000 long", { p_embedding: new Array(5000).fill(0.01), p_embedding_model: MODEL }],
        ["all zero", { p_embedding: new Array(64).fill(0), p_embedding_model: MODEL }],
        ["too large for the stored type", { p_embedding: new Array(64).fill(1e300), p_embedding_model: MODEL }],
        ["a null inside", { p_embedding: [...new Array(63).fill(0.1), null], p_embedding_model: MODEL }],
        ["two dimensions", { p_embedding: [fakeEmbedding("car").slice(0, 32), fakeEmbedding("car").slice(32)], p_embedding_model: MODEL }],
      ] as const) {
        const meaningOnly = await found(a.client, "car", { ...args, p_min_similarity: 0 });
        expect(meaningOnly, what).toEqual([]);
        // And the keyword half still answers.
        expect(idsOf(await found(a.client, "kumquat", { ...args, p_min_similarity: 0 })), what).toEqual(keyword);
      }
    });
  });

  describe("no argument reaches another user's rows", () => {
    it("is not moved by B holding the query's own vector and every term", async () => {
      // B's "meaning" item has the same vector as A's, under the same model.
      const rows = await found(a.client, "car automobile sell", { ...car(), p_min_similarity: 0 });
      expectOnlyOwn(rows);
      expect(idsOf(rows)[0]).toBe(aIds.meaning);
    });

    it("returns the same rows in the same order before and after B gains 200 matching items", async () => {
      const args = { ...car(), p_min_similarity: 0 };
      const queries = ["kumquat recipe narwhal", "car", "words", "example"];
      const before = await Promise.all(queries.map((query) => found(a.client, query, args)));
      const flood = await seedForBoth(
        b,
        Array.from({ length: 200 }, () => ({ note: "kumquat recipe narwhal car words example", url: "https://example.com/kumquat", vector: { model: MODEL, values: fakeEmbedding("car") } })),
      );
      try {
        const after = await Promise.all(queries.map((query) => found(a.client, query, args)));
        expect(after.map(idsOf)).toEqual(before.map(idsOf));
        expect(after.map((rows) => rows.map((row) => row.matched))).toEqual(before.map((rows) => rows.map((row) => row.matched)));
        for (const rows of after) expectOnlyOwn(rows);
        expect(before[0].length).toBeGreaterThan(0);
        // B, meanwhile, does see them: the flood is real.
        expect((await found(b.client, "kumquat")).length).toBeGreaterThan(50);
      } finally {
        await deleteItems(flood);
      }
    });

    it("refuses an argument that names a user or an item: there is no such parameter", async () => {
      for (const extra of [{ p_user_id: b.id }, { user_id: b.id }, { p_item_id: bIds.note }, { p_owner: b.id }]) {
        const { rows, error } = await search(a.client, "kumquat", extra);
        expect(error?.code, JSON.stringify(Object.keys(extra))).toBe("PGRST202");
        expect(rows).toEqual([]);
      }
    });

    it("finds nothing of B's through B's own embedding model", async () => {
      const rows = await found(a.client, "car", { p_embedding: fakeEmbedding("car"), p_embedding_model: BOBS_MODEL, p_min_similarity: 0 });
      expect(rows).toEqual([]);
      // B does have a vector there, and finds it.
      expect(idsOf(await found(b.client, "car", { p_embedding: fakeEmbedding("car"), p_embedding_model: BOBS_MODEL, p_min_similarity: 0 }))).toContain(bIds.note);
    });

    it.each([0, -1, 2, 0.5, null, 1e308, -1e308])("stays inside A's rows with a similarity floor of %s", async (floor) => {
      const rows = await found(a.client, "kumquat", { ...car(), p_min_similarity: floor });
      expectOnlyOwn(rows);
      expect(idsOf(rows)).toContain(aIds.note);
      // The floor is clamped to 0..1: below 0 is 0, which still asks for a
      // vector that points the same way, and above 1 is 1.
      if (floor !== null && floor > 0) expect(idsOf(rows)).not.toContain(aIds.far);
    });

    it.each([-1, 0, 1, 51, 52, 1_000_000_000, null])("stays inside A's rows, and inside 51 of them, with a limit of %s", async (limit) => {
      const rows = await found(a.client, "words example com", { p_limit: limit });
      expectOnlyOwn(rows);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(51);
      if (limit !== null && limit <= 1) expect(rows).toHaveLength(1);
    });

    it("never returns more than 51 rows, however many match", async () => {
      const many = await seedForBoth(a, Array.from({ length: 60 }, (_unused, n) => ({ note: `persimmon ${n}` })));
      try {
        expect(await found(a.client, "persimmon", { p_limit: 1_000_000 })).toHaveLength(51);
        expect(await found(a.client, "persimmon", { p_limit: 10 })).toHaveLength(10);
      } finally {
        await deleteItems(many);
      }
    });

    it("says why a row matched from the caller's own content, never from B's", async () => {
      // B's copy carries the word in its title; A's has it in the note only.
      const mine = await seedForBoth(a, [{ note: "dragonfruit smoothie", url: "https://example.org/drinks", content: { title: "A drink", summary: "Something cold" } }]);
      const theirs = await seedForBoth(b, [{ note: "nothing", url: "https://example.org/dragonfruit", content: { title: "Dragonfruit", summary: "dragonfruit", text: "dragonfruit" } }]);
      try {
        const rows = await found(a.client, "dragonfruit");
        expect(idsOf(rows)).toEqual(mine);
        expect(rows[0].matched).toEqual(["note"]);
        expect(rows[0].ai_title).toBe("A drink");
      } finally {
        await deleteItems([...mine, ...theirs]);
      }
    });
  });

  describe("hostile query text", () => {
    const HOSTILE = [
      "'",
      "''",
      "\\",
      "\\'",
      "o'brien",
      "o\\'brien",
      '"kumquat"',
      "kumquat & narwhal",
      "kumquat | narwhal",
      "!kumquat",
      "(kumquat)",
      "kumquat:*",
      "kumquat:*A",
      "kumquat <-> recipe",
      "'kumquat':*",
      "%",
      "_",
      "%kumquat%",
      "'; drop table public.items; --",
      "' or '1'='1",
      "kumquat') or user_id <> auth.uid() --",
      "$$ select 1 $$",
      "{{kumquat}}",
      "\\x00",
      "\n\t\r",
      "🙂 kumquat 🙂",
      "kumquat ශ්‍රී 日本語 кумкват",
      "<script>alert(1)</script>",
      "a".repeat(10_000),
      "kumquat ".repeat(1250),
      "'".repeat(400),
      "\\".repeat(400),
      ":*".repeat(200),
      "https://example.com/blog/pricing-guide?ref=wombat",
      "a@b.example",
      "1e309",
      "-",
    ];

    it.each(HOSTILE.map((text) => [text.length > 40 ? `${text.slice(0, 40)}… (${text.length})` : text, text]))("%s is plain text: no error, and only the caller's rows", async (_name, text) => {
      const { rows, error } = await search(a.client, text, { ...car(), p_min_similarity: 0.35 });
      expect(error).toBeNull();
      expectOnlyOwn(rows);
    });

    it("treats operators as words: they neither narrow nor widen", async () => {
      // "!kumquat" would exclude the note if "!" were an operator.
      expect(idsOf(await found(a.client, "!kumquat"))).toEqual([aIds.note]);
      // "kumquat & qqqnomatchqqq" would find nothing if "&" were one.
      expect(idsOf(await found(a.client, "kumquat & qqqnomatchqqq"))).toEqual([aIds.note]);
    });

    it("holds for 300 generated strings", async () => {
      const alphabet = ["'", '"', "\\", "&", "|", "!", "(", ")", ":", "*", "<", "-", ">", "%", "_", ";", " ", "\n", "kumquat", "car", "a", "ශ්‍රී", "🙂", "$", "{", "}", ",", ".", "/", "@", "0", "--"];
      // A fixed sequence, so a failure can be run again.
      let seed = 20261205;
      const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
      const texts = Array.from({ length: 300 }, () => Array.from({ length: 1 + (next() % 24) }, () => alphabet[next() % alphabet.length]).join(""));
      for (let from = 0; from < texts.length; from += 20) {
        const results = await Promise.all(texts.slice(from, from + 20).map((text) => search(a.client, text, car())));
        for (const [n, { rows, error }] of results.entries()) {
          expect(error, `string ${from + n}`).toBeNull();
          expectOnlyOwn(rows);
        }
      }
    });

    it("cuts a long query at 200 characters instead of failing", async () => {
      expect(idsOf(await found(a.client, `${"zq ".repeat(60)} kumquat`))).toEqual([aIds.note]);
      // Past the cut, the word is not part of the search.
      expect(await found(a.client, `${"zq ".repeat(67)} kumquat`)).toEqual([]);
    });

    // The other takes no text: the app makes its numbers.
    if (name === "search_items") {
      it("is refused by the database API, before the function runs, when it is not text the database can hold", async () => {
        // The app refuses these itself (see the handler tests). Sent straight to
        // the database API they are an error, with no rows.
        for (const text of ["kumquat\u0000", "kumquat\ud800"]) {
          const { rows, error } = await search(a.client, text);
          expect(error).not.toBeNull();
          expect(rows).toEqual([]);
        }
        expect((await search(a.client, null)).rows).toEqual([]);
        expect((await search(a.client, 12345)).error).toBeNull();
      });
    }
  });

  describe("who may call the functions", () => {
    it("refuses a signed-out visitor both functions", async () => {
      const searched = await search(anon, "kumquat");
      expect(searched.error?.code).toBe("42501");
      expect(searched.rows).toEqual([]);
      const counted = await anon.rpc("record_search_embedding", { p_tokens: 1 });
      expect(counted.error?.code).toBe("42501");
    });

    it("refuses the service key both functions: search is never run with it", async () => {
      const searched = await search(admin, "kumquat");
      expect(searched.error?.code).toBe("42501");
      expect(searched.rows).toEqual([]);
      const counted = await admin.rpc("record_search_embedding", { p_tokens: 1 });
      expect(counted.error?.code).toBe("42501");
    });
  });
});

describe("record_search_embedding", () => {
  it("adds one search and the tokens to the caller's own row, and to nobody else's", async () => {
    const mine = await searchUsage(a);
    const theirs = await searchUsage(b);
    const { error } = await a.client.rpc("record_search_embedding", { p_tokens: 7 });
    expect(error).toBeNull();
    expect(await searchUsage(a)).toEqual({ ...mine, searches: mine.searches + 1, tokens: mine.tokens + 7 });
    expect(await searchUsage(b)).toEqual(theirs);

    // And B's call lands on B's row: the check above cannot pass because the function does nothing.
    await b.client.rpc("record_search_embedding", { p_tokens: 3 });
    expect(await searchUsage(b)).toEqual({ ...theirs, searches: theirs.searches + 1, tokens: theirs.tokens + 3 });
    expect(await searchUsage(a)).toEqual({ ...mine, searches: mine.searches + 1, tokens: mine.tokens + 7 });
  });

  it.each([
    [-5, 0],
    [-2147483648, 0],
    [0, 0],
    [null, 0],
    [1000, 1000],
  ])("counts %s tokens as %s: it only adds, and at most 1,000 a call", async (tokens, added) => {
    const before = await searchUsage(a);
    const { error } = await a.client.rpc("record_search_embedding", { p_tokens: tokens });
    expect(error).toBeNull();
    expect(await searchUsage(a)).toEqual({ ...before, searches: before.searches + 1, tokens: before.tokens + added });
  });

  // USE-100 (threat 204): it was clamped to 10,000 a call; now more than
  // 1,000 is refused and adds nothing, so the whole app's ceiling cannot be
  // reached through it. tests/db/app-ceiling.test.ts has the daily bound.
  it.each([1001, 10000, 2147483647])("refuses %s tokens, adding nothing", async (tokens) => {
    const before = await searchUsage(a);
    const { error } = await a.client.rpc("record_search_embedding", { p_tokens: tokens });
    expect(error).not.toBeNull();
    expect(await searchUsage(a)).toEqual(before);
  });

  it("has no way to name another user", async () => {
    const theirs = await searchUsage(b);
    for (const args of [{ p_tokens: 1, p_user_id: b.id }, { p_tokens: 1, user_id: b.id }, { p_user_id: b.id }]) {
      const { error } = await a.client.rpc("record_search_embedding", args);
      expect(error?.code).toBe("PGRST202");
    }
    expect(await searchUsage(b)).toEqual(theirs);
  });

  it("is the only way a user can change their counters: they cannot write the table, to lower them or at all", async () => {
    const before = await searchUsage(a);
    expect(before.searches).toBeGreaterThan(0);
    const lowered = await a.client.from("usage").update({ search_embeddings: 0, embedding_tokens: 0 }).eq("user_id", a.id).select();
    expect(lowered.data ?? []).toEqual([]);
    const removed = await a.client.from("usage").delete().eq("user_id", a.id).select();
    expect(removed.data ?? []).toEqual([]);
    const added = await a.client.from("usage").insert({ user_id: a.id, day: "2020-01-01", search_embeddings: 5 }).select();
    expect(added.data ?? []).toEqual([]);
    expect(await searchUsage(a)).toEqual(before);
  });

  it("lets a user read their own counter and not another's", async () => {
    const own = await a.client.from("usage").select("user_id, search_embeddings");
    expect(own.error).toBeNull();
    expect(own.data!.length).toBeGreaterThan(0);
    for (const row of own.data!) expect(row.user_id).toBe(a.id);
  });
});
