import { connection } from "next/server";

import { itemDetailDeps } from "@/lib/items/deps";
import { handleItemDetail } from "@/lib/items/detail-handlers";

// One indexed read and at most one signed link.
export const maxDuration = 15;

export async function GET(request: Request, context: RouteContext<"/api/items/[id]">): Promise<Response> {
  // This reply belongs to one signed-in person, so it waits for a real request.
  await connection();
  const { id } = await context.params;
  return handleItemDetail(request, id, itemDetailDeps);
}
