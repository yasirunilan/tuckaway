import { connection } from "next/server";

import { imageDeps } from "@/lib/items/deps";
import { handleItemImage, handleItemImageHead } from "@/lib/items/image-handler";

// Two small counts, one indexed read and one file of at most 10 MiB from
// storage, streamed through.
export const maxDuration = 15;

export async function GET(request: Request, context: RouteContext<"/api/items/[id]/image">): Promise<Response> {
  // This reply belongs to one signed-in person, so it waits for a real request.
  await connection();
  const { id } = await context.params;
  return handleItemImage(request, id, imageDeps);
}

// Without this, Next.js answers HEAD by running GET, which would read the
// whole file from storage and send none of it.
export function HEAD(): Response {
  return handleItemImageHead();
}
