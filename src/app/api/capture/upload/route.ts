import { captureDeps } from "@/lib/capture/deps";
import { handleUpload } from "@/lib/capture/handlers";
import { warmUp } from "@/lib/capture/warm-up";

// The image's bytes come through this function (USE-101), up to 4 MB from a
// phone that may be on a slow connection; reading them counts towards the
// function's time. A typical screenshot of 150 KB takes well under a second.
export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  return handleUpload(request, captureDeps);
}

/**
 * A warm-up (USE-172): sent with no cookie when a picture is chosen in the add
 * sheet, or when a share brings one, so that this function has started by
 * the time the picture's bytes come. Nothing it is sent is read.
 */
export async function GET(): Promise<Response> {
  return warmUp();
}
