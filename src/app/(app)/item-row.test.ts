import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BesideLine } from "@/components/beside-line";
import { InfoIcon } from "@/components/icons";
import { toListItem, unreadableListItem, type ItemSource } from "@/lib/items/summary";

import { ItemRow, SectionLabel } from "./item-row";

// A row is a link to its item's page, in the home list and in search results
// alike. It must not be prefetched: a prefetch would read the item before
// the row is pressed (docs/ARCHITECTURE.md, "Item page"; USE-21 plan
// section 7). Static markup does not show whether a link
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

// USE-323; docs/DESIGN.md, A3 "Site tile". The letter's own rules are in
// src/lib/items/site-tile.test.ts.
describe("the box at the end of a row", () => {
  const LINK_ICON = 'd="M8.5 11.5';
  const GLOBE = 'd="M2.75 10h14.5"';
  const PICTURE_ICON = 'd="m3.5 14 4-3.5';
  const draw = (change: Partial<ItemSource>) => renderToStaticMarkup(createElement(ItemRow, { item: toListItem(source(change)), now: NOW, timeZone: "UTC" }));
  /** A 64px box with the control's corners, whole, by its fill. */
  const box = (html: string, fill: string) =>
    new RegExp(`<span aria-hidden="true" class="flex size-\\[64px\\] shrink-0 items-center justify-center rounded-control ${fill} text-muted">([\\s\\S]*?)</span>(?:</span>)?</li>`).exec(html)?.[1];

  it.each(["pending", "ready", "failed"] as const)("is the site's letter for a link, in every status, hidden from screen readers: %s", (status) => {
    const html = draw({ status, sourceUrl: "https://www.garden.example/roses" });
    expect(box(html, "bg-tile")).toBe('<span class="font-serif text-[24px] leading-none font-medium">G');
    // The link icon is in the metadata line only, and the site is named once.
    expect(html.split(LINK_ICON)).toHaveLength(2);
    expect(html.split("<bdi class=\"truncate\">garden.example</bdi>")).toHaveLength(2);
    expect(html).not.toContain("<img");
  });

  it("is the site's letter for a link that isn't analyzed", () => {
    expect(box(draw({ skipAi: true, sourceUrl: "https://3d-prints.example/" }), "bg-tile")).toBe('<span class="font-serif text-[24px] leading-none font-medium">3');
  });

  it.each(["https://b\u00fccher.example/", "https://[2001:db8::1]/", "https://-made-up.example/", "javascript:alert(1)", null])("is a globe, never the link icon, for a site with no letter: %s", (sourceUrl) => {
    const tile = box(draw({ sourceUrl }), "bg-tile");
    expect(tile).toContain(GLOBE);
    expect(tile).not.toContain(LINK_ICON);
    expect(tile).not.toContain("font-serif");
  });

  it("is the picture's placeholder for an image, and nothing for a note", () => {
    const image = draw({ kind: "image", sourceUrl: null });
    expect(image).toMatch(/<span class="relative flex size-\[64px\] shrink-0 items-center justify-center overflow-hidden rounded-control bg-sunken text-muted">/);
    expect(image).toContain(PICTURE_ICON);
    expect(image).not.toContain("bg-tile");
    expect(draw({ kind: "note", sourceUrl: null, note: "n" })).not.toContain("size-[64px]");
  });

  it("is a globe for a link that can't be shown, whatever site the row carries", () => {
    const carried = { ...toListItem(source({ sourceUrl: "https://made-up.example/" })), unreadable: true };
    const tile = box(renderToStaticMarkup(createElement(ItemRow, { item: carried, now: NOW, timeZone: "UTC" })), "bg-tile");
    expect(tile).toContain(GLOBE);
    expect(tile).not.toContain("font-serif");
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
    expect(html).toContain(`</svg></span>${word}</span>`);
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
      expect(html).not.toMatch(/Couldn|couldn&#x27;t be read|Saved|Reading this|Not analyzed|<img/);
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

// docs/DESIGN.md "A link whose page can't be read (USE-207)", variant A: a
// failed item is saved, so its row is a saved item's, with "Saved" and when,
// then a quiet note. No red, no error icon, no button, the same for every
// reason.
describe("a row whose reading failed", () => {
  const ERROR_ICON = 'd="M10 6.5v4"';
  const INFO_ICON = 'd="M10 9.5v4"';
  const draw = (change: Partial<ItemSource>, now = NOW, timeZone: string | undefined = "UTC") =>
    renderToStaticMarkup(createElement(ItemRow, { item: toListItem(source({ status: "failed", ...change })), now, timeZone }));
  /** The metadata line's text, its parts joined by the dots they carry. */
  const metadata = (html: string) =>
    /<p class="mt-1 overflow-hidden text-meta text-muted">([\s\S]*?)<\/p>/
      .exec(html)![1]
      .replace(/<[^>]*>/g, "")
      .replace(/&#x27;/g, "'")
      .replace(/·/g, " · ")
      .replace(/\s+/g, " ")
      .trim();

  it.each([
    ["link", { sourceUrl: "https://example.com/a" }, "example.com", "Page couldn't be read"],
    ["image", { kind: "image" as const, sourceUrl: null }, "Image", "Image couldn't be read"],
    ["note", { kind: "note" as const, sourceUrl: null, note: "n" }, "Note", "Note couldn't be read"],
  ])("reads as a saved %s: its source, Saved and when, then the quiet note", (_kind, change, from, words) => {
    const html = draw(change);
    expect(metadata(html)).toBe(`· ${from} · Saved 1 hour ago · ${words}`);
    expect(html).toContain('Saved <time dateTime="2026-12-05T11:00:00+00:00">1 hour ago</time>');
    expect(html).toContain(INFO_ICON);
    expect(html).not.toContain(ERROR_ICON);
    expect(html).not.toMatch(/text-danger|text-pending|<button/);
    expect(html).not.toMatch(/Couldn|Reading this|Not analyzed/);
  });

  it("puts only the time words in the time element, in the middle of the sentence", () => {
    const at = "2026-12-05T11:00:00+00:00";
    expect(draw({ createdAt: at }, Date.parse(at))).toContain(`Saved <time dateTime="${at}">just now</time>`);
    expect(draw({ createdAt: at }, Date.parse(at) + 30 * 60 * 60_000)).toContain(`Saved <time dateTime="${at}">yesterday</time>`);
    expect(draw({ createdAt: "2026-11-12T10:00:00Z" })).toContain('Saved <time dateTime="2026-11-12T10:00:00Z">12 Nov</time>');
  });

  it("says just Saved when the time can't be written", () => {
    const html = draw({ createdAt: "not a time" });
    expect(metadata(html)).toBe("· example.com · Saved · Page couldn't be read");
    expect(html).not.toContain("<time");
  });

  it("keeps the title in the foreground, not muted as a waiting row's is", () => {
    const html = draw({ title: "A made-up title" });
    const line = /<p class="([^"]*)"><a [^>]*><span class="sr-only">Link: <\/span><bdi>A made-up title<\/bdi>/.exec(html);
    expect(line?.[1].split(" ")).not.toContain("text-muted");
  });

  it("sits every part's icon and dot on its first line when its words wrap", () => {
    const html = draw({});
    const parts = [...html.matchAll(/<span class="(relative flex max-w-full min-w-0 [^"]*)">/g)].map((match) => match[1].split(" "));
    expect(parts).toHaveLength(3);
    for (const classes of parts) {
      expect(classes).toContain("items-start");
      expect(classes).not.toContain("items-center");
    }
    expect(html.split(renderToStaticMarkup(createElement(BesideLine, null, createElement(InfoIcon))))).toHaveLength(2);
  });

  it("is the same row for every reason: rows carry no reason", () => {
    const one = toListItem(source({ status: "failed" }));
    expect(Object.keys(one)).not.toContain("readFailure");
  });

  // USE-172, R1: a row being read is saved too, so it says so as a failed
  // row does, then that it is being read.
  it("leaves a waiting row's reading words, after its source and Saved with when", () => {
    const html = draw({ status: "pending" });
    expect(metadata(html)).toBe("· example.com · Saved 1 hour ago · Reading this page…");
    expect(html).toContain('Saved <time dateTime="2026-12-05T11:00:00+00:00">1 hour ago</time>');
    expect(html).toContain("text-pending");
    expect(html).not.toMatch(/couldn&#x27;t be read|Not saved/);
  });
});
