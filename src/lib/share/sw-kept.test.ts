import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_ENDED_HEADER } from "@/lib/auth/marker-cookies";
import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { sessionBusyResponse } from "@/lib/auth/session-busy";

import { type FakeCache, ORIGIN } from "./fake-caches";
import { FIRST, keepRecord, keepShare, leaveNote, NOTE, notesOf, pathsOf, remember, REMEMBERED, SECOND, shareId } from "./fake-kept";
import { activate, dispatch, isLook, loadWorker, navigation, post, run, share, type Worker } from "./fake-worker";
import { ENDED_WHY } from "./kept-words";
import { END_CAUSES, metaKey, recordKey, SHARE_CACHE } from "./store";

// Shares that the worker keeps and saves by itself later (USE-404, decision
// 201): which it keeps, what it sends, what comes of each answer, and what its
// own page says of each. The rules of the store are in store.test.ts, and all
// of it in a browser in tests/built/share-offline.test.ts.

const NOW = Date.parse("2026-12-30T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
const TAG = "tuckaway-shares";
const END_TAG = "tuckaway-shares-end";
/** Both names that the browser is asked to start the worker for, the first one first (worker/keep.ts). */
const TAGS = [TAG, END_TAG];

let worker: Worker;
let cache: FakeCache;
/** What a look whether the connection works is answered with (worker/reach.ts). */
let look: (init: RequestInit) => Response | Promise<Response>;

beforeEach(async () => {
  look = reply(200);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  worker = loadWorker();
  cache = await worker.storage.open(SHARE_CACHE);
  await remember(cache, FIRST);
});

afterEach(() => {
  vi.useRealTimers();
});

const stored = async (key: string) => (await cache.match(key))?.json();
const kept = async (id: string) => typeof (await stored(metaKey(id)))?.waitingSince === "number";
const recordOf = (id: string) => stored(recordKey(id));
/** The page at a share's own address. */
const pageOf = (id: string) => ({ type: "window", frameType: "top-level", url: `${ORIGIN}/share?id=${id}` });
const openedBy = (id: string) => ({ type: "navigate", redirectCount: 1, name: `${ORIGIN}/share?id=${id}` });
/** What the worker's own page reports of its load, just after Android's share sheet. */
const factsOf = (id: string) => ({ type: "facts", id, navigation: openedBy(id) as Record<string, unknown>, standalone: true, userAgent: ANDROID, maxTouchPoints: 5 });
const report = (id: string, change: Record<string, unknown> = {}, source: unknown = pageOf(id)) => post(worker, { ...factsOf(id), ...change }, source);

function goOffline() {
  worker.phone.onLine = false;
  worker.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
}

/** The worker's own page at a share's address. */
async function openPage(id: string) {
  const reply = await dispatch(worker, navigation(`${ORIGIN}/share?id=${id}`, "GET"));
  await Promise.all(worker.kept);
  return reply!.text();
}

/** What one part of that page says, by the name the script shows it by. */
function section(html: string, name: string) {
  const [, attributes, inner] = new RegExp(`<section data-state="${name}"([^>]*)>(.*?)</section>`).exec(html) ?? [];
  if (inner === undefined) return null;
  const words = (text: string | undefined) => text?.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]*>/g, "").replaceAll("&#39;", "'");
  const all = (pattern: RegExp) => [...inner.matchAll(pattern)].map(([, text]) => words(text));
  return {
    shown: attributes.includes(" hidden") ? "never by itself" : attributes.includes('class="later"') ? "after 2 seconds" : "at once",
    said: words(/data-said="([^"]*)"/.exec(attributes)?.[1]) ?? null,
    status: all(/<p class="status[^"]*">(.*?)<\/p>/g).join(),
    heading: all(/<h1[^>]*>(.*?)<\/h1>/g).join(),
    paragraphs: all(/<p class="body">(.*?)<\/p>/g),
    alert: all(/<p class="alert" role="alert">(.*?)<\/p>/g).join() || null,
    again: /<a class="button" href="([^"]*)">Try again<\/a>/.exec(inner)?.[1] ?? null,
  };
}
const sections = (html: string) => [...html.matchAll(/data-state="([a-z_]+)"/g)].map(([, name]) => name);

// The first page on a phone asks once, as the worker starts, and may come before the activation has made the store.
describe("who is signed in, on a phone where Tuckaway was never open", () => {
  it.each([
    ["before the activation is done", true],
    ["after it", false],
  ])("is remembered when the first page says it %s, and an offline share made before any other page loads is kept", async (_when, early) => {
    const fresh = loadWorker();
    let claimed = () => {};
    fresh.claim.mockReturnValue(new Promise<void>((done) => (claimed = done)));
    const active = activate(fresh);
    const said = () => post(fresh, { type: "signed_in", account: FIRST });
    if (early) expect(await said()).toEqual([true]);
    claimed();
    await active;
    if (!early) expect(await said()).toEqual([true]);
    expect((await fresh.storage.open(SHARE_CACHE)).paths()).toEqual([REMEMBERED]);

    fresh.phone.onLine = false;
    const { id } = await share(fresh, { text: "a made-up note" });
    expect(await post(fresh, factsOf(id), pageOf(id))).toEqual(["kept"]);
  });
});

describe("a share made while the phone is offline", () => {
  beforeEach(() => goOffline());

  it.each([
    ["a link", { title: "A made-up page", text: "https://example.com/a" }, "link"],
    ["a note", { text: "a made-up note" }, "note"],
  ])("is kept once its page reports how it was opened: %s", async (_what, fields, kind) => {
    const { id, meta } = await share(worker, fields);
    expect(await report(id)).toEqual(["kept"]);
    expect(await stored(metaKey(id))).toEqual({ ...meta, account: FIRST, openedAt: NOW, autoSave: true, waitingSince: NOW, kind });
    // So the browser starts the worker once the phone is back online.
    expect(worker.synced).toEqual(TAGS);
    expect(worker.fetch.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    expect(await report(id)).toEqual(["kept"]);
    expect(worker.synced).toEqual(TAGS);
  });

  // Decision 187's rule, as the share page has it: another website can have no share kept.
  it.each<[string, Record<string, unknown>]>([
    ["on another kind of phone", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15" }],
    ["on a computer", { userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", maxTouchPoints: 0 }],
    ["in a browser tab, where a form on another site can post it", { standalone: false }],
    ["at a load that followed no redirect", { navigation: { type: "navigate", redirectCount: 0 } }],
    ["at a reload", { navigation: { type: "reload" } }],
    ["at a load that ended at another address", { navigation: { name: `${ORIGIN}/share?id=${shareId(1)}` } }],
  ])("isn't kept %s, now or later", async (_what, { navigation: load, ...change }) => {
    const { id } = await share(worker, { text: "a made-up note" });
    expect(await report(id, { ...change, navigation: { ...openedBy(id), ...(load as object | undefined) } })).toEqual(["not_kept"]);
    expect(await stored(metaKey(id))).toMatchObject({ openedAt: NOW, autoSave: false });
    expect(await report(id)).toEqual(["not_kept"]);
    expect(await kept(id)).toBe(false);
    expect(worker.synced).toEqual([]);
  });

  it("isn't kept more than a minute after it arrived", async () => {
    const { id } = await share(worker, { text: "a made-up note" });
    vi.setSystemTime(NOW + 60_001);
    expect(await report(id)).toEqual(["not_kept"]);
  });

  it("isn't kept with no account signed in when it was made, nor for another than the one signed in now", async () => {
    await cache.delete(REMEMBERED);
    const { id: nobodys } = await share(worker, { text: "a made-up note" });
    await remember(cache, FIRST);
    expect(await report(nobodys)).toEqual(["not_kept"]);
    const { id } = await share(worker, { text: "a made-up note" });
    await remember(cache, SECOND);
    expect(await report(id)).toEqual(["not_kept"]);
    expect(worker.synced).toEqual([]);
  });

  it.each<[string, Record<string, string | Blob>]>([
    ["a picture", { file: new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" }) }],
    ["what Tuckaway can't save", { text: "a".repeat(100_001) }],
    ["nothing at all", { text: " " }],
  ])("isn't kept when it is %s", async (_what, fields) => {
    const { id } = await share(worker, fields);
    expect(await report(id)).toEqual(["not_kept"]);
    expect(await kept(id)).toBe(false);
  });

  it("isn't kept where nothing would save it by itself: no Background Sync, or a browser that refuses it", async () => {
    const { id } = await share(worker, { text: "a made-up note" });
    worker.register.mockRejectedValue(new DOMException("made up", "NotAllowedError"));
    expect(await report(id)).toEqual(["not_kept"]);
    expect(await kept(id)).toBe(false);
    // The second name is of no use without the first.
    expect(worker.register.mock.calls).toEqual([[TAG]]);
    const without = loadWorker({ storage: worker.storage, syncs: false });
    const { id: other } = await share(without, { text: "a made-up note" });
    expect(await post(without, factsOf(other), pageOf(other))).toEqual(["not_kept"]);
    expect(await kept(other)).toBe(false);
  });

  it("is kept too when the browser refuses only the second name", async () => {
    const { id } = await share(worker, { text: "a made-up note" });
    worker.register.mockImplementation(async (tag: string) => {
      if (tag !== TAG) throw new DOMException("made up", "NotAllowedError");
    });
    expect(await report(id)).toEqual(["kept"]);
    expect(await kept(id)).toBe(true);
    expect(worker.register.mock.calls).toEqual(TAGS.map((tag) => [tag]));
  });

  it("is one of ten at most: the eleventh isn't kept, and none that waits goes for it", async () => {
    for (let n = 1; n <= 9; n += 1) await keepShare(cache, n, FIRST, NOW - n);
    const { id: tenth } = await share(worker, { text: "a made-up note" });
    expect(await report(tenth)).toEqual(["kept"]);
    const { id: eleventh } = await share(worker, { text: "a made-up note" });
    expect(await report(eleventh)).toEqual(["full"]);
    expect(await kept(eleventh)).toBe(false);
    for (const id of [...Array(9).keys()].map((n) => shareId(n + 1)).concat(tenth)) expect(await kept(id), id).toBe(true);
    // A place is free again: "Try again" on the share page asks once more.
    await cache.delete(metaKey(shareId(1)));
    expect(await post(worker, { type: "keep", id: eleventh }, pageOf(eleventh))).toEqual(["kept"]);
  });

  it("is kept only for the page at its own address, in a window of its own", async () => {
    const { id } = await share(worker, { text: "a made-up note" });
    for (const source of [{ ...pageOf(id), url: `${ORIGIN}/` }, pageOf(shareId(1)), { ...pageOf(id), url: `${pageOf(id).url}&more=1` }, { ...pageOf(id), frameType: "nested" }, { ...pageOf(id), url: `https://evil.example/share?id=${id}` }, null]) {
      expect(await report(id, {}, source), JSON.stringify(source)).toEqual([]);
      expect(await post(worker, { type: "keep", id }, source), JSON.stringify(source)).toEqual([]);
    }
    expect(await stored(metaKey(id))).not.toHaveProperty("openedAt");
  });
});

describe("a share whose own page couldn't save it", () => {
  const ask = (id: string) => post(worker, { type: "keep", id }, pageOf(id));
  const opened = async (more: Record<string, unknown>) => {
    const { id } = await share(worker, { text: "a made-up note" });
    await cache.put(metaKey(id), Response.json({ ...(await stored(metaKey(id))), ...more }));
    return id;
  };

  it("is kept if that page was to save it without asking, and never one it asks about, or that no page has shown", async () => {
    expect(await ask(await opened({ openedAt: NOW, autoSave: true }))).toEqual(["kept"]);
    expect(await ask(await opened({ openedAt: NOW, autoSave: false }))).toEqual(["not_kept"]);
    expect(await ask(await opened({ autoSave: true }))).toEqual(["not_kept"]);
  });

  it("is answered with what became of it, when that is known", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW, { state: "saved", cause: null });
    await keepRecord(cache, 3, FIRST, NOW);
    await keepRecord(cache, 4, SECOND, NOW);
    expect(await Promise.all([1, 2, 3, 4, 5].map((n) => ask(shareId(n))))).toEqual([["kept"], ["saved"], ["ended"], ["nothing"], ["nothing"]]);
  });
});

type Answer = () => Response | Promise<Response>;
/** Each answer in turn, the last from then on. */
const inTurn = (...replies: Answer[]): Answer => () => (replies.length > 1 ? replies.shift()! : replies[0])();
/** What the server answers each save with, in turn, the last from then on. */
function answers(...replies: Answer[]) {
  const next = inTurn(...replies);
  worker.fetch.mockImplementation(async (_path, init) => (isLook(init) ? look(init) : next()));
}
/** One of Tuckaway's own answers, which says `saved` or names an error (../save.ts). */
const reply = (status: number, body: object = {}, headers: Record<string, string> = {}) => () => Response.json({ ...(status < 400 ? { status: "saved" } : { error: "made-up" }), ...body }, { status, headers });
/** An answer of something in front of Tuckaway, such as the hosting: a page of its own, or `body` as JSON. */
const others = (status: number, body?: object) => () => (body ? Response.json(body, { status }) : new Response("<!doctype html><title>Made up</title>", { status, headers: { "content-type": "text/html" } }));
const lost = () => Promise.reject(new TypeError("Failed to fetch"));
/** Every request but the looks. */
const saves = () => worker.fetch.mock.calls.filter(([, init]) => !isLook(init));
/** The bodies of the saves that were sent, in order. */
const sent = () => saves().map(([, init]) => JSON.parse(String(init.body)) as { id: string });
/** The looks and the saves, as they were sent. */
const order = () => worker.fetch.mock.calls.map(([, init]) => (isLook(init) ? "look" : "save"));
/** Until the first save is on its way. */
const underWay = () => vi.waitFor(() => expect(sent()).toHaveLength(1));
const online = () => run(worker, "sync", { tag: TAG });
/** A page asks, and the worker has heard it: that comes right after the browser has the first name (worker/send.ts). `answer` is what the page is told, once the run is over. */
async function aPageAsks(): Promise<{ answer: Promise<unknown[]> }> {
  const registered = new Promise<void>((resolve) => worker.register.mockImplementationOnce(async (tag: string) => {
    worker.synced.push(tag);
    resolve();
  }));
  const answer = post(worker, { type: "send" });
  await registered;
  await new Promise((resolve) => setImmediate(resolve));
  return { answer };
}
/** What the pages were told of a share, in order. */
function toldOf(id: string) {
  const about = worker.told.filter((news) => news.id === id);
  for (const news of about) expect(news.type).toBe("tuckaway-share");
  return about.map((news) => Object.fromEntries(Object.entries(news).filter(([field]) => field !== "type" && field !== "id")));
}

describe("once the phone is back online", () => {
  it("each share that waits is saved, the oldest first and one at a time, for the account it was made for, and leaves only its record", async () => {
    answers(reply(201, { skipAi: false }));
    await keepShare(cache, 1, FIRST, NOW - 1000);
    await keepShare(cache, 2, FIRST, NOW - 2000);
    let most = 0;
    let open = 0;
    worker.fetch.mockImplementation(async (_path, init) => {
      if (isLook(init)) return look(init);
      most = Math.max(most, (open += 1));
      await new Promise((resolve) => setTimeout(resolve, 5));
      open -= 1;
      return reply(201, { skipAi: false })();
    });
    await online();
    expect(most).toBe(1);
    expect(sent().map(({ id }) => id)).toEqual([shareId(2), shareId(1)]);
    for (const [path, init] of saves()) {
      expect(path).toBe("/api/capture");
      expect(init.method).toBe("POST");
      expect(init.headers).toMatchObject({ [PAGE_ACCOUNT_HEADER]: FIRST });
      // The worker outlives the page, so it never needs this.
      expect(init).not.toHaveProperty("keepalive");
    }
    expect(cache.paths()).toEqual([recordKey(shareId(1)), recordKey(shareId(2)), REMEMBERED]);
    expect(await recordOf(shareId(1))).toEqual({ id: shareId(1), account: FIRST, kind: "note", sharedAt: NOW - 1000, state: "saved", cause: null, until: NOW - 1000 + DAY, dismissed: false });
    expect(toldOf(shareId(1))).toEqual([{ state: "sending" }, { state: "saved" }]);
  });

  it("a link goes with the title its app sent, and no wish about its analysis", async () => {
    goOffline();
    const { id } = await share(worker, { title: "A made-up page", text: "https://example.com/a" });
    await report(id);
    worker.fetch.mockClear();
    answers(reply(201));
    await online();
    expect(sent()).toEqual([{ kind: "link", id, url: "https://example.com/a", sharedTitle: "A made-up page" }]);
  });

  it("nothing is sent for another tag, with nothing that waits, or with no account known", async () => {
    await online();
    await keepShare(cache, 1, FIRST, NOW);
    await run(worker, "sync", { tag: "made-up" });
    await cache.delete(REMEMBERED);
    await online();
    expect(worker.fetch).not.toHaveBeenCalled();
    expect(await kept(shareId(1))).toBe(true);
  });

  it("another account's share is never sent, and stays for it", async () => {
    answers(reply(201));
    await keepShare(cache, 1, SECOND, NOW);
    await keepShare(cache, 2, FIRST, NOW);
    await online();
    expect(sent().map(({ id }) => id)).toEqual([shareId(2)]);
    expect(await kept(shareId(1))).toBe(true);
  });

  it("one that has waited 24 hours ends, and is never sent", async () => {
    answers(reply(201));
    await keepShare(cache, 1, FIRST, NOW - DAY);
    await keepShare(cache, 2, FIRST, NOW - DAY + 1);
    await online();
    expect(sent().map(({ id }) => id)).toEqual([shareId(2)]);
    expect(await recordOf(shareId(1))).toMatchObject({ state: "ended", cause: "expired", until: NOW + 7 * DAY });
    expect(toldOf(shareId(1))).toEqual([{ state: "ended" }]);
  });

  // A newer version keeps pictures too. After going back from it, one waits for its time here.
  it("a picture is left as it is, and never refused, with its file or without", async () => {
    answers(reply(201));
    await keepShare(cache, 1, FIRST, NOW - 1);
    await cache.put(metaKey(shareId(1)), Response.json({ ...(await stored(metaKey(shareId(1)))), kind: "image", fileType: "image/png" }));
    await keepShare(cache, 2, FIRST, NOW);
    await online();
    expect(sent().map(({ id }) => id)).toEqual([shareId(2)]);
    expect(await kept(shareId(1))).toBe(true);
    expect(await recordOf(shareId(1))).toBeUndefined();
  });

  it("one that was kept but isn't anything Tuckaway can save ends as refused, with nothing sent", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await cache.put(metaKey(shareId(1)), Response.json({ ...(await stored(metaKey(shareId(1)))), title: "", text: " ", url: "" }));
    await online();
    expect(sent()).toEqual([]);
    expect(await recordOf(shareId(1))).toMatchObject({ state: "ended", cause: "refused" });
  });
});

// Each of the server's answers, as the plan's table has them.
describe("what comes of a save", () => {
  beforeEach(async () => {
    await keepShare(cache, 1, FIRST, NOW - 1000);
    await keepShare(cache, 2, FIRST, NOW);
  });
  const both = [shareId(1), shareId(2)];

  it.each<[string, () => Response | Promise<Response>, Record<string, unknown>]>([
    ["no answer", lost, {}],
    ["a failure of the server", reply(500), {}],
    ["Tuckaway being busy", () => sessionBusyResponse(), { busy: true }],
    ["any other conflict", reply(409, { error: "made-up" }), {}],
    ["a 429 that names no limit", reply(429), {}],
    // Whatever stands in front of Tuckaway answered, and Tuckaway never saw the share.
    ["another's 403, with a page", others(403), {}],
    ["another's 403, whose error is no text", others(403, { error: { code: "403" } }), {}],
    ["an empty 400", () => new Response(null, { status: 400 }), {}],
    ["another's 401", others(401, {}), {}],
    ["another's 409", others(409, {}), {}],
    ["another's 429", others(429), {}],
    ["another's 200, with a page", others(200), {}],
    ["a 200 that doesn't say saved", others(200, {}), {}],
  ])("%s: the share is as it was, the next isn't tried, and the browser is asked to try again", async (_what, answer, more) => {
    answers(answer);
    await expect(online()).rejects.toThrow("still wait");
    expect(sent()).toHaveLength(1);
    for (const id of both) {
      expect(await kept(id)).toBe(true);
      expect(await recordOf(id)).toBeUndefined();
    }
    expect(toldOf(shareId(1))).toEqual([{ state: "sending" }, { state: "waiting", ...more }]);
    expect(toldOf(shareId(2))).toEqual([{ state: "waiting", ...more }]);
    // The next try, after a reply that was lost: the server knows the id, and answers as for the first (200).
    answers(reply(200));
    await online();
    expect(sent().map(({ id }) => id)).toEqual([shareId(1), shareId(1), shareId(2)]);
    expect(cache.paths()).toEqual([...both.map(recordKey), REMEMBERED]);
  });

  it("too many requests in this minute: it is waited out once, and the save sent again", async () => {
    answers(reply(429, { error: "slow_down" }, { "retry-after": "30" }), reply(201));
    await online();
    expect(worker.waits).toContain(30_000);
    expect(sent().map(({ id }) => id)).toEqual([shareId(1), shareId(1), shareId(2)]);
    expect(await recordOf(shareId(1))).toMatchObject({ state: "saved" });
  });

  // The wait can last a minute, and the person may do anything on the phone meanwhile.
  describe("while a minute with too many requests is waited out", () => {
    const signOut = () => post(worker, { type: "empty", account: FIRST, why: "signed_out" });
    /** The first save is told to wait 30 seconds, `meanwhile` happens in them, and the worker has done all it does. */
    async function waitedOut(meanwhile: () => Promise<unknown>) {
      answers(reply(429, { error: "slow_down" }, { "retry-after": "30" }), reply(201));
      const happened = vi.fn(meanwhile);
      worker.meanwhile.set(30_000, happened);
      await online();
      expect(happened).toHaveBeenCalledTimes(1);
      await happened.mock.results[0].value;
      return sent().map(({ id }) => id);
    }

    it("a sign-out: nothing more is sent, and nothing of them comes back", async () => {
      expect(await waitedOut(signOut)).toEqual([shareId(1)]);
      expect(pathsOf(cache)).toEqual([NOTE]);
      expect(await notesOf(cache)).toEqual([{ count: 2, why: "signed_out" }]);
    });

    it("the same person signs out and in again: what the sign-in page said was removed isn't saved", async () => {
      expect(await waitedOut(async () => {
        await signOut();
        await post(worker, { type: "signed_in", account: FIRST });
      })).toEqual([shareId(1)]);
      expect(cache.paths()).toEqual([REMEMBERED]);
    });

    it("another account signs in: nothing more is sent for this one", async () => {
      expect(await waitedOut(() => post(worker, { type: "signed_in", account: SECOND }))).toEqual([shareId(1)]);
      for (const id of both) expect(await recordOf(id)).toMatchObject({ account: FIRST, state: "ended", cause: "account_changed" });
    });

    it("the phone forgets who is signed in: nothing more is sent, and each waits for the same person", async () => {
      expect(await waitedOut(() => post(worker, { type: "forget" }))).toEqual([shareId(1)]);
      for (const id of both) expect(await kept(id)).toBe(true);
    });

    it("its 24 hours pass: it ends unsent, and the next, which has time left, is sent", async () => {
      expect(await waitedOut(async () => vi.setSystemTime(NOW - 1000 + DAY))).toEqual([shareId(1), shareId(2)]);
      expect(await recordOf(shareId(1))).toMatchObject({ state: "ended", cause: "expired" });
      expect(toldOf(shareId(1))).toEqual([{ state: "sending" }, { state: "ended" }]);
      expect(await recordOf(shareId(2))).toMatchObject({ state: "saved" });
    });

    it("its 24 hours pass and Tuckaway is opened: it has ended before the minute is over", async () => {
      expect(await waitedOut(async () => {
        vi.setSystemTime(NOW - 1000 + DAY);
        await activate(worker);
        expect(await recordOf(shareId(1))).toMatchObject({ state: "ended", cause: "expired" });
      })).toEqual([shareId(1), shareId(2)]);
    });
  });

  it("one whose 24 hours pass while another is on its way ends, and isn't sent", async () => {
    answers(() => {
      vi.setSystemTime(NOW + DAY);
      return reply(201)();
    });
    await online();
    expect(sent().map(({ id }) => id)).toEqual([shareId(1)]);
    expect(await recordOf(shareId(1))).toMatchObject({ state: "saved" });
    expect(await recordOf(shareId(2))).toMatchObject({ state: "ended", cause: "expired" });
  });

  it("too many requests in this minute, twice: the browser is asked to try again", async () => {
    answers(reply(429, { error: "slow_down" }, { "retry-after": "60" }));
    await expect(online()).rejects.toThrow("still wait");
    expect(sent()).toHaveLength(2);
    expect(await kept(shareId(1))).toBe(true);
  });

  it.each<[string, () => Response, string, Record<string, unknown> | undefined]>([
    ["the day's saves are used up", reply(429, { error: "daily_limit", limit: 50, resetsAt: "2026-12-31T00:00:00.000Z" }), "daily_limit", { error: "daily_limit", limit: 50, resetsAt: "2026-12-31T00:00:00.000Z" }],
    ["the day's requests are", reply(429, { error: "slow_down" }, { "retry-after": "50400" }), "daily_limit", { error: "slow_down", retryAfter: 50_400 }],
    ["the library is full", reply(429, { error: "item_limit", limit: 500 }), "item_limit", { error: "item_limit", limit: 500 }],
    ["the space for images is", reply(429, { error: "storage_full", limitBytes: 100 }), "storage_full", { error: "storage_full", limitBytes: 100 }],
    ["an import's part of the day is", reply(429, { error: "import_cap", limit: 40, resetsAt: "2026-12-31T00:00:00.000Z" }), "other", { error: "import_cap", limit: 40, resetsAt: "2026-12-31T00:00:00.000Z" }],
    ["the server refuses it", reply(400), "refused", undefined],
  ])("%s: it ends at once, says why, and the next is tried", async (_what, answer, cause, refusal) => {
    answers(answer, reply(201));
    await online();
    expect(sent().map(({ id }) => id)).toEqual(both);
    expect(await recordOf(shareId(1))).toEqual({ id: shareId(1), account: FIRST, kind: "note", sharedAt: NOW - 1000, state: "ended", cause, until: NOW + 7 * DAY, dismissed: false });
    expect(await stored(metaKey(shareId(1)))).toBeUndefined();
    expect(toldOf(shareId(1))).toEqual([{ state: "sending" }, { state: "ended", ...(refusal ? { refusal } : {}) }]);
    expect(await recordOf(shareId(2))).toMatchObject({ state: "saved" });
  });

  // Saved before, its reply was lost, and the item deleted since: it isn't saved again (threat 115).
  it("its id is taken: it ends as one that was deleted, and home says nothing of it", async () => {
    answers(reply(409, { error: "id_conflict" }), reply(201));
    await online();
    expect(await recordOf(shareId(1))).toMatchObject({ state: "ended", cause: "deleted", until: NOW - 1000 + DAY });
  });

  it("the session is another account's: every share of this one ends, and none is sent after it", async () => {
    await keepShare(cache, 3, SECOND, NOW);
    answers(reply(409, { error: "account_changed" }));
    await online();
    expect(sent()).toHaveLength(1);
    for (const id of both) {
      expect(await recordOf(id)).toMatchObject({ account: FIRST, state: "ended", cause: "account_changed" });
      expect(toldOf(id).at(-1)).toEqual({ state: "ended" });
    }
    expect(await kept(shareId(3))).toBe(true);
  });

  it("the session only ran out: every share waits for the same person, and the browser isn't asked to try again", async () => {
    answers(reply(401));
    await online();
    expect(sent()).toHaveLength(1);
    for (const id of both) expect(await kept(id)).toBe(true);
    expect(await stored(REMEMBERED)).toEqual({ account: FIRST });
    expect(pathsOf(cache)).not.toContain(NOTE);
    // They sign in again.
    await post(worker, { type: "signed_in", account: FIRST });
    answers(reply(201));
    await post(worker, { type: "send" });
    for (const id of both) expect(await recordOf(id)).toMatchObject({ state: "saved" });
  });

  it.each([
    ["1", "ended"],
    ["stopped", "stopped"],
  ])("the session was ended from elsewhere, or the account stopped (%s): the phone is emptied as at a sign-out", async (value, why) => {
    worker.device.imports.set("made-up", { importId: "made-up" });
    await keepShare(cache, 3, SECOND, NOW);
    answers(reply(401, {}, { [SESSION_ENDED_HEADER]: value }));
    await online();
    expect(sent()).toHaveLength(1);
    expect(pathsOf(cache)).toEqual([metaKey(shareId(3)), NOTE]);
    expect(await notesOf(cache)).toEqual([{ count: 2, why }]);
    expect(worker.device.imports.size).toBe(0);
  });
});

// Android can hold back the network of an app in the background for some seconds after the phone is online, and Chrome starts the worker meanwhile.
describe("a run that the browser started, while the connection carries nothing yet", () => {
  const LOOK = [`${ORIGIN}/manifest.webmanifest`, { method: "HEAD", credentials: "omit", cache: "no-store", signal: expect.any(AbortSignal) }];
  const PAUSE = 1_000;
  /** The answer to each page that asked, there once the run is over. */
  let asked: Promise<unknown[]>[];
  const pageAsks = async () => void asked.push((await aPageAsks()).answer);
  /** A request that Android holds back: it never ends by itself. */
  const hangs = () => new Promise<never>(() => {});
  /** No look is answered, and this much time passes from one to the next. */
  const eachTakes = (ms: number) => () => {
    vi.setSystemTime(Date.now() + ms);
    return lost();
  };

  beforeEach(async () => {
    await keepShare(cache, 1, FIRST, NOW - 1000);
    await keepShare(cache, 2, FIRST, NOW);
    answers(reply(201));
    asked = [];
  });
  const both = [shareId(1), shareId(2)];

  it("looks until an answer comes, once a second, and only then saves each share, once: the pages hear nothing before that", async () => {
    // What the phone says of its connection isn't asked: on Android it said this in the background, also right before requests that were answered.
    worker.phone.onLine = false;
    const toldBefore: number[] = [];
    const next = inTurn(lost, lost, reply(200));
    look = () => {
      toldBefore.push(worker.told.length);
      return next();
    };
    await online();
    expect(order()).toEqual(["look", "look", "look", "save", "save"]);
    // Nothing of a share, and no cookie.
    expect(worker.fetch.mock.calls.slice(0, 3)).toEqual([LOOK, LOOK, LOOK]);
    expect(worker.waits).toEqual([PAUSE, PAUSE, PAUSE]);
    expect(toldBefore).toEqual([0, 0, 0]);
    expect(sent().map(({ id }) => id)).toEqual(both);
    for (const id of both) expect(await recordOf(id)).toMatchObject({ state: "saved" });
  });

  it.each([404, 500, 503])("takes any answer for a connection, and saves without waiting for the second to pass: %i", async (status) => {
    look = reply(status);
    worker.meanwhile.set(PAUSE, hangs);
    await online();
    expect(order()).toEqual(["look", "save", "save"]);
  });

  it("looks again after a second while the look before still hangs", async () => {
    look = inTurn(hangs, reply(200));
    await online();
    expect(order()).toEqual(["look", "look", "save", "save"]);
    for (const id of both) expect(await recordOf(id)).toMatchObject({ state: "saved" });
  });

  it("takes the answer to an earlier look too, though the newest still hangs", async () => {
    let arrives = () => {};
    const answered = new Promise<void>((resolve) => (arrives = resolve));
    look = inTurn(() => answered.then(reply(200)), () => {
      arrives();
      return hangs();
    });
    await online();
    expect(order()).toEqual(["look", "look", "save", "save"]);
    for (const id of both) expect(await recordOf(id)).toMatchObject({ state: "saved" });
  });

  it("gives a look up after 2 seconds without an answer", async () => {
    const limits: number[] = [];
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      limits.push(ms);
      const ends = new AbortController();
      if (ms === 2_000) setTimeout(() => ends.abort(new DOMException("The operation timed out.", "TimeoutError")), 0);
      return ends.signal;
    });
    try {
      let first = true;
      look = ({ signal }) => {
        if (!first) return reply(200)();
        first = false;
        // Ends only when its signal does, as fetch would.
        return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
      };
      await online();
      expect(order()).toEqual(["look", "look", "save", "save"]);
      // A save keeps the 15 seconds it has on the share page.
      expect(limits).toEqual([2_000, 2_000, 15_000, 15_000]);
    } finally {
      timeout.mockRestore();
    }
  });

  it("looks for 25 seconds, and then sends one save all the same: with no answer to that either, the browser is asked to try again", async () => {
    look = eachTakes(3_000);
    answers(lost);
    await expect(online()).rejects.toThrow("still wait");
    // The ninth starts after 24 seconds.
    expect(order()).toEqual([...Array(9).fill("look"), "save"]);
    expect(worker.waits).toEqual(Array(9).fill(PAUSE));
    for (const id of both) expect(await kept(id)).toBe(true);
    // The browser's next try looks again. This time the save is answered, though no look was.
    answers(reply(201));
    await online();
    expect(order().slice(10)).toEqual([...Array(9).fill("look"), "save", "save"]);
    for (const id of both) expect(await recordOf(id)).toMatchObject({ state: "saved" });
  });

  it("sends at once when the phone let the worker sleep through those seconds", async () => {
    look = lost;
    worker.meanwhile.set(PAUSE, async () => vi.setSystemTime(NOW + 25_000));
    await online();
    expect(order()).toEqual(["look", "save", "save"]);
  });

  it("stops looking also when the phone's clock is set back meanwhile", async () => {
    look = lost;
    worker.meanwhile.set(PAUSE, async () => vi.setSystemTime(NOW - 50_000));
    await online();
    expect(order()).toEqual([...Array(25).fill("look"), "save", "save"]);
  });

  describe("reads what waits only after that:", () => {
    const signOut = () => post(worker, { type: "empty", account: FIRST, why: "signed_out" });
    const signIn = (account: string) => post(worker, { type: "signed_in", account });
    /** `happens` comes after the first look, and the second is answered. */
    async function lookedWhile(happens: () => Promise<unknown>) {
      look = inTurn(lost, reply(200));
      worker.meanwhile.set(PAUSE, happens);
      await online();
      expect(order().slice(0, 2)).toEqual(["look", "look"]);
      return sent().map(({ id }) => id);
    }

    it("a sign-out meanwhile leaves nothing on the phone, and nothing is sent", async () => {
      expect(await lookedWhile(async () => expect(await signOut()).toEqual([true]))).toEqual([]);
      expect(pathsOf(cache)).toEqual([NOTE]);
      expect(await notesOf(cache)).toEqual([{ count: 2, why: "signed_out" }]);
    });

    it("what a sign-out removed isn't sent when the same person is back by then", async () => {
      expect(await lookedWhile(async () => {
        await signOut();
        await signIn(FIRST);
      })).toEqual([]);
      expect(cache.paths()).toEqual([REMEMBERED]);
    });

    it("another account's sign-in ends them, and what waits for that one is sent", async () => {
      await keepShare(cache, 3, SECOND, NOW);
      expect(await lookedWhile(() => signIn(SECOND))).toEqual([shareId(3)]);
      expect(saves()[0][1].headers).toMatchObject({ [PAGE_ACCOUNT_HEADER]: SECOND });
      for (const id of both) expect(await recordOf(id)).toMatchObject({ account: FIRST, state: "ended", cause: "account_changed" });
    });

    it("one whose 24 hours pass meanwhile ends unsent", async () => {
      await keepShare(cache, 3, FIRST, NOW - DAY + 10_000);
      expect(await lookedWhile(async () => vi.setSystemTime(NOW + 10_000))).toEqual(both);
      expect(await recordOf(shareId(3))).toMatchObject({ state: "ended", cause: "expired" });
      expect(toldOf(shareId(3))).toEqual([{ state: "ended" }]);
    });

    it("one that is kept meanwhile is sent with the others", async () => {
      expect(await lookedWhile(() => keepShare(cache, 3, FIRST, NOW + 1))).toEqual([...both, shareId(3)]);
    });
  });

  it.each<[string, Answer]>([
    ["while a look hangs", hangs],
    ["between two", lost],
  ])("looks no more once a page asks, %s, and each share is still sent once", async (_when, answer) => {
    look = answer;
    worker.meanwhile.set(PAUSE, pageAsks);
    await online();
    expect(await Promise.all(asked)).toEqual([[true]]);
    expect(order()).toEqual(["look", "save", "save"]);
    expect(worker.waits).toEqual([PAUSE]);
    expect(sent().map(({ id }) => id)).toEqual(both);
  });

  // The save that follows is what the page asked for.
  it.each<[string, Answer]>([
    ["gets no answer", lost],
    ["finds that the session ran out", reply(401)],
  ])("sends one save for a page that asked during the looks, also when it %s", async (_what, answer) => {
    look = lost;
    answers(answer);
    worker.meanwhile.set(PAUSE, pageAsks);
    await online().catch(() => {});
    expect(await Promise.all(asked)).toEqual([[true]]);
    expect(order()).toEqual(["look", "save"]);
    for (const id of both) expect(await kept(id)).toBe(true);
  });

  it("isn't what a page starts: that one saves at once, also when the browser starts the worker during it", async () => {
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    answers(() => held.then(reply(201)), reply(201));
    const saving = post(worker, { type: "send" });
    await underWay();
    const running = online();
    finish();
    await Promise.all([saving, running]);
    expect(order()).toEqual(["save", "save"]);
  });
});

// The browser tries again on its own, so it can start the worker for nothing.
it.each<[string, () => Promise<unknown>]>([
  ["nothing waits", async () => {}],
  ["only a picture does, which a newer version kept", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await cache.put(metaKey(shareId(1)), Response.json({ ...(await stored(metaKey(shareId(1)))), kind: "image", fileType: "image/png" }));
  }],
  ["only another account's does", () => keepShare(cache, 1, SECOND, NOW)],
  ["the 24 hours of the last are over", () => keepShare(cache, 1, FIRST, NOW - DAY)],
  ["the phone doesn't know who is signed in", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await cache.delete(REMEMBERED);
  }],
])("a run that the browser started sends no request at all when %s", async (_what, set) => {
  await set();
  await online();
  expect(worker.fetch).not.toHaveBeenCalled();
  expect(worker.waits).toEqual([]);
});

describe("a save that is on its way", () => {
  /** Holds the server's answer to the first save. */
  function heldSave(answer: () => Response | Promise<Response> = reply(201)) {
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    answers(() => held.then(answer), reply(201));
    return finish;
  }

  beforeEach(async () => {
    await keepShare(cache, 1, FIRST, NOW - 1000);
    await keepShare(cache, 2, FIRST, NOW);
  });

  it("at a sign-out: nothing is left, nothing is written after it, and nothing more is sent", async () => {
    const finish = heldSave();
    const running = online();
    await underWay();
    // The sign-out isn't kept waiting for the server.
    expect(await post(worker, { type: "empty", account: FIRST, why: "signed_out" })).toEqual([true]);
    expect(pathsOf(cache)).toEqual([NOTE]);
    finish();
    await running;
    expect(pathsOf(cache)).toEqual([NOTE]);
    expect(sent()).toHaveLength(1);
  });

  it("as another account signs in: this one's shares end, and nothing more is sent for them", async () => {
    const finish = heldSave();
    const running = online();
    await underWay();
    await post(worker, { type: "signed_in", account: SECOND });
    finish();
    await running;
    expect(sent()).toHaveLength(1);
    for (const n of [1, 2]) expect(await recordOf(shareId(n))).toMatchObject({ account: FIRST, state: "ended", cause: "account_changed" });
    expect(await stored(REMEMBERED)).toEqual({ account: SECOND });
  });

  it("when the phone forgets who was signed in: nothing more is sent, and each share waits for the same person", async () => {
    const finish = heldSave();
    const running = online();
    await underWay();
    await post(worker, { type: "forget" });
    finish();
    await running;
    expect(sent()).toHaveLength(1);
    for (const n of [1, 2]) expect(await kept(shareId(n))).toBe(true);
    // Back again: the first is sent once more, under the id it already has.
    await remember(cache, FIRST);
    await online();
    expect(sent().map(({ id }) => id)).toEqual([1, 1, 2].map(shareId));
    expect(await recordOf(shareId(1))).toMatchObject({ state: "saved" });
  });

  it("when an ended session is found by it: a new account's things stay, though the answer comes after they signed in", async () => {
    const finish = heldSave(reply(401, {}, { [SESSION_ENDED_HEADER]: "1" }));
    const running = online();
    await underWay();
    await post(worker, { type: "signed_in", account: SECOND });
    await keepShare(cache, 3, SECOND, NOW);
    finish();
    await running;
    expect(await kept(shareId(3))).toBe(true);
    expect(await stored(REMEMBERED)).toEqual({ account: SECOND });
    expect(pathsOf(cache)).not.toContain(NOTE);
  });

  it("when an ended session is found by it after a sign-out: what the same person has shared since they signed in again stays", async () => {
    const finish = heldSave(reply(401, {}, { [SESSION_ENDED_HEADER]: "1" }));
    const running = online();
    await underWay();
    await post(worker, { type: "empty", account: FIRST, why: "signed_out" });
    await post(worker, { type: "signed_in", account: FIRST });
    await keepShare(cache, 3, FIRST, NOW);
    finish();
    await running;
    expect(await kept(shareId(3))).toBe(true);
    expect(await stored(REMEMBERED)).toEqual({ account: FIRST });
    expect(pathsOf(cache)).not.toContain(NOTE);
  });

  it("as its 24 hours pass: the answer says what becomes of it", async () => {
    const finish = heldSave();
    const running = online();
    await underWay();
    vi.setSystemTime(NOW + DAY);
    await activate(worker);
    expect(await kept(shareId(1))).toBe(true);
    expect(await recordOf(shareId(2))).toMatchObject({ cause: "expired" });
    finish();
    await running;
    expect(await recordOf(shareId(1))).toMatchObject({ state: "saved" });
  });

  // Tuckaway and a share opened at the same moment, as the browser starts the worker too.
  it("when others ask as well: each share is still sent once", async () => {
    const finish = heldSave();
    const running = [online(), post(worker, { type: "send" }), online(), post(worker, { type: "send" })];
    await underWay();
    finish();
    await Promise.all(running);
    expect(sent().map(({ id }) => id)).toEqual([shareId(1), shareId(2)]);
  });

  it("when one more is kept meanwhile: that one is sent too, without waiting for the browser", async () => {
    const finish = heldSave();
    const running = online();
    await underWay();
    await keepShare(cache, 3, FIRST, NOW + 1);
    const { answer } = await aPageAsks();
    finish();
    await Promise.all([running, answer]);
    expect(sent().map(({ id }) => id)).toEqual([1, 2, 3].map(shareId));
    expect(order()).toEqual(["look", "save", "save", "save"]);
  });

  // Tuckaway was opened while Android still held the network back: from then on requests get through.
  describe("when a page asks meanwhile", () => {
    /** The first save gets `answer` once the worker has heard who asks meanwhile, and each later one is saved. Gives back whether the browser is asked to try again. */
    async function savedWhile(answer: Answer, asks: () => Promise<{ answer: Promise<unknown> }> = aPageAsks, start: () => Promise<unknown> = online) {
      const finish = heldSave(answer);
      const running = start().then(() => false, () => true);
      await underWay();
      const asked = await asks();
      finish();
      const retry = await running;
      await asked.answer;
      return retry;
    }
    const stillWait = async () => {
      for (const n of [1, 2]) expect(await kept(shareId(n))).toBe(true);
    };

    it.each([
      ["the browser started", online, ["look"]],
      ["a page started", () => post(worker, { type: "send" }), []],
    ])("and it gets no answer: it is sent once more at once, with no look, in a run that %s", async (_who, start, first) => {
      expect(await savedWhile(lost, aPageAsks, start)).toBe(false);
      expect(order()).toEqual([...first, "save", "save", "save"]);
      expect(sent().map(({ id }) => id)).toEqual([1, 1, 2].map(shareId));
      expect(cache.paths()).toEqual([1, 2].map((n) => recordKey(shareId(n))).concat(REMEMBERED));
    });

    it.each<[string, Answer]>([
      ["that Tuckaway is busy", () => sessionBusyResponse()],
      ["with a server error", reply(500)],
      ["with a status that no save has", reply(302)],
      ["by something in front of Tuckaway, which refuses it", others(403)],
      ["by something in front of Tuckaway, with a page and a 200", others(200)],
    ])("and it is answered %s: no other try follows at once, and the browser is asked to try again", async (_what, answer) => {
      expect(await savedWhile(answer)).toBe(true);
      expect(order()).toEqual(["look", "save"]);
      expect(worker.synced).toEqual(TAGS);
      await stillWait();
    });

    it("but only the browser itself does, and it gets no answer: no other try follows at once, and the next one looks first", async () => {
      expect(await savedWhile(lost, async () => ({ answer: online().catch(() => {}) }))).toBe(true);
      expect(order()).toEqual(["look", "save"]);
      await stillWait();
      await online();
      expect(order().slice(2)).toEqual(["look", "save", "save"]);
    });

    it("and the person signs out before it gets no answer: nothing more is sent", async () => {
      const finish = heldSave(lost);
      const running = online();
      await underWay();
      const { answer } = await aPageAsks();
      expect(await post(worker, { type: "empty", account: FIRST, why: "signed_out" })).toEqual([true]);
      finish();
      await Promise.all([running, answer]);
      expect(order()).toEqual(["look", "save"]);
      expect(pathsOf(cache)).toEqual([NOTE]);
    });

    it("and again while it is sent once more, with no answer to either: a run does that once", async () => {
      const asked: Promise<unknown>[] = [];
      answers(async () => {
        asked.push((await aPageAsks()).answer);
        return lost();
      });
      await expect(online()).rejects.toThrow("still wait");
      await Promise.all(asked);
      expect(order()).toEqual(["look", "save", "save"]);
      await stillWait();
    });

    it("and it is answered, but not the next, which was sent after that: no other try follows at once", async () => {
      const asked: Promise<unknown>[] = [];
      answers(async () => {
        asked.push((await aPageAsks()).answer);
        return reply(201)();
      }, lost);
      await expect(online()).rejects.toThrow("still wait");
      await Promise.all(asked);
      expect(sent().map(({ id }) => id)).toEqual([1, 2].map(shareId));
      expect(await kept(shareId(2))).toBe(true);
    });

    it("in a later pass of the same run, and it gets no answer: it is sent once more too", async () => {
      const asked: Promise<unknown>[] = [];
      const during = (answer: Answer, more: () => Promise<unknown> = async () => {}) => async () => {
        await more();
        asked.push((await aPageAsks()).answer);
        return answer();
      };
      await cache.delete(metaKey(shareId(2)));
      answers(during(reply(201), () => keepShare(cache, 3, FIRST, NOW + 1)), during(lost), reply(201));
      await online();
      await Promise.all(asked);
      expect(sent().map(({ id }) => id)).toEqual([1, 3, 3].map(shareId));
      expect(await recordOf(shareId(3))).toMatchObject({ state: "saved" });
    });
  });
});

describe("a sign-out that is still emptying the phone", () => {
  it("has nothing sent that it hasn't come to yet", async () => {
    await keepShare(cache, 1, FIRST, NOW - 1000);
    await keepShare(cache, 2, FIRST, NOW);
    let goOn = () => {};
    const held = new Promise<void>((resolve) => (goOn = resolve));
    const remove = cache.delete.bind(cache);
    const deleting = vi.spyOn(cache, "delete").mockImplementation((key) => held.then(() => remove(key)));
    // The sign-out comes as the worker reads what waits, so before its look at the first of them. A page asked: nothing else is sent then.
    let signedOut: Promise<unknown[]> | null = null;
    const match = cache.match.bind(cache);
    vi.spyOn(cache, "match").mockImplementation((key) => {
      if (key === REMEMBERED) signedOut ??= post(worker, { type: "empty", account: FIRST, why: "signed_out" });
      return match(key);
    });
    const running = post(worker, { type: "send" });
    await vi.waitFor(() => expect(deleting).toHaveBeenCalledTimes(1));
    expect(await stored(REMEMBERED)).toEqual({ account: FIRST });
    for (const n of [1, 2]) expect(await kept(shareId(n))).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(worker.fetch).not.toHaveBeenCalled();
    goOn();
    await Promise.all([running, signedOut]);
    expect(worker.fetch).not.toHaveBeenCalled();
    expect(pathsOf(cache)).toEqual([NOTE]);
    expect(await notesOf(cache)).toEqual([{ count: 2, why: "signed_out" }]);
  });
});

// It only has to end last: Chrome on Android then sets a wake-up for the next share made offline too.
describe("the second name's event", () => {
  const ending = () => run(worker, "sync", { tag: END_TAG });
  const aMoment = () => new Promise((resolve) => setTimeout(resolve, 5));

  // Chrome hands out the events sorted by name, not by which was registered first.
  it("comes after the first's: its name sorts after it", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await post(worker, { type: "send" });
    expect(worker.synced).toHaveLength(2);
    expect([...worker.synced].sort()).toEqual(worker.synced);
  });

  it.each<[string, Answer, string]>([
    ["saved what waits", reply(201), "well"],
    ["failed", reply(500), "badly"],
  ])("ends a second after the first's, and well, when that %s: it sends nothing and starts no run", async (_how, answer, how) => {
    await keepShare(cache, 1, FIRST, NOW);
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    answers(() => held.then(answer));
    const ends: string[] = [];
    // Right after each other, as the browser hands them out.
    const both = [online().then(() => ends.push("first, well"), () => ends.push("first, badly")), ending().then(() => ends.push("second, well"))];
    await underWay();
    // The look before the save has had its second: this one is the second name's.
    worker.meanwhile.set(1_000, async () => {
      await aMoment();
      ends.push("a second");
    });
    await aMoment();
    expect(ends).toEqual([]);
    finish();
    await Promise.all(both);
    expect(ends).toEqual([`first, ${how}`, "a second", "second, well"]);
    expect(worker.waits).toEqual([1_000, 1_000]);
    expect(order()).toEqual(["look", "save"]);
  });

  it("ends after a second when it comes alone, with no request, also while shares wait: in a worker just started, and after a try that failed", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    answers(reply(201));
    const read = vi.spyOn(cache, "match");
    await ending();
    expect(worker.waits).toEqual([1_000]);
    expect(read).not.toHaveBeenCalled();
    expect(worker.fetch).not.toHaveBeenCalled();
    answers(reply(500));
    await expect(online()).rejects.toThrow("still wait");
    // The look's second.
    expect(worker.waits).toEqual([1_000, 1_000]);
    await ending();
    expect(worker.waits).toEqual([1_000, 1_000, 1_000]);
    expect(order()).toEqual(["look", "save"]);
    expect(await kept(shareId(1))).toBe(true);
  });
});

describe("a page that asks for what waits to be saved", () => {
  it("is answered at once, before the first is sent, and has the browser try again later too", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    answers(() => held.then(reply(201)));
    const answered: unknown[] = [];
    const running = run(worker, "message", { data: { type: "send" }, source: { type: "window", url: `${ORIGIN}/` }, ports: [{ postMessage: (answer: unknown) => answered.push(answer) }] });
    await vi.waitFor(() => expect(worker.fetch).toHaveBeenCalledTimes(1));
    expect(answered).toEqual([true]);
    expect(worker.synced).toEqual(TAGS);
    finish();
    await running;
    expect(await recordOf(shareId(1))).toMatchObject({ state: "saved" });
  });

  it("does so also where the browser takes no such request, and never fails for a save that did", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    worker.register.mockRejectedValue(new Error("made up"));
    answers(lost);
    await expect(post(worker, { type: "send" })).resolves.toEqual([true]);
    expect(sent()).toHaveLength(1);
    expect(await kept(shareId(1))).toBe(true);
  });

  it("with nothing that waits, asks the browser and the server for nothing", async () => {
    await keepRecord(cache, 1, FIRST, NOW);
    expect(await post(worker, { type: "send" })).toEqual([true]);
    expect(worker.synced).toEqual([]);
    expect(worker.fetch).not.toHaveBeenCalled();
  });
});

describe("a share that has waited its time", () => {
  it("ends when a new version of the worker takes over, and the pages are told", async () => {
    await keepShare(cache, 1, FIRST, NOW - DAY);
    await activate(worker);
    expect(await recordOf(shareId(1))).toMatchObject({ state: "ended", cause: "expired", until: NOW + 7 * DAY });
    expect(toldOf(shareId(1))).toEqual([{ state: "ended" }]);
  });
});

// What the owner approved on 30 and 31 December 2026.
const OFFLINE = { heading: "Your phone is offline", paragraphs: ["It will be saved by itself when you're back online, even if you close Tuckaway. If that fails, opening Tuckaway tries again."] };
const LATER = { heading: "Tuckaway couldn't save it just now", paragraphs: ["It will be saved by itself later, even if you close Tuckaway. If that fails, opening Tuckaway tries again."] };
const WASNT = "This wasn't saved";
const TRY = "Your phone is offline. Connect to the internet, then tap Try again.";
const NOTHING = { shown: "at once", said: null, status: "Not saved", heading: "Nothing to save", paragraphs: ["This share has expired or was already handled. If you still want it, share it again from the other app."], alert: "Nothing to save. This share has expired or was already handled. If you still want it, share it again from the other app.", again: null };

describe("the worker's own page for a share", () => {
  beforeEach(() => goOffline());

  it("has an answer ready for whatever the worker decides of a share no page has shown, and shows \"Not saved\" by itself after 2 seconds", async () => {
    const { id } = await share(worker, { text: "a made-up note" });
    const html = await openPage(id);
    const again = `/share?id=${id}`;
    expect(sections(html)).toEqual(["kept", "full", "not_kept"]);
    expect(section(html, "kept")).toEqual({ shown: "never by itself", said: `Kept on this phone. ${OFFLINE.heading}. ${OFFLINE.paragraphs}`, status: "Kept on this phone", ...OFFLINE, alert: null, again: null });
    const full = "Your phone is offline, and 10 shares are already kept on it. Connect to the internet, then tap Try again.";
    expect(section(html, "full")).toEqual({ shown: "never by itself", said: null, status: "Not saved", heading: WASNT, paragraphs: [full], alert: `${WASNT}. ${full}`, again });
    expect(section(html, "not_kept")).toEqual({ shown: "after 2 seconds", said: null, status: "Not saved", heading: WASNT, paragraphs: [TRY], alert: `${WASNT}. ${TRY}`, again });
    // It reports itself: the page is only drawn here, and decides nothing.
    expect(await stored(metaKey(id))).not.toHaveProperty("openedAt");
    expect(html).not.toContain("a made-up note");
  });

  it("is as it always was while the phone has a connection and the server can't be reached: nothing is kept then", async () => {
    worker.phone.onLine = true;
    const { id } = await share(worker, { text: "a made-up note" });
    const html = await openPage(id);
    expect(sections(html)).toEqual(["not_kept"]);
    expect(section(html, "not_kept")).toMatchObject({ shown: "at once", status: "Not saved", heading: WASNT, paragraphs: [TRY] });
  });

  it.each([
    ["offline", false, OFFLINE],
    ["online, with no answer from the server", true, LATER],
  ])("says that a share is kept: %s", async (_what, onLine, words) => {
    worker.phone.onLine = onLine;
    await keepShare(cache, 1, FIRST, NOW);
    const html = await openPage(shareId(1));
    expect(sections(html)).toEqual(["kept"]);
    expect(section(html, "kept")).toEqual({ shown: "at once", said: `Kept on this phone. ${words.heading}. ${words.paragraphs}`, status: "Kept on this phone", ...words, alert: null, again: null });
    expect(html).not.toContain("never to be shown");
  });

  it("says that one was saved, and offers nothing", async () => {
    await keepRecord(cache, 1, FIRST, NOW, { state: "saved", cause: null });
    const html = await openPage(shareId(1));
    expect(sections(html)).toEqual(["saved"]);
    expect(section(html, "saved")).toEqual({ shown: "at once", said: null, status: "Saved", heading: "Saved to Tuckaway", paragraphs: [], alert: null, again: null });
  });

  it.each(END_CAUSES.filter((cause) => cause !== "deleted"))("says why one wasn't saved, as home would, and home then says it no more: %s", async (cause) => {
    await keepRecord(cache, 1, FIRST, NOW, { cause });
    const html = await openPage(shareId(1));
    expect(sections(html)).toEqual(["ended"]);
    expect(section(html, "ended")).toEqual({ shown: "at once", said: null, status: "Not saved", heading: WASNT, paragraphs: [ENDED_WHY[cause]], alert: `${WASNT}. ${ENDED_WHY[cause]}`, again: null });
    expect(await recordOf(shareId(1))).toMatchObject({ cause, dismissed: true });
  });

  it("finds out that one's 24 hours are over, and says so", async () => {
    await keepShare(cache, 1, FIRST, NOW - DAY);
    expect(section(await openPage(shareId(1)), "ended")).toMatchObject({ paragraphs: [ENDED_WHY.expired] });
    expect(await recordOf(shareId(1))).toMatchObject({ cause: "expired", until: NOW + 7 * DAY, dismissed: true });
    expect(await stored(metaKey(shareId(1)))).toBeUndefined();
  });

  it("knows nothing of one whose item was deleted since, of another account's, or of one that is gone", async () => {
    await keepRecord(cache, 1, FIRST, NOW, { cause: "deleted" });
    await keepRecord(cache, 2, SECOND, NOW);
    for (const n of [1, 2, 3]) {
      const html = await openPage(shareId(n));
      expect(sections(html)).toEqual(["nothing"]);
      expect(section(html, "nothing")).toEqual(NOTHING);
    }
    expect(await recordOf(shareId(2))).toMatchObject({ dismissed: false });
  });

  it("still says that nothing was saved when the phone's store can't be read", async () => {
    vi.spyOn(worker.storage, "open").mockRejectedValue(new Error("made up"));
    expect(section(await openPage(shareId(1)), "not_kept")).toMatchObject({ shown: "at once", again: `/share?id=${shareId(1)}` });
  });

  // The same height in every state, so nothing jumps as one takes another's place, or the share page this page's.
  it("starts a screen reader at the heading of the one part it shows, and at none before it shows one", async () => {
    const { id } = await share(worker, { text: "a made-up note" });
    expect(await openPage(id)).not.toContain("autofocus");
    await keepShare(cache, 1, FIRST, NOW);
    expect((await openPage(shareId(1))).match(/<h1[^>]*>/g)).toEqual(['<h1 tabindex="-1" autofocus>']);
  });
});

describe("a sign-out's note", () => {
  it("that no page has read goes with the next sign-in", async () => {
    await leaveNote(cache, { count: 1, why: "ended" });
    await post(worker, { type: "signed_in", account: FIRST });
    expect(cache.paths()).toEqual([REMEMBERED]);
  });
});
