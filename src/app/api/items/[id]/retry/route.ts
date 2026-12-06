import { itemDetailDeps } from "@/lib/items/deps";
import { handleRetry } from "@/lib/items/retry";
import { startRunAfterReply } from "@/lib/worker/after-reply";

// The retry itself is one database call that queues at most one job. The
// limit is the worker route's because an accepted retry starts a worker run
// after its reply, inside this same function.
// `src/lib/worker/run.test.ts` checks it against the worker's limits.
export const maxDuration = 120;

export async function POST(request: Request, context: RouteContext<"/api/items/[id]/retry">): Promise<Response> {
  const { id } = await context.params;
  const response = await handleRetry(request, id, itemDetailDeps);
  // Only an accepted retry starts a run; a refused one (another account's
  // item, a limit, a signed-out caller) starts nothing (threat 33).
  if (response.ok) startRunAfterReply();
  return response;
}
