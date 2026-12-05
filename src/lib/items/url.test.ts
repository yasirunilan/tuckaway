import { describe, expect, it } from "vitest";

import { safeHttpUrl, safeStorageUrl, siteName } from "./url";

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
