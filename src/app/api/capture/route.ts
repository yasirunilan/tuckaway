import { captureDeps } from "@/lib/capture/deps";
import { handleCapture } from "@/lib/capture/handlers";

// Capture is one insert. Anything that takes longer than this is a fault.
export const maxDuration = 10;

export async function POST(request: Request): Promise<Response> {
  const response = await handleCapture(request, captureDeps);
  // WORKER TRIGGER (USE-26): start a worker run here with `after()` from
  // next/server, once the reply is on its way. It belongs in this file and not
  // in the capture core, which must never wait on the worker.
  return response;
}
