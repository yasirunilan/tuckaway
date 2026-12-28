import type { SupabaseClient } from "@supabase/supabase-js";

import { bytesForDatabase, newWrappedCandidate, openAccountKey, sealText, type AccountKey, type WrappedKey } from "@/lib/crypto";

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

/** The account the search tests sign in as, whose key `row` seals with. */
export const ROW_OWNER = "11111111-1111-4111-8111-111111111111";

/**
 * A row as `search_sealed_items` returns it since USE-209: sealed values
 * only. A link's `source_url`, a note's `user_note`, `owner_title`,
 * `ai_title` and a link's `shared_title` given in `change` are sealed with
 * `stubKey(owner)` for the row's own id, as the app stores them; null leaves
 * the sealed column null.
 */
export function row(change: Record<string, unknown> = {}, owner: string = ROW_OWNER) {
  const { source_url = null, user_note = "a note", owner_title = null, ai_title = null, shared_title = null, ...rest } = change;
  const id = (rest.id as string | undefined) ?? crypto.randomUUID();
  const key = stubKey(owner);
  const seal = (field: "items.source_url" | "items.user_note" | "items.shared_title" | "item_content.owner_title" | "item_content.title", value: unknown) =>
    typeof value === "string" ? sealText(key, field, id, value) : null;
  return {
    id,
    kind: "note",
    status: "ready",
    skip_ai: false,
    created_at: "2026-12-05T11:00:00+00:00",
    file_path: null,
    small_file_path: null,
    matched: ["note"],
    source_url_sealed: seal("items.source_url", source_url),
    user_note_sealed: seal("items.user_note", user_note),
    owner_title_sealed: seal("item_content.owner_title", owner_title),
    title_sealed: seal("item_content.title", ai_title),
    read_failure: null,
    shared_title_sealed: seal("items.shared_title", shared_title),
    ...rest,
  };
}

/**
 * A row as `search_sealed_items` returned it before USE-143's push: the
 * readable columns beside the sealed ones. Here the readable ones hold text
 * and the sealed ones are null, as no row of the hosted project does.
 */
export function rowBeforePush(change: Record<string, unknown> = {}) {
  return {
    ...row({ user_note: null }),
    source_url: "https://readable.example/before-push",
    user_note: "readable note before the push",
    owner_title: "readable owner title before the push",
    ai_title: "readable title before the push",
    ...change,
  };
}
