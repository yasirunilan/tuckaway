import { captureDeps } from "@/lib/capture/deps";
import { handleCapture } from "@/lib/capture/handlers";
import { startRunAfterReply } from "@/lib/worker/after-reply";

// Capture itself is one insert, bounded by its 5-second backend timeouts. The
// limit is the worker route's because a capture that saved a new item starts
// a worker run after its reply, inside this same function.
// `src/lib/worker/run.test.ts` checks it against the worker's limits.
export const maxDuration = 120;

export async function POST(request: Request): Promise<Response> {
  const response = await handleCapture(request, captureDeps);
  // Only a new item starts a run: not a repeat (200), and not a refusal of
  // any kind, so a caller who is not let in cannot start one (threat 33).
  // The run starts once the reply is on its way. It is here and not in the
  // capture core, which must never wait on the worker.
  if (response.status === 201) startRunAfterReply();
  return response;
}
