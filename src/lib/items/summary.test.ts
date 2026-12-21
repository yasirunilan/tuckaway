import { describe, expect, it } from "vitest";

import { displayTitle, MAX_TITLE_LENGTH, rowView, toListItem, type ItemSource } from "./summary";

const base: ItemSource = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "link",
  status: "ready",
  sourceUrl: "https://www.example.com/a/b?c=d",
  note: null,
  skipAi: false,
  createdAt: "2026-12-05T09:00:00+00:00",
  title: null,
};

describe("toListItem", () => {
  it("uses the title when there is one", () => {
    expect(toListItem({ ...base, title: "  A  page\ntitle " }).title).toBe("A page title");
  });

  it("shows a link's shared title when it has no title, as a title, and never over one (USE-209)", () => {
    expect(displayTitle({ ...base, sharedTitle: "  A shared\npage " })).toEqual({ text: "A shared page", from: "title" });
    expect(toListItem({ ...base, sharedTitle: "A shared page" })).toMatchObject({ title: "A shared page", site: "example.com" });
    expect(displayTitle({ ...base, title: "The page's own", sharedTitle: "A shared page" })).toEqual({ text: "The page's own", from: "title" });
    expect(displayTitle({ ...base, sharedTitle: "   " })).toEqual({ text: "www.example.com/a/b?c=d", from: "link" });
    expect(displayTitle({ ...base, sharedTitle: null })).toEqual({ text: "www.example.com/a/b?c=d", from: "link" });
    // Only a link has one.
    expect(displayTitle({ ...base, kind: "note", sourceUrl: null, note: "a note", sharedTitle: "A shared page" })).toEqual({ text: "a note", from: "note" });
  });

  it("shows a link with no title without its https://", () => {
    expect(toListItem(base).title).toBe("www.example.com/a/b?c=d");
    expect(toListItem({ ...base, sourceUrl: "http://example.com/x" }).title).toBe("http://example.com/x");
  });

  it("shows the first words of a note with no title, on one line", () => {
    const item = toListItem({ ...base, kind: "note", sourceUrl: null, note: "first line\n\nsecond   line" });
    expect(item.title).toBe("first line second line");
    expect(item.site).toBeNull();
  });

  it("cuts a long note and marks the cut", () => {
    const item = toListItem({ ...base, kind: "note", sourceUrl: null, note: "😀".repeat(10_000) });
    expect(Array.from(item.title)).toHaveLength(MAX_TITLE_LENGTH + 1);
    expect(item.title.endsWith("…")).toBe(true);
    expect(item.title.isWellFormed()).toBe(true);
  });

  it("calls an image with no title Image, and never shows its note or path as the title", () => {
    const item = toListItem({ ...base, kind: "image", sourceUrl: null, note: "private caption" }, "http://127.0.0.1:54321/x.png");
    expect(item.title).toBe("Image");
    expect(item.thumbUrl).toBe("http://127.0.0.1:54321/x.png");
  });

  it("gives the site of a link and none for an address that is not a web address", () => {
    expect(toListItem(base).site).toBe("example.com");
    expect(toListItem({ ...base, sourceUrl: "javascript:alert(1)" }).site).toBeNull();
  });

  it("gives a note no thumbnail", () => {
    expect(toListItem({ ...base, kind: "note", note: "n" }, "http://127.0.0.1:54321/x.png").thumbUrl).toBeNull();
  });

  it("marks an item as not analyzed only when it is ready with the switch on", () => {
    expect(toListItem({ ...base, skipAi: true }).notAnalyzed).toBe(true);
    expect(toListItem({ ...base, skipAi: true, status: "pending" }).notAnalyzed).toBe(false);
    expect(toListItem(base).notAnalyzed).toBe(false);
  });

  it("keeps hostile text as the text it is", () => {
    const hostile = '<script>alert(1)</script><img src=x onerror="alert(2)">';
    expect(toListItem({ ...base, title: hostile }).title).toBe(hostile);
  });
});

describe("rowView", () => {
  it("has no status line for a ready item and names its source", () => {
    expect(rowView({ kind: "link", status: "ready", site: "example.com" })).toEqual({ kindLabel: "Link", status: null, source: "example.com", titleMuted: false });
    expect(rowView({ kind: "link", status: "ready", site: null }).source).toBe("Link");
    expect(rowView({ kind: "image", status: "ready", site: null }).source).toBe("Image");
    expect(rowView({ kind: "note", status: "ready", site: null }).source).toBe("Note");
  });

  it.each([
    ["link", "Reading this page…", "Page couldn't be read"],
    ["image", "Reading this image…", "Image couldn't be read"],
    ["note", "Reading this note…", "Note couldn't be read"],
  ] as const)("words the pending and failed status of a %s", (kind, reading, failed) => {
    expect(rowView({ kind, status: "pending", site: null })).toMatchObject({ status: { tone: "pending", text: reading }, titleMuted: true });
    // USE-207: a failed item is saved, so it is calm, and starts with the thing.
    expect(rowView({ kind, status: "failed", site: null })).toMatchObject({ status: { tone: "calm", text: failed }, titleMuted: false });
  });

  it("keeps a failed link's site, as a ready row does (USE-207)", () => {
    expect(rowView({ kind: "link", status: "failed", site: "example.com" })).toEqual({
      kindLabel: "Link",
      status: { tone: "calm", text: "Page couldn't be read" },
      source: "example.com",
      titleMuted: false,
    });
    expect(rowView({ kind: "image", status: "failed", site: null }).source).toBe("Image");
  });

  it("shows an image on its way as uploading", () => {
    expect(rowView({ kind: "image", status: "uploading", site: null }).status).toEqual({ tone: "pending", text: "Uploading…" });
  });
});
