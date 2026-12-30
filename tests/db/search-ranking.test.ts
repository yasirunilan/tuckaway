import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { fakeEmbedding } from "@/lib/ai/fake";
import { closeMark, FILM_HOME, LOOSE_MEANING, PURCHASE_CAR_SATURDAY, RANKING_CASES, RANKING_FLOOR, RANKING_STRONG, type RankingCase } from "@/lib/search/ranking-cases";

import { createSearchUser, deleteItems, deleteSearchUser, found, search, seedItems, type Hit, type SearchUser, type Seed } from "./search-helpers";

// How search_sealed_items, by fingerprints (USE-138), orders
// keyword and meaning matches together (USE-42), through the user's own
// session, with the fake model's vectors. The fixture
// is in src/lib/search/ranking-cases.ts; its unit test pins the similarities
// these orders depend on. A is the caller; B owns copies, so every check that
// finds something of A's would find B's too if the rules failed.

const MODEL = "fake/embed-v2";
const idsOf = (rows: Hit[]) => rows.map((row) => row.id);
const meaningOf = (query: string) => ({ p_embedding: fakeEmbedding(query), p_embedding_model: MODEL, p_min_similarity: RANKING_FLOOR });
const ranked = (query: string) => ({ ...meaningOf(query), p_strong_similarity: RANKING_STRONG });

const NOW = Date.now();
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

/** A case, and the loose one, which has no order from before USE-42. */
type Case = Omit<RankingCase, "oldOrder">;
const WITH_LOOSE: readonly Case[] = [...RANKING_CASES, LOOSE_MEANING];

/** One user's copy of every fixture item, by case and name. */
type Library = Map<Case, Record<string, string>>;

async function seedFixture(user: SearchUser, cases: readonly Case[] = RANKING_CASES): Promise<Library> {
  const library: Library = new Map();
  for (const c of cases) {
    const ids = await seedItems(
      user,
      // Each a minute older than the one before, for the order of two that match as well.
      c.items.map((item, n) => ({ note: item.note, vector: { model: MODEL, values: fakeEmbedding(item.note) }, createdAt: minutesAgo(n) })),
    );
    library.set(c, Object.fromEntries(c.items.map((item, n) => [item.name, ids[n]])));
  }
  return library;
}

const named = (library: Library, c: Case, names: string[]) => names.map((name) => library.get(c)![name]);

const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });

let a: SearchUser;
let b: SearchUser;
let aLib: Library;

beforeAll(async () => {
  a = await createSearchUser("ranking-alice");
  b = await createSearchUser("ranking-bob");
  aLib = await seedFixture(a, WITH_LOOSE);
});

afterAll(async () => {
  await deleteSearchUser(a);
  await deleteSearchUser(b);
  await sql.end();
});

// The same nonsense words as the 1,000-item test in search-route.test.ts:
// none of them starts with a query term, so only the words put in on purpose match.
const WORDS = Array.from(
  { length: 600 },
  (_unused, n) =>
    ["ba", "co", "du", "fe", "gi", "ho", "ju", "ke", "li", "mo"][n % 10] + ["ran", "sel", "tov", "nix", "pur", "dag"][Math.floor(n / 10) % 6] + ["a", "e", "i", "o", "u", "y", "ar", "en", "is", "ot"][Math.floor(n / 60)],
);

const cosine = (x: number[], y: number[]) => x.reduce((sum, value, index) => sum + value * y[index], 0);

describe("search_sealed_items", () => {
  describe.each(RANKING_CASES.map((c) => [c.query, c] as const))("the order for %j", (_query, c) => {
    it("puts a strong meaning match above items holding some of the words", async () => {
      const rows = await found(a.client, c.query, ranked(c.query));
      expect(idsOf(rows)).toEqual(named(aLib, c, c.order));
      // Would the order before USE-42 still pass? It must not.
      expect(idsOf(rows)).not.toEqual(named(aLib, c, c.oldOrder));
      for (const row of rows) {
        const name = Object.entries(aLib.get(c)!).find(([, id]) => id === row.id)![0];
        expect(row.matched, name).toEqual(c.matched[name]);
      }
    });

    it("gives the same order with the five earlier arguments, where the strong mark is the floor + 0.15", async () => {
      const rows = await found(a.client, c.query, meaningOf(c.query));
      expect(idsOf(rows)).toEqual(named(aLib, c, c.order));
      expect(idsOf(await found(a.client, c.query, { ...meaningOf(c.query), p_strong_similarity: null }))).toEqual(named(aLib, c, c.order));
    });

    it("keeps the keyword order when there is no vector", async () => {
      const rows = await found(a.client, c.query, { p_strong_similarity: RANKING_STRONG });
      expect(idsOf(rows)).toEqual(named(aLib, c, c.keywordOrder));
      expect(idsOf(await found(a.client, c.query))).toEqual(named(aLib, c, c.keywordOrder));
    });
  });

  describe("the strong mark", () => {
    it("moves a meaning match against keyword matches as it is raised and lowered", async () => {
      const c = PURCHASE_CAR_SATURDAY;
      const ids = aLib.get(c)!;
      // At 0.90, STRONG (0.816) counts for 0.86: less than at 0.45, but still
      // above the items holding one word in three.
      const high = idsOf(await found(a.client, c.query, { ...meaningOf(c.query), p_strong_similarity: 0.9 }));
      expect(high.slice(0, 2)).toEqual([ids.full, ids.strong]);
      // At 1, FILM_HOME's target (0.5) counts for 0.29, under the item
      // holding one word in two.
      const film = aLib.get(FILM_HOME)!;
      expect(idsOf(await found(a.client, FILM_HOME.query, { ...meaningOf(FILM_HOME.query), p_strong_similarity: 1 }))).toEqual([film.weak, film.target]);
    });

    it("reads NaN and null as the floor + 0.15, not as a mark of 1", async () => {
      const c = PURCHASE_CAR_SATURDAY;
      const ids = aLib.get(c)!;
      // At a floor of 0.2, a mark of 0.35 lifts BOTH-WEAK (0.333, one word in
      // three) to 1.22, past STRONG's 1. A mark of 1 would leave it at 0.5.
      for (const strong of ["NaN", null]) {
        const rows = await found(a.client, c.query, { ...meaningOf(c.query), p_min_similarity: 0.2, p_strong_similarity: strong });
        expect(idsOf(rows).slice(0, 3), `strong ${strong}`).toEqual([ids.full, ids.bothWeak, ids.strong]);
      }
      // An explicit mark well above it keeps BOTH-WEAK under STRONG: the check can fail.
      const marked = await found(a.client, c.query, { ...meaningOf(c.query), p_min_similarity: 0.2, p_strong_similarity: 0.6 });
      expect(idsOf(marked).slice(0, 3)).toEqual([ids.full, ids.strong, ids.bothWeak]);
    });

    it("on a tie, puts the item holding every word above a strong meaning-only match", async () => {
      const c = PURCHASE_CAR_SATURDAY;
      const t = await createSearchUser("ranking-tie");
      try {
        // EVERY holds all three words and has no vector (say its embed failed):
        // a score of 1. STRONG is a meaning-only match at 0.816, past the mark:
        // a score of 1 too. The words typed being there win the tie (threat 190).
        const [every, strong] = await seedItems(t, [
          { note: "purchase car saturday" },
          { note: "buy automobile", vector: { model: MODEL, values: fakeEmbedding("buy automobile") } },
        ]);
        expect(idsOf(await found(t.client, c.query, ranked(c.query)))).toEqual([every, strong]);
      } finally {
        await deleteSearchUser(t);
      }
    });

    it.each([
      ["NaN", "NaN"],
      ["Infinity", "Infinity"],
      ["-Infinity", "-Infinity"],
      ["-1", -1],
      ["2", 2],
      ["0", 0],
      ["1e308", 1e308],
      ["under the floor", RANKING_FLOOR - 0.1],
      ["equal to the floor", RANKING_FLOOR],
    ])("never raises and stays inside the caller's rows with %s", async (_what, strong) => {
      // With a floor of 0 every one of A's items with a vector is a meaning match.
      const own = new Set([...aLib.values()].flatMap((ids) => Object.values(ids)));
      for (const floor of [RANKING_FLOOR, 1, 0, null, "NaN"]) {
        const { rows, error } = await search(a.client, PURCHASE_CAR_SATURDAY.query, { ...meaningOf(PURCHASE_CAR_SATURDAY.query), p_min_similarity: floor, p_strong_similarity: strong });
        expect(error, `floor ${floor}`).toBeNull();
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.length).toBeLessThanOrEqual(51);
        for (const row of rows) expect(own.has(row.id), "a row that is not the caller's").toBe(true);
        // The item holding every word is first whatever the mark.
        expect(rows[0].id).toBe(aLib.get(PURCHASE_CAR_SATURDAY)!.full);
      }
    });

    it("scales over a span that is never 0, even with a floor of 1 and a meaning match at exactly 1", async () => {
      // A vector pointing exactly the query's way: distance 0, so it is on the
      // meaning list even at a floor of 1, where the strong mark can only be 1 too.
      const axis = Array.from({ length: 64 }, (_unused, n) => (n === 0 ? 1 : 0));
      const exact = await seedItems(a, [{ note: "qqqexactqqq", vector: { model: MODEL, values: axis } }]);
      try {
        for (const strong of [null, "NaN", 1, 0, -1, 2, "Infinity"]) {
          const { rows, error } = await search(a.client, "zzznothingzzz", { p_embedding: axis, p_embedding_model: MODEL, p_min_similarity: 1, p_strong_similarity: strong });
          expect(error, `strong ${strong}`).toBeNull();
          expect(idsOf(rows), `strong ${strong}`).toEqual(exact);
          expect(rows[0].matched).toEqual(["meaning"]);
        }
      } finally {
        await deleteItems(exact);
      }
    });

    it("is not a way to name a user: there is no other new argument", async () => {
      const { rows, error } = await search(a.client, "car", { p_strong_similarity: 0.45, p_user_id: b.id });
      expect(error?.code).toBe("PGRST202");
      expect(rows).toEqual([]);
    });
  });

  // USE-92: under the close mark, halfway between the floor and the strong
  // mark, a row found by meaning alone says that it is loose. Its place stays.
  describe("a loose match", () => {
    const c = LOOSE_MEANING;
    /** Each row's reasons by its name, in the order the rows came. */
    const reasonsOf = (rows: Hit[]) => {
      const names = new Map(Object.entries(aLib.get(c)!).map(([name, id]) => [id, name]));
      return rows.map((row) => [names.get(row.id), row.matched]);
    };

    it("is found by meaning alone and under the close mark, and keeps its place", async () => {
      const rows = await found(a.client, c.query, ranked(c.query));
      expect(reasonsOf(rows)).toEqual(c.order.map((name) => [name, c.matched[name]]));
      // As far in meaning, and holding a word: that row says where it was found.
      expect(c.items.find((item) => item.name === "word")!.similarity).toBe(c.items.find((item) => item.name === "loose")!.similarity);
      // With no vector there is no meaning, and nothing is loose.
      expect(reasonsOf(await found(a.client, c.query, { p_strong_similarity: RANKING_STRONG }))).toEqual([["word", ["note"]]]);
    });

    it("follows the call's own two numbers", async () => {
      const looseAt = async (floor: number, strong: number | null) =>
        reasonsOf(await found(a.client, c.query, { ...meaningOf(c.query), p_min_similarity: floor, p_strong_similarity: strong }))
          .filter(([, matched]) => matched!.includes("loose"))
          .map(([name]) => name);
      // The close mark at 0.375, given or by the floor + 0.15; at 0.45; at 0.52; and at 0.305, under every row.
      expect(await looseAt(0.3, 0.45)).toEqual(["loose"]);
      expect(await looseAt(0.3, null)).toEqual(["loose"]);
      expect(await looseAt(0.3, 0.6)).toEqual(["close", "loose"]);
      expect(await looseAt(0.3, 0.74)).toEqual(["strong", "close", "loose"]);
      expect(await looseAt(0.3, 0)).toEqual([]);
      // A lower floor lets the last row in: at a floor of 0.2 and a strong mark of 0.35 the close mark is 0.275.
      expect(await looseAt(0.2, 0.35)).toEqual(["under"]);
    });

    it("still ranks above an item holding one of three words, when it is nearer than that counts", async () => {
      // A model of its own, so that only these two are compared: 0.37 in meaning is 0.47 of the way to the strong mark, and one word of three is 0.33.
      const model = "fake/loose-v1";
      const ids = await seedItems(a, [{ note: "kettle fjord", vector: { model, values: [0.37, Math.sqrt(1 - 0.37 ** 2), 0] } }, { note: "qqqtwo walrus" }]);
      try {
        const rows = await found(a.client, "qqqone qqqtwo qqqthree", { p_embedding: [1, 0, 0], p_embedding_model: model, p_min_similarity: RANKING_FLOOR, p_strong_similarity: RANKING_STRONG });
        expect(idsOf(rows)).toEqual(ids);
        expect(rows.map((row) => row.matched)).toEqual([["meaning", "loose"], ["note"]]);
      } finally {
        await deleteItems(ids);
      }
    });

    it("is what the upgrade note's check finds", async () => {
      const lines = readFileSync(fileURLToPath(new URL("../../docs/UPGRADE_NOTES.md", import.meta.url)), "utf8").split("\n").map((line) => line.trim());
      const [query, ...more] = lines.filter((line) => line.startsWith("select count(*) from pg_proc where proname = 'search_sealed_items' and prosrc like '%then ''loose''"));
      expect(more).toEqual([]);
      const rows = await sql.begin("read only", (tx) => tx.unsafe(query));
      expect(rows.map((row) => Number(row.count))).toEqual([1]);
    });

    it("is only ever a row found by meaning alone, whatever numbers the call passes, and nothing raises", async () => {
      const own = new Map([...aLib.entries()].flatMap(([of, ids]) => of.items.map((item) => [ids[item.name], { ...item, similarity: cosine(fakeEmbedding(c.query), fakeEmbedding(item.note)) }])));
      const HOSTILE = [null, "NaN", "Infinity", "-Infinity", -1, 0, 2, RANKING_FLOOR, RANKING_FLOOR - 0.1];
      // What the function makes of each: null and NaN are a floor of 1, or a strong mark of the floor + 0.15.
      const read = (value: string | number | null, or: number, low: number) => (value === null || value === "NaN" ? or : Math.min(Math.max(Number(value), low), 1));
      const seen = { loose: 0, close: 0, byWord: 0 };
      for (const floor of HOSTILE) {
        for (const strong of HOSTILE) {
          const what = `floor ${floor}, strong ${strong}`;
          const { rows, error } = await search(a.client, c.query, { ...meaningOf(c.query), p_min_similarity: floor, p_strong_similarity: strong });
          expect(error, what).toBeNull();
          expect(rows.length, what).toBeLessThanOrEqual(51);
          // The item holding a word is there whatever the numbers.
          expect(idsOf(rows), what).toContain(aLib.get(c)!.word);
          const from = read(floor, 1, 0);
          const close = closeMark(from, read(strong, Math.min(from + 0.15, 1), Math.min(from + 0.01, 1)));
          for (const row of rows) {
            const item = own.get(row.id);
            if (!item) throw new Error(`${what}: a row that is not the caller's`);
            const byMeaningAlone = row.matched.includes("meaning") && row.id !== aLib.get(c)!.word;
            // The stored vectors are rounded, so a similarity on the mark itself could fall either way.
            if (Math.abs(item.similarity - close) < 1e-5) continue;
            expect(row.matched.includes("loose"), `${what}: ${item.name}`).toBe(byMeaningAlone && item.similarity < close);
            seen[!byMeaningAlone ? "byWord" : item.similarity < close ? "loose" : "close"]++;
          }
        }
      }
      // Each kind was there to be told apart.
      expect(Math.min(seen.loose, seen.close, seen.byWord)).toBeGreaterThan(20);
    });
  });

  describe("another account cannot move the caller's order", () => {
    const snapshot = async (user: SearchUser) =>
      Promise.all(WITH_LOOSE.map(async (c) => (await found(user.client, c.query, ranked(c.query))).map((row) => ({ id: row.id, matched: row.matched }))));

    it("gives A the same rows, order and reasons before and after B holds copies, the query's own vectors, 200 items with every word and 200 as close as the query itself", async () => {
      const before = await snapshot(a);
      const bLib = await seedFixture(b, WITH_LOOSE);
      const flood = await seedItems(b, [
        ...WITH_LOOSE.flatMap((c) => Array.from({ length: 3 }, () => ({ note: c.query, vector: { model: MODEL, values: fakeEmbedding(c.query) } }))),
        ...Array.from({ length: 200 }, (_unused, n) => ({ note: `film home ${n}`, vector: { model: MODEL, values: fakeEmbedding("film home") } })),
        // Close to the loose case's query, and holding none of its words.
        ...Array.from({ length: 200 }, (_unused, n) => ({ note: `kettle ${n}`, vector: { model: MODEL, values: fakeEmbedding(LOOSE_MEANING.query) } })),
      ]);
      try {
        const after = await snapshot(a);
        expect(after).toEqual(before);
        expect(before.every((rows) => rows.length > 0)).toBe(true);
        // A's loose row is among them, and stays loose beside B's nearer ones.
        expect(after.at(-1)!.map((row) => row.matched)).toEqual(LOOSE_MEANING.order.map((name) => LOOSE_MEANING.matched[name]));
        const theirs = new Set([...flood, ...[...bLib.values()].flatMap((ids) => Object.values(ids))]);
        for (const rows of after) {
          for (const row of rows) expect(theirs.has(row.id), "a row of B's").toBe(false);
          expect(JSON.stringify(rows)).not.toContain(b.id);
        }
        // B does see its own: the copies and the flood are real.
        const bRows = await found(b.client, FILM_HOME.query, ranked(FILM_HOME.query));
        expect(bRows).toHaveLength(51);
        for (const row of bRows) expect(theirs.has(row.id)).toBe(true);
        // B's extreme marks are B's own call: A's order is unchanged after them.
        for (const strong of [-1, 2, "NaN", 1e308]) {
          for (const c of [FILM_HOME, LOOSE_MEANING]) await found(b.client, c.query, { ...meaningOf(c.query), p_strong_similarity: strong });
        }
        expect(await snapshot(a)).toEqual(before);
      } finally {
        await deleteItems([...flood, ...[...bLib.values()].flatMap((ids) => Object.values(ids))]);
      }
    });
  });

  describe("the words' own order", () => {
    let t: SearchUser;
    beforeAll(async () => {
      t = await createSearchUser("ranking-words");
    });
    afterAll(() => deleteSearchUser(t));

    // A vector pointing exactly the query's way, and one near it.
    const axis = Array.from({ length: 64 }, (_unused, n) => (n === 0 ? 1 : 0));
    const near = axis.map((value, n) => (n === 1 ? 0.5 : value));
    const byAxis = { p_embedding: axis, p_embedding_model: MODEL, p_min_similarity: RANKING_FLOOR, p_strong_similarity: 1 };

    /** The order of these items for `query`, as their places in the list. The first is the newest. */
    async function orderOf(query: string, seeds: Seed[], args: Record<string, unknown> = {}): Promise<number[]> {
      const ids = await seedItems(t, seeds.map((seed, n) => ({ ...seed, createdAt: minutesAgo(n) })));
      try {
        return idsOf(await found(t.client, query, args)).map((id) => ids.indexOf(id));
      } finally {
        await deleteItems(ids);
      }
    }

    it("weighs a word by its field: the title and the note alike, then the description, the text, and the link", async () => {
      const url = "https://example.org/quince";
      const plain = { note: "plain" };
      // The newest first, so a weight that is lost leaves the wrong one ahead.
      const seeds: Seed[] = [
        { url },
        { ...plain, content: { text: "quince" } },
        { url, content: { text: "quince" } },
        { ...plain, content: { summary: "quince" } },
        { url, content: { summary: "quince" } },
        { note: "quince" },
        { ...plain, content: { title: "quince" } },
        { note: "quince" },
      ];
      expect(await orderOf("quince", seeds)).toEqual([5, 6, 7, 4, 3, 2, 1, 0]);
    });

    it("puts an item holding more of the words first, past 100 that hold one in a better place", async () => {
      const one = Array.from({ length: 100 }, (): Seed => ({ note: "quince" }));
      expect((await orderOf("quince medlar", [...one, { url: "https://example.org/quince/medlar" }]))[0]).toBe(100);
    });

    it("puts the best place first, past 100 newer items in a worse one", async () => {
      const links = Array.from({ length: 100 }, (): Seed => ({ url: "https://example.org/quince" }));
      expect((await orderOf("quince", [...links, { note: "quince" }]))[0]).toBe(100);
    });

    it("counts the words of the best 100 items and of no more", async () => {
      // The 100th and the 101st both mean the query exactly. The 101st's word
      // is not counted, so its score is that of an item holding the word alone,
      // and the words break the tie.
      const seeds = Array.from({ length: 101 }, (_unused, n): Seed => ({ note: "persimmon", ...(n >= 99 ? { vector: { model: MODEL, values: axis } } : {}) }));
      const order = await orderOf("persimmon", seeds, byAxis);
      expect(order).toHaveLength(51);
      expect(order[0]).toBe(99);
      expect(order).not.toContain(100);
    });

    it("takes the 50 items nearest in meaning and no more", async () => {
      const seeds = Array.from({ length: 60 }, (_unused, n): Seed => ({ note: "damson", vector: { model: MODEL, values: n < 55 ? near : axis } }));
      const order = await orderOf("zzznothingzzz", seeds, byAxis);
      expect(order).toHaveLength(50);
      expect(order.slice(0, 5)).toEqual([55, 56, 57, 58, 59]);
    });
  });

  describe("the order holds in a library of about 400 items", () => {
    let seed = 4242;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const words = (count: number) => Array.from({ length: count }, () => WORDS[next() % WORDS.length]).join(" ");

    /** A note that is under the floor for every fixture query, so only its words can match. */
    function quiet(prefix: string): string {
      for (;;) {
        const note = `${prefix}${words(6)}`.trim();
        const vector = fakeEmbedding(note);
        if (RANKING_CASES.every((c) => cosine(vector, fakeEmbedding(c.query)) < RANKING_FLOOR)) return note;
      }
    }

    let big: SearchUser;
    let copy: SearchUser;
    let bigLib: Library;
    let distractors: Map<RankingCase, Set<string>>;

    beforeAll(async () => {
      big = await createSearchUser("ranking-scale-alice");
      copy = await createSearchUser("ranking-scale-bob");
      bigLib = await seedFixture(big);
      await seedFixture(copy);
      distractors = new Map();
      const extra: Seed[] = [];
      const ofCase: (RankingCase | null)[] = [];
      for (const [c, word] of [
        [FILM_HOME, "home"],
        [PURCHASE_CAR_SATURDAY, "saturday"],
      ] as const) {
        for (let n = 0; n < 150; n++) {
          const note = quiet(`${word} `);
          expect(cosine(fakeEmbedding(note), fakeEmbedding(c.query))).toBeLessThan(RANKING_FLOOR);
          // Older than the fixture, so that its items are among the 100 whose words count.
          extra.push({ note, vector: { model: MODEL, values: fakeEmbedding(note) }, createdAt: minutesAgo(1_000) });
          ofCase.push(c);
        }
      }
      // Fillers that hold no query word, with vectors.
      for (let n = 0; n < 93; n++) {
        const note = quiet("");
        extra.push({ note, vector: { model: MODEL, values: fakeEmbedding(note) } });
        ofCase.push(null);
      }
      const ids = await seedItems(big, extra);
      await seedItems(copy, extra);
      for (const c of RANKING_CASES) distractors.set(c, new Set(ids.filter((_id, n) => ofCase[n] === c)));
      expect(ids.length + RANKING_CASES.reduce((sum, c) => sum + c.items.length, 0)).toBe(400);
    }, 120_000);

    afterAll(async () => {
      await deleteSearchUser(big);
      await deleteSearchUser(copy);
    });

    it("puts the meaning target first above 150 items sharing one word, for 'film home'", async () => {
      const c = FILM_HOME;
      const rows = await found(big.client, c.query, ranked(c.query));
      expect(rows).toHaveLength(51);
      expect(rows[0].id).toBe(bigLib.get(c)!.target);
      expect(rows[0].matched).toEqual(["meaning"]);
      const weak = new Set([...distractors.get(c)!, bigLib.get(c)!.weak]);
      for (const row of rows.slice(1)) {
        expect(weak.has(row.id), "rows 2 to 51 are items holding 'home'").toBe(true);
        expect(row.matched).toEqual(["note"]);
      }
    });

    it("keeps the fixture's order above 150 items sharing one word, for 'purchase car saturday'", async () => {
      const c = PURCHASE_CAR_SATURDAY;
      const ids = bigLib.get(c)!;
      const rows = await found(big.client, c.query, ranked(c.query));
      expect(rows).toHaveLength(51);
      expect(idsOf(rows).slice(0, 3)).toEqual([ids.full, ids.strong, ids.bothWeak]);
      const weak = new Set([...distractors.get(c)!, ids.weak]);
      for (const row of rows.slice(3)) {
        expect(weak.has(row.id), "rows 4 to 51 are items holding 'saturday'").toBe(true);
        expect(row.matched).toEqual(["note"]);
      }
    });

    it("answers the account holding the copies from its own items only", async () => {
      const mine = new Set(idsOf(await found(big.client, FILM_HOME.query, ranked(FILM_HOME.query))));
      const theirs = await found(copy.client, FILM_HOME.query, ranked(FILM_HOME.query));
      expect(theirs).toHaveLength(51);
      for (const row of theirs) expect(mine.has(row.id)).toBe(false);
    });
  });
});
