import { connection } from "next/server";

import { smallImageDeps } from "@/lib/items/deps";
import { handleSmallImage } from "@/lib/items/small-image-handler";

// One count, one indexed read, a body of at most 60 KiB checked and cleaned
// in memory, one store and one function call (USE-115).
export const maxDuration = 15;

export async function POST(request: Request, context: RouteContext<"/api/items/[id]/small-image">): Promise<Response> {
  // This request belongs to one signed-in person, so it waits for a real request.
  await connection();
  const { id } = await context.params;
  return handleSmallImage(request, id, smallImageDeps);
}
