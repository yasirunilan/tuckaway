import { AsyncLocalStorage } from "node:async_hooks";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Choose, EVERY_ORDER, inEveryOrder } from "./every-order";
import { type FakeCache, FakeCacheStorage, ORIGIN } from "./fake-caches";
import { FIRST, remember, shareId } from "./fake-kept";
import { MAX_AGE_MS, MAX_AHEAD_MS, metaKey, pruneInbox, SHARE_CACHE } from "./inbox";
import { shareState } from "./store";
import { startShareWorker } from "./worker";
import type { WorkerScope } from "./worker/scope";

// USE-404: a share that a person was told is "Kept on this phone" is there.
// The worker keeps one while a page, another share or a new worker tidies, and
// a tidying that read the share before it was kept must not take it. These
// tests take the real code of the pages and of one worker, with its own queue,
// and go through every order in which their steps can fall, as arriving.test.ts
// does for a share that arrives. A step is the start, one call to Cache Storage
// or what was shared being read, and the clock moves on by a millisecond at
// each. Where a phone sleeps in between, it moves on once by two minutes.

const NOW = Date.parse("2026-12-30T21:00:00Z");
const MINUTE = 60 * 1000;

/** One of the things that happen together. It `waits` for its turn to take a step, or in the worker's queue until another is done. */
type Runner = { waits: (() => void) | null; queued: boolean; done: boolean };

const { running } = vi.hoisted(() => ({ running: {} as { now: AsyncLocalStorage<Runner> } }));
running.now = new AsyncLocalStorage<Runner>();

// The worker's own queue. It also says who waits in it, so that nobody waits for a step of theirs.
vi.mock("./worker/queue", async (original) => {
  const { createQueue } = await original<typeof import("./worker/queue")>();
  return {
    createQueue: () => {
      const inTurn = createQueue();
      return <T>(task: () => Promise<T>) => {
        const runner = running.now.getStore();
        if (runner) runner.queued = true;
        return inTurn(() => {
          if (runner) runner.queued = false;
          return task();
        });
      };
    },
  };
});

function step(): Promise<void> {
  const runner = running.now.getStore()!;
  return new Promise((resolve) => (runner.waits = resolve));
}

/** What each has: the phone's storage, which waits for its turn at each call, and the one worker's events. */
type Phone = { storage: CacheStorage; dispatch: (type: string, event: object) => void };
type Part = (phone: Phone) => Promise<unknown>;

function phoneOn(storage: FakeCacheStorage): Phone {
  const seen = {
    has: (name: string) => storage.has(name),
    keys: () => storage.keys(),
    delete: (name: string) => storage.delete(name),
    open: async (name: string) => {
      const cache = await storage.open(name);
      const inSteps = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A) => {
        await step();
        return call.apply(cache, args);
      };
      return { keys: inSteps(cache.keys), match: inSteps(cache.match), put: inSteps(cache.put), delete: inSteps(cache.delete) };
    },
  } as unknown as CacheStorage;
  const listeners = new Map<string, (event: object) => void>();
  startShareWorker({
    location: new URL(`${ORIGIN}/sw.js`),
    caches: seen,
    crypto: globalThis.crypto,
    clients: { claim: async () => {}, matchAll: async () => [] },
    registration: { sync: { register: async () => {} } },
    navigator: { onLine: false },
    skipWaiting: async () => {},
    addEventListener: (type: string, listener: (event: object) => void) => listeners.set(type, listener),
  } as unknown as WorkerScope);
  return { storage: seen, dispatch: (type, event) => listeners.get(type)!(event) };
}

/** Runs the parts beside each other, one step at a time. `choose` says who takes the next one, and when a phone that `sleeps` does. */
async function together(storage: FakeCacheStorage, parts: Part[], choose: Choose, sleeps: boolean): Promise<unknown[]> {
  let clock = NOW;
  let asleep = !sleeps;
  vi.setSystemTime(clock);
  const phone = phoneOn(storage);
  const runners: Runner[] = parts.map(() => ({ waits: null, queued: false, done: false }));
  const results = parts.map((part, i) =>
    running.now.run(runners[i], async () => {
      try {
        await step();
        return await part(phone);
      } finally {
        runners[i].done = true;
      }
    }),
  );
  const rest = () => new Promise((resolve) => setImmediate(resolve));
  for (;;) {
    // Until each has come to its next step, its end or the queue. Who leaves the queue does so just after the one before.
    do {
      await rest();
      if (runners.some((runner) => runner.queued)) await rest();
    } while (!runners.every((runner) => runner.waits || runner.queued || runner.done) || (runners.some((runner) => runner.queued) && !runners.some((runner) => runner.waits)));
    const waiting = runners.filter((runner) => runner.waits);
    if (waiting.length === 0) return Promise.all(results);
    const next = waiting[choose(waiting.length)];
    clock += 1;
    if (!asleep && choose(2) === 1) {
      asleep = true;
      clock += 2 * MINUTE;
    }
    vi.setSystemTime(clock);
    const go = next.waits!;
    next.waits = null;
    go();
  }
}

/** Share 1's own page couldn't save it, and asks the worker to keep it. Gives back what the page is told. */
const isKept: Part = async ({ dispatch }) => {
  const work: Promise<unknown>[] = [];
  let told: unknown;
  dispatch("message", {
    data: { type: "keep", id: shareId(1) },
    source: { type: "window", frameType: "top-level", url: `${ORIGIN}/share?id=${shareId(1)}` },
    ports: [{ postMessage: (answer: unknown) => (told = answer) }],
    waitUntil: (value: Promise<unknown>) => work.push(value),
  });
  await Promise.all(work);
  return told;
};
const pageLoads: Part = ({ storage }) => pruneInbox(storage);
const workerTakesOver: Part = async ({ dispatch }) => {
  const work: Promise<unknown>[] = [];
  dispatch("activate", { waitUntil: (value: Promise<unknown>) => work.push(value) });
  await Promise.all(work);
};
/** Gives back the new share's id. */
const shareArrives: Part = async ({ dispatch }) => {
  const form = new FormData();
  form.append("text", "https://example.com/a-made-up-page");
  let reply: Promise<Response> | undefined;
  const request = { url: `${ORIGIN}/share-target`, method: "POST", mode: "navigate", formData: () => step().then(() => form) };
  dispatch("fetch", { request, respondWith: (value: Promise<Response>) => (reply = value), waitUntil: () => {} });
  return new URL((await reply!).headers.get("location")!).searchParams.get("id");
};

/** A share that its page was to save without asking, and that is held for it. */
const held = (n: number, age: number) =>
  Response.json({ id: shareId(n), receivedAt: NOW - age, title: "", text: "a made-up note", url: "", problem: null, fileType: null, fileSize: null, fileCount: 0, openedAt: NOW - age + 1, autoSave: true, account: FIRST });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Share 1 turns 10 minutes old at one step or another. */
const TURNS_OLD = [1, 3, 5, 7, 9, 11, 13, 16, 20].map((ms) => [MAX_AGE_MS - ms]);
const TURNS_OLD_BESIDE_ANOTHER = [5, 8, 11, 14].map((ms) => [MAX_AGE_MS - ms, 3000]);

describe("a share that the worker keeps while the phone is tidied", EVERY_ORDER, () => {
  it.each<[string, { ages: number[][]; other: Part; sleeps?: boolean; ends: string[] }]>([
    ["it turns 10 minutes old as a page loads", { ages: TURNS_OLD, other: pageLoads, ends: ["kept: kept", "not_kept: gone", "not_kept: held", "nothing: gone", "nothing: held"] }],
    ["it turns 10 minutes old as a page loads, which has another share to read after it", { ages: TURNS_OLD_BESIDE_ANOTHER, other: pageLoads, ends: ["kept: kept", "not_kept: gone", "not_kept: held", "nothing: held"] }],
    ["it is 9 minutes old, and the phone sleeps for two as a page loads", { ages: [[9 * MINUTE]], other: pageLoads, sleeps: true, ends: ["kept: kept", "not_kept: gone", "not_kept: held", "nothing: gone", "nothing: held"] }],
    ["it turns 10 minutes old as a new worker takes over", { ages: TURNS_OLD, other: workerTakesOver, ends: ["kept: kept", "not_kept: gone", "not_kept: held", "nothing: gone", "nothing: held"] }],
    ["it turns 10 minutes old as another share arrives", { ages: [3, 8, 13].map((ms) => [MAX_AGE_MS - ms]), other: shareArrives, ends: ["kept: kept", "not_kept: gone", "not_kept: held", "nothing: gone", "nothing: held"] }],
    ["it is the oldest of three as a fourth arrives", { ages: [[5000, 3000, 2000]], other: shareArrives, ends: ["kept: kept", "nothing: gone"] }],
    ["it is the oldest of three as a page loads", { ages: [[5000, 3000, 2000]], other: pageLoads, ends: ["kept: kept"] }],
    ["it is the oldest of three as a new worker takes over", { ages: [[5000, 3000, 2000]], other: workerTakesOver, ends: ["kept: kept"] }],
    ["it is the only one as another arrives", { ages: [[5000]], other: shareArrives, ends: ["kept: kept"] }],
    ["it is dated a minute ahead as a page loads", { ages: [1, 4, 7, 10, 13].map((ms) => [-MAX_AHEAD_MS - ms]), other: pageLoads, ends: ["not_kept: gone", "not_kept: held", "nothing: gone"] }],
  ])("is there if its page is told so, in every order: %s", async (_what, { ages, other, sleeps = false, ends }) => {
    const seen = new Set<string>();
    let orders = 0;
    for (const each of ages) {
      orders += await inEveryOrder(async (choose) => {
        const storage = new FakeCacheStorage();
        const cache: FakeCache = await storage.open(SHARE_CACHE);
        await remember(cache, FIRST);
        for (const [i, age] of each.entries()) await cache.put(metaKey(shareId(i + 1)), held(i + 1, age));
        const [told, arrived] = await together(storage, [isKept, other], choose, sleeps);
        const state = (id: string) => shareState(cache as unknown as Cache, id);
        const end = `${told}: ${await state(shareId(1))}${typeof arrived === "string" && (await state(arrived)) !== "held" ? ", and the new one is lost" : ""}`;
        // Told "kept", it is there. Told anything else, it may be gone, and never waits without a word.
        expect(end).toMatch(/^(kept: kept|(not_kept|nothing): (held|gone))$/);
        seen.add(end);
      });
    }
    // And each of those that can happen does, so none is missing for want of an order.
    expect([...seen].sort()).toEqual([...ends].sort());
    expect(orders).toBeGreaterThan(15);
  });
});
