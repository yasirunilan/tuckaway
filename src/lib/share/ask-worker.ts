import type { WorkerRequest } from "./messages";

// How a page asks something of the share worker (USE-389). Most of the app's
// pages are outside its scope, so it is found by its registration. In the
// browser only.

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
