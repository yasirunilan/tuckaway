// One tab of a browser sends an account's import at a time (USE-155). A tab
// sends an import, or drops one's record, only while it holds the browser
// lock named for the account (Web Locks). The browser keeps the lock while
// the tab lives and lets it go when the tab is closed, reloaded or crashes,
// so nothing here depends on a timer, which browsers slow down in a tab that
// isn't in front. Nothing is kept on the device: the name, with the account's
// id, is only in the browser's memory (threat 106).
//
// The lock is never waited for: a press that doesn't get it says so at once.
// A request that waited would also make every other tab's request fail.
//
// Without Web Locks, or when a call to them fails, every tab may send and no
// tab is seen sending, as before USE-155: the server stores each image once.

export type Sending = {
  /**
   * Takes the lock to send an import. True when this tab has it now, or had
   * it already; false when another tab has it.
   */
  take(): Promise<boolean>;
  /**
   * This tab sends no more: lets the lock go, once `after` has ended when it
   * is given, unless the lock was taken again meanwhile. Without a lock,
   * nothing.
   */
  release(after?: Promise<unknown>): void;
  /** Whether this tab took the lock to send an import, and hasn't let it go. */
  holds(): boolean;
  /**
   * Drops an import's record: runs `act` with the lock, and lets go of a
   * lock taken only for it. False, with nothing run, when another tab has it.
   */
  only(act: () => Promise<unknown>): Promise<boolean>;
  /** Whether another tab has the lock now. */
  elsewhere(): Promise<boolean>;
};

/** The part of `navigator.locks` used here; tests pass their own. */
export type Locks = Pick<LockManager, "request" | "query">;

const lockName = (account: string) => `tuckaway-import:${account}`;

function browserLocks(): Locks | null {
  // Not on the server: Node.js has locks of its own, which say nothing of anyone's tabs.
  if (typeof window === "undefined") return null;
  return navigator.locks ?? null;
}

/** For a browser without Web Locks. */
const NO_LOCKS: Sending = {
  take: async () => true,
  release: () => {},
  holds: () => true,
  only: async (act) => {
    await act();
    return true;
  },
  elsewhere: async () => false,
};

function createSending(name: string, locks: Locks): Sending {
  // Ends the browser's hold; null while this tab doesn't have the lock.
  let end: (() => void) | null = null;
  // What the tab has it for.
  let sends = false;
  let drops = 0;
  let takes = 0;
  let asking: Promise<boolean> | null = null;
  // Resolves once the browser has taken back the lock this tab last let go. Until then it still counts as held.
  let back: Promise<unknown> = Promise.resolve();

  async function ask(): Promise<boolean> {
    await back;
    return new Promise((resolve) => {
      const request = async () => {
        let had = false;
        try {
          await locks.request(name, { ifAvailable: true }, (lock) => {
            if (!lock) return resolve(false);
            had = true;
            return new Promise<void>((done) => {
              end = done;
              resolve(true);
            });
          });
        } catch {
          // The browser took the lock away, or can't give one: then this tab goes on as if there were none.
          end = had ? null : () => {};
          resolve(true);
        }
      };
      back = request();
    });
  }

  /** Asks the browser, once for all who ask at the same time. */
  function get(): Promise<boolean> {
    asking ??= ask().finally(() => (asking = null));
    return asking;
  }

  function letGo() {
    if (sends || drops > 0) return;
    end?.();
    end = null;
  }

  async function hold(act: () => Promise<unknown>): Promise<true> {
    drops += 1;
    try {
      await act();
    } finally {
      drops -= 1;
      letGo();
    }
    return true;
  }

  return {
    async take() {
      // With no wait when this tab has the lock: a drop that ends meanwhile would let it go.
      if (!end && !(await get())) return false;
      takes += 1;
      sends = true;
      return true;
    },
    release(after) {
      const as = takes;
      const now = () => {
        if (takes !== as) return;
        sends = false;
        letGo();
      };
      if (after) void after.then(now, now);
      else now();
    },
    holds: () => sends && end !== null,
    only: (act) => (end ? hold(act) : get().then((given) => given && hold(act))),
    async elsewhere() {
      if (end) return false;
      await (asking ?? back);
      if (end) return false;
      try {
        const { held = [] } = await locks.query();
        return end === null && held.some((lock) => lock.name === name);
      } catch {
        return false;
      }
    },
  };
}

// One for each account and tab, whoever asks: the import page, the same page
// put in afresh, and Settings, which must not take this tab for another.
const made = new WeakMap<Locks, Map<string, Sending>>();

/** Who sends `account`'s import in this browser, as this tab sees it. */
export function sendingOf(account: string, locks: Locks | null = browserLocks()): Sending {
  if (!locks) return NO_LOCKS;
  const mine = made.get(locks) ?? new Map<string, Sending>();
  made.set(locks, mine);
  const sending = mine.get(account) ?? createSending(lockName(account), locks);
  mine.set(account, sending);
  return sending;
}
