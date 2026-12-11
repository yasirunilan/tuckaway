import type { SupabaseClient } from "@supabase/supabase-js";

import { bytesForDatabase, newWrappedCandidate, openAccountKey, type AccountKey, type WrappedKey } from "@/lib/crypto";

// A stand-in for the user's database client in the search unit tests. It
// answers the calls search makes (the account's key, the usage counter, the
// database functions) from a script, and records what it was asked. Search
// asks storage for nothing since USE-130: any storage call is recorded and
// fails.

type Answer = { data: unknown; error: { code: string; message: string } | null };

export type Script = {
  /** Rows of the usage read, or an error, or a function that throws. */
  usage?: Answer | (() => Answer);
  /** One answer per call to `search_sealed_items`, in order. The last one repeats. */
  search?: (Answer | (() => Answer))[];
  /** The account's row in `account_keys`. Unset: `stubKey`'s. */
  key?: Answer;
  record?: Answer | (() => Answer);
  /** The answer of `ai_budget_for_me`: the caller's own counts and the credit bit. Unset: nothing spent, credit not run out. */
  budget?: Answer | (() => Answer);
};

/** `ai_budget_for_me` with both ceilings far off. */
export const OPEN_BUDGET: Answer = { data: [{ input_tokens: 0, output_tokens: 0, embedding_tokens: 0, credit_out: false, app_paused: false, app_held_imports: false, app_quota: false }], error: null };

export type Calls = {
  usage: { filters: [string, unknown][] }[];
  search: { args: Record<string, unknown>; options: unknown }[];
  /** The filters of each read of `account_keys`. */
  key: [string, unknown][][];
  record: { args: Record<string, unknown> }[];
  budget: { args: unknown }[];
  /** Every storage method called. */
  storage: string[];
};

const OK: Answer = { data: [], error: null };

const madeUpKeys = new Map<string, WrappedKey>();

/** The stored row of an account's made-up key: the same one for the whole test file. */
function madeUpKeyRow(userId: string): WrappedKey {
  const stored = madeUpKeys.get(userId) ?? newWrappedCandidate(userId);
  madeUpKeys.set(userId, stored);
  return stored;
}

/** The made-up key that the stub gives an account, unless the script sets its own. */
export function stubKey(userId: string): AccountKey {
  return openAccountKey(userId, madeUpKeyRow(userId));
}

function keyAnswer(filters: [string, unknown][]): Answer {
  const { kekId, wrapped } = madeUpKeyRow(filters.find(([column]) => column === "user_id")?.[1] as string);
  return { data: { kek_id: kekId, wrapped: bytesForDatabase(wrapped) }, error: null };
}

function settle(answer: Answer | (() => Answer) | undefined): Promise<Answer> {
  try {
    return Promise.resolve(typeof answer === "function" ? answer() : (answer ?? OK));
  } catch (error) {
    return Promise.reject(error);
  }
}

export function stubClient(script: Script = {}): { client: SupabaseClient; calls: Calls } {
  const calls: Calls = { usage: [], search: [], key: [], record: [], budget: [], storage: [] };
  const client = {
    from(table: string) {
      if (table === "account_keys") {
        const filters: [string, unknown][] = [];
        calls.key.push(filters);
        const read = {
          select: () => read,
          eq(column: string, value: unknown) {
            filters.push([column, value]);
            return read;
          },
          abortSignal: () => read,
          maybeSingle: () => settle(script.key ?? keyAnswer(filters)),
        };
        return read;
      }
      if (table !== "usage") throw new Error(`search read the table ${table}`);
      const call = { filters: [] as [string, unknown][] };
      calls.usage.push(call);
      const query = {
        select: () => query,
        eq(column: string, value: unknown) {
          call.filters.push([column, value]);
          return query;
        },
        abortSignal: () => settle(script.usage),
      };
      return query;
    },
    rpc(name: string, args: Record<string, unknown>, options?: unknown) {
      if (name === "search_sealed_items") {
        const answers = script.search ?? [OK];
        const answer = answers[Math.min(calls.search.length, answers.length - 1)];
        calls.search.push({ args, options });
        return { abortSignal: () => settle(answer) };
      }
      if (name === "record_search_embedding") {
        calls.record.push({ args });
        return { abortSignal: () => settle(script.record) };
      }
      if (name === "ai_budget_for_me") {
        calls.budget.push({ args });
        return { abortSignal: () => settle(script.budget ?? OPEN_BUDGET) };
      }
      throw new Error(`search called the function ${name}`);
    },
    storage: {
      from: () =>
        new Proxy(
          {},
          {
            get: (_target, method) => async () => {
              calls.storage.push(String(method));
              throw new Error("storage was asked");
            },
          },
        ),
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

/** A row as `search_sealed_items` returns it. */
export function row(change: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(),
    kind: "note",
    status: "ready",
    source_url: null,
    user_note: "a note",
    skip_ai: false,
    created_at: "2026-12-05T11:00:00+00:00",
    file_path: null,
    matched: ["note"],
    source_url_sealed: null,
    user_note_sealed: null,
    owner_title: null,
    owner_title_sealed: null,
    ai_title: null,
    title_sealed: null,
    ...change,
  };
}
