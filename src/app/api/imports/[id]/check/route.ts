import { importDeps } from "@/lib/import/deps";
import { handleCheckImport } from "@/lib/import/handlers";
import { startRunAfterReply } from "@/lib/worker/after-reply";

// The check itself is one database call. The limit is the worker route's
// because a check the database counted starts a worker run after its reply,
// inside this same function. `src/lib/worker/run.test.ts` checks it against
// the worker's limits.
export const maxDuration = 120;

export async function POST(request: Request, context: RouteContext<"/api/imports/[id]/check">): Promise<Response> {
  const { id } = await context.params;
  const { response, startsRun } = await handleCheckImport(request, id, importDeps);
  // Only a check the database counted starts a run: the caller's own import
  // has a pending item, and today's 300 are not used up (threat 104). Any
  // refusal, another account's import included, starts nothing.
  if (startsRun) startRunAfterReply();
  return response;
}
