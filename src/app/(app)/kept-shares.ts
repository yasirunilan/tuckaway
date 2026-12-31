import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { homeShares, noteHomeShares } from "@/lib/items/kept-home";
import { watchShareNews } from "@/lib/share/ask-worker";
import { dismissShare, isNothingKept, NOTHING_KEPT, readKept, savedOf, type KeptShares } from "@/lib/share/kept";
import { nowSavedText } from "@/lib/share/kept-words";

// What home and Settings show of the shares this phone keeps to be saved later
// (USE-402; docs/DESIGN.md, "Shares saved later"). Both read it from the phone
// each time they are shown, and again when the share worker tells of a share.
// With nothing kept, neither is drawn again and the server is asked no more
// than before.

/** After the last share of a run is saved, home waits this long for the next to start before it says how many were. */
export const RUN_ENDS_MS = 500;
/** The longest home waits to hear what came of a share that is being sent: longer than any save may take. The browser may have stopped the worker. */
export const SENDING_MAX_MS = 120_000;

/**
 * Hears when the browser brings this page back as it was left, with its whole
 * document: nothing that the worker told meanwhile has reached it.
 */
export function watchBroughtBack(back: () => void): () => void {
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) back();
  };
  window.addEventListener("pageshow", onPageShow);
  return () => window.removeEventListener("pageshow", onPageShow);
}

type HomeOptions = {
  owner: string;
  /**
   * Reads home's list again. What `withAnswer` gives back is called as the
   * answer is taken, so that both are drawn at once. `broughtBack`: the
   * browser itself has just brought home back.
   */
  readList(withAnswer: () => Promise<() => void>, broughtBack?: boolean): Promise<void>;
  /** Says one line through home's status region. */
  say(text: string): void;
};

/**
 * Home's: how many of `owner`'s shares wait, and which weren't saved. When
 * some that waited are saved while home is shown, home's own list is read
 * again, so that the notice leaves as the items arrive. How many were saved is
 * said once for the whole run: the worker sends one after another. When the
 * browser itself brings home back, the list is read again whatever is kept
 * (USE-154), and the phone with it.
 */
export function useHomeShares({ owner, readList, say }: HomeOptions): { shares: KeptShares; dismiss(id: string): void } {
  const [held, setHeld] = useState(() => ({ owner, shares: homeShares(owner) ?? NOTHING_KEPT }));
  // Not `held` as it is: if it was read for another account, it is not drawn.
  const shares = held.owner === owner ? held.shares : NOTHING_KEPT;
  // Copied while home is shown, for the next home of this document.
  useLayoutEffect(() => noteHomeShares(owner, shares), [owner, shares]);
  const latest = useRef({ readList, say });
  useLayoutEffect(() => {
    latest.current = { readList, say };
  });

  useEffect(() => {
    let shown = true;
    const take = (next: KeptShares) => setHeld((before) => (before.owner === owner && isNothingKept(before.shares) && isNothingKept(next) ? before : { owner, shares: next }));
    const read = async () => {
      const next = await readKept(owner, Date.now());
      return () => {
        if (shown) take(next);
      };
    };
    const show = async () => (await read())();
    /** Home's list and the phone, read again and drawn at once. */
    async function showWithList(broughtBack = false) {
      let drawn = false;
      await latest.current.readList(async () => {
        const draw = await read();
        return () => {
          drawn = true;
          draw();
        };
      }, broughtBack);
      // A newer page came instead, as for a link to home: it has the items.
      if (!drawn) await show();
    }

    // Shares the worker saved that no read of the list has started for, one read at a time.
    let due = false;
    let reading = Promise.resolve();
    function arrive() {
      due = true;
      reading = reading.then(async () => {
        if (!due || !shown) return;
        due = false;
        await showWithList();
      });
    }

    // Those saved since home last said how many.
    const run = new Set<string>();
    const told = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function runEnded() {
      const ids = new Set(run);
      run.clear();
      // The items are in the list by then, for whoever goes to look.
      await reading;
      // Whose they are is in their records. Another account's are not this home's to tell.
      const { length } = await savedOf(owner, ids);
      if (shown && length > 0) latest.current.say(nowSavedText(length));
    }
    function endsIn(ms: number) {
      clearTimeout(timer);
      if (run.size > 0) timer = setTimeout(() => void runEnded(), ms);
    }

    void show();
    const stop = watchShareNews(({ id, state }) => {
      if (state === "sending") return endsIn(SENDING_MAX_MS);
      if (state !== "saved") void show();
      else if (!told.has(id)) {
        told.add(id);
        run.add(id);
        arrive();
      }
      endsIn(RUN_ENDS_MS);
    });
    const stopWatching = watchBroughtBack(() => void showWithList(true));
    return () => {
      shown = false;
      stop();
      stopWatching();
      clearTimeout(timer);
    };
  }, [owner]);

  const dismiss = useCallback(
    (id: string) => {
      setHeld((now) => (now.owner === owner ? { owner, shares: { ...now.shares, ended: now.shares.ended.filter((share) => share.id !== id) } } : now));
      void dismissShare(id);
    },
    [owner],
  );
  return { shares, dismiss };
}

/** Settings': how many of `owner`'s shares wait. */
export function useWaitingShares(owner: string): number {
  const [held, setHeld] = useState({ owner, waiting: 0 });
  useEffect(() => {
    let shown = true;
    const show = async () => {
      const { waiting } = await readKept(owner, Date.now());
      if (shown) setHeld((before) => (before.owner === owner && before.waiting === waiting ? before : { owner, waiting }));
    };
    void show();
    const stop = watchShareNews(({ state }) => {
      if (state !== "sending") void show();
    });
    const stopWatching = watchBroughtBack(() => void show());
    return () => {
      shown = false;
      stop();
      stopWatching();
    };
  }, [owner]);
  return held.owner === owner ? held.waiting : 0;
}
