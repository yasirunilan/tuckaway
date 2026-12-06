import { connection } from "next/server";

import { handleDelete } from "@/lib/items/delete";
import { itemDetailDeps } from "@/lib/items/deps";
import { handleItemDetail } from "@/lib/items/detail-handlers";

// GET: one indexed read and at most one signed link. DELETE: one read, one
// storage call and one database call, each bounded at 5 seconds.
export const maxDuration = 15;

export async function GET(request: Request, context: RouteContext<"/api/items/[id]">): Promise<Response> {
  // This reply belongs to one signed-in person, so it waits for a real request.
  await connection();
  const { id } = await context.params;
  return handleItemDetail(request, id, itemDetailDeps);
}

export async function DELETE(request: Request, context: RouteContext<"/api/items/[id]">): Promise<Response> {
  const { id } = await context.params;
  return handleDelete(request, id, itemDetailDeps);
}
