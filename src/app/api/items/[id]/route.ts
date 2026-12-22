import { connection } from "next/server";

import { handleCorrect } from "@/lib/items/correct";
import { handleDelete } from "@/lib/items/delete";
import { itemDetailDeps } from "@/lib/items/deps";
import { handleItemDetail } from "@/lib/items/detail-handlers";

// GET: one indexed read; the image address is the image route's, made
// without asking storage (USE-130). DELETE: one read, one storage call and
// one database call, each bounded at 5 seconds. PATCH: one read, one
// database call and one read again, within one 10-second budget.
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

/** The owner corrects the item's title and tags (USE-50). */
export async function PATCH(request: Request, context: RouteContext<"/api/items/[id]">): Promise<Response> {
  const { id } = await context.params;
  return handleCorrect(request, id, itemDetailDeps);
}
