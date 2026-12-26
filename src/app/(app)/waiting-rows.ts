import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { pauseAnnouncement, pausedNow } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import { finishedLine, holdsRows, WaitingRowsWatch, type FinishedRow, type WaitingRow } from "@/lib/items/live";
import { noteSeen } from "@/lib/items/opened";
import type { ListItem } from "@/lib/items/summary";

import { checkSessionNow } from "./session-watch";

// Home's rows that wait turn into their finished rows by themselves while
// home is on screen (USE-336; docs/DESIGN.md, "Home fills in a waiting row by
// itself"). The asking is src/lib/items/live.ts; this hands it home's rows
// and draws what it brings back. A finished row is laid over its row through
// the overlay the item page feeds (`noteSeen`), so nothing in home's own list
// (its rows, cursor and what the server has sent) changes: the row changes in
// place, and nothing is added, removed or moved.

// Whose pause was said in this visit: once a visit, as on the import page.
const pauseSaid = new Set<string>();

/** For tests: forget which pauses were said. */
export function resetPauseSaid(): void {
  pauseSaid.clear();
}

type Options = {
  owner: string;
  /** Home's rows as it draws them. Those waiting, and stored, are asked about. */
  items: readonly ListItem[];
  /** The ceiling as home shows it, or null where home shows none. */
  budget: BudgetStatus | null;
  /** An answer brought the ceiling while a row waits: home's pause notice follows it, and a new pause is said once a visit. Left out where home shows no notice. */
  onBudget?(budget: BudgetStatus): void;
  onAccountChanged(): void;
  /** Says one line, politely: the region waits while a sheet is open. */
  say(text: string): void;
};

/**
 * The rows of `items` that wait and that the server has stored. An image
 * still uploading isn't stored yet. A row saved in this visit keeps its
 * place among this visit's saves (`savedHere`) until the server's copy of it
 * takes its place.
 */
function waitingOf(items: readonly ListItem[]): WaitingRow[] {
  return items
    .filter((item) => item.status === "pending")
    .map((item) => ({ id: item.id, kind: item.kind, createdAt: item.createdAt, ...(item.savedHere === undefined ? {} : { savedHere: item.savedHere }) }));
}

/**
 * Asks about home's waiting rows while home is shown and on screen. Returns
 * the watch, which home tells of the answers that already carry its rows'
 * states: its own first-page read, and "Show more".
 */
export function useWaitingRows({ owner, items, budget, onBudget, onAccountChanged, say }: Options): WaitingRowsWatch {
  // One watch for each account the list is drawn for: a list drawn for
  // another account asks nothing for the one before.
  const [made, setMade] = useState(() => ({ owner, watch: watchFor(owner) }));
  if (made.owner !== owner) setMade({ owner, watch: watchFor(owner) });
  const watch = made.watch;

  // Its answers go to what home draws now. A layout effect, so they are in
  // place before any effect of this commit can start an ask.
  useLayoutEffect(() =>
    watch.handle({
      onFinished: (rows) => finished(owner, rows, say),
      onBudget: (next) => {
        if (!onBudget) return;
        const now = Date.now();
        const paused = holdsRows(next) ? pausedNow(next, now) : null;
        // A pause an answer brings is said once a visit, in the import page's words for it.
        if (paused && !(budget && pausedNow(budget, now) === paused) && !pauseSaid.has(owner)) {
          pauseSaid.add(owner);
          say(pauseAnnouncement(next, paused, now));
        }
        onBudget(next);
      },
      onAccountChanged,
      onSignedOut: checkSessionNow,
    }),
  );

  // The rows that wait, whenever they change.
  const waiting = waitingOf(items);
  const key = waiting.map((row) => row.id).join(",");
  const rows = useRef(waiting);
  useLayoutEffect(() => {
    rows.current = waiting;
  });
  useEffect(() => watch.setRows(rows.current), [watch, key]);
  useEffect(() => watch.setBudget(budget), [watch, budget]);

  // Shown and hidden with home: React runs this effect's clean-up when the
  // router hides home, and the effect again when it shows it. The tab's own
  // hiding and showing come as `visibilitychange`, and a connection that
  // comes back as `online`.
  useEffect(() => {
    watch.show();
    const onVisibility = () => watch.visibilityChanged();
    const onOnline = () => watch.online();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      watch.hide();
    };
  }, [watch]);

  return watch;
}

/** A watch for `owner`, asking from this document. */
function watchFor(owner: string): WaitingRowsWatch {
  return new WaitingRowsWatch(owner, {
    fetcher: (input, init) => fetch(input, init),
    now: () => Date.now(),
    setTimer: (run, ms) => window.setTimeout(run, ms),
    clearTimer: (timer) => window.clearTimeout(timer as number),
    visible: () => document.visibilityState === "visible",
  });
}

/** The rows an answer finished: each laid over its row, fresh, then one line for them all. */
function finished(owner: string, rows: readonly FinishedRow[], say: (text: string) => void) {
  for (const { id, row } of rows) noteSeen(owner, id, row, { fresh: true });
  const line = finishedLine(rows);
  if (line) say(line);
}
