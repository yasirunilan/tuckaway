import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode, type Ref } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toListItem, unreadableListItem, type ListItem } from "@/lib/items/summary";

import { ImportRow } from "./import-row";
import { ItemRow } from "./item-row";

// A row that is a link is brought into view whole when its link takes focus,
// not only its title, so that none of it stays under the floating Save button
// (USE-184): the link's scroll margins reach out to the row's edges, and the
// browser's own scroll for focus does the rest. A simulated page has no
// layout, so here the boxes are made up, and this checks the margins kept from
// them. Where a row ends up, by Tab and by a script, is checked in Chrome by
// tests/built/floating-save.test.ts.

// Outside the App Router a Link has no router to talk to: a plain link.
vi.mock("next/link", () => ({
  default: ({ href, children, className, ref }: { href: unknown; children?: ReactNode; className?: string; ref?: Ref<HTMLAnchorElement> }) =>
    createElement("a", { href: String(href), className, ref, onClick: (event: Event) => event.preventDefault() }, children),
}));

const NOW = Date.parse("2026-12-05T12:00:00Z");
const SAVED = "2026-12-05T11:00:00+00:00";

const note = (n: number, id = `${n}${n}${n}${n}${n}${n}${n}${n}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`): ListItem =>
  toListItem({ id, kind: "note", status: "ready", sourceUrl: null, note: "n", skipAi: false, createdAt: SAVED, title: `Item ${n}` });
const unreadable = unreadableListItem({ id: "99999999-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "image", status: "ready", skipAi: false, createdAt: SAVED });

const itemRow = (item: ListItem) => createElement(ItemRow, { key: item.id, item, now: NOW, timeZone: "UTC" });
const importRow = () => createElement(ImportRow, { key: "import", backlog: { waiting: 10, total: 12, latest: SAVED }, days: 2, now: NOW, timeZone: "UTC" });

/** Home's rows as the list draws them, after a control that comes before them, as the search box does. */
function list(rows: ReactNode[]) {
  return createElement("main", null, createElement("input", { "aria-label": "Search" }), createElement("ul", null, ...rows), createElement("button", null, "Save"));
}

const rowLink = (name: RegExp) => screen.getByRole("link", { name });
const margins = (link: HTMLElement) => [link.style.scrollMarginTop, link.style.scrollMarginBottom];

// Made-up boxes: rows stacked from the top, each `row` tall, with its link
// starting `above` below the row's top and `link` tall.
let size: { row: number; above: number; link: number };

function box(element: Element): DOMRect {
  const row = element.closest("li");
  if (!row?.parentElement) return new DOMRect();
  const top = [...row.parentElement.children].indexOf(row) * size.row;
  if (element === row) return new DOMRect(0, top, 320, size.row);
  if (element.tagName === "A") return new DOMRect(16, top + size.above, 200, size.link);
  return new DOMRect();
}

// The browser's report of what changed size, sent by hand.
class Watcher {
  static last: Watcher | undefined;
  watched = new Set<Element>();
  constructor(private readonly report: ResizeObserverCallback) {
    Watcher.last = this;
  }
  observe(element: Element) {
    this.watched.add(element);
  }
  unobserve(element: Element) {
    this.watched.delete(element);
  }
  disconnect() {
    this.watched.clear();
  }
  resized(...elements: Element[]) {
    const entries = elements.filter((element) => this.watched.has(element)).map((target) => ({ target }) as ResizeObserverEntry);
    this.report(entries, this as unknown as ResizeObserver);
  }
}

beforeEach(() => {
  size = { row: 93, above: 14, link: 25 };
  Watcher.last = undefined;
  vi.stubGlobal("ResizeObserver", Watcher);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return box(this);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a row that is a link", () => {
  it("has a link whose scroll margins reach the row's top and bottom, from the moment it is drawn", () => {
    render(list([itemRow(note(1)), itemRow(note(2))]));
    // 14px above the link, and 93 - 14 - 25 = 54px below it.
    expect(margins(rowLink(/Item 1/))).toEqual(["14px", "54px"]);
    expect(margins(rowLink(/Item 2/))).toEqual(["14px", "54px"]);
  });

  it("has them as the import row, and as a row whose item can't be read", () => {
    render(list([importRow(), itemRow(unreadable)]));
    expect(margins(rowLink(/^Reading 10 imported images/))).toEqual(["14px", "54px"]);
    expect(margins(rowLink(/This item can't be shown/))).toEqual(["14px", "54px"]);
  });

  it("has them measured again when the row, its link or what holds the link changes size, as at a larger text size", () => {
    render(list([itemRow(note(1)), itemRow(note(2)), importRow()]));
    size = { row: 185, above: 28, link: 50 };
    const [first, second, imports] = [rowLink(/Item 1/), rowLink(/Item 2/), rowLink(/^Reading 10 imported images/)];
    // Only when the browser says something changed size.
    expect(margins(first)).toEqual(["14px", "54px"]);
    Watcher.last?.resized(first.closest("li")!);
    expect(margins(first)).toEqual(["28px", "107px"]);
    Watcher.last?.resized(second);
    expect(margins(second)).toEqual(["28px", "107px"]);
    Watcher.last?.resized(imports.parentElement!.parentElement!);
    expect(margins(imports)).toEqual(["28px", "107px"]);
  });

  it("is watched no longer once it is gone, and nothing is watched once no row is left", () => {
    const { rerender } = render(list([itemRow(note(1)), itemRow(note(2))]));
    const gone = rowLink(/Item 2/);
    const parts = [gone, gone.parentElement!, gone.parentElement!.parentElement!, gone.closest("li")!];
    expect(parts.every((part) => Watcher.last?.watched.has(part))).toBe(true);
    rerender(list([itemRow(note(1))]));
    expect(parts.some((part) => Watcher.last?.watched.has(part))).toBe(false);
    expect(Watcher.last?.watched.has(rowLink(/Item 1/))).toBe(true);
    rerender(list([]));
    expect(Watcher.last?.watched.size).toBe(0);
  });

  it("leaves scrolling to the browser: focus by Tab, by a script with or without scrolling, or by a tap makes no scroll of its own", async () => {
    const scrolls = [vi.spyOn(Element.prototype, "scrollIntoView"), vi.spyOn(window, "scrollTo"), vi.spyOn(window, "scrollBy")];
    const user = userEvent.setup();
    render(list([itemRow(note(1)), itemRow(note(2))]));
    screen.getByRole("textbox", { name: "Search" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(rowLink(/Item 1/));
    rowLink(/Item 2/).focus();
    // As on a Back to home (USE-188) and after a delete (USE-45).
    rowLink(/Item 1/).focus({ preventScroll: true });
    await user.click(rowLink(/Item 2/));
    expect(document.activeElement).toBe(rowLink(/Item 2/));
    for (const scroll of scrolls) expect(scroll).not.toHaveBeenCalled();
  });
});

describe("a row that is not a link", () => {
  it("has no margins kept and nothing watched, as for an item without an address yet", () => {
    render(list([itemRow(note(1, "not-yet-saved"))]));
    expect(screen.getByText("Item 1").closest("li")?.querySelector("a")).toBeNull();
    expect(Watcher.last).toBeUndefined();
  });
});
