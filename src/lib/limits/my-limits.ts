import { z } from "zod";

import type { MyLimits } from "./limits";

// Reads what `my_limits()` answers, on the server. Apart from ./limits.ts,
// which the share worker runs too, and which so needs no package (USE-404).

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
// PostgREST sends a bigint as a number while it fits, and some drivers as text.
const bigCount = z.union([count, z.string().regex(/^\d{1,15}$/).transform(Number)]);

const row = z.object({
  items: bigCount,
  items_max: count,
  items_today: count,
  items_per_day: count,
  // Absent before USE-189's migration: the page then works as it did before.
  import_cap: count.nullish(),
  files_bytes: bigCount.nullable(),
  files_bytes_max: bigCount.nullable(),
  resets_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
});

/** One row of `my_limits()`, or null when it is not one. */
export function parseMyLimits(value: unknown): MyLimits | null {
  const parsed = row.safeParse(Array.isArray(value) ? value[0] : value);
  if (!parsed.success) return null;
  const data = parsed.data;
  return {
    items: data.items,
    itemsMax: data.items_max,
    itemsToday: data.items_today,
    itemsPerDay: data.items_per_day,
    importCap: data.import_cap ?? null,
    filesBytes: data.files_bytes,
    filesBytesMax: data.files_bytes_max,
    resetsAt: new Date(Date.parse(data.resets_at)).toISOString(),
  };
}
