import { connection } from "next/server";

import { exportDeps } from "@/lib/export/deps";
import { handleItems } from "@/lib/export/handlers";

// One indexed read of at most 51 rows, bounded at 5 seconds.
export const maxDuration = 30;

export async function GET(request: Request): Promise<Response> {
  // This reply belongs to one signed-in person, so it waits for a real request.
  await connection();
  return handleItems(request, exportDeps);
}
