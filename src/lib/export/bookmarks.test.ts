import { describe, expect, it } from "vitest";

import { bookmarkLine, bookmarksFile, escapeHtml } from "./bookmarks";
import type { ExportRecord } from "./record";

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";

function link(change: Partial<ExportRecord> = {}, description: Partial<NonNullable<ExportRecord["description"]>> | null = {}): ExportRecord {
  return {
    id: ID,
    kind: "link",
    status: "ready",
    createdAt: "2026-12-05T09:24:52.000000Z",
    updatedAt: "2026-12-06T00:00:00.000000Z",
    url: "https://example.com/a",
    finalUrl: null,
    sharedTitle: null,
    note: null,
    analyze: true,
    unreadable: false,
    image: null,
    description: description === null ? null : { title: "Title", summary: null, type: null, tags: [], text: null, model: null, updatedAt: "2026-12-05T09:24:52.000000Z", ...description },
    edited: null,
    ...change,
  };
}

describe("bookmarks.html", () => {
  it("is the Netscape format, in one Tuckaway folder, and may load and run nothing", () => {
    const file = bookmarksFile([link()]).join("");
    expect(file.startsWith("<!DOCTYPE NETSCAPE-Bookmark-file-1>\n")).toBe(true);
    expect(file).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'">`);
    expect(file).toContain("<DT><H3>Tuckaway</H3>");
    expect(file).toContain(`<DT><A HREF="https://example.com/a" ADD_DATE="${Date.parse("2026-12-05T09:24:52Z") / 1000}" LAST_MODIFIED="${Date.parse("2026-12-06T00:00:00Z") / 1000}">Title</A>`);
  });

  it("keeps the saved address, never the one the link led to (USE-57)", () => {
    const line = bookmarkLine(link({ finalUrl: "https://elsewhere.example/landing" }));
    expect(line).toContain(`HREF="https://example.com/a"`);
    expect(line).not.toContain("elsewhere.example");
  });

  it("escapes markup in titles, notes and tags, and in the address", () => {
    const line = bookmarkLine(
      link({ url: "https://example.com/it's?q=<x>&a=b", note: `<script>alert(1)</script> "quoted"` }, { title: `</A><img src=x onerror=alert(1)>`, tags: ["a,b", `t"ag`, "<b>"] }),
    )!;
    expect(line).not.toMatch(/<script|<img|<\/A><|onerror=alert\(1\)>/);
    expect(line).toContain("&lt;/A&gt;&lt;img src=x onerror=alert(1)&gt;</A>");
    expect(line).toContain("<DD>&lt;script&gt;alert(1)&lt;/script&gt; &quot;quoted&quot;");
    // A comma inside a tag would split it; it becomes a space.
    expect(line).toContain(`TAGS="a b,t&quot;ag,&lt;b&gt;"`);
    expect(line).toContain(`HREF="https://example.com/it&#39;s?q=%3Cx%3E&amp;a=b"`);
  });

  it("turns control and direction characters into U+FFFD, and line breaks in a note into spaces", () => {
    expect(escapeHtml("a\u202Eb\u2066c\u0000d\u0085e")).toBe("a\uFFFDb\uFFFDc\uFFFDd\uFFFDe");
    expect(bookmarkLine(link({ note: "one\r\ntwo\tthree" }))).toContain("<DD>one two three\n");
  });

  it("leaves out any address that is not plain http or https", () => {
    for (const url of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "file:///etc/passwd", "java\tscript:alert(1)", "https://user:pw@example.com/"]) {
      expect(bookmarkLine(link({ url }))).toBeNull();
    }
  });

  it("uses the address as the title when there is no description, and writes links only", () => {
    expect(bookmarkLine(link({}, null))).toContain(">https://example.com/a</A>");
    expect(bookmarkLine(link({ kind: "note", url: null, note: "x" }))).toBeNull();
    expect(bookmarkLine(link({ kind: "image", url: null }))).toBeNull();
  });
});

describe("bookmarks.html with the owner's corrections (USE-50)", () => {
  it("uses the owner's title and the tags as shown, escaped as before", () => {
    const line = bookmarkLine(link({ edited: { title: "Mine <b>", tagsAdded: ["mine"], tagsRemoved: ["one"], updatedAt: "2026-12-07T08:00:00.000000Z" } }, { title: "AI", tags: ["one", "two"] }));
    expect(line).toContain(">Mine &lt;b&gt;</A>");
    expect(line).toContain('TAGS="two,mine"');
  });

  it("uses the owner's added tags alone for an item with no description", () => {
    const line = bookmarkLine(link({ edited: { title: null, tagsAdded: ["mine"], tagsRemoved: null, updatedAt: "2026-12-07T08:00:00.000000Z" } }, null));
    expect(line).toContain('TAGS="mine"');
    expect(line).toContain('>https://example.com/a</A>');
  });
});
