import { endedReasonOf, type EndedReason } from "@/lib/auth/marker-cookies";
import { isLimitRefusal } from "@/lib/limits/limits";
import { MINUTE_SECONDS } from "@/lib/limits/slow-down";
import type { Fetcher } from "@/lib/save/client";

import { interpretShare } from "../interpret";
import { saveShare, type ShareSaveResult } from "../save";
import { endOverdue, finishShare, keptShares, rememberedAccount, SHARE_CACHE, shareState, type EndCause, type StoredShare, waitingFor } from "../store";
import type { WorkerContext } from "./context";
import type { Emptying } from "./emptying";
import { askBrowser } from "./keep";
import { untilConnected } from "./reach";

// Saving the shares that wait on this phone (USE-404, decision 201). The
// browser starts the worker for it once the phone is back online (Background
// Sync), and each page of the app asks for it as it loads. Only the worker
// sends a kept share, one at a time and the oldest first, through the share
// page's own save: the share's id is the item's, so the same share sent twice
// is one item.
//
// A share is sent only while the account it was shared for is the one signed
// in here, and every request names that account, so the server refuses it when
// the session is another's (`X-Tuckaway-Account`).

/** `retry`: some shares still wait, and the browser is asked to try again. */
export type Run = "done" | "retry";

export type Sender = {
  /** Saves what waits. A call while one runs gets the same, which then reads the phone once more; after a save without an answer it does so only for a page. One that the browser started first waits for a connection that works (./reach.ts), unless a page asks too. */
  send(startedBy: "browser" | "page"): Promise<Run>;
  /** The same for a page that asks. It also asks the browser to try again later, if this isn't enough. The browser counts its tries from the start only if it had given up or is trying right now. */
  sendForPage(): Promise<void>;
  /** Ends the shares that have waited their time, and tells the open pages. */
  settle(): Promise<void>;
};

/** What the save's client doesn't say of a reply: whether one came at all, why the session is over, and that the share's id is taken. */
type Reply = { came: boolean; over: EndedReason | null; taken: boolean };

/** How a pass over what waits ended. `unanswered`: at a save that got no answer at all. */
type Passed = Run | "unanswered";

type Outcome = { does: "saved" } | { does: "end"; cause: EndCause; refusal?: unknown } | { does: "end_all" } | { does: "empty"; why: EndedReason } | { does: "wait"; run: Passed; busy?: true };

/** What comes of a share, row by row of the plan's table. Whatever another try can cure is left to one. */
function outcomeOf(result: ShareSaveResult, reply: Reply): Outcome {
  if (isLimitRefusal(result)) {
    const { outcome, ...numbers } = result;
    return { does: "end", cause: outcome === "import_cap" ? "other" : outcome, refusal: { error: outcome, ...numbers } };
  }
  switch (result.outcome) {
    case "saved":
      return { does: "saved" };
    case "slow_down":
      if (!result.slowDown.forTheDay) return { does: "wait", run: "retry" };
      return { does: "end", cause: "daily_limit", refusal: { error: "slow_down", retryAfter: result.slowDown.retryAfter } };
    case "session_busy":
      return { does: "wait", run: "retry", busy: true };
    case "refused":
    case "server":
    case "failed":
      // "failed" stands for an odd status too, which is an answer.
      return { does: "wait", run: reply.came ? "retry" : "unanswered" };
    case "signed_out":
      // A session that only ran out: the shares wait for the same person to sign in, and trying again before that is no use.
      return reply.over === null ? { does: "wait", run: "done" } : { does: "empty", why: reply.over };
    case "account_changed":
      return { does: "end_all" };
    case "rejected":
      // Its own id is taken: it was saved before, its reply was lost, and the item has been deleted since (threat 115).
      return { does: "end", cause: reply.taken ? "deleted" : "refused" };
    case "unusable_image":
      return { does: "end", cause: result.cause === "too_large" ? "too_large" : "unreadable" };
  }
}

export function createSender({ scope, inTurn, cache, tell }: WorkerContext, { empty }: Emptying): Sender {
  /** The share that is on its way to the server: its answer says what becomes of it, however long it has waited. */
  let sending: string | null = null;
  /** Whether a page has asked for what waits since the last save was sent. */
  let pageAsked = false;

  async function endThoseOver(store: Cache): Promise<void> {
    for (const { id, state } of await endOverdue(store, Date.now(), sending)) await tell({ id, state });
  }

  async function post(share: StoredShare & { account: string }): Promise<{ result: ShareSaveResult; reply: Reply }> {
    const what = interpretShare({ ...share, hasFile: false });
    let reply: Reply = { came: false, over: null, taken: false };
    const fetcher: Fetcher = async (input, init) => {
      const response = await fetch(input, init);
      // Read from a copy: the save's client reads the body too.
      const body = response.status === 409 ? ((await response.clone().json().catch(() => null)) as { error?: unknown } | null) : null;
      reply = { came: true, over: endedReasonOf(response.headers), taken: body?.error === "id_conflict" };
      return response;
    };
    if (what.kind === "refused") return { result: { outcome: "rejected" }, reply };
    pageAsked = false;
    const result = await saveShare({ what, id: share.id, owner: share.account, withTitle: true, fetcher, keepalive: false, image: async () => ({ ok: false, cause: "unsupported_type" }) });
    return { result, reply };
  }

  /** Whether a share still waits, for the account that is signed in here now. */
  async function stillWaits(store: Cache, { id, account }: StoredShare): Promise<boolean> {
    return (await rememberedAccount(store)) === account && (await shareState(store, id)) === "kept";
  }

  /**
   * The look before every request, the one after a wait too: what has waited
   * its time ends, and a share goes only if it still waits. From then on it is
   * on its way.
   */
  function mayGo(share: StoredShare): Promise<boolean> {
    return inTurn(async () => {
      const store = await cache();
      await endThoseOver(store);
      if (!(await stillWaits(store, share))) return false;
      sending = share.id;
      return true;
    });
  }

  /** Sends one share, and does what comes of it. Null: go on to the next. */
  async function sendOne(share: StoredShare & { account: string }): Promise<{ run: Passed; busy?: true } | null> {
    if (!(await mayGo(share))) return null;
    await tell({ id: share.id, state: "sending" });
    let { result, reply } = await post(share);
    if (result.outcome === "slow_down" && result.slowDown.retryAfter <= MINUTE_SECONDS) {
      // Too many requests in this minute: waited out once here, as the share page does. It isn't on its way
      // meanwhile, and the person may sign out, or its time may pass.
      sending = null;
      const { retryAfter } = result.slowDown;
      await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
      if (!(await mayGo(share))) return null;
      ({ result, reply } = await post(share));
    }
    const outcome = outcomeOf(result, reply);
    return inTurn(async () => {
      const store = await cache();
      // A sign-out, or another account's sign-in, came first: nothing of the share is here, and nothing is written.
      if (!(await stillWaits(store, share))) return null;
      switch (outcome.does) {
        case "saved":
          await finishShare(store, share.id, { state: "saved", cause: null }, Date.now());
          await tell({ id: share.id, state: "saved" });
          return null;
        case "end":
          await finishShare(store, share.id, { state: "ended", cause: outcome.cause }, Date.now());
          await tell({ id: share.id, state: "ended", ...(outcome.refusal === undefined ? {} : { refusal: outcome.refusal }) });
          return null;
        case "end_all":
          for (const { id } of await waitingFor(store, share.account)) {
            await finishShare(store, id, { state: "ended", cause: "account_changed" }, Date.now());
            await tell({ id, state: "ended" });
          }
          return { run: "done" };
        case "empty":
          await empty(share.account, outcome.why);
          return { run: "done" };
        case "wait":
          return outcome;
      }
    });
  }

  /** The account signed in here, and what of its shares is to be sent. What has waited its time ends first. */
  function toSend(): Promise<{ account: string | null; waiting: StoredShare[] }> {
    return inTurn(async () => {
      const store = await cache();
      await endThoseOver(store);
      const account = await rememberedAccount(store);
      const waiting = account === null ? [] : await waitingFor(store, account);
      // A newer version keeps pictures too: one waits for that version, and is never refused here.
      return { account, waiting: waiting.filter(({ kind }) => kind !== "image") };
    });
  }

  async function pass(looksFirst: boolean): Promise<Passed> {
    // Outside any turn, and the phone is read again after it: by then the person may have signed out.
    if (looksFirst && (await toSend()).waiting.length > 0) await untilConnected(scope, () => again);
    // Whoever has asked by now gets this pass, and needs no other.
    again = false;
    const { account, waiting } = await toSend();
    if (account === null) return "done";
    for (const share of waiting) {
      const stopped = await sendOne({ ...share, account }).finally(() => (sending = null));
      if (stopped === null) continue;
      // Each that still waits is told, so that no page says "Saving…" about one that isn't sent now.
      for (const { id } of await waitingFor(await cache(), account)) await tell({ id, state: "waiting", ...(stopped.busy ? { busy: true } : {}) });
      return stopped.run;
    }
    return "done";
  }

  let running: Promise<Run> | null = null;
  let again = false;

  function send(startedBy: "browser" | "page"): Promise<Run> {
    if (startedBy === "page") pageAsked = true;
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      again = false;
      let passed = await pass(startedBy === "browser");
      // A page that asked while a save hung: the app is in front by then, and Android lets its requests through. So what
      // waits is sent once more, but only once in a run, which has to end in time (./reach.ts). Never after an answer.
      let onceMore = true;
      while (passed === "done" ? again : passed === "unanswered" && pageAsked && onceMore) {
        if (passed === "unanswered") onceMore = false;
        passed = await pass(false);
      }
      return passed === "done" ? "done" : "retry";
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    send,

    async sendForPage() {
      if (!(await scope.caches.has(SHARE_CACHE)) || (await keptShares(await cache())).size === 0) return;
      const { sync } = scope.registration;
      try {
        // Asked before the first is sent: the browser may stop this worker once the page is closed.
        if (sync) await askBrowser(sync);
      } catch {
        // The next page asks again.
      }
      await send("page");
    },

    settle: () => inTurn(async () => endThoseOver(await cache())),
  };
}
