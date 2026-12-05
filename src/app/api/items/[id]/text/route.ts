import { connection } from "next/server";

import { itemDetailDeps } from "@/lib/items/deps";
import { handleItemText } from "@/lib/items/detail-handlers";

// One indexed read.
export const maxDuration = 15;

export async function GET(request: Request, context: RouteContext<"/api/items/[id]/text">): Promise<Response> {
  // This reply belongs to one signed-in person, so it waits for a real request.
  await connection();
  const { id } = await context.params;
  return handleItemText(request, id, itemDetailDeps);
}
