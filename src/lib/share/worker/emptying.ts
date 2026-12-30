import { isMarker, isOver, markerNames } from "@/lib/auth/marker-cookies";
import { clearAllImportRecords } from "@/lib/import/device-store";

import { readRequest, type WorkerRequest } from "../messages";
import { dismissRecord, dropOthers, emptyAccount, forgetAccount, SHARE_CACHE } from "../store";
import { createQueue } from "./queue";
import type { CookieChangeEvent, MessageEvent, WorkerScope } from "./scope";

// What the share worker does when someone signs out or in (USE-389): it
// empties what this phone keeps for an account, with the rules in ../store.ts.
// It does so when a page of the app asks (../sign-out.ts), and by itself when
// one of the two marker cookies is set, with no page open at all. The browser
// starts it for either, and keeps it running until it is done. A line that is
// dismissed on home (USE-402) takes its turn on the same queue, so it can't
// write back a record that a sign-out is taking away.
//
// It writes nothing but that mark, makes no request, and tells no page
// anything but that it is done.

export type Emptying = {
  /** Asks the browser to tell the worker of the two marker cookies. On every activation. */
  watch(): Promise<void>;
  onCookieChange(event: Pick<CookieChangeEvent, "changed">): Promise<void>;
  onMessage(event: Pick<MessageEvent, "data" | "source" | "ports">): Promise<void>;
};

export function createEmptying(scope: WorkerScope): Emptying {
  const inTurn = createQueue();

  async function withCache(work: (cache: Cache) => Promise<void>): Promise<void> {
    if (await scope.caches.has(SHARE_CACHE)) await work(await scope.caches.open(SHARE_CACHE));
  }

  /** `pageAccount`: the account of the page that asks, or null when none says. This device's import records go too, whoever's (threat 106). */
  async function empty(pageAccount: string | null, over: boolean): Promise<void> {
    try {
      await withCache((cache) => emptyAccount(cache, pageAccount, over));
    } finally {
      await clearAllImportRecords();
    }
  }

  function answer(request: WorkerRequest): Promise<void> {
    switch (request.type) {
      case "account":
        return withCache((cache) => dropOthers(cache, request.account));
      case "empty":
        return empty(request.account, request.over);
      case "forget":
        return withCache(forgetAccount);
      case "dismiss":
        return withCache((cache) => dismissRecord(cache, request.id));
    }
  }

  /** Whether a message comes from a page of this app, and not from another site or another worker. */
  function fromOwnPage(source: MessageEvent["source"]): boolean {
    return source?.type === "window" && source.url.startsWith(`${scope.location.origin}/`);
  }

  return {
    async watch() {
      try {
        // Refused at a first installation, before there is an active worker, so
        // it is asked at every activation; asking again changes nothing. With no
        // address given it is the scope's, which a cookie for the whole site reaches.
        await scope.registration.cookies?.subscribe(markerNames().map((name) => ({ name })));
      } catch {
        // The sign-in page reads the markers instead, within their ten minutes.
      }
    },

    async onCookieChange(event) {
      for (const { name, value } of event.changed) {
        if (name === undefined || !isMarker(name, value)) continue;
        await inTurn(async () => {
          // Read again: the sign-in page or a new session may have deleted it since.
          const now = await scope.cookieStore?.get(name);
          if (now?.value === value) await empty(null, isOver(name, value));
        });
      }
    },

    async onMessage(event) {
      const request = readRequest(event.data);
      if (request === null || !fromOwnPage(event.source)) return;
      await inTurn(() => answer(request));
      // Only once it is done: without an answer the page does the work itself.
      event.ports[0]?.postMessage(true);
    },
  };
}
