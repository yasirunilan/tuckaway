import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ItemDetail } from "@/lib/items/detail";
import { INITIAL_SAVE_STATE, type SaveState } from "@/lib/save/state";

import { AddControl } from "../../add-control";
import { SaveProvider } from "../../save-provider";
import { afterAnalyzeFound, afterFailedFound, afterRetryFound, ItemLoadError, ItemScreen } from "./item-view";

// There is no router outside the app. The page asks it for nothing while it
// is drawn; `notFound` is called only after a reply these tests never get.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, back() {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

// What the browser is sent for a hostile item (threats 17 and 19). The page
// is rendered to a string the way the server renders it, and the string is
// searched for any element or attribute the page did not write itself.

const OWNER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
// The address the server gives a picture: its own image route (USE-130).
const STORAGE_LINK = `/api/items/${ID}/image`;

function detail(change: Partial<ItemDetail> = {}): ItemDetail {
  return {
    id: ID,
    kind: "link",
    status: "ready",
    readFailure: null,
    createdAt: "2026-11-12T14:05:09.000000Z",
    skipAi: false,
    title: "A title",
    sharedTitle: null,
    titleChanged: false,
    tagsChanged: false,
    url: "https://www.example.com/page?x=1",
    finalUrl: null,
    note: null,
    summary: null,
    tags: [],
    text: null,
    tokenLabel: null,
    image: null,
    unreadable: false,
    ...change,
  };
}

function render(item: ItemDetail, shared: SaveState = INITIAL_SAVE_STATE): string {
  return renderToStaticMarkup(createElement(SaveProvider, { initial: shared }, createElement(ItemScreen, { owner: OWNER, initial: item })));
}

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

const HOSTILE = [
  '<script>alert("x")</script>',
  '<img src=x onerror="alert(1)">',
  '"><svg onload=alert(1)>',
  '<a href="javascript:alert(1)">click</a>',
  "javascript:alert(1)",
  "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
  "vbscript:msgbox(1)",
  "</p></section><iframe src=//evil.example></iframe>",
  '" class="fixed inset-0" style="background:url(//evil.example)" onclick="alert(1)" x="',
  "' onmouseover='alert(1)",
  "{{constructor.constructor('alert(1)')()}}",
  "photo‮gnp.exe",
  "nul\u0000byte",
  "lone \ud800 surrogate \udc00 pair",
  "<style>*{display:none}</style><base href=//evil.example><meta http-equiv=refresh content=0>",
];

// Everything the page itself is built from. React escapes every `<` and `"`
// in text and in attribute values, so each real tag in the output is one the
// page wrote. Saved text that became markup would show up as a tag or an
// attribute that is not on these lists.
const TAGS = new Set(["article", "header", "section", "h1", "h2", "h3", "ul", "li", "div", "p", "span", "bdi", "time", "img", "button", "a", "dialog", "svg", "path", "rect", "circle"]);
const ATTRIBUTES = new Set([
  ...["class", "role", "type", "disabled", "dir", "id", "dateTime", "aria-hidden", "aria-expanded", "aria-labelledby", "aria-label", "focusable", "tabindex"],
  // The delete confirmation's description: ids from useId, never saved data (USE-45).
  "aria-describedby",
  // Marks a message that fades in as it is put in (look A's moment 14). Always "true".
  "data-fade-in",
  ...["href", "target", "rel", "referrerPolicy", "src", "alt", "loading", "decoding"],
  ...["width", "height", "viewBox", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "d", "x", "y", "rx", "cx", "cy", "r"],
]);
// The attributes saved data may reach, each through its one function: the two links' href (one per address, USE-57) and the picture's src.
const DATA_ATTRIBUTES = new Set(["href", "src", "dateTime"]);

type Tag = { name: string; attributes: Map<string, string> };

function tagsOf(html: string): Tag[] {
  return [...html.matchAll(/<([^\s>/!]+)((?:\s+[^\s="/>]+(?:="[^"]*")?)*)\s*\/?>/g)].map(([, name, rest]) => ({
    name,
    attributes: new Map([...rest.matchAll(/([^\s="/]+)(?:="([^"]*)")?/g)].map(([, attribute, value]) => [attribute, value ?? ""])),
  }));
}

function expectOnlyOwnMarkup(html: string) {
  // Every `<` in the output opens or closes a tag: none is left over from text.
  const all = [...html.matchAll(/<\/?([^\s>/]+)([^>]*)>/g)];
  expect(all.length).toBeGreaterThan(0);
  expect(html.replace(/<\/?[^\s>/]+[^>]*>/g, "")).not.toContain("<");
  for (const [, name, attributes] of all) {
    expect(TAGS.has(name), `tag <${name}>`).toBe(true);
    for (const [, attribute] of attributes.matchAll(/([^\s="/]+)(?:="[^"]*")?/g)) {
      expect(ATTRIBUTES.has(attribute), `attribute ${attribute} on <${name}>`).toBe(true);
    }
  }
}

/** No attribute but the two allowed ones holds `marker`. */
function expectNotInAttributes(html: string, marker: string) {
  for (const tag of tagsOf(html)) {
    for (const [attribute, value] of tag.attributes) {
      if (DATA_ATTRIBUTES.has(attribute)) continue;
      expect(value.includes(marker), `${attribute} on <${tag.name}>`).toBe(false);
    }
  }
}

const anchors = (html: string) => tagsOf(html).filter((tag) => tag.name === "a");
const hostileEverywhere = (text: string) =>
  detail({ title: text, note: text, summary: text, tags: [text, text], text: { start: text, more: false }, url: `https://example.com/${encodeURI("p")}`, tokenLabel: text });

describe("the item page, rendered", () => {
  it("draws a ready link with its title, kind, time, host, address, note, summary, tags and page text", () => {
    const html = render(detail({ note: "my note\nline two", summary: "A summary.", tags: ["one", "two"], text: { start: "page text", more: false } }));
    expect(html).toContain('<h1 tabindex="-1" class="font-serif text-heading font-medium wrap-anywhere outline-none"><span class="sr-only">Link: </span><bdi>A title</bdi></h1>');
    expect(html).toContain('<time dateTime="2026-11-12T14:05:09.000000Z">12 Nov 2026 at 14:05</time>');
    expect(html).toContain("<bdi>www.example.com</bdi>");
    expect(html).toContain("<bdi>https://www.example.com/page?x=1</bdi>");
    expect(html).toContain("Your note");
    expect(html).toContain("my note\nline two");
    expect(html).toContain("Summary");
    expect(html).toContain("Written automatically. It may be wrong.");
    expect(html).toContain("<bdi>one</bdi>");
    expect(html).toContain("Text from the page");
    expect(html).toContain("Copy link");
    expect(html).not.toContain("Added with");
    expectOnlyOwnMarkup(html);
  });

  it("has exactly one link out, to the parsed address, in a new tab that is told nothing", () => {
    const html = render(detail({ note: "https://other.example/", summary: "see https://third.example/", text: { start: "http://fourth.example", more: false } }));
    const links = anchors(html);
    expect(links).toHaveLength(1);
    expect(Object.fromEntries(links[0].attributes)).toMatchObject({
      href: "https://www.example.com/page?x=1",
      target: "_blank",
      rel: "noopener noreferrer",
      referrerPolicy: "no-referrer",
    });
    expect(html).toContain('Open link<span class="sr-only"> to <bdi>www.example.com</bdi> in a new tab</span>');
  });

  it("shows the host in its ASCII form, whole, with its port, and links to that same host", () => {
    const html = render(detail({ url: "https://www.bücher.example:8443/katalog", title: null }));
    expect(html).toContain("<bdi>www.xn--bcher-kva.example:8443</bdi>");
    expect(anchors(html)[0].attributes.get("href")).toBe("https://www.xn--bcher-kva.example:8443/katalog");
    // The address line spells the host as the host line does: never two spellings of one host.
    expect(html).toContain('<bdi>https://www.xn--bcher-kva.example:8443/katalog</bdi>');
    expect(html).not.toContain("b\u00fccher");
    // With no title, the heading is the host too, never the address.
    expect(html).toContain('<span class="sr-only">Link: </span><bdi>www.xn--bcher-kva.example:8443</bdi>');
    // A look-alike name is shown as what it is.
    const cyrillic = render(detail({ url: "https://аpple.example/" }));
    expect(cyrillic).toContain("<bdi>xn--pple-43d.example</bdi>");
    expect(cyrillic).not.toContain("<bdi>аpple.example</bdi>");
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    " javascript:alert(1)",
    "\u0001javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "DATA:text/html;base64,PHNjcmlwdD4=",
    "vbscript:msgbox(1)",
    "VbScRiPt:msgbox(1)",
    "file:///etc/passwd",
    "blob:https://example.com/x",
    "ftp://example.com/x",
    "//example.com/x",
    "/relative",
    "https://user:secret@example.com/inside",
    "https://example.com/\u0000",
    "not an address",
    `https://example.com/${"a".repeat(3000)}`,
  ])("never makes a link of an address that is not a plain web address: %s", (address) => {
    const html = render(detail({ url: address, title: null }));
    expect(anchors(html)).toHaveLength(0);
    expect(html).not.toContain("href=");
    expect(html).toContain("This address can&#x27;t be opened from here.");
    // Still there to read and to copy, as text.
    expect(html).toContain("Copy link");
    expect(html).toContain('<span class="sr-only">Link: </span><bdi>Link</bdi>');
    expectOnlyOwnMarkup(html);
  });

  it("keeps markup in an address out of the page: it is text, and percent-encoded in the one link", () => {
    const address = 'https://example.com/"><script>alert(1)</script>';
    const html = render(detail({ url: address }));
    expectOnlyOwnMarkup(html);
    // The address line shows the address as the browser reads it.
    expect(html).toContain("<bdi>https://example.com/%22%3E%3Cscript%3Ealert(1)%3C/script%3E</bdi>");
    expect(anchors(html)[0].attributes.get("href")).toBe("https://example.com/%22%3E%3Cscript%3Ealert(1)%3C/script%3E");
  });

  it.each(HOSTILE)("shows hostile text as text in every field: %s", (text) => {
    const html = render(hostileEverywhere(text));
    expectOnlyOwnMarkup(html);
    // The same characters, escaped: there to read, and doing nothing.
    const shown = escaped(text);
    expect(html.split(shown).length - 1).toBeGreaterThanOrEqual(6);
    // The one link is still the item's own address.
    expect(anchors(html).map((link) => link.attributes.get("href"))).toEqual(["https://example.com/p"]);
    expect(tagsOf(html).filter((tag) => ["script", "iframe", "style", "base", "meta", "object", "embed", "form", "input"].includes(tag.name))).toEqual([]);
  });

  it("puts nothing saved into any attribute but the link's href and the picture's src", () => {
    const marker = "zz-hostile-marker";
    const html = render(
      detail({
        kind: "image",
        url: null,
        title: marker,
        note: marker,
        summary: marker,
        tags: [marker],
        text: { start: marker, more: false },
        tokenLabel: marker,
        image: { url: STORAGE_LINK },
      }),
    );
    expect(html.split(marker).length - 1).toBe(6);
    expectNotInAttributes(html, marker);
    const link = render(detail({ url: `https://${marker}.example/${marker}?${marker}`, title: null }));
    expect(link).toContain(marker);
    expectNotInAttributes(link, marker);
    // And the allowed ones hold only what their function returned.
    expect(anchors(link)[0].attributes.get("href")).toBe(`https://${marker}.example/${marker}?${marker}`);
  });

  it("gives every saved string its own direction, so it cannot reorder the words around it", () => {
    const reversed = "photo‮gnp.exe";
    const html = render(detail({ title: reversed, tags: [reversed], note: reversed, summary: reversed, tokenLabel: reversed, text: { start: reversed, more: false } }));
    expect(html).toContain(`<bdi>${reversed}</bdi></h1>`);
    expect(html).toContain(`<li class="flex min-h-8 max-w-full items-center rounded-[1rem] bg-accent-tint px-3 py-1 text-label wrap-anywhere"><bdi>${reversed}</bdi></li>`);
    expect(html).toContain(`Added with <bdi>${reversed}</bdi>`);
    // The note, the summary and the read text are paragraphs with their own direction.
    expect(html.match(new RegExp(`<p dir="auto" class="[^"]*">${reversed}</p>`, "g"))).toHaveLength(3);
    // The address is left to right, whatever it holds.
    expect(html).toContain('<p dir="ltr"');
  });

  // USE-321; docs/DESIGN.md, A3 "Tag chip".
  it("draws the tags as a list of chips that are words, not controls: no accent text, border, hover, press or focus", () => {
    const html = render(detail({ tags: ["bread", "a longer tag"] }));
    const list = /<ul aria-labelledby="([^"]+)" class="[^"]*">(.*?)<\/ul>/.exec(html)!;
    expect(html).toMatch(new RegExp(`<h2 id="${list[1]}"[^>]*>Tags</h2>`));
    expect(list[2].replace(/<li [^>]*>/g, "<li>")).toBe("<li><bdi>bread</bdi></li><li><bdi>a longer tag</bdi></li>");
    expect(list[2]).toContain("bg-accent-tint");
    expect(list[2]).not.toMatch(/tabindex|role=|<a|<button|text-accent|border|hover:|active:|press|cursor|focus/i);
  });

  it("draws a 200,000 character text collapsed to its start, and a long note too", () => {
    const start = "word ".repeat(240);
    const html = render(detail({ note: "n".repeat(200_000), text: { start, more: true } }));
    expect(html.length).toBeLessThan(20_000);
    expect(html).toContain(`${"n".repeat(1200)}…`);
    expect(html).not.toContain("n".repeat(1201));
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Show all<span class="sr-only"> of your note</span>');
    expect(html).toContain('Show all<span class="sr-only"> of the text from the page</span>');
    expectOnlyOwnMarkup(html);
  });

  it("shows a short text whole, with no button", () => {
    const html = render(detail({ note: "short", text: { start: "short text", more: false } }));
    expect(html).not.toContain("Show all");
  });

  // USE-40: text read out of a screenshot keeps its lines. They are kept by
  // the text itself and the element's white-space rule, never by markup.
  it("draws ten lines of text read from a picture as one text node that keeps them, with no markup inside", () => {
    const terminal = ["$ ls", "notes.txt  todo.txt", "", "$ cat todo.txt", "    buy oat milk", "\treturn the library books", "", "$ echo <done> & 'ok'", "<done> & 'ok'", "$"].join("\n");
    expect(terminal.split("\n")).toHaveLength(10);
    const summary = "A terminal session.\nIt lists two files.";
    const html = render(detail({ kind: "image", url: null, image: { url: null }, summary, text: { start: terminal, more: false } }));

    // Each is the whole content of one element styled to keep line breaks: one text node, nothing else inside.
    const keepsLines = [...html.matchAll(/<p [^>]*class="[^"]*\bwhitespace-pre-wrap\b[^"]*"[^>]*>([^<]*)<\/p>/g)].map((match) => match[1]);
    expect(keepsLines).toContain(escaped(terminal));
    expect(keepsLines).toContain(escaped(summary));
    expect(html).not.toMatch(/<br\b/);
    expectOnlyOwnMarkup(html);
  });

  it("shortens a long address on screen and still links to all of it", () => {
    const address = `https://example.com/${"segment-".repeat(100)}end`;
    const html = render(detail({ url: address }));
    expect(html).toContain(`<bdi>${address.slice(0, 200)}…</bdi>`);
    expect(html).toContain("Show full address");
    expect(anchors(html)[0].attributes.get("href")).toBe(address);
  });

  it.each([
    ["link", "Reading this page…", "The summary and tags will show here"],
    ["image", "Reading this image…", "The summary and tags will show here"],
    ["note", "Reading this note…", "The summary and tags will show here"],
  ] as const)("says a pending %s is being read, offers to check, and shows no description", (kind, words, paragraph) => {
    const html = render(detail({ kind, status: "pending", url: kind === "link" ? "https://example.com/" : null, title: null, note: "kept", summary: "LEFTOVER", tags: ["own tag"], text: { start: "LEFTOVER", more: false }, image: kind === "image" ? { url: STORAGE_LINK } : null }));
    expect(html).toContain(words);
    expect(html).toContain(paragraph);
    expect(html).toContain("Check now");
    expect(html).toContain("kept");
    // The tags show in every status (USE-50): on a pending item they can be the owner's.
    expect(html).toContain("<bdi>own tag</bdi>");
    expect(html).not.toContain("LEFTOVER");
    expect(html).not.toContain("Not analyzed");
    expectOnlyOwnMarkup(html);
  });

  // USE-207: with no value, the calm status line, today's paragraph word for
  // word, and Try again. It also holds older failures whose reason isn't known.
  it.each([
    ["link", "Page couldn&#x27;t be read", "The link is saved, but the page couldn&#x27;t be read."],
    ["image", "Image couldn&#x27;t be read", "The image is saved, but it couldn&#x27;t be read."],
    ["note", "Note couldn&#x27;t be read", "The note is saved, but it couldn&#x27;t be read."],
  ] as const)("says a failed %s with no value is saved but couldn't be read, with today's paragraph, and offers to try reading it again", (kind, words, paragraph) => {
    const html = render(detail({ kind, status: "failed", url: kind === "link" ? "https://example.com/" : null, title: null, note: "kept", image: kind === "image" ? { url: STORAGE_LINK } : null }));
    expect(html).toContain(`<span>${words}</span></p>`);
    expect(html).toContain(paragraph);
    expect(html).toContain("kept");
    // One "Try again" straight after the paragraph. Its name starts with the
    // visible words, then hidden text inside it: "Try again to read this page".
    expect(html).toMatch(/be read\. There is no summary[^<]*<\/p><\/div><button type="button" class="min-h-\[3\.25rem\] /);
    const object = { link: "page", image: "image", note: "note" }[kind];
    expect(html.match(new RegExp(`>Try again<span class="sr-only"> to read this ${object}</span></button>`, "g"))).toHaveLength(1);
    expect(html).not.toMatch(/Check now|Retry|won&#x27;t help|tried as often|Couldn&#x27;t start|Couldn&#x27;t read/);
    expectOnlyOwnMarkup(html);
  });

  it.each(["link", "image", "note"] as const)("shows a failed %s marked don't analyze with no button and no line about trying again", (kind) => {
    const html = render(detail({ kind, status: "failed", skipAi: true, url: kind === "link" ? "https://example.com/" : null, title: null, note: "kept", image: kind === "image" ? { url: STORAGE_LINK } : null }));
    expect(html).toContain("Not analyzed. There is no summary");
    expect(html).not.toMatch(/to read this|won&#x27;t help|Starting/);
    expectOnlyOwnMarkup(html);
  });

  it("offers no Try again on a ready or pending item", () => {
    for (const status of ["ready", "pending"] as const) expect(render(detail({ status }))).not.toContain("to read this");
  });

  it("names the picture's Try again with its visible words first", () => {
    const source = readFileSync(fileURLToPath(new URL("./item-view.tsx", import.meta.url)), "utf8");
    expect(source).toContain('Try again<span className="sr-only"> to show the image</span>');
    expect(source).not.toMatch(/Try<span/);
  });

  it("says the limit lasts 24 hours, not until tomorrow", () => {
    const source = readFileSync(fileURLToPath(new URL("./item-view.tsx", import.meta.url)), "utf8");
    expect(source).toContain("This has been tried as often as allowed for now. Try again in 24 hours.");
    expect(source).not.toContain("tomorrow");
  });

  it("moves focus to what replaced the control that had it, and announces a failure that Check now finds", () => {
    const source = readFileSync(fileURLToPath(new URL("./item-view.tsx", import.meta.url)), "utf8");
    // Check now: failed goes where afterFailedFound says, and says what it says (USE-207); ready goes to the title.
    expect(source).toContain('const failed = result.status === "failed" ? afterFailedFound(result) : null;');
    expect(source).toContain("if (pressed && failed?.say) say(failed.say);");
    expect(source).toContain('if (hadFocus && result.status === "ready") moveFocus("title");');
    expect(source).toContain("if (hadFocus && failed) moveFocus(failed.focus);");
    // Try again: started goes to Check now.
    expect(source).toContain('moveFocus("check");');
    // Try again that finds the item failed again leaves its button ready to press, not on "Starting…".
    expect(source).toContain('if (fresh.status === "failed") setPhase("idle");');
    // In the same task as the change, before anything is painted.
    expect(source).toMatch(/useLayoutEffect\(\(\) => \{\n\s+if \(request\) element\.current\?\.focus\(\);/);
  });

  // USE-32 (from the USE-33 design re-check): "Try again" found the item
  // ready and asked for it again, and that answer can be another status.
  it.each([
    ["ready", "title"],
    ["pending", "check"],
    ["failed", "retry"],
  ] as const)("after Try again finds the item read, says what a %s answer is and moves focus to %s", (status, focus) => {
    for (const kind of ["link", "image", "note"] as const) {
      const found = afterRetryFound({ kind, status, skipAi: false, readFailure: null });
      expect(found.focus).toBe(focus);
      if (status === "ready") expect(found.say).toBe("Ready");
      else {
        expect(found.say).not.toBe("Ready");
        // The same words the page shows for that status.
        expect(render(detail({ kind, status, url: kind === "link" ? "https://example.com/" : null, image: kind === "image" ? { url: null } : null }))).toContain(escaped(found.say ?? "nothing said"));
      }
    }
  });

  // USE-207, docs/DESIGN.md section 7: failed again with a reason another
  // try can't change, nothing is said, and focus goes to the status line and
  // paragraph, which are read once.
  it.each(["refused", "gone", "unsupported", "not_allowed", "missing"] as const)("after Try again finds the item failed for good (%s), says nothing and moves focus to the status", (readFailure) => {
    expect(afterRetryFound({ kind: "link", status: "failed", skipAi: false, readFailure })).toEqual({ say: null, focus: "status" });
  });

  it("makes the title focusable from script only, with no visible outline", () => {
    expect(render(detail())).toMatch(/<h1 tabindex="-1" class="[^"]*outline-none[^"]*">/);
  });

  it.each([
    ["link", "search finds this only by its link and your note."],
    ["image", "search finds this only by your note."],
    ["note", "There is no summary or tags."],
  ] as const)("says a %s marked don't analyze was not analyzed, in place of a description", (kind, words) => {
    const html = render(detail({ kind, skipAi: true, url: kind === "link" ? "https://example.com/" : null, title: null, note: "kept", image: kind === "image" ? { url: STORAGE_LINK } : null }));
    expect(html).toContain("Not analyzed. There is no summary");
    expect(html).toContain(words);
    expect(html).toContain("kept");
    expect(html).not.toContain("Summary");
    expect(html).not.toContain("Tags");
    expectOnlyOwnMarkup(html);
  });

  it("loads the picture only from its image route, with fixed alternative text and no referrer", () => {
    const html = render(detail({ kind: "image", url: null, title: "TITLE-MARK", summary: "SUMMARY-MARK", image: { url: STORAGE_LINK } }));
    const images = tagsOf(html).filter((tag) => tag.name === "img");
    expect(images).toHaveLength(1);
    expect(Object.fromEntries(images[0].attributes)).toMatchObject({ src: escaped(STORAGE_LINK), alt: "Saved image", referrerPolicy: "no-referrer" });
    // The address is the src and appears nowhere else: not as text, not as a link.
    expect(html.split(STORAGE_LINK).length - 1).toBe(1);
    expect(anchors(html)).toHaveLength(0);
    expectOnlyOwnMarkup(html);
  });

  it("draws an image item with no address as a placeholder, with no img at all", () => {
    const html = render(detail({ kind: "image", url: null, image: { url: null } }));
    expect(html).not.toContain("<img");
    expectOnlyOwnMarkup(html);
  });

  it("draws a note with no link block, no picture and no read text", () => {
    const html = render(detail({ kind: "note", url: "https://example.com/ignored", title: null, note: "the note", text: { start: "IGNORED", more: false } }));
    expect(html).toContain('<span class="sr-only">Note: </span><bdi>Note</bdi>');
    expect(html).not.toContain("IGNORED");
    expect(anchors(html)).toHaveLength(0);
    expect(html).not.toContain("<img");
  });

  it("shows the label of the token an item was added with, when the reply carries one", () => {
    expect(render(detail({ tokenLabel: "My phone" }))).toContain("Added with <bdi>My phone</bdi>");
  });
});

// A disabled button drops keyboard focus when it becomes disabled. The two
// buttons that show a busy label are marked `aria-disabled` instead and ignore
// presses in their handlers, so focus stays on them while busy and after.
describe("buttons that show a busy label", () => {
  const source = readFileSync(fileURLToPath(new URL("./item-view.tsx", import.meta.url)), "utf8");

  it("are never given the disabled attribute, on any state of the page", () => {
    expect(source).not.toMatch(/\sdisabled[={\s>]/);
    for (const item of [detail({ status: "pending" }), detail({ status: "failed" }), detail({ note: "n".repeat(5000), text: { start: "x".repeat(1200), more: true } }), detail({ kind: "image", url: null, image: { url: null } })]) {
      const html = render(item);
      expect(tagsOf(html).filter((tag) => tag.name === "button").length).toBeGreaterThan(0);
      expect(tagsOf(html).filter((tag) => tag.attributes.has("disabled"))).toEqual([]);
    }
  });

  it("are marked aria-disabled while busy, by the busy state itself, and styled from that mark", () => {
    expect(source).toContain("aria-disabled={checking || undefined}");
    expect(source).toContain('aria-disabled={phase === "loading" || undefined}');
    // "Try again" and "Analyze this" (USE-61).
    expect(source.match(/aria-disabled=\{phase === "starting" \|\| undefined\}/g)).toHaveLength(2);
    expect(source.match(/\$\{BUSY\}/g)).toHaveLength(4);
    // Not busy when first drawn.
    expect(render(detail({ status: "pending" }))).not.toContain("aria-disabled=");
    expect(render(detail({ status: "failed" }))).not.toContain("aria-disabled=");
    expect(render(detail({ status: "ready", skipAi: true }))).not.toContain("aria-disabled=");
  });

  it("ignore a press while busy, and keep Checking… and Starting… on screen long enough to be seen", () => {
    // "Check now", "Try again" and "Analyze this".
    expect(source.match(/if \(busy\.current\) return;/g)).toHaveLength(3);
    expect(source).toContain('if (!load || phase === "loading") return;');
    expect(source).toMatch(/CHECKING_MIN_MS = 600;/);
  });
});

// USE-57: the address the link led to when it was read, chosen by the page
// (threat 187). It is drawn under the saved one, with its own controls, and
// under the same rules.
describe("the address a link led to", () => {
  const SAVED = "https://go.example.net/x7";
  const FINAL = "https://www.example.com/article?id=3";
  const led = (change: Partial<ItemDetail> = {}) => render(detail({ url: SAVED, finalUrl: FINAL, ...change }));
  /** The link block alone. */
  const linkBlock = (html: string) => html.slice(html.indexOf('<h2 class="sr-only">Link</h2>'), html.indexOf("</section>", html.indexOf('<h2 class="sr-only">Link</h2>')));
  /** The text of each address line, in order. */
  const addressLines = (html: string) => [...html.matchAll(/<p dir="ltr"[^>]*><bdi>([^<]*)<\/bdi>/g)].map((match) => match[1]);
  const unescaped = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

  it("keeps the saved address and the main button first, then says where it led, with its own outlined button", () => {
    const html = led();
    const links = anchors(html);
    expect(links.map((link) => link.attributes.get("href"))).toEqual([SAVED, FINAL]);
    for (const link of links) expect(Object.fromEntries(link.attributes)).toMatchObject({ target: "_blank", rel: "noopener noreferrer", referrerPolicy: "no-referrer" });
    expect(links[0].attributes.get("class")).toContain("bg-accent");
    expect(links[1].attributes.get("class")).toContain("border-border-strong");
    expect(links[1].attributes.get("class")).not.toContain("bg-accent");

    // Word for word, and each Open names its host in visible words.
    expect(html).toContain('<h3 class="mt-5 text-label font-medium text-muted">When Tuckaway read this link, it led to:</h3>');
    expect(html).toContain('<p class="mt-2 text-meta text-muted">Opening the link yourself may lead somewhere else.</p>');
    expect(html).toContain('<span aria-hidden="true" class="min-w-0 wrap-anywhere">Open <bdi>go.example.net</bdi></span><span class="sr-only">Open <bdi>go.example.net</bdi>, the link you saved, in a new tab</span>');
    expect(html).toContain('<span aria-hidden="true" class="min-w-0 wrap-anywhere">Open <bdi>www.example.com</bdi></span><span class="sr-only">Open <bdi>www.example.com</bdi>, where it led, in a new tab</span>');
    expect(html).toContain('Copy address<span class="sr-only"> it led to</span>');
    expect(html).toContain(">Copy link</button>");
    expect(html).not.toContain("Open link");

    // In the page's order: the saved part whole, then the part it led to.
    const order = [
      "<bdi>go.example.net</bdi></p>",
      `<bdi>${SAVED}</bdi>`,
      `href="${SAVED}"`,
      ">Copy link<",
      "it led to:</h3>",
      "<bdi>www.example.com</bdi></p>",
      `<bdi>${FINAL}</bdi>`,
      "lead somewhere else.",
      `href="${FINAL}"`,
      ">Copy address<",
    ];
    const at = order.map((part) => html.indexOf(part));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expectOnlyOwnMarkup(html);
  });

  it("never claims the address was checked or is where the link really goes", () => {
    const words = linkBlock(led()).replace(/<[^>]+>/g, " ");
    for (const word of ["real", "really", "actual", "actually", "true", "verified", "checked", "safe", "destination", "final URL", "redirects to", "expanded", "resolved"]) {
      expect(words, word).not.toMatch(new RegExp(`\\b${word}\\b`, "i"));
    }
  });

  it("draws the link block as before when there is no second address", () => {
    const html = render(detail({ url: SAVED, finalUrl: null }));
    expect(anchors(html)).toHaveLength(1);
    expect(html).toContain('Open link<span class="sr-only"> to <bdi>go.example.net</bdi> in a new tab</span>');
    expect(html).not.toContain("<h3");
    expect(html).not.toContain("led to");
    expect(html).not.toContain("Copy address");
    expect(html).not.toContain("somewhere else");
  });

  it.each([
    ["a script address", "javascript:alert(1)"],
    ["a data address", "data:text/html,<script>alert(1)</script>"],
    ["a control character", "https://example.com/\u0001x"],
    ["credentials", "https://user:secret@example.com/inside"],
    ["more than 2,048 characters", `https://example.com/${"a".repeat(3000)}`],
  ])("never makes a link of a final address that cannot be opened: %s", (_what, final) => {
    const html = led({ finalUrl: final });
    // The saved address keeps its own link; the other gets none.
    expect(anchors(html).map((link) => link.attributes.get("href"))).toEqual([SAVED]);
    const block = linkBlock(html);
    expect(block).toContain("When Tuckaway read this link, it led to:");
    expect(block).toContain("This address can&#x27;t be opened from here.");
    expect(block).not.toContain("somewhere else");
    expect(block).toContain("Copy address");
    // Shown as text exactly as stored (collapsed when long), under the saved address.
    expect(unescaped(addressLines(html)[1])).toBe(final.length > 200 ? `${final.slice(0, 200)}…` : final);
    expect(addressLines(html)[0]).toBe(SAVED);
    expectOnlyOwnMarkup(html);
  });

  it.each([
    "https://example.com/‮gnp.exe",
    "https://www.bücher.example/katalog",
    "https://аpple.example/x?y=1&z=2",
    'https://example.com/"><script>alert(1)</script>',
    "HTTPS://EXAMPLE.COM/Path",
  ])("shows on its own address line exactly what its button opens: %s", (final) => {
    const html = led({ finalUrl: final });
    const links = anchors(html);
    expect(links).toHaveLength(2);
    expect(links[0].attributes.get("href")).toBe(SAVED);
    expect(unescaped(addressLines(html)[1])).toBe(unescaped(links[1].attributes.get("href") ?? ""));
    // Each part from its own parse: the saved part is untouched.
    expect(addressLines(html)[0]).toBe(SAVED);
    expect(html).not.toContain("bücher");
    expect(html).not.toContain("аpple");
    expectOnlyOwnMarkup(html);
  });

  it("names a look-alike host in its ASCII form, on the line and on the button", () => {
    const html = led({ finalUrl: "https://аpple.example/" });
    expect(html).toContain("<bdi>xn--pple-43d.example</bdi></p>");
    expect(html).toContain('<span aria-hidden="true" class="min-w-0 wrap-anywhere">Open <bdi>xn--pple-43d.example</bdi></span><span class="sr-only">Open <bdi>xn--pple-43d.example</bdi>, where it led, in a new tab</span>');
  });

  it("collapses a long final address on its own, with a button named for it", () => {
    const final = `https://www.example.com/${"segment-".repeat(250)}end`.slice(0, 2048);
    const html = led({ finalUrl: final });
    expect(addressLines(html)[1]).toBe(`${final.slice(0, 200)}…`);
    expect(html).toContain('Show full address<span class="sr-only"> it led to</span>');
    // The saved address is short: it has no button of its own.
    expect(html).not.toContain("of the link you saved");
    expect(anchors(html)[1].attributes.get("href")).toBe(final);
    const both = led({ url: `${SAVED}/${"s".repeat(300)}`, finalUrl: final });
    expect(both).toContain('Show full address<span class="sr-only"> of the link you saved</span>');
    expect(both).toContain('Show full address<span class="sr-only"> it led to</span>');
  });

  it("keeps the saved address's own state when it cannot be opened and the final one can", () => {
    const html = led({ url: "javascript:alert(1)", title: null });
    expect(anchors(html).map((link) => link.attributes.get("href"))).toEqual([FINAL]);
    expect(html.split("This address can&#x27;t be opened from here.").length - 1).toBe(1);
    expect(addressLines(html)).toEqual(["javascript:alert(1)", FINAL]);
    expect(html).toContain('<span aria-hidden="true" class="min-w-0 wrap-anywhere">Open <bdi>www.example.com</bdi></span><span class="sr-only">Open <bdi>www.example.com</bdi>, where it led, in a new tab</span>');
    expectOnlyOwnMarkup(html);
  });

  it.each([
    ["pending", { status: "pending" as const }],
    ["failed", { status: "failed" as const }],
    ["marked don't analyze", { skipAi: true }],
  ])("still shows where it led when the item is %s, and the saved address too", (_state, change) => {
    const html = led(change);
    expect(html).toContain("When Tuckaway read this link, it led to:");
    expect(addressLines(html)).toEqual([SAVED, FINAL]);
  });

  it("puts nothing of it into any attribute but its own link's href", () => {
    const marker = "zz-hostile-marker";
    const html = led({ finalUrl: `https://${marker}.example/${marker}?${marker}` });
    expect(html).toContain(marker);
    expectNotInAttributes(html, marker);
    expect(anchors(html)[1].attributes.get("href")).toBe(`https://${marker}.example/${marker}?${marker}`);
  });

  it.each(HOSTILE)("shows hostile text in the final address as text: %s", (text) => {
    const html = led({ finalUrl: `https://example.com/${text}` });
    expectOnlyOwnMarkup(html);
    expect(tagsOf(html).filter((tag) => ["script", "iframe", "style", "base", "meta", "object", "embed", "form", "input"].includes(tag.name))).toEqual([]);
    expect(anchors(html)[0].attributes.get("href")).toBe(SAVED);
  });
});

describe("one address everywhere", () => {
  const source = readFileSync(fileURLToPath(new URL("./item-view.tsx", import.meta.url)), "utf8");
  const unescaped = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

  it.each([
    "https://evil.example\\@example.com/",
    "https://B\u00dcCHER.example:8443/a%20b?q=\"x\"",
    "https://\u0430pple.example/x?y=1&z=2",
    'https://example.com/"><script>alert(1)</script>',
    "HTTPS://EXAMPLE.COM",
    "https://example.com/\u202Egnp.exe",
  ])("shows on the address line exactly what the button opens: %s", (address) => {
    const html = render(detail({ url: address }));
    const href = unescaped(anchors(html)[0].attributes.get("href") ?? "");
    const shown = html.match(/<p dir="ltr"[^>]*><bdi>([^<]*)<\/bdi>/)?.[1];
    expect(unescaped(shown ?? "")).toBe(href);
    expectOnlyOwnMarkup(html);
  });

  it("copies what the address line shows, and nothing else is ever written to the clipboard", () => {
    expect(source.match(/clipboard\.writeText\(([^)]*)\)/g)).toEqual(["clipboard.writeText(written)"]);
    expect(source).toContain("<bdi>{full || short === null ? written : short}</bdi>");
    expect(source).toContain("const written = writtenAddress(address);");
  });

  it("shows an address that cannot be opened exactly as saved", () => {
    const address = "https://user:secret@example.com/inside";
    expect(render(detail({ url: address }))).toContain(`<p dir="ltr" class="text-meta text-muted wrap-anywhere "><bdi>${address}</bdi>`);
  });
});

describe("the full-size view", () => {
  const source = readFileSync(fileURLToPath(new URL("./item-view.tsx", import.meta.url)), "utf8");

  it("locks the page behind it with a class, never a style, and puts the page back on close", () => {
    expect(source).toContain("page.classList.add(PAGE_LOCK);");
    expect(source).toContain("page.classList.remove(PAGE_LOCK);");
    expect(source).toContain("window.scrollTo(0, at);");
    expect(source).not.toMatch(/\.style\b|style=/);
  });
});

describe("the floating Save button", () => {
  const save = (shared: SaveState) => renderToStaticMarkup(createElement(SaveProvider, { initial: shared }, createElement(AddControl)));

  it("is not drawn while the page is out of date, and is drawn otherwise", () => {
    expect(save(INITIAL_SAVE_STATE)).toMatch(/<button type="button" class="fixed [^"]*">/);
    expect(save({ ...INITIAL_SAVE_STATE, owner: OWNER, stale: true })).not.toMatch(/<button type="button" class="fixed /);
  });
});

// Threat 53: the server has said that the session belongs to another account
// than the page was drawn for.
describe("the item page after the account changes", () => {
  const stale: SaveState = { ...INITIAL_SAVE_STATE, owner: OWNER, stale: true };

  it("shows the out-of-date notice and nothing of the item", () => {
    const html = render(detail({ title: "alice-title", note: "alice-note", summary: "alice-summary", tags: ["alice-tag"], url: "https://alice-site.example/", image: { url: STORAGE_LINK } }), stale);
    expect(html).toContain("This tab is out of date");
    expect(html).not.toContain("alice");
    expect(anchors(html)).toHaveLength(0);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("signed-token-value");
  });

  it("replaces the could-not-load screen too", () => {
    const html = renderToStaticMarkup(createElement(SaveProvider, { initial: stale }, createElement(ItemLoadError)));
    expect(html).toContain("This tab is out of date");
    expect(html).not.toContain("Couldn&#x27;t load this item");
  });
});

describe("the could-not-load screen of the item page", () => {
  it("offers to try again", () => {
    const html = renderToStaticMarkup(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemLoadError)));
    expect(html).toContain("Couldn&#x27;t load this item");
    expect(html).toContain("Try again");
  });

  // Look A's moment 9 (USE-312): it replaces the loading bars as home's error
  // does, with one 100ms fade around all of it, drawn by the server so it
  // plays before the page's script runs.
  it("is drawn inside the fade that replaces the loading bars, as one block", () => {
    const html = renderToStaticMarkup(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemLoadError)));
    expect(html).toMatch(/^<div class="rows-arrive"><section class="px-6 pt-\[120px\] md:px-0" role="alert"><h1 [^>]*>Couldn&#x27;t load this item<\/h1>[\s\S]*Try again<\/button><\/section><\/div>$/);
    expect(html).not.toContain("data-fade-in");
  });
});

// USE-54: while "Don't analyze new items" is on, "Try again" is paused.
// docs/DESIGN.md "A link whose page can't be read (USE-207)": the status
// block of an item whose reading failed, by kind and value.
describe("an item whose reading failed (USE-207)", () => {
  const drawn = (item: ItemDetail, retryPaused: boolean | null = false) =>
    renderToStaticMarkup(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemScreen, { owner: OWNER, initial: item, retryPaused })));
  const failed = (change: Partial<ItemDetail> = {}) => {
    const kind = change.kind ?? "link";
    return detail({ kind, status: "failed", url: kind === "link" ? "https://example.com/" : null, title: null, note: "kept", image: kind === "image" ? { url: STORAGE_LINK } : null, ...change });
  };
  /** The status block, whole: the failed block's own section, which holds no other. */
  const block = (html: string) => {
    const start = html.indexOf('<section class="mt-5">');
    expect(start).toBeGreaterThan(-1);
    return html.slice(start, html.indexOf("</section>", start) + "</section>".length);
  };
  const ERROR_ICON = 'd="M10 6.5v4"';
  const INFO_ICON = 'd="M10 9.5v4"';
  const PAUSED = "Trying again is paused";
  const STATUS_WORDS = { link: "Page couldn&#x27;t be read", image: "Image couldn&#x27;t be read", note: "Note couldn&#x27;t be read" };

  it.each([
    ["link", "refused", "The link is saved, but the site didn&#x27;t give Tuckaway the page. There is no summary, tags or page text. Trying again won&#x27;t help."],
    ["link", "gone", "The link is saved, but the site says the page doesn&#x27;t exist. There is no summary, tags or page text. Trying again won&#x27;t help."],
    ["link", "unsupported", "The link is saved, but it leads to something Tuckaway can&#x27;t read, such as a PDF. There is no summary, tags or page text. Trying again won&#x27;t help."],
    ["link", "not_allowed", "The link is saved, but for safety Tuckaway doesn&#x27;t open addresses like this one. There is no summary, tags or page text. Trying again won&#x27;t help."],
    ["link", "missing", "The link is saved without an address, so there is nothing to read. There is no summary, tags or page text. Trying again won&#x27;t help."],
    ["image", "unsupported", "The image is saved, but it&#x27;s too large or in a format Tuckaway can&#x27;t read. There is no summary, tags or text from it. Trying again won&#x27;t help."],
    ["image", "missing", "The image&#x27;s file is missing or damaged, so there is nothing to read. There is no summary, tags or text from it. Trying again won&#x27;t help."],
    ["note", "missing", "The note is saved, but it&#x27;s empty, so there is nothing to read. There is no summary or tags. Trying again won&#x27;t help."],
  ] as const)("a %s that failed for good (%s) says why, and offers no Try again and no paused sentence, with the setting off or on", (kind, readFailure, paragraph) => {
    for (const retryPaused of [false, true, null]) {
      const html = drawn(failed({ kind, readFailure }), retryPaused);
      // The status line and the paragraph in one element focusable from script only, then nothing.
      expect(html).toContain(
        `<section class="mt-5"><div tabindex="-1" class="outline-none"><p class="flex items-start gap-1.5 text-label font-medium text-foreground"><span class="flex min-h-[1lh] shrink-0 items-center"><svg`,
      );
      expect(block(html)).toContain(`<span>${STATUS_WORDS[kind]}</span></p><p class="mt-2 text-body-sm text-muted">${paragraph}</p></div></section>`);
      expect(html).not.toMatch(/>Try again<|to read this|Open Settings/);
      expect(html).not.toContain(PAUSED);
      expectOnlyOwnMarkup(html);
    }
  });

  it("a link that couldn't be reached says so, and offers Try again, or the paused sentence while the setting is on", () => {
    const paragraph = "The link is saved, but the page couldn&#x27;t be reached. The site may have been down or busy. There is no summary, tags or page text.";
    const off = drawn(failed({ readFailure: "unreachable" }));
    expect(off).toContain(`${paragraph}</p></div><button type="button"`);
    expect(off).toContain('>Try again<span class="sr-only"> to read this page</span></button>');
    expect(off).not.toContain("won&#x27;t help");
    const on = drawn(failed({ readFailure: "unreachable" }), true);
    expect(on).toContain(`${paragraph}</p></div><div tabindex="-1" class="mt-4 flex items-start gap-2 outline-none">`);
    expect(on).toContain(PAUSED);
    expect(on).not.toContain(">Try again<");
  });

  it.each([null, "refused", "gone", "unsupported", "not_allowed", "missing", "unreachable"] as const)(
    "a failed item marked don't analyze never gets Try again or the paused sentence, whatever its value (%s)",
    (readFailure) => {
      for (const retryPaused of [false, true]) {
        const html = drawn(failed({ skipAi: true, readFailure }), retryPaused);
        expect(html).not.toMatch(/>Try again<|to read this|Open Settings/);
        expect(html).not.toContain(PAUSED);
        expect(html).toContain("Not analyzed. There is no summary");
      }
    },
  );

  it.each(["link", "image", "note"] as const)("never draws a failed %s in danger or with the error icon, for any value", (kind) => {
    for (const readFailure of [null, "refused", "gone", "unsupported", "not_allowed", "missing", "unreachable"] as const) {
      const html = block(drawn(failed({ kind, readFailure })));
      expect(html).toContain(INFO_ICON);
      expect(html).not.toContain(ERROR_ICON);
      expect(html).not.toContain("text-danger");
      // The thing first, never "Couldn't", which starts the app's error messages.
      expect(html).not.toMatch(/Couldn&#x27;t|refused|blocked/);
    }
  });

  it("shows no number from the address in the status block of a link saved as https://403.example/404", () => {
    for (const readFailure of [null, "refused", "gone", "not_allowed", "unreachable"] as const) {
      const html = block(drawn(failed({ url: "https://403.example/404", readFailure })));
      const words = html.replace(/<[^>]+>/g, " ");
      expect(words).not.toMatch(/403|404/);
    }
  });

  it("takes a value it does not know as none, from a reply the page checks", () => {
    // `toDetail` reads it leniently; here the page is given what it would make of it.
    const html = drawn(failed({ readFailure: null }));
    expect(html).toContain('>Try again<span class="sr-only"> to read this page</span></button>');
  });

  it("restyles the answers to a press about the item itself: calm, never red; a failed press stays red", () => {
    const source = readFileSync(fileURLToPath(new URL("./item-view.tsx", import.meta.url)), "utf8");
    expect(source).toContain(
      '<p className="flex items-start gap-2 text-body-sm text-muted">\n            <BesideLine>\n              <InfoIcon />\n            </BesideLine>\n            <span>{CANNOT_RETRY}</span>',
    );
    expect(source).toContain(
      '<p className="flex items-start gap-2 text-label text-foreground">\n                <BesideLine>\n                  <PauseCircleIcon className="text-pending" />\n                </BesideLine>\n                <span>This has been tried as often as allowed for now. Try again in 24 hours.</span>',
    );
    expect(source).not.toContain("<ErrorLine>{CANNOT_RETRY}</ErrorLine>");
    expect(source).not.toContain("<ErrorLine>This has been tried as often as allowed for now.");
    expect(source).toContain('{phase === "failed" ? <ErrorLine>Couldn&apos;t start. Check your connection and try again.</ErrorLine> : null}');
  });

  it("moves focus to the status line and paragraph when there is no Try again, and says nothing", () => {
    for (const kind of ["link", "image", "note"] as const) {
      for (const readFailure of ["refused", "gone", "unsupported", "not_allowed", "missing"] as const) {
        expect(afterFailedFound({ kind, skipAi: false, readFailure })).toEqual({ say: null, focus: "status" });
      }
      // Marked "don't analyze": this replaces the move to the title (USE-33), so the reason is heard.
      expect(afterFailedFound({ kind, skipAi: true, readFailure: null })).toEqual({ say: null, focus: "status" });
      for (const readFailure of [null, "unreachable"] as const) {
        expect(afterFailedFound({ kind, skipAi: false, readFailure })).toEqual({ say: STATUS_WORDS[kind].replace("&#x27;", "'"), focus: "retry" });
      }
    }
    const source = readFileSync(fileURLToPath(new URL("./item-view.tsx", import.meta.url)), "utf8");
    expect(source).toContain('const status = useTakeFocus<HTMLDivElement>(focus?.target === "status" ? focus : null);');
    expect(source).toContain('focus={focusTo?.target === "retry" || focusTo?.target === "status" ? focusTo : null}');
  });

  it("never names a value or a code in what it says", () => {
    for (const kind of ["link", "image", "note"] as const) {
      for (const readFailure of [null, "refused", "gone", "unsupported", "not_allowed", "missing", "unreachable"] as const) {
        const said = afterFailedFound({ kind, skipAi: false, readFailure }).say ?? "";
        expect(said).not.toMatch(/refused|gone|unsupported|not_allowed|missing|unreachable|http|\d/);
      }
    }
  });
});

describe("Try again while \"Don't analyze new items\" is on", () => {
  const source = readFileSync(fileURLToPath(new URL("./item-view.tsx", import.meta.url)), "utf8");
  const PAUSED = "Trying again is paused while “Don&#x27;t analyze new items” is on: it would send this item to an AI provider.";
  const drawn = (item: ItemDetail, retryPaused: boolean | null) =>
    renderToStaticMarkup(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemScreen, { owner: OWNER, initial: item, retryPaused })));

  it.each(["link", "image", "note"] as const)("replaces a failed %s's button with why, and a link to Settings, in the same place", (kind) => {
    const html = drawn(detail({ kind, status: "failed", url: kind === "link" ? "https://example.com/" : null, image: kind === "image" ? { url: STORAGE_LINK } : null }), true);
    // No button at all, greyed out or otherwise.
    expect(html).not.toContain(">Try again<");
    expect(html).toMatch(
      /be read\. There is no summary[^<]*<\/p><\/div><div tabindex="-1" class="mt-4 flex items-start gap-2 outline-none"><span class="flex min-h-\[1lh\] shrink-0 items-center text-body-sm"><svg[^>]*class="[^"]*text-muted[^"]*"[^>]*>[\s\S]*?<\/svg><\/span><div><p class="text-body-sm text-muted">Trying again is paused/,
    );
    // The sentence and the link share one column after the icon, so the link lines up with the text at any size.
    expect(html).toContain(`<div><p class="text-body-sm text-muted">${PAUSED}</p><a href="/settings"`);
    expect(html).toMatch(/<a href="\/settings" class="mt-1 underline underline-offset-2 inline-flex items-center -mx-2 min-h-12 min-w-12 [^"]*text-accent[^"]*">Open Settings<\/a>/);
    // "Not started." only after a press.
    expect(html).not.toContain("Not started.");
    expectOnlyOwnMarkup(html);
  });

  it.each([false, null])("draws Try again as before when the setting is %s (off, or could not be read)", (retryPaused) => {
    const html = drawn(detail({ status: "failed" }), retryPaused);
    expect(html).toContain('>Try again<span class="sr-only"> to read this page</span></button>');
    expect(html).not.toContain("paused");
    expect(html).not.toContain("Open Settings");
  });

  it("changes nothing for a failed item that is itself marked don't analyze, nor for a ready or waiting one", () => {
    for (const item of [detail({ status: "failed", skipAi: true }), detail({ status: "ready" }), detail({ status: "pending" })]) {
      const html = drawn(item, true);
      expect(html).not.toContain("paused");
      expect(html).not.toContain("Open Settings");
    }
  });

  it("after a press answered setting_on: Not started., in place of the button, with focus moved to it and nothing in the alert", () => {
    expect(source).toContain('if (result === "not_retryable" || result === "retry_limit" || result === "setting_on") setPhase(result);');
    expect(source).toContain('paused || phase === "setting_on" ? (');
    expect(source).toContain('<Paused ref={pausedBlock} sentence={RETRY_PAUSED} refused={phase === "setting_on"} />');
    expect(source).toContain("{refused ? `Not started. ${sentence}` : sentence}");
    expect(source).toContain('if (phase === "setting_on") pausedBlock.current?.focus();');
    // Check now finding the item failed moves focus to where Try again would be: the paused sentence.
    expect(source).toContain("const pausedBlock = useTakeFocus<HTMLDivElement>(buttonFocus);");
    expect(source).toContain('const buttonFocus = focus?.target === "retry" ? focus : null;');
  });

  it("Check now that finds the item stopped by the setting says Not analyzed, not Ready", () => {
    expect(source).toContain('if (pressed && result.status === "ready") say(result.skipAi ? "Not analyzed" : "Ready");');
  });

  it("never promises that turning the setting off would make the read work", () => {
    expect(drawn(detail({ status: "failed" }), true).replace(/<[^>]+>/g, " ")).not.toMatch(/\boff\b/i);
  });
});

// USE-61: "Analyze this" on a ready item marked "don't analyze".
describe("Analyze this", () => {
  const source = readFileSync(fileURLToPath(new URL("./item-view.tsx", import.meta.url)), "utf8");
  const drawn = (item: ItemDetail, retryPaused: boolean | null = false) =>
    renderToStaticMarkup(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemScreen, { owner: OWNER, initial: item, retryPaused })));
  const notAnalyzed = (kind: ItemDetail["kind"], change: Partial<ItemDetail> = {}) =>
    detail({ kind, status: "ready", skipAi: true, url: kind === "link" ? "https://example.com/" : null, title: null, note: "kept", image: kind === "image" ? { url: STORAGE_LINK } : null, ...change });
  const SENDS = {
    link: "Analyzing sends the page&#x27;s address and text to an AI provider to write a summary and tags.",
    image: "Analyzing sends the image to an AI provider to write a summary and tags and to read any text in it.",
    note: "Analyzing sends the note to an AI provider to write a summary and tags.",
  };
  const PAUSED = "Analyzing is paused while “Don&#x27;t analyze new items” is on: it would send this item to an AI provider.";

  it.each([
    ["link", "page", false],
    ["image", "image", false],
    ["note", "note", null],
  ] as const)("on a ready %s, under the not-analyzed paragraph: what it sends, then the button named Analyze this %s (setting %s)", (kind, word, retryPaused) => {
    const html = drawn(notAnalyzed(kind), retryPaused);
    // The paragraph, the sending line 8px under it, the outlined button 16px under that, then the alert region.
    expect(html).toMatch(
      new RegExp(
        `<section class="mt-5 border-t border-border pt-5"><p class="text-body-sm text-muted">Not analyzed\\. [^<]*</p><p class="mt-2 text-meta text-muted">${SENDS[kind]}</p><button type="button" class="min-h-\\[3\\.25rem\\] [^"]*border-border-strong[^"]*text-accent[^"]* mt-4 w-auto! [^"]*">Analyze this<span class="sr-only"> ${word}</span></button><div role="alert" class="mt-2 empty:hidden"></div></section>`,
      ),
    );
    expect(html.match(/>Analyze this</g)).toHaveLength(1);
    // No confirmation, nothing about the daily AI limit, and "Not started." only after a press.
    expect(html).not.toMatch(/Not started|limit|Open Settings|paused/);
    expectOnlyOwnMarkup(html);
  });

  it("comes after everything else the item shows and before Delete item, so it is reached in that order", () => {
    const html = drawn(notAnalyzed("note", { tags: ["own"] }));
    const at = (text: string) => html.indexOf(text);
    expect(at("<bdi>own</bdi>")).toBeLessThan(at("Not analyzed. There is"));
    expect(at("Not analyzed. There is")).toBeLessThan(at(">Analyze this<"));
    expect(at(">Analyze this<")).toBeLessThan(at("Delete item"));
  });

  it.each(["link", "image", "note"] as const)("while the setting is on, a %s gets the paused sentence and Open Settings in place of both the sending line and the button", (kind) => {
    const html = drawn(notAnalyzed(kind), true);
    expect(html).not.toContain(">Analyze this<");
    expect(html).not.toContain("Analyzing sends");
    expect(html).toMatch(
      new RegExp(
        `<p class="text-body-sm text-muted">Not analyzed\\. [^<]*</p><div tabindex="-1" class="mt-4 flex items-start gap-2 outline-none"><span class="flex min-h-\\[1lh\\] shrink-0 items-center text-body-sm"><svg[^>]*class="[^"]*text-muted[^"]*"[^>]*>[\\s\\S]*?</svg></span><div><p class="text-body-sm text-muted">${PAUSED}</p><a href="/settings" class="mt-1 underline underline-offset-2 [^"]*">Open Settings</a></div></div></section>`,
      ),
    );
    expect(html).not.toContain("Not started.");
    // It never promises what turning the setting off would do.
    expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(/\boff\b/i);
    expectOnlyOwnMarkup(html);
  });

  it("is not offered on a pending item, a failed one (marked don't analyze or not), or one already analyzed, with the setting on or off", () => {
    for (const retryPaused of [false, true, null]) {
      for (const item of [detail({ status: "pending" }), detail({ status: "failed" }), detail({ status: "failed", skipAi: true }), detail({ status: "ready" }), detail({ status: "pending", skipAi: true })]) {
        const html = drawn(item, retryPaused);
        expect(html).not.toMatch(/Analyze this|Analyzing/);
      }
    }
  });

  it("keeps Not analyzed in the metadata line and the paragraph as they were while the item is not analyzed", () => {
    const html = drawn(notAnalyzed("link"));
    expect(html).toContain("Not analyzed</span>");
    expect(html).toContain("Not analyzed. There is no summary, tags or page text, and search finds this only by its link and your note.");
  });

  // USE-261: the paragraph names the title because the page shows it and search finds the link by it.
  it("says search finds a link by its title too, only while the page shows the title its sharing app sent", () => {
    const html = drawn(notAnalyzed("link", { sharedTitle: "A shared page" }));
    expect(html.match(/<h1[^]*?<\/h1>/)![0]).toContain("A shared page");
    expect(html).toContain("Not analyzed. There is no summary, tags or page text, and search finds this only by its title, its link and your note.");
    // The owner's title takes its place, and the paragraph its own words for that.
    const own = drawn(notAnalyzed("link", { title: "Mine", titleChanged: true }));
    expect(own).toContain("search finds this only by its link, your note and your title.");
  });

  it("says every refusal in fixed words that start Not started., and Couldn't start only after no answer", () => {
    expect(source).toContain("<ErrorLine>Not started. An earlier read of this item is still finishing. Try again in a few minutes.</ErrorLine>");
    expect(source).toContain("<ErrorLine>Not started. Items can be sent for reading only so often, and the limit has been reached for now. Try again in 24 hours.</ErrorLine>");
    expect(source).toContain('const ANALYZE_PAUSED = "Analyzing is paused while “Don\'t analyze new items” is on: it would send this item to an AI provider.";');
    expect(source).toContain('<Paused ref={pausedBlock} sentence={ANALYZE_PAUSED} refused={phase === "setting_on"} />');
    expect(source).toContain('if (phase === "setting_on") pausedBlock.current?.focus();');
  });

  it("names the button with its visible words first, the kind as hidden text inside it, never an aria-label", () => {
    expect(source).toContain('Analyze this<span className="sr-only">{ANALYZE_NAME[item.kind]}</span>');
    expect(source).toContain('const ANALYZE_NAME: Record<ItemDetail["kind"], string> = { link: " page", image: " image", note: " note" };');
  });

  it.each([
    [{ status: "pending", skipAi: false, readFailure: null }, "check", "Reading this"],
    [{ status: "ready", skipAi: false, readFailure: null }, "title", "Ready"],
    [{ status: "failed", skipAi: false, readFailure: null }, "retry", "couldn't be read"],
    [{ status: "failed", skipAi: false, readFailure: "unreachable" }, "retry", "couldn't be read"],
    // No Try again (USE-207): nothing is said, and focus goes to the status line and paragraph.
    [{ status: "failed", skipAi: false, readFailure: "refused" }, "status", null],
    // A failed item marked "don't analyze" has neither Try again nor the
    // paused sentence. Since USE-207 the status, in place of the title, so the reason is heard.
    [{ status: "failed", skipAi: true, readFailure: null }, "status", null],
    // Still not analyzed: the button stays, and focus with it.
    [{ status: "ready", skipAi: true, readFailure: null }, null, "Not analyzed"],
  ] as const)("after a read finds %j, moves focus to %s and says the status's words", (found, focus, words) => {
    for (const kind of ["link", "image", "note"] as const) {
      const next = afterAnalyzeFound({ kind, ...found });
      expect(next.focus).toBe(focus);
      if (words === null) expect(next.say).toBeNull();
      else expect(next.say).toContain(words);
    }
  });
});

// USE-100: a waiting item while reading is paused for everyone
// (docs/DESIGN.md, "Limits", section 5).
describe("a waiting item while the whole app's ceiling holds reading back", () => {
  const RESUMES = "2026-12-07T00:00:00.000Z";
  const app = { spentUsd: 0.02, ceilingUsd: 0.1, paused: "app" as const, resumesAt: RESUMES };
  const drawn = (budget: Parameters<typeof ItemScreen>[0]["budget"], status: ItemDetail["status"] = "pending") =>
    renderToStaticMarkup(
      createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemScreen, { owner: OWNER, initial: detail({ status }), budget, serverNow: Date.parse("2026-12-06T15:30:00Z") })),
    );

  it("says so in place of the paragraph, keeps \"Check now\", and stills the clock", () => {
    const html = drawn(app);
    expect(html).toContain("Reading is paused for everyone</p>");
    expect(html).toContain(
      "Everyone using this Tuckaway shares one daily AI limit, and it has been reached. The pause can end sooner if that limit is raised. This item is read after that, with nothing for you to do.",
    );
    expect(html).not.toContain("The summary and tags will show here");
    expect(html.indexOf("Reading is paused for everyone")).toBeLessThan(html.indexOf("Check now"));
    expect(html).not.toContain("animate-spin");
    expect(html).not.toMatch(/\$0/);
  });

  // Since USE-172's PR (b) the person's own pause, the AI credit run out and
  // reading turned off are shown here too, in the item page's words that the
  // owner approved on 26 December 2026. Before, only the whole app's was.
  it.each([
    ["the person's own daily limit", { spentUsd: 0.1, ceilingUsd: 0.1, paused: "user" as const, resumesAt: RESUMES }, "Reading is paused</p>", "Today&#x27;s AI use: $0.10 of your $0.10 daily limit. The pause can end sooner if this Tuckaway&#x27;s limit is raised. This item is read after that, with nothing for you to do."],
    ["the AI credit run out", { ...app, paused: "credit" as const, resumesAt: null }, "Reading is paused: this Tuckaway&#x27;s AI credit has run out.</p>", "What you save is kept and read once credit is added."],
    ["reading turned off", { spentUsd: 0, ceilingUsd: 0, paused: "off" as const, resumesAt: null }, "Reading is turned off</p>", "This Tuckaway&#x27;s daily AI limit is $0, so new items aren&#x27;t described. They&#x27;re kept, and you can find them by their link and your note."],
  ])("says so for %s in place of the paragraph, keeps \"Check now\", and stills the clock", (_what, budget, line1, line2) => {
    const html = drawn(budget);
    expect(html).toContain(line1);
    expect(html).toContain(line2);
    expect(html).not.toContain("The summary and tags will show here");
    expect(html.indexOf(line1)).toBeLessThan(html.indexOf("Check now"));
    expect(html).not.toContain("animate-spin");
  });

  it("keeps the paragraph and the turning clock with no status, and while only imported images are paused", () => {
    for (const budget of [null, { ...app, paused: "imports" as const }, { ...app, paused: "app_imports" as const }]) {
      const html = drawn(budget);
      expect(html).not.toMatch(/Reading (imported images )?is paused/);
      expect(html).toContain("The summary and tags will show here when it&#x27;s done. You can close this screen.");
      expect(html).toContain("animate-spin");
    }
  });

  it("is not shown for an item that is not waiting", () => {
    expect(drawn(app, "ready")).not.toContain("Reading is paused for everyone");
  });

  // Design review of PR #116: no paid call holds back an item saved "don't analyze".
  it("is not shown for a waiting item saved \"don't analyze\"", () => {
    const html = renderToStaticMarkup(
      createElement(
        SaveProvider,
        { initial: INITIAL_SAVE_STATE },
        createElement(ItemScreen, { owner: OWNER, initial: detail({ status: "pending", skipAi: true }), budget: app, serverNow: Date.parse("2026-12-06T15:30:00Z") }),
      ),
    );
    expect(html).not.toContain("Reading is paused for everyone");
  });
});

// docs/DESIGN.md, "This item can't be read (USE-136)".
describe("an item whose saved content can't be read", () => {
  const unreadable = (change: Partial<ItemDetail> = {}) =>
    detail({ unreadable: true, title: null, url: null, finalUrl: null, note: null, summary: null, tags: [], text: null, tokenLabel: null, image: null, ...change });
  const ABSENT = [
    "Edit title and tags",
    "Try again",
    "Analyze this",
    "Check now",
    "Open link",
    "Copy link",
    "Show all",
    "View full size",
    "Not analyzed",
    "Added with",
    "You edited",
    "Your note",
    "Summary",
    "Reading this",
    "Couldn",
  ];

  // The design's words, exact, by kind (docs/DESIGN.md, "This item can't be read (USE-136)", section 2).
  const PARAGRAPH = {
    link: "The link and any note, title, summary, tags and page text can&#x27;t be shown. You can still delete it.",
    image: "The image and any note, title, summary, tags and text read from it can&#x27;t be shown. You can still delete it.",
    note: "The note and any title, summary and tags can&#x27;t be shown. You can still delete it.",
  } as const;

  it.each([
    ["link", "Link"],
    ["image", "Image"],
    ["note", "Note"],
  ] as const)("draws a %s as the fixed words, its kind and when it was saved, its kind's paragraph, and Delete", (kind, word) => {
    const html = render(unreadable({ kind }));
    // Focusable from script only, with no outline, for a reply that turns the open item into this state.
    expect(html).toContain(`<h1 tabindex="-1" class="font-serif text-heading font-medium outline-none"><span class="sr-only">${word}: </span>This item can&#x27;t be shown</h1>`);
    expect(html).toContain(`</svg></span>${word}</span>`);
    expect(html).toContain('<time dateTime="2026-11-12T14:05:09.000000Z">12 Nov 2026 at 14:05</time>');
    // 20px below the metadata, where a status block would be, then the hairline and Delete.
    expect(html).toContain(`</header><p class="mt-5 text-body-sm text-muted">${PARAGRAPH[kind]}</p><section class="mt-5 border-t border-border pt-5">`);
    for (const other of Object.values(PARAGRAPH)) if (other !== PARAGRAPH[kind]) expect(html).not.toContain(other);
    expect(html).toContain("Delete item");
    for (const words of ABSENT) expect(html, words).not.toContain(words);
    expect(anchors(html)).toEqual([]);
    expect(tagsOf(html).some((tag) => tag.name === "img")).toBe(false);
  });

  it.each(["pending", "ready", "failed"] as const)("shows no status words for a %s item, and nothing a reply carried of its content", (status) => {
    const marker = "made-up-saved-text";
    const html = render(
      unreadable({
        status,
        skipAi: true,
        title: marker,
        titleChanged: true,
        tagsChanged: true,
        url: `https://${marker}.example/`,
        finalUrl: `https://${marker}.example/next`,
        note: marker,
        summary: marker,
        tags: [marker],
        text: { start: marker, more: true },
        tokenLabel: marker,
        image: { url: STORAGE_LINK },
      }),
    );
    expect(html).not.toContain(marker);
    expect(html).not.toContain(STORAGE_LINK);
    for (const words of ABSENT) expect(html, words).not.toContain(words);
    expectOnlyOwnMarkup(html);
  });

  it.each(HOSTILE)("draws no markup from a reply, even this: %s", (text) => {
    const html = render({ ...hostileEverywhere(text), unreadable: true });
    expectOnlyOwnMarkup(html);
    expectNotInAttributes(html, text);
  });
});

// docs/DESIGN.md, "Image allowance (USE-166)": the server's render leaves out
// the clause holding the time, which the browser adds in its own time zone.
describe("an image while the image allowance is reached, as the server draws it", () => {
  const reached = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2027-01-24T00:00:00.000Z", reached: true };
  const drawn = (item: ItemDetail) =>
    renderToStaticMarkup(
      createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemScreen, { owner: OWNER, initial: item, dataBudget: reached, serverNow: Date.parse("2026-12-20T10:00:00Z") })),
    );

  it("says reading images is paused, with no time, in place of the paragraph, and stills the clock", () => {
    const html = drawn(detail({ kind: "image", status: "pending", note: null, image: null }));
    expect(html).toContain("Reading images is paused</p>");
    expect(html).toContain(
      "Each account has an image allowance of 300\u00a0MB a month for loading and reading images, and yours is reached. This image is kept and read after that, with nothing for you to do.",
    );
    expect(html).not.toContain("The summary and tags will show here");
    expect(html).not.toContain("animate-spin");
    expect(html).not.toMatch(/until|2027|January/);
  });

  it("stops the lines before Try again and Analyze this after \"is reached.\"", () => {
    const failed = drawn(detail({ kind: "image", status: "failed", note: null, image: null }));
    expect(failed).toContain("<span>Your image allowance for this month is reached.</span>");
    expect(failed).not.toContain("If you try again now");
    const notAnalyzed = drawn(detail({ kind: "image", status: "ready", skipAi: true, note: null, image: null }));
    expect(notAnalyzed).toContain("<span>Your image allowance for this month is reached.</span>");
    expect(notAnalyzed).not.toContain("If you analyze it now");
  });

  it("never uses the error colour for it: the pause circle in `pending`", () => {
    const html = drawn(detail({ kind: "image", status: "pending", note: null, image: null }));
    // The status block alone: Delete, further down, keeps its own colour.
    const block = html.slice(html.indexOf('<section class="mt-5">'), html.indexOf("Check now"));
    expect(block).toContain("Reading images is paused");
    expect(block).not.toContain("text-danger");
    expect(block).toContain("text-pending");
  });
});
