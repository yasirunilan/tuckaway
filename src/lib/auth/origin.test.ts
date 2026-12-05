import { describe, expect, it } from "vitest";

import { isSameOrigin } from "./origin";

function request(headers: Record<string, string>): Request {
  return new Request("http://internal.invalid/api/capture", { method: "POST", headers });
}

describe("isSameOrigin", () => {
  it("accepts a request from the app's own pages", () => {
    expect(isSameOrigin(request({ host: "tuckaway.example", origin: "https://tuckaway.example" }))).toBe(true);
    expect(isSameOrigin(request({ host: "localhost:3000", origin: "http://localhost:3000" }))).toBe(true);
    expect(isSameOrigin(request({ host: "Tuckaway.Example", origin: "https://tuckaway.example" }))).toBe(true);
    expect(
      isSameOrigin(request({ host: "tuckaway.example", origin: "https://tuckaway.example", "sec-fetch-site": "same-origin" })),
    ).toBe(true);
  });

  it("uses the forwarded host when a proxy set one", () => {
    const headers = { host: "10.0.0.5:3000", "x-forwarded-host": "tuckaway.example", origin: "https://tuckaway.example" };
    expect(isSameOrigin(request(headers))).toBe(true);
    expect(isSameOrigin(request({ ...headers, "x-forwarded-host": "tuckaway.example, 10.0.0.5" }))).toBe(true);
    // The internal name is not the app's address once a proxy has named one.
    expect(isSameOrigin(request({ ...headers, origin: "http://10.0.0.5:3000" }))).toBe(false);
  });

  it("refuses a request with no Origin", () => {
    expect(isSameOrigin(request({ host: "tuckaway.example" }))).toBe(false);
    expect(isSameOrigin(request({ host: "tuckaway.example", origin: "" }))).toBe(false);
  });

  it.each([
    "https://evil.example",
    "https://tuckaway.example.evil.example",
    "https://evil.example/tuckaway.example",
    "https://sub.tuckaway.example",
    "https://tuckaway.example:8443",
    "https://tuckaway.example@evil.example",
    "null",
    "tuckaway.example",
    "//tuckaway.example",
    "file://tuckaway.example",
    "chrome-extension://tuckaway.example",
    "https://",
  ])("refuses the origin %s", (origin) => {
    expect(isSameOrigin(request({ host: "tuckaway.example", origin }))).toBe(false);
  });

  it("refuses when the browser itself says the request is not same-origin", () => {
    for (const site of ["cross-site", "same-site", "none", ""]) {
      expect(isSameOrigin(request({ host: "tuckaway.example", origin: "https://tuckaway.example", "sec-fetch-site": site }))).toBe(false);
    }
  });

  it("refuses when the request names no host to compare with", () => {
    expect(isSameOrigin(request({ origin: "https://tuckaway.example" }))).toBe(false);
  });
});
