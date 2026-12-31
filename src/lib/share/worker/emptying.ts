import { markerNames, markerReason } from "@/lib/auth/marker-cookies";
import { clearAllImportRecords } from "@/lib/import/device-store";

import { emptyAccount, SHARE_CACHE, type SignOutReason } from "../store";
import type { WorkerContext } from "./context";
import type { CookieChangeEvent } from "./scope";

// What the share worker does when a session is over on this phone (USE-389):
// it empties what the phone keeps for its account, with the rules in
// ../store.ts. It does so when a page of the app asks (./requests.ts), when a
// save it sends finds the session ended (./send.ts), and by itself when one of
// the two marker cookies is set, with no page open at all. The browser starts
// it for the cookie, and keeps it running until it is done.
//
// It makes no request, and leaves the sign-in page a note of how many shares
// went and why.

export type Emptying = {
  /** Asks the browser to tell the worker of the two marker cookies. On every activation. */
  watch(): Promise<void>;
  onCookieChange(event: Pick<CookieChangeEvent, "changed">): Promise<void>;
  /**
   * Empties the phone, in a turn the caller has (./queue.ts). `pageAccount`:
   * the account of the page that asks, or null when none says. This device's
   * import records go too, whoever's (threat 106).
   */
  empty(pageAccount: string | null, why: SignOutReason): Promise<void>;
};

export function createEmptying({ scope, inTurn, cache }: WorkerContext): Emptying {
  async function empty(pageAccount: string | null, why: SignOutReason): Promise<void> {
    try {
      // Looked for first: opening it would make it.
      if (await scope.caches.has(SHARE_CACHE)) await emptyAccount(await cache(), pageAccount, why, Date.now());
    } finally {
      await clearAllImportRecords();
    }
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
        const why = markerReason(name, value);
        if (name === undefined || why === null) continue;
        await inTurn(async () => {
          // Read again: the sign-in page or a new session may have deleted it since.
          const now = await scope.cookieStore?.get(name);
          if (now?.value === value) await empty(null, why);
        });
      }
    },

    empty,
  };
}
