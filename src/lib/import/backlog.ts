import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

// Imported images still waiting to be read (USE-24). Home folds them into one
// row, and the import page says how many are still being read. Read with the
// owner's own client: `import_backlog` runs with the caller's rights.

export type ImportBacklog = {
  /** Imported images waiting to be read. */
  waiting: number;
  /** All images of the imports those belong to. */
  total: number;
  /** When the newest of those imports started. */
  latest: string;
};

const row = z.object({ waiting: z.number().int().nonnegative(), total: z.number().int().nonnegative(), latest: z.string().nullable() });

const TIMEOUT_MS = 5000;

/**
 * Every imported image of the caller's still waiting, for the import check's
 * estimate (USE-56): 0 when none waits, and null only when it could not be
 * read, so the check can tell the two apart. The same call as below, with
 * the caller's own session and no argument.
 */
export async function readImportsWaiting(supabase: SupabaseClient): Promise<number | null> {
  try {
    const { data, error } = await supabase.rpc("import_backlog").abortSignal(AbortSignal.timeout(TIMEOUT_MS));
    if (error) return null;
    const parsed = z.array(row).max(1).safeParse(data);
    if (!parsed.success) return null;
    return parsed.data[0]?.waiting ?? 0;
  } catch {
    return null;
  }
}

/** Null when nothing waits, undefined when it could not be read: home then keeps the row it has (USE-154). Never throws. */
export async function readImportBacklog(supabase: SupabaseClient): Promise<ImportBacklog | null | undefined> {
  try {
    const { data, error } = await supabase.rpc("import_backlog").abortSignal(AbortSignal.timeout(TIMEOUT_MS));
    if (error) return undefined;
    const parsed = z.array(row).max(1).safeParse(data);
    if (!parsed.success) return undefined;
    const found = parsed.data[0];
    if (!found || found.waiting === 0) return null;
    return found.latest === null ? undefined : { waiting: found.waiting, total: found.total, latest: found.latest };
  } catch {
    return undefined;
  }
}
