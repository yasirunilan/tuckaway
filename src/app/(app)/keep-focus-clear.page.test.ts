import { act, render, screen } from "@testing-library/react";
import { Activity, createElement, useLayoutEffect, useState, type ActivityProps, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { noteSeen, resetOpened } from "@/lib/items/opened";
import { toListItem, type ItemsPage, type ListItem } from "@/lib/items/summary";
import { startSearch } from "@/lib/search/state";
import type { SearchItem } from "@/lib/search/types";

import { AddControl } from "./add-control";
import { ItemList } from "./item-list";
import { KeepFocusClearOfSave } from "./keep-focus-clear";
import { SaveProvider } from "./save-provider";

// Anything drawn taller above the focused control on home never leaves it
// under the floating Save button (USE-297, docs/DESIGN.md "Save button"):
// a row added at the top when home reads its first page again after Back, a
// notice above the list, and a notice above search results. happy-dom has no
// layout, so these tests place each row from what is drawn above it, say
// whether the page keeps the Save button's room, and check the call that
// moves the page: when it is made, on what, with what, and when it isn't.
// Where the page lands is checked in Chrome, in
// tests/built/added-above-clear.test.ts.

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const LOADED_AT = Date.parse("2026-12-05T13:00:00Z");
const ROOM_QUERY = "(width < 48rem)";
const MOVE = { block: "nearest", inline: "nearest", behavior: "instant" };
const ALLOWANCE = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2026-12-24T00:00:00.000Z", reached: true };
const NOTICE_WORDS = /^Images are paused until /;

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

const pageOf = (ns: number[], nextCursor: string | null = null): ItemsPage => ({ items: ns.map(item), nextCursor });
const firstPage = (page: ItemsPage, more: Record<string, unknown> = {}) => () => Response.json({ ...page, importBacklog: null, budget: null, owner: OWNER, ...more });
const found = (n: number): SearchItem => ({ ...item(n), titleFrom: "title", match: { in: ["title"], meaning: false, loose: false } });
const RESULTS = { search: { ...startSearch(OWNER), text: "made-up", view: { kind: "results" as const, query: "made-up", items: [found(3), found(2), found(1)], more: false } } };

type ListProps = ComponentProps<typeof ItemList>;
const HOME: ListProps = { owner: OWNER, initial: pageOf([3, 2, 1]), serverNow: LOADED_AT, importBacklog: null };

/** Home as the router holds it, with the sheet drawn after the list, as on the page. */
function home(mode: "visible" | "hidden", props: Partial<ListProps> = {}) {
  const main = createElement("main", null, createElement(ItemList, { ...HOME, ...props }), createElement(AddControl));
  return createElement(SaveProvider, null, createElement(Activity, { mode } as ActivityProps, main));
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));

/** A server that answers each request with the next of `answers`, when they are let go. */
function server(...answers: (() => Response)[]) {
  const waiting: (() => void)[] = [];
  vi.stubGlobal("fetch", () => {
    const answer = answers.shift();
    return new Promise<Response>((resolve, reject) => waiting.push(() => (answer ? resolve(answer()) : reject(new TypeError("Failed to fetch")))));
  });
  return {
    async answer() {
      waiting.shift()?.();
      await settle();
    },
    /** The next answer, sent outside `act`. */
    release() {
      waiting.shift()?.();
    },
  };
}

const rowLinks = () => [...document.querySelectorAll<HTMLAnchorElement>('main li a[href^="/items/"]')];
const rowLink = (n: number) => document.querySelector<HTMLAnchorElement>(`main li a[href="/items/${item(n).id}"]`)!;
const titles = () => rowLinks().map((link) => link.textContent?.replace("Note: ", ""));
const noticeShown = () => screen.queryByText(NOTICE_WORDS) !== null;

// Where things are drawn, in px from the window's top: each row 85px below
// the one before, "Show more" where the next row would be, all of them 120px
// lower while the image allowance's notice is drawn above them, and the
// search box at the top, which nothing moves.
const ROW = 85;
const NOTICE = 120;
let firstRowTop = 0;

function placed(this: Element): DOMRect {
  if (this instanceof HTMLInputElement) return DOMRect.fromRect({ x: 16, y: 12, width: 288, height: 52 });
  const index = this.matches("main section button") ? rowLinks().length : rowLinks().indexOf(this as HTMLAnchorElement);
  if (index < 0) return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
  return DOMRect.fromRect({ x: 16, y: firstRowTop + (noticeShown() ? NOTICE : 0) + ROW * index, width: 288, height: 60 });
}

type Move = { on: string | null | undefined; options: unknown; titles: (string | undefined)[]; notice: boolean; focused: boolean };
let moves: Move[] = [];
let phone = true;

beforeEach(() => {
  resetOpened();
  moves = [];
  phone = true;
  firstRowTop = 0;
  document.documentElement.setAttribute("data-floating-save", "");
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ matches: query === ROOM_QUERY && phone, media: query }) as MediaQueryList);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(placed);
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element, options?: boolean | ScrollIntoViewOptions) {
    moves.push({ on: this.textContent?.replace("Note: ", ""), options, titles: titles(), notice: noticeShown(), focused: document.activeElement === this });
  });
});
afterEach(() => {
  document.documentElement.removeAttribute("data-floating-save");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Home drawn, left and shown again by Back, with its first page asked for again and not yet answered. */
async function backTo(props: Partial<ListProps>, ...answers: (() => Response)[]) {
  const network = server(...answers);
  const view = render(home("visible", props));
  await settle();
  view.rerender(home("hidden", props));
  await settle();
  view.rerender(home("visible", props));
  await settle();
  return network;
}

/** The answer's change, by name: a row saved elsewhere at the top, or the image allowance's notice above the rows. */
const CHANGES = {
  "a row added at the top": firstPage(pageOf([4, 3, 2, 1])),
  "a notice above the list": firstPage(pageOf([3, 2, 1]), { dataBudget: ALLOWANCE }),
} as const;

describe("home's focused row, when what home reads again after Back is drawn above it", () => {
  // The last of three rows, its top 40px above the window's bottom: on screen, near the Save button.
  const NEAR_BOTTOM = () => window.innerHeight - 40 - 2 * ROW;

  it.each(Object.entries(CHANGES))("moves the page once, just enough and with no animation, for %s, with focus still on the row", async (name, answer) => {
    firstRowTop = NEAR_BOTTOM();
    const network = await backTo({}, answer);
    rowLink(1).focus();
    await network.answer();
    const row = name === "a row added at the top";
    expect(titles()).toEqual(row ? ["Item 4", "Item 3", "Item 2", "Item 1"] : ["Item 3", "Item 2", "Item 1"]);
    expect(noticeShown()).toBe(!row);
    expect(moves).toEqual([{ on: "Item 1", options: MOVE, titles: titles(), notice: !row, focused: true }]);
    expect(document.activeElement).toBe(rowLink(1));
  });

  it("moves the page for a notice above search results, with focus still on the result", async () => {
    firstRowTop = NEAR_BOTTOM();
    const network = await backTo(RESULTS, CHANGES["a notice above the list"]);
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    rowLink(1).focus();
    await network.answer();
    expect(noticeShown()).toBe(true);
    expect(moves).toEqual([{ on: "Item 1", options: MOVE, titles: ["Item 3", "Item 2", "Item 1"], notice: true, focused: true }]);
  });

  it("moves the page in the task that draws the change, before anything can be painted", async () => {
    firstRowTop = NEAR_BOTTOM();
    const network = await backTo({}, CHANGES["a row added at the top"]);
    rowLink(1).focus();
    // As in tests/focus-when-gone.ts: the answer is drawn outside `act`, and
    // mutation records come in a microtask, after the task that drew it.
    const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    globals.IS_REACT_ACT_ENVIRONMENT = false;
    let observer: MutationObserver | undefined;
    try {
      const movesWhenDrawn = new Promise<number>((resolve) => {
        observer = new MutationObserver(() => {
          if (titles().includes("Item 4")) resolve(moves.length);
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

  it("moves the page when the change pushes the row from the screen's bottom edge to below it", async () => {
    // Only the row's top 1px is on screen before the notice, and none of it after (docs/DESIGN.md: on screen before the change).
    firstRowTop = window.innerHeight - 1 - 2 * ROW;
    const network = await backTo({}, CHANGES["a notice above the list"]);
    rowLink(1).focus();
    await network.answer();
    expect(placed.call(rowLink(1)).top).toBeGreaterThan(window.innerHeight);
    expect(moves.map((move) => move.on)).toEqual(["Item 1"]);
  });

  it.each(Object.entries(CHANGES))("leaves the page as it is for %s when the row was below the screen", async (_name, answer) => {
    firstRowTop = window.innerHeight - 2 * ROW;
    const network = await backTo({}, answer);
    rowLink(1).focus();
    await network.answer();
    expect(moves).toEqual([]);
    expect(document.activeElement).toBe(rowLink(1));
  });

  it.each(Object.entries(CHANGES))("leaves the page as it is for %s when focus is on nothing", async (_name, answer) => {
    firstRowTop = NEAR_BOTTOM();
    const network = await backTo({}, answer);
    expect(document.activeElement).toBe(document.body);
    await network.answer();
    expect(moves).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });

  it.each(Object.entries(CHANGES))("leaves the page as it is for %s when focus is in the search box above it", async (_name, answer) => {
    firstRowTop = NEAR_BOTTOM();
    const network = await backTo({}, answer);
    const box = screen.getByRole<HTMLInputElement>("textbox", { name: "Search everything you've saved" });
    box.focus();
    await network.answer();
    expect(moves).toEqual([]);
    expect(document.activeElement).toBe(box);
  });

  it("leaves the page as it is when the answer changes nothing above the row", async () => {
    firstRowTop = NEAR_BOTTOM();
    const network = await backTo({}, firstPage(pageOf([3, 2, 1])));
    rowLink(1).focus();
    await network.answer();
    expect(moves).toEqual([]);
  });

  it.each([
    ["from 48rem, where the floating Save button is hidden", () => (phone = false)],
    ["when no floating Save button is drawn", () => document.documentElement.removeAttribute("data-floating-save")],
  ])("leaves the page as it is %s", async (_name, hide) => {
    firstRowTop = NEAR_BOTTOM();
    const network = await backTo({}, CHANGES["a row added at the top"]);
    // After home is drawn: the sheet marks the page as it is drawn.
    hide();
    rowLink(1).focus();
    await network.answer();
    expect(titles()).toEqual(["Item 4", "Item 3", "Item 2", "Item 1"]);
    expect(moves).toEqual([]);
  });
});

describe("home's Show more, when its answer brings rows in above it", () => {
  it("leaves the page as it is when more pages follow, with focus still on it: the rows are the ones asked for", async () => {
    // "Show more" 40px above the window's bottom, under the three rows.
    firstRowTop = window.innerHeight - 40 - 3 * ROW;
    const network = server(firstPage(pageOf([2, 1], "after-1")));
    render(home("visible", { initial: pageOf([5, 4, 3], "after-3") }));
    const more = screen.getByRole("button", { name: "Show more" });
    more.focus();
    act(() => more.click());
    await network.answer();
    expect(titles()).toEqual(["Item 5", "Item 4", "Item 3", "Item 2", "Item 1"]);
    // Pushed below the screen by the two rows, with focus still on it.
    expect(placed.call(more).top).toBeGreaterThan(window.innerHeight);
    expect(document.activeElement).toBe(more);
    expect(more.textContent).toBe("Show more");
    expect(moves).toEqual([]);
  });
});

// The rule is about any change of height above the focused control, not only
// a row or a notice added (po111's ruling on USE-297): a row above that grows,
// as rows will when their titles fill in (USE-172), and one that shrinks. The
// component alone, beside a line above a button that grows or shrinks.
describe("the room kept for the focused control, around anything drawn above it", () => {
  const LINE = 24;

  function Grows({ lines }: { lines: number }) {
    return createElement("div", null, createElement("p", { "data-lines": lines }, "Made-up words"), createElement("button", { type: "button" }, "Below"));
  }
  function Holder() {
    const [lines, setLines] = useState(1);
    return createElement(
      "div",
      null,
      createElement(Grows, { lines }),
      createElement("button", { type: "button", onClick: () => setLines((count) => count + 1) }, "Grow"),
      createElement("button", { type: "button", onClick: () => setLines((count) => count - 1) }, "Shrink"),
      // Drawn beside what changes, as on home.
      createElement(KeepFocusClearOfSave),
    );
  }
  // The button below the line, 40px above the window's bottom while the line is one line long.
  const below = () => screen.getByRole("button", { name: "Below" });
  const lines = () => Number(document.querySelector("p")!.dataset.lines);

  beforeEach(() => {
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      if (this !== below()) return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
      return DOMRect.fromRect({ x: 16, y: window.innerHeight - 84 + LINE * (lines() - 1), width: 120, height: 44 });
    });
  });

  it("moves the page when a line above the focused control grows", () => {
    render(createElement(Holder));
    below().focus();
    // A press by script, which leaves focus where it is, as a title filling in on its own would.
    act(() => screen.getByRole("button", { name: "Grow" }).click());
    expect(lines()).toBe(2);
    expect(document.activeElement).toBe(below());
    expect(moves).toEqual([{ on: "Below", options: MOVE, titles: [], notice: false, focused: true }]);
  });

  it("leaves the page as it is when a line above it gets shorter", () => {
    render(createElement(Holder));
    act(() => screen.getByRole("button", { name: "Grow" }).click());
    below().focus();
    act(() => screen.getByRole("button", { name: "Shrink" }).click());
    expect(lines()).toBe(1);
    expect(document.activeElement).toBe(below());
    expect(moves).toEqual([]);
  });
});

// The control was wholly above the screen when the change came: scrolled past,
// so off screen (USE-297's "Done when" 3). Chrome's anchoring holds such a row
// where it is; happy-dom has none, so the row is drawn lower by the change, as
// it would be without anchoring, and only the component's own check keeps the
// page still.
describe("home's focused row, when it was above the screen", () => {
  it.each(Object.entries(CHANGES))("leaves the page as it is for %s when the row was wholly above the screen", async (_name, answer) => {
    // The last of three rows, its bottom edge at the window's top.
    firstRowTop = -2 * ROW - 60;
    const network = await backTo({}, answer);
    rowLink(1).focus();
    expect(placed.call(rowLink(1)).bottom).toBe(0);
    await network.answer();
    expect(placed.call(rowLink(1)).top).toBeGreaterThan(0);
    expect(moves).toEqual([]);
    expect(document.activeElement).toBe(rowLink(1));
  });
});

// The change that draws something taller above the focused control also moves
// focus elsewhere, in the same commit. The control that had focus is not moved
// into view (docs/DESIGN.md: only while focus is still on it).
describe("the room kept for the focused control, when focus moves in the same change", () => {
  const LINE = 24;

  function Grows({ lines }: { lines: number }) {
    useLayoutEffect(() => {
      if (lines > 1) document.querySelector<HTMLButtonElement>("#elsewhere")?.focus();
    }, [lines]);
    return createElement("div", null, createElement("p", { "data-lines": lines }, "Made-up words"), createElement("button", { type: "button" }, "Below"));
  }
  function Holder() {
    const [lines, setLines] = useState(1);
    return createElement(
      "div",
      null,
      createElement("button", { type: "button", id: "elsewhere" }, "Elsewhere"),
      createElement(Grows, { lines }),
      createElement("button", { type: "button", onClick: () => setLines((count) => count + 1) }, "Grow"),
      createElement(KeepFocusClearOfSave),
    );
  }
  const below = () => screen.getByRole("button", { name: "Below" });
  const lines = () => Number(document.querySelector("p")!.dataset.lines);

  beforeEach(() => {
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      if (this !== below()) return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
      return DOMRect.fromRect({ x: 16, y: window.innerHeight - 84 + LINE * (lines() - 1), width: 120, height: 44 });
    });
  });

  it("leaves the page as it is when the change that grows a line above the focused control also moves focus elsewhere", () => {
    render(createElement(Holder));
    below().focus();
    act(() => screen.getByRole("button", { name: "Grow" }).click());
    expect(lines()).toBe(2);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Elsewhere" }));
    expect(moves).toEqual([]);
  });
});

// USE-336: a waiting row fills in by itself through the overlay the item page
// feeds (`noteSeen`), so home draws again and the row grows, above the
// focused row or as the focused row itself. Here each row is placed from what
// it draws: its title's lines (two when it is long), then its metadata line's
// (two when "Not analyzed" joins it), so a row grows by its title or by its
// metadata line alone.
describe("home's focused control, when a waiting row fills in by itself (USE-336)", () => {
  const LINE = 22;
  const META = 20;
  const titleLines = (li: Element) => ((li.querySelector("p")?.textContent?.length ?? 0) > 40 ? 2 : 1);
  const metaLines = (li: Element) => (li.textContent?.includes("Not analyzed") ? 2 : 1);
  const heightOf = (li: Element) => 14 + LINE * titleLines(li) + 4 + META * metaLines(li) + 14;
  const rows = () => [...document.querySelectorAll("main li")];

  function grown(this: Element): DOMRect {
    if (this instanceof HTMLInputElement) return DOMRect.fromRect({ x: 16, y: 12, width: 288, height: 52 });
    const li = this.closest("li");
    if (!li) return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
    let top = firstRowTop;
    for (const row of rows()) {
      if (row === li) break;
      top += heightOf(row);
    }
    if (this === li) return DOMRect.fromRect({ x: 0, y: top, width: 320, height: heightOf(li) });
    // The link: the title's lines only (whole-row.ts).
    return DOMRect.fromRect({ x: 16, y: top + 14, width: 240, height: LINE * titleLines(li) });
  }

  const waiting = (n: number): ListItem => ({ ...item(n), status: "pending", notAnalyzed: false });
  const WAITING = { initial: { items: [3, 2, 1].map(waiting), nextCursor: null } };
  const LONG = "A made-up title long enough to take a second line";
  /** What an answer brings for row `n`: a longer title, or only "Not analyzed" on its metadata line. */
  const fill = (n: number, by: "title" | "metadata line") =>
    act(() =>
      noteSeen(OWNER, item(n).id, by === "title" ? { status: "ready", title: LONG, titleFrom: "title", site: null, notAnalyzed: false, unreadable: false, heading: LONG } : { status: "ready", title: `Item ${n}`, titleFrom: "title", site: null, notAnalyzed: true, unreadable: false, heading: `Item ${n}` }, { fresh: true }),
    );
  const movesOn = () => moves.map((move) => ({ on: move.on, options: move.options, focused: move.focused }));

  beforeEach(() => {
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(grown);
  });

  async function drawn() {
    server();
    render(home("visible", WAITING));
    await settle();
  }

  it.each(["title", "metadata line"] as const)("moves the page once, with no animation, when a row above the focused one grows by its %s", async (by) => {
    await drawn();
    // The last row ends 30px above the window's bottom.
    firstRowTop = window.innerHeight - 30 - 3 * heightOf(rows()[0]);
    rowLink(1).focus();
    await fill(3, by);
    expect(movesOn()).toEqual([{ on: "Item 1", options: MOVE, focused: true }]);
    expect(document.activeElement).toBe(rowLink(1));
  });

  it.each(["title", "metadata line"] as const)("moves the page once when the focused row itself grows by its %s, with its link's margins measured again first", async (by) => {
    await drawn();
    firstRowTop = window.innerHeight - 30 - 3 * heightOf(rows()[0]);
    rowLink(1).focus();
    const margins: string[] = [];
    vi.mocked(Element.prototype.scrollIntoView).mockImplementation(function (this: Element, options?: boolean | ScrollIntoViewOptions) {
      moves.push({ on: this.textContent?.replace("Note: ", ""), options, titles: titles(), notice: false, focused: document.activeElement === this });
      margins.push((this as HTMLElement).style.scrollMarginBottom);
    });
    await fill(1, by);
    expect(movesOn()).toEqual([{ on: by === "title" ? LONG : "Item 1", options: MOVE, focused: true }]);
    // The row's bottom less the link's, as the row is drawn now: the whole new row is brought into the room.
    const li = rows()[2];
    expect(margins).toEqual([`${li.getBoundingClientRect().bottom - rowLink(1).getBoundingClientRect().bottom}px`]);
    expect(document.activeElement).toBe(rowLink(1));
  });

  it("leaves the page as it is when only a row below the focused one grows", async () => {
    await drawn();
    firstRowTop = window.innerHeight - 30 - 3 * heightOf(rows()[0]);
    rowLink(3).focus();
    await fill(1, "title");
    expect(moves).toEqual([]);
  });

  it("leaves the page as it is from 768px, where the Save button doesn't float", async () => {
    phone = false;
    await drawn();
    firstRowTop = window.innerHeight - 30 - 3 * heightOf(rows()[0]);
    rowLink(1).focus();
    await fill(1, "title");
    await fill(3, "metadata line");
    expect(moves).toEqual([]);
  });

  it("leaves the page as it is when no part of the focused row was on screen", async () => {
    await drawn();
    firstRowTop = window.innerHeight + 10;
    rowLink(1).focus();
    await fill(1, "title");
    expect(moves).toEqual([]);
  });
});
