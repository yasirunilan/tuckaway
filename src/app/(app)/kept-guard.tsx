"use client";

import { useEffect, useRef } from "react";

import { reasonHere, removeMarkers } from "@/lib/auth/marker-cookies";
import { clearAllImportRecords } from "@/lib/import/device-store";
import { markSignedOut } from "@/lib/import/writer";
import { emptyKept, keepOnlyFor } from "@/lib/share/sign-out";

/**
 * When a page loads for a signed-in account, what this phone keeps for any
 * other account goes (USE-389, threat 100): a phone may have changed hands
 * with no sign-out seen here. In the layout, so it runs whatever page a
 * document opens on.
 *
 * "Try again" and the reply to an action can draw the layout again. That says
 * nothing more for the same account, so the reply to a sign-out can't undo the
 * marker it sets.
 *
 * With a sign-out marker still there, it first does what the marker asks, as
 * the sign-in page does (src/app/session-signal.tsx), and only then deletes
 * it. A page can be drawn for a session that has just ended elsewhere, because
 * its token is checked without asking the sign-in service. If another tab has
 * found that out, deleting its marker unread would leave everything here.
 *
 * With no account, for a page that needs none or an answer that failed, it
 * does nothing. It draws nothing, and nothing waits for it.
 */
export function KeptGuard({ account }: { account: Promise<string | null> }) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    let current = true;
    // Wrapped, because `then` on a promise from the server gives none back.
    void Promise.resolve(account).then(async (id) => {
      // An answer that a later drawing has overtaken could name an account that is gone.
      if (!current || id === null || id === last.current) return;
      last.current = id;
      const why = reasonHere();
      if (why === null) return keepOnlyFor(id);
      // The time first, so a tab that is importing writes no record back after the clear.
      markSignedOut(Date.now());
      // Both asked at once, in this order: the marker's part is about the account this phone remembers, whoever this page is for.
      await Promise.all([clearAllImportRecords(), emptyKept(null, why), keepOnlyFor(id)]);
      removeMarkers();
    });
    return () => {
      current = false;
    };
  }, [account]);
  return null;
}
