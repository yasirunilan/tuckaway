import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { toListItem, type ItemSource, type ListItem } from "@/lib/items/summary";

import { ItemList } from "./item-list";
import { SaveProvider } from "./save-provider";

// What the browser is sent for hostile items (threat 17). The list is
// rendered to a string the way the server renders it, and the string is
// searched for anything that is markup or a link instead of text.

const NOW = Date.parse("2026-12-05T12:00:00Z");
const STORAGE_LINK = "http://127.0.0.1:54321/storage/v1/object/sign/items/u/i.webp?token=t";

function source(change: Partial<ItemSource>): ItemSource {
  return {
    id: crypto.randomUUID(),
    kind: "link",
    status: "ready",
    sourceUrl: "https://example.com/",
    note: null,
    skipAi: false,
    createdAt: "2026-12-05T11:00:00+00:00",
    title: null,
    ...change,
  };
}

function render(items: ListItem[], nextCursor: string | null = null): string {
  return renderToStaticMarkup(createElement(SaveProvider, null, createElement(ItemList, { initial: { items, nextCursor }, serverNow: NOW })));
}

const HOSTILE = [
  '<script>alert("x")</script>',
  '<img src=x onerror="alert(1)">',
  '"><svg onload=alert(1)>',
  '<a href="javascript:alert(1)">click</a>',
  "javascript:alert(1)",
  "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
  "</li></ul><iframe src=//evil.example></iframe>",
  '" class="fixed inset-0" style="background:url(//evil.example)" x="',
  "{{constructor.constructor('alert(1)')()}}",
];

// Everything the list itself is built from. React escapes every `<` and `"`
// in text and in attribute values, so each real tag in the output is one the
// list wrote. Saved text that became markup would show up as a tag or an
// attribute that is not on these lists.
const TAGS = new Set(["section", "h2", "ul", "li", "div", "p", "span", "time", "img", "button", "svg", "path", "rect", "circle"]);
const ATTRIBUTES = new Set([
  ...["class", "role", "type", "disabled", "aria-hidden", "focusable", "dateTime"],
  ...["src", "alt", "loading", "decoding", "referrerPolicy"],
  ...["width", "height", "viewBox", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "d", "x", "y", "rx", "cx", "cy", "r"],
]);

function expectOnlyOwnMarkup(html: string) {
  const tags = [...html.matchAll(/<\/?([^\s>/]+)([^>]*)>/g)];
  expect(tags.length).toBeGreaterThan(0);
  for (const [, name, attributes] of tags) {
    expect(TAGS.has(name), `tag <${name}>`).toBe(true);
    for (const [, attribute] of attributes.matchAll(/([^\s="/]+)(?:="[^"]*")?/g)) {
      expect(ATTRIBUTES.has(attribute), `attribute ${attribute} on <${name}>`).toBe(true);
    }
  }
}

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

describe("the home list, rendered", () => {
  it("draws rows with their kind, status and time in words", () => {
    const html = render([
      toListItem(source({ title: "A page", sourceUrl: "https://www.example.org/x" })),
      toListItem(source({ kind: "note", note: "kept to myself", sourceUrl: null, skipAi: true })),
      toListItem(source({ status: "pending" })),
      toListItem(source({ kind: "image", status: "failed", sourceUrl: null })),
    ]);
    expect(html).toContain('<span class="sr-only">Link: </span>A page');
    expect(html).toContain("example.org");
    expect(html).toContain("1 hour ago");
    expect(html).toContain("Not analyzed");
    expect(html).toContain("Reading this page…");
    expect(html).toContain("Couldn&#x27;t read this image");
    expect(html).toContain("Recent");
    expectOnlyOwnMarkup(html);
  });

  it.each(HOSTILE)("shows a hostile title as text: %s", (text) => {
    const html = render([toListItem(source({ title: text }))]);
    expectOnlyOwnMarkup(html);
    // The same characters, escaped: it is there to read and does nothing.
    expect(html).toContain(escaped(text));
  });

  it.each(HOSTILE)("shows a hostile note as text: %s", (text) => {
    const html = render([toListItem(source({ kind: "note", sourceUrl: null, note: text }))]);
    expectOnlyOwnMarkup(html);
    expect(html).toContain(escaped(text));
  });

  it.each(["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", 'https://example.com/"><script>alert(1)</script>', "vbscript:msgbox(1)"])(
    "never turns a stored address into a link: %s",
    (address) => {
      const html = render([toListItem(source({ sourceUrl: address }))]);
      expectOnlyOwnMarkup(html);
      expect(html).not.toContain("<a");
      expect(html).not.toContain("href=");
    },
  );

  it("names no site for an address that is not a web address", () => {
    const html = render([toListItem(source({ sourceUrl: "javascript:alert(1)//example.com" }))]);
    expect(html).toContain('<span class="truncate">Link</span>');
  });

  it("renders no link at all, for any item", () => {
    const html = render([toListItem(source({ title: "t", sourceUrl: "https://example.com/safe" })), toListItem(source({ kind: "note", note: "https://example.com", sourceUrl: null }))]);
    expect(html).not.toContain("<a");
    expect(html).not.toContain("href=");
    expectOnlyOwnMarkup(html);
  });

  it("puts nothing from an item into a class, a style, an id or an image address", () => {
    const marker = "zz-hostile-marker";
    const html = render([toListItem(source({ title: marker, sourceUrl: `https://${marker}.example/${marker}` })), toListItem(source({ kind: "note", sourceUrl: null, note: marker }))]);
    expect(html).toContain(marker);
    for (const attribute of html.match(/\s[a-zA-Z-]+="[^"]*"/g) ?? []) {
      expect(attribute).not.toContain(marker);
    }
    expect(html).not.toContain("style=");
  });

  it("loads an image only from the address the server signed, with no referrer", () => {
    const html = render([toListItem(source({ kind: "image", sourceUrl: null }), STORAGE_LINK)]);
    expect(html).toContain(`src="${escaped(STORAGE_LINK)}"`);
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('alt=""');
  });

  it("shows the empty state, with no list, when nothing is saved", () => {
    const html = render([]);
    expect(html).toContain("Nothing saved yet");
    expect(html).toContain("Only you can see what you save.");
    expect(html).not.toContain("<ul");
    expect(html).not.toContain("Recent");
  });

  it("offers more only when there is more", () => {
    const item = toListItem(source({ title: "t" }));
    expect(render([item], "2026-12-05T11:00:00+00:00~x")).toContain("Show more");
    expect(render([item], null)).not.toContain("Show more");
  });
});
