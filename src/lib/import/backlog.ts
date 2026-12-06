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

/** Null when nothing waits, and when it could not be read: either way there is no row to show. */
export async function readImportBacklog(supabase: SupabaseClient): Promise<ImportBacklog | null> {
  try {
    const { data, error } = await supabase.rpc("import_backlog").abortSignal(AbortSignal.timeout(TIMEOUT_MS));
    if (error) return null;
    const parsed = z.array(row).safeParse(data);
    const found = parsed.success ? parsed.data[0] : undefined;
    if (!found || found.waiting === 0 || found.latest === null) return null;
    return { waiting: found.waiting, total: found.total, latest: found.latest };
  } catch {
    return null;
  }
}
