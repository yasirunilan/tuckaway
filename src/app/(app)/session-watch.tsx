"use client";

import { useEffect } from "react";

import { checkSession, SESSION_CHANGED, SESSION_CHANNEL } from "@/lib/auth/session-watch";

/**
 * Keeps a page that shows one account's items from outliving that account's
 * session. `owner` is the account the page was drawn for.
 *
 * It checks with the server when another tab says the session changed, when
 * this tab comes back to the front, and when the browser brings the page
 * back from its back/forward cache. If the browser is no longer signed in as
 * `owner`, the document is loaded again: a signed-out browser gets the
 * sign-in page and another account gets its own home. Nothing is polled.
 *
 * On loading, it also tells the other tabs, because a home page that has just
 * loaded is how signing in ends.
 */
export function SessionWatch({ owner }: { owner: string }) {
  useEffect(() => {
    let checking = false;
    let gone = false;

    async function verify() {
      if (checking || gone) return;
      checking = true;
      const result = await checkSession((input, init) => fetch(input, init), owner);
      checking = false;
      if (result === "changed" && !gone) {
        gone = true;
        window.location.reload();
      }
    }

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
    // Sent on the channel this tab listens on, which does not hear itself.
    channel?.postMessage(SESSION_CHANGED);

    return () => {
      gone = true;
      channel?.close();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onShow);
    };
  }, [owner]);

  return null;
}
