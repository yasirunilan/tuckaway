import { describe, expect, it } from "vitest";

import { decideRoute, PUBLIC_PATHS, safeNextPath } from "./routes";

describe("safeNextPath", () => {
  it.each([
    ["/", "/"],
    ["/items/1?x=1", "/items/1?x=1"],
    ["/search?q=a%20b", "/search?q=a%20b"],
    ["/items/1#notes", "/items/1"],
  ])("keeps the same-site path %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it.each([
    ["another site without a scheme", "//evil.example"],
    ["a backslash host", "/\\evil.example"],
    ["two backslashes", "/\\\\evil.example"],
    ["a full address", "https://evil.example"],
    ["a script address", "javascript:alert(1)"],
    ["a relative path", "items/1"],
    ["the sign-in page", "/sign-in"],
    ["the sign-in page with a query", "/sign-in?next=/"],
    ["the sign-in page with a trailing slash", "/sign-in/"],
    ["an empty string", ""],
    ["a tab", "/\t/evil.example"],
    ["a line break", "/items\n/1"],
    ["a null byte", "/items\u0000"],
    ["an encoded double slash", "/%2F%2Fevil.example"],
    ["an encoded leading slash", "/%2Fevil.example"],
    ["an encoded backslash", "/%5Cevil.example"],
    ["an encoded line break", "/items%0a"],
    ["a broken encoding", "/%E0%A4%A"],
    ["a double slash further in", "/items//evil.example"],
    ["a very long path", `/${"a".repeat(3000)}`],
  ])("sends %s to the home page", (_name, input) => {
    expect(safeNextPath(input)).toBe("/");
  });

  it.each([undefined, null, 7, {}, ["/items"]])("sends a non-string (%j) to the home page", (input) => {
    expect(safeNextPath(input)).toBe("/");
  });

  it("never returns anything that resolves to another site", () => {
    const inputs = ["//evil.example", "/\\evil.example", "/%2F%2Fevil.example", "https://evil.example", "/ok"];
    for (const input of inputs) {
      expect(new URL(safeNextPath(input), "https://tuckaway.example").origin).toBe("https://tuckaway.example");
    }
  });
});

describe("decideRoute", () => {
  it("has only the sign-in page on the public list", () => {
    expect(PUBLIC_PATHS).toEqual(["/sign-in"]);
  });

  it("sends a signed-out visitor on the home page to sign-in", () => {
    expect(decideRoute("/", false)).toEqual({ action: "redirect", to: "/sign-in" });
  });

  it("sends a signed-out visitor on an unknown path to sign-in and remembers the path", () => {
    expect(decideRoute("/anything/at/all", false, "?x=1")).toEqual({
      action: "redirect",
      to: "/sign-in?next=%2Fanything%2Fat%2Fall%3Fx%3D1",
    });
  });

  it("does not remember a path that would leave the site", () => {
    expect(decideRoute("//evil.example", false)).toEqual({ action: "redirect", to: "/sign-in" });
  });

  it.each(["/api", "/api/x", "/api/items/1"])("answers a signed-out call to %s with 401, not a redirect", (path) => {
    expect(decideRoute(path, false)).toEqual({ action: "unauthorized" });
  });

  it("does not treat a page that merely starts with /api as an endpoint", () => {
    expect(decideRoute("/apiary", false).action).toBe("redirect");
  });

  it("lets a signed-out visitor open the sign-in page", () => {
    expect(decideRoute("/sign-in", false)).toEqual({ action: "continue" });
    expect(decideRoute("/sign-in/", false)).toEqual({ action: "continue" });
  });

  it("sends a signed-in user away from the sign-in page", () => {
    expect(decideRoute("/sign-in", true)).toEqual({ action: "redirect", to: "/" });
  });

  it.each(["/sign-in-extra", "/sign-in/extra", "/sign-inn", "/x/sign-in"])(
    "does not treat %s as public",
    (path) => {
      expect(decideRoute(path, false).action).toBe("redirect");
    },
  );

  // Look-alikes of the framework paths the proxy skips. If one reaches the gate it is just another page.
  it.each(["/_next/staticfoo", "/_next/imagefoo", "/favicon.icoX", "/favicon.ico/extra"])(
    "sends a signed-out visitor on %s to sign-in",
    (path) => {
      expect(decideRoute(path, false).action).toBe("redirect");
    },
  );

  it("keeps the worker endpoint behind the gate until it is listed on purpose", () => {
    expect(decideRoute("/api/worker/run", false)).toEqual({ action: "unauthorized" });
  });

  it.each(["/", "/items/1", "/api/x"])("lets a signed-in user through to %s", (path) => {
    expect(decideRoute(path, true)).toEqual({ action: "continue" });
  });
});
