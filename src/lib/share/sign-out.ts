import { signedOutSince } from "@/lib/import/writer";

import { byWorkerOrPage } from "./ask-worker";
import { emptyAccount, forgetAccount, signedIn, type SignOutReason } from "./store";

// What signing out and signing in do to what this phone keeps to be saved
// later: shares, and what was added on home (USE-389). Nothing kept outlives a
// sign-out or reaches another account (threat 100).
//
// The share worker does the work, one request at a time, and finishes it even
// when the page is closed straight after. Without its answer within 2 seconds
// the page does the same by itself, with the same rules (./store.ts). In the
// browser only, and none of these ever throws.

/**
 * A session is over on this phone: what is kept for its account goes, and the
 * worker clears this device's import records too, in case the page unloads
 * before its own clear is done. Called wherever `markSignedOut` and
 * `clearAllImportRecords` are for a sign-out that has happened. `account` is
 * the one the page was drawn for, and null on the sign-in page. `why`: what
 * the sign-in page says of it, and whether the session is over for certain,
 * which counts where neither the page nor the phone knows the account
 * (`emptyAccount`, ./store.ts).
 */
export function emptyKept(account: string | null, why: SignOutReason): Promise<void> {
  return byWorkerOrPage({ type: "empty", account, why }, (cache) => emptyAccount(cache, account, why, Date.now()));
}

/**
 * Whether this browser can wake the share worker for a cookie, so that a
 * sign-out empties the phone with no page open. Not in Safari.
 */
export function workerHearsOfCookies(): boolean {
  return typeof ServiceWorkerRegistration !== "undefined" && "cookies" in ServiceWorkerRegistration.prototype;
}

/**
 * A page was drawn for `account`: what is kept for any other account goes, and
 * what is shared from now on is for this one.
 *
 * With a worker that says nothing, the page does it 2 seconds after it asked.
 * Not if this browser was signed out since, in another tab: the phone would
 * remember an account that is gone, and keep for it what is shared next
 * (USE-404). A sign-out noted at the moment of asking is the page's own, for a
 * marker it found (src/app/(app)/kept-guard.tsx).
 */
export function keepOnlyFor(account: string): Promise<void> {
  const asked = Date.now();
  return byWorkerOrPage({ type: "signed_in", account }, async (cache) => {
    if (!signedOutSince(asked + 1)) await signedIn(cache, account, Date.now());
  });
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
