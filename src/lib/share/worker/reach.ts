import type { WorkerScope } from "./scope";

/** What a look asks for: a small public file, which costs the server no function and no database (the matcher in src/proxy.ts). */
const LOOKED_AT = "/manifest.webmanifest";
const LOOK_LIMIT_MS = 2_000;
/**
 * A new look starts this long after the one before, which may still go on:
 * one sent just before Android opens the network hangs, and Android closes it
 * again about 5 seconds later.
 */
const LOOK_EVERY_MS = 1_000;
/**
 * May not grow: a try that fails has to end within 60 seconds of its start, or
 * Chrome plans no wake-up for the next one. With a save without an answer it
 * is 40 seconds, and 55 with the save that is sent once more for a page
 * (./send.ts).
 */
const LOOK_FOR_MS = 25_000;
/** The clock ends the looking. This does if the clock is set back meanwhile. */
const MAX_LOOKS = 25;

/**
 * Waits for a connection that carries something, before the shares that wait
 * are saved (USE-404). The browser can start the worker while Android still
 * holds back the network of an app in the background: a request then hangs
 * until it is given up, and the browser counts a failed try. So a small
 * request goes first, with no cookie and nothing of a share, and is sent again
 * until one is answered. Any answer will do. With none it gives up, and the
 * save is sent all the same, so nothing is worse off for the looking.
 * `enough`: whether to stop before that, because a page asks for what waits.
 *
 * `navigator.onLine` can't say it: in the background it was false right before
 * requests that were answered (Chrome 145 on Android 17, 30 December 2026).
 */
export async function untilConnected(scope: WorkerScope, enough: () => boolean): Promise<void> {
  const from = Date.now();
  let looks = 0;
  let connected = false;
  let tell = () => {};
  const answered = new Promise<void>((resolve) => (tell = resolve));
  const over = () => connected || enough() || looks === MAX_LOOKS || Date.now() - from >= LOOK_FOR_MS;
  while (!over()) {
    looks += 1;
    void isAnswered(scope).then((yes) => {
      if (!yes) return;
      connected = true;
      tell();
    });
    await Promise.race([answered, new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS))]);
  }
}

async function isAnswered({ location }: WorkerScope): Promise<boolean> {
  try {
    await fetch(new URL(LOOKED_AT, location.origin).href, { method: "HEAD", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(LOOK_LIMIT_MS) });
    return true;
  } catch {
    return false;
  }
}
