import { describe, expect, it } from "vitest";

import { SHARE_PROBLEMS } from "./inbox";
import { interpretShare, sharedText, type ShareFields } from "./interpret";

const fields = (part: Partial<ShareFields>): ShareFields => ({ title: "", text: "", url: "", problem: null, hasFile: false, ...part });

describe("a link", () => {
  it("is what Chrome shares: the address in text, the url field empty, the page title in title, which the link keeps (USE-209)", () => {
    expect(interpretShare(fields({ title: "A page", text: "https://example.com/a?b=c" }))).toEqual({ kind: "link", url: "https://example.com/a?b=c", sharedTitle: "A page" });
  });

  it("comes from the url field when it holds a web address", () => {
    expect(interpretShare(fields({ url: "https://example.com/x", text: "Look at this" }))).toEqual({ kind: "link", url: "https://example.com/x", sharedTitle: null });
  });

  // The owner, 6 December 2026: the words beside a link are dropped, and never saved as a note.
  it("drops the words before and after the address, and never keeps them as its title (USE-209)", () => {
    expect(interpretShare(fields({ text: "Read this: https://example.com/a and tell me." }))).toEqual({ kind: "link", url: "https://example.com/a", sharedTitle: null });
    expect(interpretShare(fields({ text: "Page title\nhttps://example.com/a\nShared from an app" }))).toEqual({ kind: "link", url: "https://example.com/a", sharedTitle: null });
    expect(interpretShare(fields({ title: "The title", text: "Words beside https://example.com/a" }))).toEqual({ kind: "link", url: "https://example.com/a", sharedTitle: "The title" });
  });

  it.each([
    ["(https://example.com/a)", "https://example.com/a"],
    ["https://example.com/a.", "https://example.com/a"],
    ["\"https://example.com/a\",", "https://example.com/a"],
  ])("leaves the sentence's punctuation off the address: %s", (text, url) => {
    expect(interpretShare(fields({ text }))).toEqual({ kind: "link", url, sharedTitle: null });
  });

  it("stores the address as the URL parser prints it, as the endpoint does", () => {
    expect(interpretShare(fields({ text: "HTTPS://Example.COM" }))).toEqual({ kind: "link", url: "https://example.com/", sharedTitle: null });
  });

  it("keeps text with two addresses whole, as a note: it is something the person wrote", () => {
    const text = "https://example.com/a and https://example.com/b";
    expect(interpretShare(fields({ text }))).toEqual({ kind: "note", note: text });
  });

  it.each(["javascript:alert(1)", "ftp://example.com/file", "https://user:secret@example.com/", "example.com/page", "data:text/html,hi"])(
    "never treats %s as a link: it is saved as a note",
    (text) => {
      expect(interpretShare(fields({ text }))).toEqual({ kind: "note", note: text });
    },
  );

  it("does not take a non-web address from the url field; the text is used instead", () => {
    expect(interpretShare(fields({ url: "javascript:alert(1)", text: "https://example.com/" }))).toEqual({ kind: "link", url: "https://example.com/", sharedTitle: null });
  });

  it("turns an address longer than 2,048 characters into a note", () => {
    const text = `https://example.com/${"a".repeat(2048)}`;
    expect(interpretShare(fields({ text }))).toEqual({ kind: "note", note: text });
  });
});

describe("the title a link keeps (USE-209)", () => {
  const link = (title: string) => interpretShare(fields({ title, text: "https://www.example.com/a" }));

  it("is the title field, cleaned to a plain title", () => {
    expect(link("  A page\n\ttitle  ")).toMatchObject({ sharedTitle: "A page title" });
    expect(link(`A ${String.fromCodePoint(0x202e)}page`)).toMatchObject({ sharedTitle: "A page" });
    expect(link("x".repeat(250))).toMatchObject({ sharedTitle: "x".repeat(200) });
  });

  it.each([
    ["empty", ""],
    ["only blanks", " \n\t "],
    ["only the address", "https://www.example.com/a"],
    ["the address without its scheme", "www.example.com/a"],
    ["the host", "example.com"],
    ["another address", "https://elsewhere.example/"],
  ])("is none when the title is %s, and the link is saved as before", (_name, title) => {
    expect(link(title)).toEqual({ kind: "link", url: "https://www.example.com/a", sharedTitle: null });
  });

  it("is none for a note or an image, whatever the title says", () => {
    expect(interpretShare(fields({ title: "A title", text: "a note" }))).toEqual({ kind: "note", note: "a note" });
    expect(interpretShare(fields({ title: "A title", text: "https://example.com/", hasFile: true }))).toEqual({ kind: "image" });
  });

  it("is not what the page shows as shared: that is the address", () => {
    const shared = fields({ title: "A page", text: "https://example.com/a" });
    expect(sharedText(shared, interpretShare(shared))).toBe("https://example.com/a");
  });
});

describe("a note", () => {
  it("is any other text, whole", () => {
    expect(interpretShare(fields({ text: "  remember the milk  " }))).toEqual({ kind: "note", note: "  remember the milk  " });
  });

  it("is the title when nothing else came", () => {
    expect(interpretShare(fields({ title: "Only a title" }))).toEqual({ kind: "note", note: "Only a title" });
  });

  it("is a non-web address that came in the url field alone", () => {
    expect(interpretShare(fields({ url: "geo:0,0" }))).toEqual({ kind: "note", note: "geo:0,0" });
  });

  it("may be 10,000 characters, counted as the server counts them", () => {
    expect(interpretShare(fields({ text: "a".repeat(10_000) }))).toEqual({ kind: "note", note: "a".repeat(10_000) });
    // An emoji is two code units and one character.
    expect(interpretShare(fields({ text: "😀".repeat(10_000) })).kind).toBe("note");
  });

  it("is refused, never cut, at 10,001 characters", () => {
    expect(interpretShare(fields({ text: "a".repeat(10_001) }))).toEqual({ kind: "refused", reason: "too_long" });
  });
});

describe("an image", () => {
  it("is one shared picture", () => {
    expect(interpretShare(fields({ hasFile: true }))).toEqual({ kind: "image" });
  });

  it("ignores words shared beside it, which the person did not write", () => {
    expect(interpretShare(fields({ hasFile: true, text: "Screenshot_2026.png https://example.com/" }))).toEqual({ kind: "image" });
  });
});

describe("a refusal", () => {
  it("is nothing at all, or only blanks", () => {
    expect(interpretShare(fields({}))).toEqual({ kind: "refused", reason: "empty" });
    expect(interpretShare(fields({ title: " ", text: "\n\t", url: " " }))).toEqual({ kind: "refused", reason: "empty" });
  });

  it.each(SHARE_PROBLEMS)("is the worker's %s, whatever else came", (problem) => {
    expect(interpretShare(fields({ problem, text: "https://example.com/", hasFile: true }))).toEqual({ kind: "refused", reason: problem });
  });
});

describe("what the page shows as shared", () => {
  it("is the link's address, the note, or the first text for a refusal", () => {
    expect(sharedText(fields({ text: "x https://example.com/a" }), { kind: "link", url: "https://example.com/a", sharedTitle: null })).toBe("https://example.com/a");
    expect(sharedText(fields({}), { kind: "note", note: "n" })).toBe("n");
    expect(sharedText(fields({ title: "t" }), { kind: "refused", reason: "too_long" })).toBe("t");
  });
});
