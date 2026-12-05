import { describe, expect, it } from "vitest";

import { BARE_ADDRESS_HELPER, classifyText, helperFor, LINK_HELPER, NOTE_HELPER } from "./draft";

describe("classifyText", () => {
  it("is empty for nothing or only white space", () => {
    expect(classifyText("")).toEqual({ kind: "empty" });
    expect(classifyText("  \n\t ")).toEqual({ kind: "empty" });
  });

  it("is a link for one web address and nothing else, in the form the endpoint stores", () => {
    expect(classifyText("https://example.com/a?b=c")).toEqual({ kind: "link", url: "https://example.com/a?b=c" });
    expect(classifyText("  HTTP://Example.com  \n")).toEqual({ kind: "link", url: "http://example.com/" });
  });

  it.each([
    ["an address with words after it", "https://example.com read this later"],
    ["two addresses", "https://example.com https://example.org"],
    ["two addresses on two lines", "https://example.com\nhttps://example.org"],
    ["an address with no scheme", "example.com/page"],
    ["a script address", "javascript:alert(1)"],
    ["a data address", "data:text/html,hello"],
    ["an address with a password", "https://user:secret@example.com/"],
    ["an address longer than a link may be", `https://example.com/${"a".repeat(2048)}`],
    ["plain words", "buy oat milk"],
  ])("is a note for %s, kept exactly as typed", (_what, text) => {
    expect(classifyText(text)).toEqual({ kind: "note", note: text });
  });

  it("keeps a note's own spacing", () => {
    expect(classifyText("  line one\n\n  line two  ")).toEqual({ kind: "note", note: "  line one\n\n  line two  " });
  });
});

describe("helperFor", () => {
  it("says what the text will be saved as, and nothing while the field is empty", () => {
    expect(helperFor(classifyText("https://example.com"))).toBe(LINK_HELPER);
    expect(helperFor(classifyText("hello"))).toBe(NOTE_HELPER);
    expect(helperFor(classifyText(""))).toBeUndefined();
  });

  it.each(["example.com", "  example.com/a?b=c  ", "www.example.org", "sub.example.co.uk/path", "EXAMPLE.COM", "example.com:8080/x", "example.com?q=1", "example.com#top", "my-site.example.io"])(
    "offers the way to a link for one address without http: %s",
    (text) => {
      expect(classifyText(text).kind).toBe("note");
      expect(helperFor(classifyText(text))).toBe(BARE_ADDRESS_HELPER);
    },
  );

  // Text with a dot in it that is not an address. Each of these used to get the address helper.
  it.each(["hello.", "e.g.", "e.g", "3.14", "a.b", ".", "..", ".com", "example.", "example..com", "-a.com", "a-.com", "example.c0m", "1.2.3.4", "ftp://example.com/file.txt", "mailto:me@example.com", "me@example.com", "example.com/a b"])(
    "keeps the plain note helper for %s",
    (text) => {
      expect(helperFor(classifyText(text))).toBe(NOTE_HELPER);
    },
  );

  it.each(["hello", "no dots here", "see example.com tomorrow", "example.com\nexample.org", "Done. Next"])("keeps the plain note helper for %s", (text) => {
    expect(helperFor(classifyText(text))).toBe(NOTE_HELPER);
  });
});
