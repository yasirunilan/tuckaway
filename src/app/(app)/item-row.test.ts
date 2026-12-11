import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toListItem, unreadableListItem, type ItemSource } from "@/lib/items/summary";

import { ItemRow, SectionLabel } from "./item-row";

// A row is a link to its item's page, in the home list and in search results
// alike. It must not be prefetched: a prefetch would read the item and sign
// its picture link before the row is pressed (docs/ARCHITECTURE.md, "Item
// page"; USE-21 plan section 7). Static markup does not show whether a link
// prefetches, so the link component is replaced here and its props recorded.

const links = vi.hoisted(() => [] as { href: unknown; prefetch: unknown }[]);

vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: unknown; prefetch?: unknown; children?: ReactNode }) => {
    links.push({ href, prefetch });
    return createElement("a", { href: String(href) }, children);
  },
}));

const NOW = Date.parse("2026-12-05T12:00:00Z");

function source(change: Partial<ItemSource>): ItemSource {
  return {
    id: crypto.randomUUID(),
    kind: "link",
    status: "ready",
    sourceUrl: "https://example.com/",
    note: null,
    skipAi: false,
    createdAt: "2026-12-05T11:00:00+00:00",
    title: "t",
    ...change,
  };
}

describe("a row's link to its item", () => {
  beforeEach(() => {
    links.length = 0;
  });

  it.each([
    ["a link", { kind: "link" as const }],
    ["a note", { kind: "note" as const, sourceUrl: null, note: "n" }],
    ["a failed link", { status: "failed" as const }],
    ["a pending image", { kind: "image" as const, sourceUrl: null, status: "pending" as const }],
  ])("is never prefetched, for %s, as a list row and as a search result", (_name, change) => {
    const item = toListItem(source(change));
    renderToStaticMarkup(createElement(ItemRow, { item, now: NOW, timeZone: "UTC" }));
    renderToStaticMarkup(createElement(ItemRow, { item, now: NOW, timeZone: "UTC", reason: "Found in your note" }));
    expect(links).toEqual([
      { href: `/items/${item.id}`, prefetch: false },
      { href: `/items/${item.id}`, prefetch: false },
    ]);
  });
});

// From 768px the row and the label above it keep 12px inside the column, so
// the hover fill and the focus outline never touch the title, and the label
// lines up with the titles (docs/DESIGN.md, Home > Desktop).
describe("desktop side padding", () => {
  function classesOf(html: string, tag: string): string[] {
    const match = new RegExp(`<${tag} class="([^"]*)"`).exec(html);
    return match ? match[1].split(" ") : [];
  }

  it.each([
    ["a list row", undefined],
    ["a search result", "Found in your note"],
  ])("is 12px on %s", (_name, reason) => {
    const html = renderToStaticMarkup(createElement(ItemRow, { item: toListItem(source({})), now: NOW, timeZone: "UTC", reason }));
    const classes = classesOf(html, "li");
    expect(classes).toContain("md:px-3");
    expect(classes).not.toContain("md:px-0");
  });

  it("is 12px on the section label", () => {
    const classes = classesOf(renderToStaticMarkup(createElement(SectionLabel)), "h2");
    expect(classes).toContain("md:px-3");
    expect(classes).not.toContain("md:px-0");
  });
});

// docs/DESIGN.md, "This item can't be read (USE-136)".
describe("a row whose saved content can't be read", () => {
  beforeEach(() => {
    links.length = 0;
  });

  it.each([
    ["link", "Link"],
    ["image", "Image"],
    ["note", "Note"],
  ] as const)("is the fixed words, its kind and when it was saved, as a link to its page, for a %s", (kind, word) => {
    const item = unreadableListItem({ id: crypto.randomUUID(), kind, status: "ready", skipAi: false, createdAt: "2026-12-05T11:00:00+00:00" });
    // In search results too: no reason line.
    const html = renderToStaticMarkup(createElement(ItemRow, { item, now: NOW, timeZone: "UTC", reason: "Found in your note" }));
    expect(html).toContain(`<span class="sr-only">${word}: </span>This item can&#x27;t be shown`);
    expect(html).toContain(`</svg>${word}</span>`);
    expect(html).toContain('<time dateTime="2026-12-05T11:00:00+00:00">1 hour ago</time>');
    expect(html).not.toContain("Found in your note");
    expect(html).not.toContain("<img");
    expect(links).toEqual([{ href: `/items/${item.id}`, prefetch: false }]);
  });

  it("draws nothing of the row's content, no status words and no picture, whatever the row carries", () => {
    const id = crypto.randomUUID();
    const carried = { ...toListItem(source({ id, title: "made-up title", sourceUrl: "https://made-up.example/", status: "failed", skipAi: true })), unreadable: true, thumbUrl: `/api/items/${id}/image` };
    for (const status of ["failed", "pending", "ready"] as const) {
      const html = renderToStaticMarkup(createElement(ItemRow, { item: { ...carried, status, notAnalyzed: true }, now: NOW, timeZone: "UTC" }));
      expect(html).not.toContain("made-up");
      expect(html).not.toMatch(/Couldn|Reading this|Not analyzed|<img/);
      expect(html).toContain("This item can&#x27;t be shown");
    }
  });

  // The words are the app's: in its sans at `body-sm`, weight 500, `muted`,
  // never in the serif of saved titles, and never cut at two lines, so at
  // 200% text they wrap whole and the row grows (USE-136 design review).
  it.each(["link", "image", "note"] as const)("draws the words in the app's type, never a saved title's, and never cuts them, for a %s", (kind) => {
    const item = unreadableListItem({ id: crypto.randomUUID(), kind, status: "ready", skipAi: false, createdAt: "2026-12-05T11:00:00+00:00" });
    const html = renderToStaticMarkup(createElement(ItemRow, { item, now: NOW, timeZone: "UTC" }));
    const line = /<p class="([^"]*)"><a [^>]*><span class="sr-only">/.exec(html);
    expect(line?.[1].split(" ").sort()).toEqual(["font-medium", "text-body-sm", "text-muted"]);
    expect(html).not.toMatch(/font-serif|text-title|line-clamp/);
  });
});
