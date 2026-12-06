import { connection } from "next/server";

import { exportDeps } from "@/lib/export/deps";
import { handlePlan } from "@/lib/export/handlers";

// The item reads page a thousand rows at a time and the storage listing a
// thousand files at a time, each bounded at 5 seconds. A free-plan library
// is a few of each.
export const maxDuration = 30;

export async function GET(request: Request): Promise<Response> {
  // This reply belongs to one signed-in person, so it waits for a real request.
  await connection();
  return handlePlan(request, exportDeps);
}
