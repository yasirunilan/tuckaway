import { connection } from "next/server";

import { itemStatusDeps } from "@/lib/items/deps";
import { handleStatus } from "@/lib/items/status-handler";

// Home's ask about its waiting rows (USE-336): one read of the asked rows, as
// the list reads them, that opens only the finished ones. This static segment
// is matched before `[id]`.
export const maxDuration = 15;

export async function GET(request: Request): Promise<Response> {
  // A GET handler is tried at build time. This reply belongs to one signed-in
  // person, so it waits for a real request; without this the build would run
  // the handler and log a failed read.
  await connection();
  return handleStatus(request, itemStatusDeps);
}
