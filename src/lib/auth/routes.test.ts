import { describe, expect, it } from "vitest";

import { decideRoute, PUBLIC_PATHS, safeNextPath, SIGN_IN_PATH, trailingSlashTarget } from "./routes";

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
  it("sends a signed-out visitor on the home page to sign-in", () => {
    expect(decideRoute("/", false)).toEqual({ action: "redirect", to: "/sign-in" });
  });

  // A device with a capture token has no session, so this is what it gets too.
  it("sends a signed-out visitor on the settings page to sign-in, and back to settings after", () => {
    expect(decideRoute("/settings", false)).toEqual({ action: "redirect", to: "/sign-in?next=%2Fsettings" });
    expect(decideRoute("/settings", true)).toEqual({ action: "continue" });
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

  it.each(["/api", "/api/x", "/api/items/1", "/api/export", "/api/export/items", "/api/export/links"])("answers a signed-out call to %s with 401, not a redirect", (path) => {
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

  // The worker trigger is called by a scheduler with a secret, not by a
  // signed-in browser, and checks its caller itself.
  it("lets the worker trigger through, signed out or signed in, with or without a query string", () => {
    expect(decideRoute("/api/worker/run", false)).toEqual({ action: "continue" });
    expect(decideRoute("/api/worker/run", false, "?x=1")).toEqual({ action: "continue" });
    expect(decideRoute("/api/worker/run", true)).toEqual({ action: "continue" });
  });

  it.each([
    "/api/worker/run/",
    "/api/worker/run/x",
    "/api/worker/runx",
    "/api/worker",
    "/api/worker/",
    "/api/worker/Run",
    "/api/worker/run%2F",
    "/api/worker//run",
    "/API/worker/run",
  ])("still answers 401 for %s, which only looks like the worker trigger", (path) => {
    expect(decideRoute(path, false)).not.toEqual({ action: "continue" });
  });

  it.each(["/api/worker/run/", "/api/worker/run/x", "/api/worker/runx", "/api/worker"])("answers %s with 401", (path) => {
    expect(decideRoute(path, false)).toEqual({ action: "unauthorized" });
  });

  // Changed with USE-17: a device with a capture token has no session, so the
  // two capture endpoints are listed and check their caller themselves. A new
  // entry here removes the proxy's check from a path, so adding one must be a
  // deliberate change to this test.
  // Changed with USE-22: the share target's fallback, which reads nothing and
  // saves nothing, so a signed-out share is not replayed to the sign-in page.
  it("lists exactly the sign-in page, the worker trigger, the two capture endpoints and the share target's fallback as public", () => {
    expect(PUBLIC_PATHS).toEqual(["/sign-in", "/api/worker/run", "/api/capture", "/api/capture/upload", "/share-target"]);
  });

  it("lets a share target POST through signed out, so it is not replayed to sign-in", () => {
    expect(decideRoute("/share-target", false)).toEqual({ action: "continue" });
    expect(decideRoute("/share-target", true)).toEqual({ action: "continue" });
  });

  it.each(["/share-targets", "/share-target/x", "/x/share-target", "/Share-target"])("still sends a signed-out visitor on %s to sign-in", (path) => {
    expect(decideRoute(path, false)).toEqual({ action: "redirect", to: expect.stringMatching(/^\/sign-in/) });
  });

  it("keeps the share page gated, and its share id through sign-in", () => {
    const id = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
    expect(decideRoute("/share", false, `?id=${id}`)).toEqual({ action: "redirect", to: `/sign-in?next=${encodeURIComponent(`/share?id=${id}`)}` });
    expect(safeNextPath(`/share?id=${id}`)).toBe(`/share?id=${id}`);
    expect(decideRoute("/share", true, `?id=${id}`)).toEqual({ action: "continue" });
  });

  it("never sends the owner to the share target's fallback after sign-in", () => {
    expect(safeNextPath("/share-target")).toBe("/");
  });

  it.each(["/api/capture", "/api/capture/upload"])(
    "lets %s through, signed out or signed in, with or without a query string",
    (path) => {
      expect(decideRoute(path, false)).toEqual({ action: "continue" });
      expect(decideRoute(path, false, "?x=1")).toEqual({ action: "continue" });
      expect(decideRoute(path, true)).toEqual({ action: "continue" });
    },
  );

  it.each([
    "/api/capture/",
    "/api/capture/upload/",
    "/api/capture/upload/x",
    "/api/capture/uploads",
    "/api/capture/x",
    "/api/capturex",
    "/api/capture/Upload",
    "/api/Capture",
    "/API/capture",
    "/api//capture",
    "/api/capture%2Fupload",
    "/api/capture/..",
    "/api/capture/../items",
    "/api/items",
  ])("still turns a signed-out caller away from %s, which only looks like a capture endpoint", (path) => {
    // 401 for an endpoint; a path in capitals is not an endpoint and is sent to sign-in.
    expect(decideRoute(path, false)).toEqual(path.startsWith("/api/") ? { action: "unauthorized" } : { action: "redirect", to: expect.stringMatching(/^\/sign-in/) });
  });

  it("never sends the owner to a capture endpoint after sign-in", () => {
    expect(safeNextPath("/api/capture")).toBe("/");
    expect(safeNextPath("/api/capture/upload")).toBe("/");
  });

  it("never sends the owner to the worker trigger after sign-in", () => {
    expect(safeNextPath("/api/worker/run")).toBe("/");
  });

  it.each(["/", "/items/1", "/api/x"])("lets a signed-in user through to %s", (path) => {
    expect(decideRoute(path, true)).toEqual({ action: "continue" });
  });
});

describe("trailingSlashTarget", () => {
  it.each([
    ["/sign-in/", "/sign-in"],
    ["/items/x//", "/items/x"],
    ["/api/items/", "/api/items"],
    ["//", "/"],
    ["//evil.example/", "//evil.example"],
    ["/%zz/", "/%zz"],
  ])("takes the trailing slashes off %s", (path, expected) => {
    expect(trailingSlashTarget(path)).toBe(expected);
  });

  it.each(["/", "/sign-in", "/items/x", "/a/b.c"])("leaves %s alone", (path) => {
    expect(trailingSlashTarget(path)).toBeNull();
  });
});

describe("the addresses of Next.js's prebuilt not-found and error pages", () => {
  // Served from the build, cacheable and without the nonce: never passed on.
  it.each(["/_not-found", "/_not-found/", "/_global-error", "/_global-error/", "/%5Fnot-found", "/_global%2Derror"])("a signed-in %s gets the not-found answer", (path) => {
    expect(decideRoute(path, true)).toEqual({ action: "not_found", api: false });
  });

  it.each(["/_not-found", "/_global-error"])("a signed-out %s is sent to sign-in like any address", (path) => {
    expect(decideRoute(path, false)).toEqual({ action: "redirect", to: `${SIGN_IN_PATH}?next=${encodeURIComponent(path)}` });
  });

  it.each(["/_not-found-x", "/x/_not-found", "/_global-errors", "/not-found"])("%s is passed on", (path) => {
    expect(decideRoute(path, true)).toEqual({ action: "continue" });
  });
});
