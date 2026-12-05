import { itemDetailDeps } from "@/lib/items/deps";
import { handleRetry } from "@/lib/items/retry";

// One database call that queues at most one job. It starts no worker run.
export const maxDuration = 15;

export async function POST(request: Request, context: RouteContext<"/api/items/[id]/retry">): Promise<Response> {
  const { id } = await context.params;
  return handleRetry(request, id, itemDetailDeps);
}
