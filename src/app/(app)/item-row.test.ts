import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toListItem, type ItemSource } from "@/lib/items/summary";

import { ItemRow } from "./item-row";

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
