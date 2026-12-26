import postgres from "postgres";
import { inject } from "vitest";

const local = inject("supabase");

/**
 * The account's rows moved forward in time, all by the same amount, so that
 * the newest was saved a second ago and the rest keep their order and the
 * time between them. Returns how far they moved, in milliseconds. A row whose
 * saved time isn't a time ("infinity") stays as it is.
 *
 * A row's time words change as it ages, from "Just now" to "1 minute ago"
 * (src/lib/items/time.ts), and on a 320px phone or at 200% text its height
 * changes with them: a ready row with a one-line title is 145.6px at "Just
 * now" and 182px from "1 minute ago" at 320 by 640 and 200% (measured during
 * USE-172). Home reads its clock in 30 s steps, rounded down, on every draw
 * of the list (`useClock` in src/app/(app)/item-list.tsx), so it never reads
 * later than the real time, and its server draws with the time it read the
 * list at. So every row saved less than a minute ago says "Just now". A case
 * that moves its account's rows here just before it opens home sees the same
 * words on every row until its oldest row on screen is a minute old, however
 * long after the rows were made it runs (USE-352). Without it, a case could
 * start on one side of the change and end on the other.
 */
export async function savedJustNow(user: { id: string }): Promise<number> {
  const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
  try {
    const target = new Date(Date.now() - 1000);
    const moved = await sql<{ shift: number }[]>`
      update public.items
      set created_at = created_at + (${target}::timestamptz - newest.at)
      from (select max(created_at) as at from public.items where user_id = ${user.id} and isfinite(created_at)) as newest
      where user_id = ${user.id} and isfinite(created_at)
      returning (extract(epoch from (${target}::timestamptz - newest.at)) * 1000)::float8 as shift`;
    return moved[0]?.shift ?? 0;
  } finally {
    await sql.end();
  }
}
