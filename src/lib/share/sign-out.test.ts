import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ANSWER_WAIT_MS, askWorker } from "./ask-worker";
import { type FakeCache, FakeCacheStorage } from "./fake-caches";
import { allOf, FIRST, keepFor, type Kept, remember, REMEMBERED, SECOND } from "./fake-kept";
import { emptyKept, forgetSignedIn, keepOnlyFor, workerHearsOfCookies } from "./sign-out";
import { SHARE_CACHE } from "./store";

// A page's side of a sign-out (USE-389): it asks the share worker, and does
// the same by itself when the worker doesn't answer. The worker's side is in
// sw.test.ts, and the two together in a browser in
// tests/built/sign-out-empties.test.ts.

const NOW = 1_800_000_000_000;

let storage: FakeCacheStorage;
let cache: FakeCache;
let first: Kept;
let second: Kept;
let asked: unknown[];
const getRegistration = vi.fn();

/** A worker that answers, or one that says nothing. */
function worker(answers: boolean) {
  getRegistration.mockResolvedValue({
    active: {
      postMessage: (request: unknown, [port]: MessagePort[]) => {
        asked.push(request);
        if (answers) port.postMessage(true);
        port.close();
      },
    },
  });
}

beforeEach(async () => {
  storage = new FakeCacheStorage();
  cache = await storage.open(SHARE_CACHE);
  first = await keepFor(cache, FIRST, NOW);
  second = await keepFor(cache, SECOND, NOW);
  await remember(cache, FIRST);
  asked = [];
  getRegistration.mockReset();
  vi.stubGlobal("caches", storage);
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const everything = () => [REMEMBERED, ...allOf(first), ...allOf(second)].sort();

describe("with a worker that answers", () => {
  it("each asks it for its own work, and touches nothing itself", async () => {
    worker(true);
    await emptyKept(FIRST, true);
    await emptyKept(null, false);
    await keepOnlyFor(SECOND);
    await forgetSignedIn();
    expect(asked).toEqual([{ type: "empty", account: FIRST, over: true }, { type: "empty", account: null, over: false }, { type: "account", account: SECOND }, { type: "forget" }]);
    expect(getRegistration.mock.calls).toEqual([["/share"], ["/share"], ["/share"], ["/share"]]);
    expect(cache.paths()).toEqual(everything());
  });
});

describe("with no answer", () => {
  const cases: [string, () => void][] = [
    ["no worker is installed", () => getRegistration.mockResolvedValue(undefined)],
    ["none has taken over yet", () => getRegistration.mockResolvedValue({ active: null })],
    ["the browser has none", () => vi.stubGlobal("navigator", {})],
    ["the browser refuses", () => getRegistration.mockRejectedValue(new DOMException("made up", "SecurityError"))],
  ];

  it.each(cases)("the page does each by itself, at once: %s", async (_what, given) => {
    given();
    await keepOnlyFor(SECOND);
    expect(cache.paths()).toEqual([first.record, ...allOf(second)].sort());
    await emptyKept(SECOND, false);
    expect(cache.paths()).toEqual([first.record]);
    await remember(cache, FIRST);
    await forgetSignedIn();
    expect(cache.paths()).toEqual([first.record]);
    await emptyKept(FIRST, false);
    expect(cache.paths()).toEqual([]);
  });

  it("the page goes by the same rule where no account is known", async () => {
    getRegistration.mockResolvedValue(undefined);
    await forgetSignedIn();
    await emptyKept(null, false);
    expect(cache.paths()).toEqual([...allOf(first), ...allOf(second)].sort());
    await emptyKept(null, true);
    expect(cache.paths()).toEqual([first.record, second.record].sort());
  });

  it("waits 2 seconds for a worker that says nothing, such as one from before this, and then does it", async () => {
    vi.useFakeTimers();
    worker(false);
    const done = emptyKept(null, true);
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS - 1);
    expect(cache.paths()).toEqual(everything());
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(asked).toEqual([{ type: "empty", account: null, over: true }]);
    expect(cache.paths()).toEqual(allOf(second).sort());
    expect(ANSWER_WAIT_MS).toBe(2000);
  });

  it("waits no longer for a browser that doesn't say whether there is a worker", async () => {
    vi.useFakeTimers();
    getRegistration.mockReturnValue(new Promise(() => {}));
    const answer = askWorker({ type: "forget" });
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS);
    expect(await answer).toBe(false);
  });

  it("makes no store where there is none, and never throws", async () => {
    getRegistration.mockResolvedValue(undefined);
    await storage.delete(SHARE_CACHE);
    await emptyKept(FIRST, true);
    await keepOnlyFor(FIRST);
    await forgetSignedIn();
    expect(await storage.keys()).toEqual([]);
    vi.stubGlobal("caches", undefined);
    await expect(emptyKept(FIRST, true)).resolves.toBeUndefined();
    vi.stubGlobal("caches", { has: async () => Promise.reject(new Error("made up")) });
    await expect(emptyKept(FIRST, true)).resolves.toBeUndefined();
  });
});

describe("whether the browser wakes the worker for a cookie", () => {
  it("is asked of the browser's own service workers", () => {
    vi.stubGlobal("ServiceWorkerRegistration", class { get cookies() { return {}; } });
    expect(workerHearsOfCookies()).toBe(true);
    // As in Safari, and in a browser with no service workers.
    vi.stubGlobal("ServiceWorkerRegistration", class {});
    expect(workerHearsOfCookies()).toBe(false);
    vi.stubGlobal("ServiceWorkerRegistration", undefined);
    expect(workerHearsOfCookies()).toBe(false);
  });
});
