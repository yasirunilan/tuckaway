"use client";

import { useEffect } from "react";

import { sendWaiting, SHARE_WORKER_SCOPE, SHARE_WORKER_URL } from "@/lib/share/ask-worker";
import { browserCaches, pruneInbox } from "@/lib/share/inbox";
import { watchInstallEvents } from "@/lib/share/install";

/**
 * Registers the share target's service worker (src/lib/share/worker/, built
 * into public/sw.js) on any page of the app, so the first share after a first
 * visit is caught. Its scope is /share: it never starts for any other page or
 * endpoint. Also lets go of shares left on the device for too long (threat
 * 100), and has the worker save those that wait to be saved, whichever page
 * the app is opened on (USE-404). It does both again each time the page is
 * seen again: opening the installed app may only bring it to the front as it
 * was left, with no page load.
 *
 * In a browser that has the worker, it asks once per page load whether there
 * is a newer one (USE-388). Registering again doesn't ask, and Chrome looks by
 * itself only when a page under /share opens, so an installed copy would keep
 * an old worker until its next share. The file is static, so no server
 * function answers, and Chrome runs nothing when it hasn't changed.
 */
export function ShareWorker() {
  useEffect(() => {
    // Only on a secure address (https or localhost), where the browser offers both.
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register(SHARE_WORKER_URL, { scope: SHARE_WORKER_SCOPE, updateViaCache: "none" })
        // With none active yet, the worker was fetched just now.
        .then((registration) => (registration.active ? registration.update() : undefined))
        .catch(() => {
          // Without a worker a share lands on the server's fallback, which says it was not saved. Without a newer one, the next page load asks again.
        });
    }
    const lookAfterShares = () => {
      const storage = browserCaches();
      if (storage) void pruneInbox(storage);
      void sendWaiting();
    };
    lookAfterShares();
    const seenAgain = () => {
      if (document.visibilityState === "visible") lookAfterShares();
    };
    document.addEventListener("visibilitychange", seenAgain);
    // Chrome's install offer can come before settings is open; it is kept for it.
    watchInstallEvents(window);
    return () => document.removeEventListener("visibilitychange", seenAgain);
  }, []);
  return null;
}
