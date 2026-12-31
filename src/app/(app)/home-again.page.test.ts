import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, StrictMode, type ActivityProps, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BudgetStatus } from "@/lib/budget/status";
import type { ImportBacklog } from "@/lib/import/backlog";
import { keptHome } from "@/lib/items/kept-home";
import { noteDeleted, noteDrawn, noteOpened, noteSeen, resetOpened } from "@/lib/items/opened";
import { toListItem, type ItemsPage, type ListItem } from "@/lib/items/summary";
import type { SlowDown } from "@/lib/limits/slow-down";
import { EMPTY_DRAFT, INITIAL_SAVE_STATE } from "@/lib/save/state";
import { askForList } from "@/lib/search/home-action";
import { forgetRefusals, noteRefusal } from "@/lib/search/refusal";
import { SEARCH_PAUSE_MS, SEARCHING_LABEL, SEARCHING_LABEL_MS, startSearch, type SearchState } from "@/lib/search/state";
import type { SearchItem } from "@/lib/search/types";

import { focusWhenDrawn } from "../../../tests/focus-when-gone";
import { renderKept } from "../../../tests/kept-page";
import { AddControl } from "./add-control";
import { ItemList } from "./item-list";
import { HomeHeading } from "./item-row";
import { SaveProvider, useSave } from "./save-provider";
import { SettingsLink } from "./top-bar-actions";

// Home left and shown again (USE-154). The router keeps a page that is left,
// hidden in <Activity>, and Back shows it without asking the server for
// anything, so home asks by itself; a link to home brings what the server
// drew for it. Either way home shows what is saved now, and the person's
// place stays. What the router does is checked by hand, in headless Chrome.

// Opening the sheet warms the save's function with a request of its own
// (USE-172), which these tests leave out.
vi.mock("@/lib/save/warm", () => ({ warmSave: () => {} }));

// A plain link keeps its address and attributes, and a press calls its
// onNavigate, as a Link's does when the router is about to take it.
vi.mock("next/link", () => ({
  default: ({ href, children, className, onNavigate }: { href: unknown; children?: ReactNode; className?: string; onNavigate?: () => void }) =>
    createElement("a", { href: String(href), className, onClick: (event: Event) => (event.preventDefault(), onNavigate?.()) }, children),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const LOADED_AT = Date.parse("2026-12-05T13:00:00Z");
const BACKLOG: ImportBacklog = { waiting: 10, total: 10, latest: "2026-12-05T12:59:00+00:00" };

/** An item saved `n` minutes after noon: the higher the number, the newer. */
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
const HOME: ListProps = { owner: OWNER, initial: pageOf([3, 2, 1]), serverNow: LOADED_AT, importBacklog: null };

/** Home as the router holds it. The sheet is drawn after the list, as on the page. */
function home(mode: "visible" | "hidden", props: Partial<ListProps> = {}) {
  const list = createElement(ItemList, { ...HOME, ...props });
  const main = createElement("main", null, list, createElement(AddControl));
  return createElement(SaveProvider, null, createElement(Activity, { mode } as ActivityProps, main));
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
// A row's link is its title, in a paragraph; the guide's links (USE-107) stand alone in their rows.
const titles = () => [...document.querySelectorAll("main li p > a")].filter((link) => link.checkVisibility()).map((link) => link.textContent?.replace("Note: ", ""));

/** A server that answers each request with the next of `answers`, when they are let go. */
function server(...answers: (() => Response)[]) {
  const asked: { url: string; account: string | null }[] = [];
  const waiting: (() => void)[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    asked.push({ url, account: new Headers(init.headers).get("x-tuckaway-account") });
    const answer = answers.shift();
    return new Promise<Response>((resolve, reject) => {
      waiting.push(() => (answer ? resolve(answer()) : reject(new TypeError("Failed to fetch"))));
    });
  });
  return {
    asked,
    /** A request that waits is answered: the oldest, unless told which. */
    async answer(which = 0) {
      waiting.splice(which, 1)[0]?.();
      await settle();
    },
  };
}

const firstPage = (page: ItemsPage, more: Record<string, unknown> = {}) => () => Response.json({ ...page, importBacklog: null, budget: null, owner: OWNER, ...more });

type Drawn = ReturnType<typeof render>;
async function leave(view: Drawn, props: Partial<ListProps> = {}) {
  view.rerender(home("hidden", props));
  await settle();
}
/** Back: the router shows home as it was left, with nothing new from the server. */
async function back(view: Drawn, props: Partial<ListProps> = {}) {
  view.rerender(home("visible", props));
  await settle();
}

beforeEach(() => {
  resetOpened();
});

describe("home shown again by Back", () => {
  it("shows what was saved, changed and deleted meanwhile, with one request", async () => {
    const network = server(firstPage({ items: [item(5), item(4), item(3, { title: "Changed" }), item(1)], nextCursor: null }));
    const view = render(home("visible"));
    await settle();
    // Drawn for the first time, it has just been read.
    expect(network.asked).toEqual([]);
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);

    await leave(view);
    expect(network.asked).toEqual([]);
    await back(view);
    // At once as it was left, until the answer.
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    expect(network.asked).toEqual([{ url: "/api/items", account: OWNER }]);
    await network.answer();
    expect(titles()).toEqual(["Item 5", "Item 4", "Changed", "Item 1"]);
    expect(network.asked).toHaveLength(1);
  });

  // USE-166: home learns the image allowance with every first page it reads.
  it("shows the image allowance's notice once a newer answer says it is reached, and drops it once one says it is not", async () => {
    const allowance = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2026-12-24T00:00:00.000Z", reached: true };
    const network = server(firstPage(pageOf([3, 2, 1]), { dataBudget: allowance }), firstPage(pageOf([3, 2, 1]), { dataBudget: { ...allowance, usedBytes: 0, reached: false } }));
    const view = render(home("visible"));
    await settle();
    expect(screen.queryByText(/^Images are paused/)).toBeNull();
    await leave(view);
    await back(view);
    await network.answer();
    expect(screen.getByText(/^Images are paused until /)).toBeTruthy();
    await leave(view);
    await back(view);
    await network.answer();
    expect(screen.queryByText(/^Images are paused/)).toBeNull();
  });

  it("asks again each time it is shown", async () => {
    const network = server(firstPage(pageOf([4, 3, 2, 1])), firstPage(pageOf([5, 4, 3, 2, 1])));
    const view = render(home("visible"));
    for (const newest of ["Item 4", "Item 5"]) {
      await leave(view);
      await back(view);
      await network.answer();
      expect(titles()[0]).toBe(newest);
    }
    expect(network.asked).toHaveLength(2);
  });

  it("keeps focus on the row that has it, and the row itself, while rows are added above", async () => {
    const network = server(firstPage(pageOf([5, 4, 3, 2, 1])));
    const view = render(home("visible"));
    await leave(view);
    await back(view);
    const row = [...document.querySelectorAll<HTMLElement>("main li a")][1];
    expect(row.textContent).toContain("Item 2");
    row.focus();
    await network.answer();
    expect(titles()).toHaveLength(5);
    expect(row.isConnected).toBe(true);
    expect(document.activeElement).toBe(row);
  });

  it("keeps the rows from Show more", async () => {
    const network = server(firstPage(pageOf([2, 1])), firstPage(pageOf([5, 4], "after 4")));
    const start = { initial: pageOf([4, 3], "after 3") };
    const view = render(home("visible", start));
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await network.answer();
    expect(titles()).toEqual(["Item 4", "Item 3", "Item 2", "Item 1"]);

    await leave(view, start);
    await back(view, start);
    await network.answer();
    expect(titles()).toEqual(["Item 5", "Item 4", "Item 3", "Item 2", "Item 1"]);
    // Only the first page was asked for again.
    expect(network.asked.map(({ url }) => url)).toEqual(["/api/items?cursor=after%203", "/api/items"]);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  // QA's round 2: after an import, the row the person had opened was gone.
  it("keeps the person's place when more than a page was saved meanwhile, and shows all of it", async () => {
    const network = server(firstPage(pageOf([9, 8], "after 8")), firstPage(pageOf([7, 6], "after 6")), firstPage(pageOf([5, 4], "after 4")));
    const start = { initial: pageOf([5, 4, 3, 2, 1], "after 1") };
    const view = render(home("visible", start));
    await leave(view, start);
    await back(view, start);
    const row = [...document.querySelectorAll<HTMLElement>("main li a")][3];
    expect(row.textContent).toContain("Item 2");
    row.focus();
    await network.answer();
    await network.answer();
    // Not the new rows with a gap below them.
    expect(titles()).toHaveLength(5);
    await network.answer();
    expect(titles()).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `Item ${n}`));
    expect(network.asked.map(({ url }) => url)).toEqual(["/api/items", "/api/items?cursor=after%208", "/api/items?cursor=after%206"]);
    expect(row.isConnected).toBe(true);
    expect(document.activeElement).toBe(row);
  });

  // "Show more" is pressed, and home left and shown again by a link before
  // it answers; meanwhile more than a page was saved, so the list starts over.
  it("leaves out a page of Show more that no longer follows the list", async () => {
    const network = server(firstPage(pageOf([1])), firstPage(pageOf([7, 6])));
    const start = { initial: pageOf([3, 2], "after 2") };
    const view = render(home("visible", start));
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await leave(view, start);
    await back(view, { initial: pageOf([9, 8], "after 8"), serverNow: LOADED_AT + 60_000 });
    expect(titles()).toEqual(["Item 9", "Item 8"]);
    // Item 1 comes now: 7 to 2 would be missing above it.
    await network.answer();
    expect(titles()).toEqual(["Item 9", "Item 8"]);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(network.asked.at(-1)?.url).toBe("/api/items?cursor=after%208");
    await network.answer();
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6"]);
  });

  it("drops an answer that comes after home was left again, and asks anew when shown", async () => {
    const network = server(firstPage(pageOf([1])), firstPage(pageOf([4, 3, 2, 1])));
    const view = render(home("visible"));
    await leave(view);
    await back(view);
    await leave(view);
    await network.answer();
    await back(view);
    expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    await network.answer();
    expect(titles()).toEqual(["Item 4", "Item 3", "Item 2", "Item 1"]);
    expect(network.asked).toHaveLength(2);
  });

  it.each([
    ["no connection", null],
    ["a server error", () => Response.json({ error: "server_error" }, { status: 500 })],
    ["Tuckaway being busy", () => Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": "60" } })],
    ["a session that ended", () => Response.json({ error: "unauthorized" }, { status: 401 })],
    ["a reply that is not a page", () => Response.json({ owner: OWNER, items: "none" })],
  ])("stays as it was left with %s, and says and sends nothing more", async (_what, answer) => {
    const network = server(...(answer ? [answer] : []));
    const view = render(home("visible", { importBacklog: BACKLOG }));
    await leave(view, { importBacklog: BACKLOG });
    await back(view, { importBacklog: BACKLOG });
    const before = document.querySelector("main")?.innerHTML;
    await network.answer();
    expect(document.querySelector("main")?.innerHTML).toBe(before);
    expect(titles()).toContain("Item 3");
    expect(network.asked).toHaveLength(1);
  });

  it("shows no item once the session is another account's", async () => {
    const network = server(() => Response.json({ error: "account_changed" }, { status: 409 }));
    const view = render(home("visible"));
    await leave(view);
    await back(view);
    await network.answer();
    expect(screen.getByRole("heading", { name: "This tab is out of date" })).toBeTruthy();
    expect(titles()).toEqual([]);
  });

  it("does not lay what the item page saw earlier over what the server sends now", async () => {
    const network = server(firstPage({ items: [item(3), item(2), item(1)], nextCursor: null }));
    const start = { initial: { items: [item(3, { status: "pending", title: "Not read yet" }), item(2), item(1)], nextCursor: null } };
    const view = render(home("visible", start));
    await leave(view, start);
    noteSeen(OWNER, item(3).id, { status: "pending", title: "Not read yet", titleFrom: "note", site: null, notAnalyzed: false, unreadable: false, heading: "Note" });
    await back(view, start);
    expect(titles()[0]).toBe("Not read yet");
    await network.answer();
    expect(titles()[0]).toBe("Item 3");
  });

  it("nor over what the server sent for a home drawn for the first time", async () => {
    server();
    noteSeen(OWNER, item(3).id, { status: "pending", title: "Not read yet", titleFrom: "note", site: null, notAnalyzed: false, unreadable: false, heading: "Note" });
    render(home("visible"));
    expect(titles()[0]).toBe("Item 3");
  });

  // Review, fix round 3: Back the moment Save was pressed on a correction.
  it("lays over what the item page sees once the answer has come", async () => {
    const network = server(firstPage(pageOf([3, 2, 1])));
    const view = render(home("visible"));
    noteSeen(OWNER, item(3).id, { status: "ready", title: "Item 3", titleFrom: "note", site: null, notAnalyzed: false, unreadable: false, heading: "Note" });
    await leave(view);
    await back(view);
    await network.answer();
    expect(titles()[0]).toBe("Item 3");
    // The correction's reply lands on the hidden item page.
    await act(async () => noteSeen(OWNER, item(3).id, { status: "ready", title: "Corrected", titleFrom: "title", site: null, notAnalyzed: false, unreadable: false, heading: "Corrected" }));
    expect(titles()[0]).toBe("Corrected");
  });

  // USE-161: the correction's reply lands first, and home's answer, read
  // before the correction was saved, after it.
  it("lays over what the item page sees while the answer is on its way", async () => {
    const network = server(firstPage(pageOf([3, 2, 1])));
    const view = render(home("visible"));
    await act(async () => noteSeen(OWNER, item(3).id, { status: "ready", title: "Item 3", titleFrom: "note", site: null, notAnalyzed: false, unreadable: false, heading: "Note" }));
    await leave(view);
    await back(view);
    await act(async () => noteSeen(OWNER, item(3).id, { status: "ready", title: "Corrected", titleFrom: "title", site: null, notAnalyzed: false, unreadable: false, heading: "Corrected" }));
    expect(titles()[0]).toBe("Corrected");
    await network.answer();
    expect(titles()[0]).toBe("Corrected");
  });

  // Review, fix round 3: after "Analyze this" or "Try again" on an imported
  // image, the server counts it in the import row and leaves its row out.
  it("keeps the row that was opened, with focus on it, when the answer leaves it out", async () => {
    const image = item(2, { kind: "image", title: "Image" });
    const start = { initial: { items: [item(3), image, item(1)], nextCursor: null } };
    const network = server(firstPage(pageOf([3, 1]), { importBacklog: { waiting: 1, total: 1, latest: image.createdAt } }));
    const view = render(home("visible", start));
    noteOpened(image.id);
    await leave(view, start);
    noteSeen(OWNER, image.id, { status: "pending", title: "Image", titleFrom: "kind", site: null, notAnalyzed: false, unreadable: false, heading: "Image" });
    // The browser's history step back to home.
    window.dispatchEvent(new PopStateEvent("popstate"));
    await back(view, start);
    const row = document.querySelector<HTMLElement>(`main li a[href="/items/${image.id}"]`);
    expect(row).not.toBeNull();
    expect(document.activeElement).toBe(row);
    await network.answer();
    expect(titles()).toEqual(["Reading 1 imported image", "Item 3", "Image: Image", "Item 1"]);
    expect(row?.isConnected).toBe(true);
    expect(document.activeElement).toBe(row);
    // As the item page saw it last: waiting to be read again.
    expect(row?.closest("li")?.textContent).toMatch(/Reading/);
  });

  // USE-161: only the answer to the Back from the item keeps its row. A later
  // Back, as from settings, shows home as the server reads it.
  describe("the row that was opened, after the Back from it", () => {
    const image = item(2, { kind: "image", title: "Image" });
    const start = { initial: { items: [item(3), image, item(1)], nextCursor: null } };
    const reading = firstPage(pageOf([3, 1]), { importBacklog: { waiting: 1, total: 1, latest: image.createdAt } });
    const kept = ["Reading 1 imported image", "Item 3", "Image: Image", "Item 1"];
    const folded = ["Reading 1 imported image", "Item 3", "Item 1"];

    /** The address becomes `pathname`: through history, as Back and Forward go, or by a link. */
    function go(pathname: string, throughHistory = true) {
      window.history.replaceState(null, "", pathname);
      if (throughHistory) window.dispatchEvent(new PopStateEvent("popstate"));
    }
    /** Home left for the image, by its row, and shown again by Back. */
    async function backFromItem(view: Drawn) {
      noteOpened(image.id);
      go(`/items/${image.id}`, false);
      await leave(view, start);
      go("/");
      await back(view, start);
    }
    /** Home left for another page, such as settings, and shown again by Back. */
    async function backFromElsewhere(view: Drawn, props: Partial<ListProps> = start) {
      go("/settings", false);
      await leave(view, props);
      go("/");
      await back(view, props);
    }

    afterEach(() => window.history.replaceState(null, "", "/"));

    it("lets it go on the next Back, with the same answer", async () => {
      const network = server(reading, reading);
      const view = render(home("visible", start));
      await backFromItem(view);
      await network.answer();
      expect(titles()).toEqual(kept);
      await backFromElsewhere(view);
      await network.answer();
      expect(titles()).toEqual(folded);
    });

    it("keeps it again on the Back from the item after going forward to it", async () => {
      const network = server(reading, reading, reading);
      const view = render(home("visible", start));
      await backFromItem(view);
      await network.answer();
      await leave(view, start);
      go(`/items/${image.id}`);
      go("/");
      await back(view, start);
      await network.answer();
      expect(titles()).toEqual(kept);
      await backFromElsewhere(view);
      await network.answer();
      expect(titles()).toEqual(folded);
    });

    it("lets go of one deleted in another tab after the Back from it", async () => {
      const network = server(firstPage(start.initial), firstPage(pageOf([3, 1])));
      const view = render(home("visible", start));
      await backFromItem(view);
      await network.answer();
      expect(titles()).toEqual(["Item 3", "Image: Image", "Item 1"]);
      await backFromElsewhere(view);
      await network.answer();
      expect(titles()).toEqual(["Item 3", "Item 1"]);
    });

    it("lets it go on a Back after a link to home", async () => {
      // The wordmark on the item page: home as the server drew it, the image still in it.
      const link = { ...start, serverNow: LOADED_AT + 60_000 };
      const network = server(reading);
      const view = render(home("visible", start));
      noteOpened(image.id);
      go(`/items/${image.id}`, false);
      await leave(view, start);
      go("/", false);
      await back(view, link);
      expect(network.asked).toHaveLength(0);
      expect(titles()).toEqual(["Item 3", "Image: Image", "Item 1"]);
      await backFromElsewhere(view, link);
      await network.answer();
      expect(titles()).toEqual(folded);
    });

    it("lets it go on a Back after one whose answer came once home was left", async () => {
      const network = server(reading, reading);
      const view = render(home("visible", start));
      await backFromItem(view);
      go("/settings", false);
      await leave(view, start);
      await network.answer();
      go("/");
      await back(view, start);
      await network.answer();
      expect(titles()).toEqual(folded);
    });

    it("keeps it on the Back from the item under StrictMode too, where home asks twice", async () => {
      const strict = (mode: "visible" | "hidden") => createElement(StrictMode, null, home(mode, start));
      const network = server(reading, reading, reading, reading, reading);
      const view = render(strict("visible"));
      noteOpened(image.id);
      go(`/items/${image.id}`, false);
      view.rerender(strict("hidden"));
      await settle();
      go("/");
      view.rerender(strict("visible"));
      await settle();
      // Once as home was first drawn, and twice now.
      expect(network.asked).toHaveLength(3);
      await network.answer();
      await network.answer();
      await network.answer();
      expect(titles()).toEqual(kept);
      go("/settings", false);
      view.rerender(strict("hidden"));
      await settle();
      go("/");
      view.rerender(strict("visible"));
      await settle();
      await network.answer();
      await network.answer();
      expect(titles()).toEqual(folded);
    });
  });

  it("keeps the open add sheet and what is typed in it", async () => {
    const user = userEvent.setup();
    const network = server(firstPage(pageOf([4, 3, 2, 1])));
    const view = render(home("visible"));
    await leave(view);
    await back(view);
    await user.click(document.querySelector<HTMLButtonElement>("main > button")!);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" });
    await user.type(box, "A made-up draft");
    await network.answer();
    expect(titles()[0]).toBe("Item 4");
    expect(document.querySelector("dialog")?.open).toBe(true);
    expect(screen.getByRole("textbox", { name: "Link or note" })).toBe(box);
    expect(box.value).toBe("A made-up draft");
    expect(document.activeElement).toBe(box);
  });

  it("keeps a search and its results on screen, and shows the list as it is now once it is cleared", async () => {
    const user = userEvent.setup();
    const network = server(firstPage(pageOf([4, 3, 2, 1])));
    const found: SearchItem = { ...item(1), titleFrom: "title", match: { in: ["title"], meaning: false, loose: false } };
    const start = { search: { ...startSearch(OWNER), text: "made-up", view: { kind: "results" as const, query: "made-up", items: [found], more: false } } };
    const view = render(home("visible", start));
    await leave(view, start);
    await back(view, start);
    await network.answer();
    expect(titles()).toEqual(["Item 1"]);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Search everything you've saved" }).value).toBe("made-up");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(titles()).toEqual(["Item 4", "Item 3", "Item 2", "Item 1"]);
  });
});

// USE-188: where focus goes when home is shown again by a step through
// history, and when home's answer then takes away the control that has it.
// Focus never falls to the page itself.
describe("focus on home shown again by Back", () => {
  const image = item(2, { kind: "image", title: "Image" });
  const start = { initial: { items: [item(3), image, item(1)], nextCursor: null } };
  // The answer to a Back when the image has gone back to waiting: it folds into the import row (USE-161).
  const reading = firstPage(pageOf([3, 1]), { importBacklog: { waiting: 1, total: 1, latest: image.createdAt } });

  /** Home's page as the router holds it: the top bar's "Settings", the heading, the list and the sheet. */
  function page(mode: "visible" | "hidden", props: Partial<ListProps> = start, strict = false) {
    const header = createElement("header", null, createElement(SettingsLink, { className: "" }));
    const main = createElement("main", null, createElement(HomeHeading), createElement(ItemList, { ...HOME, ...props }), createElement(AddControl));
    const drawn = createElement(SaveProvider, null, createElement(Activity, { mode } as ActivityProps, header, main));
    return strict ? createElement(StrictMode, null, drawn) : drawn;
  }
  /** Home left for `pathname` (by pressing its link there, when `by` names one), then shown again by a step back through history. */
  async function awayAndBack(view: Drawn, pathname: string, by: { link?: string; props?: Partial<ListProps>; strict?: boolean } = {}) {
    if (by.link) fireEvent.click(document.querySelector(`header a[href="${by.link}"], main a[href="${by.link}"]`)!);
    window.history.replaceState(null, "", pathname);
    view.rerender(page("hidden", by.props, by.strict));
    await settle();
    window.history.replaceState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    view.rerender(page("visible", by.props, by.strict));
    await settle();
  }
  const rowLink = (row: ListItem) => [...document.querySelectorAll<HTMLElement>(`main li a[href="/items/${row.id}"]`)].find((link) => link.checkVisibility());
  const heading = () => screen.getByRole("heading", { level: 1, name: "Saved items" });

  afterEach(() => window.history.replaceState(null, "", "/"));

  it("goes to Settings on the Back from it, and stays there as the answer folds the row opened before", async () => {
    const network = server(reading, reading);
    const view = render(page("visible"));
    noteOpened(image.id);
    await awayAndBack(view, `/items/${image.id}`);
    // The Back from the item: its row, which this answer keeps.
    expect(document.activeElement).toBe(rowLink(image));
    await network.answer();
    expect(titles()).toEqual(["Reading 1 imported image", "Item 3", "Image: Image", "Item 1"]);
    await awayAndBack(view, "/settings", { link: "/settings" });
    const settings = screen.getByRole("link", { name: "Settings" });
    expect(document.activeElement).toBe(settings);
    await network.answer();
    expect(titles()).toEqual(["Reading 1 imported image", "Item 3", "Item 1"]);
    expect(document.activeElement).toBe(settings);
  });

  it.each([
    ["", false],
    [" under StrictMode, where home asks twice", true],
  ])("moves at once to the row that took its place when the answer folds the row that has focus%s", async (_how, strict) => {
    const network = server(reading, reading, reading);
    const view = render(page("visible", start, strict));
    await awayAndBack(view, "/settings", { strict });
    // The person has gone down the list to the image's row as the answer comes.
    rowLink(image)!.focus();
    const asked = network.asked.length;
    for (let answered = 0; answered < asked; answered += 1) await network.answer();
    expect(titles()).toEqual(["Reading 1 imported image", "Item 3", "Item 1"]);
    expect(rowLink(image)).toBeUndefined();
    expect(document.activeElement).toBe(rowLink(item(1)));
  });

  it("moves at once to the row that took its place when the answer takes away the row whose Delete has focus, and says nothing (USE-214)", async () => {
    const network = server(reading);
    const view = render(page("visible"));
    await awayAndBack(view, "/settings");
    const itsDelete = rowLink(image)!.closest("li")!.querySelector("button")!;
    itsDelete.focus();
    expect(document.activeElement).toBe(itsDelete);
    await network.answer();
    expect(itsDelete.isConnected).toBe(false);
    expect(titles()).toEqual(["Reading 1 imported image", "Item 3", "Item 1"]);
    expect(document.activeElement).toBe(rowLink(item(1)));
    expect([...document.querySelectorAll('[role="status"]')].map((region) => region.textContent).join("")).toBe("");
  });

  it("moves at once to the row above when the row that folds was the last", async () => {
    const last = item(1, { kind: "image", title: "Image" });
    const props = { initial: { items: [item(3), item(2), last], nextCursor: null } };
    const network = server(firstPage(pageOf([3, 2]), { importBacklog: { waiting: 1, total: 1, latest: last.createdAt } }));
    const view = render(page("visible", props));
    await awayAndBack(view, "/settings", { props });
    rowLink(last)!.focus();
    await network.answer();
    expect(document.activeElement).toBe(rowLink(item(2)));
  });

  it("moves at once to home's heading when the answer takes away a control that is not a row", async () => {
    // The import is read meanwhile: its row goes.
    const props = { initial: pageOf([3, 2, 1]), importBacklog: BACKLOG };
    const network = server(firstPage(pageOf([3, 2, 1])));
    const view = render(page("visible", props));
    await awayAndBack(view, "/import", { link: "/import", props });
    const importRow = screen.getByRole("link", { name: /^Reading 10 imported images/ });
    expect(document.activeElement).toBe(importRow);
    await network.answer();
    expect(importRow.isConnected).toBe(false);
    expect(document.activeElement).toBe(heading());
  });

  // USE-201: Back pressed while "Deleting…" showed, and the delete finished
  // with home shown. The item page, hidden, tells home; it moves no focus.
  describe("when a delete that an item page left hidden finished takes a row away", () => {
    it.each([
      ["", false],
      [" under StrictMode", true],
    ])("moves at once to the row that took its place when that row had focus, and says Item deleted. without focusing it%s", async (_how, strict) => {
      const network = server(firstPage(pageOf([3, 2, 1])), firstPage(pageOf([3, 2, 1])));
      const props = { initial: pageOf([3, 2, 1]) };
      const view = render(page("visible", props, strict));
      await awayAndBack(view, `/items/${item(2).id}`, { props, strict });
      for (let answered = network.asked.length; answered > 0; answered -= 1) await network.answer();
      rowLink(item(2))!.focus();
      await act(async () => noteDeleted(OWNER, item(2).id, "announce"));
      expect(titles()).toEqual(["Item 3", "Item 1"]);
      expect(document.activeElement).toBe(rowLink(item(1)));
      // Read out from its status region a moment after the line is in, as after any Back from a delete.
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 150))));
      expect([...document.querySelectorAll('[role="status"]')].map((region) => region.textContent)).toContain("Item deleted.");
      expect(document.activeElement).toBe(rowLink(item(1)));
    });

    it("leaves focus where it is when another row goes", async () => {
      const network = server(firstPage(pageOf([3, 2, 1])));
      const props = { initial: pageOf([3, 2, 1]) };
      const view = render(page("visible", props));
      await awayAndBack(view, `/items/${item(2).id}`, { props });
      await network.answer();
      rowLink(item(3))!.focus();
      await act(async () => noteDeleted(OWNER, item(2).id, "announce"));
      expect(titles()).toEqual(["Item 3", "Item 1"]);
      expect(document.activeElement).toBe(rowLink(item(3)));
    });
  });

  it("is left alone when the answer keeps the control that has it", async () => {
    const network = server(firstPage(pageOf([4, 3, 2, 1])));
    const view = render(page("visible", start));
    await awayAndBack(view, "/settings", { link: "/settings" });
    await network.answer();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Settings" }));
  });

  // An empty library shows a skeleton until its answer is in: the guide's
  // link is not on screen when home is shown again.
  describe("on a Back to an empty library from a link in its guide", () => {
    const EMPTY = { initial: pageOf([]) };
    const importLink = () => screen.queryByRole("link", { name: "Import screenshots" });

    // What moves the page, in the order it does: to a place, or an element into the room above the Save button.
    let moves: (number | Element)[] = [];
    const scrolledTo = (at: number) => vi.spyOn(window, "scrollY", "get").mockReturnValue(at);
    beforeEach(() => {
      moves = [];
      vi.spyOn(window, "scrollTo").mockImplementation(((to: ScrollToOptions) => void moves.push(to.top!)) as typeof window.scrollTo);
      vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element, how) {
        expect(how).toEqual({ block: "nearest", inline: "nearest", behavior: "instant" });
        moves.push(this);
      });
    });
    afterEach(() => void vi.restoreAllMocks());

    // USE-397: the skeleton is shorter than the guide, so the browser loses the place.
    it("goes back to where the guide was left as the guide comes back, and no further than shows the link whole", async () => {
      const network = server(firstPage(pageOf([])), null!, firstPage(pageOf([])));
      const view = render(page("visible", EMPTY));
      // Answered, with no answer at all, and answered again from another place.
      for (const at of [420, 420, 180]) {
        scrolledTo(at);
        fireEvent.click(importLink()!);
        // Where the skeleton leaves the page.
        scrolledTo(35);
        await awayAndBack(view, "/import", { props: EMPTY });
        expect(moves).toEqual([]);
        await network.answer();
        expect(document.activeElement).toBe(importLink());
        expect(moves).toEqual([at, importLink()]);
        moves = [];
      }
    });

    it("goes back there too when the router has let home go, and Back makes it again", async () => {
      const network = server(firstPage(pageOf([])));
      const view = render(page("visible", EMPTY));
      scrolledTo(420);
      fireEvent.click(importLink()!);
      view.unmount();
      scrolledTo(35);
      window.dispatchEvent(new PopStateEvent("popstate"));
      render(page("visible", EMPTY));
      await settle();
      expect(importLink()).toBeNull();
      await network.answer();
      expect(document.activeElement).toBe(importLink());
      expect(moves).toEqual([420, importLink()]);
    });

    it.each([
      ["", false],
      [" under StrictMode, where home asks twice", true],
    ])("waits on the heading, then goes back to the link once the guide is back%s", async (_how, strict) => {
      const network = server(firstPage(pageOf([])), firstPage(pageOf([])), firstPage(pageOf([])));
      let answered = 0;
      const answerAll = async () => {
        for (; answered < network.asked.length; answered += 1) await network.answer();
      };
      const view = render(page("visible", EMPTY, strict));
      // Under StrictMode the first mount looks like home shown again, and asks too.
      await answerAll();
      expect(importLink()).not.toBeNull();
      await awayAndBack(view, "/import", { link: "/import", props: EMPTY, strict });
      expect(importLink()).toBeNull();
      expect(document.activeElement).toBe(heading());
      await answerAll();
      expect(importLink()).not.toBeNull();
      expect(document.activeElement).toBe(importLink());
    });

    it("goes to the import row instead once an import has started, as it leads to the same page", async () => {
      const network = server(firstPage(pageOf([]), { importBacklog: BACKLOG }));
      const view = render(page("visible", EMPTY));
      await awayAndBack(view, "/import", { link: "/import", props: EMPTY });
      expect(document.activeElement).toBe(heading());
      await network.answer();
      expect(importLink()).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("link", { name: /^Reading 10 imported images/ }));
      expect(document.activeElement?.getAttribute("href")).toBe("/import");
      expect(moves).toEqual([]);
    });

    it("stays on the heading when the answer brings rows instead of the guide", async () => {
      const network = server(firstPage(pageOf([2, 1])));
      const view = render(page("visible", EMPTY));
      await awayAndBack(view, "/import", { link: "/import", props: EMPTY });
      await network.answer();
      expect(titles()).toEqual(["Item 2", "Item 1"]);
      expect(document.activeElement).toBe(heading());
      expect(moves).toEqual([]);
    });

    it("leaves focus where the person moved it while home asked", async () => {
      const network = server(firstPage(pageOf([])));
      const view = render(page("visible", EMPTY));
      await awayAndBack(view, "/import", { link: "/import", props: EMPTY });
      const settings = screen.getByRole("link", { name: "Settings" });
      settings.focus();
      await network.answer();
      expect(importLink()).not.toBeNull();
      expect(document.activeElement).toBe(settings);
      expect(moves).toEqual([]);
    });
  });

  // Only home's answer moves it: "Show more" going with its last page
  // leaves the browser's place, so the next Tab carries on from there.
  it("is not moved to the heading when Show more goes with its last page", async () => {
    const network = server(firstPage(pageOf([2, 1])));
    const props = { initial: pageOf([4, 3], "after 3") };
    render(page("visible", props));
    const more = screen.getByRole("button", { name: "Show more" });
    more.focus();
    fireEvent.click(more);
    await network.answer();
    expect(titles()).toEqual(["Item 4", "Item 3", "Item 2", "Item 1"]);
    expect(more.isConnected).toBe(false);
    expect(document.activeElement).not.toBe(heading());
  });
});

describe("home that was empty, shown again by Back", () => {
  const EMPTY = { initial: pageOf([]) };
  const nothing = () => screen.queryByRole("heading", { name: "Save your first item" });
  const loading = () => screen.queryByText("Loading your items…");

  it.each([
    ["the items saved meanwhile", firstPage(pageOf([1]))],
    ["the import row of images still waiting to be read", firstPage(pageOf([]), { importBacklog: BACKLOG })],
  ])("never says that nothing is saved before it shows %s", async (_what, answer) => {
    const network = server(answer);
    const view = render(home("visible", EMPTY));
    expect(nothing()).not.toBeNull();
    await leave(view, EMPTY);
    await back(view, EMPTY);
    expect(nothing()).toBeNull();
    expect(loading()).not.toBeNull();
    await network.answer();
    expect(nothing()).toBeNull();
    expect(loading()).toBeNull();
    expect(titles()).toHaveLength(1);
  });

  it.each([
    ["nothing is saved", firstPage(pageOf([]))],
    ["it can't tell", null],
  ])("says so again when %s", async (_what, answer) => {
    const network = server(...(answer ? [answer] : []));
    const view = render(home("visible", EMPTY));
    await leave(view, EMPTY);
    await back(view, EMPTY);
    await network.answer();
    expect(nothing()).not.toBeNull();
    expect(loading()).toBeNull();
  });

  it("says so when a link shows it, though home was left before an answer came", async () => {
    server();
    const view = render(home("visible", EMPTY));
    await leave(view, EMPTY);
    await back(view, EMPTY);
    expect(loading()).not.toBeNull();
    await leave(view, EMPTY);
    await back(view, { ...EMPTY, serverNow: LOADED_AT + 60_000 });
    expect(loading()).toBeNull();
    expect(nothing()).not.toBeNull();
  });

  // USE-251: the item page went, and its Delete with it. A page that is shown
  // draws in a task of its own, and what runs after its change comes later still.
  it("has focus on Item deleted. by the end of the task that shows home in the deleted item's place", async () => {
    server(firstPage(pageOf([2])));
    const start = { initial: pageOf([1, 2]) };
    const show = renderKept((mode) => home(mode, start));
    await act(async () => show("hidden"));
    noteDeleted(OWNER, item(1).id, "focus");
    const main = document.querySelector<HTMLElement>("main")!;
    expect(main.style.display).toBe("none");
    const focused = await focusWhenDrawn(() => main.style.display !== "none", () => show("visible"));
    expect(focused?.textContent).toBe("Item deleted.");
    await settle();
    expect(document.activeElement).toBe(focused);
  });

  it("says so at once, with focus on it, when the item page deleted the last item", async () => {
    const network = server(firstPage(pageOf([])));
    const start = { initial: pageOf([1]) };
    const view = render(home("visible", start));
    await leave(view, start);
    noteDeleted(OWNER, item(1).id, "focus");
    await back(view, start);
    expect(nothing()).not.toBeNull();
    expect(screen.getByText("Item deleted.")).toBeTruthy();
    const focused = document.activeElement;
    expect(focused?.textContent).toBe("Item deleted.");
    await network.answer();
    expect(nothing()).not.toBeNull();
    expect(document.activeElement).toBe(focused);
  });
});

describe("home shown again by a link to it", () => {
  it("shows what the server drew for the link, and asks for nothing", async () => {
    const network = server();
    const view = render(home("visible", { importBacklog: BACKLOG }));
    expect(screen.getByText("Reading 10 imported images")).toBeTruthy();
    await leave(view, { importBacklog: BACKLOG });
    await back(view, { initial: pageOf([5, 4, 3, 2, 1]), serverNow: LOADED_AT + 60_000, importBacklog: { ...BACKLOG, waiting: 8 } });
    expect(titles()).toEqual(["Reading 8 imported images", "Item 5", "Item 4", "Item 3", "Item 2", "Item 1"]);
    expect(network.asked).toEqual([]);
  });

  it("shows it too when home is on screen, as when the wordmark is pressed there", async () => {
    const network = server();
    const view = render(home("visible"));
    await back(view, { initial: pageOf([4, 3, 2, 1]), serverNow: LOADED_AT + 60_000 });
    expect(titles()).toEqual(["Item 4", "Item 3", "Item 2", "Item 1"]);
    expect(network.asked).toEqual([]);
  });

  it("asks on the next Back after that", async () => {
    const later = { initial: pageOf([4, 3, 2, 1]), serverNow: LOADED_AT + 60_000 };
    const network = server(firstPage(pageOf([5, 4, 3, 2, 1])));
    const view = render(home("visible"));
    await back(view, later);
    await leave(view, later);
    await back(view, later);
    expect(network.asked).toHaveLength(1);
    await network.answer();
    expect(titles()[0]).toBe("Item 5");
  });

  it("never takes an older page for a newer one, and asks instead", async () => {
    const network = server(firstPage(pageOf([5, 4, 3, 2, 1])));
    const view = render(home("visible", { initial: pageOf([4, 3, 2, 1]), serverNow: LOADED_AT + 60_000 }));
    await leave(view, { initial: pageOf([4, 3, 2, 1]), serverNow: LOADED_AT + 60_000 });
    await back(view);
    expect(titles()[0]).toBe("Item 4");
    expect(network.asked).toHaveLength(1);
    await network.answer();
    expect(titles()[0]).toBe("Item 5");
  });

  it.each([
    ["none wait", null],
    ["it could not be read", undefined],
  ])("shows nothing of another account's, nor its import row when %s", async (_what, importBacklog) => {
    server();
    const view = render(home("visible", { importBacklog: BACKLOG }));
    view.rerender(home("visible", { owner: OTHER, initial: pageOf([9]), importBacklog, serverNow: LOADED_AT + 60_000 }));
    await settle();
    expect(titles()).toEqual(["Item 9"]);
  });

  it("nor another account's import row when both pages were read at once", async () => {
    server();
    const view = render(home("visible", { importBacklog: BACKLOG }));
    view.rerender(home("visible", { owner: OTHER, initial: pageOf([9]), importBacklog: null }));
    expect(titles()).toEqual(["Item 9"]);
    await settle();
    expect(titles()).toEqual(["Item 9"]);
  });
});

// An imported image joins the list at the time it was uploaded, once it is
// read: not at the top, as everything else saved does (QA's round 1).
describe("home shown again while imported images are read", () => {
  const STATUS: BudgetStatus = { spentUsd: 0.1, ceilingUsd: 0.3, paused: null, resumesAt: null };
  /** Items 8, 7, 2 and 1, the last two from Show more; images wait. */
  const START: Partial<ListProps> = { initial: pageOf([8, 7], "after 7"), importBacklog: BACKLOG };
  const SHOW_MORE = firstPage(pageOf([2, 1]), { importBacklog: undefined });
  const ALL = [8, 7, 6, 5, 4, 3, 2, 1].map((n) => `Item ${n}`);
  async function startDownTheList(...answers: (() => Response)[]) {
    const network = server(SHOW_MORE, ...answers);
    const view = render(home("visible", START));
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await network.answer();
    expect(titles().slice(1)).toEqual(["Item 8", "Item 7", "Item 2", "Item 1"]);
    await leave(view, START);
    network.asked.length = 0;
    return { network, view };
  }

  it("shows every image read meanwhile on Back, wherever its place is, and keeps the person's place", async () => {
    const { network, view } = await startDownTheList(
      firstPage(pageOf([8, 7, 6], "after 6")),
      firstPage(pageOf([5, 4, 3], "after 3")),
      firstPage(pageOf([2, 1])),
      firstPage(pageOf([9, 8], "after 8")),
    );
    await back(view, START);
    const row = [...document.querySelectorAll<HTMLElement>("main li a")].at(-1)!;
    row.focus();
    await network.answer();
    // Not a list with a gap in it.
    expect(titles().slice(1)).toEqual(["Item 8", "Item 7", "Item 2", "Item 1"]);
    await network.answer();
    await network.answer();
    expect(titles()).toEqual(ALL);
    expect(network.asked.map(({ url }) => url)).toEqual(["/api/items", "/api/items?cursor=after%206", "/api/items?cursor=after%203"]);
    expect(row.isConnected).toBe(true);
    expect(document.activeElement).toBe(row);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

    // No image waits any more: the first page is enough.
    await leave(view, START);
    await back(view, START);
    await network.answer();
    expect(titles()).toEqual(["Item 9", ...ALL]);
    expect(network.asked).toHaveLength(4);
  });

  // The line above the rows says that the account's limit turned it away (USE-303, turned-away.page.test.ts).
  it("keeps the rows as they were left when a page is missing, and reads them all on the next Back", async () => {
    const { network, view } = await startDownTheList(
      firstPage(pageOf([8, 7, 6], "after 6")),
      () => Response.json({ error: "slow_down", retryAfter: 30 }, { status: 429, headers: { "retry-after": "30" } }),
      firstPage(pageOf([8, 7, 6], "after 6")),
      firstPage(pageOf([5, 4, 3, 2, 1])),
    );
    await back(view, START);
    const before = document.querySelector("main ul")?.innerHTML;
    await network.answer();
    await network.answer();
    expect(document.querySelector("main ul")?.innerHTML).toBe(before);
    expect(screen.getByText("Too many requests at once. Wait a minute, then try again.")).toBeTruthy();
    await leave(view, START);
    await back(view, START);
    await network.answer();
    await network.answer();
    expect(titles()).toEqual(ALL);
    expect(screen.queryByText(/^Too many requests/)).toBeNull();
    expect(network.asked).toHaveLength(4);
  });

  // QA's round 2: a list longer than Back reads again was cut off there. An
  // image is read before each Back, so each reads on (decision 214).
  it("keeps every row further down than five pages go, with the person's place, on each Back", async () => {
    const pages = (waiting: number) => [20, 18, 16, 14, 12].map((n) => firstPage(pageOf([n, n - 1], `after ${n - 1}`), { importBacklog: { ...BACKLOG, waiting } }));
    const network = server(firstPage(pageOf([18, 16, 14, 12, 10, 8, 6, 4, 3], "after 3")), ...pages(9), ...pages(8));
    const start: Partial<ListProps> = { initial: pageOf([20, 19], "after 19"), importBacklog: BACKLOG };
    const view = render(home("visible", start));
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await network.answer();
    for (const times of [1, 2]) {
      await leave(view, start);
      await back(view, start);
      const row = [...document.querySelectorAll<HTMLElement>("main li a")].find((link) => link.textContent?.includes("Item 4"))!;
      row.focus();
      for (let page = 0; page < 5; page++) await network.answer();
      expect(titles().slice(1)).toEqual([20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 8, 6, 4, 3].map((n) => `Item ${n}`));
      expect(row.isConnected).toBe(true);
      expect(document.activeElement).toBe(row);
      expect(network.asked).toHaveLength(1 + 5 * times);
    }
    // "Show more" goes on from the last row.
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(network.asked.at(-1)?.url).toBe("/api/items?cursor=after%203");
  });

  it("keeps the rows of Show more pressed on Back before home's answer", async () => {
    const network = server(firstPage(pageOf([8, 7], "after 7"), { importBacklog: BACKLOG }), firstPage(pageOf([2, 1]), { importBacklog: undefined }));
    const view = render(home("visible", START));
    await leave(view, START);
    await back(view, START);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await network.answer(1);
    expect(titles().slice(1)).toEqual(["Item 8", "Item 7", "Item 2", "Item 1"]);
    await network.answer();
    expect(titles().slice(1)).toEqual(["Item 8", "Item 7", "Item 2", "Item 1"]);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("asks for no further page once home is left again", async () => {
    const { network, view } = await startDownTheList(firstPage(pageOf([8, 7, 6], "after 6")));
    await back(view, START);
    await leave(view, START);
    await network.answer();
    expect(network.asked).toHaveLength(1);
  });

  it("starts over from the page a link brings, so that none is left out", async () => {
    const { network, view } = await startDownTheList(firstPage(pageOf([5, 4, 3, 2, 1])));
    await back(view, { initial: pageOf([8, 7, 6], "after 6"), serverNow: LOADED_AT + 60_000, importBacklog: null });
    expect(titles()).toEqual(["Item 8", "Item 7", "Item 6"]);
    expect(network.asked).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await network.answer();
    expect(titles()).toEqual(ALL);
  });

  // Decision 214 (USE-190): Back reads past the first page only when an
  // imported image has been read since the rows held were, or more than a
  // page was saved. Otherwise it is one request, however long the list.
  describe("with a long list", () => {
    const WAITING: ImportBacklog = { waiting: 3, total: 3, latest: "2026-12-05T12:59:00+00:00" };
    /** Row `n` of 160, saved `n` seconds before noon: the higher the number, the older. */
    const row = (n: number, change: Partial<ListItem> = {}): ListItem => ({
      ...item(1),
      id: `00000000-0000-4000-8000-1${String(n).padStart(11, "0")}`,
      createdAt: new Date(Date.parse("2026-12-05T12:00:00Z") - n * 1000).toISOString(),
      title: `Row ${n}`,
      ...change,
    });
    const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_unused, n) => row(from + n));
    const at = (from: number, to: number, nextCursor: string | null) => ({ items: rows(from, to), nextCursor });
    /** The first page as Back reads it, while `waiting` imported images wait. */
    const first = (waiting: number | null) => firstPage(at(1, 30, "after 30"), { importBacklog: waiting === null ? null : { ...WAITING, waiting } });
    const START: Partial<ListProps> = { initial: at(1, 30, "after 30"), importBacklog: WAITING };
    const ALL = rows(1, 160).map((item) => item.title);
    const opened = row(120);

    /** The address becomes `pathname`: through history, as Back and Forward go, or by a link. */
    function go(pathname: string, throughHistory = true) {
      window.history.replaceState(null, "", pathname);
      if (throughHistory) window.dispatchEvent(new PopStateEvent("popstate"));
    }
    afterEach(() => window.history.replaceState(null, "", "/"));

    /** 160 rows on screen: the first page, and 130 more from Show more. */
    async function longList(...answers: (() => Response)[]) {
      const network = server(firstPage(at(31, 160, null)), ...answers);
      const view = render(home("visible", START));
      fireEvent.click(screen.getByRole("button", { name: "Show more" }));
      await network.answer();
      expect(titles().slice(1)).toEqual(ALL);
      network.asked.length = 0;
      return { network, view };
    }
    /** Row 120 opened, and home shown again by Back from it, with the answers that come. */
    async function backFromItem(view: Drawn, network: Awaited<ReturnType<typeof longList>>["network"], pages: number) {
      noteOpened(opened.id);
      go(`/items/${opened.id}`, false);
      await leave(view, START);
      go("/");
      await back(view, START);
      for (let page = 0; page < pages; page++) await network.answer();
      const link = document.querySelector<HTMLElement>(`main li a[href="/items/${opened.id}"]`);
      expect(link?.isConnected).toBe(true);
      expect(document.activeElement).toBe(link);
    }

    // Done when 1 and 4: 15 Backs in a minute are 15 of the item page's 60 requests.
    // Each Back draws the whole long list again: a second or two in all, but
    // over half a minute on a busy machine at the lowest priority (USE-234).
    it("asks once for each Back while the same imported images wait, and keeps the place and focus each time", async () => {
      const { network, view } = await longList(...Array.from({ length: 15 }, () => first(3)));
      for (let times = 1; times <= 15; times++) {
        await backFromItem(view, network, 1);
        expect(titles().slice(1)).toEqual(ALL);
        expect(network.asked).toHaveLength(times);
      }
      expect(new Set(network.asked.map(({ url }) => url))).toEqual(new Set(["/api/items"]));
    }, 90_000);

    // Done when 2: an image read between two Backs shows in its place.
    it("reads on once an image has been read, shows it in its place, and asks once on the next Back", async () => {
      const image = row(100, { id: "00000000-0000-4000-8000-200000000001", kind: "image", title: "Read meanwhile", createdAt: new Date(Date.parse("2026-12-05T12:00:00Z") - 100_500).toISOString() });
      const { network, view } = await longList(
        first(3),
        first(2),
        firstPage(at(31, 60, "after 60")),
        firstPage(at(61, 90, "after 90")),
        firstPage({ items: [...rows(91, 100), image, ...rows(101, 120)], nextCursor: "after 120" }),
        firstPage(at(121, 150, "after 150")),
        first(2),
      );
      await backFromItem(view, network, 1);
      expect(network.asked).toHaveLength(1);
      await backFromItem(view, network, 5);
      const withImage = [...ALL.slice(0, 100), "Image: Read meanwhile", ...ALL.slice(100)];
      expect(titles().slice(1)).toEqual(withImage);
      expect(network.asked.map(({ url }) => url)).toEqual([
        "/api/items",
        "/api/items",
        "/api/items?cursor=after%2030",
        "/api/items?cursor=after%2060",
        "/api/items?cursor=after%2090",
        "/api/items?cursor=after%20120",
      ]);
      await backFromItem(view, network, 1);
      expect(titles().slice(1)).toEqual(withImage);
      expect(network.asked).toHaveLength(7);
    }, 30_000);

    // Done when 3: under decision 130 alone, each of these Backs read five pages.
    it("asks once for each Back once no imported image waits, with more than 150 rows on screen", async () => {
      const { network, view } = await longList(
        first(null),
        firstPage(at(31, 60, "after 60")),
        firstPage(at(61, 90, "after 90")),
        firstPage(at(91, 120, "after 120")),
        firstPage(at(121, 150, "after 150")),
        first(null),
        first(null),
        first(null),
      );
      await backFromItem(view, network, 5);
      expect(network.asked).toHaveLength(5);
      for (const times of [6, 7, 8]) {
        await backFromItem(view, network, 1);
        expect(titles()).toEqual(ALL);
        expect(network.asked).toHaveLength(times);
      }
    }, 30_000);

    it("shows nothing of the list once the session is another account's", async () => {
      const { network, view } = await longList(() => Response.json({ ...at(1, 30, "after 30"), importBacklog: null, owner: OTHER }));
      noteOpened(opened.id);
      await leave(view, START);
      await back(view, START);
      await network.answer();
      expect(screen.getByRole("heading", { name: "This tab is out of date" })).toBeTruthy();
      expect(titles()).toEqual([]);
      expect(network.asked).toEqual([{ url: "/api/items", account: OWNER }]);
    });
  });

  // What home shows besides the rows.
  describe("the import row, its estimate and the paused notice", () => {
    const WAITING: ImportBacklog = { waiting: 292, total: 388, latest: "2026-12-05T12:59:00+00:00" };
    // Two days for 292 images. The pause lasts beyond any day these tests run on.
    const PAUSED: BudgetStatus = { spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: "2999-12-06T00:00:00.000Z", importPace: { today: 0, perDay: 150, basis: "typical" } };
    const start: Partial<ListProps> = { initial: pageOf([3, 2], "after 2"), importBacklog: WAITING, budget: PAUSED };
    const importRow = () => document.querySelector("main li")?.textContent;
    const notice = () => document.querySelector("main")?.textContent?.match(/Reading (imported images )?is paused/)?.[0] ?? null;

    it("stay as they were when they could not be read, on Back and with a link alike", async () => {
      const network = server(firstPage(pageOf([3, 2, 1]), { importBacklog: undefined, budget: null }));
      const view = render(home("visible", start));
      await leave(view, start);
      await back(view, start);
      await network.answer();
      for (const rows of [["Item 3", "Item 2", "Item 1"], ["Item 4"]]) {
        expect(titles()).toEqual(["Reading 292 imported images", ...rows]);
        expect(importRow()).toContain("The rest may take about 2\u00a0days");
        expect(notice()).toBe("Reading imported images is paused");
        await back(view, { initial: pageOf([4]), serverNow: LOADED_AT + 60_000, importBacklog: undefined, budget: null });
      }
    });

    it("are as the answer says, when it says", async () => {
      const slower: BudgetStatus = { ...STATUS, importPace: { today: 0, perDay: 10, basis: "own" } };
      const network = server(
        firstPage(pageOf([3, 2, 1]), { importBacklog: { ...WAITING, waiting: 40 }, budget: slower }),
        firstPage(pageOf([3, 2, 1]), { importBacklog: { ...WAITING, waiting: 30 }, budget: STATUS }),
      );
      const view = render(home("visible", start));
      await leave(view, start);
      await back(view, start);
      await network.answer();
      expect(importRow()).toContain("Reading 40 imported images");
      expect(importRow()).toContain("The rest may take about 4\u00a0days");
      expect(notice()).toBeNull();
      // With no pace there is no estimate, and the earlier one is not kept.
      await leave(view, start);
      await back(view, start);
      await network.answer();
      expect(importRow()).toContain("Reading 30 imported images");
      expect(importRow()).not.toContain("may take");
    });

    it("follow Show more's reply in the notice only, and Back keeps that when it can't tell", async () => {
      const user: BudgetStatus = { ...PAUSED, paused: "user", importPace: undefined };
      const network = server(firstPage(pageOf([1]), { importBacklog: undefined, budget: user }), firstPage(pageOf([3, 2, 1]), { importBacklog: undefined, budget: null }));
      const view = render(home("visible", start));
      fireEvent.click(screen.getByRole("button", { name: "Show more" }));
      await network.answer();
      const check = () => {
        expect(notice()).toBe("Reading is paused");
        expect(importRow()).toContain("The rest may take about 2\u00a0days");
      };
      check();
      await leave(view, start);
      await back(view, start);
      await network.answer();
      check();
    });

    // QA's review: none wait and could not be read were the same.
    it("the import row is not taken for nothing saved when it could not be read", async () => {
      const only = { initial: pageOf([]), importBacklog: BACKLOG };
      const network = server(firstPage(pageOf([]), { importBacklog: undefined }), firstPage(pageOf([]), { importBacklog: null }));
      const view = render(home("visible", only));
      await leave(view, only);
      await back(view, only);
      await network.answer();
      expect(titles()).toEqual(["Reading 10 imported images"]);
      expect(screen.queryByRole("heading", { name: "Save your first item" })).toBeNull();
      // None: the row goes.
      await leave(view, only);
      await back(view, only);
      await network.answer();
      expect(titles()).toEqual([]);
      expect(screen.getByRole("heading", { name: "Save your first item" })).toBeTruthy();
    });
  });
});

// QA's round 2: once newer items were saved, home showed what was saved in
// this visit first, as it was when it was saved.
describe("home shown again with an item saved in this visit", () => {
  const SAVED = item(3, { status: "pending", title: "Saved here" });
  /** Home, and a page without home, in a visit in which `added` was saved. */
  const visit = (added: ListItem[]) => {
    const initial = { ...INITIAL_SAVE_STATE, owner: OWNER, added };
    const drawn = (mode: "visible" | "hidden", props: Partial<ListProps>) => createElement(SaveProvider, { initial }, createElement(Activity, { mode } as ActivityProps, createElement("main", null, createElement(ItemList, { ...HOME, ...props }))));
    return { drawn, gone: () => createElement(SaveProvider, { initial }) };
  };
  const OLD: Partial<ListProps> = { initial: pageOf([2, 1]) };
  const NEW: Partial<ListProps> = { initial: pageOf([9, 8], "after 8"), serverNow: LOADED_AT + 60_000 };
  const REST = [firstPage(pageOf([7, 6, 5, 4, 3, 2, 1]))];
  const ALL = [9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `Item ${n}`);

  it("shows it in its place, as it is now, after Back", async () => {
    const { drawn } = visit([SAVED]);
    const network = server(firstPage(pageOf([9, 8], "after 8")), ...REST);
    const view = render(drawn("visible", OLD));
    expect(titles()).toEqual(["Saved here", "Item 2", "Item 1"]);
    view.rerender(drawn("hidden", OLD));
    await settle();
    view.rerender(drawn("visible", OLD));
    await settle();
    expect(titles()).toEqual(["Saved here", "Item 2", "Item 1"]);
    await network.answer();
    await network.answer();
    expect(titles()).toEqual(ALL);
    expect(screen.queryByText(/Reading this/)).toBeNull();
  });

  it.each([
    ["after a link", false],
    ["after a link, when the router has let home go", true],
  ])("leaves it to Show more, when it is further down, %s", async (_what, letGo) => {
    const { drawn, gone } = visit([SAVED]);
    const network = server(...REST);
    const view = render(drawn("visible", OLD));
    view.rerender(letGo ? gone() : drawn("hidden", OLD));
    await settle();
    view.rerender(drawn("visible", NEW));
    await settle();
    expect(titles()).toEqual(["Item 9", "Item 8"]);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await network.answer();
    expect(titles()).toEqual(ALL);
  });

  it("leaves it to Show more when not even five pages reach it", async () => {
    const { drawn } = visit([SAVED]);
    const network = server(...[20, 18, 16, 14, 12].map((n) => firstPage(pageOf([n, n - 1], `after ${n - 1}`))));
    const view = render(drawn("visible", OLD));
    view.rerender(drawn("hidden", OLD));
    await settle();
    view.rerender(drawn("visible", OLD));
    await settle();
    for (let page = 0; page < 5; page++) await network.answer();
    expect(titles()).toEqual([20, 19, 18, 17, 16, 15, 14, 13, 12, 11].map((n) => `Item ${n}`));
  });

  // Review, fix round 3: with the device's clock behind, a row saved while
  // Back's answer was on its way was taken to be further down, and hidden.
  it("shows first one saved while Back's answer is on its way, whatever the device's clock says", async () => {
    let save: (row: ListItem) => void = () => {};
    function Saver() {
      const { dispatch } = useSave();
      // Its row shows at the tap, and is saved when the server says so (USE-172).
      save = (row) => {
        dispatch({
          type: "start",
          key: 0,
          item: { ...row, status: "saving" },
          draft: { ...EMPTY_DRAFT, id: row.id, text: "x" },
          sending: { kind: "text", input: { kind: "note", id: row.id, note: "x" } },
          quiet: false,
        });
        dispatch({ type: "saved", id: row.id, skipAi: false });
      };
      return null;
    }
    const initial = { ...INITIAL_SAVE_STATE, owner: OWNER };
    const drawn = (mode: "visible" | "hidden") =>
      createElement(SaveProvider, { initial }, createElement(Activity, { mode } as ActivityProps, createElement("main", null, createElement(ItemList, { ...HOME, ...OLD }))), createElement(Saver));
    // Reaches the rows held, so it is the only page asked for.
    const network = server(firstPage({ items: [item(9), item(8), item(2)], nextCursor: "after 2" }));
    const view = render(drawn("visible"));
    view.rerender(drawn("hidden"));
    await settle();
    view.rerender(drawn("visible"));
    await settle();
    // An hour behind the server's clock.
    await act(async () => save(item(30, { status: "pending", title: "Saved just now", createdAt: "2026-12-05T11:30:00+00:00" })));
    await network.answer();
    expect(titles()).toEqual(["Saved just now", "Item 9", "Item 8", "Item 2", "Item 1"]);
    expect(network.asked).toHaveLength(1);
  });

  it("still shows first one that the server has not sent yet, and a row still saving", async () => {
    const newest = item(30, { status: "pending", title: "Saved just now" });
    const saving = item(3, { kind: "image", status: "saving", title: "Image" });
    const { drawn } = visit([newest, saving]);
    server();
    const view = render(drawn("visible", OLD));
    view.rerender(drawn("visible", NEW));
    await settle();
    expect(titles().map((title) => title?.replace(/ ?(Saving…|·).*/, ""))).toEqual(["Saved just now", "Item 9", "Item 8"]);
    expect(document.querySelectorAll("main li")).toHaveLength(4);
    expect(screen.getByText("Saving…")).toBeTruthy();
  });
});

// The router keeps 3 routes at a time. Home that it has let go of is made
// again by Back, from what the server first drew it with.
describe("home that the router has let go of, made again by Back", () => {
  const gone = () => createElement(SaveProvider);
  const READY = { status: "ready", title: "Read now", titleFrom: "title", site: null, notAnalyzed: false, unreadable: false, heading: "Read now" } as const;

  it("asks for what is saved now", async () => {
    const network = server(firstPage(pageOf([4, 3, 2, 1])), firstPage(pageOf([5, 4, 3, 2, 1])));
    const view = render(home("visible"));
    for (const [newest, held] of [
      ["Item 4", [3, 2, 1]],
      ["Item 5", [4, 3, 2, 1]],
    ] as const) {
      view.rerender(gone());
      await back(view);
      // The rows home held when it was let go of, until the answer (USE-193).
      expect(titles()).toEqual(held.map((n) => `Item ${n}`));
      await network.answer();
      expect(titles()[0]).toBe(newest);
    }
    expect(network.asked).toHaveLength(2);
  });

  it("shows the import row and the notice it held when it was let go of, though the server drew it with neither", async () => {
    const allowance = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2026-12-24T00:00:00.000Z", reached: true };
    const around = { importBacklog: BACKLOG, dataBudget: allowance };
    const network = server(firstPage(pageOf([3, 2, 1]), around), firstPage(pageOf([3, 2, 1]), around));
    const importRow = () => screen.queryByRole("link", { name: /^Reading 10 imported images/ });
    const paused = () => screen.queryByText(/^Images are paused until /);
    const view = render(home("visible"));
    await settle();
    expect([importRow(), paused()]).toEqual([null, null]);
    await leave(view);
    await back(view);
    await network.answer();
    expect(importRow()).toBeTruthy();
    expect(paused()).toBeTruthy();
    view.rerender(gone());
    await back(view);
    // Before the answer.
    expect(network.asked).toHaveLength(2);
    expect(importRow()).toBeTruthy();
    expect(paused()).toBeTruthy();
    await network.answer();
    expect(importRow()).toBeTruthy();
    expect(paused()).toBeTruthy();
  });

  it("never says that nothing is saved before it knows", async () => {
    const network = server(firstPage(pageOf([1])));
    const start = { initial: pageOf([]) };
    const view = render(home("visible", start));
    view.rerender(gone());
    await back(view, start);
    expect(screen.queryByRole("heading", { name: "Save your first item" })).toBeNull();
    await network.answer();
    expect(titles()).toEqual(["Item 1"]);
  });

  it("shows a row as the item page last saw it, and then as the server sends it", async () => {
    const network = server(firstPage(pageOf([3, 2, 1])));
    const start = { initial: { items: [item(3, { status: "pending", title: "Not read yet" }), item(2), item(1)], nextCursor: null } };
    const view = render(home("visible", start));
    noteSeen(OWNER, item(3).id, READY);
    view.rerender(gone());
    await back(view, start);
    expect(titles()[0]).toBe("Read now");
    await network.answer();
    expect(titles()[0]).toBe("Item 3");
  });

  it("takes what a link brings instead, and asks for nothing", async () => {
    const network = server();
    const view = render(home("visible"));
    noteSeen(OWNER, item(4).id, { ...READY, status: "pending", title: "Not read yet" });
    view.rerender(gone());
    await back(view, { initial: pageOf([4, 3, 2, 1]), serverNow: LOADED_AT + 60_000 });
    expect(titles()[0]).toBe("Item 4");
    expect(network.asked).toEqual([]);
  });

  // USE-193: what home held comes back with it, every page of it, in the
  // first render. The browser then puts the view back where it was, as for a
  // kept home, which only headless Chrome can show (tests/built/home-again.test.ts).
  describe("with every page it had loaded", () => {
    /** Row `n` of a long list, saved `n` seconds before noon: the higher the number, the older. */
    const row = (n: number, change: Partial<ListItem> = {}): ListItem => ({
      ...item(1),
      id: `00000000-0000-4000-8000-3${String(n).padStart(11, "0")}`,
      createdAt: new Date(Date.parse("2026-12-05T12:00:00Z") - n * 1000).toISOString(),
      title: `Row ${n}`,
      ...change,
    });
    const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_unused, n) => row(from + n));
    const at = (from: number, to: number, nextCursor: string | null): ItemsPage => ({ items: rows(from, to), nextCursor });
    const named = (from: number, to: number) => rows(from, to).map((row) => row.title);
    const START: Partial<ListProps> = { initial: at(1, 30, "after 30") };
    const FIRST = firstPage(at(1, 30, "after 30"));
    const link = (row: ListItem) => document.querySelector<HTMLElement>(`main li a[href="/items/${row.id}"]`);
    const replaceAddress = (pathname: string) => History.prototype.replaceState.call(window.history, null, "", pathname);

    /** 75 rows on screen: the first page of 30, and "Show more" twice, for 30 and then 15. */
    async function seventyFive(...answers: (() => Response)[]) {
      const network = server(firstPage(at(31, 60, "after 60")), firstPage(at(61, 75, null)), ...answers);
      const view = render(home("visible", START));
      for (let press = 0; press < 2; press++) {
        fireEvent.click(screen.getByRole("button", { name: "Show more" }));
        await network.answer();
      }
      expect(titles()).toEqual(named(1, 75));
      network.asked.length = 0;
      return { network, view };
    }

    afterEach(() => {
      vi.restoreAllMocks();
      replaceAddress("/");
    });

    it("draws all of them before any answer, keeps them with it, and asks once, for the first page", async () => {
      const { network, view } = await seventyFive(FIRST);
      view.rerender(gone());
      await back(view, START);
      expect(titles()).toEqual(named(1, 75));
      expect(network.asked).toEqual([{ url: "/api/items", account: OWNER }]);
      await network.answer();
      expect(titles()).toEqual(named(1, 75));
      expect(network.asked).toHaveLength(1);
    });

    it("puts focus back on the row that was opened, far down the list", async () => {
      const { network, view } = await seventyFive(FIRST);
      const opened = row(50);
      // The row's press notes it, as in the app; then the item page, the router lets home go, and Back.
      fireEvent.click(link(opened)!);
      replaceAddress(`/items/${opened.id}`);
      await leave(view, START);
      view.rerender(gone());
      replaceAddress("/");
      window.dispatchEvent(new PopStateEvent("popstate"));
      await back(view, START);
      expect(document.activeElement).toBe(link(opened));
      await network.answer();
      expect(document.activeElement).toBe(link(opened));
      expect(titles()).toEqual(named(1, 75));
    });

    it("writes nothing to storage, the address or the history entry", async () => {
      const setItem = vi.spyOn(Storage.prototype, "setItem");
      const pushState = vi.spyOn(window.history, "pushState");
      const replaceState = vi.spyOn(window.history, "replaceState");
      const address = window.location.href;
      const { network, view } = await seventyFive(FIRST);
      view.rerender(gone());
      await back(view, START);
      await network.answer();
      expect(titles()).toEqual(named(1, 75));
      expect(setItem).not.toHaveBeenCalled();
      expect(pushState).not.toHaveBeenCalled();
      expect(replaceState).not.toHaveBeenCalled();
      expect(window.location.href).toBe(address);
      expect(window.history.state).toBeNull();
      // happy-dom has no IndexedDB: any use of it would throw and fail this test.
      expect("indexedDB" in window).toBe(false);
    });

    it("draws a list longer than 150 rows whole, before any answer, and asks once", async () => {
      const network = server(firstPage(at(31, 200, null)), FIRST);
      const view = render(home("visible", START));
      fireEvent.click(screen.getByRole("button", { name: "Show more" }));
      await network.answer();
      view.rerender(gone());
      await back(view, START);
      expect(titles()).toEqual(named(1, 200));
      await network.answer();
      expect(titles()).toEqual(named(1, 200));
      expect(network.asked.map(({ url }) => url)).toEqual(["/api/items?cursor=after%2030", "/api/items"]);
    });

    it("starts over from the newest, with Show more, once more than 150 were saved meanwhile, as a kept home does", async () => {
      /** Saved `n` seconds after noon, since home was left. */
      const newer = (n: number) => row(n, { id: `00000000-0000-4000-8000-4${String(n).padStart(11, "0")}`, createdAt: new Date(Date.parse("2026-12-05T12:00:00Z") + n * 1000).toISOString(), title: `New ${n}` });
      const newPage = (top: number) => firstPage({ items: Array.from({ length: 30 }, (_unused, n) => newer(top - n)), nextCursor: `before ${top - 29}` });
      const network = server(firstPage(at(31, 200, null)), ...[200, 170, 140, 110, 80].map(newPage));
      const view = render(home("visible", START));
      fireEvent.click(screen.getByRole("button", { name: "Show more" }));
      await network.answer();
      view.rerender(gone());
      await back(view, START);
      expect(titles()).toEqual(named(1, 200));
      for (let page = 0; page < 5; page++) await network.answer();
      expect(titles()).toEqual(Array.from({ length: 150 }, (_unused, n) => `New ${200 - n}`));
      expect(screen.getByRole("button", { name: "Show more" })).toBeTruthy();
      expect(network.asked).toHaveLength(6);
    });

    it('brings back a "Show more" left on its way as not asked: its page is not drawn, and a press asks for it again', async () => {
      const network = server(firstPage(at(31, 60, "after 60")));
      const view = render(home("visible", START));
      fireEvent.click(screen.getByRole("button", { name: "Show more" }));
      await settle();
      expect(screen.getByRole("button", { name: "Loading…" })).toBeTruthy();
      await leave(view, START);
      // Its answer comes while home is hidden, then the router lets home go.
      await network.answer();
      view.rerender(gone());
      await back(view, START);
      expect(titles()).toEqual(named(1, 30));
      const more = screen.getByRole("button", { name: "Show more" });
      expect(more.getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(more);
      expect(network.asked.map(({ url }) => url)).toEqual(["/api/items?cursor=after%2030", "/api/items", "/api/items?cursor=after%2030"]);
    });

    it("is not drawn by a link to home: only the link's page is, and nothing is asked", async () => {
      const { network, view } = await seventyFive();
      view.rerender(gone());
      await back(view, { initial: at(1, 30, "after 30"), serverNow: LOADED_AT + 60_000 });
      expect(titles()).toEqual(named(1, 30));
      expect(network.asked).toEqual([]);
    });

    // Threat 53: the copy is for one account.
    describe("and another account", () => {
      const theirs = { items: [item(9, { id: "00000000-0000-4000-8000-900000000009", title: "Theirs" })], nextCursor: null };
      /** Home's page with the top bar's "Settings", which stays when the list is taken down, as `page` above has it. */
      const withBar = (props: Partial<ListProps>) =>
        createElement(
          SaveProvider,
          null,
          createElement(Activity, { mode: "visible" } as ActivityProps, createElement("header", null, createElement(SettingsLink, { className: "" })), createElement("main", null, createElement(ItemList, { ...HOME, ...props }))),
        );
      const notice = () => screen.queryByRole("heading", { name: "This tab is out of date" });

      it.each([
        ["drawn for the first time", false],
        ["made again", true],
      ])("draws none of the kept rows on the other account's home %s, and the copy is theirs from then on", async (_how, again) => {
        const { view } = await seventyFive();
        view.rerender(gone());
        if (again) noteDrawn(OTHER, LOADED_AT);
        await back(view, { owner: OTHER, initial: theirs });
        expect(titles()).toEqual(["Theirs"]);
        expect(keptHome(OWNER)).toBeNull();
        expect(keptHome(OTHER)?.list.loaded.map(({ title }) => title)).toEqual(["Theirs"]);
      });

      it.each([
        ["409 account_changed", () => Response.json({ error: "account_changed" }, { status: 409 })],
        ["a reply for another account", firstPage(pageOf([9]), { owner: OTHER })],
      ])("shows the out-of-date notice in place of the kept rows when the first ask gets %s, and the copy goes", async (_what, answer) => {
        const { network, view } = await seventyFive(answer);
        view.rerender(gone());
        await back(view, START);
        expect(titles()).toEqual(named(1, 75));
        await network.answer();
        expect(notice()).toBeTruthy();
        expect(titles()).toEqual([]);
        expect(keptHome(OWNER)).toBeNull();
        // Focus was on the page itself: it moves to the notice's heading, which is then no alert (USE-248).
        expect(document.activeElement).toBe(notice());
        expect(notice()!.closest("section")!.getAttribute("role")).toBeNull();
        // A further Back draws none of them either.
        view.rerender(gone());
        await back(view, START);
        expect(notice()).toBeTruthy();
        expect(titles()).toEqual([]);
      });

      it("leaves focus on a control that stays, and reads the notice out as an alert instead (USE-248)", async () => {
        const network = server(firstPage(at(31, 60, null)), () => Response.json({ error: "account_changed" }, { status: 409 }));
        const view = render(withBar(START));
        fireEvent.click(screen.getByRole("button", { name: "Show more" }));
        await network.answer();
        view.rerender(gone());
        view.rerender(withBar(START));
        await settle();
        const settings = screen.getByRole("link", { name: "Settings" });
        settings.focus();
        await network.answer();
        expect(notice()).toBeTruthy();
        expect(titles()).toEqual([]);
        expect(keptHome(OWNER)).toBeNull();
        expect(document.activeElement).toBe(settings);
        expect(notice()!.closest("section")!.getAttribute("role")).toBe("alert");
      });

      it("shows it too when Show more on home made again is answered for another account", async () => {
        const network = server(firstPage(at(31, 60, "after 60")), FIRST, firstPage(at(61, 75, null), { owner: OTHER }));
        const view = render(home("visible", START));
        fireEvent.click(screen.getByRole("button", { name: "Show more" }));
        await network.answer();
        view.rerender(gone());
        await back(view, START);
        await network.answer();
        expect(titles()).toEqual(named(1, 60));
        const more = screen.getByRole("button", { name: "Show more" });
        // Pressed, it has focus; it goes with the list.
        more.focus();
        fireEvent.click(more);
        await network.answer();
        expect(notice()).toBeTruthy();
        expect(titles()).toEqual([]);
        expect(keptHome(OWNER)).toBeNull();
        expect(document.activeElement).toBe(notice());
        view.rerender(gone());
        await back(view, START);
        expect(titles()).toEqual([]);
      });
    });
  });

  it("shows a row as the server last sent it, not as the item page saw it before that", async () => {
    const network = server(firstPage(pageOf([3, 2, 1])));
    const start = { initial: { items: [item(3, { status: "pending", title: "Not read yet" }), item(2), item(1)], nextCursor: null } };
    const view = render(home("visible", start));
    act(() => noteSeen(OWNER, item(3).id, { ...READY, status: "pending", title: "Not read yet" }));
    await leave(view, start);
    await back(view, start);
    await network.answer();
    expect(titles()[0]).toBe("Item 3");
    // The router lets home go: Back draws the row as the server sent it, at once.
    view.rerender(gone());
    await back(view, start);
    expect(titles()[0]).toBe("Item 3");
  });
});

// USE-249: a search on screen as the router let home go comes back with home
// made again by Back, as a kept home brings it back: the text, what was below
// the box, the place and the focus, at once, with nothing sent by itself.
describe("home that the router has let go of, made again by Back, with a search", () => {
  const gone = () => createElement(SaveProvider);
  // A made-up word, as typed: its spaces and capitals are kept.
  const MARK = "  Quillwort ZEBRA ";
  const QUERY = "Quillwort ZEBRA";
  const LINKS = { optIn: "https://play.google.com/apps/testing/com.example.tuckaway", group: "https://groups.google.com/g/tuckaway-testers" };
  const PROPS: Partial<ListProps> = { playTest: LINKS };
  const slowed = (retryAfter: number): SlowDown => ({ retryAfter, forTheDay: retryAfter > 60, resetsAt: "2026-12-06T00:00:00.000Z", at: Date.now() });
  /** Result `n`, found by its title, unless told otherwise. */
  const found = (n: number, change: Partial<SearchItem> = {}): SearchItem => ({ ...item(n), titleFrom: "title", match: { in: ["title"], meaning: false, loose: false }, ...change });
  const best = (count: number) => Array.from({ length: count }, (_unused, n) => found(count - n));
  const named = (items: SearchItem[]) => items.map(({ title }) => title);
  const matches = (items: SearchItem[], more = false) => Response.json({ items, more, owner: OWNER });
  /** Search's refusal, for `wait` seconds. */
  const turnedAway = (wait: number) => Response.json({ error: "slow_down", message: "m", retryAfter: wait }, { status: 429, headers: { "retry-after": String(wait) } });
  const searched = (text: string, view: SearchState["view"], change: Partial<SearchState> = {}): SearchState => ({ ...startSearch(OWNER), text, view, ...change });
  const resultsFor = (query: string, items: SearchItem[], more = false): SearchState["view"] => ({ kind: "results", query, items, more });

  const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const box = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Search everything you've saved" });
  const enter = () => fireEvent.keyDown(box(), { key: "Enter" });
  // Hidden, never unmounted, while the box holds text (USE-174).
  const invitationHidden = () => screen.getByText("Help bring Tuckaway to Google Play").closest("[hidden]") !== null;
  const resultLink = (result: SearchItem) => document.querySelector<HTMLElement>(`main li a[href="/items/${result.id}"]`);
  const replaceAddress = (pathname: string) => History.prototype.replaceState.call(window.history, null, "", pathname);
  // Every live region on home is silent: nothing is said again (DESIGN, USE-249 rule 9).
  const said = () => [...document.querySelectorAll("main [role=status]")].map((region) => region.textContent).filter((text) => text !== "");

  /** Requests held until a test answers them, by address. */
  function network() {
    const asked: string[] = [];
    const open: { url: string; answer(response: Response): void }[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      asked.push(url);
      return new Promise<Response>((resolve) => open.push({ url, answer: resolve }));
    });
    return {
      asked,
      searches: () => asked.filter((url) => url === "/api/search").length,
      /** The oldest request to `url` still open gets `response`. */
      async answer(url: string, response: Response) {
        const at = open.findIndex((request) => request.url === url);
        expect(at).not.toBe(-1);
        open.splice(at, 1)[0].answer(response);
        await flush();
      },
    };
  }

  /** Home left for another page (an item's, when `opened` is given, through its row), let go of by the router, and made again by Back. */
  async function awayAndBack(view: Drawn, props: Partial<ListProps> = PROPS, opened?: SearchItem) {
    if (opened) {
      fireEvent.click(resultLink(opened)!);
      replaceAddress(`/items/${opened.id}`);
    } else replaceAddress("/settings");
    view.rerender(home("hidden", props));
    await flush();
    view.rerender(gone());
    replaceAddress("/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    view.rerender(home("visible", props));
    await flush();
  }

  /** Home with `search` on screen, then away, and made again by Back. */
  async function madeAgainWith(search: SearchState, props: Partial<ListProps> = PROPS) {
    const view = render(home("visible", { ...props, search }));
    await flush();
    await awayAndBack(view, props);
    return view;
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: LOADED_AT });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    forgetRefusals();
    replaceAddress("/");
  });

  it("shows the text as typed, the matches and the person's place at once, with focus on the result opened, and sends no search", async () => {
    const requests = network();
    const scrollTo = vi.spyOn(window, "scrollTo");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const pushState = vi.spyOn(window.history, "pushState");
    const replaceState = vi.spyOn(window.history, "replaceState");
    const view = render(home("visible", PROPS));
    await flush();
    fireEvent.change(box(), { target: { value: MARK } });
    await flush(SEARCH_PAUSE_MS);
    await requests.answer("/api/search", matches(best(20)));
    // The label, and the status region saying so.
    expect(screen.getAllByText("20 matches")).toHaveLength(2);
    const opened = best(20)[5];
    expect(opened.title).toBe("Item 15");

    await awayAndBack(view, PROPS, opened);
    // In the first render, before any answer. Only the label says it now.
    expect(box().value).toBe(MARK);
    expect(screen.getByText("20 matches").closest("[role=status]")).toBeNull();
    expect(titles()).toEqual(named(best(20)));
    expect(invitationHidden()).toBe(true);
    expect(document.activeElement).toBe(resultLink(opened));
    expect(said()).toEqual([]);
    expect(scrollTo).not.toHaveBeenCalled();
    await flush(3 * SEARCH_PAUSE_MS);
    expect(requests.searches()).toBe(1);
    // Home asks for its list, as for the list.
    expect(requests.asked.filter((url) => url === "/api/items")).toHaveLength(1);
    expect(document.activeElement).toBe(resultLink(opened));
    // Nothing of it is kept anywhere but in memory.
    expect(setItem).not.toHaveBeenCalled();
    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
    expect(window.location.href).not.toContain("Quillwort");
    expect(JSON.stringify(window.history.state ?? null)).not.toContain("Quillwort");
  });

  describe("in each state it was left in", () => {
    it('"Best 50 matches", with its line', async () => {
      network();
      await madeAgainWith(searched(QUERY, resultsFor(QUERY, best(50), true)));
      expect(screen.getByText("Best 50 matches")).toBeTruthy();
      expect(screen.getByText(/^These are the 50 best matches\./)).toBeTruthy();
      expect(titles()).toHaveLength(50);
    });

    it('"No matches"', async () => {
      const requests = network();
      await madeAgainWith(searched(QUERY, { kind: "none", query: QUERY }));
      expect(screen.getByRole("heading", { name: "No matches" })).toBeTruthy();
      await flush(3 * SEARCH_PAUSE_MS);
      expect(requests.searches()).toBe(0);
    });

    it('"Search didn\'t work": Try again sends one', async () => {
      const requests = network();
      await madeAgainWith(searched(QUERY, { kind: "error", query: QUERY }));
      expect(screen.getByRole("heading", { name: "Search didn't work" })).toBeTruthy();
      await flush(3 * SEARCH_PAUSE_MS);
      expect(requests.searches()).toBe(0);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(requests.searches()).toBe(1);
    });

    it("a minute's refusal: nothing while it lasts, then one search, 400 ms after it ends", async () => {
      const requests = network();
      const minute = slowed(30);
      noteRefusal(OWNER, minute);
      await madeAgainWith(searched(QUERY, { kind: "error", query: QUERY, slowDown: minute }, { slowed: minute }));
      expect(screen.getByRole("heading", { name: "Too many searches" })).toBeTruthy();
      await flush(30_000 - 1);
      expect(requests.searches()).toBe(0);
      await flush(1 + SEARCH_PAUSE_MS - 1);
      expect(requests.searches()).toBe(0);
      await flush(1);
      expect(requests.searches()).toBe(1);
      await flush(10 * SEARCH_PAUSE_MS);
      expect(requests.searches()).toBe(1);
    });

    // USE-326: the refusal goes to a home that isn't on screen, and is over before the person is back.
    it.each<[string, { letGo?: "before the refusal" | "after it" }]>([
      ["kept home", {}],
      ["home let go of after the refusal came", { letGo: "after it" }],
      ["home let go of before it came", { letGo: "before the refusal" }],
    ])("a minute's refusal that came and ended while home was away: it shows, and one search follows after 400 ms (%s)", async (_name, { letGo }) => {
      const requests = network();
      const view = render(home("visible", { ...PROPS, search: searched("cat", resultsFor("cat", best(3))) }));
      await flush();
      fireEvent.change(box(), { target: { value: "cats" } });
      await flush(SEARCH_PAUSE_MS);
      expect(requests.searches()).toBe(1);
      replaceAddress("/settings");
      view.rerender(home("hidden", PROPS));
      await flush();
      if (letGo === "before the refusal") view.rerender(gone());
      await requests.answer("/api/search", turnedAway(30));
      if (letGo === "after it") view.rerender(gone());
      await flush(5 * 60_000);
      expect(requests.searches()).toBe(1);

      replaceAddress("/");
      window.dispatchEvent(new PopStateEvent("popstate"));
      view.rerender(home("visible", PROPS));
      await flush();
      const refusal = () => {
        expect(box().value).toBe("cats");
        expect(screen.getByRole("heading", { name: "Too many searches" })).toBeTruthy();
        expect(titles()).toEqual([]);
        expect(screen.queryByText("3 matches")).toBeNull();
      };
      refusal();
      await flush(SEARCH_PAUSE_MS - 1);
      expect(requests.searches()).toBe(1);
      await flush(1);
      expect(requests.searches()).toBe(2);
      refusal();
      await requests.answer("/api/search", matches(best(2)));
      expect(titles()).toEqual(named(best(2)));
      await flush(5 * 60_000);
      expect(requests.searches()).toBe(2);
    });

    it("a minute's refusal that ended before home was left: it doesn't come back, and nothing is sent", async () => {
      const requests = network();
      const view = render(home("visible", PROPS));
      await flush();
      fireEvent.change(box(), { target: { value: "cats" } });
      await flush(SEARCH_PAUSE_MS);
      await requests.answer("/api/search", turnedAway(30));
      expect(screen.getByRole("heading", { name: "Too many searches" })).toBeTruthy();
      await flush(30_000);
      await flush(SEARCH_PAUSE_MS);
      await requests.answer("/api/search", matches(best(3)));
      expect(requests.searches()).toBe(2);

      await awayAndBack(view);
      expect(screen.getByText("3 matches")).toBeTruthy();
      expect(titles()).toEqual(named(best(3)));
      await flush(5 * 60_000);
      expect(requests.searches()).toBe(2);
    });

    it("the day's refusal: nothing, however long", async () => {
      const requests = network();
      const day = slowed(43_200);
      noteRefusal(OWNER, day);
      await madeAgainWith(searched(QUERY, { kind: "error", query: QUERY, slowDown: day }, { slowed: day }));
      expect(screen.getByRole("heading", { name: "Too many searches today" })).toBeTruthy();
      await flush(60 * 60_000);
      enter();
      expect(requests.searches()).toBe(0);
    });

    it("signed out: the block, with the text in the box", async () => {
      network();
      await madeAgainWith(searched(MARK, { kind: "signed_out", query: QUERY }));
      expect(screen.getByText("You've been signed out. Sign in again to search.")).toBeTruthy();
      expect(box().value).toBe(MARK);
    });

    it("a search on its way: the earlier matches and label, no Searching… and no busy mark; its answer isn't drawn; Enter sends one", async () => {
      const requests = network();
      const view = render(home("visible", { ...PROPS, search: searched("cat", resultsFor("cat", best(3))) }));
      await flush();
      fireEvent.change(box(), { target: { value: "cats" } });
      await flush(SEARCH_PAUSE_MS + SEARCHING_LABEL_MS);
      expect(requests.searches()).toBe(1);
      expect(screen.getByText(SEARCHING_LABEL)).toBeTruthy();
      await awayAndBack(view);
      expect(box().value).toBe("cats");
      expect(screen.getByText("3 matches")).toBeTruthy();
      expect(screen.queryByText(SEARCHING_LABEL)).toBeNull();
      expect(document.querySelector("main [aria-busy]")).toBeNull();
      // The answer to the search given up comes now: it goes to the home that was let go.
      await requests.answer("/api/search", matches(best(9)));
      expect(titles()).toEqual(named(best(3)));
      enter();
      expect(requests.searches()).toBe(2);
    });

    it("one character: the list, with the character in the box", async () => {
      const requests = network();
      const view = render(home("visible", PROPS));
      await flush();
      fireEvent.change(box(), { target: { value: "c" } });
      await awayAndBack(view);
      expect(box().value).toBe("c");
      expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
      await flush(3 * SEARCH_PAUSE_MS);
      expect(requests.searches()).toBe(0);
    });

    it("text typed less than 400 ms before leaving: the list, with the text in the box, and nothing sent until Enter", async () => {
      const requests = network();
      const view = render(home("visible", PROPS));
      await flush();
      fireEvent.change(box(), { target: { value: "harb" } });
      await flush(SEARCH_PAUSE_MS - 100);
      await awayAndBack(view);
      expect(box().value).toBe("harb");
      expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
      await flush(3 * SEARCH_PAUSE_MS);
      expect(requests.searches()).toBe(0);
      enter();
      expect(requests.searches()).toBe(1);
    });
  });

  describe("with what the item page saw meanwhile laid over", () => {
    it("shows a result as it is now, with its reason line, and leaves out one deleted", async () => {
      network();
      const results = best(20).map((result) => (result.title === "Item 3" ? { ...result, titleFrom: "note" as const, title: "From the note", match: { in: ["note" as const], meaning: false, loose: false } } : result));
      const view = render(home("visible", { ...PROPS, search: searched(QUERY, resultsFor(QUERY, results)) }));
      await flush();
      // Its title is from its note, which is what matched: no reason line.
      expect(screen.queryByText("Found in your note")).toBeNull();
      replaceAddress("/settings");
      view.rerender(home("hidden", PROPS));
      await flush();
      // While the person is away, the item page corrects item 3's title and deletes item 5.
      noteSeen(OWNER, item(3).id, { status: "ready", title: "Corrected", titleFrom: "title", site: null, notAnalyzed: false, unreadable: false, heading: "Corrected" });
      noteDeleted(OWNER, item(5).id, "announce");
      view.rerender(gone());
      replaceAddress("/");
      window.dispatchEvent(new PopStateEvent("popstate"));
      view.rerender(home("visible", PROPS));
      await flush();
      expect(titles()).toContain("Corrected");
      // The new title doesn't show the note that matched (USE-50).
      expect(screen.getByText("Found in your note")).toBeTruthy();
      expect(titles()).not.toContain("Item 5");
      expect(screen.getByText("19 matches")).toBeTruthy();
    });

    it('shows "No matches", with focus on it, when the result opened was the only one and was deleted', async () => {
      network();
      const only = found(5);
      const view = render(home("visible", { ...PROPS, search: searched(QUERY, resultsFor(QUERY, [only])) }));
      await flush();
      fireEvent.click(resultLink(only)!);
      replaceAddress(`/items/${only.id}`);
      view.rerender(home("hidden", PROPS));
      await flush();
      noteDeleted(OWNER, only.id, "announce");
      view.rerender(gone());
      replaceAddress("/");
      window.dispatchEvent(new PopStateEvent("popstate"));
      view.rerender(home("visible", PROPS));
      await flush();
      const heading = screen.getByRole("heading", { name: "No matches" });
      expect(document.activeElement).toBe(heading);
    });
  });

  describe("what comes back is what home showed when it was last left", () => {
    it("brings back no search that was cleared before leaving", async () => {
      network();
      const view = render(home("visible", { ...PROPS, search: searched(QUERY, resultsFor(QUERY, best(3))) }));
      await flush();
      fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
      await awayAndBack(view);
      expect(box().value).toBe("");
      expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    });

    it("clears to the list it kept, from the top, with focus in the box", async () => {
      const requests = network();
      const start = { ...PROPS, initial: pageOf([9, 8], "after 8") };
      const view = render(home("visible", start));
      await flush();
      fireEvent.click(screen.getByRole("button", { name: "Show more" }));
      await requests.answer("/api/items?cursor=after%208", firstPage(pageOf([7, 6]))());
      fireEvent.change(box(), { target: { value: MARK } });
      await flush(SEARCH_PAUSE_MS);
      await requests.answer("/api/search", matches(best(3)));
      await awayAndBack(view, start);
      expect(titles()).toEqual(named(best(3)));
      const scrollTo = vi.spyOn(window, "scrollTo");
      fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
      expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6"]);
      expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
      expect(document.activeElement).toBe(box());
    });

    it("shows the box empty on a link to home", async () => {
      network();
      const view = render(home("visible", { ...PROPS, search: searched(QUERY, resultsFor(QUERY, best(3))) }));
      await flush();
      view.rerender(gone());
      view.rerender(home("visible", { ...PROPS, serverNow: LOADED_AT + 60_000 }));
      await flush();
      expect(box().value).toBe("");
      expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    });

    it("is cleared by the wordmark pressed on the item page", async () => {
      network();
      const view = render(home("visible", { ...PROPS, search: searched(QUERY, resultsFor(QUERY, best(3))) }));
      await flush();
      replaceAddress("/items/00000000-0000-4000-8000-000000000003");
      view.rerender(home("hidden", PROPS));
      await flush();
      askForList();
      view.rerender(gone());
      view.rerender(home("visible", PROPS));
      await flush();
      expect(box().value).toBe("");
      expect(titles()).toEqual(["Item 3", "Item 2", "Item 1"]);
    });
  });

  // Threats 53 and 66: the search is part of the copy, for one account.
  describe("and another account", () => {
    const theirs = { items: [item(9, { id: "00000000-0000-4000-8000-900000000009", title: "Theirs" })], nextCursor: null };

    it.each([
      ["drawn for the first time", false],
      ["made again", true],
    ])("brings none of the search back on the other account's home %s", async (_how, again) => {
      network();
      const view = render(home("visible", { ...PROPS, search: searched(MARK, resultsFor(QUERY, best(3))) }));
      await flush();
      view.rerender(gone());
      if (again) noteDrawn(OTHER, LOADED_AT);
      view.rerender(home("visible", { ...PROPS, owner: OTHER, initial: theirs }));
      await flush();
      expect(box().value).toBe("");
      expect(titles()).toEqual(["Theirs"]);
      expect(keptHome(OWNER)).toBeNull();
      expect(keptHome(OTHER)?.search?.text).toBe("");
    });

    it.each([
      ["409 account_changed", () => Response.json({ error: "account_changed" }, { status: 409 })],
      ["a reply for another account", () => Response.json({ ...pageOf([9]), importBacklog: null, budget: null, owner: OTHER })],
    ])("shows the out-of-date notice, with no box and no result, when home's list ask gets %s, and the copy goes", async (_what, answer) => {
      const requests = network();
      const view = await madeAgainWith(searched(MARK, resultsFor(QUERY, best(3))));
      expect(titles()).toEqual(named(best(3)));
      await requests.answer("/api/items", answer());
      const notice = screen.getByRole("heading", { name: "This tab is out of date" });
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(titles()).toEqual([]);
      expect(keptHome(OWNER)).toBeNull();
      // Focus was on the page itself: it moves to the notice's heading, which is then no alert (USE-248).
      expect(document.activeElement).toBe(notice);
      expect(notice.closest("section")!.getAttribute("role")).toBeNull();
      view.rerender(gone());
      view.rerender(home("visible", PROPS));
      await flush();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(titles()).toEqual([]);
    });

    it("moves focus from the result opened to the notice's heading, as the result goes with the screen (USE-248)", async () => {
      const requests = network();
      const opened = found(2);
      const view = render(home("visible", { ...PROPS, search: searched(QUERY, resultsFor(QUERY, [found(3), opened, found(1)])) }));
      await flush();
      await awayAndBack(view, PROPS, opened);
      expect(document.activeElement).toBe(resultLink(opened));
      await requests.answer("/api/items", Response.json({ error: "account_changed" }, { status: 409 }));
      // The result went with the screen: the heading takes focus.
      const notice = screen.getByRole("heading", { name: "This tab is out of date" });
      expect(document.activeElement).toBe(notice);
      expect(notice.closest("section")!.getAttribute("role")).toBeNull();
    });

    it("doesn't hold back the other account's search with a refusal held for this one", async () => {
      const requests = network();
      const view = render(home("visible", { ...PROPS, owner: OTHER, initial: theirs, search: { ...startSearch(OTHER), text: "dogs", view: { kind: "none", query: "dogs" } } }));
      await flush();
      noteRefusal(OWNER, slowed(43_200));
      view.rerender(home("hidden", { ...PROPS, owner: OTHER, initial: theirs }));
      await flush();
      view.rerender(gone());
      view.rerender(home("visible", { ...PROPS, owner: OTHER, initial: theirs }));
      await flush();
      expect(box().value).toBe("dogs");
      expect(screen.getByRole("heading", { name: "No matches" })).toBeTruthy();
      fireEvent.change(box(), { target: { value: "dogs and cats" } });
      await flush(SEARCH_PAUSE_MS);
      expect(requests.searches()).toBe(1);
    });
  });
});

describe("home kept by the browser itself, with its whole document", () => {
  const show = (persisted: boolean) =>
    act(async () => {
      const event = new Event("pageshow") as Event & { persisted: boolean };
      event.persisted = persisted;
      window.dispatchEvent(event);
    });

  it("asks when it is brought back, and not when it is loaded", async () => {
    const network = server(firstPage(pageOf([4, 3, 2, 1])));
    const view = render(home("visible"));
    await show(false);
    expect(network.asked).toEqual([]);
    await show(true);
    await network.answer();
    expect(titles()[0]).toBe("Item 4");

    // Not for a home that is hidden behind another page.
    await leave(view);
    await show(true);
    expect(network.asked).toHaveLength(1);
  });

  it("is not left waiting for an answer by a document that came back while home was hidden", async () => {
    const empty = { initial: pageOf([]) };
    server();
    const view = render(home("visible", empty));
    await leave(view, empty);
    await show(true);
    // A link shows it, still empty: nothing is asked, so nothing is waited for.
    await back(view, { ...empty, serverNow: LOADED_AT + 60_000 });
    expect(screen.queryByText("Loading your items…")).toBeNull();
    expect(screen.getByRole("heading", { name: "Save your first item" })).toBeTruthy();
  });
});
