import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { inject } from "vitest";

import { TOKENIZER_VERSION } from "@/lib/search/words";
import { enrichNote } from "@/lib/worker/enrichers/note";
import type { EnricherRegistry } from "@/lib/worker/enrichers/types";

import { admin, sealedItem, type TestUser } from "./helpers";

// For times set by the database's own clock, which the queue compares them
// with, so "due" and "locked N seconds ago" hold however far this machine's
// clock is from the database's. The database API takes only literal values,
// so these go as the database owner on a direct connection. It connects only
// when used, and never keeps the test process alive.
const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {}, unref_sockets: true });

/**
 * A worker that handles notes only. The tests of the queue and the worker
 * loop count jobs exactly, and every test user also owns a seeded link item;
 * with this the link jobs stay queued and no test fetches a page.
 * `link.test.ts` runs links, with a fake network.
 */
export const NOTES_ONLY: EnricherRegistry = { note: enrichNote };

export type JobRow = {
  id: string;
  user_id: string;
  item_id: string;
  kind: string;
  status: string;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_at: string | null;
  lock_token: string | null;
  last_error: string | null;
  /** Wrong-setting answers counted as the item's (USE-52). */
  config_answers: number;
  updated_at: string;
};

export type Claimed = {
  job_id: string;
  user_id: string;
  item_id: string;
  kind: string;
  attempts: number;
  max_attempts: number;
  lock_token: string;
};

/** Save a note for a user. The insert trigger queues its job. */
export async function addNote(user: TestUser, text: string): Promise<{ itemId: string; jobId: string }> {
  // Sealed with the account's own key, as the app saves it (USE-143).
  const item = await admin.from("items").insert(await sealedItem({ user_id: user.id, kind: "note", user_note: text })).select("id").single();
  if (item.error) throw new Error(`add note: ${item.error.message}`);
  const job = await getJobForItem(item.data.id);
  return { itemId: item.data.id, jobId: job.id };
}

export async function getJobForItem(itemId: string): Promise<JobRow> {
  const { data, error } = await admin.from("jobs").select("*").eq("item_id", itemId).single();
  if (error) throw new Error(`job for item: ${error.message}`);
  return data as JobRow;
}

export async function getJob(jobId: string): Promise<JobRow> {
  const { data, error } = await admin.from("jobs").select("*").eq("id", jobId).single();
  if (error) throw new Error(`job: ${error.message}`);
  return data as JobRow;
}

export async function itemStatus(itemId: string): Promise<string> {
  const { data, error } = await admin.from("items").select("status").eq("id", itemId).single();
  if (error) throw new Error(`item status: ${error.message}`);
  return data.status;
}

/** Why a failed item couldn't be read (USE-207): one fixed value, or null. */
export async function itemReadFailure(itemId: string): Promise<string | null> {
  const { data, error } = await admin.from("items").select("read_failure").eq("id", itemId).single();
  if (error) throw new Error(`item read failure: ${error.message}`);
  return data.read_failure;
}

/** Claim note jobs through the database function, as the worker does. */
export async function claim(overrides: Partial<Record<"p_limit" | "p_global_max" | "p_per_user_max" | "p_visibility_seconds", number>> & { p_item_kinds?: string[] } = {}): Promise<Claimed[]> {
  const { data, error } = await admin.rpc("claim_jobs", {
    p_limit: 20,
    p_global_max: 20,
    p_per_user_max: 20,
    p_visibility_seconds: 300,
    p_item_kinds: ["note"],
    ...overrides,
  });
  if (error) throw new Error(`claim_jobs: ${error.message}`);
  return data as Claimed[];
}

/** Bytes of a sealed value's shape, which no key opens: for tests of the queue, which never look inside. */
export const SEALED_SHAPE = `\\x01${"00".repeat(28)}`;

/** `capture_with_token`'s arguments: a note in the shape it is stored in, unless `change` says otherwise. */
export const tokenSaveArgs = (tokenHash: string, change: Record<string, unknown> = {}) => ({
  p_token_hash: tokenHash,
  p_id: randomUUID() as string,
  p_kind: "note",
  p_source_url_sealed: null,
  p_file_path: null,
  p_user_note_sealed: SEALED_SHAPE,
  p_own_words: [],
  p_words_version: TOKENIZER_VERSION,
  p_skip_ai: false,
  p_daily_cap: 500,
  ...change,
});

/** What a job hands `complete_enrich_job` for a description, for an item whose owner never corrected it. */
export const completeArgs = (job: Pick<Claimed, "job_id" | "user_id" | "lock_token">, overrides: Record<string, unknown> = {}) => ({
  p_job_id: job.job_id,
  p_user_id: job.user_id,
  p_lock_token: job.lock_token,
  p_store_content: true,
  p_title_sealed: SEALED_SHAPE,
  p_summary_sealed: SEALED_SHAPE,
  p_item_type_sealed: SEALED_SHAPE,
  p_tags_sealed: SEALED_SHAPE,
  p_extracted_text_sealed: null,
  p_final_url_sealed: null,
  p_model: "test/describe",
  p_own_words: [],
  p_head_words: [],
  p_text_words: [],
  p_words_version: TOKENIZER_VERSION,
  p_owner_changed_at: null,
  p_embedding: [0.6, 0.8],
  p_embedding_model: "test/embed",
  p_ai_input_tokens: 100,
  p_ai_output_tokens: 20,
  p_embedding_tokens: 7,
  ...overrides,
});

/** `complete_enrich_job` as SQL, for a test that needs it inside a transaction of its own: its answer. */
export async function completeIn(tx: postgres.Sql | postgres.TransactionSql, args: ReturnType<typeof completeArgs>): Promise<string> {
  const bytes = (value: string | null) => (value === null ? null : Buffer.from(value.slice(2), "hex"));
  const [row] = await tx`
    select public.complete_enrich_job(
      p_job_id => ${args.p_job_id}, p_user_id => ${args.p_user_id}, p_lock_token => ${args.p_lock_token}, p_store_content => ${args.p_store_content},
      p_title_sealed => ${bytes(args.p_title_sealed)}, p_summary_sealed => ${bytes(args.p_summary_sealed)}, p_item_type_sealed => ${bytes(args.p_item_type_sealed)},
      p_tags_sealed => ${bytes(args.p_tags_sealed)}, p_extracted_text_sealed => ${bytes(args.p_extracted_text_sealed)}, p_final_url_sealed => null, p_model => ${args.p_model},
      p_own_words => ${args.p_own_words}::int4[], p_head_words => ${args.p_head_words}::int4[], p_text_words => ${args.p_text_words}::int4[],
      p_words_version => ${args.p_words_version}::smallint, p_owner_changed_at => null,
      p_embedding => ${args.p_embedding}::double precision[], p_embedding_model => ${args.p_embedding_model},
      p_ai_input_tokens => ${args.p_ai_input_tokens}, p_ai_output_tokens => ${args.p_ai_output_tokens}, p_embedding_tokens => ${args.p_embedding_tokens}) as answer`;
  return row.answer as string;
}

/** `correct_item`'s arguments, apart from the item's, for an owner who changed nothing of an item with no content row. */
export const NO_CORRECTION = {
  p_owner_title_sealed: null,
  p_owner_tags_added_sealed: null,
  p_owner_tags_removed_sealed: null,
  p_head_words: [],
  p_words_version: TOKENIZER_VERSION,
  p_expected_updated_at: null,
  p_expected_owner_changed_at: null,
};

export const failArgs = (job: Pick<Claimed, "job_id" | "user_id" | "lock_token">, overrides: Record<string, unknown> = {}) => ({
  p_job_id: job.job_id,
  p_user_id: job.user_id,
  p_lock_token: job.lock_token,
  p_error_code: "ai_error",
  p_retryable: true,
  p_ai_input_tokens: 0,
  p_ai_output_tokens: 0,
  p_embedding_tokens: 0,
  ...overrides,
});

/** Make a queued job due now, as if its wait had passed. */
export async function makeDue(jobId: string) {
  const updated = await sql`update public.jobs set run_after = now() - interval '1 second' where id = ${jobId}`;
  if (updated.count !== 1) throw new Error("make due: no such job");
}

/** Age a running job's lock, as if its worker had died that long ago. */
export async function ageLock(jobId: string, seconds: number) {
  const updated = await sql`update public.jobs set locked_at = now() - make_interval(secs => ${seconds}) where id = ${jobId}`;
  if (updated.count !== 1) throw new Error("age lock: no such job");
}

const OWNED = [
  ["items", "id"],
  ["item_content", "item_id"],
  ["item_embeddings", "item_id"],
  ["jobs", "id"],
  ["usage", "day"],
  ["capture_tokens", "id"],
] as const;

/** Every row a user owns, as text, to prove that nothing of theirs changed. */
export async function snapshot(user: TestUser): Promise<string> {
  const tables: Record<string, unknown> = {};
  for (const [table, order] of OWNED) {
    const { data, error } = await admin.from(table).select("*").eq("user_id", user.id).order(order);
    if (error) throw new Error(`snapshot ${table}: ${error.message}`);
    tables[table] = data;
  }
  return JSON.stringify(tables);
}

/** A user's counters, summed over all days so a run that crosses midnight still adds up. */
export async function usageTotal(user: TestUser) {
  const { data, error } = await admin
    .from("usage")
    .select("captures, ai_input_tokens, ai_output_tokens, embedding_tokens")
    .eq("user_id", user.id);
  if (error) throw new Error(`usage: ${error.message}`);
  return (data ?? []).reduce(
    (sum, row) => ({
      captures: sum.captures + row.captures,
      input: sum.input + Number(row.ai_input_tokens),
      output: sum.output + Number(row.ai_output_tokens),
      embedding: sum.embedding + Number(row.embedding_tokens),
    }),
    { captures: 0, input: 0, output: 0, embedding: 0 },
  );
}

/** Remove the notes a test added, and with them their jobs and results. */
export async function deleteNotes(...users: (TestUser | undefined)[]) {
  for (const user of users) {
    if (!user) continue;
    const { error } = await admin.from("items").delete().eq("user_id", user.id).eq("kind", "note");
    if (error) throw new Error(`delete notes: ${error.message}`);
  }
}
