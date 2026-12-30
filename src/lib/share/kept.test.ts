import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { watchShareNews } from "./ask-worker";
import { type FakeCache, FakeCacheStorage } from "./fake-caches";
import { FIRST, keepRecord, keepShare, saveKept, SECOND, shareId } from "./fake-kept";
import { dismissShare, END_CAUSES, isNothingKept, NOTHING_KEPT, readKept, resetDismissed, savedOf } from "./kept";
import { SHARE_CACHE } from "./store";

// What home and Settings read of the shares this phone keeps (USE-402), and
// what "Dismiss" does. All made up: nothing keeps a share yet.

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let storage: FakeCacheStorage;
let cache: FakeCache;

beforeEach(async () => {
  storage = new FakeCacheStorage();
  cache = await storage.open(SHARE_CACHE);
  vi.stubGlobal("caches", storage);
  // No worker: the page does what it would ask of it (sign-out.test.ts has both).
  vi.stubGlobal("navigator", {});
  resetDismissed();
});

afterEach(() => vi.unstubAllGlobals());

const linesOf = async (account: string, now = NOW) => (await readKept(account, now)).ended.map(({ id }) => id);

describe("what this phone keeps for an account", () => {
  it("is how many of its shares wait, and those that weren't saved, the newest first", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepShare(cache, 2, FIRST, NOW);
    await keepRecord(cache, 3, FIRST, NOW - 30 * HOUR);
    await keepRecord(cache, 4, FIRST, NOW - 2 * HOUR, { kind: "image", cause: "item_limit" });
    await keepRecord(cache, 5, FIRST, NOW - 50 * HOUR, { kind: "note", cause: "refused" });
    expect(await readKept(FIRST, NOW)).toEqual({
      waiting: 2,
      ended: [
        { id: shareId(4), kind: "image", sharedAt: NOW - 2 * HOUR, cause: "item_limit" },
        { id: shareId(3), kind: "link", sharedAt: NOW - 30 * HOUR, cause: "expired" },
        { id: shareId(5), kind: "note", sharedAt: NOW - 50 * HOUR, cause: "refused" },
      ],
    });
  });

  it("is never another account's", async () => {
    await keepShare(cache, 1, SECOND, NOW);
    await keepRecord(cache, 2, SECOND, NOW);
    await saveKept(cache, 3, SECOND, NOW);
    expect(await readKept(FIRST, NOW)).toEqual(NOTHING_KEPT);
    expect(await savedOf(FIRST, new Set([shareId(3)]))).toEqual([]);
    // They are there for the account they name.
    expect(await readKept(SECOND, NOW)).toMatchObject({ waiting: 1, ended: [{ id: shareId(2) }] });
    expect(await savedOf(SECOND, new Set([shareId(3)]))).toEqual([shareId(3)]);
  });

  it("has no line for a share that was saved, that was saved and its item deleted since, or whose line was dismissed", async () => {
    await saveKept(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW, { cause: "deleted" });
    await keepRecord(cache, 3, FIRST, NOW, { dismissed: true });
    await keepRecord(cache, 4, FIRST, NOW);
    expect(await linesOf(FIRST)).toEqual([shareId(4)]);
  });

  it("has a line for every other reason, and the one for anything else where a newer version gives its own or none", async () => {
    const causes = END_CAUSES.filter((cause) => cause !== "deleted");
    for (const [n, cause] of [...causes, "something newer", null].entries()) await keepRecord(cache, n, FIRST, NOW - n, { cause });
    expect((await readKept(FIRST, NOW)).ended.map(({ cause }) => cause)).toEqual([...causes, "other", "other"]);
  });

  it("has a line until its record's time comes, however long ago it was shared and whether or not the record is still there", async () => {
    // Its 24 hours passed 8 days ago, and the phone found that out yesterday.
    const until = NOW + 6 * DAY;
    await keepRecord(cache, 1, FIRST, NOW - 9 * DAY, { until });
    expect(await linesOf(FIRST)).toEqual([shareId(1)]);
    expect(await linesOf(FIRST, until - 1)).toEqual([shareId(1)]);
    expect(await linesOf(FIRST, until)).toEqual([]);
  });

  it("leaves out a record in any other form, or under another share's name", async () => {
    await keepRecord(cache, 1, FIRST, NOW, { id: shareId(2) });
    await keepRecord(cache, 3, FIRST, 1e20);
    await keepRecord(cache, 4, FIRST, -1);
    await keepRecord(cache, 5, FIRST, NOW, { kind: "video" as never });
    await keepRecord(cache, 6, FIRST, NOW, { state: "lost" as never });
    await keepRecord(cache, 7, FIRST, NOW, { dismissed: "no" as never });
    await keepRecord(cache, 8, FIRST, NOW, { until: undefined });
    await cache.put("/share/record/x", Response.json({ account: FIRST }));
    expect(await readKept(FIRST, NOW)).toEqual(NOTHING_KEPT);
  });

  it("is nothing where nothing was ever shared, which makes no store, where there is no store, or where it can't be read", async () => {
    vi.stubGlobal("caches", new FakeCacheStorage());
    expect(isNothingKept(await readKept(FIRST, NOW))).toBe(true);
    expect(await (caches as unknown as FakeCacheStorage).keys()).toEqual([]);
    vi.stubGlobal("caches", undefined);
    expect(await readKept(FIRST, NOW)).toEqual(NOTHING_KEPT);
    vi.stubGlobal("caches", { has: () => Promise.reject(new DOMException("made up", "SecurityError")) });
    expect(await readKept(FIRST, NOW)).toEqual(NOTHING_KEPT);
    expect(await savedOf(FIRST, new Set([shareId(1)]))).toEqual([]);
  });
});

describe("a line that is dismissed", () => {
  it("is gone for good, also for a page loaded later", async () => {
    await keepRecord(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW - 1);
    await dismissShare(shareId(1));
    expect(await linesOf(FIRST)).toEqual([shareId(2)]);
    // As in a new document.
    resetDismissed();
    expect(await linesOf(FIRST)).toEqual([shareId(2)]);
  });

  it("doesn't come back while its record doesn't say so yet", async () => {
    await keepRecord(cache, 1, FIRST, NOW);
    const written = dismissShare(shareId(1));
    expect(await linesOf(FIRST)).toEqual([]);
    await written;
  });
});

describe("the share worker, where there is one", () => {
  it("is asked to mark the line, and the page then writes nothing itself", async () => {
    await keepRecord(cache, 1, FIRST, NOW);
    const asked: unknown[] = [];
    const postMessage = (request: unknown, [port]: MessagePort[]) => {
      asked.push(request);
      port.postMessage(true);
      port.close();
    };
    vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => ({ active: { postMessage } }) } });
    await dismissShare(shareId(1));
    expect(asked).toEqual([{ type: "dismiss", id: shareId(1) }]);
    resetDismissed();
    expect(await linesOf(FIRST)).toEqual([shareId(1)]);
  });

  it("is heard when it tells of a share, until the page stops listening, and nothing else it says is", () => {
    const serviceWorker = new EventTarget();
    vi.stubGlobal("navigator", { serviceWorker });
    const heard: unknown[] = [];
    const stop = watchShareNews((news) => heard.push(news));
    const say = (data: unknown) => serviceWorker.dispatchEvent(new MessageEvent("message", { data }));
    const news = { type: "tuckaway-share", id: shareId(1), state: "saved" };
    say(news);
    say(true);
    say({ ...news, state: "made up" });
    expect(heard).toEqual([news]);
    stop();
    say(news);
    expect(heard).toHaveLength(1);
    vi.stubGlobal("navigator", {});
    expect(() => watchShareNews(() => {})()).not.toThrow();
  });
});

describe("those of some shares that were saved", () => {
  it("are the ones whose record says so", async () => {
    await saveKept(cache, 1, FIRST, NOW);
    await saveKept(cache, 2, FIRST, NOW);
    await keepRecord(cache, 3, FIRST, NOW);
    await keepShare(cache, 4, FIRST, NOW);
    expect(await savedOf(FIRST, new Set([1, 3, 4].map(shareId)))).toEqual([shareId(1)]);
  });
});
