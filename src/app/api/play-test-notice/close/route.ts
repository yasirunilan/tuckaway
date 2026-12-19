import { playTestLinks } from "@/lib/android/play-test";
import { handleClosePlayTestNotice, type PlayTestNoticeDeps } from "@/lib/android/play-test-notice";
import { itemsDeps } from "@/lib/items/deps";

// One count and one small write, each with its own timeout.
export const maxDuration = 15;

/** The same session, count, log and signed-out check as home's other requests (src/lib/items/deps.ts). */
const deps: PlayTestNoticeDeps = {
  authenticate: itemsDeps.authenticate,
  takeRequest: itemsDeps.takeRequest,
  // Read for each request, so a link blanked since the page was drawn closes nothing.
  links: () => playTestLinks(),
  log: itemsDeps.log,
  sessionEnded: itemsDeps.sessionEnded,
};

// POST only: Next.js answers every other method 405.
export async function POST(request: Request): Promise<Response> {
  return handleClosePlayTestNotice(request, deps);
}
