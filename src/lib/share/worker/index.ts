import { WARM_PATHS } from "@/lib/save/warm";

import { MAX_ENTRIES, SHARE_CACHE } from "../store";
import { passOn, prune, receive, SHARE_PAGE_PATH, SHARE_TARGET_PATH } from "./receive";
import type { WorkerScope } from "./scope";
import { createWarmer } from "./warm";

// Tuckaway's service worker. Its one job is the Android share target: it
// catches what another app shares, keeps it on this device, and sends the
// window to the signed-in page at /share, which saves it through the same
// endpoints as the add sheet. Nothing shared is sent anywhere from here.
//
// Built from this folder into one classic script, public/sw.js, by
// scripts/build-share-worker.mjs, so it runs the app's own names and rules
// (USE-388). A new version takes over at once, on every phone at its next
// open (src/app/share-worker.tsx).
//
// Registered with scope /share, so it starts only for /share and
// /share-target and never sees any other page or endpoint. It handles exactly
// two navigations and lets everything else through untouched. It loads no
// other script, caches no reply of the app and reads no cookie. The one
// request it makes of its own is a warm-up (./warm.ts).
// See docs/ARCHITECTURE.md, "Installable app and share target".

export function startShareWorker(scope: WorkerScope): void {
  const warm = createWarmer(scope);

  scope.addEventListener("install", () => {
    // The first share after the first visit is caught without a second visit.
    void scope.skipWaiting();
  });

  scope.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        await scope.clients.claim();
        // An inbox of an older version of this worker is not read by anything.
        for (const name of await scope.caches.keys()) {
          if (name.startsWith("tuckaway-share-") && name !== SHARE_CACHE) await scope.caches.delete(name);
        }
        await prune(await scope.caches.open(SHARE_CACHE), Date.now(), MAX_ENTRIES);
      })(),
    );
  });

  scope.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.mode !== "navigate") return;
    const url = new URL(request.url);
    if (url.origin !== scope.location.origin) return;
    if (request.method === "POST" && url.pathname === SHARE_TARGET_PATH && url.search === "") {
      // Started before the share is read, so the save's function starts while it is kept and its page loads.
      event.waitUntil(warm(WARM_PATHS.capture));
      event.respondWith(receive(scope, request, () => event.waitUntil(warm(WARM_PATHS.upload))));
    } else if (request.method === "GET" && url.pathname === SHARE_PAGE_PATH) {
      event.respondWith(passOn(request, url));
    }
  });
}
