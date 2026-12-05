import { describe, expect, it } from "vitest";

import { isPublicAddress, isSameAddress } from "./address";

describe("isPublicAddress", () => {
  // Each refused IPv4 range at its first and last address.
  it.each([
    ["0.0.0.0", "0.255.255.255"],
    ["10.0.0.0", "10.255.255.255"],
    ["100.64.0.0", "100.127.255.255"],
    ["127.0.0.0", "127.255.255.255"],
    ["169.254.0.0", "169.254.255.255"],
    ["172.16.0.0", "172.31.255.255"],
    ["192.0.0.0", "192.0.0.255"],
    ["192.0.2.0", "192.0.2.255"],
    ["192.88.99.0", "192.88.99.255"],
    ["192.168.0.0", "192.168.255.255"],
    ["198.18.0.0", "198.19.255.255"],
    ["198.51.100.0", "198.51.100.255"],
    ["203.0.113.0", "203.0.113.255"],
    ["224.0.0.0", "239.255.255.255"],
    ["240.0.0.0", "255.255.255.255"],
  ])("refuses the IPv4 range %s to %s", (first, last) => {
    expect(isPublicAddress(first)).toBe(false);
    expect(isPublicAddress(last)).toBe(false);
  });

  it.each([
    "9.255.255.255",
    "11.0.0.0",
    "100.63.255.255",
    "100.128.0.0",
    "126.255.255.255",
    "128.0.0.0",
    "169.253.255.255",
    "169.255.0.0",
    "172.15.255.255",
    "172.32.0.0",
    "192.167.255.255",
    "192.169.0.0",
    "223.255.255.255",
    "1.1.1.1",
    "93.184.216.34",
  ])("allows the public IPv4 address %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });

  it.each([
    ["the cloud metadata address", "169.254.169.254"],
    ["Azure's platform address", "168.63.129.16"],
    ["Azure's platform address, IPv4-mapped", "::ffff:168.63.129.16"],
    ["ISATAP around loopback", "2001:470:1f0b:1::5efe:127.0.0.1"],
    ["ISATAP around a private address", "2606:4700::0:5efe:10.0.0.5"],
    ["ISATAP around the metadata address, in hex", "2606:4700::5efe:a9fe:a9fe"],
    ["ISATAP with the universal bit set", "2606:4700::200:5efe:192.168.1.1"],
    ["IPv6 loopback", "::1"],
    ["the unspecified address", "::"],
    ["link-local", "fe80::1"],
    ["link-local with a zone", "fe80::1%eth0"],
    ["unique local", "fc00::1"],
    ["the IPv6 metadata address", "fd00:ec2::254"],
    ["site-local", "fec0::1"],
    ["multicast", "ff02::1"],
    ["IPv4-mapped loopback", "::ffff:127.0.0.1"],
    ["IPv4-mapped loopback in hex", "::ffff:7f00:1"],
    ["IPv4-mapped loopback written out", "0:0:0:0:0:ffff:7f00:1"],
    ["IPv4-mapped metadata", "::ffff:169.254.169.254"],
    ["IPv4-mapped private", "::ffff:10.0.0.5"],
    ["NAT64 loopback", "64:ff9b::7f00:1"],
    ["IPv4-compatible loopback", "::127.0.0.1"],
    ["6to4 loopback", "2002:7f00:1::"],
    ["Teredo", "2001::1"],
    ["IPv6 documentation", "2001:db8::1"],
    ["the newer IPv6 documentation range", "3fff:0fff::1"],
    ["an address outside global unicast", "4000::1"],
    ["discard-only", "100::1"],
  ])("refuses %s (%s)", (_label, ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it("allows the neighbours of Azure's platform address", () => {
    expect(isPublicAddress("168.63.129.15")).toBe(true);
    expect(isPublicAddress("168.63.129.17")).toBe(true);
  });

  it.each([
    "2606:4700:4700::1111",
    "2a00:1450:4001:81b::200e",
    "2001:4860:4860::8888",
    "::ffff:1.1.1.1",
    "3fff:1000::1",
    // ISATAP around a public IPv4 address, and an address that only looks like ISATAP.
    "2606:4700::5efe:93.184.216.34",
    "2606:4700::1:5efe:10.0.0.5",
  ])(
    "allows the public IPv6 address %s",
    (ip) => {
      expect(isPublicAddress(ip)).toBe(true);
    },
  );

  it.each(["", "example.com", "localhost", "127.1", "1.2.3", "[::1]", "999.1.1.1", " 1.1.1.1", "1.1.1.1/8"])(
    "refuses %j, which is not an IP address",
    (value) => {
      expect(isPublicAddress(value)).toBe(false);
    },
  );

  it("refuses values that are not strings", () => {
    expect(isPublicAddress(undefined as unknown as string)).toBe(false);
    expect(isPublicAddress(null as unknown as string)).toBe(false);
  });
});

describe("isSameAddress", () => {
  it("matches different spellings of one address", () => {
    expect(isSameAddress("1.2.3.4", "1.2.3.4")).toBe(true);
    expect(isSameAddress("::ffff:1.2.3.4", "1.2.3.4")).toBe(true);
    expect(isSameAddress("2606:4700:4700:0:0:0:0:1111", "2606:4700:4700::1111")).toBe(true);
    expect(isSameAddress("2606:4700:4700::1111", "2606:4700:4700::1111".toUpperCase())).toBe(true);
  });

  it("does not match different addresses or non-addresses", () => {
    expect(isSameAddress("1.2.3.4", "1.2.3.5")).toBe(false);
    expect(isSameAddress("2606:4700:4700::1111", "2606:4700:4700::1001")).toBe(false);
    expect(isSameAddress("nope", "nope")).toBe(false);
  });
});
