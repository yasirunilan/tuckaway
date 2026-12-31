"use client";

import { useEffect, useRef } from "react";

import { checkSession, checkWhileVisible, isWatched, seenSoFar, SESSION_CHANGED, SESSION_CHANNEL, sessionVerifier } from "@/lib/auth/session-watch";
import { emptyKept } from "@/lib/share/sign-out";

// On the document's root while a tab that has never been on the screen isn't
// known to show the right account: globals.css then draws nothing of the page.
const BLANK = "data-session-unchecked";

// The check of the watch in this document, for `checkSessionNow`. One that has stopped asks nothing.
let check = () => {};

/**
 * Asks the watch to check the session now, as when the tab comes back to the
 * front. Home's asks about its waiting rows call it when an answer finds no
 * session (USE-336), so a signed-out page goes to sign-in at once, as it does
 * when a check finds the session ended.
 */
export function checkSessionNow(): void {
  check();
}

/**
 * Keeps a page that shows one account's items from outliving that account's
 * session. `account` is the account the page was drawn for.
 *
 * It is in the signed-in layout and waits in an effect, never with `use()` or
 * inside a Suspense boundary: the browser puts what is inside one in place
 * only when it draws a frame, and a tab opened behind draws none until it is
 * shown (USE-333). In the layout it runs in that tab too, and once for a
 * document. "Try again" and the reply to an action can draw the layout again:
 * for the same account, or for none, the watch goes on as it was.
 */
export function SessionWatch({ account }: { account: Promise<string | null> }) {
  const running = useRef<{ owner: string; stop: () => void } | null>(null);
  useEffect(() => {
    let current = true;
    // Wrapped, because `then` on a promise from the server gives none back.
    void Promise.resolve(account).then((owner) => {
      if (!current || owner === null || owner === running.current?.owner) return;
      running.current?.stop();
      running.current = { owner, stop: watch(owner) };
    });
    return () => {
      current = false;
    };
  }, [account]);
  useEffect(
    () => () => {
      running.current?.stop();
      running.current = null;
    },
    [],
  );
  return null;
}

/**
 * Checks with the server when another tab says the session changed, when this
 * tab comes back to the front, and when the browser brings the page back from
 * its back/forward cache. If the browser is no longer signed in as `owner`,
 * the document is loaded again: a signed-out browser gets the sign-in page
 * and another account gets its own page. While the tab is on the screen it
 * also asks every five minutes, because "Sign out everywhere" on another
 * device sends no event here (USE-48, awaiting the owner's decision). And it
 * asks at the start in a tab that has been behind since it began to load,
 * because the session may have changed before anything here listened.
 *
 * A tab that has never been on the screen shows nothing while it asks, nor
 * once the browser puts it to sleep, when it can hear of no change: whoever
 * opens it then never sees the items of an account that is gone, not even for
 * a moment. A tab that has been seen keeps its page while it asks.
 *
 * Import, export and share go by rules of their own, so the watch never loads
 * them again. It still asks there when the session may have changed, because
 * going Back from one shows a page as it was kept, from before the change. The
 * page the tab moves on to shows nothing until it has loaded again, or until
 * the answer. What would only have been asked now and then is asked there too,
 * once, and the page is shown meanwhile.
 *
 * A session ended from elsewhere, or an account stopped, first empties what
 * this phone keeps for the account to be saved later (USE-389): the sign-in
 * page would not know whose it is on a phone that remembers no account.
 *
 * On starting, it also tells the other tabs, because a page that has just
 * loaded is how signing in ends. Not in a tab that loads again while it is
 * behind: it does so because the session changed, which the others know, and
 * each such tab would have all of them ask once more. A reload in front still
 * tells them, because the app-code step can end in one.
 *
 * Returns what stops it.
 */
function watch(owner: string): () => void {
  const root = document.documentElement;
  const seen = seenSoFar(document.visibilityState, performance.getEntriesByType("visibility-state"));

  // The address is read each time: moving between pages keeps the document, and this watch.
  const watched = () => isWatched(window.location.pathname);
  /** Set once an answer says that this document is over, and nothing is asked after it: done when what the phone keeps is emptied. */
  let over: Promise<void> | null = null;
  /** Whether the session may have changed while the tab was on a page left alone, with no answer yet. */
  let unsure = false;

  // Makes a new document, and a blank stays until then.
  const loadAgain = async () => {
    if (over === null || !watched()) return;
    await over;
    if (watched()) window.location.reload();
  };
  const verifier = sessionVerifier(
    () => checkSession((input, init) => fetch(input, init), owner),
    (answer) => {
      // At most about 2 seconds, and it never fails.
      over = answer === "changed" ? Promise.resolve() : emptyKept(owner, answer);
      void loadAgain();
    },
    (answer) => {
      // With no usable answer on a page left alone, it is asked again as the tab moves on.
      if (answer === "same" || watched()) unsure = false;
      root.removeAttribute(BLANK);
    },
  );
  /** Whether a question was skipped on a page left alone. A session ended on another device sends no signal, so it is asked as the tab moves on. */
  let skipped = false;
  const verify = () => {
    skipped = !watched() && !unsure;
    if (!skipped) void verifier.verify();
  };
  const mayHaveChanged = () => {
    if (!watched()) unsure = true;
    else if (!seen.shown) root.setAttribute(BLANK, "");
  };
  const onMove = () => {
    if (!watched()) root.removeAttribute(BLANK);
    // Blank already: the answer or the new document is on its way.
    else if ((over !== null || unsure) && !root.hasAttribute(BLANK)) {
      root.setAttribute(BLANK, "");
      verify();
      void loadAgain();
    } else if (skipped) verify();
  };

  const onVisibility = () => {
    if (document.visibilityState !== "visible") return;
    // The page stays as it is, blank or not, until the answer.
    seen.shown = true;
    verify();
  };
  // `persisted`: the page was not loaded, it was brought back as it was left, and heard nothing meanwhile.
  const onShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    mayHaveChanged();
    verify();
  };
  // An answer that was on its way when the tab fell asleep may be from before a change.
  const onFreeze = () => {
    mayHaveChanged();
    verifier.outdate();
  };

  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(SESSION_CHANNEL);
  if (channel) {
    channel.onmessage = (event) => {
      if (event.data !== SESSION_CHANGED) return;
      mayHaveChanged();
      verify();
    };
  }
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("freeze", onFreeze);
  window.addEventListener("pageshow", onShow);
  // Every move inside the app. A browser without the Navigation API tells only of a step through history,
  // so there a link from a page left alone isn't noticed: the page it opens comes from the server anyway.
  const [moves, moved]: [EventTarget, string] = "navigation" in window ? [window.navigation, "currententrychange"] : [window, "popstate"];
  moves.addEventListener(moved, onMove);
  // A session ended on another device reaches no event here: ask now and then while the tab is seen.
  const stopChecking = checkWhileVisible(verify, () => document.visibilityState === "visible", {
    setInterval: (run, ms) => window.setInterval(run, ms),
    clearInterval: (timer) => window.clearInterval(timer as number),
  });
  check = verify;

  // Sent on the channel this tab listens on, which does not hear itself.
  const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (navigation?.type !== "reload" || !seen.behind) channel?.postMessage(SESSION_CHANGED);
  if (seen.behind) {
    mayHaveChanged();
    verify();
  }

  return () => {
    stopChecking();
    verifier.stop();
    channel?.close();
    document.removeEventListener("visibilitychange", onVisibility);
    document.removeEventListener("freeze", onFreeze);
    window.removeEventListener("pageshow", onShow);
    moves.removeEventListener(moved, onMove);
    root.removeAttribute(BLANK);
  };
}
