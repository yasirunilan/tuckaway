"use client";

import { useEffect } from "react";

import { checkSession, checkWhileVisible, SESSION_CHANGED, SESSION_CHANNEL, sessionVerifier } from "@/lib/auth/session-watch";
import { emptyKept } from "@/lib/share/sign-out";

// The checks of the watches on this page, for `checkSessionNow`.
const checks = new Set<() => void>();

/**
 * Asks each watch on the page to check the session now, as when the tab
 * comes back to the front. Home's asks about its waiting rows call it when an
 * answer finds no session (USE-336), so a signed-out page goes to sign-in at
 * once, as it does when a check finds the session ended.
 */
export function checkSessionNow(): void {
  for (const check of checks) check();
}

/**
 * Keeps a page that shows one account's items from outliving that account's
 * session. `owner` is the account the page was drawn for.
 *
 * It checks with the server when another tab says the session changed, when
 * this tab comes back to the front, and when the browser brings the page
 * back from its back/forward cache. If the browser is no longer signed in as
 * `owner`, the document is loaded again: a signed-out browser gets the
 * sign-in page and another account gets its own home. While the tab is on
 * the screen it also asks every five minutes, because "Sign out everywhere"
 * on another device sends no event here (USE-48, awaiting the owner's
 * decision).
 *
 * A session ended from elsewhere, or an account stopped, first empties what
 * this phone keeps for the account to be saved later (USE-389): the sign-in
 * page would not know whose it is on a phone that remembers no account.
 *
 * On loading, it also tells the other tabs, because a home page that has just
 * loaded is how signing in ends.
 */
export function SessionWatch({ owner }: { owner: string }) {
  useEffect(() => {
    // Reloading makes a new document, so it happens once.
    const verifier = sessionVerifier(
      () => checkSession((input, init) => fetch(input, init), owner),
      (answer) => {
        // At most about 2 seconds, and it never fails.
        if (answer === "ended") void emptyKept(owner, false).then(() => window.location.reload());
        else window.location.reload();
      },
    );
    const verify = () => verifier.verify();
    const checkNow = () => void verify();
    checks.add(checkNow);

    const onVisible = () => {
      if (document.visibilityState === "visible") void verify();
    };
    // `persisted`: the page was not loaded, it was brought back as it was left.
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) void verify();
    };

    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(SESSION_CHANNEL);
    if (channel) {
      channel.onmessage = (event) => {
        if (event.data === SESSION_CHANGED) void verify();
      };
    }
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onShow);
    // A session ended on another device reaches no event here: ask now and then while the tab is seen.
    const stopChecking = checkWhileVisible(
      () => void verify(),
      () => document.visibilityState === "visible",
      { setInterval: (run, ms) => window.setInterval(run, ms), clearInterval: (timer) => window.clearInterval(timer as number) },
    );
    // Sent on the channel this tab listens on, which does not hear itself.
    channel?.postMessage(SESSION_CHANGED);

    return () => {
      checks.delete(checkNow);
      stopChecking();
      verifier.stop();
      channel?.close();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onShow);
    };
  }, [owner]);

  return null;
}
