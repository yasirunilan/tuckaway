import { WARM_PATHS } from "@/lib/save/warm";

import { MAX_ENTRIES, SHARE_CACHE } from "../store";
import { createContext } from "./context";
import { createEmptying } from "./emptying";
import { SYNC_END_TAG, SYNC_TAG } from "./keep";
import { passOn, prune, receive, SHARE_PAGE_PATH, SHARE_TARGET_PATH } from "./receive";
import { createRequests } from "./requests";
import type { WorkerScope } from "./scope";
import { createSender } from "./send";
import { createWarmer } from "./warm";

// Tuckaway's service worker. Its job is the Android share target: it
// catches what another app shares, keeps it on this device, and sends the
// window to the signed-in page at /share, which saves it through the same
// endpoints as the add sheet. A share made while the phone is offline is kept
// here (./keep.ts) and saved from here once the phone is back online, with no
// page open (./send.ts, USE-404).
// It also empties what this phone keeps for an account at a sign-out, even
// with no page open (./emptying.ts, USE-389).
//
// Built from this folder into one classic script, public/sw.js, by
// scripts/build-share-worker.mjs, so it runs the app's own names and rules
// (USE-388). A new version takes over at once, on every phone at its next
// open (src/app/share-worker.tsx).
//
// Registered with scope /share, so it starts only for /share and
// /share-target and never sees any other page or endpoint. It handles exactly
// two navigations and lets everything else through untouched. It loads no
// other script and caches no reply of the app. It reads two cookies, the
// short-lived markers a sign-out leaves, and never the session's, which no
// script can read. The requests it makes of its own are a warm-up (./warm.ts),
// the saves of the shares that wait, and before those a look whether the
// connection works (./reach.ts).
// See docs/ARCHITECTURE.md, "Installable app and share target".

/** How long the second name's event goes on after the first's (./keep.ts). */
const END_AFTER_MS = 1_000;

export function startShareWorker(scope: WorkerScope): void {
  const context = createContext(scope);
  const warm = createWarmer(scope);
  const emptying = createEmptying(context);
  const sender = createSender(context, emptying);
  const onRequest = createRequests(context, emptying, sender);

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
        await context.inTurn(async () => prune(await context.cache(), Date.now, MAX_ENTRIES));
        await sender.settle();
      })(),
    );
    event.waitUntil(emptying.watch());
  });

  scope.addEventListener("message", (event) => event.waitUntil(onRequest(event)));
  scope.addEventListener("cookiechange", (event) => event.waitUntil(emptying.onCookieChange(event)));

  /** The end of the last event for what waits, well or not. Over, in a worker that was just started. */
  let ended: Promise<unknown> = Promise.resolve();

  scope.addEventListener("sync", (event) => {
    if (event.tag === SYNC_TAG) {
      const tried = sender.send("browser").then((run) => {
        // A run that fails is one the browser tries again, a few minutes later.
        if (run === "retry") throw new Error("Some shares still wait");
      });
      // Noted before anything is waited for: the second name's event can come right after this one.
      ended = tried.catch(() => {});
      event.waitUntil(tried);
    } else if (event.tag === SYNC_END_TAG) {
      // Only has to end last, and always well: a try that failed is the first event's to say.
      event.waitUntil(ended.then(() => new Promise((resolve) => setTimeout(resolve, END_AFTER_MS))));
    }
  });

  scope.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.mode !== "navigate") return;
    const url = new URL(request.url);
    if (url.origin !== scope.location.origin) return;
    if (request.method === "POST" && url.pathname === SHARE_TARGET_PATH && url.search === "") {
      // Started before the share is read, so the save's function starts while it is kept and its page loads.
      event.waitUntil(warm(WARM_PATHS.capture));
      event.respondWith(receive(context, request, () => event.waitUntil(warm(WARM_PATHS.upload))));
    } else if (request.method === "GET" && url.pathname === SHARE_PAGE_PATH) {
      event.respondWith(passOn(context, request, url, (work) => event.waitUntil(sender.settle().then(() => context.inTurn(work)))));
    }
  });
}
