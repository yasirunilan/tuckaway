import { captureDeps } from "@/lib/capture/deps";
import { handleCaptureRequest } from "@/lib/capture/handlers";
import { warmUp } from "@/lib/capture/warm-up";
import { startRunAfterReply } from "@/lib/worker/after-reply";

// Capture itself is one insert, bounded by its 5-second backend timeouts. The
// limit is the worker route's because a capture that saved a new item starts
// a worker run after its reply, inside this same function.
// `src/lib/worker/run.test.ts` checks it against the worker's limits.
export const maxDuration = 120;

export async function POST(request: Request): Promise<Response> {
  const { response, startsRun } = await handleCaptureRequest(request, captureDeps);
  // Only a new item starts a run: not a repeat (200), not a refusal of any
  // kind, so a caller who is not let in cannot start one (threat 33), and not
  // an imported image, whose import's check starts runs instead (threat 104).
  // The run starts once the reply is on its way. It is here and not in the
  // capture core, which must never wait on the worker.
  if (startsRun) startRunAfterReply();
  return response;
}

/**
 * A warm-up (USE-172): the page sends one, with no cookie, when the add sheet
 * opens, and the share worker when a share arrives, so that this function has
 * started by the time the save comes. It takes no request: nothing it is sent
 * is read. HEAD is answered by the same function.
 */
export async function GET(): Promise<Response> {
  return warmUp();
}
