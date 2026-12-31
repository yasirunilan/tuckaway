import { describe, expect, it } from "vitest";

import { collapsed, detailTitle, editedLine, failedParagraph, linkTarget, notAnalyzedParagraph, savedAt, shortAddress, writtenAddress } from "./detail-view";

describe("linkTarget", () => {
  it("gives the host and the address from one parse", () => {
    expect(linkTarget("https://www.Example.com:8443/a?b=1#c")).toEqual({ host: "www.example.com:8443", href: "https://www.example.com:8443/a?b=1#c" });
    expect(linkTarget("http://example.com")).toEqual({ host: "example.com", href: "http://example.com/" });
  });

  it("shows a name that is not ASCII in its xn-- form, and never turns one back", () => {
    expect(linkTarget("https://bücher.example/")?.host).toBe("xn--bcher-kva.example");
    expect(linkTarget("https://xn--bcher-kva.example/")?.host).toBe("xn--bcher-kva.example");
    // Cyrillic "а" in place of the Latin letter.
    expect(linkTarget("https://аpple.example/")?.host).toBe("xn--pple-43d.example");
  });

  it("shows the host the browser will go to, not one the address only looks like", () => {
    expect(linkTarget("https://example.com.evil.example/")?.host).toBe("example.com.evil.example");
    expect(linkTarget("https://evil.example/example.com")?.host).toBe("evil.example");
    expect(linkTarget("https://evil.example\\@example.com/")?.host).toBe("evil.example");
    // Credentials in an address are a way to dress one host as another.
    expect(linkTarget("https://example.com@evil.example/")).toBeNull();
  });

  it.each([
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "java\tscript:alert(1)",
    "\njavascript:alert(1)",
    " https://example.com/",
    "https://example.com/\u0000",
    "data:text/html,x",
    "vbscript:x",
    "file:///etc/passwd",
    "blob:https://example.com/x",
    "mailto:a@example.com",
    "//example.com",
    "example.com",
    "",
    `https://example.com/${"a".repeat(2100)}`,
    null,
    undefined,
    7,
    { href: "https://example.com/" },
  ])("makes no link of %s", (address) => {
    expect(linkTarget(address)).toBeNull();
  });
});

describe("writtenAddress", () => {
  it.each([
    "https://evil.example\\@example.com/",
    "https://example.com.evil.example/",
    "https://B\u00dcCHER.example:8443/a%20b?q=\"x\"",
    "https://\u0430pple.example/",
    'https://example.com/"><script>alert(1)</script>',
    "HTTPS://EXAMPLE.COM",
    "https://example.com/%7Euser/../x",
    "http://example.com:80/",
    "https://example.com/\u202Egnp.exe",
  ])("is the very address the button opens, for one that can be opened: %s", (address) => {
    const target = linkTarget(address);
    expect(target).not.toBeNull();
    expect(writtenAddress(address)).toBe(target?.href);
    // And its host is the host line's.
    expect(new URL(writtenAddress(address)).host).toBe(target?.host);
  });

  it("reads the backslash trick as the browser does", () => {
    expect(writtenAddress("https://evil.example\\@example.com/")).toBe("https://evil.example/@example.com/");
  });

  it.each(["javascript:alert(1)", "https://user:secret@example.com/inside", "not an address", "data:text/html,x", " https://example.com/"])(
    "is the address exactly as saved, for one that cannot be opened: %s",
    (address) => {
      expect(linkTarget(address)).toBeNull();
      expect(writtenAddress(address)).toBe(address);
    },
  );
});

describe("detailTitle", () => {
  it("is the description's title, trimmed", () => {
    expect(detailTitle({ kind: "link", title: "  A page  ", url: "https://example.com/" })).toBe("A page");
  });

  it("is a link's shared title when it has no title of its own, never over one (USE-209)", () => {
    expect(detailTitle({ kind: "link", title: null, sharedTitle: " A shared page ", url: "https://www.example.com/x" })).toBe("A shared page");
    expect(detailTitle({ kind: "link", title: "A page", sharedTitle: "A shared page", url: "https://www.example.com/x" })).toBe("A page");
    expect(detailTitle({ kind: "link", title: null, sharedTitle: "  ", url: "https://www.example.com/x" })).toBe("www.example.com");
    expect(detailTitle({ kind: "note", title: null, sharedTitle: "A shared page", url: null })).toBe("Note");
    expect(detailTitle({ kind: "link", title: null, sharedTitle: "A shared page", url: "https://www.example.com/x", unreadable: true })).toBe("This item can't be shown");
  });

  it("falls back to the whole host for a link, and to the kind's word otherwise", () => {
    expect(detailTitle({ kind: "link", title: null, url: "https://www.example.com:8443/x" })).toBe("www.example.com:8443");
    expect(detailTitle({ kind: "link", title: "   ", url: "javascript:alert(1)" })).toBe("Link");
    expect(detailTitle({ kind: "image", title: null, url: null })).toBe("Image");
    expect(detailTitle({ kind: "note", title: "", url: null })).toBe("Note");
  });
});

describe("savedAt", () => {
  it("writes the date and a 24-hour time in the zone given", () => {
    expect(savedAt("2026-11-12T14:05:09.000000Z", "UTC")).toEqual({ date: "12 Nov 2026", time: "14:05" });
    expect(savedAt("2026-11-12T14:05:09.000000Z", "Asia/Colombo")).toEqual({ date: "12 Nov 2026", time: "19:35" });
    expect(savedAt("2026-12-31T23:30:00.000000Z", "Asia/Tokyo")).toEqual({ date: "1 Jan 2027", time: "08:30" });
    expect(savedAt("2026-03-05T00:00:00.000000Z", "UTC")).toEqual({ date: "5 Mar 2026", time: "00:00" });
  });

  it("gives nothing for a time that cannot be read", () => {
    expect(savedAt("not a time")).toBeNull();
    expect(savedAt("")).toBeNull();
  });
});

describe("collapsed", () => {
  it("leaves a text of up to 1,200 code points alone", () => {
    expect(collapsed("short")).toBeNull();
    expect(collapsed("x".repeat(1200))).toBeNull();
    expect(collapsed("😀".repeat(1200))).toBeNull();
  });

  it("cuts a longer one at 1,200 code points and marks the cut", () => {
    expect(collapsed("x".repeat(1201))).toBe(`${"x".repeat(1200)}…`);
    expect(collapsed("😀".repeat(1201))).toBe(`${"😀".repeat(1200)}…`);
  });

  it("cuts back to a space when one is near, and not when it is far", () => {
    expect(collapsed(`${"x".repeat(1150)} ${"y".repeat(100)}`)).toBe(`${"x".repeat(1150)}…`);
    expect(collapsed(`${"x".repeat(1150)}\n${"y".repeat(100)}`)).toBe(`${"x".repeat(1150)}…`);
    expect(collapsed(`${"x".repeat(500)} ${"y".repeat(1000)}`)).toBe(`${"x".repeat(500)} ${"y".repeat(699)}…`);
  });

  it("marks a text that is only a start as cut, however short", () => {
    expect(collapsed("x".repeat(1200), true)).toBe(`${"x".repeat(1200)}…`);
    expect(collapsed("abc", true)).toBe("abc…");
  });

  it("never ends in half a pair", () => {
    const cut = collapsed(`${"x".repeat(1199)}😀😀`) ?? "";
    expect(cut).toBe(`${"x".repeat(1199)}😀…`);
    expect(cut.isWellFormed()).toBe(true);
  });
});

describe("shortAddress", () => {
  it("shortens an address over 200 code points and leaves others alone", () => {
    expect(shortAddress("https://example.com/")).toBeNull();
    expect(shortAddress("a".repeat(200))).toBeNull();
    expect(shortAddress("a".repeat(201))).toBe(`${"a".repeat(200)}…`);
  });
});

// docs/DESIGN.md, "Words that change with the owner's title and tags" (USE-50): every variant, word for word.
describe("the paragraphs that follow the owner's title and tags", () => {
  it.each([
    ["link", false, false, "Not analyzed. There is no summary, tags or page text, and search finds this only by its link and your note."],
    ["link", true, false, "Not analyzed. There is no summary, tags or page text, and search finds this only by its link, your note and your title."],
    ["link", false, true, "Not analyzed. There is no summary or page text, and search finds this only by its link, your note and your tags."],
    ["link", true, true, "Not analyzed. There is no summary or page text, and search finds this only by its link, your note, your title and your tags."],
    ["image", false, false, "Not analyzed. There is no summary, tags or text from the image, and search finds this only by your note."],
    ["image", true, false, "Not analyzed. There is no summary, tags or text from the image, and search finds this only by your note and your title."],
    ["image", false, true, "Not analyzed. There is no summary or text from the image, and search finds this only by your note and your tags."],
    ["image", true, true, "Not analyzed. There is no summary or text from the image, and search finds this only by your note, your title and your tags."],
    ["note", false, false, "Not analyzed. There is no summary or tags."],
    ["note", true, false, "Not analyzed. There is no summary or tags."],
    ["note", false, true, "Not analyzed. There is no summary."],
    ["note", true, true, "Not analyzed. There is no summary."],
  ] as const)("not analyzed, a %s, title %s, tags %s", (kind, title, tags, words) => {
    expect(notAnalyzedParagraph(kind, title, tags, false)).toBe(words);
  });

  // USE-261: a link that shows the title its sharing app sent. The owner's words of 30 December 2026.
  it.each([
    [false, "Not analyzed. There is no summary, tags or page text, and search finds this only by its title, its link and your note."],
    [true, "Not analyzed. There is no summary or page text, and search finds this only by its title, its link, your note and your tags."],
  ])("not analyzed, a link with a shared title, tags %s", (tags, words) => {
    expect(notAnalyzedParagraph("link", false, tags, true)).toBe(words);
  });

  // With no value, the words from before USE-207, word for word: they also
  // hold older failures whose reason isn't known.
  it.each([
    ["link", false, "The link is saved, but the page couldn't be read. There is no summary, tags or page text."],
    ["link", true, "The link is saved, but the page couldn't be read. There is no summary or page text."],
    ["image", false, "The image is saved, but it couldn't be read. There is no summary, tags or text from it."],
    ["image", true, "The image is saved, but it couldn't be read. There is no summary or text from it."],
    ["note", false, "The note is saved, but it couldn't be read. There is no summary or tags."],
    ["note", true, "The note is saved, but it couldn't be read. There is no summary."],
  ] as const)("failed with no value, a %s, tags %s", (kind, tags, words) => {
    expect(failedParagraph(kind, tags, null)).toBe(words);
  });

  // docs/DESIGN.md "A link whose page can't be read (USE-207)": sentence 1 by
  // kind and value, sentence 2 by tags, and "Trying again won't help." for
  // the five final values.
  it.each([
    ["link", "refused", false, "The link is saved, but the site didn't give Tuckaway the page. There is no summary, tags or page text. Trying again won't help."],
    ["link", "refused", true, "The link is saved, but the site didn't give Tuckaway the page. There is no summary or page text. Trying again won't help."],
    ["link", "gone", false, "The link is saved, but the site says the page doesn't exist. There is no summary, tags or page text. Trying again won't help."],
    ["link", "gone", true, "The link is saved, but the site says the page doesn't exist. There is no summary or page text. Trying again won't help."],
    ["link", "unsupported", false, "The link is saved, but it leads to something Tuckaway can't read, such as a PDF. There is no summary, tags or page text. Trying again won't help."],
    ["link", "not_allowed", false, "The link is saved, but for safety Tuckaway doesn't open addresses like this one. There is no summary, tags or page text. Trying again won't help."],
    ["link", "missing", false, "The link is saved without an address, so there is nothing to read. There is no summary, tags or page text. Trying again won't help."],
    ["link", "unreachable", false, "The link is saved, but the page couldn't be reached. The site may have been down or busy. There is no summary, tags or page text."],
    ["link", "unreachable", true, "The link is saved, but the page couldn't be reached. The site may have been down or busy. There is no summary or page text."],
    ["image", "unsupported", false, "The image is saved, but it's too large or in a format Tuckaway can't read. There is no summary, tags or text from it. Trying again won't help."],
    ["image", "unsupported", true, "The image is saved, but it's too large or in a format Tuckaway can't read. There is no summary or text from it. Trying again won't help."],
    ["image", "missing", false, "The image's file is missing or damaged, so there is nothing to read. There is no summary, tags or text from it. Trying again won't help."],
    ["note", "missing", false, "The note is saved, but it's empty, so there is nothing to read. There is no summary or tags. Trying again won't help."],
    ["note", "missing", true, "The note is saved, but it's empty, so there is nothing to read. There is no summary. Trying again won't help."],
  ] as const)("failed, a %s, %s, tags %s", (kind, failure, tags, words) => {
    expect(failedParagraph(kind, tags, failure)).toBe(words);
  });

  // An image or a note never gets a link's values; if one did, the words
  // stay general and still never offer a try that can't help.
  it.each([
    ["image", "refused", "The image is saved, but it couldn't be read. There is no summary, tags or text from it. Trying again won't help."],
    ["note", "unsupported", "The note is saved, but it couldn't be read. There is no summary or tags. Trying again won't help."],
    ["image", "unreachable", "The image is saved, but it couldn't be read. There is no summary, tags or text from it."],
  ] as const)("failed, a %s with a link's value %s, keeps the general words", (kind, failure, words) => {
    expect(failedParagraph(kind, false, failure)).toBe(words);
  });

  it("never names a value, a code or a number, and never says refused or blocked", () => {
    for (const kind of ["link", "image", "note"] as const) {
      for (const failure of [null, "refused", "gone", "unsupported", "not_allowed", "missing", "unreachable"] as const) {
        const words = failedParagraph(kind, false, failure);
        expect(words).not.toMatch(/refused|blocked|not_allowed|unsupported|unreachable|http|\d/i);
        // An image whose file is missing is the one that doesn't say "saved": its file may be gone.
        if (kind === "image" && failure === "missing") expect(words.startsWith("The image's file is missing")).toBe(true);
        else expect(words.startsWith(`The ${kind} is saved`)).toBe(true);
      }
    }
  });

  it("says which words are the owner's", () => {
    expect(editedLine({ titleChanged: false, tagsChanged: false })).toBeNull();
    expect(editedLine({ titleChanged: true, tagsChanged: false })).toBe("You edited the title.");
    expect(editedLine({ titleChanged: false, tagsChanged: true })).toBe("You edited the tags.");
    expect(editedLine({ titleChanged: true, tagsChanged: true })).toBe("You edited the title and tags.");
  });
});
