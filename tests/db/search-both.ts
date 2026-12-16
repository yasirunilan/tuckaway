import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { inject } from "vitest";

import { openAccountKey, type AccountKey } from "@/lib/crypto";
import { headWords, ownWords, queryWords, textWords } from "@/lib/search/fingerprints";
import { TOKENIZER_VERSION } from "@/lib/search/words";

import { madeUpAccountKey, wrapAccountKey } from "../sealed";
import { KEYWORD_ONLY, seedItems, type Hit, type SearchUser, type Seed } from "./search-helpers";

// The two search functions, tested as one (USE-138). search_sealed_items is
// search_items with its words given as fingerprints, so until search_items
// goes (USE-143) the tests of searching run on each: the same items, found by
// the same queries, in the same order.

export const SEARCH_FUNCTIONS = ["search_items", "search_sealed_items"] as const;
export type SearchFunction = (typeof SEARCH_FUNCTIONS)[number];

/**
 * One made-up key for every account here, where the app gives each its own.
 * So the same word has the same number in every account, and only the
 * function and row-level security keep one account's items from another.
 */
const key = (() => {
  const userId = "11111111-1111-4111-8111-111111111111";
  return openAccountKey(userId, wrapAccountKey({ userId, key: createHash("sha256").update("a made-up key for every search test").digest() }));
})();

/** `seedItems`, with each item's words stored as fingerprints beside its readable text. */
export async function seedForBoth(user: Pick<SearchUser, "id">, seeds: Seed[], words: AccountKey = key): Promise<string[]> {
  const ids = await seedItems(user, seeds);
  // As the database owner: no API role writes the words of item_content.
  const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      for (const [n, { note, url, content }] of seeds.entries()) {
        const own = ownWords(words, { note: note ?? null, sourceUrl: url ?? null, finalUrl: null });
        await tx`update public.items set own_words = ${own}::int4[], words_version = ${TOKENIZER_VERSION} where id = ${ids[n]}`;
        if (!content) continue;
        const head = headWords(words, { title: content.title ?? null, summary: content.summary ?? null, tags: content.tags ?? [] });
        const text = textWords(words, content.text ?? null);
        await tx`update public.item_content set head_words = ${head}::int4[], text_words = ${text}::int4[], words_version = ${TOKENIZER_VERSION} where item_id = ${ids[n]}`;
      }
    });
  } finally {
    await sql.end();
  }
  return ids;
}

/**
 * `seedItems` for the app's own search (USE-137): the account gets a made-up
 * key of its own, as `account_keys` holds one, and each item its words as
 * fingerprints made with it, and its vector scrambled with it (USE-139).
 */
export async function seedForApp(user: Pick<SearchUser, "id">, seeds: Seed[]): Promise<string[]> {
  const made = wrapAccountKey(madeUpAccountKey(user.id));
  const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });
  try {
    await sql`insert into public.account_keys (user_id, kek_id, wrapped) values (${user.id}, ${made.kekId}, ${made.wrapped})`;
  } finally {
    await sql.end();
  }
  const app = openAccountKey(user.id, made);
  const scrambled = seeds.map((seed) => (seed.vector ? { ...seed, vector: { model: seed.vector.model, values: app.scramble(seed.vector.values) } } : seed));
  return seedForBoth(user, scrambled, app);
}

/** What one of the functions takes a query's words as. */
export function wordArgs(name: SearchFunction, query: unknown): Record<string, unknown> {
  if (name === "search_items") return { p_query: query };
  const { title, about, text, note, link } = queryWords(key, String(query));
  return { p_title: title, p_about: about, p_text: text, p_note: note, p_link: link };
}

/** `search` and `found` of search-helpers.ts, by one of the functions. */
export function searchWith(name: SearchFunction) {
  async function search(client: SupabaseClient, query: unknown, args: Record<string, unknown> = {}) {
    const result = await client.rpc(name, { ...wordArgs(name, query), ...KEYWORD_ONLY, ...args });
    return { rows: (result.data ?? []) as Hit[], error: result.error };
  }

  async function found(client: SupabaseClient, query: unknown, args: Record<string, unknown> = {}): Promise<Hit[]> {
    const { rows, error } = await search(client, query, args);
    // Only the code: the message of a failed call may quote its arguments.
    if (error) throw new Error(`${name} failed with ${error.code}`);
    return rows;
  }

  return { search, found };
}
