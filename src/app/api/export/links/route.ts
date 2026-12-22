import { exportDeps } from "@/lib/export/deps";
import { handleLinks } from "@/lib/export/handlers";

// Two reads and one counter call, each bounded at 5 seconds. The image
// addresses are the image route's, made without asking storage (USE-130).
export const maxDuration = 30;

export async function POST(request: Request): Promise<Response> {
  return handleLinks(request, exportDeps);
}
