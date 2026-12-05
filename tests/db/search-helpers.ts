import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { inject } from "vitest";

import { admin } from "./helpers";

// Users and items for the search tests. The local stack is shared, and worker
// tests elsewhere claim whatever job is waiting. So nothing here ever queues
// one: every item is inserted as "don't analyze", which the insert trigger
// saves as ready with no job, and is then given the state the test wants.
// Content and vectors are written directly, not by running the worker.

const local = inject("supabase");
const options = { auth: { persistSession: false, autoRefreshToken: false } };

export type SearchUser = { id: string; email: string; client: SupabaseClient };

/** A signed-in user who owns nothing yet. */
export async function createSearchUser(name: string): Promise<SearchUser> {
  const email = `${name}-${randomUUID()}@example.test`;
  const password = randomUUID();
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`create user: ${created.error?.message}`);
  const client = createClient(local.url, local.anonKey, options);
  const signedIn = await client.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw new Error(`sign in: ${signedIn.error.message}`);
  return { id: created.data.user.id, email, client };
}

/** Deleting a user takes their items, content, vectors and usage with it. */
export async function deleteSearchUser(user: SearchUser | undefined) {
  if (!user) return;
  await admin.auth.admin.deleteUser(user.id);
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

const vectorText = (values: number[]) => `[${values.join(",")}]`;

/** Insert items for a user, with whatever content and vectors they are given. Returns the ids in the order given. */
export async function seedItems(user: Pick<SearchUser, "id">, seeds: Seed[]): Promise<string[]> {
  const ids = seeds.map(() => randomUUID());
  const BATCH = 100;
  for (let from = 0; from < seeds.length; from += BATCH) {
    const part = seeds.slice(from, from + BATCH);
    const partIds = ids.slice(from, from + BATCH);
    const items = part.map((seed, n) => ({
      id: partIds[n],
      user_id: user.id,
      kind: seed.kind ?? (seed.url ? "link" : "note"),
      source_url: seed.url ?? null,
      user_note: seed.note ?? null,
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

    const content = part.flatMap((seed, n) =>
      seed.content
        ? [{ item_id: partIds[n], user_id: user.id, title: seed.content.title ?? null, summary: seed.content.summary ?? null, tags: seed.content.tags ?? [], extracted_text: seed.content.text ?? null }]
        : [],
    );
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
  }
  return ids;
}

export async function deleteItems(ids: string[]) {
  for (let from = 0; from < ids.length; from += 200) {
    const { error } = await admin.from("items").delete().in("id", ids.slice(from, from + 200));
    if (error) throw new Error(`delete items: ${error.message}`);
  }
}

export type Hit = { id: string; kind: string; status: string; source_url: string | null; user_note: string | null; title: string | null; matched: string[] };

/** What the app passes when no embedding model is set. */
export const KEYWORD_ONLY = { p_embedding: null, p_embedding_model: null, p_min_similarity: 0.35, p_limit: 51 };

/** Call the search function through the database API, as `client`. */
export async function search(client: SupabaseClient, query: unknown, args: Record<string, unknown> = {}) {
  const result = await client.rpc("search_items", { p_query: query, ...KEYWORD_ONLY, ...args });
  return { rows: (result.data ?? []) as Hit[], error: result.error };
}

/** The rows of a search that must succeed. */
export async function found(client: SupabaseClient, query: unknown, args: Record<string, unknown> = {}): Promise<Hit[]> {
  const { rows, error } = await search(client, query, args);
  // Only the code: the message of a failed call may quote its arguments.
  if (error) throw new Error(`search_items failed with ${error.code}`);
  return rows;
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
