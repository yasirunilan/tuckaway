import { act, fireEvent, render, screen } from "@testing-library/react";
import { Activity, createElement, type ActivityProps, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PICTURE_FADE } from "@/components/motion";
import { resetOpened } from "@/lib/items/opened";
import { toListItem, UNREADABLE_TITLE, type ItemsPage, type ListItem } from "@/lib/items/summary";
import { EMPTY_DRAFT, INITIAL_SAVE_STATE, type SaveAction } from "@/lib/save/state";

import { ItemList, LoadError } from "./item-list";
import { SaveProvider, useSave } from "./save-provider";

// Rows and pictures arriving on home (USE-312; docs/DESIGN.md, look A's
// moments 6 and 8). A row that has just arrived at the top, saved here or
// brought in when home reads its first page again, starts on the tint, which
// fades over 600ms, linear, in a layer under the row (`.arrive-tint`). No
// other row gets it: not the first rows drawn, nor a page from "Show more".
// A picture that arrives while its box is on screen fades in, and one there
// already shows at once. The simulated page draws no CSS and plays no
// animation: what is checked is what each row asks for, and when.

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));
// "Couldn't load your items" asks for the router, for its "Try again".
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));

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
const pageOf = (ns: number[], nextCursor: string | null = null): ItemsPage => ({ items: ns.map(item), nextCursor });

type ListProps = ComponentProps<typeof ItemList>;
const HOME: ListProps = { owner: OWNER, initial: pageOf([3, 2, 1]), serverNow: LOADED_AT, importBacklog: null };

/**
 * How a test saves a row, as the add sheet does: it shows at the tap,
 * saving, and is saved when the server says so (USE-172). `save` does both
 * at once; `start` only the first.
 */
const saver: { save(row: ListItem): void; start(row: ListItem): void; dispatch(action: SaveAction): void } = { save() {}, start() {}, dispatch() {} };
function Saver() {
  const { dispatch } = useSave();
  const start = (row: ListItem) =>
    dispatch({
      type: "start",
      key: 0,
      item: { ...row, status: "saving" },
      draft: { ...EMPTY_DRAFT, id: row.id, text: "x" },
      sending: { kind: "text", input: { kind: "note", id: row.id, note: "x" } },
      quiet: true,
    });
  Object.assign(saver, {
    start,
    dispatch,
    save: (row: ListItem) => {
      start(row);
      dispatch({ type: "saved", id: row.id, skipAi: true });
    },
  });
  return null;
}
const save = (row: ListItem) => saver.save(row);

/** Home as the router holds it, with a way to save. */
function home(mode: "visible" | "hidden", props: Partial<ListProps> = {}) {
  const list = createElement(Activity, { mode } as ActivityProps, createElement("main", null, createElement(ItemList, { ...HOME, ...props })));
  return createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner: OWNER } }, list, createElement(Saver));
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
  };
}
const firstPage = (page: ItemsPage) => () => Response.json({ ...page, importBacklog: null, budget: null, owner: OWNER });

/** Each row's title, and whether it carries the tint. */
const rows = () =>
  [...document.querySelectorAll("main li")].filter((row) => row.checkVisibility()).map((row) => `${row.querySelector("a")?.textContent?.replace("Note: ", "")}${row.classList.contains("arrive-tint") ? " (tinted)" : ""}`);

type Asked = { row: Element; keyframes: unknown; options: unknown; finish(): void };
let asked: Asked[];

beforeEach(() => {
  resetOpened();
  asked = [];
  // Each fade ends when the test says, as the browser's would after 600ms.
  vi.spyOn(Element.prototype, "animate").mockImplementation(function (this: Element, keyframes, options) {
    let finish = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    asked.push({ row: this, keyframes, options, finish: () => finish() });
    return { finished } as unknown as Animation;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a row that has just arrived at the top of home", () => {
  it("starts a row saved here on the tint, which fades to nothing over 600ms, linear, and no other row", async () => {
    server();
    render(home("visible"));
    await settle();
    expect(rows()).toEqual(["Item 3", "Item 2", "Item 1"]);
    expect(asked).toEqual([]);

    await act(async () => save(item(4)));
    expect(rows()).toEqual(["Item 4 (tinted)", "Item 3", "Item 2", "Item 1"]);
    expect(asked).toHaveLength(1);
    expect(asked[0].row).toBe(document.querySelector("main li"));
    // The layer under the row starts opaque and fades to its own nothing: only its opacity moves.
    expect(asked[0].keyframes).toEqual([{ opacity: 1, offset: 0 }]);
    expect(asked[0].options).toEqual({ duration: 600, easing: "linear", pseudoElement: "::before" });
  });

  it("loses the tint once its fade has run, and doesn't play it again when home is shown again", async () => {
    server();
    const view = render(home("visible"));
    await act(async () => save(item(6)));
    await act(async () => asked[0].finish());
    expect(rows()).toEqual(["Item 6", "Item 3", "Item 2", "Item 1"]);

    view.rerender(home("hidden"));
    await settle();
    view.rerender(home("visible"));
    await settle();
    expect(rows()[0]).toBe("Item 6");
    expect(asked).toHaveLength(1);
  });

  it("keeps the one fade going when home is hidden and shown again before it has run", async () => {
    server();
    const view = render(home("visible"));
    await act(async () => save(item(7)));
    view.rerender(home("hidden"));
    await settle();
    view.rerender(home("visible"));
    await settle();
    // React gave the row back as it showed the page again: no second fade.
    expect(asked).toHaveLength(1);
    expect(rows()[0]).toBe("Item 7 (tinted)");
    await act(async () => asked[0].finish());
    expect(rows()[0]).toBe("Item 7");
  });

  it("tints the rows that home brings in when it reads its first page again on Back, not those it had", async () => {
    const network = server(firstPage(pageOf([9, 8, 3, 2, 1])));
    const view = render(home("visible"));
    view.rerender(home("hidden"));
    await settle();
    view.rerender(home("visible"));
    await settle();
    expect(asked).toEqual([]);
    await network.answer();
    expect(rows()).toEqual(["Item 9 (tinted)", "Item 8 (tinted)", "Item 3", "Item 2", "Item 1"]);
    expect(asked.map(({ row }) => row.querySelector("a")?.textContent)).toEqual(["Note: Item 9", "Note: Item 8"]);
  });

  it("tints none of the rows that a page from Show more brings in below", async () => {
    const network = server(firstPage(pageOf([2, 1])));
    render(home("visible", { initial: pageOf([4, 3], "after 3") }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await network.answer();
    expect(rows()).toEqual(["Item 4", "Item 3", "Item 2", "Item 1"]);
    expect(asked).toEqual([]);
  });

  it("tints the first save into an empty home", async () => {
    server();
    render(home("visible", { initial: pageOf([]) }));
    await settle();
    expect(screen.getByRole("heading", { name: "Save your first item" })).toBeTruthy();
    await act(async () => save(item(11)));
    expect(rows()).toEqual(["Item 11 (tinted)"]);
    expect(asked).toHaveLength(1);
  });

  it("plays once for an item, even when its row is drawn again", async () => {
    server();
    const first = render(home("visible"));
    await act(async () => save(item(13)));
    expect(asked).toHaveLength(1);
    first.unmount();
    // Drawn again with the item still among those that have just arrived, as when a search is cleared.
    render(home("visible", { initial: pageOf([3, 2, 1]) }));
    await act(async () => save(item(13)));
    expect(rows()[0]).toBe("Item 13");
    expect(asked).toHaveLength(1);
  });

  it("tints a row saved here once, at the tap, and not again as it is saved, tried again, or when a row above it is discarded (USE-172)", async () => {
    server();
    render(home("visible"));
    await settle();
    await act(async () => saver.start(item(5)));
    const row = document.querySelector("main li");
    expect(row?.textContent).toContain("Saving…");
    expect(row?.classList.contains("arrive-tint")).toBe(true);
    expect(asked.map((one) => one.row)).toEqual([row]);
    await act(async () => saver.dispatch({ type: "fail", id: item(5).id, error: "server", announce: "" }));
    expect(row?.textContent).toContain("Not saved");
    await act(async () => saver.dispatch({ type: "retry", id: item(5).id }));
    await act(async () => saver.dispatch({ type: "saved", id: item(5).id, skipAi: true }));
    expect(document.querySelector("main li")).toBe(row);
    expect(rows()).toEqual(["Item 5 (tinted)", "Item 3", "Item 2", "Item 1"]);
    expect(asked).toHaveLength(1);
    // One above it that isn't saved, then discarded: the rows left have nothing new above them.
    // Item 14: an item's row is tinted once a visit (TINTED_ITEMS), and an earlier case tinted 8.
    await act(async () => saver.start(item(14)));
    await act(async () => saver.dispatch({ type: "fail", id: item(14).id, error: "rejected", announce: "" }));
    expect(asked).toHaveLength(2);
    await act(async () => saver.dispatch({ type: "discard", id: item(14).id }));
    expect(rows()).toEqual(["Item 5 (tinted)", "Item 3", "Item 2", "Item 1"]);
    expect(asked).toHaveLength(2);
  });

  // USE-346: this row is drawn by lines of its own, so its tint is too.
  it("starts a \"can't be shown\" row saved here on the same tint, which goes once its fade has run", async () => {
    server();
    render(home("visible"));
    await settle();
    await act(async () => save({ ...item(15), title: "", heading: UNREADABLE_TITLE, unreadable: true }));
    const row = document.querySelector("main li")!;
    expect(row.textContent).toContain(UNREADABLE_TITLE);
    expect(row.classList.contains("arrive-tint")).toBe(true);
    expect(asked).toEqual([{ row, keyframes: [{ opacity: 1, offset: 0 }], options: { duration: 600, easing: "linear", pseudoElement: "::before" }, finish: expect.any(Function) }]);
    await act(async () => asked[0].finish());
    expect(document.querySelector("main li")).toBe(row);
    expect(row.classList.contains("arrive-tint")).toBe(false);
  });

  // USE-346: this screen draws its own list of the rows saved in this visit.
  it("tints each row saved while home couldn't load its items, and not the row that was there", async () => {
    server();
    render(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner: OWNER } }, createElement("main", null, createElement(LoadError, { owner: OWNER, serverNow: LOADED_AT })), createElement(Saver)));
    await settle();
    expect(screen.getByRole("heading", { name: "Couldn't load your items" })).toBeTruthy();
    expect(rows()).toEqual([]);

    await act(async () => save(item(16)));
    expect(rows()).toEqual(["Item 16 (tinted)"]);
    await act(async () => asked[0].finish());
    expect(rows()).toEqual(["Item 16"]);

    await act(async () => save(item(17)));
    expect(rows()).toEqual(["Item 17 (tinted)", "Item 16"]);
    expect(asked.map(({ row }) => row.querySelector("a")?.textContent)).toEqual(["Note: Item 16", "Note: Item 17"]);
  });

  // "Remove animations" changes nothing here: the tint moves nothing, so it fades as before.
  it("plays the same fade with Android's Remove animations", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)", media: query }) as MediaQueryList);
    server();
    render(home("visible"));
    await act(async () => save(item(12)));
    expect(rows()[0]).toBe("Item 12 (tinted)");
    expect(asked).toHaveLength(1);
  });
});

describe("a picture arriving on home", () => {
  const ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const ROUTE = `/api/items/${ID}/image`;
  const PICTURE = toListItem({ id: ID, kind: "image", status: "ready", sourceUrl: null, note: null, skipAi: false, createdAt: "2026-12-05T11:00:00+00:00", title: "A made-up picture" }, ROUTE);
  const picture = () => document.querySelector<HTMLImageElement>("main li img");
  const classes = () => picture()?.getAttribute("class")?.split(" ") ?? [];
  const FADE = PICTURE_FADE.split(" ");

  it("is hidden while it loads, then fades in over its placeholder over the base time, arriving", async () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    server();
    render(home("visible", { initial: { items: [PICTURE], nextCursor: null } }));
    await settle();
    expect(classes()).toContain("opacity-0");
    for (const name of FADE) expect(classes()).not.toContain(name);

    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(64);
    await act(async () => void picture()!.dispatchEvent(new Event("load")));
    expect(classes()).not.toContain("opacity-0");
    expect(classes()).toEqual(expect.arrayContaining(FADE));
    // Its box and placement are as before: only its opacity changes.
    expect(classes()).toEqual(expect.arrayContaining(["absolute", "inset-0", "size-full", "object-cover"]));
    expect(FADE).toEqual(["transition-opacity", "duration-(--motion-base)", "ease-arrive", "motion-reduce:transition-none"]);
  });

  it("shows at once, with no fade, when the browser has it already as its box is drawn", async () => {
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(64);
    server();
    render(home("visible", { initial: { items: [PICTURE], nextCursor: null } }));
    await settle();
    expect(picture()).not.toBeNull();
    expect(classes()).not.toContain("opacity-0");
    for (const name of FADE) expect(classes()).not.toContain(name);
  });

  it("still gives way to its placeholder when it fails while loading", async () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    server();
    render(home("visible", { initial: { items: [PICTURE], nextCursor: null } }));
    await settle();
    await act(async () => void picture()!.dispatchEvent(new Event("error")));
    expect(picture()).toBeNull();
    expect(document.querySelector("main li svg")).not.toBeNull();
  });
});
