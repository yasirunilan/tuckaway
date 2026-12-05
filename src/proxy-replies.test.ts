import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The replies the proxy makes itself: what they say, and that none of them is
// for a cache. The session check is replaced, so nothing here needs a network.

const session = { signedIn: false };

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getClaims: async () => (session.signedIn ? { data: { claims: { sub: "7f3f2d0e-6c56-4f0e-9d53-0f6a5c1f2b11" } }, error: null } : { data: null, error: null }),
    },
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-publishable-key";

const { proxy, config } = await import("./proxy");
const { NOT_FOUND_BODY, NOT_FOUND_PATH, PUBLIC_PATHS, UNAUTHORIZED_BODY } = await import("./lib/auth/routes");
const { unstable_doesMiddlewareMatch } = await import("next/experimental/testing/server");

const ORIGIN = "http://localhost:3000";
const NO_STORE = "private, no-store";
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const BROKEN = ["%zz", "%", "%ff%fe", "%c0%ae%c0%ae", "%e0%a4%a", "a%2", "%u0041"];

/** Every address pattern the app has, read from the route files, so a new route is covered without being listed. */
function routePatterns(): string[] {
  const root = fileURLToPath(new URL("./app", import.meta.url));
  const found: string[] = [];
  const walk = (folder: string, path: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const group = entry.name.startsWith("(") && entry.name.endsWith(")");
        walk(`${folder}/${entry.name}`, group ? path : `${path}/${entry.name}`);
      } else if (entry.name === "page.tsx" || entry.name === "route.ts") {
        found.push(path || "/");
      }
    }
  };
  walk(root, "");
  return found.sort();
}

const PATTERNS = routePatterns();
/** Each route with a broken escape in the place of every parameter, and after every route. */
const BROKEN_PATHS = [
  ...new Set(
    BROKEN.flatMap((escape) => [
      ...PATTERNS.filter((pattern) => pattern.includes("[")).map((pattern) => pattern.replace(/\[[^\]]+\]/g, escape)),
      ...PATTERNS.map((pattern) => `${pattern === "/" ? "" : pattern.replace(/\[[^\]]+\]/g, "x")}/${escape}`),
      `/api/${escape}`,
      `/${escape}/api/items`,
      `/_next/${escape}`,
    ]),
  ),
];

const ask = (path: string, method = "GET") => proxy(new NextRequest(new URL(path, ORIGIN), { method }));
const passedOn = (response: Response) => response.headers.get("x-middleware-next") === "1";
const whole = async (response: Response) => ({ status: response.status, headers: [...response.headers].sort(), body: await response.text() });

beforeEach(() => {
  session.signedIn = false;
});

describe("the route list this file reads", () => {
  it("holds the pages and endpoints of the app", () => {
    expect(PATTERNS).toEqual(expect.arrayContaining(["/", "/sign-in", "/items/[id]", "/api/items", "/api/items/[id]", "/api/items/[id]/text", "/api/items/[id]/image-link", "/api/capture"]));
    expect(BROKEN_PATHS).toEqual(expect.arrayContaining(["/api/items/%zz", "/api/items/%zz/text", "/api/items/%zz/image-link", "/items/%zz", "/api/capture/%zz", "/sign-in/%", "/%c0%ae%c0%ae"]));
  });

  it.each(BROKEN_PATHS)("the proxy runs on %s", (path) => {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true);
  });
});

describe("a reply the proxy makes itself is never for a cache", () => {
  const concrete = PATTERNS.map((pattern) => pattern.replace(/\[[^\]]+\]/g, "0b0e7c0a-41c5-4f4e-8d57-0d9f6f0e7a11"));
  const gated = concrete.filter((path) => !PUBLIC_PATHS.includes(path));

  it.each(gated.flatMap((path) => METHODS.map((method) => [method, path])))("signed out, %s %s", async (method, path) => {
    const response = await ask(path, method);
    expect(passedOn(response)).toBe(false);
    expect(response.headers.get("cache-control")).toBe(NO_STORE);
    if (path.startsWith("/api/")) {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
    } else {
      expect(response.status).toBe(307);
      expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/sign-in");
    }
  });

  it.each(METHODS)("signed in, %s on the sign-in page is sent home", async (method) => {
    session.signedIn = true;
    const response = await ask("/sign-in", method);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(response.headers.get("cache-control")).toBe(NO_STORE);
  });

  it("leaves a signed-in page view to the page, which sets its own header", async () => {
    session.signedIn = true;
    const response = await ask("/items/0b0e7c0a-41c5-4f4e-8d57-0d9f6f0e7a11");
    expect(passedOn(response)).toBe(true);
    expect(response.headers.get("cache-control")).toBeNull();
  });
});

describe("an address whose percent escape cannot be decoded", () => {
  it.each(BROKEN_PATHS.flatMap((path) => ["GET", "POST"].map((method) => [method, path])))("signed out, %s %s gets what any address gets", async (method, path) => {
    const api = path.startsWith("/api/");
    const reference = await whole(await ask(api ? "/api/nothing-here" : "/", method));
    const reply = await whole(await ask(path, method));
    expect(reply).toEqual(reference);
    expect(reply.status).toBe(api ? 401 : 307);
    expect(reply.headers).toContainEqual(["cache-control", NO_STORE]);
  });

  it.each(BROKEN_PATHS.flatMap((path) => METHODS.map((method) => [method, path])))("signed in, %s %s is not passed on to the router", async (method, path) => {
    session.signedIn = true;
    const response = await ask(path, method);
    expect(passedOn(response)).toBe(false);
    expect(response.headers.get("cache-control")).toBe(NO_STORE);
    if (path.startsWith("/api/")) {
      expect(response.status).toBe(404);
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
      expect(await response.json()).toEqual(NOT_FOUND_BODY);
    } else {
      // Sent to the not-found page: an address no route has, and one the router can read.
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(`${ORIGIN}${NOT_FOUND_PATH}`);
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
      expect(PATTERNS).not.toContain(NOT_FOUND_PATH);
    }
  });

  it("answers an endpoint with the body the item endpoints send for an item that is not there", () => {
    expect(NOT_FOUND_BODY).toEqual({ error: "not_found", message: "There is nothing at this address." });
  });

  it.each(["/api/items/a%20b", "/items/%E2%9C%93", "/api/items/%2e%2e", "/a%25zz"])("signed in, the well-formed escape in %s is passed on", async (path) => {
    session.signedIn = true;
    expect(passedOn(await ask(path))).toBe(true);
  });
});
