import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, Fragment, StrictMode, type ActivityProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClockIcon, ErrorIcon } from "@/components/icons";
import { BUSY_HEADING } from "@/lib/auth/busy-words";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import type { ItemDetail } from "@/lib/items/detail";
import { shareSlowDownView } from "@/lib/limits/slow-down";
import { type FakeCache, ORIGIN } from "@/lib/share/fake-caches";
import { FIRST, keepRecord, keepShare, remember, SECOND, shareId } from "@/lib/share/fake-kept";
import { isLook, loadWorker, run, share, type Worker } from "@/lib/share/fake-worker";
import { ENDED_WHY, FULL_TEXT, keptSaid } from "@/lib/share/kept-words";
import type { ShareNews } from "@/lib/share/messages";
import { END_CAUSES, finishShare, metaKey, recordKey, SHARE_CACHE } from "@/lib/share/store";

import { ShareWorker } from "../../share-worker";
import { NEWS_WAIT_MS, ShareScreen } from "./share-screen";

// The share page and a share that this phone keeps to be saved later
// (USE-404, decision 201; docs/DESIGN.md, "Shares saved later"): handing it to
// the share worker while the phone is offline, following it from then on, and
// saying what became of one that was handled before the page was opened. The
// worker is the one `pnpm build` makes (src/lib/share/fake-worker.ts), and
// both share one made-up store. The page's other states are in
// share-screen.page.test.ts, and what the worker does alone in
// src/lib/share/sw-kept.test.ts.

const NOW = Date.parse("2026-12-30T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
const TAG = "tuckaway-shares";
/** What the browser is asked to start the worker for (src/lib/share/worker/keep.ts). */
const TAGS = [TAG, "tuckaway-shares-end"];

let worker: Worker;
let cache: FakeCache;
/** What the page itself asked the server for. The worker's own requests are in `worker.fetch`. */
let asked: string[];
let server: (path: string, init: RequestInit) => Response | Promise<Response>;

const settle = (ms = 20) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function until(check: () => unknown) {
  for (let waited = 0; waited < 3000 && !check(); waited += 25) await settle(25);
  expect(check(), document.body.textContent ?? "").toBeTruthy();
}

const lost = () => Promise.reject(new TypeError("Failed to fetch"));
/** One of Tuckaway's own answers, which says `saved` or names an error (src/lib/share/save.ts). */
const reply = (status: number, body: object = {}, headers: Record<string, string> = {}) => () => Response.json({ ...(status < 400 ? { status: "saved" } : { error: "made-up" }), ...body }, { status, headers });

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW });
  worker = loadWorker();
  cache = await worker.storage.open(SHARE_CACHE);
  await remember(cache, FIRST);
  vi.stubGlobal("caches", worker.storage.asCacheStorage());
  asked = [];
  server = reply(201, { skipAi: false });
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    asked.push(`${init.method} ${path}`);
    return server(path, init);
  });
  useWorker();
  installedWindow();
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "serviceWorker");
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The page's way to the worker and back, for a page at the address of share `address`. */
function useWorker() {
  const serviceWorker = new EventTarget();
  const source = () => ({ type: "window", frameType: "top-level", url: `${ORIGIN}/share?id=${address}` });
  const active = { postMessage: (data: unknown, ports: MessagePort[]) => void run(worker, "message", { data: structuredClone(data), source: source(), ports }) };
  Object.assign(serviceWorker, { getRegistration: async () => ({ active }), register: async () => ({ active, update: async () => {} }) });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
  const { told } = worker;
  told.push = (...news) => {
    for (const data of news) serviceWorker.dispatchEvent(new MessageEvent("message", { data }));
    return Array.prototype.push.apply(told, news);
  };
}
let address: string;
/** The worker tells the open page something, whatever it did. */
const tell = (id: string, state: ShareNews["state"], more: object = {}) => act(async () => void worker.told.push({ type: "tuckaway-share", id, state, ...more }));

/** The installed app's window, just after Android's share sheet, unless `redirectCount` says that a page opened it. */
function installedWindow(redirectCount = 1) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ANDROID);
  vi.spyOn(navigator, "maxTouchPoints", "get").mockReturnValue(5);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(display-mode: standalone)", media: query, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(window.performance, "getEntriesByType").mockImplementation((type: string) => (type === "navigation" ? [{ type: "navigate", redirectCount, name: `${location.origin}/share?id=${address}` }] : []) as unknown as PerformanceEntryList);
}

function connection(onLine: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(onLine);
  worker.phone.onLine = onLine;
  if (!onLine) worker.fetch.mockImplementation(lost);
}

const page = (mode: "visible" | "hidden" = "visible") => createElement(Activity, { mode } as ActivityProps, createElement(ShareScreen, { owner: FIRST, shareId: address, missed: false, skipAiByDefault: false }));

/** Opens the page of a share. */
async function open(id: string) {
  address = id;
  const view = render(page());
  await settle();
  return view;
}

const heading = () => screen.queryByRole("heading", { level: 1 })?.textContent ?? null;
const line = () => document.querySelector("[data-fade-in]");
const paragraph = () => line()?.nextElementSibling?.nextElementSibling?.textContent;
const said = () => document.querySelector("p[role=status]")?.textContent;
const alerted = () => document.querySelector("div[role=alert]")?.textContent;
const buttons = () => screen.queryAllByRole("button").map((button) => button.textContent);
const links = () => screen.queryAllByRole("link").map((link) => link.textContent);
const block = () => screen.queryByRole("region", { name: "What was shared" })?.textContent;
const recordOf = async (id: string) => (await cache.match(recordKey(id)))?.json();
const kept = async (id: string) => typeof (await (await cache.match(metaKey(id)))?.json())?.waitingSince === "number";
/** The shares the worker sent to be saved, in order. */
const sentByWorker = () => worker.fetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([, init]) => (JSON.parse(init.body) as { id: string }).id);
const online = () => act(async () => void (await run(worker, "sync", { tag: TAG }).catch(() => {})));
/** What the server answers the worker's saves with. The connection works by then: the look before them is answered. */
const savesGet = (answer: () => Response | Promise<Response>) => worker.fetch.mockImplementation(async (_path, init) => (isLook(init) ? new Response(null) : answer()));

const OFFLINE = { heading: "Your phone is offline", paragraph: "It will be saved by itself when you're back online, even if you close Tuckaway. If that fails, opening Tuckaway tries again." };
const LATER = { heading: "Tuckaway couldn't save it just now", paragraph: "It will be saved by itself later, even if you close Tuckaway. If that fails, opening Tuckaway tries again." };
const WASNT = "This wasn't saved";

/** A note that Android's share sheet sent a moment ago. */
const shareNote = async () => (await share(worker, { text: "a made-up note" })).id;

/** What the server knows of a saved item. */
const itemOf = (id: string, change: Partial<ItemDetail> = {}): ItemDetail => ({
  id,
  kind: "note",
  status: "pending",
  readFailure: null,
  createdAt: "2026-12-30T10:00:00.000000Z",
  skipAi: false,
  title: null,
  sharedTitle: null,
  titleChanged: false,
  tagsChanged: false,
  url: null,
  finalUrl: null,
  note: "a made-up note",
  summary: null,
  tags: [],
  text: null,
  tokenLabel: null,
  image: null,
  unreadable: false,
  ...change,
});
const readsBack = (id: string, change?: Partial<ItemDetail>) => (server = () => Response.json({ owner: FIRST, item: itemOf(id, change) }));

function expectKept(words: { heading: string; paragraph: string }) {
  expect({ status: line()?.textContent, heading: heading(), paragraph: paragraph() }).toEqual({ status: "Kept on this phone", ...words });
  // Nothing to press: it is saved by itself.
  expect([buttons(), links()]).toEqual([[], []]);
  expect(alerted()).toBe("");
  expect(said()).toBe(`Kept on this phone. ${words.heading}. ${words.paragraph}`);
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
}

describe("a share that Tuckaway saves without asking, while the phone is offline", () => {
  it("is kept on the phone at once, says so in the approved words, and sends nothing", async () => {
    connection(false);
    const id = await shareNote();
    await open(id);
    await until(() => heading() === OFFLINE.heading);
    expectKept(OFFLINE);
    expect(said()).toBe(keptSaid("offline"));
    expect(block()).toContain("a made-up note");
    expect(await kept(id)).toBe(true);
    expect(worker.synced).toEqual(TAGS);
    expect(asked).toEqual([]);
  });

  it("has the clock in its status line, in the line and the box of every other state", async () => {
    connection(false);
    await open(await shareNote());
    await until(() => heading() === OFFLINE.heading);
    const icon = document.createElement("div");
    icon.innerHTML = renderToStaticMarkup(createElement(ClockIcon));
    expect(line()?.querySelector("svg")?.innerHTML).toBe(icon.firstElementChild?.innerHTML);
    expect(line()?.querySelector("svg")?.getAttribute("width")).toBe("20");
    expect(line()?.children[0].getAttribute("aria-hidden")).toBe("true");
    const layout = [...line()!.classList].filter((name) => !name.startsWith("text-pending"));
    expect(line()!.classList.contains("text-pending")).toBe(true);
    const box = line()!.children[0].className;
    // Against the state it had before this change.
    cleanup();
    connection(true);
    installedWindow(0);
    await open(await shareNote());
    await until(() => heading() === "Save this to Tuckaway?");
    expect([...line()!.classList].filter((name) => name !== "text-foreground")).toEqual(layout);
    expect(line()!.children[0].className).toBe(box);
  });

  it("is kept too when the connection goes while it is on its way, and its id makes the two saves one item", async () => {
    connection(true);
    const id = await shareNote();
    server = () => {
      connection(false);
      return lost();
    };
    await open(id);
    await until(() => heading() === OFFLINE.heading);
    expectKept(OFFLINE);
    expect(await kept(id)).toBe(true);
    connection(true);
    worker.fetch.mockImplementation(reply(200, { skipAi: false }));
    readsBack(id);
    await online();
    await until(() => heading() === "Saved to Tuckaway");
    expect(sentByWorker()).toEqual([id]);
  });

  it("isn't kept once ten are, says why, and Try again keeps it when there is room", async () => {
    connection(false);
    for (let n = 1; n <= 10; n += 1) await keepShare(cache, n, FIRST, NOW);
    const id = await shareNote();
    await open(id);
    await until(() => heading() === WASNT);
    expect([line()?.textContent, paragraph(), alerted()]).toEqual(["Not saved", FULL_TEXT, `${WASNT}. ${FULL_TEXT}`]);
    expect(buttons()).toEqual(["Try again"]);
    expect(await kept(id)).toBe(false);
    await cache.delete(metaKey(shareId(1)));
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Try again" }));
    await until(() => heading() === OFFLINE.heading);
    expectKept(OFFLINE);
    expect(await kept(id)).toBe(true);
  });

  it("says why it isn't kept also when the connection goes while it is on its way, and ten are", async () => {
    connection(true);
    for (let n = 1; n <= 10; n += 1) await keepShare(cache, n, FIRST, NOW);
    const id = await shareNote();
    server = () => {
      connection(false);
      return lost();
    };
    await open(id);
    await until(() => heading() === WASNT);
    expect([line()?.textContent, paragraph(), alerted()]).toEqual(["Not saved", FULL_TEXT, `${WASNT}. ${FULL_TEXT}`]);
    expect(buttons()).toEqual(["Try again"]);
    expect(await kept(id)).toBe(false);
  });

  const TODAY = ["Not saved", WASNT, "Your phone is offline. Connect to the internet, then tap Try again."];
  const isTodays = () => expect([line()?.textContent, heading(), paragraph()]).toEqual(TODAY);

  it("isn't kept if Tuckaway asked about it: another website may have sent it", async () => {
    installedWindow(0);
    connection(false);
    const id = await shareNote();
    await open(id);
    await until(() => heading() === "Save this to Tuckaway?");
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Save" }));
    await until(() => heading() === WASNT);
    isTodays();
    expect(await kept(id)).toBe(false);
    expect(worker.synced).toEqual([]);
  });

  it("isn't kept if Tuckaway asks about it only now, after it couldn't be saved without asking", async () => {
    connection(true);
    server = reply(500);
    const id = await shareNote();
    await open(id);
    await until(() => heading() === WASNT);
    // As after a reload: any later look at a share asks first.
    cleanup();
    await open(id);
    await until(() => heading() === "Save this to Tuckaway?");
    connection(false);
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Save" }));
    await until(() => heading() === WASNT);
    isTodays();
    expect(await kept(id)).toBe(false);
    expect(worker.synced).toEqual([]);
  });

  it.each<[string, () => Promise<string>]>([
    ["a picture", async () => (await share(worker, { file: new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" }) })).id],
    [
      "one in a browser that saves nothing by itself",
      async () => {
        worker.register.mockRejectedValue(new Error("made up"));
        return shareNote();
      },
    ],
    [
      "one that arrived while no account was known",
      async () => {
        await cache.delete("/share/state/account");
        return shareNote();
      },
    ],
  ])("isn't kept if it is %s: the page is as it always was", async (_what, arrive) => {
    connection(false);
    const id = await arrive();
    await open(id);
    await until(() => heading() === WASNT);
    isTodays();
    expect(buttons()).toEqual(["Try again"]);
    expect(await kept(id)).toBe(false);
  });

  it("isn't said to be kept when the worker gives no answer", async () => {
    connection(false);
    const id = await shareNote();
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: Object.assign(new EventTarget(), { getRegistration: async () => ({ active: { postMessage: () => {} } }) }) });
    await open(id);
    await settle(2100);
    await until(() => heading() === WASNT);
    isTodays();
  });

  it("isn't kept while the phone has a connection and only Tuckaway fails", async () => {
    connection(true);
    server = reply(500);
    const id = await shareNote();
    await open(id);
    await until(() => heading() === WASNT);
    expect(paragraph()).toBe("Something went wrong on our side. Try again.");
    server = lost;
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Try again" }));
    await until(() => paragraph() === "Tuckaway couldn't be reached. Check your connection and try again.");
    expect(await kept(id)).toBe(false);
  });

  // The hosting while it turns requests away, or a network's filter: Tuckaway never saw the share.
  it.each<[string, () => Response]>([
    ["a 403 with a page", () => new Response("<!doctype html><title>Made up</title>", { status: 403, headers: { "content-type": "text/html" } })],
    ["a 403 whose error is no text", () => Response.json({ error: { code: "403" } }, { status: 403 })],
    ["an empty 400", () => new Response(null, { status: 400 })],
    ["a 401 without an error", () => Response.json({}, { status: 401 })],
    ["a 409 without one", () => Response.json({}, { status: 409 })],
    ["a 429 without one", () => Response.json({}, { status: 429 })],
    ["a 200 with a page", () => new Response("<!doctype html><title>Made up</title>", { headers: { "content-type": "text/html" } })],
    ["a 200 that doesn't say saved", () => Response.json({})],
  ])("says that Tuckaway couldn't be reached when something else answers its save, and still has the share for Try again: %s", async (_what, answer) => {
    connection(true);
    server = answer;
    const id = await shareNote();
    await open(id);
    await until(() => heading() === WASNT);
    expect([line()?.textContent, paragraph()]).toEqual(["Not saved", "Tuckaway couldn't be reached. Check your connection and try again."]);
    expect(buttons()).toEqual(["Try again"]);
    expect(await cache.match(metaKey(id))).toBeDefined();
    expect(asked).toEqual(["POST /api/capture"]);
    server = reply(201, { skipAi: false });
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Try again" }));
    await until(() => heading() === "Saved to Tuckaway");
    expect(asked).toEqual(["POST /api/capture", "POST /api/capture"]);
  });
});

describe("a kept share whose page is still open", () => {
  let id: string;
  beforeEach(async () => {
    connection(false);
    id = await shareNote();
    await open(id);
    await until(() => heading() === OFFLINE.heading);
    connection(true);
  });

  it("goes from kept to saving to saved as the worker saves it, with the item's own row and nothing sent by the page", async () => {
    let answer = () => {};
    savesGet(() => new Promise((resolve) => (answer = () => resolve(reply(201, { skipAi: false })()))));
    readsBack(id, { note: "a made-up note, as the server has it" });
    const saving = run(worker, "sync", { tag: TAG });
    await until(() => heading() === "Saving to Tuckaway");
    expect([line()?.textContent, said()]).toEqual(["Saving…", "Saving…"]);
    expect(block()).toContain("a made-up note");
    answer();
    await act(async () => saving);
    await until(() => heading() === "Saved to Tuckaway");
    expect([line()?.textContent, said()]).toEqual(["Saved", "Saved."]);
    expect(document.querySelector("ul li")?.textContent).toContain("a made-up note, as the server has it");
    expect(document.body.textContent).toContain("It will be sent to an AI provider");
    expect(links()).toContain("Go to your items");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(asked).toEqual([`GET /api/items/${id}`]);
  });

  it("says Saved also when the item's row can't be read back, and nothing about the AI provider, which it can't know then", async () => {
    worker.fetch.mockImplementation(reply(201, { skipAi: true }));
    server = lost;
    await online();
    await until(() => heading() === "Saved to Tuckaway");
    expect(document.querySelector("ul li")).toBeNull();
    expect(document.body.textContent).not.toMatch(/AI provider|analyzed/);
    expect(links()).toContain("Go to your items");
  });

  it("says that there is nothing to save when the item was deleted since", async () => {
    worker.fetch.mockImplementation(reply(201));
    server = reply(404, { error: "not_found" });
    await online();
    await until(() => heading() === "Nothing to save");
  });

  it.each<[string, () => Response | Promise<Response>, { heading: string; paragraph: string }]>([
    ["Tuckaway fails", reply(500), LATER],
    ["there is no answer", lost, LATER],
    ["Tuckaway is busy", () => sessionBusyResponse(), { ...LATER, heading: BUSY_HEADING }],
  ])("is kept as before when %s, and says why it waits", async (_what, answer, words) => {
    savesGet(answer);
    await online();
    await until(() => heading() === words.heading);
    expectKept(words);
    // And saved at a later try.
    worker.fetch.mockImplementation(reply(201));
    readsBack(id);
    await online();
    await until(() => heading() === "Saved to Tuckaway");
  });

  it.each<[string, () => Response, string, string]>([
    ["today's saves are used up", reply(429, { error: "daily_limit", limit: 50, resetsAt: "2026-12-31T00:00:00.000Z" }), "Today's saving limit is reached", "50"],
    ["the library is full", reply(429, { error: "item_limit", limit: 500 }), "Your library is full", "500"],
  ])("ends with the limit's own words and numbers when %s", async (_what, answer, words, number) => {
    worker.fetch.mockImplementation(async () => answer());
    await online();
    await until(() => heading() === words);
    expect(paragraph()).toContain(number);
    expect(alerted()).toBe(`${words}. ${paragraph()}`);
    expect(buttons()).toEqual([]);
    // The page has said it: home doesn't.
    expect(await recordOf(id)).toMatchObject({ state: "ended", dismissed: true });
  });

  it("ends with today's words when the day's requests are used up", async () => {
    worker.fetch.mockImplementation(reply(429, { error: "slow_down" }, { "retry-after": "50400" }));
    await online();
    await until(() => heading() === WASNT);
    expect(paragraph()).toBe(shareSlowDownView({ retryAfter: 50_400, resetsAt: "2026-12-31T00:00:00.000Z", forTheDay: true, at: NOW }).paragraph);
    expect(paragraph()).not.toBe(ENDED_WHY.daily_limit);
    expect(await recordOf(id)).toMatchObject({ cause: "daily_limit", dismissed: true });
  });

  it("ends with why it was refused, and says so once more to a screen reader", async () => {
    worker.fetch.mockImplementation(reply(400));
    await online();
    await until(() => heading() === WASNT);
    expect([line()?.textContent, paragraph(), alerted()]).toEqual(["Not saved", ENDED_WHY.refused, `${WASNT}. ${ENDED_WHY.refused}`]);
    const icon = document.createElement("div");
    icon.innerHTML = renderToStaticMarkup(createElement(ErrorIcon));
    expect(line()?.querySelector("svg")?.innerHTML).toBe(icon.firstElementChild?.innerHTML);
    expect(line()?.classList.contains("text-danger")).toBe(true);
    expect(links()).toEqual(["Go to your items"]);
    expect(await recordOf(id)).toMatchObject({ dismissed: true });
  });

  it("is not changed by news of another share", async () => {
    for (const state of ["sending", "saved", "ended", "waiting"] as const) {
      await tell(shareId(1), state);
      await settle();
      expectKept(OFFLINE);
    }
  });

  it("reads the phone when nothing is heard while it says Saving…: the browser may have stopped the worker", async () => {
    await tell(id, "sending");
    expect(heading()).toBe("Saving to Tuckaway");
    // Another share's news says that the worker is at work.
    await settle(NEWS_WAIT_MS - 1000);
    await tell(shareId(1), "sending");
    await settle(NEWS_WAIT_MS - 1000);
    expect(heading()).toBe("Saving to Tuckaway");
    await settle(2000);
    expectKept(LATER);
  });

  it("says that there is nothing to save, and not Saving… for good, when the phone's store can't be read by then", async () => {
    await tell(id, "sending");
    expect(heading()).toBe("Saving to Tuckaway");
    vi.spyOn(worker.storage, "open").mockRejectedValue(new DOMException("The store could not be opened.", "UnknownError"));
    await settle(NEWS_WAIT_MS + 1000);
    expect(heading()).toBe("Nothing to save");
    expect(paragraph()).toBe("This share has expired or was already handled. If you still want it, share it again from the other app.");
    expect(asked).toEqual([]);
  });

  it("shows what became of it when the page was left and is shown again", async () => {
    cleanup();
    connection(false);
    const second = await shareNote();
    const view = await open(second);
    await until(() => heading() === OFFLINE.heading);
    await act(async () => view.rerender(page("hidden")));
    connection(true);
    worker.fetch.mockImplementation(reply(201));
    readsBack(second);
    await online();
    expect(asked).toEqual([]);
    await act(async () => view.rerender(page("visible")));
    await until(() => heading() === "Saved to Tuckaway");
  });

  it("shows what became of it when the browser itself brings the page back, with its whole document", async () => {
    cleanup();
    connection(false);
    const second = await shareNote();
    await open(second);
    await until(() => heading() === OFFLINE.heading);
    // Saved while the document was put away: no word of it reached this page.
    connection(true);
    await finishShare(cache as unknown as Cache, second, { state: "saved", cause: null }, NOW);
    readsBack(second);
    const shown = (persisted: boolean) => act(async () => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted })));
    await shown(false);
    await settle(50);
    expect(heading()).toBe(OFFLINE.heading);
    await shown(true);
    await until(() => heading() === "Saved to Tuckaway");
    // Nothing is left to hear: brought back once more, it asks nothing.
    asked.length = 0;
    await shown(true);
    await settle(50);
    expect(asked).toEqual([]);
  });
});

describe("the page of a share that was handled before", () => {
  it("has the worker save one that waits, and never sends it itself", async () => {
    await keepShare(cache, 1, FIRST, NOW - 1000);
    worker.fetch.mockImplementation(reply(201));
    readsBack(shareId(1));
    await open(shareId(1));
    await until(() => heading() === "Saved to Tuckaway");
    expect(worker.fetch).toHaveBeenCalledTimes(1);
    expect(asked).toEqual([`GET /api/items/${shareId(1)}`]);
    expect(worker.synced).toEqual(TAGS);
  });

  it("shows what was shared while the worker saves it", async () => {
    connection(true);
    await keepShare(cache, 1, FIRST, NOW - 1000);
    worker.fetch.mockImplementation(() => new Promise(() => {}));
    await open(shareId(1));
    await until(() => heading() === "Saving to Tuckaway");
    expect(block()).toBeTruthy();
    expect(buttons()).toEqual([]);
  });

  it("says that it is kept when no worker takes it on", async () => {
    await keepShare(cache, 1, FIRST, NOW - 1000);
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: Object.assign(new EventTarget(), { getRegistration: async () => undefined }) });
    await open(shareId(1));
    await until(() => heading() === LATER.heading);
    expectKept(LATER);
    expect(asked).toEqual([]);
  });

  it("says that one was saved, with its row", async () => {
    await keepRecord(cache, 1, FIRST, NOW, { state: "saved", cause: null });
    readsBack(shareId(1), { kind: "link", url: "https://example.com/a", note: null });
    await open(shareId(1));
    await until(() => heading() === "Saved to Tuckaway");
    expect(document.querySelector("ul li")?.textContent).toContain("example.com/a");
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it.each(END_CAUSES.filter((cause) => cause !== "deleted"))("says why one wasn't saved, and home then says it no more: %s", async (cause) => {
    await keepRecord(cache, 1, FIRST, NOW, { cause });
    await open(shareId(1));
    await until(() => heading() === WASNT);
    expect([line()?.textContent, paragraph()]).toEqual(["Not saved", ENDED_WHY[cause]]);
    expect([buttons(), links(), block()]).toEqual([[], ["Go to your items"], undefined]);
    await settle();
    expect(await recordOf(shareId(1))).toMatchObject({ dismissed: true });
    expect(asked).toEqual([]);
  });

  it("finds out that one has waited its 24 hours, and says so", async () => {
    await keepShare(cache, 1, FIRST, NOW - DAY);
    address = shareId(1);
    // As on every page: the worker is asked for what waits, and ends it.
    render(createElement(Fragment, null, page(), createElement(ShareWorker)));
    await until(() => heading() === WASNT);
    expect(paragraph()).toBe(ENDED_WHY.expired);
    await settle();
    expect(await kept(shareId(1))).toBe(false);
    expect(await recordOf(shareId(1))).toMatchObject({ cause: "expired", dismissed: true });
    expect(heading()).toBe(WASNT);
    expect(sentByWorker()).toEqual([]);
  });

  it.each<[string, () => Promise<void>]>([
    ["was saved, and its item is deleted since", () => keepRecord(cache, 1, FIRST, NOW, { cause: "deleted" })],
    ["is another account's", () => keepRecord(cache, 1, SECOND, NOW)],
    ["waits for another account", () => keepShare(cache, 1, SECOND, NOW)],
    ["is gone", async () => {}],
  ])("knows nothing of one that %s", async (_what, leave) => {
    await leave();
    const before = cache.paths();
    await open(shareId(1));
    await until(() => heading() === "Nothing to save");
    expect(paragraph()).toBe("This share has expired or was already handled. If you still want it, share it again from the other app.");
    expect(document.body.textContent).not.toContain("never to be shown");
    expect(worker.fetch).not.toHaveBeenCalled();
    expect(cache.paths()).toEqual(before);
  });

  it("does all of it once where React runs every effect twice", async () => {
    await keepShare(cache, 1, FIRST, NOW - 1000);
    worker.fetch.mockImplementation(reply(201));
    readsBack(shareId(1));
    address = shareId(1);
    render(createElement(StrictMode, null, page()));
    await until(() => heading() === "Saved to Tuckaway");
    expect(worker.fetch).toHaveBeenCalledTimes(1);
  });
});
