import { connection } from "next/server";

import { itemsDeps } from "@/lib/items/deps";
import { handleList } from "@/lib/items/handlers";

// One indexed read. The image addresses are the image route's, made without
// asking storage (USE-130).
export const maxDuration = 15;

export async function GET(request: Request): Promise<Response> {
  // A GET handler is tried at build time. This reply belongs to one signed-in
  // person, so it waits for a real request; without this the build would run
  // the handler and log a failed read.
  await connection();
  return handleList(request, itemsDeps);
}
