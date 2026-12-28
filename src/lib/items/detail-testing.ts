import type { SupabaseClient } from "@supabase/supabase-js";

import { bytesForDatabase, newWrappedCandidate, openAccountKey, sealList, sealText, type AccountKey, type ListField, type TextField, type WrappedKey } from "@/lib/crypto";

// A stand-in for the user's own database and storage client, for the unit
// tests of the item code. It records every call, so a test can say what was
// asked for and, as often, that nothing was.

export const USER = "11111111-1111-4111-8111-111111111111";
export const OTHER = "22222222-2222-4222-8222-222222222222";
export const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";

export type Calls = {
  /** Database reads made. */
  reads: number;
  columns: string[];
  filters: string[];
  limit?: number;
  /**
   * Every storage call, by method name. The item endpoints make none since
   * USE-130: a picture is shown through the image route, and no link is signed.
   */
  storage: string[];
};

export type FakeOptions = {
  /** The rows the read returns, or an error whose message quotes private text. */
  rows?: unknown[] | Error;
};

/** An item with its content opened, as `toItemDetail` takes it. */
export function openedRow(change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID,
    kind: "link",
    status: "ready",
    source_url: "https://example.com/page",
    user_note: "my note",
    skip_ai: false,
    created_at: "2026-11-12T14:05:09.5+00:00",
    file_path: null,
    item_content: { title: "A title", summary: "A summary", tags: ["one", "two"], extracted_text: "page text" },
    ...change,
  };
}

const wrappedKeys = new Map<string, WrappedKey>();

function wrappedKeyOf(userId: string): WrappedKey {
  const stored = wrappedKeys.get(userId) ?? newWrappedCandidate(userId);
  wrappedKeys.set(userId, stored);
  return stored;
}

/** The made-up key of `userId`'s account: the same for the whole test file, and what the fake's `account_keys` row opens to. */
export function itemKey(userId: string = USER): AccountKey {
  return openAccountKey(userId, wrappedKeyOf(userId));
}

const ITEM_TEXT: Record<string, TextField> = { source_url: "items.source_url", final_url: "items.final_url", user_note: "items.user_note", shared_title: "items.shared_title" };
const CONTENT_TEXT: Record<string, TextField> = {
  title: "item_content.title",
  summary: "item_content.summary",
  extracted_text: "item_content.extracted_text",
  owner_title: "item_content.owner_title",
};
const CONTENT_LIST: Record<string, ListField> = { tags: "item_content.tags", owner_tags_added: "item_content.owner_tags_added", owner_tags_removed: "item_content.owner_tags_removed" };

/**
 * `row`, opened, as the database stores it since USE-143: each content value
 * sealed with `key` (the made-up key of USER's account unless given) for the row's own id, under its sealed
 * column's name, and no readable column. An empty tag list is no list.
 */
export function sealRow(row: Record<string, unknown>, key: AccountKey = itemKey(USER)): Record<string, unknown> {
  const id = String(row.id);
  const sealed: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(row)) {
    if (name in ITEM_TEXT) sealed[`${name}_sealed`] = typeof value === "string" ? sealText(key, ITEM_TEXT[name], id, value) : null;
    else if (name === "item_content") {
      const contents = value as Record<string, unknown> | Record<string, unknown>[] | null;
      sealed[name] = Array.isArray(contents) ? contents.map(sealContent) : contents && sealContent(contents);
    }
    else sealed[name] = value;
  }
  function sealContent(content: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(content)) {
      if (name in CONTENT_TEXT) out[`${name}_sealed`] = typeof value === "string" ? sealText(key, CONTENT_TEXT[name], id, value) : null;
      else if (name in CONTENT_LIST) out[`${name}_sealed`] = Array.isArray(value) && (value.length > 0 || name !== "tags") ? sealList(key, CONTENT_LIST[name], id, value as string[]) : null;
      else out[name] = value;
    }
    return out;
  }
  return sealed;
}

/** An item as the database sends it: `openedRow(change)`, sealed. */
export function storedRow(change: Record<string, unknown> = {}): Record<string, unknown> {
  return sealRow(openedRow(change));
}

/** The answer of the account's `account_keys` read, as the session's key reader makes it. */
export function keysTable(): { select: () => unknown } {
  let userId = "";
  const read = {
    select: () => read,
    eq: (_column: string, value: string) => ((userId = value), read),
    abortSignal: () => read,
    maybeSingle: async () => {
      const { kekId, wrapped } = wrappedKeyOf(userId);
      return { data: { kek_id: kekId, wrapped: bytesForDatabase(wrapped) }, error: null };
    },
  };
  return read;
}

export function fakeSupabase(options: FakeOptions = {}): { supabase: SupabaseClient; calls: Calls } {
  const calls: Calls = { reads: 0, columns: [], filters: [], storage: [] };
  const rows = options.rows ?? [storedRow()];
  const query = {
    select: (columns: string) => (calls.columns.push(columns), query),
    eq: (column: string, value: string) => (calls.filters.push(`${column}=${value}`), query),
    limit: (count: number) => ((calls.limit = count), query),
    abortSignal: async () => {
      calls.reads += 1;
      return rows instanceof Error ? { data: null, error: { message: rows.message, code: "XX000" } } : { data: rows, error: null };
    },
  };
  // Any storage method is recorded and fails, so a call that should not be
  // made shows in `calls.storage` and cannot quietly succeed.
  const bucket = new Proxy(
    {},
    {
      get: (_target, method) => async () => {
        calls.storage.push(String(method));
        throw new Error("storage was asked");
      },
    },
  );
  const storage = { from: () => bucket };
  return { supabase: { from: (table: string) => (table === "account_keys" ? keysTable() : query), storage } as unknown as SupabaseClient, calls };
}
