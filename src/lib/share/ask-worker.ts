import { browserCaches } from "./inbox";
import { readNews, type ShareNews, type WorkerRequest } from "./messages";
import { SHARE_CACHE } from "./store";

// How a page asks something of the share worker (USE-389), and hears from it
// (USE-402). Most of the app's pages are outside its scope, so it is found by
// its registration. In the browser only.

/** The service worker's one address, and the only part of the app it may see. */
export const SHARE_WORKER_URL = "/sw.js";
export const SHARE_WORKER_SCOPE = "/share";

/** How long a page waits for the worker before it does the work itself. */
export const ANSWER_WAIT_MS = 2000;

/** Posts the request, which starts a worker that isn't running, and resolves once the worker says it is done. False: there is no worker. */
async function ask(request: WorkerRequest): Promise<boolean> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
  const worker = (await navigator.serviceWorker.getRegistration(SHARE_WORKER_SCOPE))?.active;
  if (!worker) return false;
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve(true);
    };
    worker.postMessage(request, [port2]);
  });
}

/**
 * Whether the worker did what was asked, within ANSWER_WAIT_MS. False where
 * there is none, and for one that is silent: it failed, or it is a version
 * from before these requests, still in charge on the first page after an
 * update. Never throws.
 */
export async function askWorker(request: WorkerRequest): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ANSWER_WAIT_MS);
  });
  try {
    return await Promise.race([ask(request), late]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The worker does what is asked, one request at a time, and finishes it even
 * when the page is closed straight after. Without its answer the page does the
 * same by itself: `here`, by the same rules (./store.ts). Never throws.
 */
export async function byWorkerOrPage(request: WorkerRequest, here: (cache: Cache) => Promise<void>): Promise<void> {
  if (await askWorker(request)) return;
  try {
    const storage = browserCaches();
    if (storage && (await storage.has(SHARE_CACHE))) await here(await storage.open(SHARE_CACHE));
  } catch {
    // Every page load tries again to let go of another account's, and nothing kept outlasts its time.
  }
}

/** Calls `onNews` for each thing the worker tells of a kept share, until the function it gives back is called. */
export function watchShareNews(onNews: (news: ShareNews) => void): () => void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return () => {};
  const { serviceWorker } = navigator;
  const listener = (event: MessageEvent) => {
    const news = readNews(event.data);
    if (news) onNews(news);
  };
  serviceWorker.addEventListener("message", listener);
  return () => serviceWorker.removeEventListener("message", listener);
}
