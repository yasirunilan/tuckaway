import { describe, expect, it } from "vitest";

import { finalAddress, fitsFinalUrlColumn, FINAL_URL_MAX_LENGTH, safeHttpUrl, safeStorageUrl, siteName } from "./url";

describe("safeHttpUrl", () => {
  it.each(["https://example.com/a?b=c#d", "http://example.com", "HTTPS://EXAMPLE.COM/x", "https://xn--bcher-kva.example/"])("accepts %s", (value) => {
    expect(safeHttpUrl(value)).toBeInstanceOf(URL);
  });

  it.each([
    ["a script address", "javascript:alert(1)"],
    ["a script address in capitals", "JaVaScRiPt:alert(1)"],
    ["a script address split by a tab", "java\tscript:alert(1)"],
    ["a script address split by a line break", "java\nscript:alert(1)"],
    ["a script address after a space", " javascript:alert(1)"],
    ["a script address after a control character", "\u0001javascript:alert(1)"],
    ["a data address", "data:text/html,<script>alert(1)</script>"],
    ["a data address that names https", "data:text/html;https://example.com,x"],
    ["a vbscript address", "vbscript:msgbox(1)"],
    ["a file address", "file:///etc/passwd"],
    ["a blob address", "blob:https://example.com/1"],
    ["an ftp address", "ftp://example.com/"],
    ["an address with no scheme", "//example.com/x"],
    ["a path", "/api/items"],
    ["a bare host", "example.com"],
    ["an address with a password", "https://user:pass@example.com/"],
    ["an address with a user name", "https://user@example.com/"],
    ["an address with no host", "https://"],
    ["an address with a line break in it", "https://example.com/\nx"],
    ["an empty string", ""],
    ["a number", 42],
    ["null", null],
    ["an object that prints as an address", { toString: () => "https://example.com" }],
    ["an address over the length limit", `https://example.com/${"a".repeat(2048)}`],
  ])("refuses %s", (_what, value) => {
    expect(safeHttpUrl(value)).toBeNull();
  });
});

describe("siteName", () => {
  it("is the host without www", () => {
    expect(siteName("https://www.example.org/a/b?c")).toBe("example.org");
    expect(siteName("http://news.example.com:8080/x")).toBe("news.example.com");
  });

  it("is null for anything that is not a plain web address", () => {
    expect(siteName("javascript:alert(1)")).toBeNull();
    expect(siteName("<script>alert(1)</script>")).toBeNull();
    expect(siteName(null)).toBeNull();
  });
});

describe("safeStorageUrl", () => {
  const base = "http://127.0.0.1:54321";

  it("accepts a link to the configured storage service", () => {
    const link = "http://127.0.0.1:54321/storage/v1/object/sign/items/u/i.png?token=t";
    expect(safeStorageUrl(link, base)).toBe(link);
  });

  it.each([
    ["another host", "http://evil.example/storage/v1/object/sign/items/u/i.png"],
    ["another port", "http://127.0.0.1:9999/x.png"],
    ["another scheme", "https://127.0.0.1:54321/x.png"],
    ["a host that only starts the same", "http://127.0.0.1:54321.evil.example/x.png"],
    ["a script address", "javascript:alert(1)"],
    ["a data address", "data:image/svg+xml,<svg onload=alert(1)>"],
    ["nothing", null],
  ])("refuses %s", (_what, value) => {
    expect(safeStorageUrl(value, base)).toBeNull();
  });

  it("refuses everything when no storage service is configured", () => {
    expect(safeStorageUrl("http://127.0.0.1:54321/x.png", "")).toBeNull();
  });
});

// The database's check on items.final_url is held equal to this rule in
// tests/db/final-address.test.ts.
describe("fitsFinalUrlColumn (USE-57)", () => {
  it.each([
    "https://example.com/",
    "http://example.com",
    "https://xn--bcher-kva.example/a?b=c#d",
    "https://example.com/%E2%80%AE",
    `https://example.com/${"a".repeat(FINAL_URL_MAX_LENGTH - "https://example.com/".length)}`,
  ])("takes %s", (value) => {
    expect(fitsFinalUrlColumn(value)).toBe(true);
  });

  it.each([
    ["one character too many", `https://example.com/${"a".repeat(FINAL_URL_MAX_LENGTH)}`],
    ["another scheme", "ftp://example.com/"],
    ["a scheme in capitals", "HTTPS://example.com/"],
    ["nothing after the scheme", "https://"],
    ["a space", "https://example.com/a b"],
    ["a tab", "https://example.com/a\tb"],
    ["a line break at the end", "https://example.com/\n"],
    ["a delete character", "https://example.com/\u007f"],
    ["a letter outside ASCII", "https://bücher.example/"],
    ["a right-to-left override", "https://example.com/‮"],
    ["an empty string", ""],
    ["not a string", 7],
  ])("refuses %s", (_what, value) => {
    expect(fitsFinalUrlColumn(value)).toBe(false);
  });
});

describe("finalAddress (USE-57)", () => {
  it("is the address the link led to when it differs from the saved one", () => {
    expect(finalAddress("https://short.example/x", "https://www.example.com/article")).toBe("https://www.example.com/article");
    // Each of these is another address.
    expect(finalAddress("http://example.com/a", "https://example.com/a")).toBe("https://example.com/a");
    expect(finalAddress("https://example.com/a", "https://www.example.com/a")).toBe("https://www.example.com/a");
    expect(finalAddress("https://example.com/a", "https://example.com/a/")).toBe("https://example.com/a/");
    expect(finalAddress("https://example.com/a?x=1", "https://example.com/a?x=2")).toBe("https://example.com/a?x=2");
  });

  it("is null when the link led back to the saved address, whatever the fragment or the spelling the parser tidies", () => {
    expect(finalAddress("https://example.com/a", "https://example.com/a")).toBeNull();
    expect(finalAddress("https://example.com/a#section", "https://example.com/a")).toBeNull();
    expect(finalAddress("https://example.com/a", "https://example.com/a#top")).toBeNull();
    expect(finalAddress("HTTPS://EXAMPLE.COM/a", "https://example.com/a")).toBeNull();
    expect(finalAddress("https://example.com:443/a", "https://example.com/a")).toBeNull();
  });

  it("keeps the fragment of an address that differs, as it was given", () => {
    expect(finalAddress("https://short.example/x", "https://example.com/a#part-2")).toBe("https://example.com/a#part-2");
  });

  it("is null for a final address that is missing or cannot be parsed", () => {
    for (const final of [null, undefined, "", "not an address", "https://", 7, {}]) expect(finalAddress("https://example.com/", final)).toBeNull();
  });

  it("keeps a parseable final address when the saved one cannot be parsed", () => {
    expect(finalAddress("not an address", "https://example.com/")).toBe("https://example.com/");
    expect(finalAddress(null, "https://example.com/")).toBe("https://example.com/");
  });
});
