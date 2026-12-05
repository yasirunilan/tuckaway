import { itemDetailDeps } from "@/lib/items/deps";
import { handleImageLink } from "@/lib/items/detail-handlers";

// One indexed read and one signed link.
export const maxDuration = 15;

export async function POST(request: Request, context: RouteContext<"/api/items/[id]/image-link">): Promise<Response> {
  const { id } = await context.params;
  return handleImageLink(request, id, itemDetailDeps);
}
