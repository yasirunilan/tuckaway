"use client";

import { useEffect } from "react";

import { browserCaches, pruneInbox } from "@/lib/share/inbox";
import { watchInstallEvents } from "@/lib/share/install";

/** The service worker's one address, and the only part of the app it may see. */
export const SHARE_WORKER_URL = "/sw.js";
export const SHARE_WORKER_SCOPE = "/share";

/**
 * Registers the share target's service worker (src/lib/share/worker/, built
 * into public/sw.js) on any page of the app, so the first share after a first
 * visit is caught. Its scope is /share: it never starts for any other page or
 * endpoint. Also lets go of shares left on the device for too long (threat
 * 100).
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
    const storage = browserCaches();
    if (storage) void pruneInbox(storage, Date.now());
    // Chrome's install offer can come before settings is open; it is kept for it.
    watchInstallEvents(window);
  }, []);
  return null;
}
