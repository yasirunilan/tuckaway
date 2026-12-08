import { handleAnalyze } from "@/lib/items/analyze";
import { itemDetailDeps } from "@/lib/items/deps";
import { startRunAfterReply } from "@/lib/worker/after-reply";

// "Analyze this" (USE-61) is one database call that queues at most one job.
// The limit is the worker route's because an analyze that queued a job
// starts a worker run after its reply, inside this same function.
// `src/lib/worker/run.test.ts` checks it against the worker's limits.
export const maxDuration = 120;

/** True only for an analyze that queued a new job, the one answer the limits count. */
async function queuedAJob(response: Response): Promise<boolean> {
  if (response.status !== 200) return false;
  try {
    const body: unknown = await response.clone().json();
    return typeof body === "object" && body !== null && (body as { result?: unknown }).result === "queued";
  } catch {
    return false;
  }
}

export async function POST(request: Request, context: RouteContext<"/api/items/[id]/analyze">): Promise<Response> {
  const { id } = await context.params;
  const response = await handleAnalyze(request, id, itemDetailDeps);
  // Only an analyze that queued a job starts a run. `already_pending`,
  // `ready` and `failed` queued nothing and are not counted, so they must not
  // start one either; a refused analyze (another account's item, the
  // setting, a limit, a signed-out caller) starts nothing (threat 33).
  if (await queuedAJob(response)) startRunAfterReply();
  return response;
}
