import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { toListItem, type ItemSource, type ListItem } from "@/lib/items/summary";
import { INITIAL_SAVE_STATE, type SaveState } from "@/lib/save/state";

import { ItemList, LoadError } from "./item-list";
import { SaveProvider } from "./save-provider";

// There is no router outside the app. The error screen only asks it to load
// the page again, on a press these tests never make.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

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

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

function render(items: ListItem[], nextCursor: string | null = null, owner = ALICE, shared: SaveState = INITIAL_SAVE_STATE): string {
  return renderToStaticMarkup(
    createElement(SaveProvider, { initial: shared }, createElement(ItemList, { owner, initial: { items, nextCursor }, serverNow: NOW })),
  );
}

function renderLoadError(owner: string, shared: SaveState): string {
  return renderToStaticMarkup(createElement(SaveProvider, { initial: shared }, createElement(LoadError, { owner, serverNow: NOW })));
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
const TAGS = new Set(["section", "h2", "ul", "li", "div", "p", "span", "bdi", "time", "img", "button", "a", "svg", "path", "rect", "circle"]);
const ATTRIBUTES = new Set([
  ...["class", "role", "type", "disabled", "aria-hidden", "focusable", "dateTime"],
  ...["src", "alt", "loading", "decoding", "referrerPolicy", "href"],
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

/** Every link in the output: where it goes. */
const hrefs = (html: string) => [...html.matchAll(/<a\s[^>]*?href="([^"]*)"/g)].map(([, href]) => href);

/** A row leads to its own item's page, built from the item's id and nothing else saved. */
function expectOnlyItemLinks(html: string, ids: string[]) {
  expect(html.match(/<a[\s>]/g) ?? []).toHaveLength(ids.length);
  expect(hrefs(html)).toEqual(ids.map((id) => `/items/${id}`));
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
    expect(html).toContain('<span class="sr-only">Link: </span><bdi>A page</bdi>');
    expect(html).toContain("example.org");
    expect(html).toContain("1 hour ago");
    expect(html).toContain("Not analyzed");
    expect(html).toContain("Reading this page…");
    expect(html).toContain("Couldn&#x27;t read this image");
    expect(html).toContain("Recent");
    expectOnlyOwnMarkup(html);
  });

  it.each(HOSTILE)("shows a hostile title as text: %s", (text) => {
    const item = toListItem(source({ title: text }));
    const html = render([item]);
    expectOnlyOwnMarkup(html);
    expectOnlyItemLinks(html, [item.id]);
    // The same characters, escaped: it is there to read and does nothing.
    expect(html).toContain(escaped(text));
  });

  it.each(HOSTILE)("shows a hostile note as text: %s", (text) => {
    const item = toListItem(source({ kind: "note", sourceUrl: null, note: text }));
    const html = render([item]);
    expectOnlyOwnMarkup(html);
    expectOnlyItemLinks(html, [item.id]);
    expect(html).toContain(escaped(text));
  });

  it.each(["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", 'https://example.com/"><script>alert(1)</script>', "vbscript:msgbox(1)"])(
    "never turns a stored address into a link: %s",
    (address) => {
      const item = toListItem(source({ sourceUrl: address }));
      const html = render([item]);
      expectOnlyOwnMarkup(html);
      // The row's one link is to the item's page in this app.
      expectOnlyItemLinks(html, [item.id]);
    },
  );

  it("names no site for an address that is not a web address", () => {
    const html = render([toListItem(source({ sourceUrl: "javascript:alert(1)//example.com" }))]);
    expect(html).toContain('<bdi class="truncate">Link</bdi>');
  });

  it("links each row to its own item's page and to nothing else, with the title as the link", () => {
    const items = [toListItem(source({ title: "t", sourceUrl: "https://example.com/safe" })), toListItem(source({ kind: "note", note: "https://example.com", sourceUrl: null }))];
    const html = render(items);
    expectOnlyItemLinks(html, items.map((item) => item.id));
    // The name of the link is the kind and the title, as text.
    expect(html).toMatch(new RegExp(`<a [^>]*href="/items/${items[0].id}"[^>]*><span class="sr-only">Link: </span><bdi>t</bdi></a>`));
    // No saved address is a link, and none opens another site or a new tab.
    expect(html).not.toContain('href="http');
    expect(html).not.toContain("target=");
    expectOnlyOwnMarkup(html);
  });

  it("makes no link of a row whose id is not a UUID, or of an image still uploading", () => {
    const odd = { ...toListItem(source({ title: "odd" })), id: "../../sign-out" };
    const uploading = { ...toListItem(source({ kind: "image", sourceUrl: null })), status: "uploading" } as ListItem;
    const html = render([odd, uploading]);
    expectOnlyItemLinks(html, []);
    expect(html).toContain("<bdi>odd</bdi>");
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
    expect(render([item], "2026-12-05T11:00:00.000000Z~x")).toContain("Show more");
    expect(render([item], null)).not.toContain("Show more");
  });

  // A title can hold characters that turn the reading direction around. In
  // <bdi> they can reorder the title's own letters and nothing outside it.
  it("keeps the direction of saved text from reaching the text around it", () => {
    const reversed = "photo\u202Egnp.exe";
    const html = render([toListItem(source({ title: reversed })), toListItem(source({ kind: "note", sourceUrl: null, note: "\u202Eeton" }))]);
    expect(html).toContain(`<bdi>${reversed}</bdi>`);
    expect(html).toContain("<bdi>\u202Eeton</bdi>");
    // Every piece of saved text is inside one: nothing sits bare in the row.
    expect(html.match(/<bdi/g)).toHaveLength(4);
    expectOnlyOwnMarkup(html);
  });

  it("never lets a metadata line start or end with a separator", () => {
    const html = render([toListItem(source({ title: "t", skipAi: true }))]);
    // Each part carries its own dot in front, hidden from screen readers, and
    // the line is clipped where the first part's dot falls.
    expect(html.match(/<span aria-hidden="true" class="absolute left-0 w-4 text-center text-muted">·<\/span>/g)).toHaveLength(3);
    expect(html).toContain('<p class="mt-1 overflow-hidden text-meta text-muted"><span class="-ml-4 flex flex-wrap items-center">');
    // No dot stands between parts as a part of its own, where it could end a line.
    expect(html).not.toMatch(/<\/span><span aria-hidden="true">·<\/span>/);
  });
});

// Threat 53: one account's rows shown to the next person to sign in on the
// same device. These render what the browser would draw when the state above
// the list still holds the last account's rows.
describe("the home list after the account changes", () => {
  const alices = [toListItem(source({ kind: "note", sourceUrl: null, note: "alice-private-note" })), toListItem(source({ title: "alice-private-link", sourceUrl: "https://alice-site.example/" }))];
  const held: SaveState = { ...INITIAL_SAVE_STATE, owner: ALICE, added: alices, key: 3 };

  it("shows the account its own rows saved in this visit", () => {
    const html = render([toListItem(source({ title: "alice-older" }))], null, ALICE, held);
    expect(html).toContain("alice-private-note");
    expect(html).toContain("alice-private-link");
    expect(html).toContain("alice-older");
  });

  it("shows another account only its own first page, and none of the rows held for the last one", () => {
    const html = render([toListItem(source({ title: "bob-item" }))], null, BOB, held);
    expect(html).toContain("bob-item");
    expect(html).not.toContain("alice");
  });

  it("shows another account with nothing saved the empty state, not the last account's rows", () => {
    const html = render([], null, BOB, held);
    expect(html).toContain("Nothing saved yet");
    expect(html).not.toContain("alice");
    expect(html).not.toContain("<ul");
  });

  it("keeps rows saved before the first list arrived", () => {
    const early: SaveState = { ...INITIAL_SAVE_STATE, added: [toListItem(source({ title: "saved-while-loading" }))] };
    expect(render([], null, ALICE, early)).toContain("saved-while-loading");
  });
});

describe("the could-not-load screen", () => {
  it("offers to try again", () => {
    const html = renderLoadError(ALICE, INITIAL_SAVE_STATE);
    expect(html).toContain("Couldn&#x27;t load your items");
    expect(html).toContain("Try again");
    expect(html).not.toContain("<ul");
    expect(html).not.toContain("Saved in this visit");
    // On its own, the block sits where the empty state does.
    expect(html).toContain('<section class="px-6 pt-[120px] md:px-0" role="alert">');
  });

  it("lists what is saved while it shows, so a save is not silent", () => {
    const saved = toListItem(source({ kind: "note", sourceUrl: null, note: "saved-during-outage", skipAi: true }));
    const html = renderLoadError(ALICE, { ...INITIAL_SAVE_STATE, owner: ALICE, added: [saved] });
    expect(html).toContain("Couldn&#x27;t load your items");
    expect(html).toContain("Saved in this visit");
    expect(html).toContain("<bdi>saved-during-outage</bdi>");
    // The saved rows come first, then the error block 40px below the last row.
    expect(html.indexOf("saved-during-outage")).toBeLessThan(html.indexOf("Couldn&#x27;t load your items"));
    expect(html).toContain('<section class="px-6 pt-10 pb-24 md:px-0 md:pb-10" role="alert">');
    expectOnlyOwnMarkup(html);
  });

  it("lists nothing held for another account", () => {
    const saved = toListItem(source({ kind: "note", sourceUrl: null, note: "alice-private-note" }));
    const html = renderLoadError(BOB, { ...INITIAL_SAVE_STATE, owner: ALICE, added: [saved] });
    expect(html).not.toContain("alice");
    expect(html).not.toContain("Saved in this visit");
  });
});

// Threat 53: the server has said that the session belongs to another account
// than the page was drawn for.
describe("the out-of-date notice", () => {
  const rows = [toListItem(source({ title: "alice-first-page-row" }))];
  const stale: SaveState = { ...INITIAL_SAVE_STATE, owner: ALICE, stale: true, added: [toListItem(source({ title: "alice-added-row" }))] };

  it("replaces the whole list, with nothing of either account beside it", () => {
    const html = render(rows, "2026-12-05T11:00:00.000000Z~x", ALICE, stale);
    expect(html).toContain("This tab is out of date");
    expect(html).toContain("You&#x27;re signed in to a different account now. Reload to see that account&#x27;s items.");
    expect(html).toContain("Reload");
    expect(html).not.toContain("alice");
    expect(html).not.toContain("<ul");
    expect(html).not.toContain("<li");
    expect(html).not.toContain("Show more");
    expect(html).not.toContain("Recent");
    expectOnlyOwnMarkup(html);
  });

  it("replaces the could-not-load screen and its saved rows too", () => {
    const html = renderLoadError(ALICE, stale);
    expect(html).toContain("This tab is out of date");
    expect(html).not.toContain("alice");
    expect(html).not.toContain("Couldn&#x27;t load your items");
  });

  it("is not shown while the page is current", () => {
    expect(render(rows)).not.toContain("This tab is out of date");
  });
});
