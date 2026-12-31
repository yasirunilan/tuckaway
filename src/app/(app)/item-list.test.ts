import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { noteDeleted, resetOpened } from "@/lib/items/opened";
import { toListItem, type ItemSource, type ListItem } from "@/lib/items/summary";
import { INITIAL_SAVE_STATE, type SaveState } from "@/lib/save/state";
import { searchReducer, startSearch, type SearchAction, type SearchState } from "@/lib/search/state";
import type { SearchItem } from "@/lib/search/types";

import { AddControl } from "./add-control";
import { ItemList, LoadError } from "./item-list";
import { REVIEW_NOTICE } from "./review-notice";
import { SaveProvider } from "./save-provider";

// There is no router outside the app. The error screen only asks it to load
// the page again, on a press these tests never make.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

// What the browser is sent for hostile items (threat 17). The list is
// rendered to a string the way the server renders it, and the string is
// searched for anything that is markup or a link instead of text.

const NOW = Date.parse("2026-12-05T12:00:00Z");
// The address the server gives a picture: its own image route (USE-130).
const STORAGE_LINK = "/api/items/3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b/image";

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

function render(items: ListItem[], nextCursor: string | null = null, owner = ALICE, shared: SaveState = INITIAL_SAVE_STATE, search?: SearchState): string {
  return renderToStaticMarkup(
    createElement(SaveProvider, { initial: shared }, createElement(ItemList, { owner, initial: { items, nextCursor }, serverNow: NOW, search })),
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
// The search box adds a label, an input and, for a signed-out search, one link.
const TAGS = new Set(["section", "h2", "ul", "li", "div", "p", "span", "bdi", "time", "img", "button", "svg", "path", "rect", "circle", "label", "input", "a"]);
const ATTRIBUTES = new Set([
  ...["class", "role", "type", "disabled", "aria-hidden", "focusable", "dateTime"],
  ...["src", "alt", "loading", "decoding", "referrerPolicy"],
  ...["id", "for", "placeholder", "maxLength", "enterKeyHint", "autoComplete", "autoCapitalize", "value", "aria-label", "aria-busy", "href"],
  // Marks where focus goes when a deleted row leaves nothing to focus (USE-45). Always empty.
  ...["data-return-focus", "tabindex"],
  // Mark a row that has a Delete, the Delete, an open row, and a row's empty space for one (USE-214). Always empty.
  ...["data-swipe-row", "data-row-delete", "data-row-open", "data-delete-space"],
  // The out-of-date notice's heading: marked for the add sheet, which gives it focus as it closes, and described by the paragraph (USE-248).
  ...["data-stale-heading", "aria-describedby"],
  // Marks a message that fades in as it is put in (look A's moment 14). Always "true".
  "data-fade-in",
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
    // A failed item reads as saved, with a quiet note (USE-207).
    expect(html).toContain("Image couldn&#x27;t be read");
    expect(html).toContain("Saved <time");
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

  // USE-209, threat 273: the title another app sent with a link whose page
  // couldn't be read, or which is marked "don't analyze" (USE-261), is drawn
  // where a title is, as text, beside the site.
  it.each(HOSTILE)("shows a hostile shared title as text, beside the site: %s", (text) => {
    for (const change of [{ status: "failed" }, { status: "ready", skipAi: true }] as const) {
      const item = toListItem(source({ ...change, sourceUrl: "https://www.example.org/x", sharedTitle: text }));
      expect(item).toMatchObject({ title: text, site: "example.org" });
      const html = render([item]);
      expectOnlyOwnMarkup(html);
      expectOnlyItemLinks(html, [item.id]);
      expect(html).toContain(escaped(text));
      expect(html).toContain("example.org");
    }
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

  it("makes no link of a row whose id is not a UUID, or of a row still saving (USE-172)", () => {
    const odd = { ...toListItem(source({ title: "odd" })), id: "../../sign-out" };
    const saving: ListItem = { ...toListItem(source({ kind: "image", sourceUrl: null })), status: "saving" };
    const html = render([odd, saving]);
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

  it("loads an image only from the address the server gave, with no referrer", () => {
    const html = render([toListItem(source({ kind: "image", sourceUrl: null }), STORAGE_LINK)]);
    expect(html).toContain(`src="${escaped(STORAGE_LINK)}"`);
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('alt=""');
  });

  it("shows the guide, with no rows, no section label and no search box, when nothing is saved (USE-107)", () => {
    const html = render([]);
    expect(html).toContain("Save your first item");
    expect(html).toContain("Keep links, notes and screenshots here. When you need one, search for it.");
    // The guide's one list is its three ways to save; no item is drawn.
    expect(html.match(/<ul/g)).toHaveLength(1);
    expect(html.match(/<li/g)).toHaveLength(3);
    expect(html).not.toContain("/items/");
    expect(html).not.toContain("Recent");
    expect(html).not.toContain('role="search"');
    // 40px below the top bar, with room for the floating Save button below the last button.
    expect(html).toContain('<section class="px-6 pb-24 md:px-0 md:pb-10 pt-10">');
    // The padlock line went with the old empty state: it would sit oddly beside "sent to an AI provider".
    expect(html).not.toContain("Only you can see what you save.");
  });

  it("offers an import on the guide (USE-24, USE-107), and links only to the import and the setting when there is no policy address", () => {
    const html = render([]);
    expect(html).toContain("Import screenshots");
    expect(hrefs(html)).toEqual(["/settings#new-items", "/import"]);
  });

  it("draws imported images waiting to be read as one row, first under Recent, linking to the import (USE-24)", () => {
    const item = toListItem(source({ title: "A link saved during the import" }));
    const backlog = { waiting: 292, total: 388, latest: "2026-12-05T11:30:00+00:00" };
    const html = renderToStaticMarkup(
      createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemList, { owner: ALICE, initial: { items: [item], nextCursor: null }, importBacklog: backlog, serverNow: NOW })),
    );
    expect(hrefs(html)).toEqual(["/import", `/items/${item.id}`]);
    expect(html).toContain("Reading 292 imported images");
    expect(html).toContain("96 of 388 read · Imported 30 minutes ago");
    expectOnlyOwnMarkup(html);
  });

  it("shows the import row, not the empty state, when only imported images waiting to be read exist", () => {
    const html = renderToStaticMarkup(
      createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemList, { owner: ALICE, initial: { items: [], nextCursor: null }, importBacklog: { waiting: 3, total: 3, latest: "2026-12-05T11:59:30+00:00" }, serverNow: NOW })),
    );
    expect(html).not.toContain("Save your first item");
    expect(html).toContain("Reading 3 imported images");
    expect(html).toContain("0 of 3 read · Imported just now");
    // Its picture's place is the size of the rows' own, at any text size, so they line up (USE-323).
    expect(html).toMatch(/<\/div><span class="flex size-\[64px\] shrink-0 items-center justify-center rounded-control bg-sunken text-muted"><svg/);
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
    // Three in each row: the title, the site or kind, and the title in the
    // name of the row's Delete (USE-214).
    expect(html.match(/<bdi/g)).toHaveLength(6);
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
    expect(html).toContain("Save your first item");
    expect(html).not.toContain("alice");
    // The guide's ways to save are its only rows: no item is drawn.
    expect(html).not.toContain("/items/");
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
    expect(html).not.toContain("Added in this visit");
    // On its own, the block sits where the empty state does, with 6rem below
    // "Try again", so the floating Save button never covers it (USE-184).
    expect(html).toContain('<section class="px-6 pt-[120px] pb-24 md:px-0 md:pb-0" role="alert">');
  });

  it("lists what is added while it shows, under Added in this visit, so a save is not silent (USE-172)", () => {
    const saved = toListItem(source({ kind: "note", sourceUrl: null, note: "saved-during-outage", skipAi: true }));
    const html = renderLoadError(ALICE, { ...INITIAL_SAVE_STATE, owner: ALICE, added: [saved] });
    expect(html).toContain("Couldn&#x27;t load your items");
    expect(html).toContain("Added in this visit");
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
    expect(html).not.toContain("Added in this visit");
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

// Search (USE-20): the box above the list, and the results in the list's place.
describe("search on home", () => {
  const home = [toListItem(source({ title: "home-row" }))];
  const QUERY = "SENTINEL-query";

  function found(change: Partial<SearchItem> = {}): SearchItem {
    return { ...toListItem(source({ title: "A found page" })), titleFrom: "title", match: { in: ["note"], meaning: false, loose: false }, ...change };
  }

  function searched(owner: string, ...actions: SearchAction[]): SearchState {
    const first: SearchAction[] = [
      { type: "type", text: QUERY },
      { type: "start", query: QUERY },
    ];
    return [...first, ...actions].reduce(searchReducer, startSearch(owner));
  }

  const settled = (outcome: Extract<SearchAction, { type: "settle" }>["outcome"], owner = ALICE) => searched(owner, { type: "settle", query: QUERY, outcome });
  const show = (state: SearchState, owner = ALICE, shared: SaveState = INITIAL_SAVE_STATE) => render(home, null, owner, shared, state);

  it("puts one labelled box above the list, and nothing that hints at a missing model", () => {
    const html = render(home);
    expect(html).toContain('<div role="search"');
    expect(html).toContain('<label for="search-box" class="sr-only">Search everything you&#x27;ve saved</label>');
    expect(html).toContain('placeholder="Search everything you&#x27;ve saved"');
    expect(html).toContain('maxLength="200"');
    expect(html).toContain('autoComplete="off"');
    // The room kept for the icons is in px, like the icons, so it does not grow with text size.
    expect(html).toMatch(/<input[^>]*class="[^"]*\bpl-\[48px\][^"]*\bpr-\[16px\]/);
    expect(html.indexOf('role="search"')).toBeLessThan(html.indexOf("home-row"));
    // An empty box has no clear button, and the status region is empty.
    expect(html).not.toContain("Clear search");
    expect(html).toContain('<p role="status" class="sr-only"></p>');
    expect(html).not.toMatch(/keyword|semantic|embedding|model|\bAI\b/i);
    expectOnlyOwnMarkup(html);
  });

  it.each(HOSTILE)("shows a hostile shared title in a result as text, with no reason line (USE-209): %s", (text) => {
    const item: SearchItem = { ...toListItem(source({ status: "failed", sharedTitle: text })), titleFrom: "title", match: { in: ["title"], meaning: false, loose: false } };
    const html = show(settled({ items: [item], more: false }));
    expectOnlyOwnMarkup(html);
    expect(html).toContain(escaped(text));
    // The title on screen is the match: nothing says where it was found.
    expect(html).not.toMatch(/Found in|Similar in meaning/);
  });

  it("shows no box when nothing is saved", () => {
    expect(render([])).not.toContain('role="search"');
  });

  it("shows the results in the list's place, in the order given, each with why it matched", () => {
    const items = [
      found({ title: "first-result", match: { in: ["note", "description"], meaning: true, loose: false } }),
      found({ title: "second-result", kind: "image", match: { in: ["text"], meaning: false, loose: false } }),
      found({ title: "third-result", match: { in: [], meaning: true, loose: false } }),
      found({ title: "fourth-result", match: { in: ["title"], meaning: false, loose: false } }),
    ];
    const html = show(settled({ items, more: false }));
    expect(html).not.toContain("home-row");
    expect(html).not.toContain("Recent");
    expect(html).toContain("4 matches");
    const order = ["first-result", "second-result", "third-result", "fourth-result"].map((title) => html.indexOf(title));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Each is one paragraph: a magnifier only for the eye, the search box's and the same for every reason, then the words (USE-317).
    const reasons = [...html.matchAll(/<p class="[^"]*"><span class="[^"]*">(<svg [^>]*aria-hidden="true"[^>]*>(?:(?!<\/svg>).)*<\/svg>)<\/span>((?:Found in|Similar in meaning)[^<]*)<\/p>/g)];
    expect(reasons.map(([, , words]) => words)).toEqual(["Found in your note and the description", "Found in the text in the image", "Similar in meaning"]);
    expect(new Set(reasons.map(([, icon]) => icon)).size).toBe(1);
    const drawing = (markup: string) => markup.match(/<svg [^>]*>(.*?)<\/svg>/)![1];
    expect(drawing(reasons[0][1])).toBe(drawing(html.slice(html.indexOf('role="search"'))));
    expect(html.match(/Found in|Similar in meaning/g)).toHaveLength(3);
    expect(html).toContain('aria-label="Clear search"');
    expect(html).toContain('<p role="status" class="sr-only">4 matches</p>');
    expect(html).not.toContain("These are the 50 best matches");
    expect(html).not.toMatch(/keyword|semantic|embedding|model|\bAI\b/i);
    expectOnlyOwnMarkup(html);
  });

  // USE-92: a loose row differs from a close one in its words alone.
  it("draws a loose row as a close one, in its place, but for the words of its reason", () => {
    const close = found({ title: "one-result", match: { in: [], meaning: true, loose: false } });
    const loose: SearchItem = { ...close, match: { in: [], meaning: true, loose: true } };
    const beside = found({ title: "last-result", match: { in: ["note"], meaning: false, loose: false } });
    const [asClose, asLoose] = [close, loose].map((item) => show(settled({ items: [item, beside], more: false })));
    expect(asLoose).toContain("</span>Might be similar in meaning</p>");
    expect(asLoose.indexOf("one-result")).toBeLessThan(asLoose.indexOf("last-result"));
    expect(asLoose.replace("Might be similar in meaning", "Similar in meaning")).toBe(asClose);
    expect(asLoose).toContain("2 matches");
    expectOnlyOwnMarkup(asLoose);
  });

  it("shows every row under No close matches when all are loose, with no other sign of it, and the best 50 as before", () => {
    const loose = (n: number) => found({ title: `loose-${n}`, match: { in: [], meaning: true, loose: true } });
    const html = show(settled({ items: [loose(1), loose(2), loose(3)], more: false }));
    expect(html).toContain('<p role="status" class="sr-only">No close matches. 3 items might be similar in meaning.</p>');
    expect(html).toMatch(/<h2[^>]*>No close matches<\/h2>/);
    expect(html.match(/<li/g)).toHaveLength(3);
    expect(html.match(/<\/span>Might be similar in meaning<\/p>/g)).toHaveLength(3);
    expect(html).not.toMatch(/\d+ match(es)?\b|Similar in meaning|Try fewer words/);
    const best = show(settled({ items: Array.from({ length: 50 }, (_unused, n) => loose(n)), more: true }));
    expect(best).toContain("Best 50 matches");
    expect(best).not.toContain("No close matches");
  });

  it("makes each result a link to its item's page, as a home row is, with the reason line after the link", () => {
    const items = [found({ title: "first-result", match: { in: ["note"], meaning: false, loose: false } }), found({ title: "second-result", kind: "image", match: { in: [], meaning: true, loose: false } })];
    const html = show(settled({ items, more: false }));
    expectOnlyItemLinks(html, items.map((item) => item.id));
    // The same link as a home row: the title, with its hit area stretched over the row.
    const homeLink = render([items[0]]).match(/<a [^>]*>/)?.[0];
    expect(homeLink).toContain(`href="/items/${items[0].id}"`);
    expect(html).toContain(homeLink);
    expect(html).toMatch(/<a [^>]*class="[^"]*after:absolute after:inset-0[^"]*"[^>]*><span class="sr-only">Link: <\/span><bdi>first-result<\/bdi><\/a>/);
    expect(html).toMatch(/<\/a><\/p>.*?<\/svg><\/span>Found in your note<\/p>/);
    // Nothing of the query is in a link, or anywhere else in the page.
    expect(html.replace(/value="[^"]*"/, "")).not.toContain(QUERY);
  });

  it("hides the floating Save button, the box and the results once the tab is out of date", () => {
    const state = settled({ items: [found({ title: "alice-private-result" })], more: false });
    const home = (shared: SaveState) =>
      renderToStaticMarkup(
        createElement(SaveProvider, { initial: shared }, createElement(ItemList, { owner: ALICE, initial: { items: [], nextCursor: null }, serverNow: NOW, search: state }), createElement(AddControl)),
      );
    const FLOATING = /<button type="button" class="fixed [^"]*">/;
    const current = render([toListItem(source({ title: "home-row" }))], null, ALICE, INITIAL_SAVE_STATE, state) + renderToStaticMarkup(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(AddControl)));
    expect(current).toMatch(FLOATING);
    expect(current).toContain("alice-private-result");
    const stale = home({ ...INITIAL_SAVE_STATE, owner: ALICE, stale: true });
    expect(stale).toContain("This tab is out of date");
    expect(stale).not.toMatch(FLOATING);
    expect(stale).not.toContain('role="search"');
    expect(stale).not.toContain("alice-private-result");
    expect(stale).not.toContain("<a");
  });

  it("gives a result that is still saving no link", () => {
    const html = show(settled({ items: [found({ status: "saving" })], more: false }));
    expectOnlyItemLinks(html, []);
  });

  it("says so when only the best 50 are shown", () => {
    const html = show(settled({ items: Array.from({ length: 50 }, () => found()), more: true }));
    expect(html).toContain("Best 50 matches");
    expect(html).toContain("These are the 50 best matches. More items matched, so add a word to narrow it down.");
    expect(html.match(/<li/g)).toHaveLength(50);
  });

  it.each(HOSTILE)("shows a hostile title in a result as text, and never marks up the match: %s", (text) => {
    const item = found({ title: text });
    const html = show(settled({ items: [item], more: false }));
    expectOnlyOwnMarkup(html);
    expect(html).toContain(`<bdi>${escaped(text)}</bdi>`);
    expect(html).not.toContain("<mark");
    // The one link is the row's own, to its item's page: built from the id, never from the title.
    expectOnlyItemLinks(html, [item.id]);
  });

  it("puts the query nowhere but the box", () => {
    for (const state of [settled({ items: [found()], more: false }), settled({ items: [], more: false }), settled(null), settled("signed_out"), settled("session_busy")]) {
      const html = show(state);
      expect(html.split(QUERY)).toHaveLength(2);
      expect(html).toContain(`value="${QUERY}"`);
    }
  });

  it("says plainly that nothing matched, and what search cannot find", () => {
    const html = show(settled({ items: [], more: false }));
    expect(html).toContain("No matches");
    expect(html).toContain("Try fewer words or a different spelling. Search doesn&#x27;t fix typing mistakes.");
    expect(html).toContain("Pictures saved without a note can only be found once they&#x27;ve been described.");
    expect(html).toContain("Clear search");
    expect(html).not.toContain("home-row");
    expect(html).not.toContain("<ul");
    expectOnlyOwnMarkup(html);
  });

  it("shows the error with a way to try again", () => {
    const html = show(settled(null));
    expect(html).toContain("Search didn&#x27;t work");
    expect(html).toMatch(/<button type="button" class="[^"]*">Try again<\/button>/);
    // While the same query is on its way again the button cannot be pressed twice.
    expect(show(searched(ALICE, { type: "settle", query: QUERY, outcome: null }, { type: "start", query: QUERY }))).toMatch(/<button type="button" class="[^"]*" disabled="">Try again<\/button>/);
    expect(html).not.toContain("home-row");
    expectOnlyOwnMarkup(html);
  });

  // USE-162: "Tuckaway is busy" with its paragraph, Try again and Clear search; never signed out.
  it("shows busy with its own words and a way to try again", () => {
    const html = show(settled("session_busy"));
    expect(html).toContain("Tuckaway is busy");
    expect(html).toContain("Wait a minute, then try again.");
    expect(html).toMatch(/<button type="button" class="[^"]*">Try again<\/button>/);
    expect(html).toContain("Clear search");
    expect(html).not.toContain("Search didn&#x27;t work");
    expect(html).not.toContain("signed out");
    expect(html).not.toContain('href="/sign-in"');
    expect(html).not.toContain("home-row");
    expectOnlyOwnMarkup(html);
  });

  it("shows signed out with one link, to the sign-in page, and no rows", () => {
    const html = show(settled("signed_out"));
    expect(html).toContain("You&#x27;ve been signed out. Sign in again to search.");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('<a href="/sign-in"');
    expect(html).not.toContain("<ul");
    expectOnlyOwnMarkup(html);
  });

  it("keeps the list on screen while a search is on its way, and says Searching once it is slow", () => {
    const waiting = show(searched(ALICE));
    expect(waiting).toContain("home-row");
    expect(waiting).toContain("Recent");
    expect(waiting).toContain('aria-busy="true"');
    const slow = show(searched(ALICE, { type: "slow", query: QUERY }));
    expect(slow).toContain("home-row");
    expect(slow).toContain("Searching…");
    expect(slow).not.toContain("Recent");
  });

  // Threat 53, for search: results held for one account are never drawn for another.
  it("shows another account none of the results or the query held for the last one", () => {
    const alices = settled({ items: [found({ title: "alice-private-result" })], more: false }, ALICE);
    const html = render([toListItem(source({ title: "bob-item" }))], null, BOB, INITIAL_SAVE_STATE, alices);
    expect(html).toContain("bob-item");
    expect(html).not.toContain("alice");
    expect(html).not.toContain(QUERY);
    expect(html).toContain('value=""');
  });

  it("is replaced, box and results, by the out-of-date notice", () => {
    const stale: SaveState = { ...INITIAL_SAVE_STATE, owner: ALICE, stale: true };
    const html = show(settled({ items: [found({ title: "alice-private-result" })], more: false }), ALICE, stale);
    expect(html).toContain("This tab is out of date");
    expect(html).not.toContain("alice");
    expect(html).not.toContain(QUERY);
    expect(html).not.toContain('role="search"');
  });

  it("stays above the could-not-load screen", () => {
    const html = renderLoadError(ALICE, INITIAL_SAVE_STATE);
    expect(html).toContain('role="search"');
    expect(html.indexOf('role="search"')).toBeLessThan(html.indexOf("Couldn&#x27;t load your items"));
  });
});

describe("after the item page deleted an item (USE-45)", () => {
  const row = (id: string) => toListItem(source({ id, title: `Row ${id.slice(0, 4)}` }));
  const KEPT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const GONE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  afterEach(() => resetOpened());

  it("leaves the deleted row out and says so under the search box", () => {
    noteDeleted(ALICE, GONE, "announce");
    const html = render([row(KEPT), row(GONE)]);
    expect(html).toContain(`/items/${KEPT}`);
    expect(html).not.toContain(`/items/${GONE}`);
    expect(html).toContain("Item deleted.");
    expect(html.indexOf("Item deleted.")).toBeGreaterThan(html.indexOf('role="search"'));
  });

  it("shows the line on the empty state when the last item was deleted", () => {
    noteDeleted(ALICE, GONE, "announce");
    const html = render([row(GONE)]);
    expect(html).toContain("Save your first item");
    expect(html).toContain("Item deleted.");
    expect(html.indexOf("Item deleted.")).toBeLessThan(html.indexOf("Save your first item"));
    // 24px below the line, not 40px below the top bar (USE-107).
    expect(html).toContain('<section class="px-6 pb-24 md:px-0 md:pb-10 pt-6">');
    expect(html).not.toContain(`/items/${GONE}`);
  });

  it("shows nothing of another account's delete", () => {
    noteDeleted(BOB, GONE, "announce");
    const html = render([row(KEPT), row(GONE)]);
    expect(html).toContain(`/items/${GONE}`);
    expect(html).not.toContain("Item deleted.");
  });

  it("puts no saved data in the line", () => {
    noteDeleted(ALICE, GONE, "focus");
    const html = render([row(GONE)]);
    expect(html).not.toContain("Row bbbb");
    expect(html).toMatch(/<p tabindex="-1"[^>]*><span class="flex min-h-\[1lh\] shrink-0 items-center"><svg[^>]*>.*?<\/svg><\/span><span>Item deleted\.<\/span><\/p>/);
  });
});

// USE-110: the shared review account's notice, first on home, on the list
// and on the guide (docs/DESIGN.md "Review account", section 1), in the
// layout of the AI's paused notice in its "off" colours.
describe("the review account's notice", () => {
  const renderFor = (items: ListItem[], reviewAccount?: boolean, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemList, { owner: ALICE, initial: { items, nextCursor: null }, serverNow: NOW, reviewAccount, ...extra })));
  const LINE1 = `<p class="text-label font-medium text-foreground">${REVIEW_NOTICE.line1}</p>`;
  const LINE2 = `<p class="mt-1 text-meta text-muted">${REVIEW_NOTICE.line2.replace(/'/g, "&#x27;")}</p>`;
  const notice = (classes: string) => `<div data-fade-in="true" class="flex items-start gap-2 ${classes}"><span class="flex min-h-[1lh] shrink-0 items-center text-label"><svg width="20" height="20"`;
  const items = [toListItem(source({ title: "A sample item" }))];
  const reached = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2026-12-09T00:00:00.000Z", reached: true };
  const aiPaused = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: "2026-12-06T00:00:00.000Z" };

  afterEach(() => resetOpened());

  it("uses the owner's approved words, which never name Google or Play", () => {
    expect(REVIEW_NOTICE).toEqual({
      line1: "This is a shared review account",
      line2: "Anyone who signs in to it can see what's saved here, so don't save anything private. Capture tokens, the authenticator app and account deletion are turned off for it.",
    });
    expect(`${REVIEW_NOTICE.line1} ${REVIEW_NOTICE.line2}`).not.toMatch(/google|play/i);
  });

  it("is under the search box and before Recent on a list, once: two lines with the info icon in muted, 16px below the box and 20px above Recent", () => {
    const html = renderFor(items, true);
    expect(html.split(LINE1)).toHaveLength(2);
    expect(html).toContain(`${LINE1}${LINE2}`);
    const at = html.indexOf(notice("mt-4 mb-5 px-4 md:px-3"));
    expect(at).toBeGreaterThan(html.indexOf('role="search"'));
    expect(at).toBeLessThan(html.indexOf(LINE1));
    expect(html.indexOf(LINE1)).toBeLessThan(html.indexOf(">Recent<"));
    // The info icon, in muted, not the pending colour or a warning.
    expect(html.slice(at, html.indexOf(LINE1))).toMatch(/^<div data-fade-in="true" class="[^"]*"><span class="[^"]*"><svg [^>]*aria-hidden="true"[^>]*class="shrink-0 text-muted">/);
  });

  it("is not a live region, takes no focus and has nothing to press", () => {
    const html = renderFor(items, true);
    const at = html.indexOf(notice("mt-4 mb-5 px-4 md:px-3"));
    const drawn = html.slice(at, html.indexOf(LINE2) + LINE2.length);
    expect(drawn).not.toMatch(/role=|aria-live|tabindex|<button|<a /);
  });

  it("comes before the image allowance's and the AI's notices, which follow 16px below it", () => {
    // Something waiting, so the AI's own pause has something to explain.
    const html = renderFor([toListItem(source({ title: "A sample item", status: "pending" }))], true, { dataBudget: reached, budget: aiPaused });
    const review = html.indexOf(notice("mt-4 px-4 md:px-3"));
    expect(review).toBeGreaterThan(html.indexOf('role="search"'));
    expect(review).toBeLessThan(html.indexOf("Images are paused</p>"));
    expect(html.indexOf("Images are paused</p>")).toBeLessThan(html.indexOf("Reading is paused</p>"));
    expect(html.indexOf("Reading is paused</p>")).toBeLessThan(html.indexOf(">Recent<"));
    // Only the last of them, the AI's, keeps the 20px above Recent.
    const classes = (line: string) => [...html.slice(0, html.indexOf(line)).matchAll(/<div data-fade-in="true" class="flex items-start gap-2 ([^"]*)"><span class="[^"]*"><svg/g)].at(-1)?.[1];
    expect([LINE1, "Images are paused</p>", "Reading is paused</p>"].map(classes)).toEqual(["mt-4 px-4 md:px-3", "mt-4 px-4 md:px-3", "mt-4 mb-5 px-4 md:px-3"]);
  });

  it("stays while a search is typed and its results are shown", () => {
    const actions: SearchAction[] = [
      { type: "type", text: "sample" },
      { type: "start", query: "sample" },
      { type: "settle", query: "sample", outcome: { items: [], more: false } },
    ];
    const search = actions.reduce(searchReducer, startSearch(ALICE));
    const html = renderFor(items, true, { search });
    expect(html).toContain('value="sample"');
    expect(html.indexOf(LINE1)).toBeGreaterThan(html.indexOf('role="search"'));
  });

  it("is first on the guide, 24px below the top bar, and Save your first item 24px below it", () => {
    const html = renderFor([], true);
    expect(html.split(LINE1)).toHaveLength(2);
    expect(html.indexOf(notice("px-6 md:px-0 pt-6"))).toBe(html.indexOf("<div"));
    expect(html.indexOf(LINE1)).toBeLessThan(html.indexOf("Save your first item"));
    expect(html).toContain('<section class="px-6 pb-24 md:px-0 md:pb-10 pt-6">');
  });

  it("sits 16px below Item deleted. on the guide after the last item was deleted", () => {
    const GONE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    noteDeleted(ALICE, GONE, "announce");
    const html = renderFor([toListItem(source({ id: GONE }))], true);
    expect(html.indexOf("Item deleted.")).toBeLessThan(html.indexOf(notice("px-6 md:px-0 pt-4")));
    expect(html.indexOf(LINE1)).toBeLessThan(html.indexOf("Save your first item"));
    expect(html).toContain('<section class="px-6 pb-24 md:px-0 md:pb-10 pt-6">');
  });

  it("is not drawn for any other account", () => {
    for (const html of [renderFor(items), renderFor(items, false), renderFor([], false)]) expect(html).not.toContain(REVIEW_NOTICE.line1);
    expect(renderFor([])).toContain('<section class="px-6 pb-24 md:px-0 md:pb-10 pt-10">');
  });
});
