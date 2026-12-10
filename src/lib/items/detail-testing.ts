import type { SupabaseClient } from "@supabase/supabase-js";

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

export function storedRow(change: Record<string, unknown> = {}): Record<string, unknown> {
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
  return { supabase: { from: () => query, storage } as unknown as SupabaseClient, calls };
}
