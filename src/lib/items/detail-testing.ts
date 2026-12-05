import type { SupabaseClient } from "@supabase/supabase-js";

// A stand-in for the user's own database and storage client, for the unit
// tests of the item code. It records every call, so a test can say what was
// asked for and, as often, that nothing was.

export const USER = "11111111-1111-4111-8111-111111111111";
export const OTHER = "22222222-2222-4222-8222-222222222222";
export const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
export const STORAGE = "http://127.0.0.1:54321";

export type Calls = {
  /** Database reads made. */
  reads: number;
  columns: string[];
  filters: string[];
  limit?: number;
  /** Every storage signing call: the path and the lifetime asked for. */
  signed: { path: string; seconds: number }[];
};

export type FakeOptions = {
  /** The rows the read returns, or an error whose message quotes private text. */
  rows?: unknown[] | Error;
  /** What storage answers: a link, an error that names a path, or a thrown error. */
  storage?: "ok" | "error" | "missing" | "throws" | { signedUrl: string };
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
  const calls: Calls = { reads: 0, columns: [], filters: [], signed: [] };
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
  const storage = {
    from: () => ({
      createSignedUrl: async (path: string, seconds: number) => {
        calls.signed.push({ path, seconds });
        const answer = options.storage ?? "ok";
        if (answer === "throws") throw new Error(`storage failed for ${path}`);
        // A failure that is not "no such file", though its message says so: only the status is read.
        if (answer === "error") return { data: null, error: { message: `Object not found: ${path}`, status: 500, statusCode: "500" } };
        // As the storage service answers for a file it does not have.
        if (answer === "missing") return { data: null, error: { message: `Object not found: ${path}`, status: 400, statusCode: "404" } };
        if (answer === "ok") return { data: { signedUrl: `${STORAGE}/storage/v1/object/sign/items/${path}?token=signed-token-value` }, error: null };
        return { data: answer, error: null };
      },
    }),
  };
  return { supabase: { from: () => query, storage } as unknown as SupabaseClient, calls };
}
