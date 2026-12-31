import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_DELETE_ITEM_TEXT } from "@/lib/auth/busy-words";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { deletedFor, itemPath, noteDeleted, resetOpened } from "@/lib/items/opened";
import { toListItem, unreadableListItem, type ItemSource, type ListItem } from "@/lib/items/summary";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";
import { startSearch, type SearchState } from "@/lib/search/state";
import type { SearchItem } from "@/lib/search/types";

import { AddControl } from "./add-control";
import { DELETE_BACKUPS_SENTENCE, DELETE_PARAGRAPH, DELETE_PENDING_LINE, DELETE_PROVIDER_LINE } from "./items/[id]/delete-item";
import { ItemList, LoadError } from "./item-list";
import { HomeHeading, ItemRow } from "./item-row";
import { RowDeletes, SwipeRow } from "./row-delete";
import { SaveProvider } from "./save-provider";
import { focusWhenClosed } from "../../../tests/focus-when-gone";

// A row's Delete on home and in search results (USE-214, docs/DESIGN.md
// "Delete from a row"), on a simulated page. What a real phone decides for
// itself (Chrome's pointer events, TalkBack's focus, Android's Back and the
// look of the CSS) stays a check by hand on the phone; what is tested here is
// the app's own part: the rules of the swipe as the row applies them, the
// Delete every row has after its link, the one confirmation, and the focus
// and the words after it.

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));
// "Couldn't load your items" has "Try again", which reloads through the router.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-21T12:00:00Z");

function row(id: string, title: string, change: Partial<ItemSource> = {}): ListItem {
  return toListItem({ id, kind: "note", status: "ready", sourceUrl: null, note: "n", skipAi: false, createdAt: "2026-12-21T11:00:00+00:00", title, ...change });
}

const A = row("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "First made-up item");
const B = row("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Second made-up item");
const C = row("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "Third made-up item");

type ListProps = Partial<ComponentProps<typeof ItemList>>;

/** Home's list, inside `main` with home's heading as the page draws it. */
function home(items: ListItem[], props: ListProps = {}) {
  render(createElement(SaveProvider, null, createElement("main", null, createElement(HomeHeading), createElement(ItemList, { owner: OWNER, initial: { items, nextCursor: null }, serverNow: NOW, ...props }))));
}

/** Home's heading, "Saved items", which takes the focus in place of a control that is gone (USE-188). */
const homeHeading = () => screen.getByRole("heading", { name: "Saved items" });
const searchBox = () => screen.getByRole("textbox", { name: "Search everything you've saved" });

const found = (item: ListItem): SearchItem => ({ ...item, titleFrom: "title", match: { in: ["title"], meaning: false, loose: false } });

/** Search results for `items`, as they are on screen after a search settled. */
function results(items: ListItem[]): SearchState {
  return { ...startSearch(OWNER), text: "made-up", view: { kind: "results", query: "made-up", items: items.map(found), more: false } };
}

/** Whether a mouse or trackpad is the main pointer. */
function pointing(fine: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: fine && query === "(hover: hover) and (pointer: fine)",
        media: query,
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
}

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const wait = (ms: number) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));

/** A fetch whose answers the test gives, one request at a time. */
function heldFetch() {
  const answers: ((response: Response) => void)[] = [];
  const stub = vi.fn<typeof fetch>(() => new Promise<Response>((resolve) => answers.push(resolve)));
  vi.stubGlobal("fetch", stub);
  return {
    stub,
    /** Answers the oldest open request, then lets the page take it in, such as a sheet that closes and the focus that moves. */
    async answer(response: Response) {
      const next = answers.shift();
      if (!next) throw new Error("no request is open");
      await act(async () => {
        next(response);
        await new Promise((resolve) => setTimeout(resolve, 150));
      });
    },
    /** Answers the oldest open request with its item deleted, then waits until "Item deleted." is read out for it, however late the page is (USE-401). */
    async deleted() {
      expect(await heard(() => this.release(reply({ result: "deleted", owner: OWNER })))).toContain("Item deleted.");
    },
    /** Answers the oldest open request, and leaves the page to take it in by itself, as `heard` needs. */
    release(response: Response) {
      const next = answers.shift();
      if (!next) throw new Error("no request is open");
      next(response);
    },
  };
}

/** Search results with A's confirmation open, and another search's answer, without A, come behind it. */
async function resultGoneBehindSheet(user: ReturnType<typeof userEvent.setup>, network: ReturnType<typeof heldFetch>): Promise<HTMLDialogElement> {
  home([A, B, C], { search: results([A, B, C]) });
  await user.type(searchBox(), " item{Enter}");
  expect(network.stub.mock.calls.map(([input]) => input)).toEqual(["/api/search"]);
  await user.click(deleteOf(A));
  await network.answer(Response.json({ items: [found(B), found(C)], more: false, owner: OWNER }));
  expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([itemPath(B.id), itemPath(C.id)]);
  const dialog = document.querySelector("dialog")!;
  expect(dialog.open).toBe(true);
  return dialog;
}

const linkTo = (item: ListItem) => screen.getAllByRole("link").find((link) => link.getAttribute("href") === itemPath(item.id)) as HTMLAnchorElement;
const rowOf = (item: ListItem) => linkTo(item).closest("li") as HTMLLIElement;
const deleteOf = (item: ListItem) => within(rowOf(item)).getByRole("button") as HTMLButtonElement;
/** The part of the Delete that moves and shows: the red panel on a touch screen. */
const panelOf = (item: ListItem) => deleteOf(item).firstElementChild as HTMLElement;
const isOpen = (item: ListItem) => rowOf(item).hasAttribute("data-row-open");
/** Where a finger has the Delete now; empty when no finger moves it. */
const followed = (item: ListItem) => panelOf(item).style.getPropertyValue("translate");
/** What the page's status regions say now: "Item deleted.", once, or nothing. */
const status = () =>
  [...document.querySelectorAll("[role=status]")]
    .map((region) => region.textContent)
    .filter(Boolean)
    .join("|");

/** Waits until the page's status regions say `words`, however late the page is (USE-401): in turns of the page, so a busy computer takes nothing off the wait. A moment later they still do. */
async function says(words: string) {
  for (let turn = 0; status() !== words && turn < 300; turn += 1) await wait(10);
  expect(status()).toBe(words);
  await wait(50);
  expect(status()).toBe(words);
}

/**
 * What a screen reader is given after `start`, in order: where focus goes,
 * and each time a status region's text changes to words (a region emptied
 * says nothing). It runs outside `act`, so React takes each step in its own
 * time, as in the browser. Inside `act` a delete is one update, and the order
 * can't be seen (des207's check of becb583). It ends once "Item deleted." is
 * given and nothing more comes for 200ms.
 */
async function heard(start: () => void): Promise<string[]> {
  const globals = globalThis as Record<string, unknown>;
  const given: string[] = [];
  const held = new Map<Element, string>();
  const regions = () => [...document.querySelectorAll("[role=status]")];
  for (const region of regions()) held.set(region, region.textContent ?? "");
  const observer = new MutationObserver(() => {
    for (const region of regions()) {
      const text = region.textContent ?? "";
      if (text === (held.get(region) ?? "")) continue;
      held.set(region, text);
      if (text.trim()) given.push(text.trim());
    }
  });
  const focused = (event: FocusEvent) => {
    const target = event.target as Element;
    given.push(`focus: ${target.getAttribute("href") ?? target.textContent}`);
  };
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  document.addEventListener("focusin", focused);
  globals.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    start();
    for (let waited = 0; !given.includes("Item deleted.") && waited < 3_000; waited += 10) await pause(10);
    await pause(200);
  } finally {
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    document.removeEventListener("focusin", focused);
    observer.disconnect();
  }
  return given;
}

// The page's clock, as the browser stamps its events. Each touch starts well after the last.
let clock = 10_000;

/** One pointer event, stamped at `at`. */
function pointer(target: Element, type: string, x: number, y: number, { id = 1, kind = "touch", at = clock } = {}) {
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: kind, clientX: x, clientY: y });
  Object.defineProperty(event, "timeStamp", { value: at });
  act(() => {
    target.dispatchEvent(event);
  });
}

/** A finger on `target` that moves `by` px toward the row's start (left) slowly, rests, and lifts. */
function swipe(target: Element, by: number, { x = 500, y = 100, kind = "touch" } = {}) {
  const at = (clock += 1_000);
  pointer(target, "pointerdown", x, y, { at, kind });
  pointer(target, "pointermove", x - Math.sign(by) * 10, y, { at: at + 20, kind });
  pointer(target, "pointermove", x - by, y, { at: at + 300, kind });
  pointer(target, "pointerup", x - by, y, { at: at + 500, kind });
  clock = at + 510;
}

/** A tap on `target`, with the click a browser sends for it. True when the click got through to the row's link. */
function tap(target: Element, { x = 500, y = 100 } = {}): boolean {
  const at = (clock += 1_000);
  pointer(target, "pointerdown", x, y, { at });
  pointer(target, "pointerup", x, y, { at: at + 60 });
  clock = at + 70;
  return click(target);
}

/** The click a browser sends after a touch. True when it got through to the row's link, and was not left to open anything. */
function click(target: Element): boolean {
  const link = target.closest("li")?.querySelector("a");
  let reached = false;
  const reach = (event: Event) => {
    reached = !event.defaultPrevented;
    // The simulated page does not follow links.
    event.preventDefault();
  };
  link?.addEventListener("click", reach);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
  Object.defineProperty(event, "timeStamp", { value: (clock += 10) });
  act(() => {
    target.dispatchEvent(event);
  });
  link?.removeEventListener("click", reach);
  return reached;
}

beforeEach(() => {
  resetOpened();
  history.replaceState(null, "", "/");
  pointing(false);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("dir");
  document.documentElement.style.removeProperty("direction");
});

describe("a row's Delete, without swiping", () => {
  it("comes right after each row's link: Tab goes from a row's link to its Delete, then to the next row's link", async () => {
    const user = userEvent.setup();
    home([A, B]);
    // From the search box, which comes first.
    screen.getByRole("textbox").focus();
    const order: (Element | null)[] = [];
    for (let step = 0; step < 4; step++) {
      await user.tab();
      order.push(document.activeElement);
    }
    expect(order).toEqual([linkTo(A), deleteOf(A), linkTo(B), deleteOf(B)]);
    // The row is still one link, and its Delete is a button beside it, never inside it.
    expect(within(rowOf(A)).getAllByRole("link")).toHaveLength(1);
    expect(linkTo(A).contains(deleteOf(A))).toBe(false);
  });

  it("is named Delete and the row's title, as text inside it: never an attribute, and the title keeps its own direction", () => {
    home([A]);
    const button = screen.getByRole("button", { name: "Delete First made-up item" });
    expect(button).toBe(deleteOf(A));
    for (const attribute of ["aria-label", "aria-labelledby", "aria-describedby", "title"]) expect(button.hasAttribute(attribute)).toBe(false);
    expect(button.querySelector("bdi")?.textContent).toBe("First made-up item");
    // The word and its space are one text node. As two, the server's render
    // puts a comment between them, and Chrome leaves the space out of the
    // name (tests/built/row-delete.test.ts reads the name Chrome gives).
    const name = button.querySelector(".sr-only")!;
    expect([...name.childNodes].map((node) => (node.nodeType === Node.TEXT_NODE ? node.textContent : node.nodeName))).toEqual(["Delete ", "BDI"]);
    // The icon is hidden from screen readers.
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("names an item that can't be shown with the fixed words", () => {
    const unreadable = unreadableListItem({ id: B.id, kind: "link", status: "failed", skipAi: false, createdAt: B.createdAt });
    home([unreadable]);
    expect(screen.getByRole("button", { name: "Delete This item can't be shown" })).toBeDefined();
  });

  it("opens the item page's confirmation from the keyboard, with focus on Cancel and the row's own words, and deletes nothing", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B]);
    deleteOf(A).focus();
    await user.keyboard("{Enter}");
    const sheet = screen.getByRole("alertdialog");
    expect(within(sheet).getByRole("heading").textContent).toBe("Delete this item?");
    expect(sheet.textContent).toContain("First made-up item");
    expect(sheet.textContent).toContain(DELETE_PARAGRAPH.note);
    expect(sheet.textContent).toContain(DELETE_PROVIDER_LINE);
    expect(sheet.textContent).not.toContain(DELETE_PENDING_LINE);
    expect(sheet.textContent).not.toContain(DELETE_BACKUPS_SENTENCE);
    expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Cancel" }));
    // The row stays open behind the scrim, so it is clear which row the sheet is about.
    expect(isOpen(A)).toBe(true);
    expect(network.stub).not.toHaveBeenCalled();
  });

  it("closes the row, with focus on its Delete, when the browser closes the confirmation itself", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B]);
    await user.click(deleteOf(B));
    expect(isOpen(B)).toBe(true);
    // As Chrome does when the dialog's cancel can't be stopped, or Back closes it.
    await act(async () => {
      document.querySelector("dialog")!.close();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(isOpen(B)).toBe(false);
    expect(document.activeElement).toBe(deleteOf(B));
    expect(network.stub).not.toHaveBeenCalled();
  });

  it.each([
    ["Cancel", async (user: ReturnType<typeof userEvent.setup>) => await user.click(screen.getByRole("button", { name: "Cancel" }))],
    ["Close", async (user: ReturnType<typeof userEvent.setup>) => await user.click(screen.getByRole("button", { name: "Close" }))],
    ["Escape", async (user: ReturnType<typeof userEvent.setup>) => await user.keyboard("{Escape}")],
  ])("closed with %s, deletes nothing, and focus goes back to the row's Delete as the row closes", async (_, close) => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B]);
    await user.click(deleteOf(B));
    await close(user);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(deleteOf(B));
    expect(isOpen(B)).toBe(false);
    expect(network.stub).not.toHaveBeenCalled();
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  it("closed without deleting, focuses home's heading when a search settled behind the sheet and took the row away", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B, C]);
    await user.type(searchBox(), "made-up{Enter}");
    await user.click(deleteOf(A));
    await network.answer(Response.json({ items: [found(B), found(C)], more: false, owner: OWNER }));
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([itemPath(B.id), itemPath(C.id)]);
    const dialog = document.querySelector("dialog")!;
    expect(await focusWhenClosed(dialog, () => within(dialog).getByRole("button", { name: "Cancel" }).click())).toBe(homeHeading());
    // Only the search was asked for.
    expect(network.stub).toHaveBeenCalledTimes(1);
  });

  // The same from a search result, which another search's answer takes away (USE-356).
  it("closed without deleting in search results, focuses home's heading when another search settled behind the sheet and took the row away", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    const dialog = await resultGoneBehindSheet(user, network);
    expect(await focusWhenClosed(dialog, () => within(dialog).getByRole("button", { name: "Cancel" }).click())).toBe(homeHeading());
    expect(network.stub).toHaveBeenCalledTimes(1);
  });

  it("says what goes for the row's kind, and the backups sentence only while backups are kept", async () => {
    const user = userEvent.setup();
    const link = row(A.id, "A made-up page", { kind: "link", sourceUrl: "https://example.com/made-up", note: null });
    home([link], { backups: true });
    await user.click(deleteOf(link));
    const text = screen.getByRole("alertdialog").textContent ?? "";
    expect(text).toContain(DELETE_PARAGRAPH.link.replace("This can't be undone.", `${DELETE_BACKUPS_SENTENCE} This can't be undone.`));
  });

  it("has the pending line for a row still being read, and no provider line for an item saved with \"don't analyze\"", async () => {
    const user = userEvent.setup();
    const pending = row(A.id, "A made-up waiting item", { status: "pending" });
    const quiet = row(B.id, "A made-up quiet item", { skipAi: true });
    home([pending, quiet]);
    await user.click(deleteOf(pending));
    expect(screen.getByRole("alertdialog").textContent).toContain(DELETE_PENDING_LINE);
    expect(screen.getByRole("alertdialog").textContent).toContain(DELETE_PROVIDER_LINE);
    await user.keyboard("{Escape}");
    await user.click(deleteOf(quiet));
    expect(screen.getByRole("alertdialog").textContent).not.toContain(DELETE_PENDING_LINE);
    expect(screen.getByRole("alertdialog").textContent).not.toContain(DELETE_PROVIDER_LINE);
  });

  it("shows a link saved without a title by its address, as its row does", async () => {
    const user = userEvent.setup();
    const untitled = row(A.id, "", { kind: "link", sourceUrl: "https://example.com/made-up/page", note: null, title: null });
    home([untitled]);
    await user.click(deleteOf(untitled));
    expect(screen.getByRole("alertdialog").querySelector("bdi")?.textContent).toBe("example.com/made-up/page");
  });
});

describe("after deleting from a row", () => {
  it("removes the row at once, focuses the row now in its place, and says Item deleted. once", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B, C]);
    await user.click(deleteOf(B));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(network.stub.mock.calls[0][0]).toBe(`/api/items/${B.id}`);
    expect(network.stub.mock.calls[0][1]?.method).toBe("DELETE");
    const dialog = document.querySelector("dialog")!;
    // In the task that closes the sheet: never the page, nor the closed sheet's button (USE-240).
    expect(await focusWhenClosed(dialog, () => network.release(reply({ result: "deleted", owner: OWNER })))).toBe(linkTo(C));
    await says("Item deleted.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([itemPath(A.id), itemPath(C.id)]);
    expect(document.activeElement).toBe(linkTo(C));
    expect(screen.getByText("Item deleted.", { selector: "span" })).toBeDefined();
    expect(deletedFor(OWNER).has(B.id)).toBe(true);
    // No page was left: the list is home's, as it was.
    expect(window.location.pathname).toBe("/");
  });

  it("focuses the row above when the last row went, and the empty state's heading when none is left", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B]);
    await user.click(deleteOf(B));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await network.deleted();
    expect(document.activeElement).toBe(linkTo(A));
    await user.click(deleteOf(A));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await network.deleted();
    const heading = screen.getByRole("heading", { name: "Save your first item" });
    expect(document.activeElement).toBe(heading);
    // The line shows above the guide, and is read out again for the second delete.
    expect(screen.getByText("Item deleted.", { selector: "span" })).toBeDefined();
    expect(status()).toBe("Item deleted.");
  });

  it("focuses home's heading when the row left the screen while the sheet was open: a search settled behind it", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B, C]);
    // Searched, and answered only once the sheet is open: the rows stay meanwhile.
    await user.type(searchBox(), "made-up{Enter}");
    expect(network.stub.mock.calls[0][0]).toBe("/api/search");
    await user.click(deleteOf(A));
    await network.answer(Response.json({ items: [found(B), found(C)], more: false, owner: OWNER }));
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([itemPath(B.id), itemPath(C.id)]);
    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(network.stub.mock.calls[1][0]).toBe(`/api/items/${A.id}`);
    expect(await focusWhenClosed(dialog, () => network.release(reply({ result: "deleted", owner: OWNER })))).toBe(homeHeading());
    // Search's count stays as it was, and still true: the deleted row was never one of its matches.
    await says("Item deleted.|2 matches");
  });

  it("in search results, focuses home's heading when the row left the screen while the sheet was open: another search settled behind it (USE-356)", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    const dialog = await resultGoneBehindSheet(user, network);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(network.stub.mock.calls[1][0]).toBe(`/api/items/${A.id}`);
    expect(await focusWhenClosed(dialog, () => network.release(reply({ result: "deleted", owner: OWNER })))).toBe(homeHeading());
    await wait(150);
    expect(document.activeElement).toBe(homeHeading());
  });

  it("focuses home's heading when no row is left and nothing stands in for one: the last row saved in this visit, under Couldn't load your items", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    const page = createElement("main", null, createElement(HomeHeading), createElement(LoadError, { owner: OWNER, serverNow: NOW }));
    render(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner: OWNER, added: [A] } }, page));
    expect(screen.getByText("Added in this visit")).toBeDefined();
    await user.click(deleteOf(A));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = document.querySelector("dialog")!;
    expect(await focusWhenClosed(dialog, () => network.release(reply({ result: "deleted", owner: OWNER })))).toBe(homeHeading());
    await wait(150);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each(["home", "search results"])("focuses the row now in its place when a delete that an item page left hidden finished takes away the row whose Delete has focus: %s", async (where) => {
    // For the search, home's own list holds only the first row, so the results alone say which row took its place.
    if (where === "home") home([A, B, C]);
    else home([A], { search: results([A, B, C]) });
    act(() => deleteOf(B).focus());
    await act(async () => noteDeleted(OWNER, B.id, "announce"));
    expect(document.activeElement).toBe(linkTo(C));
  });

  it("reads Item deleted. out again when the line already shows from an earlier delete", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B, C]);
    await user.click(deleteOf(A));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await network.deleted();
    expect(status()).toBe("Item deleted.");
    await user.click(deleteOf(B));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    // From here the app's waits end only as the test moves the clock on, so a
    // busy computer can't run one out before it is looked at (USE-401).
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    network.release(reply({ result: "deleted", owner: OWNER }));
    // Emptied first, then filled a moment later, so a screen reader reads it once more.
    for (let turn = 0; status() !== "" && turn < 300; turn += 1) await later(10);
    expect(status()).toBe("");
    await later(20);
    expect(status()).toBe("");
    for (let turn = 0; status() === "" && turn < 300; turn += 1) await later(10);
    expect(status()).toBe("Item deleted.");
  });

  it("keeps the confirmation, with its failure words, and the row, when the delete fails", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B]);
    await user.click(deleteOf(A));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await network.answer(new Response("down", { status: 500 }));
    const sheet = screen.getByRole("alertdialog");
    expect(within(sheet).getByRole("alert").textContent).toBe("Couldn't delete this item. It is still saved. Something went wrong on our side. Try again.");
    expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Delete" }));
    expect(linkTo(A)).toBeDefined();
    expect(deletedFor(OWNER).size).toBe(0);
  });

  // Tuckaway busy (USE-226) says that nothing was deleted, and nothing changes behind the confirmation (USE-351).
  it.each(["home", "search results"])("keeps the row, focus in the confirmation and the count when Tuckaway is busy: %s", async (where) => {
    const user = userEvent.setup();
    const network = heldFetch();
    if (where === "home") home([A, B, C]);
    else home([A, B, C], { search: { ...results([A, B, C]), announcement: "3 matches" } });
    const said = status();
    await user.click(deleteOf(B));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await network.answer(sessionBusyResponse());
    const sheet = screen.getByRole("alertdialog");
    expect((sheet as HTMLDialogElement).open).toBe(true);
    expect(within(sheet).getByRole("alert").textContent).toContain(BUSY_DELETE_ITEM_TEXT);
    expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Delete" }));
    expect([A, B, C].map((item) => rowOf(item).isConnected)).toEqual([true, true, true]);
    expect(deletedFor(OWNER).size).toBe(0);
    expect(status()).toBe(said);
    if (where === "search results") expect(screen.getByRole("heading", { name: "3 matches" })).toBeDefined();
  });

  it("shows the out-of-date notice, saying the item wasn't deleted, when the session is another account's", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A]);
    await user.click(deleteOf(A));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await network.answer(reply({ result: "deleted", owner: OTHER }));
    expect(screen.getByRole("heading", { name: "This tab is out of date" })).toBeDefined();
    expect(document.body.textContent).toContain("This item wasn't deleted.");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("says the item wasn't deleted under Couldn't load your items too, for a row saved in this visit (USE-356)", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    const page = createElement("main", null, createElement(HomeHeading), createElement(LoadError, { owner: OWNER, serverNow: NOW }));
    render(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner: OWNER, added: [A] } }, page));
    expect(screen.getByRole("heading", { name: "Couldn't load your items" })).toBeDefined();
    await user.click(deleteOf(A));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await network.answer(reply({ result: "deleted", owner: OTHER }));
    expect(screen.getByRole("heading", { name: "This tab is out of date" })).toBeDefined();
    expect(document.body.textContent).toContain("This item wasn't deleted.");
    expect(screen.queryByRole("link")).toBeNull();
  });

  // qa113: only the reducer covered this. A `drawn` that always emptied the
  // status would leave every search without its count for a screen reader.
  it("in search results with nothing deleted, keeps the count in the status once the rows are drawn", () => {
    home([A, B, C], { search: { ...results([A, B]), announcement: "2 matches" } });
    expect(status()).toBe("2 matches");
  });

  it("in search results, drops the count line by one without searching again, then shows No matches with its heading focused", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B, C], { search: { ...results([A, B]), announcement: "2 matches" } });
    // The count line.
    expect(screen.getByRole("heading", { name: "2 matches" })).toBeDefined();
    await user.click(deleteOf(A));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await network.deleted();
    expect(screen.getByRole("heading", { name: "1 match" })).toBeDefined();
    // Search's status is emptied, so it never holds a count the line no longer shows.
    expect(status()).toBe("Item deleted.");
    expect(document.activeElement).toBe(linkTo(B));
    await user.click(deleteOf(B));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await network.deleted();
    const none = screen.getByRole("heading", { name: "No matches" });
    expect(document.activeElement).toBe(none);
    expect(status()).toBe("Item deleted.");
    expect(screen.getByText("Item deleted.", { selector: "span" })).toBeDefined();
    // Two deletes, and nothing else was asked of the server.
    expect(network.stub).toHaveBeenCalledTimes(2);
  });

  // USE-92: the label goes by the rows still shown, as the count does.
  it("in search results, says No close matches once the only close row is deleted, without searching again or saying so", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    const byMeaning = (row: SearchItem, loose: boolean): SearchItem => ({ ...row, match: { in: [], meaning: true, loose } });
    const search = results([A, B]);
    const items = [byMeaning(found(A), false), byMeaning(found(B), true)];
    home([A, B, C], { search: { ...search, view: { kind: "results", query: search.text, items, more: false }, announcement: "2 matches" } });
    expect(screen.getByRole("heading", { name: "2 matches" })).toBeDefined();
    await user.click(deleteOf(A));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await network.deleted();
    expect(screen.getByRole("heading", { name: "No close matches" })).toBeDefined();
    expect(linkTo(B)).toBeDefined();
    expect(status()).toBe("Item deleted.");
    expect(network.stub).toHaveBeenCalledTimes(1);
  });

  it("in search results, is heard as the row now in focus and then Item deleted., never a count, in the order the browser runs it", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B, C], { search: { ...results([A, B]), announcement: "2 matches" } });
    await user.click(deleteOf(A));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(await heard(() => network.release(reply({ result: "deleted", owner: OWNER })))).toEqual([`focus: ${itemPath(B.id)}`, "Item deleted."]);
  });

  it("in search results, is heard as the focused No matches heading and then Item deleted. when the last match goes, and No matches only once", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B, C], { search: { ...results([A]), announcement: "1 match" } });
    await user.click(deleteOf(A));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(await heard(() => network.release(reply({ result: "deleted", owner: OWNER })))).toEqual(["focus: No matches", "Item deleted."]);
  });

  it("back in search results after a delete on the item page, is heard as Item deleted. alone, never a count", async () => {
    noteDeleted(OWNER, A.id, "announce");
    expect(await heard(() => home([A, B, C], { search: { ...results([A, B]), announcement: "2 matches" } }))).toEqual(["Item deleted."]);
    expect(screen.getByRole("heading", { name: "1 match" })).toBeDefined();
  });
});

describe("the swipe, on a touch screen", () => {
  it("opens the row when at least half of the Delete shows as the finger lifts, and closes it with less", () => {
    home([A, B]);
    swipe(rowOf(A), 30);
    expect(isOpen(A)).toBe(false);
    expect(panelOf(A).className).toContain("touch:translate-x-full");
    swipe(rowOf(A), 60);
    expect(isOpen(A)).toBe(true);
    expect(panelOf(A).className).toContain("touch:translate-x-0");
    expect(followed(A)).toBe("");
    // Swiped back toward its end, it closes.
    swipe(rowOf(A), -60);
    expect(isOpen(A)).toBe(false);
  });

  it("moves the Delete with the finger, up to its full width, and the row's pressed fill goes", () => {
    home([A]);
    // The press fill of look A (USE-309), until the touch becomes a swipe.
    expect(rowOf(A).className.split(" ")).toContain("press-row");
    const at = (clock += 1_000);
    pointer(rowOf(A), "pointerdown", 500, 100, { at });
    pointer(rowOf(A), "pointermove", 490, 100, { at: at + 20 });
    expect(followed(A)).toBe("calc(100% - 10px) 0");
    pointer(rowOf(A), "pointermove", 300, 100, { at: at + 60 });
    // 88px is the Delete's narrowest, which the simulated page can't measure past.
    expect(followed(A)).toBe("calc(100% - 88px) 0");
    expect(rowOf(A).className.split(" ")).not.toContain("press-row");
    // The floating Save button is not shown while any part of a Delete is.
    expect(isOpen(A)).toBe(true);
    pointer(rowOf(A), "pointerup", 300, 100, { at: at + 400 });
    expect(rowOf(A).className.split(" ")).not.toContain("press-row");
  });

  it("never opens the item from a touch that became a swipe, but a tap still does", () => {
    home([A]);
    const at = (clock += 1_000);
    pointer(rowOf(A), "pointerdown", 500, 100, { at });
    pointer(rowOf(A), "pointermove", 485, 100, { at: at + 20 });
    // Back where it started, but it was a swipe.
    pointer(rowOf(A), "pointermove", 500, 100, { at: at + 200 });
    pointer(rowOf(A), "pointerup", 500, 100, { at: at + 400 });
    clock = at + 410;
    expect(isOpen(A)).toBe(false);
    expect(click(linkTo(A))).toBe(false);
    expect(tap(linkTo(A))).toBe(true);
  });

  it("is never started within 24px of the screen's edges, which are Android's Back", () => {
    home([A]);
    swipe(rowOf(A), 80, { x: 20 });
    expect(isOpen(A)).toBe(false);
    swipe(rowOf(A), 80, { x: window.innerWidth - 10 });
    expect(isOpen(A)).toBe(false);
  });

  it("is never a diagonal or up-and-down movement, which scrolls", () => {
    home([A]);
    const at = (clock += 1_000);
    pointer(rowOf(A), "pointerdown", 500, 100, { at });
    pointer(rowOf(A), "pointermove", 492, 108, { at: at + 20 });
    pointer(rowOf(A), "pointermove", 380, 110, { at: at + 200 });
    expect(followed(A)).toBe("");
    pointer(rowOf(A), "pointerup", 380, 110, { at: at + 400 });
    expect(isOpen(A)).toBe(false);
  });

  it("is never started within 150ms after the page scrolled: that touch only stops the list", () => {
    home([A]);
    const scroll = new Event("scroll");
    Object.defineProperty(scroll, "timeStamp", { value: clock + 900 });
    act(() => {
      window.dispatchEvent(scroll);
    });
    // The swipe starts 100ms after that scroll.
    swipe(rowOf(A), 80);
    expect(isOpen(A)).toBe(false);
    swipe(rowOf(A), 80);
    expect(isOpen(A)).toBe(true);
  });

  it("keeps one row open at a time: a swipe on another row closes the open one at once", () => {
    home([A, B]);
    swipe(rowOf(A), 80);
    expect(isOpen(A)).toBe(true);
    swipe(rowOf(B), 80);
    expect(isOpen(B)).toBe(true);
    expect(isOpen(A)).toBe(false);
    // At once: A's Delete does not slide out.
    expect(panelOf(A).className).not.toContain("transition-[translate]");
    expect(panelOf(B).className).toContain("touch:motion-safe:transition-[translate] touch:motion-safe:duration-(--motion-base) touch:motion-safe:ease-arrive");
  });

  it("only closes the open row on a tap on any row, the open one included, and opens nothing", () => {
    home([A, B]);
    swipe(rowOf(A), 80);
    expect(tap(linkTo(B))).toBe(false);
    expect(isOpen(A)).toBe(false);
    swipe(rowOf(A), 80);
    expect(tap(linkTo(A))).toBe(false);
    expect(isOpen(A)).toBe(false);
    // With no row open, a tap opens the item, as it always has.
    expect(tap(linkTo(B))).toBe(true);
  });

  it.each(["home", "search results"])("still opens an item from the next tap when a delete that an item page left hidden finished takes the open row away: %s", async (where) => {
    home([A, B, C], where === "home" ? {} : { search: results([A, B, C]) });
    swipe(linkTo(B), 88);
    expect(isOpen(B)).toBe(true);
    await act(async () => noteDeleted(OWNER, B.id, "announce"));
    await wait(700);
    expect(document.querySelectorAll("[data-row-open]")).toHaveLength(0);
    expect([tap(linkTo(C)), tap(linkTo(C))]).toEqual([true, true]);
  });

  it("leaves the open row open when another row goes", async () => {
    home([A, B, C]);
    swipe(linkTo(A), 88);
    await act(async () => noteDeleted(OWNER, B.id, "announce"));
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([itemPath(A.id), itemPath(C.id)]);
    expect(isOpen(A)).toBe(true);
    // It still counts as open: the next tap only closes it.
    expect([tap(linkTo(C)), tap(linkTo(C))]).toEqual([false, true]);
    expect(isOpen(A)).toBe(false);
  });

  it("opens the confirmation from a tap on the open row's Delete", () => {
    home([A]);
    swipe(rowOf(A), 80);
    tap(deleteOf(A));
    expect(screen.getByRole("alertdialog").textContent).toContain("First made-up item");
    expect(isOpen(A)).toBe(true);
  });

  it("closes the open row when the page scrolls, or when anything outside the rows is touched", () => {
    home([A]);
    swipe(rowOf(A), 80);
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(isOpen(A)).toBe(false);
    swipe(rowOf(A), 80);
    pointer(screen.getByRole("textbox"), "pointerdown", 200, 20);
    expect(isOpen(A)).toBe(false);
  });

  // In the next three the row itself stays on the list, so it closes only because the list or the page changed (USE-356).
  it.each(["a link to home", "a step back to home"])("closes the open row when home reads its list again, after %s", async (how) => {
    const list = (serverNow: number) =>
      createElement(SaveProvider, null, createElement("main", null, createElement(HomeHeading), createElement(ItemList, { owner: OWNER, initial: { items: [A, B], nextCursor: null }, serverNow })));
    const network = heldFetch();
    let view = render(list(NOW));
    if (how === "a step back to home") {
      // Home made again from a page it has drawn before asks the server for its list.
      view.unmount();
      view = render(list(NOW));
      expect(network.stub).toHaveBeenCalledTimes(1);
    }
    swipe(rowOf(A), 80);
    const kept = rowOf(A);
    expect(isOpen(A)).toBe(true);
    if (how === "a link to home") view.rerender(list(NOW + 60_000));
    else await network.answer(Response.json({ items: [A, B], nextCursor: null, owner: OWNER }));
    expect(rowOf(A)).toBe(kept);
    expect(isOpen(A)).toBe(false);
  });

  it("closes the open row when a search settles, also when the row is in the new results", async () => {
    const user = userEvent.setup();
    const network = heldFetch();
    home([A, B], { search: results([A, B]) });
    await user.type(searchBox(), " item{Enter}");
    swipe(rowOf(A), 80);
    const kept = rowOf(A);
    expect(isOpen(A)).toBe(true);
    await network.answer(Response.json({ items: [found(A), found(B)], more: false, owner: OWNER }));
    expect(rowOf(A)).toBe(kept);
    expect(isOpen(A)).toBe(false);
  });

  it("closes the open row when the page is hidden, as when switching to another tab or app, and leaves it open while the page shows", () => {
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    const change = (to: DocumentVisibilityState) =>
      act(() => {
        visibility = to;
        document.dispatchEvent(new Event("visibilitychange"));
      });
    home([A]);
    swipe(rowOf(A), 80);
    change("visible");
    expect(isOpen(A)).toBe(true);
    change("hidden");
    expect(isOpen(A)).toBe(false);
  });

  it("ends a swipe, and closes the row, when a second finger comes down", () => {
    home([A]);
    const at = (clock += 1_000);
    pointer(rowOf(A), "pointerdown", 500, 100, { at, id: 1 });
    pointer(rowOf(A), "pointermove", 420, 100, { at: at + 200, id: 1 });
    expect(followed(A)).toBe("calc(100% - 80px) 0");
    pointer(rowOf(A), "pointerdown", 300, 100, { at: at + 250, id: 2 });
    expect(followed(A)).toBe("");
    pointer(rowOf(A), "pointermove", 300, 100, { at: at + 300, id: 1 });
    pointer(rowOf(A), "pointerup", 300, 100, { at: at + 500, id: 1 });
    pointer(rowOf(A), "pointerup", 300, 100, { at: at + 500, id: 2 });
    expect(isOpen(A)).toBe(false);
  });

  it("never answers a mouse, nor a touch where a mouse or trackpad is the main pointer", () => {
    home([A]);
    swipe(rowOf(A), 80, { kind: "mouse" });
    expect(isOpen(A)).toBe(false);
    cleanup();
    resetOpened();
    pointing(true);
    home([A]);
    swipe(rowOf(A), 80);
    expect(isOpen(A)).toBe(false);
  });
});

describe("the browser's own glide after a quick sideways move, which takes the next tap", () => {
  /** The browser asks at each move of a touch, after its pointer event; true when the row keeps it. */
  function touchMove(target: Element, ...points: [number, number][]): boolean {
    const event = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "touches", { value: points.map(([clientX, clientY]) => ({ clientX, clientY })) });
    act(() => void target.dispatchEvent(event));
    return event.defaultPrevented;
  }
  /** One finger that comes down at 500,100 on A and goes through `points`: what the row keeps of each move. */
  function moves(points: [number, number][], kind = "touch"): boolean[] {
    const at = (clock += 1_000);
    pointer(rowOf(A), "pointerdown", 500, 100, { at, kind });
    return points.map(([x, y], n) => {
      pointer(rowOf(A), "pointermove", x, y, { at: at + 20 * (n + 1), kind });
      return touchMove(rowOf(A), [x, y]);
    });
  }

  it("is kept from starting by a swipe, from its first move on, which can come before it counts as a swipe", () => {
    home([A]);
    expect(moves([[491, 100], [470, 100], [440, 104]])).toEqual([true, true, true]);
    expect(followed(A)).toBe("calc(100% - 60px) 0");
  });

  it("is kept from starting by a sideways move that shows no Delete either", () => {
    home([A]);
    // Toward the row's end, with the row closed; then too far off level for a swipe.
    expect(moves([[509, 100], [560, 100]])).toEqual([true, true]);
    pointer(rowOf(A), "pointerup", 560, 100);
    expect(moves([[491, 106], [470, 120]])).toEqual([true, true]);
    expect(isOpen(A)).toBe(false);
  });

  it("is kept from starting for the rest of a touch that set off sideways, wherever it goes then", () => {
    home([A]);
    expect(moves([[491, 100], [480, 160], [500, 260]])).toEqual([true, true, true]);
  });

  it("is kept from starting once the touch is a swipe, even one whose first few px went down", () => {
    home([A]);
    expect(moves([[495, 106], [470, 106]])).toEqual([false, true]);
    expect(followed(A)).toBe("calc(100% - 30px) 0");
  });

  it("is kept from starting when home reads its list again in the middle of the swipe, which ends it", () => {
    const list = (serverNow: number) =>
      createElement(SaveProvider, null, createElement("main", null, createElement(HomeHeading), createElement(ItemList, { owner: OWNER, initial: { items: [A], nextCursor: null }, serverNow })));
    heldFetch();
    const view = render(list(NOW));
    // The page can be given its first move only now that it is a swipe.
    const at = (clock += 1_000);
    pointer(rowOf(A), "pointerdown", 500, 100, { at });
    pointer(rowOf(A), "pointermove", 440, 100, { at: at + 20 });
    expect(touchMove(rowOf(A), [440, 100])).toBe(true);
    expect(followed(A)).toBe("calc(100% - 60px) 0");
    const kept = rowOf(A);
    view.rerender(list(NOW + 60_000));
    expect(rowOf(A)).toBe(kept);
    expect(followed(A), "the swipe is over").toBe("");
    pointer(rowOf(A), "pointermove", 420, 100, { at: at + 40 });
    expect(touchMove(rowOf(A), [420, 100])).toBe(true);
    // The next touch is asked about afresh.
    pointer(rowOf(A), "pointerup", 420, 100, { at: at + 60 });
    expect(touchMove(rowOf(A), [300, 100])).toBe(false);
    expect(moves([[500, 60]])).toEqual([false]);
  });

  it("leaves the page a touch that goes up or down, whatever it does later, and shows no Delete", () => {
    home([A]);
    expect(moves([[500, 91], [500, 60], [300, 60]])).toEqual([false, false, false]);
    pointer(rowOf(A), "pointerup", 300, 60);
    expect(moves([[494, 109], [470, 160]])).toEqual([false, false]);
    expect(isOpen(A)).toBe(false);
  });

  it("leaves the page a finger lying still, a second finger, and any touch where a mouse is the main pointer", () => {
    home([A]);
    expect(moves([[497, 101]])).toEqual([false]);
    pointer(rowOf(A), "pointerup", 497, 101);
    moves([[470, 100]]);
    expect(touchMove(rowOf(A), [440, 100], [300, 200])).toBe(false);
    pointer(rowOf(A), "pointerup", 470, 100);
    pointing(true);
    expect(moves([[470, 100]])).toEqual([false]);
  });

  it("is kept from starting on a row that became a link while it was shown", () => {
    const list = (link: boolean) =>
      createElement(RowDeletes, { owner: OWNER, backups: false, onAccountChanged() {} }, createElement("ul", null, createElement(SwipeRow, { item: A, link, className: "" } as ComponentProps<typeof SwipeRow>, createElement("a", { href: itemPath(A.id) }, "First made-up item"))));
    const view = render(list(false));
    const before = rowOf(A);
    view.rerender(list(true));
    expect(rowOf(A)).toBe(before);
    expect(moves([[470, 100]])).toEqual([true]);
    view.unmount();
    expect(touchMove(before, [440, 100]), "gone with the row").toBe(false);
  });
});

describe("motion", () => {
  it("settles a swiped row in 180ms with the arriving curve, at once with reduced motion, and keyboard focus moves it at once", async () => {
    home([A]);
    swipe(rowOf(A), 80);
    const settling = panelOf(A).className;
    // Only while motion is welcome: what Chrome draws with reduced motion is
    // checked on the built app (tests/built/row-delete.test.ts).
    expect(settling).toContain("touch:motion-safe:transition-[translate] touch:motion-safe:duration-(--motion-base) touch:motion-safe:ease-arrive");
    expect(settling).toContain("touch:group-focus-visible/del:translate-x-0 touch:group-focus-visible/del:transition-none");
    // Once settled, nothing slides: keyboard focus opens and closes it at once.
    await wait(300);
    expect(panelOf(A).className).not.toContain("transition-[translate]");
  });

  // Else what measures the page in between makes it slide from its old resting
  // place: the built app shows that in Chrome (tests/built/row-delete.test.ts).
  it.each([
    ["open", 60, "touch:translate-x-0"],
    ["closed", 30, "touch:translate-x-full"],
  ])("takes the finger's place off the Delete only once it has the classes it settles %s with (USE-318)", (_, by, place) => {
    home([A]);
    const panel = panelOf(A);
    const taken: string[] = [];
    const remove = panel.style.removeProperty.bind(panel.style);
    panel.style.removeProperty = (name) => {
      if (panel.style.getPropertyValue(name)) taken.push(`${name}, with ${panel.className}`);
      return remove(name);
    };
    swipe(rowOf(A), by);
    expect(taken.map((what) => what.split(",")[0])).toEqual(["translate", "transition"]);
    for (const what of taken) {
      expect(what).toContain(place);
      expect(what).toContain("touch:motion-safe:transition-[translate]");
    }
  });

  it("slides a row let go after a short swipe back closed, though it was never open", async () => {
    home([A]);
    swipe(rowOf(A), 30);
    expect(isOpen(A)).toBe(false);
    expect(followed(A)).toBe("");
    expect(panelOf(A).className).toContain("touch:translate-x-full");
    expect(panelOf(A).className).toContain("touch:motion-safe:transition-[translate]");
    await wait(300);
    expect(panelOf(A).className).not.toContain("transition-[translate]");
  });
});

describe("right to left", () => {
  it("follows the page, never the title: a right-to-left title opens with the same swipe, and keeps its own direction in the name", () => {
    const hebrew = row(A.id, "לוח זמנים של הרכבת");
    home([hebrew]);
    swipe(rowOf(hebrew), 80);
    expect(isOpen(hebrew)).toBe(true);
    expect(deleteOf(hebrew).querySelector("bdi")?.textContent).toBe("לוח זמנים של הרכבת");
    expect(screen.getByRole("button", { name: "Delete לוח זמנים של הרכבת" })).toBeDefined();
  });

  it("mirrors the swipe on a right-to-left page: toward the start is toward the right", () => {
    document.documentElement.setAttribute("dir", "rtl");
    document.documentElement.style.direction = "rtl";
    home([A]);
    swipe(rowOf(A), 80);
    expect(isOpen(A)).toBe(false);
    swipe(rowOf(A), -80);
    expect(isOpen(A)).toBe(true);
  });
});

/**
 * Whether `row` ends with the space a Delete takes with a mouse or trackpad,
 * left empty: shown on such a device alone, 48px after the row's 12px gap,
 * and never focused or read out.
 */
function endsWithDeleteSpace(row: Element): boolean {
  const last = row.lastElementChild;
  if (!last?.hasAttribute("data-delete-space")) return false;
  expect(last.getAttribute("aria-hidden")).toBe("true");
  expect(last.childNodes).toHaveLength(0);
  expect(last.className.split(" ")).toEqual(expect.arrayContaining(["hidden", "fine:block", "fine:size-[48px]", "shrink-0"]));
  return true;
}

describe("rows with no Delete", () => {
  it("has none on a row still saving (USE-172), which keeps its space, nor outside a list that deletes", () => {
    const saving: ListItem = { ...row(A.id, "A made-up picture", { kind: "image", note: null }), status: "saving" };
    const list = createElement("main", null, createElement("ul", null, createElement(ItemRow, { item: saving, now: NOW, timeZone: "UTC" })));
    render(createElement(RowDeletes, { owner: OWNER, backups: false, onAccountChanged() {} }, list));
    expect(screen.queryByRole("button")).toBeNull();
    // So its thumbnail lines up with the others', and stays put when its row is saved and gains its Delete.
    expect(endsWithDeleteSpace(document.querySelector("li")!)).toBe(true);
    cleanup();
    // The share screen draws a row with no list around it: no Delete, and no space for one.
    render(createElement("ul", null, createElement(ItemRow, { item: B, now: NOW, timeZone: "UTC" })));
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("link")).toBeDefined();
    expect(document.querySelector("[data-delete-space]")).toBeNull();
    cleanup();
    render(createElement("ul", null, createElement(ItemRow, { item: saving, now: NOW, timeZone: "UTC" })));
    expect(document.querySelector("[data-delete-space]")).toBeNull();
  });

  it("has none on home's import row, which is not an item, and keeps its space", () => {
    home([A], { importBacklog: { waiting: 3, total: 5 } as ComponentProps<typeof ItemList>["importBacklog"] });
    const rows = [...document.querySelectorAll("main li")];
    expect(rows).toHaveLength(2);
    expect(rows.map((element) => element.querySelectorAll("[data-row-delete]").length)).toEqual([0, 1]);
    expect(endsWithDeleteSpace(rows[0])).toBe(true);
    // A row with a Delete has no empty space too.
    expect(rows[1].querySelector("[data-delete-space]")).toBeNull();
  });
});

describe("the floating Save button", () => {
  it("is not shown while a row's Delete is, by the mark the row carries", () => {
    render(createElement(SaveProvider, null, createElement(AddControl)));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.className).toContain("[body:has([data-row-open])_&]:hidden");
    expect(save.className).toContain("touch:[body:has([data-row-delete]:focus-visible)_&]:hidden");
  });
});

describe("with a mouse or trackpad", () => {
  it("keeps the Delete in every row, in the focus order, and opens the confirmation from it", async () => {
    pointing(true);
    const user = userEvent.setup();
    home([A, B]);
    expect(deleteOf(A).className).toContain("fine:opacity-0 fine:group-hover/row:opacity-100");
    // Its keyboard ring: `outline-none` on every device hid it, by setting the
    // outline style it reads. What Chrome draws is checked on the built app
    // (tests/built/row-delete.test.ts).
    expect(deleteOf(A).className).toContain("fine:focus-visible:outline-2 fine:focus-visible:outline-offset-2 fine:focus-visible:outline-accent");
    expect(deleteOf(A).className.split(" ")).not.toContain("outline-none");
    await user.click(deleteOf(B));
    expect(screen.getByRole("alertdialog").textContent).toContain("Second made-up item");
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(deleteOf(B));
  });
});
