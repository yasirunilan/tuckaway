"use client";

import { useEffect } from "react";

import { browserCaches, pruneInbox } from "@/lib/share/inbox";
import { watchInstallEvents } from "@/lib/share/install";

/** The service worker's one address, and the only part of the app it may see. */
export const SHARE_WORKER_URL = "/sw.js";
export const SHARE_WORKER_SCOPE = "/share";

/**
 * Registers the share target's service worker (public/sw.js) on any page of
 * the app, so the first share after a first visit is caught. Its scope is
 * /share: it never starts for any other page or endpoint. Also lets go of
 * shares left on the device for too long (threat 100).
 */
export function ShareWorker() {
  useEffect(() => {
    // Only on a secure address (https or localhost), where the browser offers both.
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register(SHARE_WORKER_URL, { scope: SHARE_WORKER_SCOPE, updateViaCache: "none" }).catch(() => {
        // Without it a share lands on the server's fallback, which says it was not saved.
      });
    }
    const storage = browserCaches();
    if (storage) void pruneInbox(storage, Date.now());
    // Chrome's install offer can come before settings is open; it is kept for it.
    watchInstallEvents(window);
  }, []);
  return null;
}
