import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, type ActivityProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_MORE_TEXT } from "@/lib/auth/busy-words";
import { resetOpened } from "@/lib/items/opened";
import { toListItem, type ItemsPage, type ListItem } from "@/lib/items/summary";
import { MINUTE_TEXT } from "@/lib/limits/slow-down";
import type { ShrunkImage } from "@/lib/save/shrink";
import { INITIAL_SAVE_STATE, type SaveState } from "@/lib/save/state";
import { SEARCH_PAUSE_MS } from "@/lib/search/state";

import { focusWhenClosed, focusWhenGone, whenGone } from "../../../tests/focus-when-gone";
import { AddControl } from "./add-control";
import { ItemList, LoadError } from "./item-list";
import { REGION_GAP_MS, REGION_HOLD_MS } from "./live-region";
import { LOADING, LOADING_SAID_AFTER_MS, MORE_LOADED } from "./more-said";
import { SaveProvider } from "./save-provider";
import { HomeTopBar } from "./top-bar";

// Home's "Show more" is a busy button while it loads (USE-239, docs/DESIGN.md
// "Busy button"): it keeps focus and a press sends nothing. After a failed
// press, the line above "Try again" keeps its space, unseen and unread, until
// the answer, which is drawn afresh. happy-dom has no layout, so these tests
// check what keeps the button still; where it is drawn is checked by hand, in
// headless Chrome at 320px with 100% and 200% text.

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), useRouter: () => ({ refresh() {} }) }));
// Opening the sheet warms the save's function with a request of its own
// (USE-172), which these tests leave out.
vi.mock("@/lib/save/warm", () => ({ warmSave: () => {} }));
// A chosen image is made smaller only when a test answers, as in
// ./add-control.page.test.ts.
const shrink = vi.hoisted(() => ({ waiting: [] as ((image: ShrunkImage | null) => void)[] }));
vi.mock("@/lib/save/shrink", async (original) => ({
  ...(await original<typeof import("@/lib/save/shrink")>()),
  shrinkImage: () => new Promise<ShrunkImage | null>((resolve) => shrink.waiting.push(resolve)),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const LOADED_AT = Date.parse("2026-12-05T13:00:00Z");

/** An item saved `n` minutes after noon: the higher the number, the newer. */
function item(n: number): ListItem {
  return toListItem({
    id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`,
    kind: "note",
    status: "ready",
    sourceUrl: null,
    note: null,
    skipAi: true,
    createdAt: `2026-12-05T12:${String(n).padStart(2, "0")}:00+00:00`,
    title: `Item ${n}`,
  });
}

const pageOf = (ns: number[], nextCursor: string | null): ItemsPage => ({ items: ns.map(item), nextCursor });

const FAILED = () => new Response(null, { status: 500 });
const SIGNED_OUT = () => new Response(null, { status: 401 });
const DAY = () => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "3600" } });
const MINUTE = () => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "60" } });
/** The browser is signed in to another account now (threat 53). */
const ACCOUNT_CHANGED = () => Response.json({ error: "account_changed" }, { status: 409 });
/** Tuckaway is busy (USE-162): the sign-in service couldn't refresh the session. */
const BUSY = () => Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": "60" } });
const PAGE =(ns: number[], nextCursor: string | null) => () => Response.json({ ...pageOf(ns, nextCursor), owner: OWNER });

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));

/** A server that answers each request with the next of `answers`, when the test lets it. */
function server(...answers: (() => Response)[]) {
  const asked: string[] = [];
  const waiting: (() => void)[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    asked.push(url);
    const answer = answers.shift();
    return new Promise<Response>((resolve) => waiting.push(() => resolve(answer ? answer() : FAILED())));
  });
  return {
    asked,
    async answer() {
      waiting.shift()?.();
      await settle();
    },
    /** The next answer, sent outside `act`, for `focusWhenGone`. */
    release() {
      waiting.shift()?.();
    },
  };
}

function home() {
  render(createElement(SaveProvider, null, createElement("main", null, createElement(ItemList, { owner: OWNER, initial: pageOf([9, 8, 7], "after-7"), serverNow: LOADED_AT, importBacklog: null }))));
}

const titles = () => [...document.querySelectorAll("main li p > a")].map((link) => link.textContent?.replace("Note: ", ""));
const rowLink = (n: number) => document.querySelector<HTMLAnchorElement>(`main li a[href="/items/${item(n).id}"]`)!;
// The list's own button, Show more or Try again: never a row's Delete (USE-214).
const LIST_BUTTON = "main section button:not([data-row-delete])";
const button = () => document.querySelector<HTMLButtonElement>(LIST_BUTTON)!;
/** Row `n`'s Delete, which comes after its link in the focus order (USE-214). */
const rowDelete = (n: number) => rowLink(n).closest("li")!.querySelector<HTMLButtonElement>("[data-row-delete]")!;
const alert = () => screen.getByRole("alert");
/** The alert's lines that are drawn: everything in it that is not kept unseen. */
const shownLines = () => [...alert().querySelectorAll("p")].filter((line) => !line.closest(".invisible"));
/** The day's line at the end of the list, in the alert region or beside it. */
const dayLine = () => screen.getByText(/^You've reached today's limit for loading items\. It works again from /).closest("p")!;

function expectBusy(pressed: HTMLButtonElement) {
  expect(button()).toBe(pressed);
  expect(document.activeElement).toBe(pressed);
  expect(pressed.textContent).toBe("Loading…");
  expect(pressed.getAttribute("aria-disabled")).toBe("true");
  expect(pressed.hasAttribute("disabled")).toBe(false);
  // The look of a busy outlined button, as `disabled` gave it before.
  expect(pressed.className).toContain("aria-disabled:text-muted");
}

/** The line that was above "Try again" is still there, unseen and unread, with the gap below it: its space is kept. */
function expectKept(words: string) {
  const kept = alert().querySelector(".invisible");
  expect(kept?.textContent).toBe(words);
  expect(alert().children).toHaveLength(1);
  expect(alert().className).toContain("mb-3");
  expect(shownLines()).toEqual([]);
}

describe("home's Show more, while it loads", () => {
  // What home has drawn and seen is kept for the visit (USE-154): each test starts a new one.
  beforeEach(() => {
    resetOpened();
  });

  it("keeps focus, is marked busy, and a second press, Space or Enter sends nothing; focus stays on it after the page", async () => {
    const network = server(PAGE([6, 5], "after-5"));
    const user = userEvent.setup();
    home();
    const pressed = button();
    expect(pressed.textContent).toBe("Show more");
    await user.click(pressed);
    expectBusy(pressed);
    // Nothing was above it, so nothing is kept.
    expect(alert().children).toHaveLength(0);

    await user.click(pressed);
    await user.keyboard(" ");
    await user.keyboard("{Enter}");
    expectBusy(pressed);
    expect(network.asked).toEqual(["/api/items?cursor=after-7"]);

    await network.answer();
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6", "Item 5"]);
    expect(button()).toBe(pressed);
    expect(pressed.textContent).toBe("Show more");
    expect(pressed.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(pressed);
  });

  // USE-162: busy is a notice in the pending colour, never red, and fades in
  // as it appears, as "Couldn't load more." does (look A's moment 14).
  it("after a busy answer, says so in one line that fades in, with focus still on Try again", async () => {
    const network = server(BUSY);
    const user = userEvent.setup();
    home();
    const pressed = button();
    await user.click(pressed);
    await network.answer();
    const lines = shownLines();
    expect(lines.map((line) => line.textContent)).toEqual([`Couldn't load more. ${BUSY_MORE_TEXT}`]);
    expect(lines[0].hasAttribute("data-fade-in")).toBe(true);
    expect(lines[0].className).toContain("text-pending");
    expect(lines[0].className).not.toContain("text-danger");
    expect(pressed.textContent).toBe("Try again");
    expect(document.activeElement).toBe(pressed);
  });

  it("after Couldn't load more., keeps the line's space until the answer, which is drawn afresh", async () => {
    const network = server(FAILED, FAILED, PAGE([6], null));
    const user = userEvent.setup();
    home();
    const pressed = button();
    await user.click(pressed);
    await network.answer();
    const failed = shownLines();
    expect(failed.map((line) => line.textContent)).toEqual(["Couldn't load more."]);
    expect(pressed.textContent).toBe("Try again");
    expect(document.activeElement).toBe(pressed);

    await user.click(pressed);
    expectBusy(pressed);
    expectKept("Couldn't load more.");
    await user.keyboard("{Enter}");
    expect(network.asked).toHaveLength(2);

    // The same words again, in a line put in afresh, so a screen reader says them again.
    await network.answer();
    const again = shownLines();
    expect(again.map((line) => line.textContent)).toEqual(["Couldn't load more."]);
    expect(again[0]).not.toBe(failed[0]);
    expect(alert().querySelector(".invisible")).toBeNull();
    expect(button()).toBe(pressed);
    expect(pressed.textContent).toBe("Try again");
    expect(document.activeElement).toBe(pressed);

    // The last page: the row shows above, the line and the button go.
    await user.click(pressed);
    expectKept("Couldn't load more.");
    await network.answer();
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6"]);
    expect(document.querySelector('main [role="alert"]')).toBeNull();
    expect(document.querySelector(LIST_BUTTON)).toBeNull();
  });

  it("after the minute's line, keeps the line's space until the answer, and a page then shows above with the line gone", async () => {
    const network = server(MINUTE, PAGE([6, 5], "after-5"));
    const user = userEvent.setup();
    home();
    const pressed = button();
    await user.click(pressed);
    await network.answer();
    expect(shownLines().map((line) => line.textContent)).toEqual([MINUTE_TEXT]);
    expect(pressed.textContent).toBe("Try again");

    await user.click(pressed);
    expectBusy(pressed);
    expectKept(MINUTE_TEXT);
    await user.click(pressed);
    expect(network.asked).toHaveLength(2);

    await network.answer();
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6", "Item 5"]);
    expect(alert().children).toHaveLength(0);
    expect(button()).toBe(pressed);
    expect(pressed.textContent).toBe("Show more");
    expect(document.activeElement).toBe(pressed);
  });

  it("after the minute's line, gives the day's line focus in the button's place, as before", async () => {
    const network = server(MINUTE, () => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "3600" } }));
    const user = userEvent.setup();
    home();
    await user.click(button());
    await network.answer();
    await user.click(button());
    expectKept(MINUTE_TEXT);

    await network.answer();
    expect(document.activeElement).toBe(dayLine());
    expect(alert().children).toHaveLength(0);
    expect(document.querySelector(LIST_BUTTON)).toBeNull();
  });
});

// Where focus goes when "Show more" goes (USE-240, docs/DESIGN.md, "Where
// focus goes when Show more goes"): to what took its place, only if focus was
// on it, and in the same task, so it never falls to the page.
describe("home's Show more, when its answer takes it away", () => {
  beforeEach(() => {
    resetOpened();
  });

  /** Home with "Show more" pressed and its answer waiting. */
  async function pressed(...answers: (() => Response)[]) {
    const network = server(...answers);
    const user = userEvent.setup();
    home();
    const more = button();
    await user.click(more);
    expect(document.activeElement).toBe(more);
    return { network, user, more };
  }

  it("moves focus to the first new row in the task that draws the last page, and announces nothing new", async () => {
    const { network, more } = await pressed(PAGE([6, 5], null));
    const focused = await focusWhenGone(more, network.release);
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6", "Item 5"]);
    expect(focused).toBe(rowLink(6));
    expect(document.activeElement).toBe(rowLink(6));
    expect(document.querySelector('main [role="alert"]')).toBeNull();
  });

  it("moves focus to the last row when the last page brings none", async () => {
    const { network, more } = await pressed(PAGE([], null));
    const focused = await focusWhenGone(more, network.release);
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7"]);
    expect(focused).toBe(rowLink(7));
    expect(document.activeElement).toBe(rowLink(7));
  });

  it("moves focus to Sign in again in the task that draws it when the answer is signed out, and the message is read out", async () => {
    const { network, more } = await pressed(SIGNED_OUT);
    const focused = await focusWhenGone(more, network.release);
    const signIn = screen.getByRole("link", { name: "Sign in again" });
    expect(focused).toBe(signIn);
    expect(document.activeElement).toBe(signIn);
    expect(shownLines().map((line) => line.textContent)).toEqual(["You've been signed out. Sign in again to see more."]);
  });

  // The day's line is read once (USE-254, docs/DESIGN.md, "Limits", "Focus"):
  // as it takes focus, outside the alert region, or by that region.
  it.each([
    ["on it", () => {}],
    ["on nothing", (more: HTMLElement) => more.blur()],
  ])("moves focus to the day's line in the task that takes it away, when focus is still %s, and no alert says the line too", async (_where, move) => {
    const { network, more } = await pressed(DAY);
    move(more);
    const focused = await focusWhenGone(more, network.release);
    expect(focused).toBe(dayLine());
    expect(document.activeElement).toBe(dayLine());
    expect(dayLine().getAttribute("tabindex")).toBe("-1");
    expect(dayLine().closest('[role="alert"]')).toBeNull();
    expect(alert().children).toHaveLength(0);
    // In the button's place: the region before it is empty, and so not drawn.
    expect(dayLine().previousElementSibling).toBe(alert());
  });

  it("leaves focus on a row it was moved to while it loaded, when the answer is the day's line, which the alert says", async () => {
    const { network, user, more } = await pressed(DAY);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(rowDelete(7));
    const focused = await focusWhenGone(more, network.release);
    expect(focused).toBe(rowDelete(7));
    expect(document.activeElement).toBe(rowDelete(7));
    expect(shownLines()).toEqual([dayLine()]);
    expect(dayLine().hasAttribute("tabindex")).toBe(false);
  });

  it("leaves focus in the search box when a search is cleared and the day's line is back with the list", async () => {
    const { network, user, more } = await pressed(DAY, () => Response.json({ items: [], more: false, owner: OWNER }));
    await focusWhenGone(more, network.release);
    expect(document.activeElement).toBe(dayLine());
    const box = screen.getByRole("textbox", { name: "Search everything you've saved" });
    await user.type(box, "made-up{Enter}");
    await network.answer();
    expect(screen.getByRole("heading", { name: "No matches" })).toBeTruthy();
    await user.clear(box);
    await settle();
    expect(dayLine().textContent).toBeTruthy();
    expect(document.activeElement).toBe(box);
  });

  it("doesn't give the day's line focus when home was left before the answer, and is shown again", async () => {
    const network = server(DAY, FAILED);
    const user = userEvent.setup();
    const at = (mode: "visible" | "hidden") =>
      createElement(Activity, { mode } as ActivityProps, createElement(SaveProvider, null, createElement("main", null, createElement(ItemList, { owner: OWNER, initial: pageOf([9, 8, 7], "after-7"), serverNow: LOADED_AT, importBacklog: null }))));
    const view = render(at("visible"));
    await user.click(button());
    view.rerender(at("hidden"));
    // As the browser does for a control that is no longer drawn.
    (document.activeElement as HTMLElement).blur();
    await network.answer();
    view.rerender(at("visible"));
    await settle();
    expect(dayLine().hasAttribute("tabindex")).toBe(false);
    expect(document.activeElement).not.toBe(dayLine());
  });

  it.each([
    ["the last page", PAGE([6, 5], null)],
    ["signed out", SIGNED_OUT],
  ])("leaves focus where it was moved while it loaded, when the answer is %s", async (_name, answer) => {
    const { network, user, more } = await pressed(answer);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(rowDelete(7));
    const focused = await focusWhenGone(more, network.release);
    expect(focused).toBe(rowDelete(7));
    expect(document.activeElement).toBe(rowDelete(7));
  });
});

// The list can start over while a page loads, as when a link to home brings
// newer rows. The answer then belongs to a list that is gone (USE-256).
describe("home's Show more, when the list starts over while it loads", () => {
  beforeEach(() => {
    resetOpened();
  });

  it.each([
    ["the last page", PAGE([6, 5], null)],
    ["signed out", SIGNED_OUT],
    ["the day's line", DAY],
  ])("drops an answer that is %s, and moves focus neither then nor when the list next changes", async (_name, answer) => {
    const network = server(answer);
    const user = userEvent.setup();
    const at = (minutes: number, initial: ItemsPage) =>
      createElement(SaveProvider, null, createElement("main", null, createElement(ItemList, { owner: OWNER, initial, serverNow: LOADED_AT + minutes * 60_000, importBacklog: null })));
    const view = render(at(0, pageOf([9, 8, 7], "after-7")));
    const more = button();
    await user.click(more);
    expectBusy(more);
    view.rerender(at(1, pageOf([30, 29, 28], "after-28")));
    expect(titles()).toEqual(["Item 30", "Item 29", "Item 28"]);
    expect(button()).toBe(more);
    expect(more.textContent).toBe("Show more");
    expect(document.activeElement).toBe(more);

    await network.answer();
    expect(network.asked).toEqual(["/api/items?cursor=after-7"]);
    expect(titles()).toEqual(["Item 30", "Item 29", "Item 28"]);
    expect(shownLines()).toEqual([]);
    expect(button()).toBe(more);
    expect(more.textContent).toBe("Show more");
    expect(document.activeElement).toBe(more);

    // The person goes on to the search box, and newer rows then take "Show more" away.
    const box = screen.getByRole("textbox", { name: "Search everything you've saved" });
    await user.click(box);
    view.rerender(at(2, pageOf([31, 30, 29], null)));
    await settle();
    expect(titles()).toEqual(["Item 31", "Item 30", "Item 29"]);
    expect(document.querySelector(LIST_BUTTON)).toBeNull();
    expect(document.activeElement).toBe(box);
  });
});

// What a screen reader hears of "Show more" (USE-363, docs/DESIGN.md "Home").
// TalkBack reads "Loading…" from the button only when the press moves focus to
// it, so on a button that had focus the list's own region says it, once the
// answer has taken a second. The same region says that a page has come. What
// TalkBack makes of it is heard on an emulator; these tests check the words
// the region is given, and when.
describe("home's Show more, said", () => {
  const { setTimeout: realSetTimeout } = globalThis;

  beforeEach(() => {
    resetOpened();
    // The events' own time too: it tells a press that moved focus from one on a button that had it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    // React reads an event's time of 0 as none, and gives today's date in its place.
    vi.advanceTimersByTime(1_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** In steps, so that each text the region is given is drawn: `act` draws only the last of its changes. */
  async function wait(ms: number) {
    for (let left = ms; left > 0; left -= REGION_GAP_MS) await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(left, REGION_GAP_MS))));
  }
  /** Longer than anything the region was given takes. */
  const LONG_MS = 4_000;
  /** The next answer, read and drawn, with no time gone by on the page's clock. */
  async function answer(network: ReturnType<typeof server>) {
    await act(async () => {
      network.release();
      await new Promise((resolve) => realSetTimeout(resolve, 20));
    });
  }
  const press = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(button());
    expectBusy(button());
  };
  const region = () => document.querySelector("main section > p[role=status]")!;
  /** Every text the list's region is given from now on. */
  function heard(): string[] {
    const element = region();
    const texts: string[] = [];
    new MutationObserver(() => element.textContent && texts.push(element.textContent)).observe(element, { childList: true, characterData: true, subtree: true });
    return texts;
  }
  const typist = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const page = (mode: "visible" | "hidden") =>
    createElement(
      SaveProvider,
      null,
      createElement(Activity, { mode } as ActivityProps, createElement("main", null, createElement(ItemList, { owner: OWNER, initial: pageOf([9, 8, 7], "after-7"), serverNow: LOADED_AT, importBacklog: null }), createElement(AddControl))),
    );

  it("says nothing of its own for a press that moved focus to the button, and Loading… once for each later press, a second after it", async () => {
    const network = server(PAGE([6], "after-6"), PAGE([5], "after-5"), FAILED, PAGE([4], "after-4"));
    const user = typist();
    home();
    const texts = heard();
    await press(user);
    await wait(LONG_MS);
    expect(texts).toEqual([]);
    await answer(network);
    await wait(REGION_GAP_MS);
    expect(texts).toEqual([MORE_LOADED]);

    // The second press, the third, and one on "Try again" after a failure.
    for (const words of [MORE_LOADED, "", MORE_LOADED]) {
      await wait(LONG_MS);
      texts.length = 0;
      await press(user);
      await wait(LOADING_SAID_AFTER_MS + REGION_GAP_MS - 1);
      expect(texts).toEqual([]);
      await wait(1);
      expect(texts).toEqual([LOADING]);
      await wait(LONG_MS);
      await answer(network);
      // The words are over with the wait, so nobody comes upon them later.
      expect(region().textContent).toBe("");
      await wait(REGION_HOLD_MS + REGION_GAP_MS);
      expect(texts).toEqual(words === "" ? [LOADING] : [LOADING, words]);
      if (words === "") expect(shownLines().map((line) => line.textContent)).toEqual(["Couldn't load more."]);
      expect(document.activeElement).toBe(button());
    }
  });

  it("doesn't say Loading… when the answer comes within a second", async () => {
    const network = server(PAGE([6], "after-6"), PAGE([5], "after-5"));
    const user = typist();
    home();
    await press(user);
    await answer(network);
    await wait(LONG_MS);
    const texts = heard();
    await press(user);
    await wait(LOADING_SAID_AFTER_MS - 1);
    await answer(network);
    await wait(LONG_MS);
    expect(texts).toEqual([MORE_LOADED]);
    // Taken out again: after the button there is nothing to come upon.
    expect(region().textContent).toBe("");
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6", "Item 5"]);
  });

  it("says nothing after the last page, where the first new row takes focus and is read", async () => {
    const network = server(PAGE([6], "after-6"), PAGE([5, 4], null));
    const user = typist();
    home();
    await press(user);
    await answer(network);
    await wait(LONG_MS);
    const texts = heard();
    await press(user);
    await wait(LOADING_SAID_AFTER_MS + REGION_GAP_MS);
    await answer(network);
    expect(document.activeElement).toBe(rowLink(5));
    expect(region().textContent).toBe("");
    await wait(LONG_MS);
    expect(texts).toEqual([LOADING]);
  });

  it("says that the last page has come when focus moved elsewhere while it loaded, as no row takes focus then", async () => {
    const network = server(PAGE([6, 5], null));
    const user = typist();
    home();
    const texts = heard();
    await press(user);
    act(() => rowLink(8).focus());
    await answer(network);
    await wait(LONG_MS);
    expect(document.activeElement).toBe(rowLink(8));
    expect(texts).toEqual([MORE_LOADED]);
  });

  it("says nothing of a list that started over while a page loaded", async () => {
    const network = server(PAGE([6], "after-6"));
    const user = typist();
    const at = (minutes: number, initial: ItemsPage) =>
      createElement(SaveProvider, null, createElement("main", null, createElement(ItemList, { owner: OWNER, initial, serverNow: LOADED_AT + minutes * 60_000, importBacklog: null })));
    const view = render(at(0, pageOf([9, 8, 7], "after-7")));
    const texts = heard();
    await press(user);
    view.rerender(at(1, pageOf([30, 29, 28], "after-28")));
    await answer(network);
    await wait(LONG_MS);
    expect(titles()).toEqual(["Item 30", "Item 29", "Item 28"]);
    expect(texts).toEqual([]);
  });

  it("waits until the add sheet has closed, and then says only that the page has come", async () => {
    const network = server(PAGE([6], "after-6"), PAGE([5], "after-5"));
    const user = typist();
    render(page("visible"));
    await press(user);
    await answer(network);
    await wait(LONG_MS);
    const texts = heard();
    await press(user);
    await user.click(document.querySelector<HTMLButtonElement>("main > button")!);
    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    await wait(LONG_MS);
    expect(texts).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(dialog.open).toBe(false);
    // The page comes while TalkBack may still be landing on the Save button (USE-359).
    await wait(500);
    await answer(network);
    await wait(REGION_HOLD_MS - 500 - 1);
    expect(texts).toEqual([]);
    await wait(1 + REGION_GAP_MS);
    expect(texts).toEqual([MORE_LOADED]);
  });

  it("doesn't say Loading… once a sheet has opened over home, nor when it has closed", async () => {
    const network = server(PAGE([6], "after-6"), PAGE([5], "after-5"));
    const user = typist();
    render(page("visible"));
    await press(user);
    await answer(network);
    await wait(LONG_MS);
    const texts = heard();
    await press(user);
    await user.click(document.querySelector<HTMLButtonElement>("main > button")!);
    const dialog = document.querySelector("dialog")!;
    await wait(LONG_MS);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await wait(LONG_MS);
    expect(button().textContent).toBe("Loading…");
    expect(texts).toEqual([]);
    await answer(network);
    await wait(REGION_GAP_MS);
    expect(texts).toEqual([MORE_LOADED]);
  });

  it("says nothing on a Back to home of a page that came while home was hidden", async () => {
    const network = server(PAGE([6], "after-6"), PAGE([5], "after-5"));
    const user = typist();
    const view = render(page("visible"));
    await press(user);
    await answer(network);
    await wait(LONG_MS);
    const texts = heard();
    await press(user);
    await act(async () => view.rerender(page("hidden")));
    await answer(network);
    await wait(LONG_MS);
    // Home asks for its first page again as it is shown, and gets no answer here.
    await act(async () => view.rerender(page("visible")));
    await wait(LONG_MS);
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6", "Item 5"]);
    expect(texts).toEqual([]);
  });
});

// A line drawn above "Try again" never leaves it under the floating Save
// button (USE-258, docs/DESIGN.md "Save button"). happy-dom has no layout, so
// these tests put the button on screen or below it, say whether the page keeps
// the Save button's room, and check the call that moves the page: when it is
// made, with what, and when it isn't. Where the page lands is checked in
// Chrome, in tests/built/try-again-clear.test.ts.
describe("home's Show more, when a line above Try again would push it under the floating Save button", () => {
  const ROOM_QUERY = "(width < 48rem)";
  let phone = true;
  let moves: { options: unknown; lines: (string | null)[]; label: string | null; focused: boolean }[] = [];

  beforeEach(() => {
    resetOpened();
    phone = true;
    moves = [];
    document.documentElement.setAttribute("data-floating-save", "");
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ matches: query === ROOM_QUERY && phone, media: query }) as MediaQueryList);
  });
  afterEach(() => {
    document.documentElement.removeAttribute("data-floating-save");
    vi.restoreAllMocks();
  });

  /** Home with "Show more" at `top` in the window, which is `window.innerHeight` tall, and every move of the page recorded with what was drawn then. */
  async function pressed(top: number, ...answers: (() => Response)[]) {
    const network = server(...answers);
    const user = userEvent.setup();
    home();
    const more = button();
    vi.spyOn(more, "getBoundingClientRect").mockImplementation(() => DOMRect.fromRect({ x: 16, y: top, width: 120, height: 44 }));
    more.scrollIntoView = (options?: boolean | ScrollIntoViewOptions) => {
      moves.push({ options, lines: shownLines().map((line) => line.textContent), label: more.textContent, focused: document.activeElement === more });
    };
    await user.click(more);
    expect(document.activeElement).toBe(more);
    return { network, user, more };
  }

  const ON_SCREEN = () => window.innerHeight - 30;
  const MOVE = { block: "nearest", inline: "nearest", behavior: "instant" };

  it.each([
    ["Couldn't load more.", FAILED, "Couldn't load more."],
    ["the minute's line", MINUTE, MINUTE_TEXT],
  ])("moves the page once, just enough and with no animation, in the task that draws %s, with focus still on Try again", async (_name, answer, words) => {
    const { network, more } = await pressed(ON_SCREEN(), answer);
    await network.answer();
    expect(moves).toEqual([{ options: MOVE, lines: [words], label: "Try again", focused: true }]);
    expect(document.activeElement).toBe(more);
  });

  it("moves the page in the task that draws the line, before anything can be painted", async () => {
    const { network } = await pressed(ON_SCREEN(), FAILED);
    // As in tests/focus-when-gone.ts: the answer is drawn outside `act`, and
    // mutation records come in a microtask, after the task that drew it.
    const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    globals.IS_REACT_ACT_ENVIRONMENT = false;
    let observer: MutationObserver | undefined;
    try {
      const movesWhenDrawn = new Promise<number>((resolve) => {
        observer = new MutationObserver(() => {
          if (shownLines().some((line) => line.textContent === "Couldn't load more.")) resolve(moves.length);
        });
        observer.observe(document, { childList: true, subtree: true, characterData: true });
      });
      network.release();
      expect(await movesWhenDrawn).toBe(1);
    } finally {
      observer?.disconnect();
      globals.IS_REACT_ACT_ENVIRONMENT = true;
    }
    await settle();
    expect(moves).toHaveLength(1);
  });

  it("moves the page when focus is on nothing, as after a tap on an iPhone", async () => {
    const { network, more } = await pressed(ON_SCREEN(), FAILED);
    more.blur();
    expect(document.activeElement).toBe(document.body);
    await network.answer();
    expect(moves).toEqual([{ options: MOVE, lines: ["Couldn't load more."], label: "Try again", focused: false }]);
    expect(document.activeElement).toBe(document.body);
  });

  it("moves the page again when a press of Try again is answered by the minute's line", async () => {
    const { network, user, more } = await pressed(ON_SCREEN(), FAILED, MINUTE);
    await network.answer();
    await user.click(more);
    await network.answer();
    expect(moves).toEqual([
      { options: MOVE, lines: ["Couldn't load more."], label: "Try again", focused: true },
      { options: MOVE, lines: [MINUTE_TEXT], label: "Try again", focused: true },
    ]);
  });

  it("leaves the page as it is when focus moved elsewhere while the answer was awaited (as in USE-254)", async () => {
    const { network, user } = await pressed(ON_SCREEN(), FAILED);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(rowDelete(7));
    await network.answer();
    expect(shownLines().map((line) => line.textContent)).toEqual(["Couldn't load more."]);
    expect(moves).toEqual([]);
    expect(document.activeElement).toBe(rowDelete(7));
  });

  it.each([
    ["below the screen", () => window.innerHeight],
    ["above the screen", () => -44],
  ])("leaves the page as it is when Try again was %s as the answer came", async (_name, top) => {
    const { network } = await pressed(top(), FAILED);
    await network.answer();
    expect(shownLines().map((line) => line.textContent)).toEqual(["Couldn't load more."]);
    expect(moves).toEqual([]);
  });

  it("moves the page when only the top of Try again was on screen as the answer came", async () => {
    const { network } = await pressed(window.innerHeight - 1, FAILED);
    await network.answer();
    expect(moves).toHaveLength(1);
  });

  it("leaves the page as it is from 48rem, where the floating Save button is hidden", async () => {
    phone = false;
    const { network } = await pressed(ON_SCREEN(), FAILED);
    await network.answer();
    expect(moves).toEqual([]);
    expect(window.matchMedia).toHaveBeenCalledWith(ROOM_QUERY);
  });

  it("leaves the page as it is when no floating Save button is drawn", async () => {
    document.documentElement.removeAttribute("data-floating-save");
    const { network } = await pressed(ON_SCREEN(), FAILED);
    await network.answer();
    expect(moves).toEqual([]);
  });

  it.each([
    ["a page that isn't the last", PAGE([6, 5], "after-5")],
    ["the last page", PAGE([6, 5], null)],
    ["signed out", SIGNED_OUT],
    ["the day's line", DAY],
  ])("leaves the page as it is for %s, as before", async (_name, answer) => {
    const { network } = await pressed(ON_SCREEN(), answer);
    await network.answer();
    expect(moves).toEqual([]);
  });
});

// The out-of-date notice on home (USE-248, docs/DESIGN.md "Out-of-date
// notice"). Focus that went with the list moves to the notice's heading in the
// task that puts the notice up, and the heading is read with the paragraph as
// its description, so the notice is no alert as well: nothing is said twice.
// Focus moved to the wordmark meanwhile stays there, and the notice is an
// alert. Behind the add sheet the notice waits, and its heading takes focus as
// the sheet closes.
describe("the out-of-date notice on home", () => {
  const PARAGRAPH = "You're signed in to a different account now. Reload to see that account's items.";
  // The add sheet's own words for it, and its Reload.
  const SHEET_SAID = "This tab is signed in to a different account now. Copy your text, then reload.Reload";

  beforeEach(() => {
    resetOpened();
  });

  /** Home as the app draws it: the top bar, then the list and the add control after it. */
  function wholeHome(list: ReactNode = createElement(ItemList, { owner: OWNER, initial: pageOf([9, 8, 7], "after-7"), serverNow: LOADED_AT, importBacklog: null }), initial?: SaveState) {
    render(createElement(SaveProvider, { initial }, createElement(HomeTopBar), createElement("main", null, list, createElement(AddControl))));
  }

  const heading = () => screen.getByRole("heading", { name: "This tab is out of date" });
  /** What a screen reader is told in the task that puts the notice up: where focus is, and the notice if it is an alert. */
  const told = () => ({ focused: document.activeElement, alert: document.querySelector("main section[role='alert']") });

  /** Focused on its heading, which is described by the paragraph, and no alert besides. */
  function expectReadFromHeading(focused: Element | null, added = "") {
    const own = heading();
    expect(focused).toBe(own);
    expect(document.activeElement).toBe(own);
    expect(screen.getByRole("heading", { name: "This tab is out of date", description: PARAGRAPH + added })).toBe(own);
    expect(own.getAttribute("tabindex")).toBe("-1");
    expect(own.closest("section")?.hasAttribute("role")).toBe(false);
    // No alert on the page has words. A closed add sheet's region keeps what it said while the sheet slides
    // away (USE-311), inert there, so nothing in it is read: the built sheet-motion test checks that.
    for (const region of document.querySelectorAll('[role="alert"]')) {
      const leaving = region.closest("dialog:not([open])") !== null;
      expect(leaving ? ["", SHEET_SAID] : [""]).toContain(region.textContent);
    }
  }

  /** The add sheet opened from the floating Save, with a note typed and its Save pressed: the save is on its way. */
  async function saveNote(user: ReturnType<typeof userEvent.setup>) {
    await user.click(document.querySelector<HTMLButtonElement>("main > button")!);
    const dialog = document.querySelector("dialog")!;
    await user.keyboard("a made-up note");
    const save = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await user.click(save);
    return { dialog, save };
  }

  it("after Show more: focus is on its heading from the task that puts it up, it is read from there once, and Tab then reaches Reload", async () => {
    const network = server(ACCOUNT_CHANGED);
    const user = userEvent.setup();
    wholeHome();
    const more = button();
    await user.click(more);
    expect(document.activeElement).toBe(more);
    expectReadFromHeading(await focusWhenGone(more, network.release));
    // The top bar keeps only the wordmark.
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Tuckaway"]);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Reload" }));
  });

  it("after a search, with focus in the search box: focus is on its heading from the task that puts it up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const network = server(ACCOUNT_CHANGED);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      wholeHome();
      const box = screen.getByRole("textbox", { name: "Search everything you've saved" });
      await user.type(box, "made-up words");
      act(() => void vi.advanceTimersByTime(SEARCH_PAUSE_MS));
      expect(network.asked).toEqual(["/api/search"]);
      expect(document.activeElement).toBe(box);
      expectReadFromHeading(await focusWhenGone(box, network.release));
    } finally {
      vi.useRealTimers();
    }
  });

  it("after Show more, with focus moved to the wordmark while it waited: focus stays there, and the notice is an alert from the task that puts it up", async () => {
    const network = server(ACCOUNT_CHANGED);
    const user = userEvent.setup();
    wholeHome();
    const more = button();
    await user.click(more);
    const wordmark = screen.getByRole("link", { name: "Tuckaway" });
    wordmark.focus();
    const seen = await whenGone(more, network.release, told);
    expect(seen.focused).toBe(wordmark);
    expect(seen.alert).toBe(heading().closest("section"));
    expect(document.activeElement).toBe(wordmark);
    expect(screen.getByRole("alert").textContent).toContain(PARAGRAPH);
  });

  // Since USE-172 the sheet closes at the tap for a note too, as for an image
  // below, so the notice goes up with the sheet closed and the sheet comes
  // back over it.
  it("after the add sheet's Save: comes up with focus on its heading, then waits behind the sheet that comes back, with focus kept in the sheet and no alert", async () => {
    const network = server(ACCOUNT_CHANGED);
    const user = userEvent.setup();
    wholeHome();
    const { dialog } = await saveNote(user);
    const floating = document.querySelector<HTMLButtonElement>("main > button")!;
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(floating);
    const seen = await whenGone(floating, network.release, told);
    expect(seen).toEqual({ focused: heading(), alert: null });
    // The sheet comes back with the note in it, and says it in its own words.
    expect(dialog.open).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(within(dialog).getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" }).value).toBe("a made-up note");
    expect(within(dialog).getByRole("alert").textContent).toContain("This tab is signed in to a different account now. Copy your text, then reload.");
    expect(heading().closest("section")?.hasAttribute("role")).toBe(false);
  });

  it.each([
    ["the close button", (dialog: HTMLDialogElement) => within(dialog).getByRole("button", { name: "Close" }).click()],
    // As Chrome answers Escape on a modal dialog: `cancel` first, which the sheet takes over.
    ["Escape", (dialog: HTMLDialogElement) => dialog.dispatchEvent(new Event("cancel", { cancelable: true }))],
  ])("after the add sheet's Save, takes focus on its heading in the task that closes the sheet by %s", async (_way, close) => {
    const network = server(ACCOUNT_CHANGED);
    const user = userEvent.setup();
    wholeHome();
    const { dialog } = await saveNote(user);
    await network.answer();
    // The sheet's message and Reload stay while it slides away (USE-311), so the task that closes it is the dialog's.
    const reload = within(dialog).getByRole("button", { name: "Reload" });
    const focused = await focusWhenClosed(dialog, () => close(dialog));
    expect(dialog.open).toBe(false);
    expect(reload.isConnected).toBe(true);
    expectReadFromHeading(focused);
  });

  // A row's Delete can find it too, with something from this visit not saved:
  // the sheet brings that back over the notice (USE-365).
  const byButton = (dialog: HTMLDialogElement) => within(dialog).getByRole("button", { name: "Close" }).click();
  it.each([
    ["the close button", "home", byButton],
    ["Back", "home", (dialog: HTMLDialogElement) => dialog.dispatchEvent(new Event("cancel", { cancelable: true }))],
    ["a tap on the scrim", "home", (dialog: HTMLDialogElement) => dialog.click()],
    ["the close button", "Couldn't load your items", byButton],
  ])("after a row's Delete, with a note that wasn't saved: focus goes to the sheet that comes back, never to the page, and as it closes by %s the heading says the item wasn't deleted (%s)", async (_way, where, close) => {
    const network = server(FAILED, ACCOUNT_CHANGED);
    const user = userEvent.setup();
    if (where === "home") wholeHome();
    else wholeHome(createElement(LoadError, { owner: OWNER, serverNow: LOADED_AT }), { ...INITIAL_SAVE_STATE, owner: OWNER, added: pageOf([8], null).items });
    const { dialog } = await saveNote(user);
    await network.answer();
    expect(screen.getByText("Not saved")).toBeDefined();
    await user.click(rowDelete(8));
    const confirm = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" });
    await user.click(confirm);
    expect(document.activeElement).toBe(confirm);

    // Where focus is after each change of the page from here on.
    const held: (Element | null)[] = [];
    const watch = new MutationObserver(() => held.push(document.activeElement));
    watch.observe(document, { attributes: true, childList: true, subtree: true });
    const seen = await whenGone(confirm, network.release, told);
    expect(network.asked).toHaveLength(2);
    expect([heading(), within(dialog).getByRole("textbox", { name: "Link or note" })]).toContain(seen.focused);
    expect(dialog.open).toBe(true);
    const field = within(dialog).getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" });
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("a made-up note");
    expect(within(dialog).getByRole("alert").textContent).toBe(SHEET_SAID);
    expect(heading().closest("section")?.hasAttribute("role")).toBe(false);

    const focused = await focusWhenClosed(dialog, () => close(dialog));
    watch.disconnect();
    expect(dialog.open).toBe(false);
    expectReadFromHeading(focused, " This item wasn't deleted.");
    expect(held).not.toHaveLength(0);
    expect(held).not.toContain(document.body);
  });

  // The sheet that was opened again by its Save button, which goes with the
  // screen, has nothing to give focus back to when the last sheet closes.
  it("after a save still on its way finds it while the sheet is open again: focus stays in the sheet, moves to the next sheet's field, and to the heading as the last closes", async () => {
    const network = server(ACCOUNT_CHANGED);
    const user = userEvent.setup();
    wholeHome();
    const { dialog } = await saveNote(user);
    await user.click(document.querySelector<HTMLButtonElement>("main > button")!);
    const field = () => within(dialog).getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" });
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(field());

    await network.answer();
    // The notice is up behind the sheet, and the Save button that opened it has gone.
    expect(document.querySelector("main > button")).toBeNull();
    expect(document.activeElement).toBe(field());
    expect(heading().closest("section")?.hasAttribute("role")).toBe(false);

    const close = within(dialog).getByRole("button", { name: "Close" });
    expect(await focusWhenGone(close, () => close.click())).toBe(field());
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up note");

    // "Reload" is in the last sheet only. Its controls stay while it slides away (USE-311), so what counts is the sheet closing.
    expect(within(dialog).queryByRole("button", { name: "Reload" })).not.toBeNull();
    const focused = await focusWhenClosed(dialog, () => within(dialog).getByRole("button", { name: "Close" }).click());
    expect(dialog.open).toBe(false);
    expectReadFromHeading(focused);
  });

  describe("after an image's save, answered once the sheet has closed", () => {
    beforeEach(() => {
      shrink.waiting.length = 0;
      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:made-for-this-draft");
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("has focus on its heading from the task that puts it up, and again as the sheet that came back over it closes", async () => {
      const network = server(ACCOUNT_CHANGED);
      const user = userEvent.setup();
      wholeHome();
      const floating = document.querySelector<HTMLButtonElement>("main > button")!;
      await user.click(floating);
      const dialog = document.querySelector("dialog")!;
      const picker = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
      // The browser's own file dialog is not opened.
      vi.spyOn(picker, "click").mockImplementation(() => {});
      await user.click(screen.getByRole("button", { name: "Choose an image" }));
      fireEvent.change(picker, { target: { files: [new File(["x"], "photo.jpg", { type: "image/jpeg" })] } });
      await act(async () => {
        shrink.waiting.shift()?.({ blob: new Blob(["x"], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10, small: null });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await user.click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!);
      // The sheet closes as the upload starts, and Save has focus again.
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(floating);
      expect(network.asked).toHaveLength(1);

      // Save goes with the page, so focus doesn't fall to the page in between.
      expect(await focusWhenGone(floating, network.release)).toBe(heading());
      // The sheet comes back with what was in it, and says it in its own words.
      expect(dialog.open).toBe(true);
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(within(dialog).getByRole("alert").textContent).toContain("This tab is signed in to a different account now. Copy your text, then reload.");

      expectReadFromHeading(await focusWhenClosed(dialog, () => within(dialog).getByRole("button", { name: "Close" }).click()));
    });
  });
  // A page the router keeps hidden after Back can show the notice too.
  it("after the add sheet closes, focus goes to the heading that can be seen, not to one on a page the router keeps hidden", async () => {
    const network = server(ACCOUNT_CHANGED);
    const user = userEvent.setup();
    // The hidden page comes before home in the document, so its notice is found first.
    render(
      createElement(
        SaveProvider,
        null,
        createElement(HomeTopBar),
        createElement(Activity, { mode: "hidden" } as ActivityProps, createElement("main", null, createElement(ItemList, { owner: OWNER, initial: pageOf([1], null), serverNow: LOADED_AT, importBacklog: null }))),
        createElement("main", null, createElement(ItemList, { owner: OWNER, initial: pageOf([9, 8, 7], "after-7"), serverNow: LOADED_AT, importBacklog: null }), createElement(AddControl)),
      ),
    );
    await user.click(document.querySelector<HTMLButtonElement>("main > button")!);
    const dialog = document.querySelector("dialog")!;
    await user.keyboard("a made-up note");
    await user.click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    await network.answer();
    const headings = [...document.querySelectorAll<HTMLElement>("main [data-stale-heading]")];
    expect(headings.map((heading) => heading.checkVisibility())).toEqual([false, true]);
    const focused = await focusWhenClosed(dialog, () => within(dialog).getByRole("button", { name: "Close" }).click());
    expect(dialog.open).toBe(false);
    expect(focused).toBe(headings[1]);
    expect(document.activeElement).toBe(headings[1]);
  });
});
