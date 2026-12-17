import { describe, expect, it } from "vitest";

import { readCapacitySettings } from "./settings";

// The capacity check's settings (USE-108). A wrong share is not replaced by
// the default, and only an https address is pinged.

describe("CAPACITY_SHARE", () => {
  it.each([
    [undefined, 80],
    ["", 80],
    ["  ", 80],
    ["50", 50],
    [" 75 ", 75],
    ["95", 95],
  ])("reads %j as %d", (value, share) => {
    expect(readCapacitySettings({ CAPACITY_SHARE: value }).share).toBe(share);
  });

  it.each(["49", "96", "100", "0", "080", "80.5", "8e1", "-80", "80%", "eighty", "0x50", "Infinity"])("refuses %j", (value) => {
    expect(readCapacitySettings({ CAPACITY_SHARE: value }).share).toBe("wrong");
  });
});

describe("CAPACITY_PING_URL", () => {
  it("is unset when blank", () => {
    expect(readCapacitySettings({}).ping).toBe("unset");
    expect(readCapacitySettings({ CAPACITY_PING_URL: " " }).ping).toBe("unset");
  });

  it("takes an https address", () => {
    const ping = readCapacitySettings({ CAPACITY_PING_URL: "https://hc-ping.example.com/0b0e7a52-6c1f-4c56-9a53-0d6f5a7f3c11" }).ping;
    expect(ping).toBeInstanceOf(URL);
    expect((ping as URL).href).toBe("https://hc-ping.example.com/0b0e7a52-6c1f-4c56-9a53-0d6f5a7f3c11");
  });

  it.each([
    "http://hc-ping.example.com/abc",
    "ftp://hc-ping.example.com/abc",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "hc-ping.example.com/abc",
    "https://user:secret@hc-ping.example.com/abc",
    "https://hc-ping.example.com/abc#part",
    `https://hc-ping.example.com/${"a".repeat(2050)}`,
  ])("refuses %s", (value) => {
    expect(readCapacitySettings({ CAPACITY_PING_URL: value }).ping).toBe("wrong");
  });
});
