import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { markSignedOut, SIGNED_OUT_KEY } from "@/lib/import/writer";

import { ANSWER_WAIT_MS, askWorker } from "./ask-worker";
import { type FakeCache, FakeCacheStorage } from "./fake-caches";
import { allOf, FIRST, keepFor, type Kept, NOTE, pathsOf, remember, REMEMBERED, SECOND } from "./fake-kept";
import { loadWorker, post } from "./fake-worker";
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
    await emptyKept(FIRST, "signed_out");
    await emptyKept(null, "ended");
    await keepOnlyFor(SECOND);
    await forgetSignedIn();
    expect(asked).toEqual([{ type: "empty", account: FIRST, why: "signed_out" }, { type: "empty", account: null, why: "ended" }, { type: "signed_in", account: SECOND }, { type: "forget" }]);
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
    expect(cache.paths()).toEqual([REMEMBERED, first.record, ...allOf(second)].sort());
    await emptyKept(SECOND, "ended");
    expect(pathsOf(cache)).toEqual([first.record, NOTE].sort());
    await remember(cache, FIRST);
    await forgetSignedIn();
    expect(pathsOf(cache)).toEqual([first.record, NOTE].sort());
    await emptyKept(FIRST, "ended");
    // One for each time the phone was emptied.
    expect(pathsOf(cache)).toEqual([NOTE, NOTE]);
  });

  it("the page goes by the same rule where no account is known", async () => {
    getRegistration.mockResolvedValue(undefined);
    await forgetSignedIn();
    await emptyKept(null, "ended");
    expect(cache.paths()).toEqual([...allOf(first), ...allOf(second)].sort());
    await emptyKept(null, "signed_out");
    expect(cache.paths()).toEqual([first.record, second.record].sort());
  });

  it("waits 2 seconds for a worker that says nothing, such as one from before this, and then does it", async () => {
    vi.useFakeTimers();
    worker(false);
    const done = emptyKept(null, "signed_out");
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS - 1);
    expect(cache.paths()).toEqual(everything());
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(asked).toEqual([{ type: "empty", account: null, why: "signed_out" }]);
    expect(pathsOf(cache)).toEqual([...allOf(second), NOTE].sort());
    expect(ANSWER_WAIT_MS).toBe(2000);
  });

  it("waits no longer for a browser that doesn't say whether there is a worker", async () => {
    vi.useFakeTimers();
    getRegistration.mockReturnValue(new Promise(() => {}));
    const answer = askWorker({ type: "forget" });
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS);
    expect(await answer).toBe(false);
  });

  // The first page on a phone can ask before the worker has made the store, and nothing asks again until the next page loads (USE-404).
  it.each([
    ["no worker is installed", undefined],
    ["none has taken over yet", { active: null }],
  ])("the page makes the store to remember who is signed in, where there is none: %s", async (_what, registration) => {
    getRegistration.mockResolvedValue(registration);
    await storage.delete(SHARE_CACHE);
    await keepOnlyFor(FIRST);
    const made = await storage.open(SHARE_CACHE);
    expect(made.paths()).toEqual([REMEMBERED]);
    expect(await (await made.match(REMEMBERED))?.json()).toEqual({ account: FIRST });
  });

  // The worker that phones had before USE-404, still in charge on the first page after the update: it answers the requests it knows, and remembers no one.
  it("the page remembers who is signed in with the worker from before too", async () => {
    vi.useFakeTimers();
    const older = loadWorker({ storage, source: readFileSync(new URL("../../../tests/fixtures/share-worker-before-404.txt", import.meta.url), "utf8") });
    getRegistration.mockResolvedValue({
      active: {
        postMessage: (request: unknown, [port]: MessagePort[]) => void post(older, request).then((answers) => {
          for (const answer of answers) port.postMessage(answer);
          port.close();
        }),
      },
    });
    await forgetSignedIn();
    expect(await cache.match(REMEMBERED)).toBeUndefined();
    // What today's page would have asked before.
    expect(await post(older, { type: "account", account: SECOND })).toEqual([true]);
    expect(await cache.match(REMEMBERED)).toBeUndefined();
    const done = keepOnlyFor(SECOND);
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS);
    await done;
    expect(await (await cache.match(REMEMBERED))?.json()).toEqual({ account: SECOND });
  });

  // The page writes 2 seconds after it asked. A sign-out in another tab may have come first, and what is shared after it is for no one.
  it.each([
    ["not after a sign-out in another tab meanwhile", 1, null],
    ["still after one from before it asked", -1, { account: FIRST }],
    ["still where the page itself has just noted one, for a marker it found", 0, { account: FIRST }],
  ])("the page remembers who is signed in, with a worker that says nothing: %s", async (_when, later, remembered) => {
    vi.useFakeTimers();
    const marks = new Map<string, string>();
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", { getItem: (key: string) => marks.get(key) ?? null, setItem: (key: string, value: string) => void marks.set(key, value) });
    worker(false);
    await cache.delete(REMEMBERED);
    if (later <= 0) markSignedOut(Date.now() + later);
    const done = keepOnlyFor(FIRST);
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS / 2);
    if (later > 0) markSignedOut(Date.now());
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS / 2);
    await done;
    expect(marks.has(SIGNED_OUT_KEY)).toBe(true);
    expect((await (await cache.match(REMEMBERED))?.json()) ?? null).toEqual(remembered);
  });

  it("makes no store for anything else, nor in a browser that has no workers, and never throws", async () => {
    getRegistration.mockResolvedValue(undefined);
    await storage.delete(SHARE_CACHE);
    await emptyKept(FIRST, "stopped");
    await forgetSignedIn();
    vi.stubGlobal("navigator", {});
    await keepOnlyFor(FIRST);
    expect(await storage.keys()).toEqual([]);
    vi.stubGlobal("caches", undefined);
    await expect(emptyKept(FIRST, "stopped")).resolves.toBeUndefined();
    vi.stubGlobal("caches", { has: async () => Promise.reject(new Error("made up")) });
    await expect(emptyKept(FIRST, "stopped")).resolves.toBeUndefined();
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
