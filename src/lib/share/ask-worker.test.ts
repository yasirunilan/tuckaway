import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ANSWER_WAIT_MS, askToKeep, byWorkerOrPage, sendWaiting, watchShareNews } from "./ask-worker";
import { type FakeCache, FakeCacheStorage } from "./fake-caches";
import { FIRST, keepRecord, keepShare, shareId } from "./fake-kept";
import type { ShareNews } from "./messages";
import { SHARE_CACHE } from "./store";

// A page's side of keeping and saving shares later (USE-404). What the worker
// does is in sw-kept.test.ts, and what a page does for itself at a sign-out
// in sign-out.test.ts.

const ID = shareId(1);

let storage: FakeCacheStorage;
let cache: FakeCache;
let asked: unknown[];
const getRegistration = vi.fn();

/** A worker that answers with `reply`, or, without one, says nothing. */
function worker(...reply: unknown[]) {
  getRegistration.mockResolvedValue({
    active: {
      postMessage: (request: unknown, [port]: MessagePort[]) => {
        asked.push(request);
        for (const answer of reply) port.postMessage(answer);
        port.close();
      },
    },
  });
}

beforeEach(async () => {
  storage = new FakeCacheStorage();
  cache = await storage.open(SHARE_CACHE);
  asked = [];
  getRegistration.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("caches", storage);
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("asking the worker to keep a share", () => {
  it.each(["kept", "full", "not_kept", "saved", "ended", "nothing"])("gives back its answer: %s", async (answer) => {
    worker(answer);
    expect(await askToKeep(ID)).toBe(answer);
    expect(asked).toEqual([{ type: "keep", id: ID }]);
  });

  // Nothing says then that it is kept, so the page says that it isn't saved.
  it.each<[string, () => void]>([
    ["an answer it doesn't know", () => worker("made up")],
    ["an old worker's", () => worker(true)],
    ["no worker", () => getRegistration.mockResolvedValue(undefined)],
    ["a browser that refuses", () => getRegistration.mockRejectedValue(new Error("made up"))],
  ])("gives back nothing for %s", async (_what, given) => {
    given();
    expect(await askToKeep(ID)).toBeNull();
  });

  it("waits 2 seconds for one that says nothing", async () => {
    vi.useFakeTimers();
    worker();
    let answer: unknown = "not yet";
    void askToKeep(ID).then((given) => (answer = given));
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS - 1);
    expect(answer).toBe("not yet");
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBeNull();
  });
});

describe("asking the worker to save what waits", () => {
  it("is done when a share waits, whoever's, and says whether the worker took it on", async () => {
    await keepShare(cache, 1, FIRST, Date.now());
    worker(true);
    expect(await sendWaiting()).toBe(true);
    expect(asked).toEqual([{ type: "send" }]);
    getRegistration.mockResolvedValue(undefined);
    expect(await sendWaiting()).toBe(false);
  });

  it("isn't done when none does, and makes no store", async () => {
    worker(true);
    await keepRecord(cache, 1, FIRST, Date.now());
    expect(await sendWaiting()).toBe(false);
    await storage.delete(SHARE_CACHE);
    expect(await sendWaiting()).toBe(false);
    expect(await storage.keys()).toEqual([]);
    vi.stubGlobal("caches", undefined);
    expect(await sendWaiting()).toBe(false);
    expect(asked).toEqual([]);
  });

  it("never throws", async () => {
    vi.stubGlobal("caches", { has: async () => Promise.reject(new Error("made up")) });
    expect(await sendWaiting()).toBe(false);
  });
});

describe("what a page does by itself, with no worker", () => {
  it("is done in the order asked, one at a time, and one that fails stops none after it", async () => {
    const steps: string[] = [];
    const step = (name: string, ms: number) => async () => {
      steps.push(`${name} begins`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      steps.push(`${name} ends`);
      if (name === "second") throw new Error("made up");
    };
    await Promise.all([byWorkerOrPage({ type: "forget" }, step("first", 10)), byWorkerOrPage({ type: "forget" }, step("second", 1)), byWorkerOrPage({ type: "forget" }, step("third", 0))]);
    expect(steps).toEqual(["first", "second", "third"].flatMap((name) => [`${name} begins`, `${name} ends`]));
  });
});

describe("the worker's news", () => {
  it("reaches a page that listens, in its known forms only, until it stops", () => {
    const serviceWorker = Object.assign(new EventTarget(), { getRegistration });
    vi.stubGlobal("navigator", { serviceWorker });
    const heard: ShareNews[] = [];
    const stop = watchShareNews((news) => heard.push(news));
    const tell = (data: unknown) => serviceWorker.dispatchEvent(new MessageEvent("message", { data }));
    tell({ type: "tuckaway-share", id: ID, state: "sending" });
    tell({ type: "tuckaway-share", id: ID, state: "made up" });
    tell("made up");
    tell({ type: "tuckaway-share", id: ID, state: "waiting", busy: true });
    stop();
    tell({ type: "tuckaway-share", id: ID, state: "saved" });
    expect(heard.map(({ state }) => state)).toEqual(["sending", "waiting"]);
    vi.stubGlobal("navigator", {});
    expect(() => watchShareNews(() => {})()).not.toThrow();
  });
});
