import { missedShare } from "@/lib/share/fallback";

// The manifest's share target. A share is normally caught on the device by
// the service worker (src/lib/share/worker/) and never reaches this route. It
// is public (src/lib/auth/routes.ts) and needs no session or origin check,
// because it reads nothing and saves nothing: every caller is sent to "Not
// saved".

function handle(): Response {
  return missedShare();
}

export const GET = handle;
export const POST = handle;
