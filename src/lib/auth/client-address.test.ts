import { describe, expect, it } from "vitest";

import { addressKey, clientAddress } from "./client-address";

// The per-address budget's key (USE-225): one IPv4 address, or one IPv6 /64.

describe("addressKey", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["0.0.0.0", "0.0.0.0"],
    ["255.255.255.255", "255.255.255.255"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:db8:1:2::", "2001:db8:1:2::/64"],
    ["2001:DB8:0001:0002:ffff::1", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["::", "0:0:0:0::/64"],
    ["fe80::1:2:3:4", "fe80:0:0:0::/64"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["::ffff:cb00:7107", "203.0.113.7"],
    ["64:ff9b::203.0.113.7", "64:ff9b:0:0::/64"],
    ["2001:db8:1:2:3:4:203.0.113.7", "2001:db8:1:2::/64"],
  ])("reads %s as %s", (text, key) => {
    expect(addressKey(text)).toBe(key);
  });

  it("gives every address in one /64 the same key, and the next /64 another", () => {
    const keys = ["2001:db8:a:b::1", "2001:db8:a:b:ffff:ffff:ffff:ffff", "2001:db8:a:b:1234::"].map(addressKey);
    expect(new Set(keys)).toEqual(new Set(["2001:db8:a:b::/64"]));
    expect(addressKey("2001:db8:a:c::1")).toBe("2001:db8:a:c::/64");
  });

  it.each([
    "",
    "localhost",
    "256.0.0.1",
    "1.2.3",
    "1.2.3.4.5",
    "1.2.3.4:8080",
    "[2001:db8::1]",
    "2001:db8::1::2",
    "2001:db8:1:2:3:4:5:6:7",
    "2001:db8:1:2:3:4:5",
    "12345::",
    "g::1",
    "fe80::1%eth0",
    "::ffff:1.2.3.256",
    "1:2:3:4:5:6:7:1.2.3.4",
    "a".repeat(46),
  ])("reads %j as no address", (text) => {
    expect(addressKey(text)).toBeNull();
  });
});

describe("clientAddress", () => {
  it("reads the first entry of x-forwarded-for, which Vercel writes", () => {
    expect(clientAddress(new Headers({ "x-forwarded-for": "203.0.113.7, 198.51.100.1" }))).toBe("203.0.113.7");
    expect(clientAddress(new Headers({ "x-forwarded-for": " 2001:db8:1:2::9 " }))).toBe("2001:db8:1:2::/64");
  });

  it("reads no address without the header, from x-real-ip alone, or from a header that holds none", () => {
    expect(clientAddress(new Headers())).toBeNull();
    expect(clientAddress(new Headers({ "x-real-ip": "203.0.113.7" }))).toBeNull();
    expect(clientAddress(new Headers({ "x-forwarded-for": "" }))).toBeNull();
    expect(clientAddress(new Headers({ "x-forwarded-for": "unknown, 203.0.113.7" }))).toBeNull();
  });
});
