import { describe, expect, it } from "vitest";

import { isSameOrigin } from "./origin";

/** A request as the app receives it behind its proxy: the address is the server's own, and the proxy names the scheme in the headers. */
function request(headers: Record<string, string>, url = "http://internal.invalid/api/capture"): Request {
  return new Request(url, { method: "POST", headers });
}

// The scheme the request reached the app on, as Vercel sends it, and as
// Next.js sets it itself for `next dev` and `next start` on this computer.
const HTTPS = { "x-forwarded-proto": "https" };
const HTTP = { "x-forwarded-proto": "http" };

describe("isSameOrigin", () => {
  it("accepts a request from the app's own pages", () => {
    expect(isSameOrigin(request({ host: "tuckaway.example", ...HTTPS, origin: "https://tuckaway.example" }))).toBe(true);
    expect(isSameOrigin(request({ host: "localhost:3000", ...HTTP, origin: "http://localhost:3000" }))).toBe(true);
    expect(isSameOrigin(request({ host: "Tuckaway.Example", ...HTTPS, origin: "https://tuckaway.example" }))).toBe(true);
    expect(
      isSameOrigin(request({ host: "tuckaway.example", ...HTTPS, origin: "https://tuckaway.example", "sec-fetch-site": "same-origin" })),
    ).toBe(true);
  });

  it("uses the forwarded host when a proxy set one", () => {
    const headers = { host: "10.0.0.5:3000", "x-forwarded-host": "tuckaway.example", ...HTTPS, origin: "https://tuckaway.example" };
    expect(isSameOrigin(request(headers))).toBe(true);
    expect(isSameOrigin(request({ ...headers, "x-forwarded-host": "tuckaway.example, 10.0.0.5" }))).toBe(true);
    // The internal name is not the app's address once a proxy has named one.
    expect(isSameOrigin(request({ ...headers, origin: "http://10.0.0.5:3000" }))).toBe(false);
    expect(isSameOrigin(request({ ...headers, origin: "https://10.0.0.5:3000" }))).toBe(false);
  });

  // USE-182: a page on `http://` the app's own host is another origin.
  it("refuses the app's own host and port on the other scheme", () => {
    expect(isSameOrigin(request({ host: "tuckaway.example", ...HTTPS, origin: "http://tuckaway.example" }))).toBe(false);
    expect(isSameOrigin(request({ host: "tuckaway.example:8443", ...HTTPS, origin: "http://tuckaway.example:8443" }))).toBe(false);
    expect(isSameOrigin(request({ host: "10.0.0.5:3000", "x-forwarded-host": "tuckaway.example", ...HTTPS, origin: "http://tuckaway.example" }))).toBe(false);
    // And the other way round, for the app on this computer.
    expect(isSameOrigin(request({ host: "localhost:3000", ...HTTP, origin: "https://localhost:3000" }))).toBe(false);
  });

  it("reads the scheme from X-Forwarded-Proto, and from the request's own address when that is missing", () => {
    // The forwarded scheme wins over the server's own address.
    expect(isSameOrigin(request({ host: "tuckaway.example", ...HTTPS, origin: "https://tuckaway.example" }, "http://internal.invalid/x"))).toBe(true);
    expect(isSameOrigin(request({ host: "tuckaway.example", ...HTTP, origin: "https://tuckaway.example" }, "https://tuckaway.example/x"))).toBe(false);
    // The first of a list, in any case, as Next.js reads it.
    expect(isSameOrigin(request({ host: "tuckaway.example", "x-forwarded-proto": "https, http", origin: "https://tuckaway.example" }))).toBe(true);
    expect(isSameOrigin(request({ host: "tuckaway.example", "x-forwarded-proto": "HTTPS", origin: "https://tuckaway.example" }))).toBe(true);
    // Anything but http or https names no scheme the app serves.
    for (const scheme of ["wss", "ftp", "https:", "http https"]) {
      expect(isSameOrigin(request({ host: "tuckaway.example", "x-forwarded-proto": scheme, origin: "https://tuckaway.example" }, "https://tuckaway.example/x"))).toBe(false);
    }
    // No forwarded scheme: the request's own address says.
    expect(isSameOrigin(request({ host: "tuckaway.example", origin: "https://tuckaway.example" }, "https://tuckaway.example/x"))).toBe(true);
    expect(isSameOrigin(request({ host: "tuckaway.example", origin: "http://tuckaway.example" }, "https://tuckaway.example/x"))).toBe(false);
    expect(isSameOrigin(request({ host: "localhost:3000", origin: "http://localhost:3000" }, "http://localhost:3000/x"))).toBe(true);
  });

  it("refuses bare headers that name no scheme, as a server function passes them", () => {
    const page = { host: "tuckaway.example", origin: "https://tuckaway.example", "sec-fetch-site": "same-origin" };
    expect(isSameOrigin({ headers: new Headers(page) })).toBe(false);
    expect(isSameOrigin({ headers: new Headers({ ...page, ...HTTPS }) })).toBe(true);
    expect(isSameOrigin({ headers: new Headers({ ...page, ...HTTP }) })).toBe(false);
  });

  it("refuses a request with no Origin", () => {
    expect(isSameOrigin(request({ host: "tuckaway.example", ...HTTPS }))).toBe(false);
    expect(isSameOrigin(request({ host: "tuckaway.example", ...HTTPS, origin: "" }))).toBe(false);
  });

  it.each([
    "https://evil.example",
    "https://tuckaway.example.evil.example",
    "https://evil.example/tuckaway.example",
    "https://sub.tuckaway.example",
    "https://tuckaway.example:8443",
    "https://tuckaway.example@evil.example",
    "http://tuckaway.example",
    "null",
    "tuckaway.example",
    "//tuckaway.example",
    "file://tuckaway.example",
    "chrome-extension://tuckaway.example",
    "https://",
  ])("refuses the origin %s", (origin) => {
    expect(isSameOrigin(request({ host: "tuckaway.example", ...HTTPS, origin }))).toBe(false);
  });

  it("refuses when the browser itself says the request is not same-origin", () => {
    for (const site of ["cross-site", "same-site", "none", ""]) {
      expect(isSameOrigin(request({ host: "tuckaway.example", ...HTTPS, origin: "https://tuckaway.example", "sec-fetch-site": site }))).toBe(false);
    }
  });

  it("refuses when the request names no host to compare with", () => {
    expect(isSameOrigin(request({ ...HTTPS, origin: "https://tuckaway.example" }))).toBe(false);
  });
});
