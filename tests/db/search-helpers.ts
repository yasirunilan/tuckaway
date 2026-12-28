import { createHash, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { inject } from "vitest";

import { openAccountKey, type AccountKey } from "@/lib/crypto";
import { headWords, ownWords, queryWords, textWords } from "@/lib/search/fingerprints";
import { TOKENIZER_VERSION } from "@/lib/search/words";

import { asBytea, madeUpAccountKey, openContent, sealContent, sealTags, wrapAccountKey } from "../sealed";
import { admin, createAccount, deleteAccount, keyOf, signInWithCode } from "./helpers";

// Users and items for the search tests. The local stack is shared, and worker
// tests elsewhere claim whatever job is waiting. So nothing here ever queues
// one: every item is inserted as "don't analyze", which the insert trigger
// saves as ready with no job, and is then given the state the test wants.
// Content and vectors are written directly, not by running the worker.
//
// Since USE-143 content is stored sealed only, and found only by
// `search_sealed_items`, by fingerprints of its words (USE-138). Each item's
// content is sealed with its account's own key, as the app stores it; its
// words are fingerprints made with one made-up key for every account
// (`WORDS_KEY`) unless a caller gives another, so the same word has the same
// number in every account and only the function and row-level security keep
// one account's items from another.

export type SearchUser = { id: string; email: string; client: SupabaseClient };

/** A signed-in user who owns nothing yet. */
export async function createSearchUser(name: string): Promise<SearchUser> {
  const email = `${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  return { id, email, client: await signInWithCode(email) };
}

/** Deleting a user takes their items, content, vectors and usage with it. */
export async function deleteSearchUser(user: SearchUser | undefined) {
  if (!user) return;
  await deleteAccount(user.id);
}

export type Seed = {
  kind?: "link" | "note" | "image";
  url?: string;
  note?: string;
  /** How the item ended up. `skipped` is "don't analyze". Default `ready`. */
  state?: "ready" | "pending" | "failed" | "skipped";
  content?: { title?: string; summary?: string; tags?: string[]; text?: string };
  vector?: { model: string; values: number[] };
  createdAt?: string;
};

/** The made-up key every account's words are fingerprinted with here, unless a test gives another. */
export const WORDS_KEY: AccountKey = (() => {
  const userId = "11111111-1111-4111-8111-111111111111";
  return openAccountKey(userId, wrapAccountKey({ userId, key: createHash("sha256").update("a made-up key for every search test").digest() }));
})();

const vectorText = (values: number[]) => `[${values.join(",")}]`;

/**
 * Insert items for a user, with whatever content and vectors they are given:
 * the content sealed with the account's own key (made, as a first save
 * would, if it has none), and the words as fingerprints made with `words`.
 * Returns the ids in the order given.
 */
export async function seedItems(user: Pick<SearchUser, "id">, seeds: Seed[], words: AccountKey = WORDS_KEY): Promise<string[]> {
  const key = await keyOf(user.id);
  const ids = seeds.map(() => randomUUID());
  const sealed = (field: string, id: string, value: string | undefined) => (value === undefined ? null : asBytea(sealContent(key, field, id, value)));
  // As the database owner: no API role writes the words.
  const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });
  try {
    const BATCH = 100;
    for (let from = 0; from < seeds.length; from += BATCH) {
      const part = seeds.slice(from, from + BATCH);
      const partIds = ids.slice(from, from + BATCH);
      const items = part.map((seed, n) => ({
        id: partIds[n],
        user_id: user.id,
        kind: seed.kind ?? (seed.url ? "link" : "note"),
        source_url_sealed: sealed("items.source_url", partIds[n], seed.url),
        user_note_sealed: sealed("items.user_note", partIds[n], seed.note),
        file_path: seed.kind === "image" ? `${user.id}/${partIds[n]}.png` : null,
        // No job is queued for an item saved this way.
        skip_ai: true,
        ...(seed.createdAt ? { created_at: seed.createdAt } : {}),
      }));
      const inserted = await admin.from("items").insert(items);
      if (inserted.error) throw new Error(`seed items: ${inserted.error.message}`);

      for (const state of ["ready", "pending", "failed"] as const) {
        const of = partIds.filter((_id, n) => (part[n].state ?? "ready") === state);
        if (of.length === 0) continue;
        const updated = await admin.from("items").update({ skip_ai: false, status: state }).in("id", of);
        if (updated.error) throw new Error(`seed state: ${updated.error.message}`);
      }

      const content = part.flatMap((seed, n) => {
        const id = partIds[n];
        const c = seed.content;
        if (!c) return [];
        return [
          {
            item_id: id,
            user_id: user.id,
            title_sealed: sealed("item_content.title", id, c.title),
            summary_sealed: sealed("item_content.summary", id, c.summary),
            tags_sealed: c.tags && c.tags.length > 0 ? asBytea(sealTags(key, "item_content.tags", id, c.tags)) : null,
            extracted_text_sealed: sealed("item_content.extracted_text", id, c.text),
          },
        ];
      });
      if (content.length > 0) {
        const written = await admin.from("item_content").insert(content);
        if (written.error) throw new Error(`seed content: ${written.error.message}`);
      }

      const vectors = part.flatMap((seed, n) =>
        seed.vector ? [{ item_id: partIds[n], user_id: user.id, model: seed.vector.model, dimensions: seed.vector.values.length, embedding: vectorText(seed.vector.values) }] : [],
      );
      if (vectors.length > 0) {
        const written = await admin.from("item_embeddings").insert(vectors);
        if (written.error) throw new Error(`seed vectors: ${written.error.message}`);
      }

      await sql.begin(async (tx) => {
        for (const [n, { note, url, content: c }] of part.entries()) {
          const own = ownWords(words, { note: note ?? null, sourceUrl: url ?? null, finalUrl: null });
          await tx`update public.items set own_words = ${own}::int4[], words_version = ${TOKENIZER_VERSION} where id = ${partIds[n]}`;
          if (!c) continue;
          const head = headWords(words, { title: c.title ?? null, summary: c.summary ?? null, tags: c.tags ?? [] });
          const text = textWords(words, c.text ?? null);
          await tx`update public.item_content set head_words = ${head}::int4[], text_words = ${text}::int4[], words_version = ${TOKENIZER_VERSION} where item_id = ${partIds[n]}`;
        }
      });
    }
  } finally {
    await sql.end();
  }
  return ids;
}

/**
 * `seedItems` for the app's own search (USE-137): the account gets a made-up
 * key of its own, as `account_keys` holds one, and each item its content
 * sealed, its words as fingerprints and its vector scrambled (USE-139), all
 * with that key. The key row is stored first, so `seedItems` seals with it.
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
  return seedItems(user, scrambled, app);
}

export async function deleteItems(ids: string[]) {
  for (let from = 0; from < ids.length; from += 200) {
    const { error } = await admin.from("items").delete().in("id", ids.slice(from, from + 200));
    if (error) throw new Error(`delete items: ${error.message}`);
  }
}

/** A row of `search_sealed_items`. Its content is sealed: `openHit` reads it. */
export type Hit = {
  id: string;
  kind: string;
  status: string;
  skip_ai: boolean;
  created_at: string;
  file_path: string | null;
  matched: string[];
  source_url_sealed: string | null;
  user_note_sealed: string | null;
  owner_title_sealed: string | null;
  title_sealed: string | null;
  /** Why a link couldn't be read, and the title its sharing app sent, sealed (USE-209). */
  read_failure: string | null;
  shared_title_sealed: string | null;
};

/** What the app passes when no embedding model is set. */
export const KEYWORD_ONLY = { p_embedding: null, p_embedding_model: null, p_min_similarity: 0.35, p_limit: 51, p_strong_similarity: null };

/** A query's words as `search_sealed_items` takes them: fingerprints made with `words` (by default the key every seeded item's words are made with). */
export function wordArgs(query: unknown, words: AccountKey = WORDS_KEY): Record<string, unknown> {
  const { title, about, text, note, link } = queryWords(words, String(query));
  return { p_title: title, p_about: about, p_text: text, p_note: note, p_link: link };
}

/** Call the search function through the database API, as `client`, with the query's fingerprints. */
export async function search(client: SupabaseClient, query: unknown, args: Record<string, unknown> = {}) {
  const result = await client.rpc("search_sealed_items", { ...wordArgs(query), ...KEYWORD_ONLY, ...args });
  return { rows: (result.data ?? []) as Hit[], error: result.error };
}

/** The rows of a search that must succeed. */
export async function found(client: SupabaseClient, query: unknown, args: Record<string, unknown> = {}): Promise<Hit[]> {
  const { rows, error } = await search(client, query, args);
  // Only the code: the message of a failed call may quote its arguments.
  if (error) throw new Error(`search_sealed_items failed with ${error.code}`);
  return rows;
}

/** A hit's sealed values opened with the account's key (tests/sealed.ts's copy of the format). Throws when one does not open. */
export async function openHit(userId: string, hit: Hit): Promise<{ url: string | null; note: string | null; ownerTitle: string | null; title: string | null }> {
  const key = await keyOf(userId);
  const open = (field: string, value: string | null) => (value === null ? null : openContent(key, field, hit.id, Buffer.from(value.slice(2), "hex")).toString("utf8"));
  return {
    url: open("items.source_url", hit.source_url_sealed),
    note: open("items.user_note", hit.user_note_sealed),
    ownerTitle: open("item_content.owner_title", hit.owner_title_sealed),
    title: open("item_content.title", hit.title_sealed),
  };
}

/** A user's usage, summed over all days so a run that crosses midnight still adds up. */
export async function searchUsage(user: Pick<SearchUser, "id">) {
  const { data, error } = await admin.from("usage").select("search_embeddings, embedding_tokens, captures").eq("user_id", user.id);
  if (error) throw new Error(`usage: ${error.message}`);
  return (data ?? []).reduce(
    (sum, row) => ({ searches: sum.searches + row.search_embeddings, tokens: sum.tokens + Number(row.embedding_tokens), captures: sum.captures + row.captures }),
    { searches: 0, tokens: 0, captures: 0 },
  );
}
