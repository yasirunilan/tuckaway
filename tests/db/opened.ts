import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { inject } from "vitest";

import { LIST_LIMITS } from "@/lib/crypto";
import { handleCorrect } from "@/lib/items/correct";
import { searchItems } from "@/lib/search/search";
import type { SearchItem } from "@/lib/search/types";
import { createQueue, type JobResult } from "@/lib/worker/queue";

import { openContent, scrambleVector, unwrapAccountKey, type TestAccountKey } from "../sealed";
import { admin, type TestUser } from "./helpers";

// What the app stored sealed (USE-137), read back by the tests: opened with
// their own copy of the format (tests/sealed.ts) and the account's key as the
// database holds it, so a value the app sealed for another account, item or
// column does not open here.

// As the database's owner: no API role but the account itself may read its key.
const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {}, unref_sockets: true });

/** The account's own key, or null when it has none. */
export async function accountKeyOf(userId: string): Promise<TestAccountKey | null> {
  const [row] = await sql<{ kek_id: string; wrapped: Buffer }[]>`select kek_id, wrapped from public.account_keys where user_id = ${userId}`;
  return row ? unwrapAccountKey(userId, { kekId: row.kek_id, wrapped: row.wrapped }) : null;
}

/**
 * `vector` scrambled with the account's own key (USE-139), with the tests'
 * own copy of the rotation: what the app stores for the account, and what
 * its search sends. Throws when the account has no key.
 */
export async function scrambledFor(userId: string, vector: readonly number[]): Promise<number[]> {
  const key = await accountKeyOf(userId);
  if (!key) throw new Error("the account has no key");
  return scrambleVector(key, vector);
}

type Row = Record<string, unknown>;

/**
 * A row with each sealed column opened under its readable column's name, and
 * the sealed ones gone. A null sealed column is null under that name, and no
 * AI tags are an empty list, as the readable columns held them before
 * USE-143 dropped them.
 */
async function opened(table: "items" | "item_content", itemId: string, row: Row): Promise<Row> {
  const result: Row = {};
  let key: TestAccountKey | null = null;
  for (const [name, value] of Object.entries(row)) {
    if (!name.endsWith("_sealed")) result[name] = value;
    else if (value === null) result[name.slice(0, -"_sealed".length)] = table === "item_content" && name === "tags_sealed" ? [] : null;
  }
  for (const [name, value] of Object.entries(row)) {
    if (!name.endsWith("_sealed") || value === null) continue;
    key ??= await accountKeyOf(row.user_id as string);
    if (!key) throw new Error("a sealed value, and its account has no key");
    const column = name.slice(0, -"_sealed".length);
    const field = `${table}.${column}`;
    const text = openContent(key, field, itemId, Buffer.from((value as string).slice(2), "hex")).toString("utf8");
    result[column] = field in LIST_LIMITS ? JSON.parse(text) : text;
  }
  return result;
}

/** The content row of an item, its sealed columns opened under their readable names, or null when it has none. Throws when a value does not open. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the columns tests compare, as the database API types every row
export async function openedContent(itemId: string): Promise<Record<string, any> | null> {
  const { data, error } = await admin.from("item_content").select("*").eq("item_id", itemId).maybeSingle();
  if (error) throw new Error(`content: ${error.message}`);
  return data ? opened("item_content", itemId, data) : null;
}

/** An item's row, its sealed link, note and final link opened under their readable names. Throws when a value does not open. */
export async function openedItemRow<Item extends { id: string; user_id: string }>(row: Item): Promise<Item> {
  return (await opened("items", row.id, row)) as Item;
}

/** The item, its columns under their readable names, or null when it is gone. Throws when a value does not open. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as openedContent
export async function openedItem(itemId: string): Promise<Record<string, any> | null> {
  const { data, error } = await admin.from("items").select("*").eq("id", itemId).maybeSingle();
  if (error) throw new Error(`item: ${error.message}`);
  return data ? opened("items", itemId, data) : null;
}

/** The address a link led to, opened. */
export async function openedFinalUrl(itemId: string): Promise<string | null> {
  const { data, error } = await admin.from("items").select("user_id, final_url_sealed").eq("id", itemId).single();
  if (error) throw new Error(`final address: ${error.message}`);
  return (await opened("items", itemId, data)).final_url as string | null;
}

/**
 * Where the item, its description or its corrections could hold anything
 * readable: the readable content columns that exist, of `items` and
 * `item_content`, none since USE-143 (threat 217). The item must exist, so a
 * test that calls this with a wrong id fails rather than passes.
 */
export async function readableColumnsOf(itemId: string): Promise<string[]> {
  const [item] = await sql`select 1 from public.items where id = ${itemId}`;
  if (!item) throw new Error("readable columns: no such item");
  const columns = await sql<{ name: string }[]>`
    select column_name as name from information_schema.columns
     where table_schema = 'public' and table_name in ('items', 'item_content')
       and column_name in ('source_url', 'final_url', 'user_note', 'title', 'summary', 'item_type', 'tags', 'extracted_text', 'owner_title', 'owner_tags_added', 'owner_tags_removed')
     order by 1`;
  return columns.map(({ name }) => name);
}

/** What the app's search finds for the account, by words alone. */
export async function foundByWords(user: Pick<TestUser, "id" | "client">, query: string): Promise<SearchItem[]> {
  const run = await searchItems(user.client, user.id, query, { meaning: { state: "off" }, today: new Date().toISOString().slice(0, 10), defer: () => {}, writeLine: () => {} });
  return run.page.items;
}

export type Change = { title?: string; added?: string[]; removed?: string[] };

/**
 * Correct an item as the app does, with the account's own client: `saved`,
 * or the reply's error code. `itemId` need not be the account's own.
 */
export async function correctAs(user: Pick<TestUser, "id" | "client">, itemId: string, change: Change): Promise<string> {
  const request = new Request(`https://tuckaway.example/api/items/${itemId}`, {
    method: "PATCH",
    headers: { origin: "https://tuckaway.example", host: "tuckaway.example", "content-type": "application/json" },
    body: JSON.stringify({ title: change.title, tagsAdded: change.added, tagsRemoved: change.removed }),
  });
  const response = await handleCorrect(request, itemId, { authenticate: async () => ({ userId: user.id, supabase: user.client }), log: () => {}, now: Date.now });
  const body = (await response.json()) as { result?: string; error?: string };
  return body.result ?? body.error ?? "";
}

type Description = Partial<Omit<NonNullable<JobResult["content"]>, "key">>;

/** A description as an enrich job stores it, given the account's key. */
export function describedAs(key: NonNullable<JobResult["content"]>["key"], change: Description = {}): JobResult {
  return {
    content: { key, item: { userNote: null, sourceUrl: null }, title: "A title", summary: "A summary", itemType: "note", tags: ["one", "two"], extractedText: null, model: "test/describe", finalUrl: null, ...change },
    embedding: null,
    aiInputTokens: 0,
    aiOutputTokens: 0,
    embeddingTokens: 0,
  };
}

/** Describe an item as the worker does, on a job made and held here. `client` stands in for the worker's own. */
export async function describeAs(user: Pick<TestUser, "id">, itemId: string, change: Description = {}, client = admin): Promise<boolean> {
  const queue = createQueue(client);
  const lockToken = randomUUID();
  const [row] = await sql`
    insert into public.jobs (user_id, item_id, kind, status, attempts, locked_at, claimed_at, lock_token, run_after)
    values (${user.id}, ${itemId}, 'enrich', 'running', 1, now(), now(), ${lockToken}, now() + interval '1 year')
    returning id`;
  const job = { jobId: row.id as string, userId: user.id, itemId, kind: "enrich", attempts: 1, maxAttempts: 5, lockToken, priority: 0 as const };
  return queue.completeJob(job, describedAs(await queue.accountKey(job), change));
}
