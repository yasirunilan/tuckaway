// Warm-ups (USE-172, decision 209). Each way of saving runs in a function of
// its own on the server, and on a quiet app that function starts cold, which
// was most of the wait for "Saved". So the page sends the save's path a GET
// that carries nothing as soon as it knows a save is coming: when the add
// sheet opens, and the upload's path when a picture is chosen. The function
// then starts while the person types or picks.
//
// Never with the session cookie: a request that carries it can refresh the
// session, which would race the save itself for the new refresh token, and
// the proxy would check the session in the database. Without it the request
// reaches neither the database nor a request count (src/lib/capture/warm-up.ts).

export const WARM_PATHS = { capture: "/api/capture", upload: "/api/capture/upload" } as const;

export type WarmPath = keyof typeof WARM_PATHS;

/** A function stays warm for some minutes, so one warm-up a minute for each path is plenty. */
export const WARM_EVERY_MS = 60_000;

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * A warmer with its own record of when each path was last warmed. The page
 * has one (`warmSave`); tests make their own.
 */
export function warmer(send: Fetch = (input, init) => fetch(input, init), clock: () => number = Date.now): (path: WarmPath) => void {
  const warmedAt = new Map<WarmPath, number>();
  return (path) => {
    const now = clock();
    const last = warmedAt.get(path);
    // A clock set back counts as a minute gone by.
    if (last !== undefined && last <= now && now - last < WARM_EVERY_MS) return;
    warmedAt.set(path, now);
    try {
      // Its reply and any failure say nothing that matters: the save goes as it would anyway.
      send(WARM_PATHS[path], { method: "GET", credentials: "omit", cache: "no-store", priority: "low" }).catch(() => {});
    } catch {
      // As above.
    }
  };
}

/** Starts the function behind `path`, at most once a minute for each path in this page. Marked pure so the share worker's build leaves it out. */
export const warmSave = /* @__PURE__ */ warmer();
