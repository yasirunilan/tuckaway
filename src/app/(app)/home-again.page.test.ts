import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, type ActivityProps, type ComponentProps, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportBacklog } from "@/lib/import/backlog";
import { noteDeleted, noteSeen, resetOpened } from "@/lib/items/opened";
import { toListItem, type ItemsPage, type ListItem } from "@/lib/items/summary";
import { startSearch } from "@/lib/search/state";
import type { SearchItem } from "@/lib/search/types";

import { AddControl } from "./add-control";
import { ItemList } from "./item-list";
import { SaveProvider } from "./save-provider";

// Home left and shown again (USE-154). The router keeps a page that is left,
// hidden in <Activity>, and Back shows it without asking the server for
// anything, so home asks by itself; a link to home brings what the server
// drew for it. Either way home shows what is saved now, and the person's
// place stays. What the router does is checked by hand, in headless Chrome.

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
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
const HOME: ListProps = { owner: OWNER, initial: pageOf([3, 2, 1]), serverNow: LOADED_AT };

/** Home as the router holds it. The sheet is drawn after the list, as on the page. */
function home(mode: "visible" | "hidden", props: Partial<ListProps> = {}) {
  const list = createElement(ItemList, { ...HOME, ...props });
  const main = createElement("main", null, list, createElement(AddControl));
  return createElement(SaveProvider, null, createElement(Activity, { mode } as ActivityProps, main));
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
const titles = () => [...document.querySelectorAll("main li a")].filter((link) => link.checkVisibility()).map((link) => link.textContent?.replace("Note: ", ""));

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

  // "Show more" is pressed, and home left and shown again before it answers;
  // meanwhile more than a page was saved, so the list starts over.
  it("leaves out a page of Show more that no longer follows the list", async () => {
    const network = server(firstPage(pageOf([1])), firstPage(pageOf([9, 8], "after 8")), firstPage(pageOf([7, 6])));
    const start = { initial: pageOf([3, 2], "after 2") };
    const view = render(home("visible", start));
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await leave(view, start);
    await back(view, start);
    expect(network.asked).toHaveLength(2);
    await network.answer(1);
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
    ["the account's request limits", () => Response.json({ error: "slow_down", retryAfter: 30 }, { status: 429, headers: { "retry-after": "30" } })],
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
    noteSeen(OWNER, item(3).id, { status: "pending", title: "Not read yet", titleFrom: "note", site: null, notAnalyzed: false, unreadable: false });
    await back(view, start);
    expect(titles()[0]).toBe("Not read yet");
    await network.answer();
    expect(titles()[0]).toBe("Item 3");
  });

  it("nor over what the server sent for a home drawn for the first time", async () => {
    server();
    noteSeen(OWNER, item(3).id, { status: "pending", title: "Not read yet", titleFrom: "note", site: null, notAnalyzed: false, unreadable: false });
    render(home("visible"));
    expect(titles()[0]).toBe("Item 3");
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
    const found: SearchItem = { ...item(1), titleFrom: "title", match: { in: ["title"], meaning: false } };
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

describe("home that was empty, shown again by Back", () => {
  const EMPTY = { initial: pageOf([]) };
  const nothing = () => screen.queryByRole("heading", { name: "Nothing saved yet" });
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

  it("shows nothing of another account's, import row included", async () => {
    server();
    const view = render(home("visible", { importBacklog: BACKLOG }));
    view.rerender(home("visible", { owner: OTHER, initial: pageOf([9]), importBacklog: null }));
    await settle();
    expect(titles()).toEqual(["Item 9"]);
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
});
