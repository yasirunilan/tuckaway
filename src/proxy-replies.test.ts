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
const { contentSecurityPolicy, storageOrigin } = await import("./lib/security/headers");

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
// The policy's nonce is new on every request, so two replies are compared with it masked.
const masked = (value: string) => value.replace(/'nonce-[^']+'/g, "'nonce-…'");
const whole = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers].map(([name, value]) => [name, masked(value)]).sort(),
  body: await response.text(),
});

beforeEach(() => {
  session.signedIn = false;
});

describe("the route list this file reads", () => {
  it("holds the pages and endpoints of the app", () => {
    expect(PATTERNS).toEqual(expect.arrayContaining(["/", "/sign-in", "/items/[id]", "/api/items", "/api/items/[id]", "/api/items/[id]/text", "/api/items/[id]/image", "/api/capture"]));
    expect(BROKEN_PATHS).toEqual(expect.arrayContaining(["/api/items/%zz", "/api/items/%zz/text", "/api/items/%zz/image", "/items/%zz", "/api/capture/%zz", "/sign-in/%", "/%c0%ae%c0%ae"]));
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

  it("marks a signed-in page view passed on as not for a cache too: it carries this request's nonce", async () => {
    session.signedIn = true;
    for (const method of METHODS) {
      const response = await ask("/items/0b0e7c0a-41c5-4f4e-8d57-0d9f6f0e7a11", method);
      expect(passedOn(response)).toBe(true);
      expect(response.headers.get("cache-control")).toBe(NO_STORE);
    }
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

  // "/api/items/%2e%2e" was here: "%2e%2e" is a dot segment, so the address
  // resolves to "/api/" and now gets the proxy's trailing-slash redirect, a
  // 308 to "/api" with the policy.
  it.each(["/api/items/a%20b", "/items/%E2%9C%93", "/api/items/%2e%2ex", "/a%25zz"])("signed in, the well-formed escape in %s is passed on", async (path) => {
    session.signedIn = true;
    expect(passedOn(await ask(path))).toBe(true);
  });
});

describe("the content security policy on every reply the proxy handles", () => {
  const NONCE = /'nonce-([A-Za-z0-9+/]{24})'/;
  const nonceOf = (response: Response) => response.headers.get("content-security-policy")?.match(NONCE)?.[1];
  const expected = (nonce: string) =>
    contentSecurityPolicy({ nonce, storageOrigin: storageOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL), development: false, turnstile: false });

  const cases: [string, boolean, string, string][] = [
    ["a page passed on, signed in", true, "GET", "/"],
    ["an endpoint passed on, signed in", true, "GET", "/api/items"],
    ["a form post passed on, signed in", true, "POST", "/"],
    ["the sign-in page, signed out", false, "GET", "/sign-in"],
    ["the redirect to sign-in", false, "GET", "/"],
    ["the 401 from an endpoint", false, "GET", "/api/items"],
    ["the redirect home from sign-in", true, "GET", "/sign-in"],
    ["the 404 for an undecodable endpoint", true, "GET", "/api/items/%zz"],
    ["the redirect to not-found", true, "GET", "/items/%zz"],
  ];

  it.each(cases)("%s carries the policy with its own nonce", async (_what, signedIn, method, path) => {
    session.signedIn = signedIn;
    const response = await ask(path, method);
    const nonce = nonceOf(response);
    expect(nonce).toBeDefined();
    expect(response.headers.get("content-security-policy")).toBe(expected(nonce!));
  });

  it.each(cases.slice(0, 4))("%s hands Next.js the same policy, so the page's scripts get the nonce", async (_what, signedIn, method, path) => {
    session.signedIn = signedIn;
    const response = await ask(path, method);
    expect(passedOn(response)).toBe(true);
    expect(response.headers.get("x-middleware-override-headers")?.split(",")).toContain("content-security-policy");
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(response.headers.get("content-security-policy"));
  });

  it.each([
    [false, "/sign-in/", "/sign-in"],
    [true, "/items/x/?a=1", "/items/x?a=1"],
    [true, "/api/items/", "/api/items"],
    [false, "//evil.example/", "//evil.example"],
  ])("signed in %s, the trailing-slash redirect for %s is sent here, with the policy, to this site", async (signedIn, path, to) => {
    session.signedIn = signedIn;
    // Joined as text: new URL("//host/", base) would read the path as another host.
    const response = await proxy(new NextRequest(`${ORIGIN}${path}`));
    expect(response.status).toBe(308);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin).toBe(ORIGIN);
    expect(location.pathname + location.search).toBe(to);
    expect(nonceOf(response)).toBeDefined();
    expect(response.headers.get("cache-control")).toBe(NO_STORE);
  });

  it("makes a new nonce for every request", async () => {
    session.signedIn = true;
    const nonces = new Set<string | undefined>();
    for (let i = 0; i < 50; i += 1) nonces.add(nonceOf(await ask("/")));
    expect(nonces.size).toBe(50);
    expect(nonces.has(undefined)).toBe(false);
  });

  it("replaces a policy the visitor sent with the request", async () => {
    session.signedIn = true;
    const sent = "script-src 'unsafe-inline' 'nonce-AAAAAAAAAAAAAAAAAAAAAAAA'";
    const response = await proxy(new NextRequest(new URL("/", ORIGIN), { headers: { "content-security-policy": sent } }));
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(response.headers.get("content-security-policy"));
    expect(response.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    expect(nonceOf(response)).not.toBe("AAAAAAAAAAAAAAAAAAAAAAAA");
  });

  // USE-103: the security check's two sources follow the site key, read for
  // each request, on every page the proxy draws, signed in or out.
  it("adds the security check's two sources while a site key is set, and only then", async () => {
    session.signedIn = false;
    const storage = storageOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);
    try {
      for (const [key, on] of [["1x00000000000000000000BB", true], ["not a key!", false], ["", false]] as const) {
        process.env.TURNSTILE_SITE_KEY = key;
        for (const [signedIn, path] of [[false, "/sign-in"], [false, "/sign-in/create"], [true, "/"], [true, "/settings"]] as const) {
          session.signedIn = signedIn;
          const response = await ask(path);
          const nonce = nonceOf(response)!;
          expect(response.headers.get("content-security-policy"), `${key} ${path}`).toBe(
            contentSecurityPolicy({ nonce, storageOrigin: storage, development: false, turnstile: on }),
          );
          expect(response.headers.get("content-security-policy")?.includes("challenges.cloudflare.com")).toBe(on);
        }
      }
    } finally {
      delete process.env.TURNSTILE_SITE_KEY;
    }
  });

  it("sets none of the companion headers, which come from next.config.ts alone", async () => {
    for (const signedIn of [false, true]) {
      session.signedIn = signedIn;
      const response = await ask("/");
      for (const name of ["x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy"]) {
        expect(response.headers.get(name)).toBeNull();
      }
    }
  });
});
