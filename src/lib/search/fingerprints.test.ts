import { beforeEach, describe, expect, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { bytesForDatabase, openAccountKey } from "@/lib/crypto";

import { withMainKey } from "../../../tests/content-key-env";
import { asBytea, fingerprintOf, madeUpAccountKey, scrambleVector, sealContent, wrapAccountKey } from "../../../tests/sealed";
import { DEFAULT_SEARCH_SETTINGS } from "./config";
import { headWords, ownWords, queryWords, textWords } from "./fingerprints";
import { SearchBackendError, searchItems, type Meaning } from "./search";
import { row, stubClient, type Script } from "./testing";

// Word search on fingerprints (USE-138), and the account's key that a search
// needs. handlers.test.ts tests the route.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const QUERY = "hotels in Lisbon";
const account = madeUpAccountKey(USER);
const wrapped = wrapAccountKey(account);
const key = openAccountKey(USER, wrapped);

const ascending = (numbers: number[]) => numbers.every((number, i) => i === 0 || numbers[i - 1] < number);

describe("the numbers search stores", () => {
  it("are each term's fingerprint, sorted and each once", () => {
    const own = ownWords(key, { note: "hotels hotel", sourceUrl: "https://example.com/abcd", finalUrl: null });
    const terms = ["l:exa", "l:exam", "l:examp", "l:exampl", "l:com", "l:abc", "l:abcd", "n:hot", "n:hote", "n:hotel"];
    expect(new Set(own)).toEqual(new Set(terms.map((term) => fingerprintOf(account, term[0], term.slice(2)))));
    const head = headWords(key, { title: "Lisbon", summary: "A hotel", tags: ["travel"] });
    expect(head).toContain(fingerprintOf(account, "t", "lisbon"));
    expect(head).toContain(fingerprintOf(account, "a", "travel"));
    const text = textWords(key, "the quick brown fox jumps over the lazy dog, and the quick fox again");
    expect(text).toContain(fingerprintOf(account, "x", "quick"));
    for (const numbers of [own, head, text]) {
      expect(numbers.length).toBeGreaterThan(5);
      expect(ascending(numbers)).toBe(true);
    }
    expect(textWords(key, null)).toEqual([]);
  });

  it("are a query's terms in each field, then each one's other form in the same order, at most 12 of each", () => {
    const inField = (letter: string, ...forms: string[]) => forms.map((form) => fingerprintOf(account, letter, form));
    const words = (...forms: string[]) => ({ title: inField("t", ...forms), about: inField("a", ...forms), text: inField("x", ...forms), note: inField("n", ...forms), link: inField("l", ...forms) });
    expect(queryWords(key, QUERY)).toEqual(words("hotel", "lisbon", "hotel", "lisbon"));
    expect(queryWords(key, "ins Lisbon")).toEqual(words("in", "lisbon", "ins", "lisbon"));
    const many = Array.from({ length: 30 }, (_, n) => `w${n}`).join(" ");
    for (const list of Object.values(queryWords(key, many))) expect(list).toHaveLength(24);
  });
});

describe("a search by fingerprints", () => {
  const stored = { data: { kek_id: wrapped.kekId, wrapped: bytesForDatabase(wrapped.wrapped) }, error: null };
  const embed = vi.fn(async () => ({ embedding: [0.6, 0.8], dimensions: 2, model: "test/embed", tokens: 3 }));
  const meaning: Meaning = { state: "on", embedder: { model: "test/embed", embed }, settings: DEFAULT_SEARCH_SETTINGS, budget: FAR_CEILINGS };
  beforeEach(() => embed.mockClear());

  function run(script: Script) {
    const { client, calls } = stubClient(script);
    const search = () => searchItems(client, USER, QUERY, { meaning, today: "2026-12-11", defer: () => {}, writeLine: () => {} });
    return { search, calls };
  }

  it("reads the caller's key once, sends the query's numbers and never its text, and opens the results with that key", async () => {
    const id = crypto.randomUUID();
    const sealed = row({ id, kind: "link", matched: ["title"], title_sealed: asBytea(sealContent(account, "item_content.title", id, "A made-up title")) });
    const { search, calls } = run({ key: stored, search: [{ data: [sealed], error: null }] });
    const found = await search();
    expect(found.page.items.map((item) => item.title)).toEqual(["A made-up title"]);
    expect(found.embed).toBe("ok");
    expect(calls.key).toEqual([[["user_id", USER]]]);
    const { title, about, text, note, link } = queryWords(key, QUERY);
    expect(calls.search).toEqual([
      {
        args: {
          p_title: title,
          p_about: about,
          p_text: text,
          p_note: note,
          p_link: link,
          // Scrambled with the same key (USE-139), as the tests' own copy makes it.
          p_embedding: expect.any(Array),
          p_embedding_model: "test/embed",
          p_min_similarity: DEFAULT_SEARCH_SETTINGS.minSimilarity,
          p_strong_similarity: DEFAULT_SEARCH_SETTINGS.strongSimilarity,
          p_limit: 51,
        },
        options: undefined,
      },
    ]);
    const sent = calls.search[0].args.p_embedding as number[];
    expect(sent).toEqual(key.scramble([0.6, 0.8]));
    scrambleVector(account, [0.6, 0.8]).forEach((value, k) => expect(sent[k]).toBeCloseTo(value, 12));
    expect(sent).not.toEqual([0.6, 0.8]);
  });

  it("searches once more, by words alone, when the search with a vector fails", async () => {
    const { search, calls } = run({ key: stored, search: [{ data: null, error: { code: "XX000", message: "" } }, { data: [], error: null }] });
    expect((await search()).embed).toBe("failed");
    expect(calls.search.map((call) => call.args.p_embedding)).toEqual([key.scramble([0.6, 0.8]), null]);
  });

  it("finds nothing for an account with no key, and asks no model", async () => {
    const { search, calls } = run({ key: { data: null, error: null } });
    expect(await search()).toEqual({ page: { items: [], more: false }, embed: "off", counted: null });
    expect(calls.search).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });

  const other = wrapAccountKey(madeUpAccountKey(OTHER));
  it.each<[string, Script["key"]]>([
    ["cannot be read", { data: null, error: { code: "57014", message: "" } }],
    ["was planted, or is another account's", { data: { kek_id: other.kekId, wrapped: bytesForDatabase(other.wrapped) }, error: null }],
    ["is not a key", { data: { kek_id: "k0", wrapped: "\\x00" }, error: null }],
  ])("fails, and asks no model and no search, when the account's key %s", async (_what, answer) => {
    const { search, calls } = run({ key: answer });
    await expect(search()).rejects.toBeInstanceOf(SearchBackendError);
    expect(calls.search).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });

  it("fails before it asks anything when the main key is refused", async () => {
    const { search, calls } = run({ key: stored });
    await withMainKey({}, () => expect(search()).rejects.toBeInstanceOf(SearchBackendError));
    expect([calls.key, calls.search]).toEqual([[], []]);
    expect(embed).not.toHaveBeenCalled();
  });
});
