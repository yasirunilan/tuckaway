import { exportDeps } from "@/lib/export/deps";
import { handleLinks } from "@/lib/export/handlers";

// Two reads, one counter call and one batch of signed links, each bounded at 5 seconds.
export const maxDuration = 30;

export async function POST(request: Request): Promise<Response> {
  return handleLinks(request, exportDeps);
}
