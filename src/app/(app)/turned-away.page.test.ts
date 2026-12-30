import { act, fireEvent, render, screen } from "@testing-library/react";
import { Activity, createElement, StrictMode, type ActivityProps, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportBacklog } from "@/lib/import/backlog";
import { noteDeleted, noteLeftBy, noteOpened, resetOpened } from "@/lib/items/opened";
import { toListItem, type ItemsPage, type ListItem } from "@/lib/items/summary";
import { MINUTE_TEXT } from "@/lib/limits/slow-down";

import { AddControl } from "./add-control";
import { LANDING_MS } from "./answer-region";
import { ItemList } from "./item-list";
import { HomeHeading } from "./item-row";
import { REGION_GAP_MS, REGION_HOLD_MS } from "./live-region";
import { SaveProvider } from "./save-provider";

// Home shown again by Back, its read turned away for the account's request
// limits (USE-303; docs/DESIGN.md, "When home shown again is turned away"): a
// line above the rows says that the list may be behind. Where it sits in
// pixels, and whether the page moves, is checked in Chrome
// (tests/built/turned-away.test.ts).

vi.mock("@/lib/save/warm", () => ({ warmSave: () => {} }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const LOADED_AT = Date.parse("2026-12-05T13:00:00Z");
const BACKLOG: ImportBacklog = { waiting: 10, total: 10, latest: "2026-12-05T12:59:00+00:00" };
const DAY_TEXT = /^You've reached today's limit for loading items\. It works again from .+\.$/;

function item(n: number, change: Partial<ListItem> = {}): ListItem {
  const row = toListItem({
    id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`,
    kind: "note",
    status: "ready",
    sourceUrl: null,
    note: null,
    skipAi: true,
    createdAt: `2026-12-05T12:${String(n).padStart(2, "0")}:00+00:00`,
    title: `Item ${n}`,
  });
  return { ...row, ...change };
}
const pageOf = (ns: number[], nextCursor: string | null = null): ItemsPage => ({ items: ns.map((n) => item(n)), nextCursor });

type ListProps = ComponentProps<typeof ItemList>;
const HOME: ListProps = { owner: OWNER, initial: pageOf([3, 2, 1], "after 1"), serverNow: LOADED_AT, importBacklog: null };
const EMPTY: Partial<ListProps> = { initial: pageOf([]) };

/** Home as the router holds it: shown, hidden behind another page, or let go of. */
function home(mode: "visible" | "hidden" | "gone", props: Partial<ListProps> = {}, strict = false) {
  const main = createElement("main", null, createElement(HomeHeading), createElement(ItemList, { ...HOME, ...props }), createElement(AddControl));
  const app = createElement(SaveProvider, null, mode === "gone" ? null : createElement(Activity, { mode } as ActivityProps, main));
  return strict ? createElement(StrictMode, null, app) : app;
}

const MINUTE = () => Response.json({ error: "slow_down", retryAfter: 30 }, { status: 429, headers: { "retry-after": "30" } });
const DAY = () => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "7200" } });
const BUSY = () => Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": "60" } });
const SIGNED_OUT = () => new Response(null, { status: 401 });
const FAILED = () => new Response(null, { status: 500 });
const PAGE = (ns: number[], nextCursor: string | null = null) => () => Response.json({ ...pageOf(ns, nextCursor), importBacklog: null, budget: null, owner: OWNER });

const wait = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** A server that answers each request with the next of `answers`, when the test lets it. */
function server(...answers: (() => Response)[]) {
  const asked: string[] = [];
  const waiting: (() => void)[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    asked.push(url);
    const answer = answers.shift() ?? FAILED;
    return new Promise<Response>((resolve) => waiting.push(() => resolve(answer())));
  });
  return {
    asked,
    async answer() {
      waiting.shift()?.();
      // A refusal's time is its key, as in the app, where no two come in one millisecond.
      await wait(1);
    },
  };
}

type Drawn = ReturnType<typeof render>;
const leave = async (view: Drawn, props: Partial<ListProps> = {}) => (view.rerender(home("hidden", props)), await wait());
const shown = async (view: Drawn, props: Partial<ListProps> = {}) => (view.rerender(home("visible", props)), await wait());
/** Home left and shown again by Back, and its read answered. */
async function backTo(view: Drawn, network: ReturnType<typeof server>, props: Partial<ListProps> = {}) {
  await leave(view, props);
  await shown(view, props);
  await network.answer();
}

const label = () => screen.getByRole("heading", { level: 2, name: "Recent" });
const list = () => document.querySelector<HTMLElement>("main section ul")!;
/** The line above the rows, or null: what is drawn between "Recent" and the list. */
function line(): HTMLElement | null {
  const next = label().nextElementSibling;
  return next === list() ? null : next!.querySelector("p");
}
const end = () => list().nextElementSibling as HTMLElement | null;
const button = () => end()?.querySelector("button") ?? null;
const titles = () => [...list().querySelectorAll("li p > a")].map((link) => link.textContent?.replace("Note: ", ""));
const rowLink = (n: number) => document.querySelector<HTMLElement>(`main li a[href="/items/${item(n).id}"]`)!;
/** What the page's live regions hold now, whichever they are. */
const said = () => [...document.querySelectorAll("[role=status], [role=alert], [aria-live]")].map((region) => region.textContent ?? "").filter((text) => /requests at once|today's limit/.test(text));

/** The look of a wait: the pause icon in `pending`, the words in the text's own colour, in a line that fades in. */
function expectWait(drawn: HTMLElement | null, words: string | RegExp) {
  expect(drawn?.textContent).toMatch(words);
  expect(drawn?.className).toContain("text-foreground");
  expect(drawn?.className).not.toContain("text-danger");
  expect(drawn?.querySelector("svg")?.getAttribute("class")).toContain("text-pending");
  expect(drawn?.hasAttribute("data-fade-in")).toBe(true);
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-05T13:05:00Z") });
  resetOpened();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("home shown again, and turned away", () => {
  it("for the minute, says so under Recent and above the rows, which stay, as does Show more", async () => {
    const network = server(MINUTE);
    const view = render(home("visible"));
    expect(line()).toBeNull();
    await backTo(view, network);
    expectWait(line(), MINUTE_TEXT);
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    expect(button()?.textContent).toBe("Show more");
    // In no live region: the sentence is said once, from home's own.
    expect(line()?.closest("[role=status], [role=alert], [aria-live]")).toBeNull();
    expect(network.asked).toHaveLength(1);
  });

  it("for the day, says so there and in Show more's place, with no button left that would be turned away", async () => {
    const network = server(DAY);
    const view = render(home("visible"));
    await backTo(view, network);
    expectWait(line(), DAY_TEXT);
    expectWait(end()!.querySelector("p"), DAY_TEXT);
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    expect(button()).toBeNull();
  });

  it("says it above the import row too", async () => {
    const network = server(MINUTE);
    const props = { importBacklog: BACKLOG };
    const view = render(home("visible", props));
    await backTo(view, network, props);
    expectWait(line(), MINUTE_TEXT);
    expect(list().querySelector("li")?.textContent).toContain("Reading 10 imported images");
  });

  it("goes with an answered Back, which brings Show more back", async () => {
    const network = server(DAY, PAGE([4, 3, 2, 1], "after 1"));
    const view = render(home("visible"));
    await backTo(view, network);
    await backTo(view, network);
    expect(line()).toBeNull();
    expect(titles()).toEqual(["Item 4", "Item 3", "Item 2", "Item 1"]);
    expect(button()?.textContent).toBe("Show more");
  });

  it("an answered Back brings Show more back also when it was a press that the day's limit turned away", async () => {
    // The page ends above row 1, so the rows stay below it.
    const network = server(DAY, PAGE([3, 2], "after 2"));
    const view = render(home("visible"));
    fireEvent.click(button()!);
    await network.answer();
    expect(button()).toBeNull();
    // A press isn't home shown again: nothing above the rows.
    expect(line()).toBeNull();
    await backTo(view, network);
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    expect(button()?.textContent).toBe("Show more");
    expect(end()?.textContent).toBe("Show more");
  });

  it("goes with an answered Show more, and with a link to home", async () => {
    const network = server(MINUTE, PAGE([0]), MINUTE);
    const view = render(home("visible"));
    await backTo(view, network);
    fireEvent.click(button()!);
    await wait();
    expectWait(line(), MINUTE_TEXT);
    await network.answer();
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1", "Item 0"]);
    expect(line()).toBeNull();

    await backTo(view, network);
    expectWait(line(), MINUTE_TEXT);
    await leave(view);
    await shown(view, { initial: pageOf([4, 3, 2, 1], "after 1"), serverNow: LOADED_AT + 60_000 });
    expect(titles()[0]).toBe("Item 4");
    expect(line()).toBeNull();
  });

  it("stays through an answer that read nothing, and is put in afresh when home is turned away again, for the limit of now", async () => {
    const network = server(MINUTE, FAILED, BUSY, SIGNED_OUT, MINUTE, DAY, MINUTE);
    const view = render(home("visible"));
    await backTo(view, network);
    const first = line();
    // No answer, busy, and signed out.
    for (let times = 0; times < 3; times += 1) {
      await backTo(view, network);
      expect(line()).toBe(first);
    }
    await backTo(view, network);
    expectWait(line(), MINUTE_TEXT);
    expect(line()).not.toBe(first);
    await backTo(view, network);
    expectWait(line(), DAY_TEXT);
    expect(button()).toBeNull();
    // The server gives the longer wait, so the minute's says that the day's limit is over.
    await backTo(view, network);
    expectWait(line(), MINUTE_TEXT);
    expect(button()?.textContent).toBe("Show more");
  });

  it("leaves a Show more on its way to its own answer", async () => {
    const network = server(DAY, DAY);
    const view = render(home("visible"));
    await leave(view);
    await shown(view);
    button()!.focus();
    fireEvent.click(button()!);
    await network.answer();
    expectWait(line(), DAY_TEXT);
    expect(button()?.textContent).toBe("Loading…");
    await network.answer();
    expect(button()).toBeNull();
    // A press's line takes focus, as before, so it isn't said there as well (USE-254).
    expect(end()!.querySelector("p")?.textContent).toMatch(DAY_TEXT);
    expect(document.activeElement).toBe(end()!.querySelector("p"));
    expect(end()!.querySelector("[role=alert]")?.textContent).toBe("");
  });

  it("leaves Try again after another failure, but for the day, when it would be turned away too", async () => {
    const network = server(FAILED, MINUTE, DAY);
    const view = render(home("visible"));
    fireEvent.click(button()!);
    await network.answer();
    await backTo(view, network);
    expect(end()?.textContent).toBe("Couldn't load more.Try again");
    await backTo(view, network);
    expect(end()?.textContent).toMatch(DAY_TEXT);
    expect(button()).toBeNull();
  });
});

describe("focus, when home is turned away", () => {
  it("moves from Show more to the day's line that takes its place", async () => {
    const network = server(DAY);
    const view = render(home("visible"));
    await leave(view);
    await shown(view);
    button()!.focus();
    await network.answer();
    expect(document.activeElement).toBe(end()!.querySelector("p"));
  });

  it.each([
    ["minute", MINUTE],
    ["day", DAY],
  ])("stays where it is for the %s, on the row that was opened", async (_limit, answer) => {
    const network = server(answer);
    const view = render(home("visible"));
    noteOpened(item(2).id);
    await leave(view);
    await shown(view);
    rowLink(2).focus();
    await network.answer();
    expectWait(line(), /./);
    expect(document.activeElement).toBe(rowLink(2));
    await wait(5000);
    expect(document.activeElement).toBe(rowLink(2));
  });

  it("isn't taken by a day's line from before home was left, nor by one that home made again starts with", async () => {
    const network = server(DAY, FAILED, FAILED);
    const view = render(home("visible"));
    button()!.focus();
    fireEvent.click(button()!);
    await network.answer();
    expect(document.activeElement).toBe(end()!.querySelector("p"));
    for (const away of ["hidden", "gone"] as const) {
      view.rerender(home(away));
      (document.activeElement as HTMLElement | null)?.blur();
      await wait();
      await shown(view);
      expect(end()?.textContent).toMatch(DAY_TEXT);
      expect(document.activeElement).toBe(document.body);
      await network.answer();
      expect(document.activeElement).toBe(document.body);
    }
  });

  it("stays on the line of a press refused for the day while home's own read was on its way, when that is turned away too", async () => {
    const waiting: ((response: Response) => void)[] = [];
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => waiting.push(resolve)));
    const view = render(home("visible"));
    await leave(view);
    await shown(view);
    button()!.focus();
    fireEvent.click(button()!);
    const [own, press] = waiting;
    press(DAY());
    await wait(1);
    const pressLine = end()!.querySelector("p")!;
    expect(document.activeElement).toBe(pressLine);

    own(DAY());
    await wait(1);
    expectWait(line(), DAY_TEXT);
    expect(end()!.querySelector("p")).toBe(pressLine);
    expect(document.activeElement).toBe(pressLine);
    // Without it Chrome drops the focus, which this simulated page doesn't.
    expect(pressLine.getAttribute("tabindex")).toBe("-1");
    // Read as it took focus, so no alert region holds it (USE-254).
    expect(pressLine.closest("[role=alert]")).toBeNull();
  });
});

describe("focus, when the browser itself kept home with its whole document", () => {
  // Home was never hidden, so a day's line can still have focus as the answer comes.
  it.each([
    ["an answered read", PAGE([3, 2, 1], "after 1")],
    ["the minute's refusal", MINUTE],
  ])("never falls to the page as %s brings Show more back", async (_what, answer) => {
    const network = server(DAY, answer);
    render(home("visible"));
    button()!.focus();
    fireEvent.click(button()!);
    await network.answer();
    expect(document.activeElement).toBe(end()!.querySelector("p"));
    await act(async () => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));
    await network.answer();
    expect(button()?.textContent).toBe("Show more");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Saved items" }));
  });
});

describe("what a screen reader hears when home is turned away", () => {
  it("is the sentence, once, politely, 1.4 seconds after home is shown", async () => {
    const network = server(DAY);
    const view = render(home("visible"));
    await backTo(view, network);
    expect(said()).toEqual([]);
    await wait(LANDING_MS - 2);
    expect(said()).toEqual([]);
    await wait(REGION_GAP_MS + 2);
    expect(said()).toEqual([line()!.textContent]);
    expect(screen.getAllByRole("status").some((region) => region.textContent === line()!.textContent)).toBe(true);
    // The line that took Show more's place isn't said as well.
    expect(end()!.querySelector("[role=alert]")).toBeNull();
  });

  it("comes at once when the answer took longer than that", async () => {
    const network = server(MINUTE);
    const view = render(home("visible"));
    await leave(view);
    await shown(view);
    await wait(LANDING_MS + 500);
    await network.answer();
    await wait(REGION_GAP_MS);
    expect(said()).toEqual([MINUTE_TEXT]);
  });

  /** Every text of these the regions hold from now on, in order. */
  function heard(): string[] {
    const texts: string[] = [];
    let before = "";
    const watch = () => {
      const now = said().join(" | ");
      if (now !== before && now !== "") texts.push(now);
      before = now;
    };
    new MutationObserver(watch).observe(document.body, { childList: true, characterData: true, subtree: true });
    return texts;
  }
  /** Long enough for everything to be said, in steps shorter than the region stays empty: one long wait draws only what it ends with. */
  async function listen() {
    for (let ms = 0; ms < LANDING_MS + REGION_GAP_MS + REGION_HOLD_MS * 2; ms += REGION_GAP_MS / 2) await wait(REGION_GAP_MS / 2);
  }

  it("comes again each time home is turned away, and never without that", async () => {
    const network = server(MINUTE, FAILED, MINUTE, PAGE([3, 2, 1], "after 1"));
    const view = render(home("visible"));
    const texts = heard();
    await backTo(view, network);
    await listen();
    expect(texts).toEqual([MINUTE_TEXT]);
    // Shown again with its line, and no answer: nothing more is said.
    await backTo(view, network);
    await listen();
    expect(texts).toEqual([MINUTE_TEXT]);
    await backTo(view, network);
    await listen();
    expect(texts).toEqual([MINUTE_TEXT, MINUTE_TEXT]);
    await backTo(view, network);
    await listen();
    expect(texts).toHaveLength(2);
  });

  it("isn't said later when home was left first", async () => {
    const network = server(MINUTE, FAILED);
    const view = render(home("visible"));
    const texts = heard();
    await backTo(view, network);
    await wait(LANDING_MS - 100);
    await backTo(view, network);
    expectWait(line(), MINUTE_TEXT);
    await listen();
    expect(texts).toEqual([]);
  });

  it("waits while the add sheet is open, and isn't said later when home was left from there", async () => {
    const network = server(MINUTE, FAILED, MINUTE);
    const view = render(home("visible"));
    const texts = heard();
    await backTo(view, network);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await listen();
    expect(texts).toEqual([]);
    await backTo(view, network);
    await listen();
    expect(texts).toEqual([]);

    await backTo(view, network);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await listen();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await listen();
    expect(texts).toEqual([MINUTE_TEXT]);
  });

  it("with a search on screen, waits with the line until the box is cleared, and is said once", async () => {
    const network = server(MINUTE, () => Response.json({ items: [], more: false, owner: OWNER }));
    const props: Partial<ListProps> = { search: { owner: OWNER, text: "made-up", view: { kind: "none", query: "made-up" }, pending: null, searching: false, announcement: "", slowed: null } as unknown as ListProps["search"] };
    const view = render(home("visible", props));
    const texts = heard();
    await backTo(view, network, props);
    await listen();
    expect(screen.getByRole("heading", { name: "No matches" })).toBeTruthy();
    expect(document.querySelector("main")?.textContent).not.toContain(MINUTE_TEXT);
    expect(texts).toEqual([]);

    const clear = () => fireEvent.click(screen.getAllByRole("button", { name: "Clear search" })[0]);
    clear();
    expectWait(line(), MINUTE_TEXT);
    await listen();
    expect(texts).toEqual([MINUTE_TEXT]);

    // Another search in its place, and cleared: the line is back, and isn't said again.
    const box = screen.getByRole("textbox", { name: "Search everything you've saved" });
    fireEvent.change(box, { target: { value: "made-up words" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await network.answer();
    expect(screen.getByRole("heading", { name: "No matches" })).toBeTruthy();
    await listen();
    clear();
    expectWait(line(), MINUTE_TEXT);
    await listen();
    expect(texts).toEqual([MINUTE_TEXT]);
  });

  it("is said once under StrictMode, where home asks twice", async () => {
    const network = server(PAGE([3, 2, 1], "after 1"), PAGE([3, 2, 1], "after 1"), MINUTE, MINUTE);
    const view = render(home("visible", {}, true));
    await network.answer();
    await network.answer();
    const texts = heard();
    view.rerender(home("hidden", {}, true));
    await wait();
    view.rerender(home("visible", {}, true));
    await wait();
    await network.answer();
    await network.answer();
    await listen();
    expectWait(line(), MINUTE_TEXT);
    expect(texts).toEqual([MINUTE_TEXT]);
  });
});

describe("the guide of an empty library, when home is turned away", () => {
  const heading = () => screen.queryByRole("heading", { name: "Save your first item" });
  const guide = () => heading()!.closest("section")!;

  it("shows the line first, 24px above its heading, and says it", async () => {
    const network = server(MINUTE);
    const view = render(home("visible", EMPTY));
    expect(guide().className).toContain("pt-10");
    await leave(view, EMPTY);
    await shown(view, EMPTY);
    expect(heading()).toBeNull();
    await network.answer();
    const above = guide().previousElementSibling as HTMLElement;
    expect(above.className).toBe("px-6 md:px-0 pt-6");
    expectWait(above.querySelector("p"), MINUTE_TEXT);
    expect(guide().className).toContain("pt-6");
    await wait(LANDING_MS + REGION_GAP_MS);
    expect(said()).toEqual([MINUTE_TEXT]);
  });

  it.each([
    ["the review account's notice", { ...EMPTY, reviewAccount: true }, () => {}],
    [`"Item deleted."`, { initial: pageOf([1]) }, () => noteDeleted(OWNER, item(1).id, "announce")],
  ])("shows it 16px under %s", async (_what, props, before) => {
    const network = server(DAY);
    const view = render(home("visible", props));
    await leave(view, props);
    before();
    await shown(view, props);
    await network.answer();
    const above = guide().previousElementSibling as HTMLElement;
    expect(above.className).toBe("px-6 md:px-0 pt-4");
    expectWait(above.querySelector("p"), DAY_TEXT);
  });

  it("gives focus back to the guide's own link, moved clear of the Save button, and goes back to the place it was left at only without the line above it", async () => {
    const moved = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    const placed = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const network = server(PAGE([]), MINUTE);
    const view = render(home("visible", EMPTY));
    const link = () => [...document.querySelectorAll<HTMLElement>("main a")].find((a) => a.getAttribute("href") === "/import")!;
    for (const calls of [1, 2]) {
      noteLeftBy("/import");
      await leave(view, EMPTY);
      window.dispatchEvent(new PopStateEvent("popstate"));
      await shown(view, EMPTY);
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Saved items" }));
      await network.answer();
      expect(document.activeElement).toBe(link());
      expect(moved).toHaveBeenCalledTimes(calls);
      expect(placed, "the place it was left at").toHaveBeenCalledTimes(1);
    }
    expect(moved.mock.contexts).toEqual([expect.any(HTMLAnchorElement), link()]);
    expect(moved).toHaveBeenCalledWith({ block: "nearest", inline: "nearest", behavior: "instant" });
    moved.mockRestore();
    placed.mockRestore();
  });

  it("puts the line in afresh when home is turned away again", async () => {
    const network = server(MINUTE, MINUTE);
    const props = { initial: pageOf([1]) };
    const view = render(home("visible", props));
    noteDeleted(OWNER, item(1).id, "announce");
    await wait();
    const drawn = () => guide().previousElementSibling?.querySelector("p");
    await backTo(view, network, props);
    const first = drawn();
    expect(first?.textContent).toBe(MINUTE_TEXT);
    await backTo(view, network, props);
    expect(drawn()?.textContent).toBe(MINUTE_TEXT);
    expect(drawn()).not.toBe(first);
  });

  it("goes back to the guide as it was once home is read, and to the list if there is one after all", async () => {
    const network = server(MINUTE, PAGE([]), MINUTE, PAGE([1]));
    const view = render(home("visible", EMPTY));
    await backTo(view, network, EMPTY);
    await backTo(view, network, EMPTY);
    expect(document.querySelector("main")?.textContent).not.toContain(MINUTE_TEXT);
    expect(guide().className).toContain("pt-10");
    await backTo(view, network, EMPTY);
    await backTo(view, network, EMPTY);
    expect(titles()).toEqual(["Item 1"]);
    expect(line()).toBeNull();
  });
});

describe("home that the router let go of, made again by Back", () => {
  it.each([
    ["minute", MINUTE, MINUTE_TEXT, "Show more"],
    ["day", DAY, DAY_TEXT, null],
  ])("starts with the %s's line it held, says nothing of it, and is then as its own read says", async (_limit, answer, words, more) => {
    const network = server(answer, PAGE([4, 3, 2, 1], "after 1"));
    const view = render(home("visible"));
    await backTo(view, network);
    await wait(LANDING_MS * 3);
    view.rerender(home("gone"));
    await wait();
    // Its first frame, before anything is answered.
    view.rerender(home("visible"));
    expectWait(line(), words);
    expect(button()?.textContent ?? null).toBe(more);
    await wait(LANDING_MS * 3);
    expect(said()).toEqual([]);
    await network.answer();
    expect(line()).toBeNull();
    expect(titles()[0]).toBe("Item 4");
    expect(button()?.textContent).toBe("Show more");
  });
});
