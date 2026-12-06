import { itemDetailDeps } from "@/lib/items/deps";
import { handleRetry } from "@/lib/items/retry";
import { startRunAfterReply } from "@/lib/worker/after-reply";

// The retry itself is one database call that queues at most one job. The
// limit is the worker route's because a retry that queued a job starts a
// worker run after its reply, inside this same function.
// `src/lib/worker/run.test.ts` checks it against the worker's limits.
export const maxDuration = 120;

/** True only for a retry that queued a new job, the one answer the retry limits count. */
async function queuedAJob(response: Response): Promise<boolean> {
  if (response.status !== 200) return false;
  try {
    const body: unknown = await response.clone().json();
    return typeof body === "object" && body !== null && (body as { result?: unknown }).result === "queued";
  } catch {
    return false;
  }
}

export async function POST(request: Request, context: RouteContext<"/api/items/[id]/retry">): Promise<Response> {
  const { id } = await context.params;
  const response = await handleRetry(request, id, itemDetailDeps);
  // Only a retry that queued a job starts a run. `already_pending` and
  // `ready` are not counted by the retry limits, so they must not start one
  // either; a refused retry (another account's item, a limit, a signed-out
  // caller) starts nothing (threat 33).
  if (await queuedAJob(response)) startRunAfterReply();
  return response;
}
