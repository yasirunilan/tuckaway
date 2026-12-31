import { SHARE_NEWS, type ShareNews } from "../messages";
import { SHARE_CACHE } from "../store";
import { createQueue, type Queue } from "./queue";
import type { WorkerScope } from "./scope";

/** What the worker's parts share. */
export type WorkerContext = {
  scope: WorkerScope;
  /** One change of what the phone keeps at a time, in the order asked (./queue.ts). A request to the server never holds a turn, and an arriving share waits for one 2 seconds at most (./receive.ts). */
  inTurn: Queue;
  cache(): Promise<Cache>;
  /** Tells every open page of the app, home and Settings included, which are outside the worker's scope. Never throws. */
  tell(news: Omit<ShareNews, "type">): Promise<void>;
};

export function createContext(scope: WorkerScope): WorkerContext {
  return {
    scope,
    inTurn: createQueue(),
    cache: () => scope.caches.open(SHARE_CACHE),
    async tell(news) {
      try {
        for (const page of await scope.clients.matchAll({ type: "window", includeUncontrolled: true })) page.postMessage({ type: SHARE_NEWS, ...news });
      } catch {
        // A page that missed it reads the phone at its next load.
      }
    },
  };
}
