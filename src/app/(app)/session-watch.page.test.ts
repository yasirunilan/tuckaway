import { act, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkSessionNow, SessionWatch } from "./session-watch";

// The watch that every signed-in page has from the layout (USE-333): when it
// asks about its session, what a tab that has never been on the screen shows
// meanwhile, and what the page does with the answer (USE-389). What an answer
// means, and one check at a time, are tested in
// src/lib/auth/session-watch.test.ts; two real tabs in
// tests/built/open-tabs.test.ts.

const steps = vi.hoisted((): string[] => []);
const kept = vi.hoisted(() => ({ emptied: (): void => {} }));
vi.mock("@/lib/share/sign-out", () => ({
  emptyKept: (account: string) => {
    steps.push(`empty ${account}`);
    return new Promise<void>((resolve) => (kept.emptied = resolve));
  },
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

type Seen = "visible" | "hidden";
const tab = { now: "visible" as Seen, earlier: [] as Seen[], load: "navigate" };
const channels: FakeChannel[] = [];
/** The checks sent and not answered yet, oldest first: whom each asks about, and its answer. */
const asked: { account: string | null; answer: (reply: Response | Error) => void }[] = [];

class FakeChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  sent: unknown[] = [];
  closed = false;
  constructor(readonly name: string) {
    channels.push(this);
  }
  postMessage(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

beforeEach(() => {
  steps.length = 0;
  asked.length = 0;
  channels.length = 0;
  Object.assign(tab, { now: "visible", earlier: ["visible"], load: "navigate" });
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  vi.stubGlobal("fetch", (input: string, init: { headers: Record<string, string> }) => {
    expect(input).toBe("/api/session");
    return new Promise<Response>((resolve, reject) => {
      const answer = (reply: Response | Error) => (reply instanceof Error ? reject(reply) : resolve(reply));
      asked.push({ account: new Headers(init.headers).get("x-tuckaway-account"), answer });
    });
  });
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => tab.now);
  vi.spyOn(performance, "getEntriesByType").mockImplementation((type) => {
    if (type === "navigation") return [{ type: tab.load }] as unknown as PerformanceEntryList;
    return type === "visibility-state" ? (tab.earlier.map((name) => ({ name })) as unknown as PerformanceEntryList) : [];
  });
  vi.spyOn(window.location, "reload").mockImplementation(() => void steps.push("reload"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const watch = (account: Promise<string | null>) => createElement(SessionWatch, { account });
const blank = () => document.documentElement.hasAttribute("data-session-unchecked");
const settle = () => act(async () => {});

/** The page, drawn for `account`, in a tab that is or was behind when it says so. */
async function open(account: string | null = OWNER, how: Partial<typeof tab> = {}) {
  Object.assign(tab, how);
  const view = render(watch(Promise.resolve(account)));
  await settle();
  return view;
}
const neverSeen = (how: Partial<typeof tab> = {}) => open(OWNER, { now: "hidden", earlier: ["hidden"], ...how });

async function hear(data: unknown = "session-changed") {
  await act(async () => channels.at(-1)!.onmessage!({ data }));
}
async function answer(status: number, headers: Record<string, string> = {}) {
  await act(async () => asked.shift()!.answer(new Response(null, { status, headers })));
}
async function show() {
  tab.now = "visible";
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
}
async function leave() {
  tab.now = "hidden";
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
}
async function sleep() {
  await act(async () => void document.dispatchEvent(new Event("freeze")));
}

describe("an open page whose session is over", () => {
  it.each(["1", "stopped"])("empties what this phone keeps for its account, then loads again, when the proxy says it was ended (%s)", async (value) => {
    await open();
    await act(async () => checkSessionNow());
    await answer(401, { "x-tuckaway-session-ended": value });
    expect(steps).toEqual([`empty ${OWNER}`]);
    await act(async () => kept.emptied());
    expect(steps).toEqual([`empty ${OWNER}`, "reload"]);
  });

  it.each([
    ["it only ran out", 401],
    ["another account is signed in", 409],
  ])("loads again at once, and empties nothing, when %s", async (_what, status) => {
    await open();
    await act(async () => checkSessionNow());
    await answer(status);
    expect(steps).toEqual(["reload"]);
  });

  it.each([
    ["the session is the same", 204],
    ["Tuckaway is busy", 503],
    ["the server fails", 500],
  ])("does nothing when %s", async (_what, status) => {
    await open();
    await act(async () => checkSessionNow());
    await answer(status);
    expect(steps).toEqual([]);
  });

  it("does nothing without a connection", async () => {
    await open();
    await act(async () => checkSessionNow());
    await act(async () => asked.shift()!.answer(new TypeError("Failed to fetch")));
    expect(steps).toEqual([]);
  });
});

describe("when it asks", () => {
  it("asks about the account the page was drawn for, when another tab says the session changed", async () => {
    await open();
    expect(asked).toEqual([]);
    await hear();
    expect(asked.map(({ account }) => account)).toEqual([OWNER]);
    expect(channels.map(({ name }) => name)).toEqual(["tuckaway-session"]);
  });

  it("asks nothing for any other message", async () => {
    await open();
    for (const data of ["session", null, { type: "session-changed" }]) await hear(data);
    expect(asked).toEqual([]);
  });

  it("asks when the tab comes back to the front, and not when it is left", async () => {
    await open();
    await leave();
    expect(asked).toEqual([]);
    await show();
    expect(asked).toHaveLength(1);
  });

  it("asks when the browser brings the page back as it was left, and not on an ordinary load", async () => {
    await open();
    const shown = (persisted: boolean) => act(async () => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted })));
    await shown(false);
    expect(asked).toEqual([]);
    await shown(true);
    expect(asked).toHaveLength(1);
  });

  it.each([
    ["is behind", "hidden", ["hidden"], 1],
    ["is behind, in a browser that keeps no record of it", "hidden", [], 1],
    ["was opened behind and is on the screen by now", "visible", ["hidden", "visible"], 1],
    ["was on the screen, was left, and is back", "visible", ["visible", "hidden", "visible"], 1],
    ["has been on the screen all along", "visible", ["visible"], 0],
    ["is on the screen, in a browser that keeps no record of it", "visible", [], 0],
  ] as [string, Seen, Seen[], number][])("as it starts, in a tab that %s", async (_what, now, earlier, times) => {
    await open(OWNER, { now, earlier });
    expect(asked).toHaveLength(times);
  });

  it("listens in a tab that is behind: the answer to a signal loads it again there", async () => {
    await neverSeen();
    await answer(204);
    await hear();
    await answer(409);
    expect(steps).toEqual(["reload"]);
    expect(tab.now).toBe("hidden");
  });

  it("waits for the server to say whose page it is", async () => {
    let say: (account: string) => void = () => {};
    Object.assign(tab, { now: "hidden", earlier: ["hidden"] });
    render(watch(new Promise((resolve) => (say = resolve))));
    await settle();
    expect([channels.length, asked.length, blank()]).toEqual([0, 0, false]);
    await act(async () => say(OWNER));
    expect([channels.length, asked.length, blank()]).toEqual([1, 1, true]);
  });

  // React's own promise for a value from the server: its `then` gives nothing back.
  it("takes the server's promise as React hands it over", async () => {
    render(watch({ then: (resolve: (account: string) => void) => void resolve(OWNER) } as unknown as Promise<string | null>));
    await settle();
    expect(channels).toHaveLength(1);
  });

  it("does nothing on a page drawn for no one", async () => {
    await open(null, { now: "hidden", earlier: ["hidden"] });
    await show();
    await act(async () => checkSessionNow());
    expect([channels.length, asked.length, blank()]).toEqual([0, 0, false]);
  });
});

describe("what it tells the other tabs", () => {
  it("says once, as the page loads, only that the session changed", async () => {
    const view = await open();
    expect(channels.map(({ sent }) => sent)).toEqual([["session-changed"]]);
    for (const account of [OWNER, null, OWNER]) {
      view.rerender(watch(Promise.resolve(account)));
      await settle();
    }
    expect(channels.map(({ sent }) => sent)).toEqual([["session-changed"]]);
  });

  it("says nothing in a tab that loads again while it is behind, so tabs that move on don't have each other ask", async () => {
    await neverSeen({ load: "reload" });
    expect(channels.map(({ sent }) => sent)).toEqual([[]]);
  });

  // The app-code step loads itself again when its answer was lost, and home follows.
  it("says it on a reload in front, and in a tab opened behind", async () => {
    await open(OWNER, { load: "reload" });
    await neverSeen({ load: "navigate" });
    expect(channels.map(({ sent }) => sent)).toEqual([["session-changed"], ["session-changed"]]);
  });

  // Signing in can end on any of them.
  it.each(["/import", "/export", "/share"])("says it from %s too", async (path) => {
    window.history.replaceState(null, "", path);
    await open();
    expect(channels.map(({ sent }) => sent)).toEqual([["session-changed"]]);
  });
});

describe("the layout drawn again, and gone", () => {
  it("goes on with the same watch for the same account, and for none", async () => {
    const view = await open();
    for (const account of [OWNER, null]) {
      view.rerender(watch(Promise.resolve(account)));
      await settle();
    }
    expect(channels.map(({ closed }) => closed)).toEqual([false]);
    await hear();
    expect(asked.map(({ account }) => account)).toEqual([OWNER]);
  });

  it("watches for another account instead of the first", async () => {
    const view = await open();
    view.rerender(watch(Promise.resolve(OTHER)));
    await settle();
    expect(channels.map(({ closed }) => closed)).toEqual([true, false]);
    await act(async () => checkSessionNow());
    await show();
    expect(asked.map(({ account }) => account)).toEqual([OTHER]);
  });

  it("goes by the newest drawing, whichever answer comes first", async () => {
    let late: (account: string) => void = () => {};
    const view = render(watch(new Promise((resolve) => (late = resolve))));
    view.rerender(watch(Promise.resolve(OTHER)));
    await settle();
    await act(async () => late(OWNER));
    await hear();
    expect(asked.map(({ account }) => account)).toEqual([OTHER]);
  });

  it("stops with the layout, with an answer on its way or not", async () => {
    const view = await neverSeen();
    view.unmount();
    expect([channels[0].closed, blank()]).toEqual([true, false]);
    await answer(409);
    await sleep();
    await show();
    checkSessionNow();
    expect([steps, asked, blank()]).toEqual([[], [], false]);
  });
});

describe("a tab that has never been on the screen", () => {
  it.each([
    ["the session is the same", 204],
    ["there is no usable answer", 503],
  ])("draws nothing of its page while it asks, and all of it once %s", async (_what, status) => {
    await neverSeen();
    expect(blank()).toBe(true);
    await answer(status);
    expect(blank()).toBe(false);
    // The same for a signal.
    await hear();
    expect(blank()).toBe(true);
    await answer(status);
    expect(blank()).toBe(false);
    expect(steps).toEqual([]);
  });

  it("draws all of it when the check fails, as with no connection", async () => {
    await neverSeen();
    await act(async () => asked.shift()!.answer(new TypeError("Failed to fetch")));
    expect([steps, blank()]).toEqual([[], false]);
  });

  it.each([409, 401])("draws nothing until the page that loads instead (%i)", async (status) => {
    await neverSeen();
    await answer(status);
    expect([steps, blank()]).toEqual([["reload"], true]);
  });

  it("draws nothing while what the phone keeps is emptied either", async () => {
    await neverSeen();
    await answer(401, { "x-tuckaway-session-ended": "1" });
    expect([steps, blank()]).toEqual([[`empty ${OWNER}`], true]);
    await act(async () => kept.emptied());
    expect([steps, blank()]).toEqual([[`empty ${OWNER}`, "reload"], true]);
  });

  it("stays blank when it is shown before the answer, and asks once more", async () => {
    await neverSeen();
    await show();
    expect(blank()).toBe(true);
    // From before the tab was shown, so it doesn't count yet.
    await answer(204);
    expect([asked.length, blank()]).toEqual([1, true]);
    await answer(204);
    expect(blank()).toBe(false);
  });

  it("shows its page at once when nothing changed before it was shown", async () => {
    await neverSeen();
    await answer(204);
    await show();
    expect([asked.length, blank()]).toEqual([1, false]);
    // It has been seen now: later changes find it as any other tab.
    await answer(204);
    await leave();
    await hear();
    await sleep();
    expect(blank()).toBe(false);
  });

  it("is blank once the browser puts it to sleep, and until it is awake and has its answer", async () => {
    await neverSeen();
    await answer(204);
    await sleep();
    expect([asked.length, blank()]).toEqual([0, true]);
    await show();
    expect([asked.length, blank()]).toEqual([1, true]);
    await answer(204);
    expect(blank()).toBe(false);
  });

  it("doesn't trust an answer that was on its way when it fell asleep", async () => {
    await neverSeen();
    await sleep();
    await answer(204);
    expect([asked.length, blank()]).toEqual([1, true]);
    await answer(409);
    expect([steps, blank()]).toEqual([["reload"], true]);
  });
});

describe("a tab that has been on the screen", () => {
  it.each([
    ["and is on it", "visible", ["visible"]],
    ["and is behind", "hidden", ["visible", "hidden"]],
    ["since it was opened behind", "visible", ["hidden", "visible"]],
  ] as [string, Seen, Seen[]][])("keeps its page while it asks, and when it is put to sleep: %s", async (_what, now, earlier) => {
    await open(OWNER, { now, earlier });
    await hear();
    await sleep();
    expect(asked.length).toBeGreaterThan(0);
    expect(blank()).toBe(false);
  });
});

describe("import, export and share, which the watch leaves alone", () => {
  const PAGES = ["/import", "/export", "/share"];
  const ITEM_PAGE = "/items/0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";

  /** The browser's own word that the document moved inside the app, and the step back in one that has no other. */
  let navigation: EventTarget;
  beforeEach(() => {
    navigation = new EventTarget();
    vi.stubGlobal("navigation", navigation);
  });
  /** The document moves to `path`, as with a link or Back inside the app: it stays, and this watch with it. */
  async function move(path: string) {
    window.history.replaceState(null, "", path);
    await act(async () => void navigation.dispatchEvent(new Event("currententrychange")));
  }
  async function openAt(path: string, how: Partial<typeof tab> = {}) {
    window.history.replaceState(null, "", path);
    return open(OWNER, how);
  }

  it.each(PAGES)("never loads %s again, nor blanks it, whatever a signal's answer is", async (path) => {
    for (const how of [{}, { now: "hidden", earlier: ["hidden"] }] as Partial<typeof tab>[]) {
      for (const [status, headers] of [[409, {}], [401, {}], [401, { "x-tuckaway-session-ended": "1" }], [204, {}]] as [number, Record<string, string>][]) {
        const view = await openAt(path, how);
        await hear();
        await sleep();
        // Asleep, the answer on its way no longer counts.
        await answer(204);
        await answer(status, headers);
        await act(async () => kept.emptied());
        expect([steps.includes("reload"), blank()], String(status)).toEqual([false, false]);
        view.unmount();
      }
    }
  });

  it.each(PAGES)("asks nothing on %s while nothing can have changed: as it starts, as it is shown again, or when a page asks", async (path) => {
    await openAt(path);
    await leave();
    await show();
    await act(async () => checkSessionNow());
    expect(asked).toEqual([]);
  });

  it("asks on one when the session may have changed unheard: behind as it started, asleep, and brought back as it was left", async () => {
    const view = await openAt("/export", { now: "hidden", earlier: ["hidden"] });
    expect(asked).toHaveLength(1);
    await answer(204);
    view.unmount();
    await openAt("/export", { now: "hidden", earlier: ["visible", "hidden"] });
    await answer(204);
    await sleep();
    expect(asked).toEqual([]);
    await show();
    expect(asked).toHaveLength(1);
    await answer(204);
    await act(async () => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));
    await answer(409);
    expect(steps).toEqual([]);
    await move("/settings");
    expect([steps, blank()]).toEqual([["reload"], true]);
  });

  // Back shows a page as it was kept, from before the change.
  it.each(PAGES)("draws nothing of the page after %s when the session changed meanwhile, and loads it again", async (path) => {
    await openAt(path);
    await hear();
    await answer(409);
    await move(path === "/share" ? "/import" : "/share");
    expect([steps, blank()]).toEqual([[], false]);
    await move("/settings");
    expect([steps, blank()]).toEqual([["reload"], true]);
  });

  it.each(PAGES)("does the same when it was asked on the page before, and answered only on %s", async (path) => {
    await openAt("/settings");
    await hear();
    await move(path);
    await answer(409);
    expect([steps, blank()]).toEqual([[], false]);
    await move("/settings");
    expect([steps, blank()]).toEqual([["reload"], true]);
  });

  it("empties what the phone keeps at once when the session was ended from elsewhere, and only once; the page after waits for it", async () => {
    await openAt("/share");
    await hear();
    await answer(401, { "x-tuckaway-session-ended": "1" });
    expect([steps, blank()]).toEqual([[`empty ${OWNER}`], false]);
    await move("/");
    expect([steps, blank()]).toEqual([[`empty ${OWNER}`], true]);
    await act(async () => kept.emptied());
    expect(steps).toEqual([`empty ${OWNER}`, "reload"]);
  });

  it("isn't loaded again once what the phone keeps is emptied; the page after is", async () => {
    await openAt("/share");
    await hear();
    await answer(401, { "x-tuckaway-session-ended": "1" });
    await act(async () => kept.emptied());
    expect([steps, blank()]).toEqual([[`empty ${OWNER}`], false]);
    await move("/");
    expect([steps, blank()]).toEqual([[`empty ${OWNER}`, "reload"], true]);
  });

  it.each([
    ["shows it once nothing has changed", 204, []],
    ["shows it when there is no usable answer", 503, []],
    ["loads it again when the session changed", 409, ["reload"]],
  ] as [string, number, string[]][])("draws nothing of the page after while the answer is on its way, and %s", async (_what, status, then) => {
    await openAt("/export");
    await hear();
    await move(ITEM_PAGE);
    // Asked before the tab moved, so it doesn't count yet.
    await answer(204);
    expect([steps, blank()]).toEqual([[], true]);
    await answer(status);
    expect([steps, blank()]).toEqual([then, then.length > 0]);
    expect(asked).toEqual([]);
  });

  // Next.js writes to the entry it has just moved to, which the browser tells of as well.
  it("asks once more however often the browser tells of the same move", async () => {
    await openAt("/export");
    await hear();
    await answer(503);
    for (let times = 0; times < 3; times += 1) await move("/settings");
    await answer(204);
    expect([asked.length, blank()]).toEqual([0, false]);
  });

  it("isn't left blank, nor loaded again, when the tab is back on it before the answer; the next page is", async () => {
    await openAt("/export");
    await hear();
    await move("/settings");
    await move("/export");
    expect(blank()).toBe(false);
    await answer(204);
    await answer(409);
    expect([steps, blank()]).toEqual([[], false]);
    await move("/settings");
    expect([steps, blank()]).toEqual([["reload"], true]);
  });

  it("isn't loaded again when the tab is back on it while what the phone keeps is emptied", async () => {
    await openAt("/export");
    await hear();
    await answer(401, { "x-tuckaway-session-ended": "1" });
    await move("/settings");
    await move("/export");
    await act(async () => kept.emptied());
    expect([steps, blank()]).toEqual([[`empty ${OWNER}`], false]);
  });

  it("asks again as the tab moves on when there was no usable answer, and only once more", async () => {
    await openAt("/export");
    await hear();
    await answer(503);
    await move("/share");
    expect(asked).toEqual([]);
    await move("/settings");
    expect([asked.length, blank()]).toEqual([1, true]);
    await answer(503);
    expect(blank()).toBe(false);
    await move("/");
    expect([asked.length, blank()]).toEqual([0, false]);
  });

  // "Sign out everywhere" on another device sends no signal here.
  it.each(PAGES)("asks once as the tab moves on, without a blank, when the 5-minute question was skipped on %s", async (path) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await openAt(path);
    await act(async () => vi.advanceTimersByTime(11 * 60_000));
    await move(path === "/share" ? "/import" : "/share");
    expect(asked).toEqual([]);
    await move("/settings");
    await move("/settings");
    expect([asked.length, blank()]).toEqual([1, false]);
    await answer(204);
    await move("/");
    expect([asked.length, steps]).toEqual([0, []]);
  });

  it("does the same when it was skipped as the tab came back to the front, and loads the page after again if the session ended", async () => {
    await openAt("/export");
    await leave();
    await show();
    await move("/settings");
    expect([asked.length, blank()]).toEqual([1, false]);
    await answer(409);
    expect(steps).toEqual(["reload"]);
  });

  it("doesn't ask again as the tab moves on when a signal was answered since", async () => {
    await openAt("/export");
    await leave();
    await show();
    await hear();
    await answer(204);
    await move("/settings");
    expect([asked.length, blank()]).toEqual([0, false]);
  });

  it("shows the page after at once when a signal was answered and nothing had changed, and with no signal", async () => {
    await openAt("/export");
    await move("/settings");
    expect([asked.length, blank()]).toEqual([0, false]);
    await move("/export");
    await hear();
    await answer(204);
    await move("/settings");
    expect([asked.length, steps, blank()]).toEqual([0, [], false]);
  });

  it("doesn't blank a page for a move between two watched pages, with an answer on its way", async () => {
    await openAt("/");
    await hear();
    await move("/settings");
    expect([asked.length, blank()]).toEqual([1, false]);
  });

  it("goes by a step through history in a browser that tells of no other move", async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    vi.stubGlobal("fetch", async () => new Response(null, { status: 409 }));
    expect("navigation" in window).toBe(false);
    await openAt("/export");
    await hear();
    window.history.replaceState(null, "", "/settings");
    await act(async () => void window.dispatchEvent(new PopStateEvent("popstate")));
    expect([steps, blank()]).toEqual([["reload"], true]);
  });

  it("hears of no move once it has stopped", async () => {
    const view = await openAt("/export");
    await hear();
    await answer(409);
    view.unmount();
    await move("/settings");
    expect([steps, blank()]).toEqual([[], false]);
  });
});
