import { askWorker } from "./ask-worker";
import { browserCaches } from "./inbox";
import type { WorkerRequest } from "./messages";
import { dropOthers, emptyAccount, forgetAccount, SHARE_CACHE } from "./store";

// What signing out and signing in do to what this phone keeps to be saved
// later: shares, and what was added on home (USE-389). Nothing is kept yet;
// this is live first, so nothing kept can ever outlive a sign-out or reach
// another account (threat 100).
//
// The share worker does the work, one request at a time, and finishes it even
// when the page is closed straight after. Without its answer within 2 seconds
// the page does the same by itself, with the same rules (./store.ts). In the
// browser only, and none of these ever throws.

async function byWorkerOrPage(request: WorkerRequest, here: (cache: Cache) => Promise<void>): Promise<void> {
  if (await askWorker(request)) return;
  try {
    const storage = browserCaches();
    if (storage && (await storage.has(SHARE_CACHE))) await here(await storage.open(SHARE_CACHE));
  } catch {
    // Every page load tries again to let go of another account's, and nothing kept outlasts its time.
  }
}

/**
 * A session is over on this phone: what is kept for its account goes, and the
 * worker clears this device's import records too, in case the page unloads
 * before its own clear is done. Called wherever `markSignedOut` and
 * `clearAllImportRecords` are for a sign-out that has happened. `account` is
 * the one the page was drawn for, and null on the sign-in page. `over`: the
 * session is over for certain, which counts where neither the page nor the
 * phone knows the account (`emptyAccount`, ./store.ts).
 */
export function emptyKept(account: string | null, over: boolean): Promise<void> {
  return byWorkerOrPage({ type: "empty", account, over }, (cache) => emptyAccount(cache, account, over));
}

/**
 * Whether this browser can wake the share worker for a cookie, so that a
 * sign-out empties the phone with no page open. Not in Safari.
 */
export function workerHearsOfCookies(): boolean {
  return typeof ServiceWorkerRegistration !== "undefined" && "cookies" in ServiceWorkerRegistration.prototype;
}

/** A page was drawn for `account`: what is kept for any other account goes. */
export function keepOnlyFor(account: string): Promise<void> {
  return byWorkerOrPage({ type: "account", account }, (cache) => dropOthers(cache, account));
}

/**
 * "Sign in again", "Use a different account" and "Start again": the same
 * person signs straight back in, so what is kept waits for them. The phone
 * forgets which account is signed in before the session ends. A reply that
 * finds the session gone just then sets the ended marker, and the worker,
 * which then knows no account, empties none.
 */
export function forgetSignedIn(): Promise<void> {
  return byWorkerOrPage({ type: "forget" }, forgetAccount);
}
