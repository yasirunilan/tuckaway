import { act, fireEvent, render, screen } from "@testing-library/react";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ASK_AGAIN_MS } from "@/lib/items/item-frame";
import { handOffFor, itemPath, resetOpened } from "@/lib/items/opened";
import { toListItem, unreadableListItem, type ListItem } from "@/lib/items/summary";
import { startSearch, type SearchState } from "@/lib/search/state";
import type { SearchItem } from "@/lib/search/types";

import { ItemFrameAsk } from "./item-frame-ask";
import { ItemList } from "./item-list";
import { ItemRow } from "./item-row";
import { SaveProvider } from "./save-provider";
import { SearchArea } from "./search";

// A touch on a row on home, in the list or in search results, asks the
// router for the item page's empty frame, and the tap hands the page the
// row's heading (USE-313, decision 236). Nothing else is asked for and nothing
// is read: the page project refuses every request a test has not stubbed.
// What the router fetches for the ask is checked in tests/built/.

const prefetch = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch }) }));

// Outside the App Router a Link has no router to talk to. A plain link that
// keeps what the row gives the real one: its pointer handler, and its
// onNavigate, which a press of any kind calls.
vi.mock("next/link", () => ({
  default: ({ href, children, className, onNavigate, onPointerDown }: { href: unknown; children?: ReactNode; className?: string; onNavigate?: () => void; onPointerDown?: () => void }) =>
    createElement("a", { href: String(href), className, onPointerDown, onClick: (event: Event) => (event.preventDefault(), onNavigate?.()) }, children),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-25T09:00:00Z");
const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const row = (n: number): ListItem =>
  toListItem({ id: idOf(n), kind: "note", status: "ready", sourceUrl: null, note: "the note's own words", skipAi: true, createdAt: "2026-12-05T11:00:00+00:00", title: `Item ${n}` });
const ROWS = Array.from({ length: 25 }, (_, n) => row(n + 1));

const linkTo = (id: string) => [...document.querySelectorAll<HTMLAnchorElement>("a")].find((link) => link.getAttribute("href") === itemPath(id))!;

function drawHome(items: ListItem[] = ROWS) {
  render(createElement(ItemFrameAsk, null, createElement(SaveProvider, null, createElement("main", null, createElement(ItemList, { owner: OWNER, initial: { items, nextCursor: null }, serverNow: NOW })))));
}

beforeEach(() => {
  resetOpened();
  prefetch.mockClear();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a touch on a row on home", () => {
  it("asks for the item page's empty frame once for 20 touches, and reads nothing", () => {
    drawHome();
    // Touches that start a scroll, a swipe or a long-press, on many rows.
    for (let touch = 0; touch < 20; touch += 1) fireEvent.pointerDown(linkTo(idOf((touch % 25) + 1)));
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledWith(itemPath(idOf(1)), { kind: "shell" });
    // A touch hands nothing over: only a tap does.
    for (const item of ROWS) expect(handOffFor(item.id)).toBeNull();
  });

  it("asks again at the next touch once 5 minutes 15 seconds have passed", () => {
    drawHome();
    fireEvent.pointerDown(linkTo(idOf(1)));
    vi.setSystemTime(NOW + ASK_AGAIN_MS - 1);
    fireEvent.pointerDown(linkTo(idOf(2)));
    expect(prefetch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + ASK_AGAIN_MS);
    fireEvent.pointerDown(linkTo(idOf(3)));
    expect(prefetch).toHaveBeenCalledTimes(2);
    expect(prefetch).toHaveBeenLastCalledWith(itemPath(idOf(3)), { kind: "shell" });
  });

  it("hands the item page the row's heading at the tap, for that item only", () => {
    drawHome();
    const link = linkTo(idOf(4));
    fireEvent.pointerDown(link);
    fireEvent.click(link);
    expect(handOffFor(idOf(4))).toEqual({ id: idOf(4), kind: "note", heading: "Item 4", unreadable: false });
    expect(handOffFor(idOf(5))).toBeNull();
  });

  it("asks for nothing on a press by keyboard, which makes no touch, and still hands the heading over", () => {
    drawHome();
    const link = linkTo(idOf(4));
    link.focus();
    // Enter on a link is a click with no pointer.
    fireEvent.click(link);
    expect(prefetch).not.toHaveBeenCalled();
    expect(handOffFor(idOf(4))?.heading).toBe("Item 4");
  });

  it("does the same for a row that can't be read, with the fixed words", () => {
    const unreadable = unreadableListItem({ id: idOf(30), kind: "image", status: "ready", skipAi: false, createdAt: "2026-12-05T11:00:00+00:00" });
    drawHome([unreadable, ...ROWS.slice(0, 2)]);
    const link = linkTo(idOf(30));
    fireEvent.pointerDown(link);
    fireEvent.click(link);
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(handOffFor(idOf(30))).toEqual({ id: idOf(30), kind: "image", heading: "This item can't be shown", unreadable: true });
  });

  // A row's own words are not the page's heading: an untitled note's row
  // shows its words, and an untitled link's row its address.
  it.each([
    ["an untitled note: the kind's word, never its words", { kind: "note" as const, sourceUrl: null, note: "the note's own words" }, "Note"],
    ["an untitled link: its host, as the link block writes it", { kind: "link" as const, sourceUrl: "https://www.walks.example:8443/a/b?c=1", note: null }, "www.walks.example:8443"],
  ])("hands over the page's own heading for %s", (_what, saved, heading) => {
    const untitled = toListItem({ id: idOf(40), status: "ready", skipAi: true, createdAt: "2026-12-05T11:00:00+00:00", title: null, ...saved });
    expect(untitled.title).not.toBe(heading);
    drawHome([untitled, ...ROWS.slice(0, 2)]);
    const link = linkTo(idOf(40));
    fireEvent.pointerDown(link);
    fireEvent.click(link);
    expect(handOffFor(idOf(40))).toEqual({ id: idOf(40), kind: saved.kind, heading, unreadable: false });
  });

  it("asks for nothing and hands nothing over for an image still saving, which has no page", () => {
    const saving = { ...row(31), kind: "image", status: "saving" } as ListItem;
    drawHome([saving]);
    for (const link of document.querySelectorAll("a")) fireEvent.pointerDown(link);
    expect(document.querySelector(`a[href="${itemPath(idOf(31))}"]`)).toBeNull();
    expect(prefetch).not.toHaveBeenCalled();
  });
});

describe("a touch on a search result", () => {
  const found = (n: number): SearchItem => ({ ...row(n), titleFrom: "title", match: { in: ["title"], meaning: false, loose: false } });
  const RESULTS: SearchState = { ...startSearch(OWNER), text: "item", view: { kind: "results", query: "item", items: [found(1), found(2)], more: false } };

  it("asks for the empty frame and hands the result's heading over, as a row on home does", async () => {
    const props: ComponentProps<typeof SearchArea> = { owner: OWNER, now: NOW, timeZone: "UTC", initial: RESULTS, children: () => createElement("p", null, "The list") };
    render(createElement(ItemFrameAsk, null, createElement(SaveProvider, null, createElement(SearchArea, props))));
    await act(async () => {});
    const link = linkTo(idOf(2));
    fireEvent.pointerDown(link);
    fireEvent.pointerDown(linkTo(idOf(1)));
    fireEvent.click(link);
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledWith(itemPath(idOf(2)), { kind: "shell" });
    expect(handOffFor(idOf(2))).toEqual({ id: idOf(2), kind: "note", heading: "Item 2", unreadable: false });
  });
});

describe("a row that does not open the first frame", () => {
  it("asks for nothing and hands nothing over on the share page, even where an ask is provided", () => {
    render(createElement(ItemFrameAsk, null, createElement(SaveProvider, null, createElement(ItemRow, { item: row(1), now: NOW, timeZone: "UTC" }))));
    const link = linkTo(idOf(1));
    fireEvent.pointerDown(link);
    fireEvent.click(link);
    expect(prefetch).not.toHaveBeenCalled();
    expect(handOffFor(idOf(1))).toBeNull();
  });

  it("asks for nothing where no page provides the ask", () => {
    render(createElement(SaveProvider, null, createElement("main", null, createElement(ItemList, { owner: OWNER, initial: { items: ROWS.slice(0, 3), nextCursor: null }, serverNow: NOW }))));
    fireEvent.pointerDown(linkTo(idOf(1)));
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("is never more than a link: no row draws an address to anything but its own item", () => {
    drawHome();
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href")).filter((href) => href?.startsWith("/items/"))).toEqual(ROWS.map((item) => itemPath(item.id)));
  });
});
