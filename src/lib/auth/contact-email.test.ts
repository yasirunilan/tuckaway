import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readContactEmail } from "./contact-email";

// This Tuckaway's contact address (USE-221), for "Lost your authenticator
// app?": one plain address counts, and anything else counts as unset, so the
// panel never shows a broken link or a half address.

let logs: ReturnType<typeof vi.spyOn>[];
beforeEach(() => {
  logs = (["log", "info", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
});
afterEach(() => {
  for (const log of logs) log.mockRestore();
});

describe("readContactEmail", () => {
  it.each(["hello@usetuckaway.com", "help@example.com", "first.last+tuckaway@mail.example.co.uk", "Help@Example.COM", "admin@localhost", "a_b-c@xn--bcher-kva.example"])("takes %s exactly as set", (address) => {
    expect(readContactEmail({ CONTACT_EMAIL: address })).toBe(address);
  });

  it("takes an address of 254 characters, and not one of 255", () => {
    const at = (length: number) => `${"a".repeat(length - "@example.com".length)}@example.com`;
    expect(readContactEmail({ CONTACT_EMAIL: at(254) })).toBe(at(254));
    expect(readContactEmail({ CONTACT_EMAIL: at(255) })).toBeNull();
  });

  it.each([
    ["unset", undefined],
    ["blank", ""],
    ["no @", "hello.usetuckaway.com"],
    ["nothing before the @", "@usetuckaway.com"],
    ["nothing after the @", "hello@"],
    ["two @", "hello@there@usetuckaway.com"],
    ["a space around it", " hello@usetuckaway.com"],
    ["a line break after it", "hello@usetuckaway.com\n"],
    ["a space inside", "hello @usetuckaway.com"],
    ["mailto:", "mailto:hello@usetuckaway.com"],
    ["MAILTO:", "MAILTO:hello@usetuckaway.com"],
    ["a list with a comma", "hello@usetuckaway.com,help@example.com"],
    ["a list with a semicolon", "hello@usetuckaway.com;help@example.com"],
    ["a subject of its own", "hello@usetuckaway.com?subject=hi"],
    ["a second part of the link", "hello@usetuckaway.com&cc=help@example.com"],
    ["a name and angle brackets", "Tuckaway <hello@usetuckaway.com>"],
    ["double quotes", '"hello"@usetuckaway.com'],
    ["single quotes", "'hello@usetuckaway.com'"],
    ["a #", "hello#1@usetuckaway.com"],
    ["a %", "hello%40@usetuckaway.com"],
    // QA of PR #191: each of these gave a broken or misleading link.
    ["a dot at the start of the name", ".hello@usetuckaway.com"],
    ["a dot at the end of the name", "hello.@usetuckaway.com"],
    ["two dots in a row in the name", "hel..lo@usetuckaway.com"],
    ["a dot at the start of the domain", "hello@.usetuckaway.com"],
    ["a dot at the end of the domain", "hello@usetuckaway.com."],
    ["two dots in a row in the domain", "hello@usetuckaway..com"],
    ["a zero-width space (U+200B)", "hello\u200B@usetuckaway.com"],
    ["a zero-width joiner (U+200D)", "hel\u200Dlo@usetuckaway.com"],
    ["a word joiner (U+2060)", "hello@usetuckaway\u2060.com"],
    ["a right-to-left override (U+202E)", "\u202Ehello@usetuckaway.com"],
    ["a control character (U+0001)", "hello\u0001@usetuckaway.com"],
    ["a next-line control character (U+0085)", "hello@usetuckaway.com\u0085"],
    ["a :", "hello:there@usetuckaway.com"],
    ["a /", "hello@usetuckaway.com/there"],
    ["a \\", "hello\\there@usetuckaway.com"],
    ["an & with only one @", "hello&there@usetuckaway.com"],
    ["a letter outside ASCII before the @", "hellö@usetuckaway.com"],
    ["a domain in other letters, not in its xn-- form", "hello@bücher.example"],
    ["a _ after the @", "hello@use_tuckaway.com"],
    ["a + after the @", "hello@use+tuckaway.com"],
  ])("counts %s as unset", (_name, value) => {
    expect(readContactEmail({ CONTACT_EMAIL: value })).toBeNull();
  });

  it("reads CONTACT_EMAIL only, and logs nothing, the address least of all", () => {
    expect(readContactEmail({ PRIVACY_URL: "https://example.com/privacy", EMAIL: "help@example.com" })).toBeNull();
    expect(readContactEmail({ CONTACT_EMAIL: "help@example.com" })).toBe("help@example.com");
    expect(readContactEmail({ CONTACT_EMAIL: "not an address" })).toBeNull();
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});
