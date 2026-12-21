import { describe, expect, it } from "vitest";

import { APP_CODE_PATH, appCodePathFor, decideRoute, GOOGLE_CALLBACK_PATH, GOOGLE_START_PATH, PUBLIC_PATHS, safeNextPath, SIGN_IN_PATH, signInAgainPathFor, signInPathFor, signUpPathFor, trailingSlashTarget } from "./routes";

describe("safeNextPath", () => {
  it.each([
    ["/", "/"],
    ["/items/1?x=1", "/items/1?x=1"],
    ["/search?q=a%20b", "/search?q=a%20b"],
    // USE-49: a fragment that names a section is kept, so "Sign in again" comes back to it.
    ["/settings#sign-in", "/settings#sign-in"],
    ["/items/1#notes", "/items/1#notes"],
    ["/settings?x=1#sign-in", "/settings?x=1#sign-in"],
    [`/settings#a${"b".repeat(39)}`, `/settings#a${"b".repeat(39)}`],
  ])("keeps the same-site path %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  // Any other fragment is dropped and the path kept: the fragment is never
  // sent to the server, and the page compares it with a fixed list.
  it.each([
    ["/settings#Sign-in", "/settings"],
    ["/settings#1sign-in", "/settings"],
    ["/settings#sign_in", "/settings"],
    ["/settings#sign-in/x", "/settings"],
    ["/settings#%3Cimg%3E", "/settings"],
    ["/settings#", "/settings"],
    ["/settings##sign-in", "/settings"],
    ["/settings#sign in", "/settings"],
    [`/settings#a${"b".repeat(40)}`, "/settings"],
    ["/items/1?x=1#'onload", "/items/1?x=1"],
  ])("drops the fragment of %s and keeps the path", (input, expected) => {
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
    // USE-49: nothing under the sign-in page is a place to land.
    ["the app-code step", "/sign-in/app-code"],
    ["the app-code step with its own next", "/sign-in/app-code?next=%2Fsettings"],
    ["the app-code step with a trailing slash", "/sign-in/app-code/"],
    ["an address under the sign-in page", "/sign-in/anything"],
    ["the app-code step with an encoded slash", "/sign-in%2Fapp-code"],
    ["the sign-in page with a fragment", "/sign-in#sign-in"],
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
    expect(decideRoute("/", "none")).toEqual({ action: "redirect", to: "/sign-in" });
  });

  // A device with a capture token has no session, so this is what it gets too.
  it("sends a signed-out visitor on the settings page to sign-in, and back to settings after", () => {
    expect(decideRoute("/settings", "none")).toEqual({ action: "redirect", to: "/sign-in?next=%2Fsettings" });
    expect(decideRoute("/settings", "complete")).toEqual({ action: "continue" });
  });

  it("sends a signed-out visitor on an unknown path to sign-in and remembers the path", () => {
    expect(decideRoute("/anything/at/all", "none", "?x=1")).toEqual({
      action: "redirect",
      to: "/sign-in?next=%2Fanything%2Fat%2Fall%3Fx%3D1",
    });
  });

  it("does not remember a path that would leave the site", () => {
    expect(decideRoute("//evil.example", "none")).toEqual({ action: "redirect", to: "/sign-in" });
  });

  it.each(["/api", "/api/x", "/api/items/1", "/api/export", "/api/export/items", "/api/export/links"])("answers a signed-out call to %s with 401, not a redirect", (path) => {
    expect(decideRoute(path, "none")).toEqual({ action: "unauthorized" });
  });

  it("does not treat a page that merely starts with /api as an endpoint", () => {
    expect(decideRoute("/apiary", "none").action).toBe("redirect");
  });

  it("lets a signed-out visitor open the sign-in page", () => {
    expect(decideRoute("/sign-in", "none")).toEqual({ action: "continue" });
    expect(decideRoute("/sign-in/", "none")).toEqual({ action: "continue" });
  });

  it("sends a signed-in user away from the sign-in page", () => {
    expect(decideRoute("/sign-in", "complete")).toEqual({ action: "redirect", to: "/" });
  });

  // USE-106: the create-account step, reached signed out like the sign-in page.
  it("lets a signed-out visitor open the create-account step, and sends a session away from it as from sign-in", () => {
    expect(decideRoute("/sign-in/create", "none")).toEqual({ action: "continue" });
    expect(decideRoute("/sign-in/create/", "none")).toEqual({ action: "continue" });
    expect(decideRoute("/sign-in/create", "none", "?next=%2Fshare")).toEqual({ action: "continue" });
    expect(decideRoute("/sign-in/create", "complete")).toEqual({ action: "redirect", to: "/" });
    expect(decideRoute("/sign-in/create", "email_code", "?next=%2Fsettings")).toEqual({ action: "redirect", to: `${APP_CODE_PATH}?next=%2Fsettings` });
  });

  it.each(["/sign-in/create/x", "/sign-in/created", "/sign-in/creat", "/x/sign-in/create"])("does not treat %s as public", (path) => {
    expect(decideRoute(path, "none").action).toBe("redirect");
  });

  it("builds the create-account address with next kept and nothing else", () => {
    expect(signUpPathFor("/")).toBe("/sign-in/create");
    expect(signUpPathFor("/share?id=x")).toBe("/sign-in/create?next=%2Fshare%3Fid%3Dx");
    expect(safeNextPath("/sign-in/create")).toBe("/");
  });

  it.each(["/sign-in-extra", "/sign-in/extra", "/sign-inn", "/x/sign-in"])(
    "does not treat %s as public",
    (path) => {
      expect(decideRoute(path, "none").action).toBe("redirect");
    },
  );

  // Look-alikes of the framework paths the proxy skips. If one reaches the gate it is just another page.
  it.each([
    "/_next/staticfoo",
    "/_next/imagefoo",
    "/favicon.icoX",
    "/favicon.ico/extra",
    "/apple-icon.pngx",
    "/apple-icon.png/extra",
    // The Android app's Digital Asset Links file (USE-74) and addresses like it.
    "/.well-known/assetlinks.jsonX",
    "/.well-known/assetlinks.json/extra",
    "/.well-known/other.json",
    "/.well-known",
    "/x/.well-known/assetlinks.json",
    "/%2Ewell-known/assetlinks.json",
    "/.well-known/assetlinks%2Ejson",
  ])(
    "sends a signed-out visitor on %s to sign-in",
    (path) => {
      expect(decideRoute(path, "none").action).toBe("redirect");
    },
  );

  // The worker trigger is called by a scheduler with a secret, not by a
  // signed-in browser, and checks its caller itself.
  it("lets the worker trigger through, signed out or signed in, with or without a query string", () => {
    expect(decideRoute("/api/worker/run", "none")).toEqual({ action: "continue" });
    expect(decideRoute("/api/worker/run", "none", "?x=1")).toEqual({ action: "continue" });
    expect(decideRoute("/api/worker/run", "complete")).toEqual({ action: "continue" });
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
    expect(decideRoute(path, "none")).not.toEqual({ action: "continue" });
  });

  it.each(["/api/worker/run/", "/api/worker/run/x", "/api/worker/runx", "/api/worker"])("answers %s with 401", (path) => {
    expect(decideRoute(path, "none")).toEqual({ action: "unauthorized" });
  });

  // USE-47: the daily backup's trigger, called by the scheduler with the
  // worker's secret, which it checks itself. Matched exactly.
  it("lets the backup trigger through, signed out or signed in, and nothing near it", () => {
    expect(decideRoute("/api/backup/run", "none")).toEqual({ action: "continue" });
    expect(decideRoute("/api/backup/run", "none", "?x=1")).toEqual({ action: "continue" });
    expect(decideRoute("/api/backup/run", "complete")).toEqual({ action: "continue" });
    for (const path of ["/api/backup", "/api/backup/", "/api/backup/run/", "/api/backup/run/x", "/api/backup/runx", "/api/backup/Run", "/api/backup/run%2F", "/api/backup//run", "/API/backup/run"]) {
      expect(decideRoute(path, "none"), path).not.toEqual({ action: "continue" });
    }
  });

  // Changed with USE-17: a device with a capture token has no session, so the
  // two capture endpoints are listed and check their caller themselves. A new
  // entry here removes the proxy's check from a path, so adding one must be a
  // deliberate change to this test.
  // Changed with USE-22: the share target's fallback, which reads nothing and
  // saves nothing, so a signed-out share is not replayed to the sign-in page.
  // Changed with USE-119: the two steps of "Continue with Google", which are
  // reached signed out.
  // Changed with USE-106: the create-account step, reached signed out.
  // Changed with USE-173: the background clear of the picture cache, called
  // by the sign-in pages signed out, which reads nothing.
  // Changed with USE-47: the backup trigger, which checks the worker's secret.
  // Changed with USE-162: Sign out, which reads the session itself and
  // accepts only a post from the app's own page.
  it("lists exactly the sign-in page, the create-account step, Google's start and return, the worker and backup triggers, the two capture endpoints, the share target's fallback, the picture-cache clear and Sign out as public", () => {
    expect(PUBLIC_PATHS).toEqual([
      "/sign-in",
      "/sign-in/create",
      "/sign-in/google",
      "/sign-in/google/callback",
      "/api/worker/run",
      "/api/backup/run",
      "/api/capture",
      "/api/capture/upload",
      "/share-target",
      "/api/session/clear-cache",
      "/api/sign-out",
    ]);
  });

  // USE-173: matched exactly, as every endpoint is, so nothing beside it or
  // under it, and not /api/session itself, gets past the gate signed out.
  it("lets a signed-out caller through to the picture-cache clear and nothing near it", () => {
    expect(decideRoute("/api/session/clear-cache", "none")).toEqual({ action: "continue" });
    for (const path of ["/api/session", "/api/session/clear-cache/x", "/api/session/clear-cachex", "/api/session/clear-cache/"]) expect(decideRoute(path, "none"), path).toEqual({ action: "unauthorized" });
  });

  // USE-119. Both are reached by any visitor: the start sends a signed-in one
  // home itself, and the return writes a new session whoever arrives.
  it.each([GOOGLE_START_PATH, GOOGLE_CALLBACK_PATH])("lets every kind of visitor through to %s", (path) => {
    expect(decideRoute(path, "none")).toEqual({ action: "continue" });
    expect(decideRoute(path, "none", "?code=x")).toEqual({ action: "continue" });
    expect(decideRoute(path, "complete")).toEqual({ action: "continue" });
    expect(decideRoute(path, "email_code")).toEqual({ action: "continue" });
  });

  it.each([
    "/sign-in/googlex",
    "/sign-in/Google",
    "/sign-in/google/x",
    "/sign-in/google/callbacks",
    "/sign-in/google/callback/x",
    "/sign-in/google/Callback",
    "/sign-in/google%2Fcallback",
    "/sign-in%2Fgoogle",
    "/sign-in/google/callback/..",
    "/sign-in//google",
    "/x/sign-in/google",
  ])("still sends a signed-out visitor on %s, which only looks like a Google step, to sign-in", (path) => {
    expect(decideRoute(path, "none")).toEqual({ action: "redirect", to: expect.stringMatching(/^\/sign-in(\?|$)/) });
    expect(decideRoute(path, "email_code").action).toBe("redirect");
  });

  it("never sends anyone to a Google step after sign-in", () => {
    expect(safeNextPath(GOOGLE_START_PATH)).toBe("/");
    expect(safeNextPath(`${GOOGLE_CALLBACK_PATH}?code=x`)).toBe("/");
    expect(safeNextPath("/sign-in/google%2Fcallback")).toBe("/");
    expect(safeNextPath("/sign-in%2Fgoogle")).toBe("/");
  });

  it("lets a share target POST through signed out, so it is not replayed to sign-in", () => {
    expect(decideRoute("/share-target", "none")).toEqual({ action: "continue" });
    expect(decideRoute("/share-target", "complete")).toEqual({ action: "continue" });
  });

  it.each(["/share-targets", "/share-target/x", "/x/share-target", "/Share-target"])("still sends a signed-out visitor on %s to sign-in", (path) => {
    expect(decideRoute(path, "none")).toEqual({ action: "redirect", to: expect.stringMatching(/^\/sign-in/) });
  });

  it("keeps the share page gated, and its share id through sign-in", () => {
    const id = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
    expect(decideRoute("/share", "none", `?id=${id}`)).toEqual({ action: "redirect", to: `/sign-in?next=${encodeURIComponent(`/share?id=${id}`)}` });
    expect(safeNextPath(`/share?id=${id}`)).toBe(`/share?id=${id}`);
    expect(decideRoute("/share", "complete", `?id=${id}`)).toEqual({ action: "continue" });
  });

  it("never sends the owner to the share target's fallback after sign-in", () => {
    expect(safeNextPath("/share-target")).toBe("/");
  });

  it.each(["/api/capture", "/api/capture/upload"])(
    "lets %s through, signed out or signed in, with or without a query string",
    (path) => {
      expect(decideRoute(path, "none")).toEqual({ action: "continue" });
      expect(decideRoute(path, "none", "?x=1")).toEqual({ action: "continue" });
      expect(decideRoute(path, "complete")).toEqual({ action: "continue" });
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
    expect(decideRoute(path, "none")).toEqual(path.startsWith("/api/") ? { action: "unauthorized" } : { action: "redirect", to: expect.stringMatching(/^\/sign-in/) });
  });

  it("never sends the owner to a capture endpoint after sign-in", () => {
    expect(safeNextPath("/api/capture")).toBe("/");
    expect(safeNextPath("/api/capture/upload")).toBe("/");
  });

  it("never sends the owner to the worker trigger after sign-in", () => {
    expect(safeNextPath("/api/worker/run")).toBe("/");
  });

  it.each(["/", "/items/1", "/api/x"])("lets a signed-in user through to %s", (path) => {
    expect(decideRoute(path, "complete")).toEqual({ action: "continue" });
  });
});

// USE-49: a session that has given only the email code, on an account with an
// authenticator app, reaches the app-code step and the public paths, and
// nothing else. The proxy passes it on to a public path without its cookies.
describe("decideRoute for a session that has given only the email code", () => {
  it.each([
    ["/", APP_CODE_PATH],
    ["/settings", `${APP_CODE_PATH}?next=%2Fsettings`],
    ["/items/1", `${APP_CODE_PATH}?next=%2Fitems%2F1`],
    ["/import", `${APP_CODE_PATH}?next=%2Fimport`],
    ["/export", `${APP_CODE_PATH}?next=%2Fexport`],
    ["/anything/at/all", `${APP_CODE_PATH}?next=%2Fanything%2Fat%2Fall`],
  ])("sends the page %s to the app-code step, remembering it", (path, to) => {
    expect(decideRoute(path, "email_code")).toEqual({ action: "redirect", to });
  });

  it("keeps a share's id through the app-code step", () => {
    const id = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
    expect(decideRoute("/share", "email_code", `?id=${id}`)).toEqual({ action: "redirect", to: `${APP_CODE_PATH}?next=${encodeURIComponent(`/share?id=${id}`)}` });
  });

  it("sends the sign-in page to the app-code step, with the sign-in's own next", () => {
    expect(decideRoute("/sign-in", "email_code")).toEqual({ action: "redirect", to: APP_CODE_PATH });
    expect(decideRoute("/sign-in", "email_code", "?next=%2Fsettings")).toEqual({ action: "redirect", to: `${APP_CODE_PATH}?next=%2Fsettings` });
    expect(decideRoute("/sign-in", "email_code", "?next=https%3A%2F%2Fevil.example")).toEqual({ action: "redirect", to: APP_CODE_PATH });
  });

  it.each(["/api/items", "/api/items/1", "/api/search", "/api/session", "/api/export", "/api/export/items", "/api/export/links", "/api/imports", "/api", "/api/x"])(
    "answers the endpoint %s with 401",
    (path) => {
      expect(decideRoute(path, "email_code")).toEqual({ action: "unauthorized" });
    },
  );

  it.each(["/api/capture", "/api/capture/upload", "/api/worker/run", "/api/backup/run", "/share-target", "/sign-in/google", "/sign-in/google/callback"])("passes the public path %s on (without the session's cookies, in the proxy)", (path) => {
    expect(decideRoute(path, "email_code")).toEqual({ action: "continue" });
  });

  it("lets it into the app-code step, and only it", () => {
    expect(decideRoute(APP_CODE_PATH, "email_code")).toEqual({ action: "continue" });
    expect(decideRoute(APP_CODE_PATH, "email_code", "?next=%2Fsettings")).toEqual({ action: "continue" });
  });

  it("does not let a look-alike of the app-code step through", () => {
    for (const path of ["/sign-in/app-codes", "/sign-in/app-code/x", "/sign-in/App-code", "/sign-in/app-code%2Fx"]) {
      expect(decideRoute(path, "email_code").action, path).toBe("redirect");
    }
  });

  it("sends an address that cannot be decoded to the app-code step, as a signed-out visitor is sent to sign-in", () => {
    expect(decideRoute("/%zz", "email_code")).toEqual({ action: "redirect", to: APP_CODE_PATH });
    expect(decideRoute("/api/%zz", "email_code")).toEqual({ action: "unauthorized" });
  });
});

// USE-162: a session whose refresh was refused or got no answer is kept, and
// the proxy answers "busy" in place of what was asked for. Nothing goes to
// sign-in, whatever the address.
describe("decideRoute while busy", () => {
  it.each(["/", "/settings", "/items/1", "/share", "/import", "/export", "/anything/at/all", SIGN_IN_PATH, "/sign-in/create", APP_CODE_PATH, GOOGLE_START_PATH, GOOGLE_CALLBACK_PATH])(
    "answers the page %s with the busy page",
    (path) => {
      expect(decideRoute(path, "session_busy")).toEqual({ action: "busy", kind: "page" });
      expect(decideRoute(path, "session_busy", "?next=%2Fsettings")).toEqual({ action: "busy", kind: "page" });
    },
  );

  it.each(["/api/items", "/api/search", "/api/session", "/api/items/1/image", "/api/export", "/api/imports", "/api/nothing", "/api"])("answers the endpoint %s with the busy 503", (path) => {
    expect(decideRoute(path, "session_busy")).toEqual({ action: "busy", kind: "api" });
  });

  it("leaves the capture endpoints to the proxy, which passes a token on", () => {
    expect(decideRoute("/api/capture", "session_busy")).toEqual({ action: "busy", kind: "capture" });
    expect(decideRoute("/api/capture/upload", "session_busy")).toEqual({ action: "busy", kind: "capture" });
  });

  it.each(["/api/sign-out", "/api/worker/run", "/api/backup/run", "/share-target", "/api/session/clear-cache"])("passes %s on", (path) => {
    expect(decideRoute(path, "session_busy")).toEqual({ action: "continue" });
  });

  it("matches the endpoints exactly, as the public list does", () => {
    expect(decideRoute("/api/sign-out/", "session_busy")).toEqual({ action: "busy", kind: "api" });
    expect(decideRoute("/api/sign-outx", "session_busy")).toEqual({ action: "busy", kind: "api" });
    expect(decideRoute("/api/capturex", "session_busy")).toEqual({ action: "busy", kind: "api" });
  });

  it("answers an address no route can have as today", () => {
    expect(decideRoute("/%zz", "session_busy")).toEqual({ action: "not_found", api: false });
    expect(decideRoute("/api/%zz", "session_busy")).toEqual({ action: "not_found", api: true });
    expect(decideRoute("/_not-found", "session_busy")).toEqual({ action: "not_found", api: false });
  });
});

describe("decideRoute for the app-code step itself", () => {
  it("sends a complete session on to where the sign-in was leading, or home", () => {
    expect(decideRoute(APP_CODE_PATH, "complete")).toEqual({ action: "redirect", to: "/" });
    expect(decideRoute(APP_CODE_PATH, "complete", "?next=%2Fsettings%23sign-in")).toEqual({ action: "redirect", to: "/settings#sign-in" });
    expect(decideRoute(APP_CODE_PATH, "complete", "?next=%2F%2Fevil.example")).toEqual({ action: "redirect", to: "/" });
  });

  it("sends a visitor with no session to the email step, keeping where it leads", () => {
    expect(decideRoute(APP_CODE_PATH, "none")).toEqual({ action: "redirect", to: SIGN_IN_PATH });
    expect(decideRoute(APP_CODE_PATH, "none", "?next=%2Fsettings")).toEqual({ action: "redirect", to: `${SIGN_IN_PATH}?next=%2Fsettings` });
    expect(decideRoute(APP_CODE_PATH, "none", `?next=${encodeURIComponent(APP_CODE_PATH)}`)).toEqual({ action: "redirect", to: SIGN_IN_PATH });
  });

  it("is not a public path", () => {
    expect(PUBLIC_PATHS).not.toContain(APP_CODE_PATH);
  });

  it("builds both steps' addresses from a checked next", () => {
    expect(signInPathFor("/")).toBe(SIGN_IN_PATH);
    expect(signInPathFor("/settings#sign-in")).toBe(`${SIGN_IN_PATH}?next=%2Fsettings%23sign-in`);
    // After "Use a different account" or "Start again", the email field takes focus.
    expect(signInAgainPathFor("/")).toBe(`${SIGN_IN_PATH}?again=1`);
    expect(signInAgainPathFor("/settings#sign-in")).toBe(`${SIGN_IN_PATH}?next=%2Fsettings%23sign-in&again=1`);
    expect(decideRoute(SIGN_IN_PATH, "none", "?next=%2Fsettings&again=1")).toEqual({ action: "continue" });
    expect(decideRoute(SIGN_IN_PATH, "email_code", "?next=%2Fsettings&again=1")).toEqual({ action: "redirect", to: `${APP_CODE_PATH}?next=%2Fsettings` });
    expect(appCodePathFor("/")).toBe(APP_CODE_PATH);
    expect(appCodePathFor("/share?id=x")).toBe(`${APP_CODE_PATH}?next=%2Fshare%3Fid%3Dx`);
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
    expect(decideRoute(path, "complete")).toEqual({ action: "not_found", api: false });
  });

  it.each(["/_not-found", "/_global-error"])("a signed-out %s is sent to sign-in like any address", (path) => {
    expect(decideRoute(path, "none")).toEqual({ action: "redirect", to: `${SIGN_IN_PATH}?next=${encodeURIComponent(path)}` });
  });

  it.each(["/_not-found-x", "/x/_not-found", "/_global-errors", "/not-found"])("%s is passed on", (path) => {
    expect(decideRoute(path, "complete")).toEqual({ action: "continue" });
  });
});
