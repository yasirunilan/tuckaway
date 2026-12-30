import { WARM_EVERY_MS } from "@/lib/save/warm";

import type { WorkerScope } from "./scope";

/**
 * The worker's warm-ups (USE-172, decision 209): at a share, a GET to the
 * save's path, and to the upload's when the share holds a picture, so the
 * function that saves it starts while the share page loads. It does nothing
 * else there (src/lib/capture/warm-up.ts). Never with a cookie, and never
 * with anything from a share, whoever sent it; at most once a minute for each
 * path while this worker runs, and a worker that stops forgets. The page's
 * own warmer (src/lib/save/warm.ts) sends the same request but isn't waited
 * for; this one resolves once it is answered, so the worker can be held open
 * for it. The reply and any failure are ignored, and it never throws: the
 * share goes on as it would anyway.
 */
export function createWarmer(scope: WorkerScope): (path: string) => Promise<void> {
  const warmedAt = new Map<string, number>();
  return (path) => {
    const now = Date.now();
    const last = warmedAt.get(path);
    // A clock set back counts as a minute gone by.
    if (last !== undefined && last <= now && now - last < WARM_EVERY_MS) return Promise.resolve();
    warmedAt.set(path, now);
    return Promise.resolve()
      .then(() => fetch(new URL(path, scope.location.origin).href, { method: "GET", credentials: "omit", cache: "no-store", priority: "low" }))
      .then(
        () => undefined,
        () => undefined,
      );
  };
}
