import { describe, expect, it } from "vitest";

import { collapsed, detailTitle, linkTarget, savedAt, shortAddress, writtenAddress } from "./detail-view";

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
