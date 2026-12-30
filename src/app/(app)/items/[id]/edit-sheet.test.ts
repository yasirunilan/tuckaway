import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { openSheet, saveFailed, startSave, typeAdd, typeTitle, type EditSheet } from "@/lib/items/correct-state";
import type { ItemDetail } from "@/lib/items/detail";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";

import { classesOf, sideInset, TEXT_FIELD_INSET } from "../../../../../tests/side-inset";

import { SaveProvider } from "../../save-provider";
import { EditTitleAndTags } from "./edit-sheet";
import { ItemScreen } from "./item-view";

// "Edit title and tags" and its sheet (USE-50), rendered as the server
// renders them. Saved titles and tags must reach the page as text nodes only:
// never markup, never an attribute, never a name or a live region. The title
// field's text is the one place a saved title is a form value.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, back() {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const c = (...points: number[]) => String.fromCodePoint(...points);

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
const control = (item: ItemDetail, initial?: EditSheet) =>
  renderToStaticMarkup(createElement(EditTitleAndTags, { item, owner: OWNER, onSaved: noop, onItem: noop, onAccountChanged: noop, onGone: noop, initial }));
const page = (item: ItemDetail) => renderToStaticMarkup(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemScreen, { owner: OWNER, initial: item })));
const visibleText = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

type Tag = { name: string; attributes: Map<string, string> };
const tagsOf = (html: string): Tag[] =>
  [...html.matchAll(/<([^\s>/!]+)((?:\s+[^\s="/>]+(?:="[^"]*")?)*)\s*\/?>/g)].map(([, name, rest]) => ({
    name,
    attributes: new Map([...rest.matchAll(/([^\s="/]+)(?:="([^"]*)")?/g)].map(([, attribute, value]) => [attribute, value ?? ""])),
  }));

const OWN_TAGS = new Set(["button", "svg", "path", "rect", "circle", "dialog", "div", "h2", "p", "span", "bdi", "label", "textarea", "fieldset", "legend", "ul", "li", "input", "a"]);
const MARKER = "MARKER";
const HOSTILE = [`<script>alert("${MARKER}")</script>`, `"><img src=x onerror=alert(1) ${MARKER}>`, `${MARKER}${c(0x202e)}gnp.exe`, `${c(0xdc1, 0xdca, 0x200d, 0xdbb, 0xdd3)} ${MARKER}`, `${MARKER}${"W".repeat(60)}`];

function expectOwnMarkup(html: string) {
  expect(html.replace(/<\/?[^\s>/]+[^>]*>/g, "")).not.toContain("<");
  for (const tag of tagsOf(html)) expect(OWN_TAGS.has(tag.name), `<${tag.name}>`).toBe(true);
}

function expectNotInAttributes(html: string) {
  for (const tag of tagsOf(html)) {
    for (const [attribute, value] of tag.attributes) expect(value.includes(MARKER), `${attribute} on <${tag.name}>`).toBe(false);
  }
}

describe("Edit title and tags, on the item page", () => {
  it.each([
    ["ready", detail()],
    ["pending", detail({ status: "pending" })],
    ["failed", detail({ status: "failed" })],
    ["not analyzed", detail({ skipAi: true })],
    ["a failed image whose picture could not be shown", detail({ kind: "image", status: "failed", url: null, image: { url: null } })],
  ])("is there once, under the header, when the item is %s", (_name, item) => {
    const html = page(item);
    expect(html.match(/Edit title and tags/g)).toHaveLength(1);
    expect(html.indexOf("Edit title and tags")).toBeGreaterThan(html.indexOf("</header>"));
    // Before the status block and the rest of the page.
    for (const later of ["Check now", "Try again", "Delete item"]) {
      if (html.includes(later)) expect(html.indexOf("Edit title and tags")).toBeLessThan(html.indexOf(later));
    }
  });

  it("is a text button named by its words, with a pencil, and draws nothing of the sheet until pressed", () => {
    const html = control(detail());
    expect(html).toMatch(/^<button type="button" class="[^"]*text-accent[^"]*"><span class="flex min-h-\[1lh\] shrink-0 items-center"><svg[^>]*aria-hidden="true"[^>]*>.*<\/svg><\/span><span>Edit title and tags<\/span><\/button><dialog/);
    expect(html).not.toContain("Save");
  });

  it.each([
    [{ titleChanged: true }, "You edited the title."],
    [{ tagsChanged: true }, "You edited the tags."],
    [{ titleChanged: true, tagsChanged: true }, "You edited the title and tags."],
  ] as const)("says which words are the owner's: %j", (change, words) => {
    expect(visibleText(page(detail(change)))).toContain(words);
  });

  it("says nothing of editing when the owner changed nothing, and keeps the line when every tag was removed", () => {
    expect(visibleText(page(detail()))).not.toMatch(/You edited/);
    const html = page(detail({ tagsChanged: true, tags: [] }));
    expect(visibleText(html)).toContain("You edited the tags.");
    expect(html).not.toMatch(/>Tags</);
  });

  it("shows the tags in every status, and the not-analyzed and failed paragraphs follow them", () => {
    const notAnalyzed = visibleText(page(detail({ skipAi: true, titleChanged: true, tags: ["mine"] })));
    expect(notAnalyzed).toContain("mine");
    expect(notAnalyzed).toContain("Not analyzed. There is no summary or page text, and search finds this only by its link, your note, your title and your tags.");
    const failed = visibleText(page(detail({ status: "failed", tags: ["mine"] })));
    expect(failed).toContain("mine");
    expect(failed).toContain("The link is saved, but the page couldn't be read. There is no summary or page text.");
  });
});

describe("the sheet", () => {
  const opened = (item: ItemDetail, change: (sheet: EditSheet) => EditSheet = (sheet) => sheet) => control(item, change(openSheet(item)));

  it("has the design's words, labels and order", () => {
    const html = opened(detail({ tags: ["recipe"] }));
    const text = visibleText(html);
    const order = ["Edit title and tags", "Title", "Tags", "recipe", "Remove recipe", "Add a tag", "Add tag", HELPER, PRIVACY, "Save", "Cancel"];
    let at = 0;
    for (const words of order) {
      const found = text.indexOf(words, at);
      expect(found, words).toBeGreaterThanOrEqual(0);
      at = found;
    }
    expect(html).not.toContain("placeholder");
  });

  it("says No tags. when there are none", () => {
    expect(visibleText(opened(detail()))).toContain("No tags.");
  });

  it("gives the fields the design's attributes", () => {
    const tags = tagsOf(opened(detail()));
    const title = tags.find((tag) => tag.name === "textarea")!;
    expect(Object.fromEntries(title.attributes)).toMatchObject({ name: "title", rows: "1", dir: "auto", autoCapitalize: "sentences", autoComplete: "off", spellCheck: "true", enterKeyHint: "next" });
    expect(title.attributes.has("maxLength")).toBe(false);
    const add = tags.find((tag) => tag.name === "input")!;
    expect(Object.fromEntries(add.attributes)).toMatchObject({ name: "tag", type: "text", enterKeyHint: "enter", autoCapitalize: "none", autoComplete: "off", spellCheck: "true" });
    expect(add.attributes.has("maxLength")).toBe(false);
    // At 320px and 200% text the field gives way instead of making the sheet scroll sideways; "Add" then drops below it.
    expect(add.attributes.get("class")).toContain("min-w-[min(10rem,100%)]");
    expect(add.attributes.get("class")).not.toMatch(/(^| )min-w-40( |$)/);
    const dialog = tags.find((tag) => tag.name === "dialog")!;
    const heading = tags.find((tag) => tag.name === "h2")!;
    expect(dialog.attributes.get("aria-labelledby")).toBe(heading.attributes.get("id"));
    expect(heading.attributes.get("tabindex")).toBe("-1");
  });

  it.each(HOSTILE)("draws a hostile title and tags as text, in bdi, and in no attribute: %s", (hostile) => {
    const html = opened(detail({ title: hostile, tags: [hostile, `${hostile} two`] }));
    expectOwnMarkup(html);
    expectNotInAttributes(html);
    // The title is the text of its field; each tag is a text node in a bdi, and in its cross's name.
    expect(html).toMatch(/<textarea[^>]*>[^<]*MARKER[^<]*<\/textarea>/);
    expect(html.match(/<bdi[^>]*>[^<]*MARKER[^<]*<\/bdi>/g)?.length).toBe(4);
    expect(html).toMatch(/<span class="sr-only">Remove <bdi>[^<]*MARKER/);
  });

  it("draws every message as fixed words, the named character in a bdi", () => {
    const html = opened(detail(), (sheet) => {
      const step = startSave(typeAdd(typeTitle(sheet, ""), "Łódź", true));
      return step.step === "stay" ? step.sheet : sheet;
    });
    const text = visibleText(html);
    expect(text).toContain("Enter a title.");
    expect(text).toContain("Tags can't use “Ł”. Write the tag in English, or put this word in the title instead.");
    expect(html).toContain("<bdi>Ł</bdi>");
    expect(text).not.toContain(HELPER);
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(2);
  });

  // USE-362: a message is its field's description and no alert itself. A
  // hidden alert, empty at first, says it later (src/app/field-errors.page.test.ts).
  it("a refused field is described by its own message, with an empty hidden alert after it, and a field that isn't refused has none", () => {
    const LATER = '<div role="alert" class="sr-only"></div>';
    const refused = (change: (sheet: EditSheet) => EditSheet) => {
      const html = opened(detail(), (sheet) => {
        const step = startSave(change(sheet));
        return step.step === "stay" ? step.sheet : sheet;
      });
      expect(html).not.toContain("aria-errormessage");
      return Object.fromEntries(
        (["textarea", "input"] as const).map((name) => {
          const { attributes } = tagsOf(html).find((tag) => tag.name === name)!;
          if (attributes.get("aria-invalid") !== "true") return [name, null];
          const [note, after] = html.slice(html.indexOf(`<div id="${attributes.get("aria-describedby")}" class=`)).split("</div>", 2);
          expect(`${after}</div>`).toBe(LATER);
          return [name, visibleText(note).trim()];
        }),
      );
    };
    const title = "Enter a title.";
    const tag = "Tags can't use “Ł”. Write the tag in English, or put this word in the title instead.";
    expect(refused((sheet) => typeTitle(sheet, ""))).toEqual({ textarea: title, input: null });
    expect(refused((sheet) => typeAdd(sheet, "Łódź", true))).toEqual({ textarea: null, input: tag });
    expect(refused((sheet) => typeAdd(typeTitle(sheet, ""), "Łódź", true))).toEqual({ textarea: title, input: tag });
    expect(opened(detail())).not.toContain(LATER);
  });

  // USE-75: the title and add fields are the Text field, whose text is 17px from
  // the edge in every state, in px, so it does not move sideways on focus at 200% text.
  describe("the fields' side inset", () => {
    const plain = opened(detail());
    const inError = opened(detail(), (sheet) => {
      const step = startSave(typeAdd(typeTitle(sheet, ""), "Łódź", true));
      return step.step === "stay" ? step.sheet : sheet;
    });
    it.each([
      ["the title field", "textarea", false],
      ["the add field", "input", false],
      ["the title field in error", "textarea", true],
      ["the add field in error", "input", true],
    ] as const)("is 17px in px for %s, at rest and focused", (_name, tag, error) => {
      const classes = classesOf(error ? inError : plain, tag);
      expect(classes.includes("border-danger")).toBe(error);
      expect(sideInset(classes, false)).toEqual(TEXT_FIELD_INSET);
      expect(sideInset(classes, true)).toEqual(TEXT_FIELD_INSET);
    });
  });

  it.each([
    ["failed", "Couldn't save your changes. Check your connection and try again."],
    ["server_error", "Couldn't save your changes. Something went wrong on our side. Try again."],
    ["refused", "Couldn't save these changes. The item may have changed while you were editing. Cancel, then edit it again."],
    ["signed_out", "You've been signed out, so your changes weren't saved. Sign in again to continue."],
  ] as const)("says %s in the error area above Save, keeping everything typed", (problem, words) => {
    const html = opened(detail(), (sheet) => saveFailed(typeTitle(sheet, "Typed title"), problem));
    expect(visibleText(html)).toContain(words);
    expect(html).toContain(">Typed title</textarea>");
    if (problem === "signed_out") expect(html).toMatch(/<a href="\/sign-in"[^>]*>Sign in again<\/a>/);
  });

  it("while saving reads Saving…, marks every control busy and keeps the fields read-only", () => {
    const html = opened(detail({ tags: ["a"] }), (sheet) => {
      const step = startSave(typeTitle(sheet, "New"));
      return step.step === "send" ? step.sheet : sheet;
    });
    expect(visibleText(html)).toContain("Saving…");
    expect(html.match(/aria-disabled="true"/g)?.length).toBe(5);
    expect(html.match(/readOnly=""/g)?.length).toBe(2);
  });
});

const HELPER = "Use English words. Tags become lower case when you add them. To add several, separate them with commas.";
const PRIVACY = "Changes you make here are never sent to an AI provider.";
