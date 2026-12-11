import { createHash, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { openAccountKey, type AccountKey } from "@/lib/crypto";
import { DEFAULT_SEARCH_SETTINGS } from "@/lib/search/config";
import { headWords, ownWords, queryWords, textWords, type QueryWords } from "@/lib/search/fingerprints";
import { SearchBackendError, searchItems, type Meaning } from "@/lib/search/search";
import { queryTerms, TOKENIZER_VERSION } from "@/lib/search/words";

import { madeUpContentKey } from "../../scripts/content-key.mjs";
import { withMainKey } from "../content-key-env";
import { corpusItems, corpusQueries } from "../fixtures/search-corpus";
import { sealContent, sealTags, wrapAccountKey, type TestAccountKey } from "../sealed";
import { anon } from "./helpers";
import { createSearchUser, deleteSearchUser, type SearchUser } from "./search-helpers";

// Word search on fingerprints (USE-138, decision 129, threats 65 and 223):
// search_sealed_items, and the app's search as USE-137 will switch it on.
// Every item is planted as the database owner, sealed, as USE-137 will store
// it, with the fingerprints the app makes. A and B each hold the same 40
// made-up items under their own key; C holds one item whose fields share no
// word. Nothing is queued.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

type Account = SearchUser & { key: TestAccountKey; app: AccountKey };
type Content = { kind: "link" | "image" | "note"; url?: string; note?: string; title: string; summary: string; tags: readonly string[]; text: string };

let a: Account;
let b: Account;
let c: Account;
/** The items of A and of B, by their key in the corpus, and C's one item. */
let ofA: Map<string, string>;
let ofB: Map<string, string>;
let menagerie: string;

/** A signed-in account with a key of its own, the same on every run, so its fingerprints are too. */
async function account(name: string): Promise<Account> {
  const user = await createSearchUser(`fingerprints-${name}`);
  const key = { userId: user.id, key: createHash("sha256").update(`a made-up key for ${name}`).digest() };
  await plantKey(user.id, wrapAccountKey(key));
  return { ...user, key, app: openAccountKey(user.id, wrapAccountKey(key)) };
}

/** A key row, written as the database owner: no role may write one directly. */
async function plantKey(userId: string, row: { kekId: string; wrapped: Buffer }) {
  await sql`insert into public.account_keys (user_id, kek_id, wrapped) values (${userId}, ${row.kekId}, ${row.wrapped})
            on conflict (user_id) do update set kek_id = excluded.kek_id, wrapped = excluded.wrapped`;
}

/** One item of `owner`'s, every field sealed and its words as fingerprints. Saved "don't analyze", so no job is queued. */
async function plant(owner: Account, content: Content): Promise<string> {
  const id = randomUUID();
  const sealed = (field: string, value: string | undefined) => (value === undefined ? null : sealContent(owner.key, field, id, value));
  const own = ownWords(owner.app, { note: content.note ?? null, sourceUrl: content.url ?? null, finalUrl: null });
  await sql`
    insert into public.items (id, user_id, kind, file_path, skip_ai, source_url_sealed, user_note_sealed, own_words, words_version)
    values (${id}, ${owner.id}, ${content.kind}, ${content.kind === "image" ? `${owner.id}/${id}.png` : null}, true,
            ${sealed("items.source_url", content.url)}, ${sealed("items.user_note", content.note)}, ${own}::int4[], ${TOKENIZER_VERSION})`;
  await sql`
    insert into public.item_content (item_id, user_id, title_sealed, summary_sealed, tags_sealed, extracted_text_sealed, head_words, text_words, words_version)
    values (${id}, ${owner.id}, ${sealed("item_content.title", content.title)}, ${sealed("item_content.summary", content.summary)},
            ${sealTags(owner.key, "item_content.tags", id, content.tags)}, ${content.text ? sealed("item_content.extracted_text", content.text) : null},
            ${headWords(owner.app, content)}::int4[], ${textWords(owner.app, content.text)}::int4[], ${TOKENIZER_VERSION})`;
  return id;
}

async function plantCorpus(owner: Account): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const item of corpusItems) ids.set(item.key, await plant(owner, item));
  return ids;
}

beforeAll(async () => {
  [a, b, c] = [await account("alice"), await account("bob"), await account("carol")];
  [ofA, ofB] = [await plantCorpus(a), await plantCorpus(b)];
  menagerie = await plant(c, {
    kind: "link",
    url: "https://example.com/ocelot",
    note: "pangolin",
    title: "Zephyr",
    summary: "A walrus.",
    tags: ["marmot"],
    text: "narwhal",
  });
});

afterAll(async () => {
  await Promise.all([a, b, c].map((user) => deleteSearchUser(user)));
  await sql.end();
});

const OFF: Meaning = { state: "off" };

/** The app's search, by fingerprints. */
async function search(user: Account, query: string, { client = user.client, meaning = OFF }: { client?: SearchUser["client"]; meaning?: Meaning } = {}) {
  const run = await searchItems(client, user.id, query, { meaning, today: new Date().toISOString().slice(0, 10), defer: () => {}, writeLine: () => {}, words: "fingerprints" });
  return run.page.items;
}

const VECTOR = [1, 0, 0];
const MODEL = "fake/three";
type Lists = { [Name in keyof QueryWords]: unknown };
const args = ({ title, about, text, note, link }: Lists) => ({ p_title: title, p_about: about, p_text: text, p_note: note, p_link: link });
const NO_VECTOR = { p_embedding: null, p_embedding_model: null, p_min_similarity: 1, p_strong_similarity: null, p_limit: 51 };

/** The database function, as `client`, with fingerprints from anywhere. */
const call = (client: SearchUser["client"], words: Lists) => client.rpc("search_sealed_items", { ...args(words), ...NO_VECTOR });
async function idsOf(client: SearchUser["client"], words: Lists): Promise<string[]> {
  const { data, error } = await call(client, words);
  expect(error).toBeNull();
  return (data as { id: string }[]).map((row) => row.id);
}

describe("the 40 items and 60 queries of the search study", () => {
  it("puts the right item first for all 60, for A and for B, each from their own items only", async () => {
    expect([corpusItems.length, corpusQueries.length]).toEqual([40, 60]);
    for (const [user, mine] of [
      [a, ofA],
      [b, ofB],
    ] as const) {
      const keys = new Map([...mine].map(([key, id]) => [id, key]));
      const wrong: string[] = [];
      for (const { q, want } of corpusQueries) {
        const found = await search(user, q);
        for (const item of found) expect(keys.has(item.id), `an item of another account, for ${q}`).toBe(true);
        const first = keys.get(found[0]?.id);
        if (!first || !want.includes(first)) wrong.push(`${q}: ${first ?? "nothing"}`);
      }
      expect(wrong).toEqual([]);
    }
  }, 60_000);
});

describe("another account", () => {
  it("has no fingerprint of the same items in common", async () => {
    const [{ shared, words }] = await sql`
      with numbers as (
        select i.user_id, w.number
          from public.items i
          join public.item_content ic on ic.item_id = i.id
          cross join lateral unnest(i.own_words || ic.head_words || ic.text_words) as w(number)
         where i.user_id in (${a.id}, ${b.id})
         group by 1, 2
      )
      select count(*) filter (where accounts > 1)::int as shared, count(*)::int as words
        from (select count(*) as accounts from numbers group by number) n`;
    expect(shared).toBe(0);
    expect(words).toBeGreaterThan(2_000);
  });

  it("gives nothing to A's search made with its fingerprints", async () => {
    for (const { q } of corpusQueries) expect(await idsOf(a.client, queryWords(b.app, q)), q).toEqual([]);
    // They are the right ones for B.
    expect(await idsOf(b.client, queryWords(b.app, "sourdough"))).toContain(ofB.get("sourdough"));
  });

  it("never appears in A's search, with A's fingerprints copied into its rows", async () => {
    const [mine, theirs] = [ofA.get("sourdough")!, ofB.get("banana")!];
    const [before] = await sql`select own_words, head_words, text_words from public.items i join public.item_content ic on ic.item_id = i.id where i.id = ${theirs}`;
    await sql`update public.items set own_words = (select own_words from public.items where id = ${mine}) where id = ${theirs}`;
    await sql`update public.item_content t set head_words = s.head_words, text_words = s.text_words from public.item_content s where s.item_id = ${mine} and t.item_id = ${theirs}`;
    await sql`insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding)
              values (${mine}, ${a.id}, ${MODEL}, 3, '[1,0,0]'), (${theirs}, ${b.id}, ${MODEL}, 3, '[1,0,0]')`;
    try {
      const words = queryWords(a.app, "sourdough");
      const found = await idsOf(a.client, words);
      expect(found).toContain(mine);
      expect(found).not.toContain(theirs);
      // The copies are real: B's own search with A's numbers finds them.
      expect(await idsOf(b.client, words)).toEqual([theirs]);

      // With row-level security out of the way: the function's own filters
      // keep A's search to A's rows, by words and by meaning.
      const asOwner = (userId: string, lists: QueryWords) =>
        sql.begin(async (tx) => {
          await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
          return tx<{ id: string; matched: string[] }[]>`
            select id, matched from public.search_sealed_items(${lists.title}::int4[], ${lists.about}::int4[], ${lists.text}::int4[], ${lists.note}::int4[],
              ${lists.link}::int4[], ${VECTOR}::float8[], ${MODEL}, 0.3, 0.45, 51)`;
        });
      const [{ seen }] = await sql`select count(distinct user_id)::int as seen from public.items where id in (${mine}, ${theirs})`;
      expect(seen).toBe(2);
      const none = queryWords(a.app, "");
      expect((await asOwner(a.id, words)).map((row) => row.id)).not.toContain(theirs);
      expect((await asOwner(a.id, words))[0]).toEqual({ id: mine, matched: ["title", "description", "link", "meaning"] });
      expect(await asOwner(a.id, none)).toEqual([{ id: mine, matched: ["meaning"] }]);
      expect(await asOwner(b.id, none)).toEqual([{ id: theirs, matched: ["meaning"] }]);
      expect((await asOwner(b.id, words)).map((row) => row.id)).toEqual([theirs]);
    } finally {
      await sql`delete from public.item_embeddings where item_id in (${mine}, ${theirs})`;
      await sql`update public.items set own_words = ${before.own_words}::int4[] where id = ${theirs}`;
      await sql`update public.item_content set head_words = ${before.head_words}::int4[], text_words = ${before.text_words}::int4[] where item_id = ${theirs}`;
    }
  });

  it("is not reached by a visitor, who can't call the function at all", async () => {
    expect((await call(anon, queryWords(a.app, "sourdough"))).error?.code).toBe("42501");
  });
});

describe("what a word finds", () => {
  const foundIn = async (query: string) => (await search(c, query)).find((item) => item.id === menagerie)?.match.in;

  it.each([
    ["title", "zephyr", "title"],
    ["summary", "walrus", "description"],
    ["tags", "marmot", "description"],
    ["page text", "narwhal", "text"],
    ["note", "pangolin", "note"],
    ["link", "ocelot", "link"],
  ])("a word of the %s finds the item, and the reason names its field", async (_where, word, field) => {
    expect(await foundIn(word)).toEqual([field]);
  });

  it.each(["zephyr", "walrus", "marmot", "pangolin", "ocelot"])("its first three letters find %s, and its first two don't", async (word) => {
    expect(await foundIn(word.slice(0, 3))).toEqual(await foundIn(word));
    expect(await foundIn(word.slice(0, 2))).toBeUndefined();
  });

  it("the beginning of a word that is only in the page's text doesn't find it", async () => {
    for (const beginning of ["nar", "narw", "narwha"]) expect(await foundIn(beginning), beginning).toBeUndefined();
  });

  it("opens what it found with the account's key", async () => {
    expect((await search(c, "walrus")).map((item) => item.title)).toEqual(["Zephyr"]);
  });
});

/** C's session, with each request it sends to the database recorded. */
async function recorded() {
  const token = (await c.client.auth.getSession()).data.session!.access_token;
  const sent: { path: string; text: string; body: unknown }[] = [];
  const client = createClient(local.url, local.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { authorization: `Bearer ${token}` },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const body = await request.clone().text();
        sent.push({ path: new URL(request.url).pathname.replace("/rest/v1/", ""), text: `${request.url} ${body}`, body: body ? JSON.parse(body) : null });
        return fetch(request);
      },
    },
  });
  return { client, sent };
}

const embed = vi.fn(async () => ({ embedding: VECTOR, dimensions: 3, model: MODEL, tokens: 1 }));
const ON: Meaning = { state: "on", embedder: { model: MODEL, embed }, settings: DEFAULT_SEARCH_SETTINGS, budget: FAR_CEILINGS };
beforeEach(() => embed.mockClear());

describe("what a search sends the database", () => {
  it("never holds the query or its stems: one read of the account's key first, one search call, and numbers", async () => {
    const query = "walruses, pangolins & ocelots";
    const { client, sent } = await recorded();
    expect(await search(c, query, { client, meaning: ON })).toHaveLength(1);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(sent[0].path).toBe("account_keys");
    expect(sent.filter(({ path }) => path === "account_keys")).toHaveLength(1);
    const searches = sent.filter(({ path }) => path.startsWith("rpc/search"));
    expect(searches.map(({ path }) => path)).toEqual(["rpc/search_sealed_items"]);
    const terms = queryTerms(query);
    expect(terms).toHaveLength(3);
    for (const { text } of sent) for (const word of ["walrus", "pangolin", "ocelot", query, ...terms]) expect(text.toLowerCase()).not.toContain(word);
    const body = searches[0].body as Record<string, unknown[]>;
    for (const list of ["p_title", "p_about", "p_text", "p_note", "p_link"]) {
      expect(body[list]).toHaveLength(3);
      for (const number of body[list]) expect(Number.isInteger(number)).toBe(true);
    }
  });
});

describe("the account's key", () => {
  const searchesOf = (sent: { path: string }[]) => sent.filter(({ path }) => path.startsWith("rpc/search"));

  it("when there is none: nothing is found, no model is asked, and none is made", async () => {
    await sql`delete from public.account_keys where user_id = ${c.id}`;
    try {
      const { client, sent } = await recorded();
      expect(await search(c, "walrus", { client, meaning: ON })).toEqual([]);
      expect(sent.map(({ path }) => path)).toEqual(["account_keys"]);
      expect(embed).not.toHaveBeenCalled();
      expect(await sql`select 1 from public.account_keys where user_id = ${c.id}`).toHaveLength(0);
    } finally {
      await plantKey(c.id, wrapAccountKey(c.key));
    }
  });

  it("when the main key is refused: the search fails before anything is asked", async () => {
    const { client, sent } = await recorded();
    await withMainKey({}, () => expect(search(c, "walrus", { client, meaning: ON })).rejects.toBeInstanceOf(SearchBackendError));
    expect(sent).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });

  it("when it was planted, or is another account's: the search fails with no search call", async () => {
    for (const planted of [wrapAccountKey(c.key, madeUpContentKey().key), wrapAccountKey(b.key)]) {
      await plantKey(c.id, planted);
      try {
        const { client, sent } = await recorded();
        await expect(search(c, "walrus", { client, meaning: ON })).rejects.toBeInstanceOf(SearchBackendError);
        expect(searchesOf(sent)).toEqual([]);
        expect(embed).not.toHaveBeenCalled();
      } finally {
        await plantKey(c.id, wrapAccountKey(c.key));
      }
    }
  });
});

describe("the limits", () => {
  const lists = (length: number): Lists => {
    const list = Array.from({ length }, (_, n) => n);
    return { title: list, about: list, text: list, note: list, link: list };
  };

  it("take 12 fingerprints in each list, and none", async () => {
    for (const length of [0, 12]) expect((await call(c.client, lists(length))).error, `${length}`).toBeNull();
  });

  it.each<[string, Lists]>([
    ["13 fingerprints", lists(13)],
    ...(["title", "about", "text", "note", "link"] as const).flatMap((list): [string, Lists][] => [
      [`a shorter ${list} list`, { ...lists(3), [list]: [1, 2] }],
      [`a longer ${list} list`, { ...lists(3), [list]: lists(13).title }],
      [`no ${list} list`, { ...lists(3), [list]: null }],
      [`a null in the ${list} list`, { ...lists(3), [list]: [1, null, 3] }],
    ]),
  ])("refuse %s, with one message that quotes nothing", async (_what, words) => {
    const { error } = await call(c.client, words);
    expect(error).toMatchObject({ code: "22023", message: "a search takes five lists of the same length, at most 12 fingerprints each", details: null, hint: null });
  });

  /** The check that refuses this change to C's item, or null when none does. The change is undone. */
  async function refusedBy(table: "items" | "item_content", changes: Record<string, number[] | (number | null)[] | number | null>): Promise<string | null> {
    const UNDO = new Error("undo");
    try {
      return await sql.begin(async (tx) => {
        await tx`update ${tx(`public.${table}`)} set ${tx(changes as Record<string, number[]>)} where ${tx(table === "items" ? "id" : "item_id")} = ${menagerie}`;
        throw UNDO;
      });
    } catch (error) {
      if (error === UNDO) return null;
      return (error as { constraint_name?: string }).constraint_name ?? String(error);
    }
  }

  it.each([
    ["items", "own_words", 8_192],
    ["item_content", "head_words", 8_192],
    ["item_content", "text_words", 16_384],
  ] as const)("hold %s.%s to %i numbers, and to no null", async (table, column, most) => {
    const numbers = Array.from({ length: most }, (_, n) => n);
    expect(await refusedBy(table, { [column]: numbers })).toBeNull();
    expect(await refusedBy(table, { [column]: [...numbers, most] })).toBe(`${table}_${column}_bounded`);
    expect(await refusedBy(table, { [column]: [1, null] })).toBe(`${table}_${column}_bounded`);
  });

  it("hold a row's words and the version that made them together", async () => {
    expect(await refusedBy("items", { words_version: null })).toBe("items_words_have_version");
    expect(await refusedBy("items", { own_words: null })).toBe("items_words_have_version");
    expect(await refusedBy("items", { own_words: null, words_version: null })).toBeNull();
    expect(await refusedBy("item_content", { words_version: null })).toBe("item_content_words_have_version");
    expect(await refusedBy("item_content", { head_words: null, text_words: null })).toBe("item_content_words_have_version");
    expect(await refusedBy("item_content", { head_words: null })).toBeNull();
    expect(await refusedBy("item_content", { head_words: null, text_words: null, words_version: null })).toBeNull();
  });
});
