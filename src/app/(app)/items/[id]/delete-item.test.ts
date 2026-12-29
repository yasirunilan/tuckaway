import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ItemDetail } from "@/lib/items/detail";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";

import { SaveProvider } from "../../save-provider";
import { DELETE_BACKUPS_SENTENCE, DELETE_PARAGRAPH, DELETE_PENDING_LINE, DELETE_PROVIDER_LINE, DeleteItem, deleteParagraph } from "./delete-item";
import { ItemScreen } from "./item-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, back() {}, replace() {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

// "Delete item" and its confirmation (USE-45), rendered to a string the way
// the server renders them. Saved text must reach the sheet as a text node
// only: never markup, never an attribute, never the dialog's description.

const OWNER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";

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
    url: "https://www.example.com/page",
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

const noop = () => {};

function sheet(item: ItemDetail, initial: Parameters<typeof DeleteItem>[0]["initial"] = { open: true }): string {
  return renderToStaticMarkup(createElement(DeleteItem, { item, owner: OWNER, onDeleted: noop, onAccountChanged: noop, initial }));
}

const page = (item: ItemDetail) => renderToStaticMarkup(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemScreen, { owner: OWNER, initial: item })));

const visibleText = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");

type Tag = { name: string; attributes: Map<string, string> };
const tagsOf = (html: string): Tag[] =>
  [...html.matchAll(/<([^\s>/!]+)((?:\s+[^\s="/>]+(?:="[^"]*")?)*)\s*\/?>/g)].map(([, name, rest]) => ({
    name,
    attributes: new Map([...rest.matchAll(/([^\s="/]+)(?:="([^"]*)")?/g)].map(([, attribute, value]) => [attribute, value ?? ""])),
  }));

const OWN_TAGS = new Set(["section", "button", "svg", "path", "circle", "rect", "dialog", "div", "h2", "p", "bdi", "span", "a"]);

describe("Delete item, on the item page", () => {
  it.each([
    ["ready", detail()],
    ["pending", detail({ status: "pending" })],
    ["failed", detail({ status: "failed" })],
    ["not analyzed", detail({ skipAi: true })],
    ["an image whose picture could not be shown", detail({ kind: "image", url: null, image: { url: null } })],
    ["a note", detail({ kind: "note", url: null, note: "n" })],
  ])("is the last control on the page when the item is %s", (_name, item) => {
    const html = page(item);
    expect(html.match(/Delete item/g)).toHaveLength(1);
    // Nothing focusable comes after it: the sheet is closed, and empty.
    const after = html.slice(html.indexOf("Delete item"));
    expect(after).not.toMatch(/<button|<a /);
    expect(html.indexOf("Delete item")).toBeGreaterThan(html.lastIndexOf("</h1>"));
  });

  it("is an outlined danger button with a trash icon and its own words as its name", () => {
    const html = sheet(detail(), { open: false });
    expect(html).toMatch(/<button type="button" class="inline-flex min-h-\[3\.25rem\][^"]*text-danger[^"]*"><svg[^>]*aria-hidden="true"[^>]*>.*<\/svg>Delete item<\/button>/);
  });

  it("draws nothing of the sheet until it is opened", () => {
    const html = sheet(detail(), { open: false });
    expect(html).toContain("<dialog");
    expect(html).not.toContain("Delete this item?");
  });
});

describe("the confirmation", () => {
  it.each(["link", "image", "note"] as const)("says what goes for a %s, and that it can't be undone", (kind) => {
    const html = sheet(detail({ kind }));
    expect(visibleText(html)).toContain("Delete this item?");
    expect(visibleText(html)).toContain(DELETE_PARAGRAPH[kind]);
    expect(DELETE_PARAGRAPH[kind]).toContain("This can't be undone.");
  });

  // USE-47: only while the deployment keeps backups, the owner's decision of 6 December 2026.
  it.each(["link", "image", "note"] as const)("says copies in backups go within 35 days for a %s, only while backups are kept", (kind) => {
    expect(DELETE_BACKUPS_SENTENCE).toBe("Copies in backups are deleted within 35 days.");
    expect(deleteParagraph(kind, false)).toBe(DELETE_PARAGRAPH[kind]);
    expect(deleteParagraph(kind, true)).toBe(DELETE_PARAGRAPH[kind].replace("This can't be undone.", "Copies in backups are deleted within 35 days. This can't be undone."));
    const kept = renderToStaticMarkup(createElement(DeleteItem, { item: detail({ kind }), owner: OWNER, onDeleted: noop, onAccountChanged: noop, backups: true, initial: { open: true } }));
    expect(visibleText(kept)).toContain(deleteParagraph(kind, true));
    expect(visibleText(sheet(detail({ kind })))).not.toContain(DELETE_BACKUPS_SENTENCE);
  });

  it("is an alert dialog named by its heading and described by its paragraph and lines, never by the title", () => {
    const html = sheet(detail({ status: "pending" }));
    const dialog = tagsOf(html).find((tag) => tag.name === "dialog")!;
    expect(dialog.attributes.get("role")).toBe("alertdialog");
    const heading = tagsOf(html).find((tag) => tag.name === "h2")!;
    expect(dialog.attributes.get("aria-labelledby")).toBe(heading.attributes.get("id"));
    const described = dialog.attributes.get("aria-describedby")!.split(" ");
    expect(described).toHaveLength(3);
    const byId = new Map(tagsOf(html).map((tag) => [tag.attributes.get("id"), tag]));
    for (const id of described) expect(byId.has(id)).toBe(true);
    // The title's paragraph has no id, so nothing can point at it.
    expect(html).toMatch(/<p class="mt-3 line-clamp-2[^"]*"><bdi>A title<\/bdi><\/p>/);
  });

  it("shows the pending line only while the item is being read", () => {
    expect(visibleText(sheet(detail({ status: "pending" })))).toContain(DELETE_PENDING_LINE);
    for (const status of ["ready", "failed"] as const) expect(visibleText(sheet(detail({ status })))).not.toContain(DELETE_PENDING_LINE);
  });

  it("shows the provider line only for an item not marked don't analyze", () => {
    expect(visibleText(sheet(detail()))).toContain(DELETE_PROVIDER_LINE);
    const quiet = sheet(detail({ skipAi: true }));
    expect(visibleText(quiet)).not.toContain(DELETE_PROVIDER_LINE);
    expect(tagsOf(quiet).find((tag) => tag.name === "dialog")!.attributes.get("aria-describedby")!.split(" ")).toHaveLength(1);
  });

  it("names the item as the page does when it has no title", () => {
    expect(sheet(detail({ title: null }))).toContain("<bdi>www.example.com</bdi>");
    expect(sheet(detail({ kind: "note", title: null, url: null }))).toContain("<bdi>Note</bdi>");
    expect(sheet(detail({ kind: "image", title: null, url: null }))).toContain("<bdi>Image</bdi>");
  });

  it("has Delete, then Cancel, and a close button named Close", () => {
    const html = sheet(detail());
    const text = visibleText(html);
    expect(text.indexOf("Delete")).toBeLessThan(text.indexOf("Cancel"));
    expect(html).toContain('aria-label="Close"');
    expect(tagsOf(html).some((tag) => tag.attributes.has("aria-disabled"))).toBe(false);
  });

  it("while deleting: Deleting…, and every button marked busy but still focusable", () => {
    const html = sheet(detail(), { open: true, busy: true });
    expect(visibleText(html)).toContain("Deleting…");
    const buttons = tagsOf(html).filter((tag) => tag.name === "button");
    // "Delete item" behind the sheet, the close button, the danger button and Cancel.
    expect(buttons).toHaveLength(4);
    for (const button of buttons.slice(1)) expect(button.attributes.get("aria-disabled")).toBe("true");
    for (const button of buttons) expect(button.attributes.has("disabled")).toBe(false);
  });

  it.each([
    ["failed", "Couldn't delete this item. It is still saved. Check your connection and try again."],
    ["server_error", "Couldn't delete this item. It is still saved. Something went wrong on our side. Try again."],
    ["signed_out", "You've been signed out, so this item wasn't deleted. Sign in again to continue."],
  ] as const)("says %s in the alert region, and that the item is still there", (problem, words) => {
    const html = sheet(detail(), { open: true, problem });
    expect(html).toMatch(/<div role="alert"[^>]*>.*<\/div>/s);
    expect(visibleText(html)).toContain(words);
    expect(visibleText(html)).toContain("Delete");
    expect(visibleText(html)).not.toContain("Deleting…");
    if (problem === "signed_out") expect(html).toContain('href="/sign-in"');
  });

  const HOSTILE = [
    '<script>alert("x")</script>',
    '"><img src=x onerror=alert(1)>',
    "' onmouseover='alert(1)",
    "photo‮gnp.exe",
    "</dialog><button>Delete</button>",
    "a".repeat(5000),
  ];

  it.each(HOSTILE)("draws a hostile title as text only: %s", (title) => {
    const html = sheet(detail({ title }));
    for (const tag of tagsOf(html)) {
      expect(OWN_TAGS.has(tag.name), `tag <${tag.name}>`).toBe(true);
      for (const [name, value] of tag.attributes) {
        if (name === "href") continue;
        expect(value.includes(title.slice(0, 20)) && title.length > 3, `${name} on <${tag.name}>`).toBe(false);
      }
    }
    expect(html.replace(/<\/?[^\s>/]+[^>]*>/g, "")).not.toContain("<");
    expect(html.match(/<button/g)).toHaveLength(4);
  });
});
