import { browserCaches } from "./inbox";
import { readNews, SHARE_ANSWERS, type ShareAnswer, type ShareNews, type WorkerRequest } from "./messages";
import { keptShares, SHARE_CACHE } from "./store";
import { createQueue } from "./worker/queue";

// How a page asks something of the share worker (USE-389), and hears from it
// (USE-402). Most of the app's pages are outside its scope, so it is found by
// its registration. In the browser only.

/** The service worker's one address, and the only part of the app it may see. */
export const SHARE_WORKER_URL = "/sw.js";
export const SHARE_WORKER_SCOPE = "/share";

/** How long a page waits for the worker before it does the work itself. */
export const ANSWER_WAIT_MS = 2000;

const hasWorkers = () => typeof navigator !== "undefined" && "serviceWorker" in navigator;

/** Posts the request, which starts a worker that isn't running, and resolves with the worker's answer. Null: there is no worker. */
async function ask(request: WorkerRequest): Promise<unknown> {
  if (!hasWorkers()) return null;
  const worker = (await navigator.serviceWorker.getRegistration(SHARE_WORKER_SCOPE))?.active;
  if (!worker) return null;
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (event) => {
      port1.close();
      resolve(event.data);
    };
    worker.postMessage(request, [port2]);
  });
}

/**
 * The worker's answer, within ANSWER_WAIT_MS. Null where there is none, and
 * for one that is silent: it failed, or it is a version from before this
 * request, still in charge on the first page after an update. Never throws.
 */
async function answerTo(request: WorkerRequest): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ANSWER_WAIT_MS);
  });
  try {
    return await Promise.race([ask(request), late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether the worker did what was asked. Never throws. */
export async function askWorker(request: WorkerRequest): Promise<boolean> {
  return (await answerTo(request)) === true;
}

/** Asks the worker to keep a share that this page couldn't save, to be saved later. Null without an answer: nothing says that it is kept. Never throws. */
export async function askToKeep(id: string): Promise<ShareAnswer | null> {
  const answer = await answerTo({ type: "keep", id });
  return SHARE_ANSWERS.find((known) => known === answer) ?? null;
}

/**
 * Asks the worker to save what waits on this phone, as each page of the app
 * does when it loads, and when it is seen again (USE-404): the browser tries
 * by itself only three times.
 * With nothing kept, which is nearly always, the worker isn't started. True
 * once the worker has taken it on; it tells what comes of each share
 * (`watchShareNews`). Never throws.
 */
export async function sendWaiting(): Promise<boolean> {
  try {
    const storage = browserCaches();
    if (!storage || !(await storage.has(SHARE_CACHE)) || (await keptShares(await storage.open(SHARE_CACHE))).size === 0) return false;
    return await askWorker({ type: "send" });
  } catch {
    // The next page asks again.
    return false;
  }
}

const inTurn = createQueue();

/**
 * The worker does what is asked, one request at a time, and finishes it even
 * when the page is closed straight after. Without its answer the page does the
 * same by itself: `here`, by the same rules (./store.ts), and in the order
 * asked too. Never throws.
 *
 * With no cache there is nothing to empty or to forget, and none is made. Who
 * is signed in is written all the same: the first page on a phone asks before
 * the worker has made the cache, and nothing asks again until the next page
 * loads, so a share made before then would be kept for no one (USE-404). Not
 * in a browser that has no workers, which keeps nothing.
 */
export async function byWorkerOrPage(request: WorkerRequest, here: (cache: Cache) => Promise<void>): Promise<void> {
  if (await askWorker(request)) return;
  try {
    await inTurn(async () => {
      const storage = browserCaches();
      const makes = request.type === "signed_in" && hasWorkers();
      if (storage && (makes || (await storage.has(SHARE_CACHE)))) await here(await storage.open(SHARE_CACHE));
    });
  } catch {
    // Every page load tries again to let go of another account's, and nothing kept outlasts its time.
  }
}

/** Calls `onNews` for each thing the worker tells of a kept share, until the function it gives back is called. */
export function watchShareNews(onNews: (news: ShareNews) => void): () => void {
  if (!hasWorkers()) return () => {};
  const { serviceWorker } = navigator;
  const listener = (event: MessageEvent) => {
    const news = readNews(event.data);
    if (news) onNews(news);
  };
  serviceWorker.addEventListener("message", listener);
  return () => serviceWorker.removeEventListener("message", listener);
}
