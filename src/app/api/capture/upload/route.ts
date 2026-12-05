import { captureDeps } from "@/lib/capture/deps";
import { handleUpload } from "@/lib/capture/handlers";

export const maxDuration = 10;

export async function POST(request: Request): Promise<Response> {
  return handleUpload(request, captureDeps);
}
