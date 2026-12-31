import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { markerNames } from "@/lib/auth/marker-cookies";

import { type Choose, EVERY_ORDER, inEveryOrder, over } from "./every-order";
import { type FakeCache, FakeCacheStorage, ORIGIN } from "./fake-caches";
import { clearInbox, fileKey, MAX_AGE_MS, MAX_AHEAD_MS, metaKey, pruneInbox, readEntry, SHARE_CACHE } from "./inbox";
import { startShareWorker } from "./worker";
import type { WorkerScope } from "./worker/scope";

// USE-400: a share that arrives while the device is being tidied is never
// lost. A page tidies as it loads, the worker as it takes over and at every
// share, and nothing keeps a page from running in the middle of the worker. So
// these tests take the real code of both, each part with a worker of its own,
// and go through every order in which their steps can fall. A step is the start, one call to Cache Storage, or
// what was shared being read. The clock moves on by a millisecond at each,
// and where a phone sleeps in between, once by two minutes.

const NOW = Date.parse("2026-12-29T21:00:00Z");
const LEFT = "1c8e2b0d-3a5f-4d6e-9b7c-8a9b0c1d2e3f";

/** One of the things that happen together, on the storage it is given. `step` waits for its turn. */
type Part = (storage: CacheStorage, step: () => Promise<void>) => Promise<unknown>;
type Runner = { waits: (() => void) | null; done: boolean; ready: Promise<void>; isReady: () => void };

/** Runs the parts beside each other, one step at a time. `choose` says which of those with a step to take goes next, and when a phone that `sleeps` does. `starts`: whether a part's start is a step, which matters where it reads the clock then. */
async function together(storage: FakeCacheStorage, parts: Part[], choose: Choose, { sleeps = false, starts = true } = {}): Promise<unknown[]> {
  let clock = NOW;
  let asleep = !sleeps;
  vi.setSystemTime(clock);
  const runners: Runner[] = parts.map(() => ({ waits: null, done: false, ready: Promise.resolve(), isReady: () => {} }));
  const arm = (runner: Runner) => (runner.ready = new Promise((resolve) => (runner.isReady = resolve)));
  const step = (runner: Runner) =>
    new Promise<void>((resolve) => {
      runner.waits = resolve;
      runner.isReady();
    });
  /** Cache Storage as one part sees it: it waits for its turn at each call. */
  const seenBy = (runner: Runner) => ({
    has: (name: string) => storage.has(name),
    keys: () => storage.keys(),
    delete: (name: string) => storage.delete(name),
    open: async (name: string) => {
      const cache = await storage.open(name);
      const inTurn = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A) => {
        await step(runner);
        return call.apply(cache, args);
      };
      return { keys: inTurn(cache.keys), match: inTurn(cache.match), put: inTurn(cache.put), delete: inTurn(cache.delete) };
    },
  });
  runners.forEach(arm);
  const results = parts.map(async (part, i) => {
    try {
      if (starts) await step(runners[i]);
      return await part(seenBy(runners[i]) as unknown as CacheStorage, () => step(runners[i]));
    } finally {
      runners[i].done = true;
      runners[i].isReady();
    }
  });
  for (;;) {
    await Promise.all(runners.map((runner) => runner.ready));
    const waiting = runners.filter((runner) => !runner.done);
    if (waiting.length === 0) return Promise.all(results);
    const next = waiting[choose(waiting.length)];
    clock += 1;
    if (!asleep && choose(2) === 1) {
      asleep = true;
      clock += 2 * MAX_AHEAD_MS;
    }
    vi.setSystemTime(clock);
    const go = next.waits!;
    arm(next);
    go();
  }
}

/** The share worker's own code, on the storage it is given. */
function worker(storage: CacheStorage, more: Partial<WorkerScope> = {}) {
  const listeners = new Map<string, (event: unknown) => void>();
  startShareWorker({
    location: new URL(`${ORIGIN}/sw.js`),
    caches: storage,
    crypto: globalThis.crypto,
    clients: { claim: async () => {} },
    skipWaiting: async () => {},
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    ...more,
  } as unknown as WorkerScope);
  return listeners;
}

/** Another app shares something. Returns the share's id, from where the worker sends the window. */
const share = (fields: Record<string, string | File>) => async (storage: CacheStorage, step: () => Promise<void> = async () => {}, sharedWith = worker(storage)) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  let reply: Promise<Response> | undefined;
  const read = () => step().then(() => form);
  const request = { url: `${ORIGIN}/share-target`, method: "POST", mode: "navigate", formData: read };
  sharedWith.get("fetch")!({ request, respondWith: (value: Promise<Response>) => (reply = value), waitUntil: () => {} });
  return new URL((await reply!).headers.get("location")!).searchParams.get("id")!;
};

const LINK = { text: "https://example.com/a-made-up-page" };
const picture = () => ({ file: new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" }) });

const pageLoads: Part = (storage) => pruneInbox(storage);
const workerTakesOver: Part = async (storage) => {
  const kept: Promise<unknown>[] = [];
  worker(storage).get("activate")!({ waitUntil: (value: Promise<unknown>) => kept.push(value) });
  await Promise.all(kept);
};

const KINDS: [string, () => Record<string, string | File>][] = [
  ["a link", () => LINK],
  ["a picture", picture],
];
const TIDYINGS: [string, Part][] = [
  ["a page loads", pageLoads],
  ["the worker takes over", workerTakesOver],
];

const description = (id: string, receivedAt: number) => Response.json({ id, receivedAt, title: "", text: "a made-up note", url: "", problem: null, fileType: null, fileSize: null, fileCount: 0 });

/** What tidying has to let go of, as it did before: each is put on the device before the share arrives. */
const LEFTOVERS: [string, (cache: FakeCache) => Promise<void>][] = [
  ["a share past its time", (cache) => cache.put(metaKey(LEFT), description(LEFT, NOW - MAX_AGE_MS - 1))],
  ["a picture's file without its description", (cache) => cache.put(fileKey(LEFT), new Response("a made-up picture"))],
  ["a share dated far ahead", (cache) => cache.put(metaKey(LEFT), description(LEFT, NOW + MAX_AGE_MS))],
];

/** What the share page finds for a share: "whole", or what is missing. */
async function found(storage: FakeCacheStorage, id: string, kind: string): Promise<string> {
  const entry = await readEntry(storage.asCacheStorage(), id);
  if (!entry) return "nothing";
  return kind === "a picture" && entry.file?.size !== 3 ? "no picture" : "whole";
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a share that arrives while the device is tidied", EVERY_ORDER, () => {
  describe.each(KINDS)("%s", (kind, fields) => {
    describe.each(TIDYINGS)("as %s", (_what, tidying) => {
      it.each(LEFTOVERS)("is there for the share page, and %s is gone, in every order", async (_leftover, leave) => {
        const seen: Record<string, number> = {};
        const orders = await inEveryOrder(async (choose) => {
          const storage = new FakeCacheStorage();
          const cache = await storage.open(SHARE_CACHE);
          await leave(cache);
          const [id] = await together(storage, [share(fields()), tidying], choose);
          const end = `${await found(storage, id as string, kind)}${cache.paths().some((path) => path.includes(LEFT)) ? ", untidy" : ""}`;
          seen[end] = (seen[end] ?? 0) + 1;
        });
        expect(seen).toEqual({ whole: orders });
        expect(orders).toBeGreaterThan(100);
      });
    });

    it.each([...TIDYINGS, ["another link arrives", share(LINK)] as const])("is there when the phone sleeps in between, as %s", async (_what, other) => {
      const seen: Record<string, number> = {};
      const orders = await inEveryOrder(async (choose) => {
        const storage = new FakeCacheStorage();
        await storage.open(SHARE_CACHE);
        const [id] = await together(storage, [share(fields()), other], choose, { sleeps: true });
        const end = await found(storage, id as string, kind);
        seen[end] = (seen[end] ?? 0) + 1;
      });
      expect(seen).toEqual({ whole: orders });
    });

    it.each(KINDS)("as %s arrives too: both are there, in every order", async (otherKind, otherFields) => {
      const seen: Record<string, number> = {};
      const orders = await inEveryOrder(async (choose) => {
        const storage = new FakeCacheStorage();
        const [id, other] = await together(storage, [share(fields()), share(otherFields())], choose);
        const end = `${await found(storage, id as string, kind)} and ${await found(storage, other as string, otherKind)}`;
        seen[end] = (seen[end] ?? 0) + 1;
      });
      expect(seen).toEqual({ "whole and whole": orders });
      expect(orders).toBeGreaterThan(50);
    });
  });
});

// A sign-out empties what waits on the device, on purpose. The sign-in page
// it ends at does that, and tidies as every page does, both at once.
describe("a picture that arrives during a sign-out", EVERY_ORDER, () => {
  const signOut: Part = (device) => clearInbox(device, Date.now());
  const HELD = [LEFT, "2d7f1a0c-4b6e-4e7f-8c8d-9b0c1d2e3f40"];

  it.each<[string, Part[], string[]]>([
    ["with nothing else on the device", [signOut], []],
    ["with two shares already there, which go", [signOut], HELD],
    ["while the sign-in page tidies too", [signOut, pageLoads], []],
  ])("is there whole or not at all, in every order, %s", async (_what, cleanings, held) => {
    const seen: Record<string, number> = {};
    await inEveryOrder(async (choose) => {
      const storage = new FakeCacheStorage();
      const cache = await storage.open(SHARE_CACHE);
      for (const id of held) await cache.put(metaKey(id), description(id, NOW));
      // By its calls to Cache Storage alone: with three parts, every start and the reading of the picture would make too many orders.
      const arrives: Part = (device) => share(picture())(device);
      const [id] = await together(storage, [arrives, ...cleanings], choose, { starts: false });
      const end = `${await found(storage, id as string, "a picture")}, ${cache.paths().length} stored`;
      seen[end] = (seen[end] ?? 0) + 1;
    });
    expect(Object.keys(seen).sort()).toEqual(["nothing, 0 stored", "whole, 2 stored"]);
  });
});

describe("a case whose time is up", () => {
  it("takes no further step, so the next case has the clock to itself", async () => {
    const NEXT = NOW + 12_345;
    let orders = 0;
    const all = inEveryOrder(async (choose) => {
      orders += 1;
      const running = together(new FakeCacheStorage(), [share(LINK), pageLoads], choose);
      if (orders === 3) {
        over.abort();
        vi.setSystemTime(NEXT);
      }
      await running;
    });
    await expect(all).rejects.toThrow("aborted");
    expect({ orders, clock: Date.now() }).toEqual({ orders: 3, clock: NEXT });
  });
});

describe("a large picture that takes a while to read", () => {
  it("keeps the time it arrived, from which the 60 seconds for saving without asking count", async () => {
    const storage = new FakeCacheStorage();
    vi.setSystemTime(NOW);
    const id = await share(picture())(storage.asCacheStorage(), async () => void vi.setSystemTime(NOW + 5000));
    expect((await readEntry(storage.asCacheStorage(), id))?.meta.receivedAt).toBe(NOW);
  });
});

describe("while the worker has other work, which hangs", () => {
  /** A worker that has asked the browser, in a turn, what a sign-out's cookie holds. The browser says nothing until `answer`. */
  function busy(device: CacheStorage) {
    let answer = () => {};
    const theWorker = worker(device, { cookieStore: { get: () => new Promise((resolve) => (answer = () => resolve(null))) } });
    theWorker.get("cookiechange")!({ changed: [{ name: markerNames()[0], value: "out" }], waitUntil: () => {} });
    return { theWorker, answer: () => answer() };
  }

  it("a share that arrives waits 2 seconds for its turn, is then there for the share page, and isn't stored again when its turn comes", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    const storage = new FakeCacheStorage();
    const device = storage.asCacheStorage();
    const cache = await storage.open(SHARE_CACHE);
    const { theWorker, answer } = busy(device);
    const shared = share(LINK)(device, undefined, theWorker);
    await vi.advanceTimersByTimeAsync(1999);
    expect(cache.paths()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(cache.paths()).toHaveLength(1);
    const id = await shared;
    expect(await found(storage, id, "a link")).toBe("whole");

    // Saved, so its page has deleted it. Then the browser answers.
    await cache.delete(metaKey(id));
    answer();
    const next = await share(LINK)(device, undefined, theWorker);
    expect(cache.paths()).toEqual([metaKey(next)]);
  });

  it("a worker that takes over tidies when its turn comes, and not in the middle of that work", async () => {
    vi.setSystemTime(NOW);
    const storage = new FakeCacheStorage();
    const cache = await storage.open(SHARE_CACHE);
    await cache.put(metaKey(LEFT), description(LEFT, NOW - MAX_AGE_MS - 1));
    const { theWorker, answer } = busy(storage.asCacheStorage());
    const kept: Promise<unknown>[] = [];
    theWorker.get("activate")!({ waitUntil: (value: Promise<unknown>) => kept.push(value) });
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(cache.paths()).toEqual([metaKey(LEFT)]);
    answer();
    await Promise.all(kept);
    expect(cache.paths()).toEqual([]);
  });
});

describe("a share that can't be stored", () => {
  it.each([
    ["its description", metaKey],
    ["its picture", fileKey],
  ])("leaves nothing behind when the device refuses %s", async (_what, refused) => {
    const storage = new FakeCacheStorage();
    const cache = await storage.open(SHARE_CACHE);
    const put = cache.put.bind(cache);
    vi.spyOn(cache, "put").mockImplementation(async (key, response) => {
      const [, id] = /inbox\/([^/]+)\//.exec(String(key))!;
      if (key === refused(id)) throw new DOMException("made up", "QuotaExceededError");
      await put(key, response);
    });
    const id = await share(picture())(storage.asCacheStorage());
    expect(cache.put).toHaveBeenCalledWith(refused(id), expect.anything());
    expect(cache.paths()).toEqual([]);
    expect(await found(storage, id, "a picture")).toBe("nothing");
  });
});
