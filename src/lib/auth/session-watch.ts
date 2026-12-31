import { endedReasonOf, type EndedReason } from "./marker-cookies";
import { PAGE_ACCOUNT_HEADER, SESSION_CHECK_PATH } from "./page-account";

// How a tab learns that the session changed in another tab. The signal says
// only that something changed: it carries no account, no address and no item.
// A tab that hears it asks the server whether it is still signed in as the
// account it was drawn for, and loads itself again if it is not.

export const SESSION_CHANNEL = "tuckaway-session";
export const SESSION_CHANGED = "session-changed";

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

export type SessionAnswer = "same" | EndedReason | "changed" | "unknown";

const TIMEOUT_MS = 10_000;

/**
 * Is the browser still signed in as `owner`?
 * - `same`: yes.
 * - `ended` or `stopped`: no, and it was ended from elsewhere, or the account
 *   is stopped: the proxy's header says so (USE-389). The page must go, and
 *   with it what this phone keeps for the account.
 * - `changed`: signed out in another way, such as a session that ran out, or
 *   signed in as someone else. The page must go, and nothing else.
 * - `unknown`: no usable answer (offline, a server fault). Nothing is done on
 *   this alone: the server still refuses anything the page sends for the
 *   wrong account.
 * Never throws.
 */
export async function checkSession(fetcher: Fetcher, owner: string): Promise<SessionAnswer> {
  try {
    const response = await fetcher(SESSION_CHECK_PATH, {
      headers: { accept: "application/json", [PAGE_ACCOUNT_HEADER]: owner },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 204) return "same";
    if (response.status === 401) return endedReasonOf(response.headers) ?? "changed";
    if (response.status === 409) return "changed";
    return "unknown";
  } catch {
    return "unknown";
  }
}

export type SessionVerdict = "same" | "signed_out" | "account_changed" | "unknown";

/**
 * Is this browser still signed in as `owner`, told apart: `signed_out`, or
 * `account_changed` for another account. `unknown`: no usable answer, as when
 * offline. Asked before something waiting is acted on: the export's Save
 * (threat 119) and an import's "Resume" (USE-149). Never throws.
 */
export async function sessionVerdict(fetcher: Fetcher, owner: string): Promise<SessionVerdict> {
  try {
    const response = await fetcher(SESSION_CHECK_PATH, {
      method: "GET",
      headers: { accept: "application/json", [PAGE_ACCOUNT_HEADER]: owner },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 204) return "same";
    if (response.status === 401) return "signed_out";
    if (response.status === 409) return "account_changed";
    return "unknown";
  } catch {
    return "unknown";
  }
}

export type SessionVerifier = {
  /** Ask the server now, or once more after the question already on its way. */
  verify(): Promise<void>;
  /** The answer on its way, if there is one, no longer counts: ask once more after it. */
  outdate(): void;
  /** Stop: no further check starts, and neither `onChanged` nor `onSettled` is called. */
  stop(): void;
};

/**
 * Runs `check` when asked, one at a time, and calls `onChanged` once, the
 * first time it answers `changed`, `ended` or `stopped`, with that answer. A
 * request made while a check is waiting for its answer is not dropped: one
 * more check runs after it, because the answer on its way may have been given
 * before the change it is asked about. Any number of requests in that time
 * make one more check, not several.
 *
 * `onSettled` is called when every request has its answer and none of them
 * says the session changed: `same`, or `unknown`.
 */
export function sessionVerifier(check: () => Promise<SessionAnswer>, onChanged: (answer: "changed" | EndedReason) => void, onSettled: (answer: "same" | "unknown") => void = () => {}): SessionVerifier {
  let checking = false;
  let again = false;
  let stopped = false;

  async function verify(): Promise<void> {
    if (stopped) return;
    if (checking) {
      again = true;
      return;
    }
    checking = true;
    let result: SessionAnswer;
    try {
      do {
        again = false;
        result = await check();
        if (stopped) return;
        if (result !== "same" && result !== "unknown") {
          stopped = true;
          onChanged(result);
          return;
        }
      } while (again);
    } finally {
      checking = false;
    }
    onSettled(result);
  }

  return {
    verify,
    outdate() {
      // With none on its way this says nothing: a check starts with it unset.
      again = true;
    },
    stop() {
      stopped = true;
    },
  };
}

/**
 * How often a tab on the screen asks whether it is still signed in. "Sign
 * out everywhere" on another device cannot reach this one, so without the
 * question a page left open would show its items until its next request.
 * About 12 requests an hour per visible tab. The architect's recommendation,
 * awaiting the owner's decision (USE-48, question 5).
 */
export const VISIBLE_CHECK_MS = 5 * 60 * 1000;

export type Timers = {
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(timer: unknown): void;
};

/**
 * Call `verify` every VISIBLE_CHECK_MS while `isVisible()` says the tab is on
 * the screen; a hidden tab asks nothing and is asked again when it comes back
 * to the front (SessionWatch's own check). Returns the function that stops it.
 */
export function checkWhileVisible(verify: () => void, isVisible: () => boolean, timers: Timers): () => void {
  const timer = timers.setInterval(() => {
    if (isVisible()) verify();
  }, VISIBLE_CHECK_MS);
  return () => timers.clearInterval(timer);
}

// Export and import stop by rules of their own, and a share page that loads
// again could offer one account's share to the next (USE-333).
const LEFT_ALONE = new Set(["/export", "/import", "/share"]);

/** Whether the page at `pathname` checks its session here, and loads again when it changed. */
export function isWatched(pathname: string): boolean {
  return !LEFT_ALONE.has(pathname);
}

/**
 * What has become of a page since it began to load: whether it has ever been
 * on the screen, and whether it has ever been behind. `now` is the document's
 * `visibilityState`, and `earlier` the browser's record of it since the start
 * (its "visibility-state" performance entries), empty where it keeps none.
 */
export function seenSoFar(now: string, earlier: readonly { name: string }[]): { shown: boolean; behind: boolean } {
  const all = [now, ...earlier.map((entry) => entry.name)];
  return { shown: all.includes("visible"), behind: all.includes("hidden") };
}

/** Tell the other tabs of this browser that the session may have changed. Says nothing else. */
export function announceSessionChange(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(SESSION_CHANNEL);
  channel.postMessage(SESSION_CHANGED);
  channel.close();
}
