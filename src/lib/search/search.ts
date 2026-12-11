import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Embedder, EmbedResult } from "@/lib/ai/adapter";
import type { BudgetSettings } from "@/lib/ai/budget";
import { readOwnBudget } from "@/lib/budget/status";
import { AccountKeyError, ContentKeyError, type AccountKey } from "@/lib/crypto";
import { isUuid, toCursorTime } from "@/lib/items/cursor";
import { imageUrlOf } from "@/lib/items/image-url";
import { isUnreadable, openFields, readKeyOnce, type ReadKey } from "@/lib/items/sealed-read";
import { displayTitle, toListItem, unreadableListItem, type ItemSource } from "@/lib/items/summary";
import { KeyStoreError, sessionAccountKey } from "@/lib/keys/session";

import type { SearchSettings } from "./config";
import { queryWords, type QueryWords } from "./fingerprints";
import { MATCH_FIELDS, RESULT_LIMIT, type MatchField, type SearchItem, type SearchPage } from "./types";

// One search: an optional query vector from the embedding model, then one
// call to the database function `search_items` with the caller's own session.
// The keyword half is the search; the meaning half is an extra. Whatever goes
// wrong on the way to a vector (no model, the cap, a slow or failing
// provider, a vector that cannot be used) the search goes on without one.
//
// Word search on fingerprints (USE-138) is built here and not switched on:
// `SearchOptions.words` asks for it, only tests do, and USE-137 makes it the
// one way.

/** The database gets this long for one call. */
export const SEARCH_DB_TIMEOUT_MS = 5000;
// The counter read decides whether a model may be called. It is not worth
// waiting long for: without an answer the search simply goes on by keyword.
const COUNTER_TIMEOUT_MS = 2000;
// What the database function accepts (see the migration). A vector outside
// these bounds would be ignored there; it is dropped here first.
const MAX_VECTOR_LENGTH = 4096;
const MAX_VECTOR_VALUE = 1e30;
// The most tokens one query embedding is counted at: the database refuses
// more (USE-100, threat 204). A query of 200 characters is far below it.
const MAX_COUNTED_TOKENS = 1_000;
/**
 * How long, from its start, a query embedding that missed the search's
 * deadline is still waited for in the background, so that the tokens the
 * provider bills are counted. Past it the call is stopped and counted as 0
 * tokens. Well inside the route's `maxDuration`, which also bounds work done
 * after the reply.
 */
export const LATE_EMBED_LIMIT_MS = 10_000;

/** Thrown when the database answers in a way search cannot use. Carries nothing from the answer or the query. */
export class SearchBackendError extends Error {
  constructor() {
    super("search backend failed");
    this.name = "SearchBackendError";
  }
}

/**
 * What became of the meaning half:
 * `off` no model is set, or the cap is 0; `ok` a vector was used;
 * `failed` the provider threw or returned something unusable; `timeout` it
 * was too slow; `capped` today's cap is reached; `ceiling` the user's daily
 * AI ceiling is reached; `app_ceiling` the whole app's is, or the AI
 * Gateway's own daily budget refused (USE-100), or the app's ceiling is 0;
 * `credit_out` the AI provider said the account is
 * out of credit; `skipped` the counter or the ceiling could not be read;
 * `config_error` the settings are wrong. Only `ok` searched by meaning. The
 * reply to the browser is the same shape in every case.
 */
export type EmbedOutcome = "off" | "ok" | "failed" | "timeout" | "capped" | "ceiling" | "app_ceiling" | "credit_out" | "skipped" | "config_error";

export type Meaning =
  | { state: "off" }
  | { state: "config_error" }
  | { state: "on"; embedder: Embedder; settings: SearchSettings; budget: BudgetSettings };

export type SearchRun = {
  page: SearchPage;
  embed: EmbedOutcome;
  /**
   * Whether the usage counter took the provider call. `deferred` when the
   * call missed the deadline and is counted later (see `SearchOptions.defer`).
   * Null when no provider was called.
   */
  counted: "ok" | "failed" | "deferred" | null;
};

const rowSchema = z.object({
  id: z.string().refine(isUuid),
  kind: z.enum(["link", "image", "note"]),
  status: z.enum(["pending", "ready", "failed"]),
  source_url: z.string().nullable(),
  // As much of a readable note as a row can show: its first 1,200 characters.
  user_note: z.string().nullable(),
  skip_ai: z.boolean(),
  created_at: z.string().refine((value) => toCursorTime(value) !== null),
  file_path: z.string().nullable(),
  matched: z.array(z.string()),
  // USE-136: the sealed values, and the two titles apart, so the title is
  // picked here once each is open. The function's `title`, the two already
  // picked, is for the deployment before this one, and is not read. A
  // sealed note comes whole, and only for a note. Every one must be there,
  // null or not: a database without USE-136's migration answers its old ten
  // columns, and the search then fails, as home and the item page do there,
  // where otherwise every row would quietly lose its title.
  source_url_sealed: z.string().nullable(),
  user_note_sealed: z.string().nullable(),
  owner_title: z.string().nullable(),
  owner_title_sealed: z.string().nullable(),
  ai_title: z.string().nullable(),
  title_sealed: z.string().nullable(),
});

type Row = z.infer<typeof rowSchema>;

/** `timeoutMs` from now, as a promise that never rejects, and the way to stop the clock. */
function deadline(timeoutMs: number): { passed: Promise<"timeout">; clear(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const passed = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  return { passed, clear: () => clearTimeout(timer) };
}

function usableVector(result: EmbedResult | null): result is EmbedResult {
  const vector = result?.embedding;
  return (
    Array.isArray(vector) &&
    vector.length >= 1 &&
    vector.length <= MAX_VECTOR_LENGTH &&
    vector.every((value) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_VECTOR_VALUE)
  );
}

/** Whether the user may still cause a query embedding today. Any doubt is a no: the cap exists to bound cost. */
async function underCap(supabase: SupabaseClient, userId: string, cap: number, today: string): Promise<"yes" | "capped" | "skipped"> {
  try {
    const { data, error } = await supabase
      .from("usage")
      .select("search_embeddings")
      .eq("user_id", userId)
      .eq("day", today)
      .abortSignal(AbortSignal.timeout(COUNTER_TIMEOUT_MS));
    if (error || !Array.isArray(data)) return "skipped";
    // No row yet today means nothing counted yet.
    const used = data.length === 0 ? 0 : (data[0] as { search_embeddings?: unknown }).search_embeddings;
    if (typeof used !== "number" || !Number.isFinite(used)) return "skipped";
    return used >= cap ? "capped" : "yes";
  } catch {
    return "skipped";
  }
}

type Embedded =
  | { outcome: "ok"; vector: EmbedResult }
  | { outcome: "failed"; vector: null }
  // `tokens` settles when the late call ends: what the provider reported, or
  // 0 if it failed or was stopped. It never rejects.
  | { outcome: "timeout"; vector: null; tokens: Promise<number> };

/** What a call that missed the deadline cost, once it ends or LATE_EMBED_LIMIT_MS passes, whichever is first. */
function lateTokens(call: Promise<EmbedResult | null>, controller: AbortController, timeoutMs: number): Promise<number> {
  const limit = deadline(Math.max(0, LATE_EMBED_LIMIT_MS - timeoutMs));
  return Promise.race([call, limit.passed])
    .then(
      (answer) => (answer === "timeout" || !answer ? 0 : answer.tokens),
      () => 0,
    )
    .finally(() => {
      limit.clear();
      controller.abort();
    });
}

/**
 * The query's vector, or the reason there is none. One try, no retries, and
 * given up at the deadline whether or not the provider honours the signal.
 * A call given up at the deadline is not stopped there: the provider bills
 * it whatever happens, so it is left to finish, up to LATE_EMBED_LIMIT_MS,
 * for its token count. The error is dropped unread: a provider error holds
 * the request it failed on, which is the query.
 */
async function embedQuery(embedder: Embedder, query: string, timeoutMs: number): Promise<Embedded> {
  const controller = new AbortController();
  const limit = deadline(timeoutMs);
  let lateCall = false;
  try {
    const call = embedder.embed(query, { signal: controller.signal, maxRetries: 0 });
    // If the deadline wins, the call's own failure arrives later with nobody waiting for it.
    call.catch(() => {});
    const result = await Promise.race([call, limit.passed]);
    if (result === "timeout") {
      lateCall = true;
      return { outcome: "timeout", vector: null, tokens: lateTokens(call, controller, timeoutMs) };
    }
    return usableVector(result) ? { outcome: "ok", vector: result } : { outcome: "failed", vector: null };
  } catch {
    return { outcome: "failed", vector: null };
  } finally {
    limit.clear();
    // Stops a call that is still on its way once nobody is waiting for it.
    // A late call is stopped by lateTokens instead.
    if (!lateCall) controller.abort();
  }
}

/** Add one query embedding to the caller's own usage row. Never throws, and a failure does not fail the search. */
async function recordEmbedding(supabase: SupabaseClient, tokens: number): Promise<"ok" | "failed"> {
  const counted = Number.isInteger(tokens) && tokens > 0 ? Math.min(tokens, MAX_COUNTED_TOKENS) : 0;
  try {
    const { error } = await supabase.rpc("record_search_embedding", { p_tokens: counted }).abortSignal(AbortSignal.timeout(SEARCH_DB_TIMEOUT_MS));
    return error ? "failed" : "ok";
  } catch {
    return "failed";
  }
}

/** The floor and the strong mark passed to the database. `strong` is null when the meaning half is off. */
type Similarity = { min: number; strong: number | null };

/** What the words are found by: the query itself, or its fingerprints (USE-138). */
type Words = { query: string } | { fingerprints: QueryWords };

/** The database function for these words, and its arguments for them. */
function wordsCall(words: Words): [name: string, args: Record<string, unknown>] {
  if ("query" in words) return ["search_items", { p_query: words.query }];
  const { title, about, text, note, link } = words.fingerprints;
  return ["search_sealed_items", { p_title: title, p_about: about, p_text: text, p_note: note, p_link: link }];
}

/**
 * The rows for one query, or null when the database did not answer usefully.
 * `supabase.rpc` sends a POST, so the query travels in the request body. It
 * must never be made a GET (`{ get: true }`): the query would then be in an
 * address, and addresses are logged.
 */
async function callSearch(supabase: SupabaseClient, words: Words, vector: EmbedResult | null, similarity: Similarity): Promise<Row[] | null> {
  const [name, args] = wordsCall(words);
  try {
    const { data, error } = await supabase
      .rpc(name, {
        ...args,
        p_embedding: vector ? vector.embedding : null,
        p_embedding_model: vector ? vector.model : null,
        p_min_similarity: similarity.min,
        p_strong_similarity: similarity.strong,
        // One more than is shown, to learn whether more matched.
        p_limit: RESULT_LIMIT + 1,
      })
      .abortSignal(AbortSignal.timeout(SEARCH_DB_TIMEOUT_MS));
    // The error is dropped, not passed on: it could quote an argument.
    if (error) return null;
    const parsed = z.array(rowSchema).safeParse(data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * One result as the list shows it, its fields each in their one form, as on
 * home (src/lib/items/list.ts): the two titles, a link's address and a
 * note's text. A row whose fields can't be read becomes the fixed state,
 * which still says why it matched for the screen to leave unsaid.
 */
async function toSearchItem(row: Row, userId: string, key: ReadKey, writeLine: (line: string) => void): Promise<SearchItem> {
  const match = {
    in: MATCH_FIELDS.filter((field: MatchField) => row.matched.includes(field)),
    meaning: row.matched.includes("meaning"),
  };
  const opened = await openFields(
    row.id,
    {
      ownerTitle: { field: "item_content.owner_title", readable: row.owner_title, sealed: row.owner_title_sealed },
      title: { field: "item_content.title", readable: row.ai_title, sealed: row.title_sealed },
      sourceUrl: { field: "items.source_url", readable: row.kind === "link" ? row.source_url : null, sealed: row.kind === "link" ? row.source_url_sealed : null },
      note: { field: "items.user_note", readable: row.kind === "note" ? row.user_note : null, sealed: row.kind === "note" ? row.user_note_sealed : null },
    },
    key,
    writeLine,
  );
  if (isUnreadable(opened)) return { ...unreadableListItem({ id: row.id, kind: row.kind, status: row.status, skipAi: row.skip_ai, createdAt: row.created_at }), titleFrom: "kind", match };
  const source: ItemSource = {
    id: row.id,
    kind: row.kind,
    status: row.status,
    sourceUrl: opened.sourceUrl,
    note: opened.note,
    skipAi: row.skip_ai,
    createdAt: row.created_at,
    // The owner's title when they gave one (USE-50).
    title: opened.ownerTitle ?? opened.title,
  };
  // A picture is shown through the app's own image route; storage is not asked.
  return { ...toListItem(source, imageUrlOf(userId, row)), titleFrom: displayTitle(source).from, match };
}

export type SearchOptions = {
  meaning: Meaning;
  /** The database's current day, as `YYYY-MM-DD`. The usage counter is kept per day. */
  today: string;
  /**
   * Takes over the count of a query embedding that missed the deadline, so
   * the reply does not wait for it. It must keep the work alive after the
   * reply is sent (in the app, Next.js `after`, which holds a serverless
   * function open until it settles, within `maxDuration`). Called at most
   * once per search; the promise never rejects.
   */
  defer(counting: Promise<"ok" | "failed">): void;
  /** Writes the line for a row that can't be read (src/lib/items/unreadable.ts), which is not a search line. */
  writeLine(line: string): void;
  /**
   * How words are found: by today's readable stems, or by fingerprints made
   * with the account's key (USE-138). Set only by tests, until USE-137.
   */
  words?: "stems" | "fingerprints";
};

/**
 * The account's key for a search by fingerprints, or null for an account
 * that has none and so has nothing to find. A key that is refused or cannot
 * be read fails the search, as a failed database call does.
 */
async function searchKey(supabase: SupabaseClient, userId: string): Promise<AccountKey | null> {
  try {
    return await sessionAccountKey(supabase, userId, { create: false });
  } catch (error) {
    if (error instanceof ContentKeyError || error instanceof AccountKeyError || error instanceof KeyStoreError) throw new SearchBackendError();
    throw error;
  }
}

/** The meaning half is on and the daily embed cap is above 0: only then does a search read the counter and the ceiling. */
function settingsMayEmbed(meaning: Meaning): meaning is Extract<Meaning, { state: "on" }> {
  return meaning.state === "on" && meaning.settings.dailyEmbedCap > 0;
}

/**
 * Whether these settings let any search reach the embedding provider: the
 * meaning half is on, the daily embed cap is above 0, and so are the per-user
 * daily AI ceiling and the whole app's (USE-100). A ceiling of 0 stops every
 * call through `readOwnBudget`, whose verdict is "user" whatever was spent
 * (`spend >= ceiling`), or through the screens' "off". A user's own count,
 * spend or credit, or the whole app's ceiling, can still stop a call on a
 * given day; this says how search works when they do not. Settings shows its
 * line about searching from this (USE-55).
 */
export function queriesReachProvider(meaning: Meaning): boolean {
  return settingsMayEmbed(meaning) && meaning.budget.userCeilingUsd > 0 && meaning.budget.appCeilingUsd > 0;
}

/**
 * Search `userId`'s items for `query`. `supabase` must be the caller's own
 * client: row-level security then decides which rows exist, and the database
 * function reads the user from the session, not from an argument. Nothing in
 * `query` can widen the search. Throws `SearchBackendError` only when the
 * database fails, or, by fingerprints, when the account's key does; nothing
 * about the embedding model can fail a search.
 */
export async function searchItems(supabase: SupabaseClient, userId: string, query: string, options: SearchOptions): Promise<SearchRun> {
  const { meaning } = options;
  let words: Words = { query };
  let key = readKeyOnce(supabase, userId);
  if (options.words === "fingerprints") {
    // First, before any model is asked: without the key there is no search.
    const accountKey = await searchKey(supabase, userId);
    if (!accountKey) return { page: { items: [], more: false }, embed: "off", counted: null };
    words = { fingerprints: queryWords(accountKey, query) };
    key = async () => accountKey;
  }

  let embed: EmbedOutcome = meaning.state === "on" ? "off" : meaning.state;
  let vector: EmbedResult | null = null;
  let counting: Promise<"ok" | "failed"> | null = null;
  let deferred = false;
  let similarity: Similarity = { min: 1, strong: null };

  // With the cap at 0 no counter is read and no provider is called.
  if (settingsMayEmbed(meaning)) {
    similarity = { min: meaning.settings.minSimilarity, strong: meaning.settings.strongSimilarity };
    // The count cap and the money ceiling, read side by side. Either one says
    // no, or cannot be read, and no provider is called.
    const [allowed, own] = await Promise.all([
      underCap(supabase, userId, meaning.settings.dailyEmbedCap, options.today),
      readOwnBudget(supabase, meaning.budget, COUNTER_TIMEOUT_MS),
    ]);
    if (allowed !== "yes") {
      embed = allowed;
    } else if (!own) {
      embed = "skipped";
    } else if (own.creditOut) {
      // The worker recorded that the account cannot pay: a call would only be refused.
      embed = "credit_out";
    } else if (own.verdict !== "open") {
      embed = "ceiling";
    } else if (meaning.budget.appCeilingUsd === 0 || own.app === "ceiling" || own.app === "quota") {
      // USE-100: the whole app is at its ceiling, or the gateway's daily
      // budget refused: search answers by keyword, with no sign that it did.
      embed = "app_ceiling";
    } else {
      const embedded = await embedQuery(meaning.embedder, query, meaning.settings.embedTimeoutMs);
      embed = embedded.outcome;
      vector = embedded.vector;
      // The provider was called, so it is counted whatever came back, and
      // exactly once. An answer in time is counted beside the search and
      // waited for below, so it is not cut off when the reply is sent. A call
      // that missed the deadline is counted when it ends, with the tokens the
      // provider reports, by work that outlives the reply.
      if (embedded.outcome === "timeout") {
        options.defer(embedded.tokens.then((tokens) => recordEmbedding(supabase, tokens)));
        deferred = true;
      } else {
        counting = recordEmbedding(supabase, embedded.vector?.tokens ?? 0);
      }
    }
  }

  let rows = await callSearch(supabase, words, vector, similarity);
  if (!rows && vector) {
    // The call with a vector failed. Keyword results are still worth having.
    embed = "failed";
    rows = await callSearch(supabase, words, null, similarity);
  }
  const counted = counting ? await counting : deferred ? "deferred" : null;
  if (!rows) throw new SearchBackendError();

  // Today the account's key is read only if a row holds a sealed value, once
  // for the search. A key that can't be read fails the search, never turns it
  // into keyword-only or into the fixed state.
  const items: SearchItem[] = [];
  try {
    for (const row of rows.slice(0, RESULT_LIMIT)) items.push(await toSearchItem(row, userId, key, options.writeLine));
  } catch (error) {
    if (error instanceof KeyStoreError) throw new SearchBackendError();
    throw error;
  }
  return { page: { items, more: rows.length > RESULT_LIMIT }, embed, counted };
}
