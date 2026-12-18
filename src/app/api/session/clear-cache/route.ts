import { handleClearCache } from "@/lib/security/picture-cache";

// Reads nothing and answers at once; the browser, not the server, does the
// slow part (src/lib/security/picture-cache.ts).
export const maxDuration = 5;

// POST only: Next.js answers every other method 405.
export async function POST(request: Request): Promise<Response> {
  return handleClearCache(request);
}
