import { captureDeps } from "@/lib/capture/deps";
import { handleUpload } from "@/lib/capture/handlers";

// The image's bytes come through this function (USE-101), up to 4 MB from a
// phone that may be on a slow connection; reading them counts towards the
// function's time. A typical screenshot of 150 KB takes well under a second.
export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  return handleUpload(request, captureDeps);
}
