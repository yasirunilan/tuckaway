import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, StrictMode, type ActivityProps, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { noteDrawn, resetOpened } from "@/lib/items/opened";
import { toListItem, type ItemsPage, type ListItem } from "@/lib/items/summary";
import { type FakeCache, FakeCacheStorage } from "@/lib/share/fake-caches";
import { FIRST, keepRecord, keepShare, saveKept, SECOND, shareId } from "@/lib/share/fake-kept";
import { resetDismissed } from "@/lib/share/kept";
import { ENDED_WHY } from "@/lib/share/kept-words";
import type { ShareNews } from "@/lib/share/messages";
import { SHARE_CACHE } from "@/lib/share/store";

import { AddControl } from "./add-control";
import { ItemList } from "./item-list";
import { HomeHeading } from "./item-row";
import { RUN_ENDS_MS, SENDING_MAX_MS } from "./kept-shares";
import { REGION_GAP_MS } from "./live-region";
import { SaveProvider } from "./save-provider";

// Home's lines about the shares this phone keeps to be saved later (USE-402;
// docs/DESIGN.md, "Shares saved later"). What is kept is made up, as the
// share worker keeps it, and so is that worker, which here only answers and
// tells what a test says.

// Opening the sheet warms the save's function with a request of its own
// (USE-172), which these tests leave out.
vi.mock("@/lib/save/warm", () => ({ warmSave: () => {} }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));

const NOW = Date.parse("2026-12-30T10:00:00Z");
const HOUR = 60 * 60 * 1000;

function item(n: number, id = `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`): ListItem {
  return toListItem({ id, kind: "note", status: "ready", sourceUrl: null, note: null, skipAi: true, createdAt: `2026-12-30T09:${String(n).padStart(2, "0")}:00+00:00`, title: `Item ${n}` });
}
const pageOf = (items: ListItem[]): ItemsPage => ({ items, nextCursor: null });
const firstPage = (items: ListItem[], more: Record<string, unknown> = {}) => () => Response.json({ ...pageOf(items), importBacklog: null, budget: null, owner: FIRST, ...more });

type ListProps = ComponentProps<typeof ItemList>;
const HOME: ListProps = { owner: FIRST, initial: pageOf([item(2), item(1)]), serverNow: NOW, importBacklog: null };

function home(props: Partial<ListProps> = {}, mode: "visible" | "hidden" = "visible") {
  const main = createElement("main", null, createElement(HomeHeading), createElement(ItemList, { ...HOME, ...props }), createElement(AddControl));
  return createElement(SaveProvider, null, createElement(Activity, { mode } as ActivityProps, main));
}

let cache: FakeCache;
let serviceWorker: EventTarget;
let asked: string[];
let answers: (() => Response)[];
/** The answers that wait for the test, while `held` is on. */
let waiting: (() => void)[];
let held: boolean;

const settle = (ms = 20) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function draw(props: Partial<ListProps> = {}) {
  const view = render(home(props));
  await settle();
  return view;
}

/** The browser shows this document: again, as it was left, or for the first time. */
async function shown(persisted: boolean) {
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
  await settle();
}

/** The share worker tells every open page. */
async function tell(n: number, state: ShareNews["state"], ms?: number) {
  serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "tuckaway-share", id: shareId(n), state } }));
  await settle(ms);
}

const titles = () => [...document.querySelectorAll("main li p > a")].map((link) => link.textContent?.replace("Note: ", ""));
const recent = () => screen.getByRole("heading", { level: 2, name: "Recent" });
const lines = () => screen.queryAllByText(/^(A link|A note|An image) shared .+ wasn't saved$/);
const dismissals = () => screen.queryAllByRole("button", { name: "Dismiss" });
const count = () => screen.queryByText(/^\d+ shares? kept on this phone (isn|aren)'t saved yet$/);
const guide = () => screen.getByRole("heading", { level: 2, name: "Save your first item" });
const homeHeading = () => screen.getByRole("heading", { level: 1, name: "Saved items" });
const follows = (...elements: Element[]) => elements.slice(1).every((element, at) => (elements[at].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
/** What home's status region holds, or "" for nothing. */
const said = () => [...document.querySelectorAll("[role=status]")].map((region) => region.textContent).join("");

/** Everything the regions said, in order. */
function listen(): string[] {
  const heard: string[] = [];
  let last = said();
  const watch = new MutationObserver(() => {
    const now = said();
    if (now !== "" && now !== last) heard.push(now);
    last = now;
  });
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  return heard;
}

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW });
  resetOpened();
  resetDismissed();
  const storage = new FakeCacheStorage();
  cache = await storage.open(SHARE_CACHE);
  vi.stubGlobal("caches", storage);
  serviceWorker = new EventTarget();
  Object.assign(serviceWorker, { getRegistration: async () => undefined });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
  asked = [];
  answers = [];
  waiting = [];
  held = false;
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const answer = answers.shift();
    if (held) await new Promise<void>((resolve) => waiting.push(resolve));
    return answer ? answer() : new Response(null, { status: 500 });
  });
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("home, with shares kept on this phone", () => {
  it("says how many wait, then what wasn't saved, the newest first, before the other notices and the list", async () => {
    for (const n of [1, 2, 3]) await keepShare(cache, n, FIRST, NOW - HOUR);
    await keepRecord(cache, 4, FIRST, NOW - 30 * HOUR, { kind: "note", cause: "refused" });
    await keepRecord(cache, 5, FIRST, NOW - 2 * HOUR, { kind: "image", cause: "item_limit" });
    const dataBudget = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2026-12-31T00:00:00.000Z", reached: true };
    await draw({ reviewAccount: true, dataBudget });
    expect(count()!.textContent).toBe("3 shares kept on this phone aren't saved yet");
    expect(count()!.nextElementSibling!.textContent).toBe("They will be saved by themselves later, even if you close Tuckaway. If that fails, opening Tuckaway tries again.");
    expect(lines().map((line) => [line.textContent, line.nextElementSibling!.textContent])).toEqual([
      ["An image shared 2 hours ago wasn't saved", ENDED_WHY.item_limit],
      ["A note shared yesterday wasn't saved", ENDED_WHY.refused],
    ]);
    expect(follows(screen.getByText("This is a shared review account"), count()!, ...lines(), screen.getByText(/^Images are paused/), recent())).toBe(true);
    // Read in page order, and never said by themselves.
    for (const line of [count()!, ...lines()]) expect(line.closest("[role=status], [role=alert], [aria-live]")).toBeNull();
    // They come from the phone alone.
    expect(asked).toEqual([]);
  });

  it("says which day it was shared, where the phone found only after a week that it couldn't be saved", async () => {
    const sharedAt = NOW - 9 * 24 * HOUR;
    await keepRecord(cache, 1, FIRST, sharedAt, { until: NOW + 6 * 24 * HOUR });
    await draw();
    // The phone's own day: 20, 21 or 22 December, by its time zone.
    expect(lines().map((line) => line.textContent)).toEqual([`A link shared on ${new Date(sharedAt).getDate()} Dec wasn't saved`]);
  });

  it("says it for one share", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await draw();
    expect(count()!.textContent).toBe("1 share kept on this phone isn't saved yet");
    expect(count()!.nextElementSibling!.textContent).toBe("It will be saved by itself later, even if you close Tuckaway. If that fails, opening Tuckaway tries again.");
    expect(dismissals()).toEqual([]);
  });

  it("shows nothing that was shared", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    await draw();
    expect(count()).toBeTruthy();
    expect(document.body.innerHTML).not.toContain("made-up");
    expect(document.body.innerHTML).not.toContain(shareId(1));
  });

  it("draws nothing of another account's, neither its lines nor how many", async () => {
    await keepShare(cache, 1, SECOND, NOW);
    await keepRecord(cache, 2, SECOND, NOW);
    const view = await draw();
    expect(count()).toBeNull();
    expect(lines()).toEqual([]);
    // Drawn for that account, it has them; drawn for the first again, none.
    const theirs = { owner: SECOND, initial: pageOf([item(9)]) };
    view.rerender(home(theirs));
    await settle();
    expect(count()).toBeTruthy();
    expect(lines()).toHaveLength(1);
    act(() => view.rerender(home()));
    // Already in the first drawing, before the phone is read.
    expect(count()).toBeNull();
    expect(lines()).toEqual([]);
    await settle();
    expect(count()).toBeNull();
    expect(lines()).toEqual([]);
  });

  it("is as today with nothing kept: the same page, no request and nothing said", async () => {
    const heard = listen();
    const view = await draw();
    const drawn = view.container.innerHTML;
    view.unmount();
    resetOpened();
    vi.stubGlobal("caches", undefined);
    Reflect.deleteProperty(navigator, "serviceWorker");
    const without = await draw();
    expect(without.container.innerHTML.replaceAll(/_r_\w+_/g, "")).toBe(drawn.replaceAll(/_r_\w+_/g, ""));
    expect(asked).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("keeps them while a search is typed", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    await draw();
    const [notice, line] = [count()!, lines()[0]];
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    answers.push(() => Response.json({ results: [], more: false, owner: FIRST }));
    await user.type(screen.getByRole("textbox"), "cats");
    await settle(5000);
    expect(asked).toHaveLength(1);
    // The same elements, so they haven't moved or faded in again.
    expect(count()).toBe(notice);
    expect(lines()).toEqual([line]);
  });
});

describe("the empty home", () => {
  const EMPTY = { initial: pageOf([]) };

  it('has them above "Save your first item", after the review notice', async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    await draw({ ...EMPTY, reviewAccount: true });
    expect(follows(screen.getByText("This is a shared review account"), count()!, lines()[0], guide())).toBe(true);
  });

  it("moves focus to that heading after the last Dismiss", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    await draw(EMPTY);
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(dismissals()[0]);
    expect(document.activeElement).toBe(guide());
    expect(lines()).toEqual([]);
    expect(count()).toBeTruthy();
  });

  it("shows the list in the guide's place once the share is saved, and the guide until then", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await draw(EMPTY);
    await saveKept(cache, 1, FIRST, NOW);
    answers.push(firstPage([item(3, shareId(1))]));
    held = true;
    await tell(1, "saved");
    expect(asked).toEqual(["/api/items"]);
    expect(guide()).toBeTruthy();
    expect(count()).toBeTruthy();
    waiting.shift()!();
    await settle();
    expect(titles()).toEqual(["Item 3"]);
    expect(count()).toBeNull();
  });
});

describe('"Dismiss"', () => {
  const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

  it("says which line it dismisses", async () => {
    await keepRecord(cache, 1, FIRST, NOW - 2 * HOUR);
    await keepRecord(cache, 2, FIRST, NOW - 30 * HOUR, { kind: "image" });
    await draw();
    const described = dismissals().map((button) => document.getElementById(button.getAttribute("aria-describedby")!)!.textContent);
    expect(described).toEqual(["A link shared 2 hours ago wasn't saved", "An image shared yesterday wasn't saved"]);
  });

  it("removes its line for good, and moves focus to the next one's, else to the one's before, else to home's heading", async () => {
    for (const n of [1, 2, 3]) await keepRecord(cache, n, FIRST, NOW - n * HOUR);
    const view = await draw();
    const [first, second, third] = dismissals();
    await user().click(second);
    expect(dismissals()).toEqual([first, third]);
    expect(document.activeElement).toBe(third);
    await user().click(third);
    expect(dismissals()).toEqual([first]);
    expect(document.activeElement).toBe(first);
    // The page then moves as far as shows it, and no further.
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual([third, first]);
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.calls[0]).toEqual([{ block: "nearest", inline: "nearest", behavior: "instant" }]);
    await user().click(first);
    expect(dismissals()).toEqual([]);
    expect(document.activeElement).toBe(homeHeading());
    expect(vi.mocked(Element.prototype.scrollIntoView)).toHaveBeenCalledTimes(2);
    await settle();
    // As in a new document: nothing remembered but what the phone has.
    view.unmount();
    resetOpened();
    resetDismissed();
    await draw();
    expect(lines()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("is never on a line that is gone: focus has moved by then", async () => {
    await keepRecord(cache, 1, FIRST, NOW);
    await draw();
    const [button] = dismissals();
    button.focus();
    const lost: (Element | null)[] = [];
    const watch = new MutationObserver(() => {
      if (!button.isConnected) lost.push(document.activeElement);
    });
    watch.observe(document.body, { subtree: true, childList: true });
    await user().keyboard("{Enter}");
    await settle();
    watch.disconnect();
    expect(lost.length).toBeGreaterThan(0);
    expect(new Set(lost)).toEqual(new Set([homeHeading()]));
  });

  it("leaves the shares that wait, and the line doesn't come back when the phone is read again", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    // The worker is silent, so the record says so only after 2 seconds.
    Object.assign(serviceWorker, { getRegistration: async () => ({ active: { postMessage() {} } }) });
    await draw();
    await user().click(dismissals()[0]);
    await tell(1, "waiting");
    expect(lines()).toEqual([]);
    expect(count()).toBeTruthy();
    await settle(3000);
    resetDismissed();
    await tell(1, "waiting");
    expect(lines()).toEqual([]);
  });
});

describe("shares that are saved while home is shown", () => {
  it("are in the list as the notice leaves, with no reload, and are said once", async () => {
    await keepShare(cache, 1, FIRST, NOW - HOUR);
    await draw();
    const heard = listen();
    recent().tabIndex = -1;
    recent().focus();
    await tell(1, "sending");
    await saveKept(cache, 1, FIRST, NOW - HOUR);
    answers.push(firstPage([item(3, shareId(1)), item(2), item(1)]));
    held = true;
    await tell(1, "saved");
    // Until the list has it, the notice stays.
    expect(count()).toBeTruthy();
    expect(titles()).toEqual(["Item 2", "Item 1"]);
    const drawings: [boolean, number][] = [];
    const watch = new MutationObserver(() => drawings.push([count() !== null, titles().length]));
    watch.observe(document.body, { subtree: true, childList: true });
    waiting.shift()!();
    await settle();
    watch.disconnect();
    // Both in one drawing: the list moves once.
    expect(drawings[0]).toEqual([false, 3]);
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    expect(count()).toBeNull();
    // Focus stays where it was.
    expect(document.activeElement).toBe(recent());
    await settle(5000);
    expect(heard).toEqual(["1 share kept on this phone is now saved."]);
    expect(asked).toEqual(["/api/items"]);
    // Told again of the same one, home says nothing more.
    await tell(1, "saved", 5000);
    expect(heard).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  it("change places with the notice in one drawing, as React draws by itself and not in a test's act()", async () => {
    await keepShare(cache, 1, FIRST, NOW - HOUR);
    await draw();
    await saveKept(cache, 1, FIRST, NOW - HOUR);
    answers.push(firstPage([item(3, shareId(1)), item(2), item(1)]));
    // A phone reads what it keeps in its own time, not at once.
    const keys = cache.keys.bind(cache);
    vi.spyOn(cache, "keys").mockImplementation(async () => {
      await new Promise((done) => setTimeout(done, 20));
      return keys();
    });
    const drawings: [boolean, number][] = [];
    const watch = new MutationObserver(() => drawings.push([count() !== null, titles().length]));
    watch.observe(document.body, { subtree: true, childList: true });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "tuckaway-share", id: shareId(1), state: "saved" } }));
    for (let passed = 0; passed < 400; passed++) await vi.advanceTimersByTimeAsync(1);
    watch.disconnect();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    expect(drawings.length).toBeGreaterThan(0);
    for (const drawn of drawings) expect(drawn).toEqual([false, 3]);
  });

  it("are said together once the worker is done, however long each takes", async () => {
    for (const n of [1, 2, 3]) await keepShare(cache, n, FIRST, NOW - HOUR);
    await draw();
    const heard = listen();
    const list = [item(2), item(1)];
    for (const n of [1, 2]) {
      await tell(n, "sending", 8000);
      await saveKept(cache, n, FIRST, NOW - HOUR);
      list.unshift(item(2 + n, shareId(n)));
      answers.push(firstPage([...list]));
      await tell(n, "saved", 100);
      expect(count()?.textContent).toBe(n === 1 ? "2 shares kept on this phone aren't saved yet" : "1 share kept on this phone isn't saved yet");
      expect(titles()).toHaveLength(2 + n);
    }
    expect(heard).toEqual([]);
    // The third is turned away for now, and waits on.
    await tell(3, "sending", 8000);
    expect(heard).toEqual([]);
    await tell(3, "waiting", RUN_ENDS_MS + REGION_GAP_MS + 20);
    expect(heard).toEqual(["2 shares kept on this phone are now saved."]);
    expect(count()).toBeTruthy();
    expect(asked).toHaveLength(2);
  });

  it("are said even if the worker is never heard of again", async () => {
    for (const n of [1, 2]) await keepShare(cache, n, FIRST, NOW);
    await draw();
    const heard = listen();
    await saveKept(cache, 1, FIRST, NOW);
    answers.push(firstPage([item(3, shareId(1)), item(2), item(1)]));
    await tell(1, "saved");
    await tell(2, "sending", SENDING_MAX_MS - 1000);
    expect(heard).toEqual([]);
    await settle(2000);
    expect(heard).toEqual(["1 share kept on this phone is now saved."]);
  });

  it("that are another account's are neither said nor drawn", async () => {
    await saveKept(cache, 1, SECOND, NOW);
    await draw();
    const heard = listen();
    answers.push(firstPage([item(2), item(1)]));
    await tell(1, "saved", 5000);
    expect(heard).toEqual([]);
    expect(titles()).toEqual(["Item 2", "Item 1"]);
  });

  it("go from the notice also when the list can't be read again, and the rows stay", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await draw();
    await saveKept(cache, 1, FIRST, NOW);
    await tell(1, "saved");
    expect(asked).toHaveLength(1);
    expect(count()).toBeNull();
    expect(titles()).toEqual(["Item 2", "Item 1"]);
  });

  it("are read after home's own ask, whose answer may be from before", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    const view = await draw();
    view.rerender(home({}, "hidden"));
    await settle();
    held = true;
    answers.push(firstPage([item(2), item(1)]), firstPage([item(3, shareId(1)), item(2), item(1)]));
    view.rerender(home());
    await settle();
    expect(asked).toHaveLength(1);
    await saveKept(cache, 1, FIRST, NOW);
    await tell(1, "saved");
    expect(asked).toHaveLength(1);
    waiting.shift()!();
    await settle();
    expect(asked).toHaveLength(2);
    waiting.shift()!();
    await settle();
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    expect(count()).toBeNull();
  });

  it("two at once are read once more after the first read, and not twice", async () => {
    for (const n of [1, 2, 3]) await keepShare(cache, n, FIRST, NOW);
    await draw();
    held = true;
    const all = firstPage([item(5, shareId(3)), item(4, shareId(2)), item(3, shareId(1)), item(2), item(1)]);
    answers.push(firstPage([item(3, shareId(1)), item(2), item(1)]), all);
    for (const n of [1, 2, 3]) {
      await saveKept(cache, n, FIRST, NOW);
      await tell(n, "saved");
    }
    expect(asked).toHaveLength(1);
    waiting.shift()!();
    await settle();
    waiting.shift()!();
    await settle(5000);
    expect(asked).toHaveLength(2);
    expect(titles()).toHaveLength(5);
    expect(count()).toBeNull();
  });

  it("shows a share that ends without being saved, with why", async () => {
    await keepShare(cache, 1, FIRST, NOW - HOUR);
    await draw();
    const heard = listen();
    await cache.delete(`/share/inbox/${shareId(1)}/meta`);
    await keepRecord(cache, 1, FIRST, NOW - HOUR, { cause: "daily_limit" });
    await tell(1, "ended", 5000);
    expect(count()).toBeNull();
    expect(lines()[0].nextElementSibling!.textContent).toBe(ENDED_WHY.daily_limit);
    expect(asked).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("says nothing once home is left, and reads the phone as it is shown again", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    const view = await draw();
    const heard = listen();
    view.rerender(home({}, "hidden"));
    await settle();
    await saveKept(cache, 1, FIRST, NOW);
    await tell(1, "saved", 5000);
    expect(asked).toEqual([]);
    answers.push(firstPage([item(3, shareId(1)), item(2), item(1)]));
    view.rerender(home());
    await settle(5000);
    expect(asked).toHaveLength(1);
    expect(count()).toBeNull();
    expect(titles()).toHaveLength(3);
    expect(heard).toEqual([]);
  });
});

describe("home shown again", () => {
  /** What home draws at once, before the phone or the server has answered. */
  const atOnce = () => [count()?.textContent, ...lines().map((line) => line.textContent)];
  const LEFT = ["1 share kept on this phone isn't saved yet", "A link shared 2 hours ago wasn't saved"];

  async function left() {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW - 2 * HOUR);
    const view = await draw();
    expect(atOnce()).toEqual(LEFT);
    return view;
  }

  it("by Back, once the router has let it go, has them in its first drawing, so the page is as high as it was", async () => {
    const view = await left();
    view.rerender(createElement(SaveProvider, null));
    act(() => view.rerender(home()));
    expect(atOnce()).toEqual(LEFT);
    await settle();
    expect(atOnce()).toEqual(LEFT);
  });

  it("by a link, has them in its first drawing too", async () => {
    const view = await left();
    view.rerender(createElement(SaveProvider, null));
    act(() => view.rerender(home({ serverNow: NOW + 1 })));
    expect(atOnce()).toEqual(LEFT);
  });

  it("for another account, has none of them in any drawing", async () => {
    const view = await left();
    view.rerender(createElement(SaveProvider, null));
    noteDrawn(SECOND, NOW);
    act(() => view.rerender(home({ owner: SECOND, initial: pageOf([item(9)]) })));
    expect(atOnce()).toEqual([undefined]);
    await settle();
    expect(atOnce()).toEqual([undefined]);
  });

  it("shows what was dismissed or saved meanwhile no more", async () => {
    const view = await left();
    view.rerender(home({}, "hidden"));
    await settle();
    await keepRecord(cache, 2, FIRST, NOW - 2 * HOUR, { dismissed: true });
    await keepShare(cache, 3, FIRST, NOW);
    view.rerender(home());
    await settle();
    expect(atOnce()).toEqual(["2 shares kept on this phone aren't saved yet"]);
  });

  it("by the browser itself, with its whole document, reads the phone with the list and draws both at once", async () => {
    for (const n of [1, 2]) await keepShare(cache, n, FIRST, NOW);
    await draw();
    const heard = listen();
    // As it is loaded, nothing more is asked.
    await shown(false);
    expect(asked).toEqual([]);
    // Saved while the document was put away: no word of it reached this page.
    await saveKept(cache, 1, FIRST, NOW);
    answers.push(firstPage([item(3, shareId(1)), item(2), item(1)]));
    held = true;
    await shown(true);
    expect(atOnce()).toEqual(["2 shares kept on this phone aren't saved yet"]);
    expect(titles()).toEqual(["Item 2", "Item 1"]);
    const drawings: [string | undefined, number][] = [];
    const watch = new MutationObserver(() => drawings.push([count()?.textContent, titles().length]));
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    waiting.shift()!();
    await settle(5000);
    watch.disconnect();
    expect(drawings[0]).toEqual(["1 share kept on this phone isn't saved yet", 3]);
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    expect(asked).toEqual(["/api/items"]);
    expect(heard).toEqual([]);
  });

  it("by the browser itself, with nothing in it, shows the loading list and not the guide until the answer", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await draw({ initial: pageOf([]) });
    expect(guide()).toBeTruthy();
    await saveKept(cache, 1, FIRST, NOW);
    answers.push(firstPage([item(3, shareId(1))]));
    held = true;
    await shown(true);
    expect(screen.getByText("Loading your items…")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Save your first item" })).toBeNull();
    waiting.shift()!();
    await settle();
    expect(screen.queryByText("Loading your items…")).toBeNull();
    expect(titles()).toEqual(["Item 3"]);
    expect(count()).toBeNull();
  });

  it("by the browser itself, asks at once, also while an answer from before is still to come", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await draw();
    await saveKept(cache, 1, FIRST, NOW);
    held = true;
    await tell(1, "saved");
    expect(asked).toHaveLength(1);
    await shown(true);
    expect(asked).toHaveLength(2);
  });
});

describe("a link to home that brings a newer page while the list is read again", () => {
  it.each<[string, () => Promise<void>]>([
    ["for a share that was saved", () => tell(1, "saved")],
    ["as the browser itself brought home back", () => shown(true)],
  ])("%s: the notice goes all the same, though that answer is not drawn", async (_why, readAgain) => {
    await keepShare(cache, 1, FIRST, NOW);
    const view = await draw();
    await saveKept(cache, 1, FIRST, NOW);
    answers.push(firstPage([item(2), item(1)]));
    held = true;
    await readAgain();
    expect(asked).toHaveLength(1);
    view.rerender(home({ initial: pageOf([item(3, shareId(1)), item(2), item(1)]), serverNow: NOW + 1 }));
    await settle();
    waiting.shift()!();
    await settle();
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    expect(count()).toBeNull();
  });
});

it("reads the phone once for good under StrictMode, and says a save once", async () => {
  await keepShare(cache, 1, FIRST, NOW);
  render(createElement(StrictMode, null, home()));
  await settle();
  const heard = listen();
  await saveKept(cache, 1, FIRST, NOW);
  answers.push(firstPage([item(3, shareId(1)), item(2), item(1)]), firstPage([item(3, shareId(1)), item(2), item(1)]));
  await tell(1, "saved", 5000);
  expect(heard).toEqual(["1 share kept on this phone is now saved."]);
  expect(within(recent().parentElement!).getAllByRole("listitem")).toHaveLength(3);
});
