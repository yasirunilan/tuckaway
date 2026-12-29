import { readdirSync, readFileSync, statSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";
import { type BuiltApp, startBuiltApp } from "./start-app";

// Every reply of the built app carries the content security policy and its
// companion headers, each exactly once, with exactly the expected value:
// pages and endpoints from the route list of the build, signed out and as two
// accounts, the proxy's own redirects and refusals, error replies and static
// files. A page's scripts all carry that reply's nonce, it is new on every
// request, and no reply that carries one may be stored by a shared cache.
// Sessions are signed in with a production build's cookie names (`__Host-`,
// USE-70): under the unprefixed name the build would see no session.
// The replies come from a server of this file's own, with this run's made-up
// main key, so the accounts' items are drawn as saved items, not as items that
// can't be read (USE-274). Needs `pnpm build` and the local Supabase stack.
//
// The expected values are written out here, not taken from
// src/lib/security/headers.ts, so a source added there fails this file too.
// Only the nonce and the storage origin vary.

let keyed: BuiltApp;
let BASE: string;
let LOG: string;
const ROOT = process.cwd();
const STORAGE = new URL(inject("supabase").url).origin;
const NONCE = /'nonce-([A-Za-z0-9+/]{24})'/;
const policyWith = (script: string) =>
  `default-src 'self'; script-src ${script}; style-src 'self'; img-src 'self' blob:; connect-src 'self' ${STORAGE}; ` +
  "font-src 'self'; object-src 'none'; frame-src 'none'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const FIXED = policyWith("'none'");
const SIGN_IN = "/sign-in";
const withNonce = (nonce: string) => policyWith(`'self' 'nonce-${nonce}' 'strict-dynamic'`);
const COMPANION_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  // The app's own, not the host's (USE-94). Sent over http here too; browsers ignore it there.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

type Reply = { status: number; headers: Map<string, string[]>; body: string };

/** One request, no redirects followed, every header line kept so a repeat is seen. */
function send(pathname: string, options: { method?: string; cookie?: string; headers?: Record<string, string>; body?: string; base?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.cookie) headers.cookie = options.cookie;
    // The path is sent exactly as written: new URL("//x", BASE) would read it as another host.
    const base = new URL(options.base ?? BASE);
    const req = request({ host: base.hostname, port: base.port, path: pathname, method: options.method ?? "GET", headers }, (res) => {
      const lines = new Map<string, string[]>();
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        const name = res.rawHeaders[i].toLowerCase();
        lines.set(name, [...(lines.get(name) ?? []), res.rawHeaders[i + 1]]);
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: lines, body }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

/** The policy a reply must carry: with a nonce where the proxy ran, the fixed one where it does not. */
function expectSecurityHeaders(reply: Reply, proxied: boolean): string | null {
  const policies = reply.headers.get("content-security-policy") ?? [];
  expect(policies).toHaveLength(1);
  const [policy] = policies;
  for (const loose of ["'unsafe-inline'", "'unsafe-eval'", "data:", "*"]) expect(policy.split(/[ ;]+/)).not.toContain(loose);
  let nonce: string | null = null;
  if (proxied) {
    nonce = policy.match(NONCE)?.[1] ?? null;
    expect(nonce).not.toBeNull();
    expect(policy).toBe(withNonce(nonce!));
    // A nonce in a stored reply could be served again: it must never be cacheable.
    const cache = reply.headers.get("cache-control") ?? [];
    expect(cache).toHaveLength(1);
    expect(cache[0]).toMatch(/\bno-store\b/);
    expect(cache[0]).not.toMatch(/\b(public|s-maxage)\b/);
  } else {
    expect(policy).toBe(FIXED);
  }
  for (const { key, value } of COMPANION_HEADERS) expect(reply.headers.get(key.toLowerCase())).toEqual([value]);
  return nonce;
}

/** Every script in a page carries this reply's nonce, and nothing in it is an inline handler. */
function expectNoncedPage(reply: Reply, nonce: string) {
  const scripts = reply.body.match(/<script\b[^>]*>/g) ?? [];
  expect(scripts.length).toBeGreaterThan(0);
  for (const tag of scripts) expect(tag).toContain(` nonce="${nonce}"`);
  expect(reply.body).not.toMatch(/<[a-z][^>]*\son[a-z]+=/i);
}

/** The routes of the build, from its own manifest, so a new route is covered without being listed. */
function builtRoutes(): string[] {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, ".next", "app-path-routes-manifest.json"), "utf8")) as Record<string, string>;
  return [...new Set(Object.values(manifest))].sort();
}

const ROUTES = builtRoutes();
let owner: SessionUser;
let other: SessionUser;

beforeAll(async () => {
  keyed = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  BASE = keyed.base;
  LOG = keyed.log;
  owner = await signIn(await createUserWithData("csp-owner"), { secure: true });
  other = await signIn(await createUserWithData("csp-other"), { secure: true });
  await parkQueuedJobs(owner, other);
});

afterAll(async () => {
  keyed?.stop();
  await deleteUser(owner);
  await deleteUser(other);
});

function concrete(route: string, itemId: string): string {
  return route.replace("[[...rest]]", "no/such/endpoint").replace("[id]", itemId);
}

// The routes the proxy skips, so their replies carry the fixed policy: the
// favicon and the Apple touch icon, files in src/app/ that Next.js serves
// itself, and the Android app's Digital Asset Links file (USE-74).
const STATIC_ROUTES = new Set(["/favicon.ico", "/apple-icon.png", "/.well-known/assetlinks.json"]);

describe("the route list of the build", () => {
  it("holds the pages and endpoints of the app", () => {
    expect(ROUTES).toEqual(
      expect.arrayContaining([
        "/",
        "/sign-in",
        "/settings",
        "/items/[id]",
        "/share",
        "/share-target",
        "/api/[[...rest]]",
        "/api/items",
        "/api/search",
        "/api/capture",
        "/api/session",
        "/.well-known/assetlinks.json",
      ]),
    );
  });
});

describe("the installable app and the share target (USE-22)", () => {
  it.each([
    ["/manifest.webmanifest", /^application\/manifest\+json/],
    ["/sw.js", /^(application|text)\/javascript/],
    ["/icons/icon-512.png", /^image\/png$/],
  ])("%s is served signed out, with its own type and the fixed policy", async (address, type) => {
    const reply = await send(address);
    expect(reply.status).toBe(200);
    expect(reply.headers.get("content-type")?.[0]).toMatch(type);
    expectSecurityHeaders(reply, false);
  });

  it.each(["/icons/nothing.png", "/icons/a/b.png", "/sw.jsx", "/manifest.webmanifestx"])("%s, signed out, is sent to sign-in like any address", async (address) => {
    const reply = await send(address);
    expect(reply.status).toBe(307);
    expect(new URL(reply.headers.get("location")?.[0] ?? "", BASE).pathname).toBe(SIGN_IN);
  });

  it("a cross-site form posted to /share-target with the owner's cookie saves nothing and is sent to 'Not saved'", async () => {
    const before = await send("/api/items", { cookie: cookieHeader(owner.jar) });
    const boundary = "----tuckaway-test";
    const body = [`--${boundary}`, 'Content-Disposition: form-data; name="text"', "", "https://example.com/forged", `--${boundary}--`, ""].join("\r\n");
    for (const cookie of [cookieHeader(owner.jar), undefined]) {
      const reply = await send("/share-target", {
        method: "POST",
        cookie,
        headers: { "content-type": `multipart/form-data; boundary=${boundary}`, origin: "https://evil.example", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
        body,
      });
      expect(reply.status).toBe(303);
      expect(reply.headers.get("location")).toEqual(["/share?missed=1"]);
      expectSecurityHeaders(reply, true);
    }
    const after = await send("/api/items", { cookie: cookieHeader(owner.jar) });
    expect(after.status).toBe(200);
    const ids = (reply: Reply) => (JSON.parse(reply.body) as { items: { id: string }[] }).items.map((item) => item.id);
    expect(ids(before).length).toBeGreaterThan(0);
    expect(ids(after)).toEqual(ids(before));
  });

  it("the share page, signed out, goes to sign-in with the share's id kept and nothing else", async () => {
    const id = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
    const reply = await send(`/share?id=${id}`);
    expect(reply.status).toBe(307);
    const location = new URL(reply.headers.get("location")?.[0] ?? "", BASE);
    expect(location.pathname).toBe(SIGN_IN);
    expect(location.searchParams.get("next")).toBe(`/share?id=${id}`);
  });

  it("the share page, signed in, is a nonce'd page titled without anything shared", async () => {
    const reply = await send("/share?id=0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a", { cookie: cookieHeader(owner.jar) });
    expect(reply.status).toBe(200);
    const nonce = expectSecurityHeaders(reply, true)!;
    expectNoncedPage(reply, nonce);
    expect(reply.body).toContain("<title>Save · Tuckaway</title>");
    expect(reply.body).toContain('<link rel="manifest" href="/manifest.webmanifest"');
  });
});

describe("the Android app's Digital Asset Links file (USE-74)", () => {
  // Android fetches it with no cookie, follows no redirect and needs JSON.
  // The proxy skips this one address, so the reply carries the fixed policy
  // whoever asks, and no session is read or refreshed: never a Set-Cookie.
  const ADDRESS = "/.well-known/assetlinks.json";
  // Made-up values, built here so that nothing in the repository looks like a real fingerprint.
  const PACKAGE = ["com", "example", "tuckaway"].join(".");
  const fingerprint = (pair: string) => Array.from({ length: 32 }, () => pair).join(":");
  const FINGERPRINTS = [fingerprint("AB"), fingerprint("0F")];
  const visitors = [
    ["signed out", () => undefined],
    ["as the owner", () => cookieHeader(owner.jar)],
    ["as another account", () => cookieHeader(other.jar)],
  ] as const;
  const asked = visitors.flatMap(([who, cookie]) => ["GET", "HEAD"].map((method) => [method, who, cookie] as const));

  /** A reply Android can use: no redirect, JSON, no cookie, and the fixed policy and its companions once each. */
  function expectPlainJson(reply: Reply) {
    expect(reply.headers.get("location")).toBeUndefined();
    expect(reply.headers.get("set-cookie")).toBeUndefined();
    expect(reply.headers.get("content-type")).toEqual(["application/json"]);
    expectSecurityHeaders(reply, false);
  }

  describe("with both settings blank, as this file's own server is started", () => {
    it.each(asked)("%s, %s: 404", async (method, _who, cookie) => {
      const reply = await send(ADDRESS, { method, cookie: cookie() });
      expect(reply.status).toBe(404);
      expectPlainJson(reply);
      if (method === "GET") expect(JSON.parse(reply.body)).toEqual({ error: "not_found", message: "There is nothing at this address." });
    });
  });

  describe("with both settings set", () => {
    let app: BuiltApp | undefined;
    const base = () => app!.base;

    beforeAll(async () => {
      app = await startBuiltApp({ ANDROID_APP_PACKAGE: PACKAGE, ANDROID_APP_SHA256: FINGERPRINTS.join(",") });
    }, 90_000);

    afterAll(() => app?.stop());

    it.each(asked)("%s, %s: 200 with exactly the one statement", async (method, _who, cookie) => {
      const reply = await send(ADDRESS, { method, cookie: cookie(), base: base() });
      expect(reply.status).toBe(200);
      expectPlainJson(reply);
      if (method === "HEAD") {
        expect(reply.body).toBe("");
      } else {
        expect(reply.body).toBe(
          `[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"${PACKAGE}","sha256_cert_fingerprints":["${FINGERPRINTS[0]}","${FINGERPRINTS[1]}"]}}]`,
        );
      }
    });

    it.each(["POST", "PUT", "PATCH", "DELETE"])("%s gets no 200, and carries the fixed policy", async (method) => {
      const reply = await send(ADDRESS, { method, cookie: cookieHeader(owner.jar), headers: { "content-type": "application/json" }, body: method === "DELETE" ? undefined : "{}", base: base() });
      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(reply.headers.get("set-cookie")).toBeUndefined();
      expect(reply.body).not.toContain(PACKAGE);
      expectSecurityHeaders(reply, false);
    });

    it("the trailing-slash form is the proxy's redirect to the exact address, not to sign-in", async () => {
      const reply = await send(`${ADDRESS}/`, { base: base() });
      expect(reply.status).toBe(308);
      expect(new URL(reply.headers.get("location")?.[0] ?? "", base()).pathname).toBe(ADDRESS);
      expectSecurityHeaders(reply, true);
    });

    it.each([
      "/.well-known/assetlinks.jsonx",
      "/.well-known/assetlinks.json/x",
      "/.well-known/other.json",
      "/x/.well-known/assetlinks.json",
      "/%2Ewell-known/assetlinks.json",
      "/.well-known/assetlinks%2Ejson",
    ])("%s, signed out, is sent to sign-in like any address", async (address) => {
      const reply = await send(address, { base: base() });
      expect(reply.status).toBe(307);
      expect(new URL(reply.headers.get("location")?.[0] ?? "", base()).pathname).toBe(SIGN_IN);
      expect(reply.body).not.toContain(PACKAGE);
      expectSecurityHeaders(reply, true);
    });
  });
});

// USE-103: with the security check's site key set, every page the proxy
// draws carries Cloudflare's origin in script-src and frame-src, and nothing
// else changes; without it (this file's own server), the policy above. The fixed
// policy never changes.
describe("the security check's two sources (USE-103)", () => {
  const CLOUDFLARE = "https://challenges.cloudflare.com";
  const withCheck = (nonce: string) =>
    `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${CLOUDFLARE}; style-src 'self'; img-src 'self' blob:; connect-src 'self' ${STORAGE}; ` +
    `font-src 'self'; object-src 'none'; frame-src ${CLOUDFLARE}; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
  let app: BuiltApp | undefined;
  const base = () => app!.base;

  beforeAll(async () => {
    // Cloudflare's published always-pass site key: public, and nothing here loads its script.
    // This run's key too, as home here draws the owner's items (USE-274).
    app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, TURNSTILE_SITE_KEY: "1x00000000000000000000BB" });
  }, 90_000);

  afterAll(() => app?.stop());

  it.each([
    ["the sign-in page", "/sign-in", () => undefined],
    ["the create-account step", "/sign-in/create", () => undefined],
    ["the home page, signed in", "/", () => cookieHeader(owner.jar)],
    ["settings, signed in", "/settings", () => cookieHeader(owner.jar)],
  ])("%s carries them, with its nonce, and every script nonce'd", async (_what, address, cookie) => {
    const reply = await send(address, { base: base(), cookie: cookie() });
    expect(reply.status).toBe(200);
    const [policy] = reply.headers.get("content-security-policy") ?? [];
    const nonce = policy.match(NONCE)?.[1];
    expect(nonce).toBeDefined();
    expect(policy).toBe(withCheck(nonce!));
    expectNoncedPage(reply, nonce!);
    // The page itself names no Cloudflare script: the browser's own module adds it.
    expect(reply.body).not.toMatch(/<script[^>]*challenges\.cloudflare\.com/);
  });

  it("this file's own server, with no site key, sends the policy without them", async () => {
    const reply = await send(SIGN_IN);
    expect(reply.headers.get("content-security-policy")?.[0]).not.toContain("cloudflare");
  });

  it("the fixed policy, where the proxy does not run, is unchanged", async () => {
    const reply = await send("/favicon.ico", { base: base() });
    expectSecurityHeaders(reply, false);
  });
});

describe("the app's icons (USE-43)", () => {
  // The logo's exports (USE-73), served as they are on disk to a browser with no cookie.
  it.each([
    ["/favicon.ico", "src/app/favicon.ico", /^image\/x-icon$/],
    ["/apple-icon.png", "src/app/apple-icon.png", /^image\/png$/],
    ["/icons/icon-monochrome-512.png", "public/icons/icon-monochrome-512.png", /^image\/png$/],
  ])("%s is served signed out, as drawn, with the fixed policy", async (address, file, type) => {
    const reply = await new Promise<{ status: number; type: string; body: Buffer }>((resolve, reject) => {
      const base = new URL(BASE);
      request({ host: base.hostname, port: base.port, path: address }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (part: Buffer) => parts.push(part));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), body: Buffer.concat(parts) }));
      })
        .on("error", reject)
        .end();
    });
    expect(reply.status).toBe(200);
    expect(reply.type).toMatch(type);
    expect(reply.body.equals(readFileSync(path.join(ROOT, file)))).toBe(true);
    expectSecurityHeaders(await send(address), false);
  });

  /** Each `<link>` in a page's head, as its attributes, whatever their order. */
  function headLinks(body: string): Record<string, string>[] {
    const head = body.split("</head>")[0];
    return [...head.matchAll(/<link\b([^>]*)>/g)].map(([, attributes]) =>
      Object.fromEntries([...attributes.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value])),
    );
  }

  // Turbopack and webpack (`next build --webpack`) both link the two icons,
  // with the attributes in a different order and a different `sizes` on the
  // favicon (48x48 and 16x16), so neither is pinned.
  it.each([
    ["the sign-in page, signed out", "/sign-in", false],
    ["home", "/", true],
    ["an address no route has", "/no/such/page", true],
  ])("%s links the favicon and the 180 px Apple touch icon", async (_what, address, signedIn) => {
    const links = headLinks((await send(address, { cookie: signedIn ? cookieHeader(owner.jar) : undefined })).body);
    const favicons = links.filter((link) => link.rel === "icon");
    expect(favicons).toHaveLength(1);
    expect(favicons[0]).toMatchObject({ href: expect.stringMatching(/^\/favicon\.ico(\?[^/]*)?$/), type: "image/x-icon" });
    const touch = links.filter((link) => link.rel === "apple-touch-icon");
    expect(touch).toHaveLength(1);
    expect(touch[0]).toMatchObject({ href: expect.stringMatching(/^\/apple-icon\.png(\?[^/]*)?$/), sizes: "180x180", type: "image/png" });
  });
});

describe("every route, signed out and as two accounts", () => {
  const visitors = ["signed out", "owner", "other account"] as const;
  const cookieOf = (who: (typeof visitors)[number]) => (who === "signed out" ? undefined : cookieHeader((who === "owner" ? owner : other).jar));

  it.each(ROUTES.flatMap((route) => visitors.flatMap((who) => ["GET", "POST"].map((method) => [route, who, method] as const))))(
    "%s, %s, %s",
    async (route, who, method) => {
      // The owner's own item, so the other account asks for an item that is not theirs.
      const reply = await send(concrete(route, owner.itemId), { method, cookie: cookieOf(who), headers: { "content-type": "application/json" }, body: method === "POST" ? "{" : undefined });
      // USE-130: a GET passed on to the image route carries the picture's
      // policy in place of the page's, and the route's own Cache-Control
      // (tests/built/image-route.test.ts). Signed out, the proxy answers it.
      if (route === "/api/items/[id]/image" && method === "GET" && who !== "signed out") {
        expect(reply.headers.get("content-security-policy")).toEqual(["default-src 'none'; img-src 'self'; sandbox"]);
        expect(reply.headers.get("cache-control")).toEqual(["private, no-store"]);
        for (const { key, value } of COMPANION_HEADERS) expect(reply.headers.get(key.toLowerCase())).toEqual([value]);
        return;
      }
      const nonce = expectSecurityHeaders(reply, !STATIC_ROUTES.has(route));
      if (nonce && reply.status === 200 && (reply.headers.get("content-type")?.[0] ?? "").startsWith("text/html")) expectNoncedPage(reply, nonce);
    },
  );

  // The correction endpoint (USE-50): PATCH on one item, which the walk above does not send.
  it.each(visitors)("PATCH /api/items/[id], %s, carries the policy and each companion header once, and is never cached", async (who) => {
    // A body that is not JSON, so nothing is ever saved by this test.
    const reply = await send(`/api/items/${owner.itemId}`, { method: "PATCH", cookie: cookieOf(who), headers: { "content-type": "application/json" }, body: "{" });
    expect([400, 401, 403]).toContain(reply.status);
    expectSecurityHeaders(reply, true);
    expect(reply.headers.get("cache-control")).toEqual(["private, no-store"]);
  });

  it("sends both accounts the same policy, apart from the nonce", async () => {
    const policies = await Promise.all([owner, other].map(async (user) => (await send("/", { cookie: cookieHeader(user.jar) })).headers.get("content-security-policy")?.[0]));
    expect(policies.map((policy) => policy?.replace(NONCE, "'nonce-…'"))).toEqual([withNonce("x".repeat(24)).replace(NONCE, "'nonce-…'"), withNonce("x".repeat(24)).replace(NONCE, "'nonce-…'")]);
  });
});

describe("pages", () => {
  it.each([
    ["home", "/", true],
    ["an item", "/items/{item}", true],
    ["the sign-in page", "/sign-in", false],
    // Its sign-out form is a server action, so React adds an inline script
    // that replays a submit made before the page is ready; it must carry the nonce.
    ["settings", "/settings", true],
  ])("%s: every script carries the reply's nonce, which is new on every request", async (_what, pattern, signedIn) => {
    const address = pattern.replace("{item}", owner.itemId);
    const cookie = signedIn ? cookieHeader(owner.jar) : undefined;
    const nonces = new Set<string>();
    for (let i = 0; i < 5; i += 1) {
      const reply = await send(address, { cookie });
      expect(reply.status).toBe(200);
      const nonce = expectSecurityHeaders(reply, true)!;
      expectNoncedPage(reply, nonce);
      nonces.add(nonce);
    }
    expect(nonces.size).toBe(5);
  });
});

describe("replies the proxy and the framework make", () => {
  const signedIn = () => cookieHeader(owner.jar);

  it.each([
    ["the redirect to sign-in", "/", undefined, undefined, 307],
    ["the 401 from an endpoint", "/api/items", undefined, undefined, 401],
    ["the redirect home from sign-in", "/sign-in", signedIn, undefined, 307],
    ["the 404 for an undecodable endpoint", "/api/items/%zz", signedIn, undefined, 404],
    ["the redirect for an undecodable page", "/items/%zz", signedIn, undefined, 307],
    ["the 405 for a method a route lacks", "/api/search", signedIn, "GET", 405],
    ["a refused POST", "/api/search", signedIn, "POST", 403],
    ["an endpoint no route has", "/api/nothing-here", signedIn, undefined, 404],
    ["a page no route has", "/no/such/page", signedIn, undefined, 404],
  ])("%s", async (_what, address, cookie, method, status) => {
    const reply = await send(address, { cookie: cookie?.(), method });
    expect(reply.status).toBe(status);
    expectSecurityHeaders(reply, true);
  });

  it.each([
    ["an RSC request without its key", { rsc: "1" }],
    ["an RSC prefetch without its key", { rsc: "1", "next-router-prefetch": "1" }],
  ])("%s, which Next.js answers itself, carries the policy and is not cacheable", async (_what, headers) => {
    for (const address of ["/", `/items/${owner.itemId}`]) {
      const reply = await send(address, { cookie: signedIn(), headers });
      expectSecurityHeaders(reply, true);
    }
  });

  const media = readdirSync(path.join(ROOT, ".next", "static", "media")).filter((name) => name.endsWith(".woff2"));
  const chunks = readdirSync(path.join(ROOT, ".next", "static", "chunks"));

  it.each([
    ["a script file", `/_next/static/chunks/${chunks.find((name) => name.endsWith(".js"))}`, 200],
    ["a style file", `/_next/static/chunks/${chunks.find((name) => name.endsWith(".css"))}`, 200],
    ["a font file", `/_next/static/media/${media[0]}`, 200],
    ["the favicon", "/favicon.ico", 200],
    // The installable app's files (USE-22), fetched by the browser without cookies.
    ["the web app manifest", "/manifest.webmanifest", 200],
    ["the service worker", "/sw.js", 200],
    ["an app icon", "/icons/icon-192.png", 200],
    ["the maskable app icon", "/icons/icon-maskable-512.png", 200],
    ["the monochrome app icon", "/icons/icon-monochrome-512.png", 200],
    ["the Apple touch icon", "/apple-icon.png", 200],
    // Next.js's own plain 404: no page, so nothing of the signed-in area.
    ["an unknown static file", "/_next/static/chunks/no-such-file.js", 404],
    ["an unknown address under /_next/static/", "/_next/static/no-such-thing", 404],
    ["a refused image optimizer request", "/_next/image?url=%2Fno-such.png&w=64&q=75", 400],
  ])("%s, which the proxy never sees, carries the fixed policy", async (_what, address, status) => {
    const reply = await send(address);
    expect(reply.status).toBe(status);
    expectSecurityHeaders(reply, false);
  });

  it("an image from the image optimizer carries Next.js's own, stricter image policy in place of the fixed one", async () => {
    // The app draws no image through it, but the address answers. Next.js sets
    // this header itself on the image it returns, and it replaces ours; the
    // companions stay.
    const reply = await send("/_next/image?url=%2Ffavicon.ico&w=64&q=75");
    expect(reply.status).toBe(200);
    expect(reply.headers.get("content-security-policy")).toEqual(["script-src 'none'; frame-src 'none'; sandbox;"]);
    for (const { key, value } of COMPANION_HEADERS) expect(reply.headers.get(key.toLowerCase())).toEqual([value]);
  });
});

describe("addresses the framework would answer before any header is added", () => {
  // Next.js answers an undecodable /_next/static/ address with a bare 500,
  // before next.config.ts adds anything. The proxy sees those addresses (the
  // only /_next/static/ ones with a percent sign) and answers them itself.
  const visitors = [
    ["signed out", () => undefined, 307, SIGN_IN],
    ["signed in", () => cookieHeader(owner.jar), 307, "/not-found"],
  ] as const;
  const addresses = ["/_next/static/%zz", "/_next/static/%", "/_next/static/chunks/%E0%A4%A", "/_next/static/%ff%fe"];

  it.each(addresses.flatMap((address) => visitors.flatMap(([who, cookie, status, to]) => ["GET", "POST", "HEAD"].map((method) => [address, who, method, cookie, status, to] as const))))(
    "%s, %s, %s",
    async (address, _who, method, cookie, status, to) => {
      const reply = await send(address, { method, cookie: cookie() });
      expect(reply.status).toBe(status);
      expect(new URL(reply.headers.get("location")?.[0] ?? "", BASE).pathname).toBe(to);
      expectSecurityHeaders(reply, true);
    },
  );

  // Next.js sends its own trailing-slash redirect before any header is added;
  // with skipTrailingSlashRedirect the proxy sends it instead.
  it.each(
    ["/sign-in/", "/items/x/", "/api/items/", "/_not-found/", "/_next/image/", "/favicon.ico/"].flatMap((address) =>
      [false, true].map((signedIn) => [address, signedIn] as const),
    ),
  )("the trailing-slash redirect for %s (signed in: %s) carries the policy", async (address, signedIn) => {
    const reply = await send(address, { cookie: signedIn ? cookieHeader(owner.jar) : undefined });
    expect(reply.status).toBe(308);
    const location = new URL(reply.headers.get("location")?.[0] ?? "", BASE);
    expect(location.origin).toBe(BASE);
    expect(location.pathname).toBe(address.replace(/\/+$/, ""));
    expectSecurityHeaders(reply, true);
  });

  // OPEN RISK, threat 77 in docs/THREAT_MODEL.md; raised with the owner, not
  // decided. Next.js answers an address holding "//" or a backslash with its
  // own 308 to the cleaned address, first thing in base-server.js, before
  // headers() and the proxy, and no setting turns it off. That reply carries
  // no policy and no companion header. The browser follows it to an address
  // that gets both. This records what happens today: when it starts failing,
  // the gap is closed and the documents and this test should say so.
  it.each(["/a//", "//x", "/a//b", "/a\\b", "/_next/static//x"])("OPEN RISK (USE-34): the repeated-slash redirect for %s carries no header of ours", async (address) => {
    const reply = await send(address);
    expect(reply.status).toBe(308);
    expect(reply.headers.get("content-security-policy")).toBeUndefined();
    expect(reply.headers.get("x-frame-options")).toBeUndefined();
  });

  // OPEN RISK, threat 78 in docs/THREAT_MODEL.md; raised with the owner, not
  // decided. Next.js builds a fetch Request to call the proxy, the fetch
  // standard forbids TRACE, and the constructor throws (next-server.js,
  // runMiddleware) before the proxy's code or headers() apply: a bare 500.
  // A method Node's parser does not know gets a bare 400 before Next.js runs.
  // Browsers can send neither. This records what happens today.
  it.each([
    ["TRACE", "/", 500],
    ["TRACE", "/api/items", 500],
    ["TRACE", "/sign-in", 500],
    ["FOO", "/", 400],
    ["FOO", "/api/items", 400],
  ])("OPEN RISK (USE-34): %s %s gets a bare %s with no header of ours", async (method, address, status) => {
    const reply = await send(address, { method });
    expect(reply.status).toBe(status);
    expect(reply.headers.get("content-security-policy")).toBeUndefined();
    expect(reply.headers.get("x-frame-options")).toBeUndefined();
  });

  // OPEN RISK, threats 78 and 180 in docs/THREAT_MODEL.md (USE-97). TRACE to
  // the three addresses the proxy skips that are not prerendered gets a 500
  // with the fixed policy, not a 405. The Digital Asset Links route is a route
  // handler: Next.js builds a fetch Request for it (NextRequestAdapter, in its
  // app-route template), the fetch standard forbids TRACE, and the constructor
  // throws before the route's code runs, so the error is logged. The manifest
  // and the service worker are files in public/ and take the path of threat
  // 180, which logs nothing. Only a prerendered route, such as the favicon,
  // gets Next.js's 405, which base-server.js sends before any module runs.
  // This records what happens today: when it starts failing, the documents
  // and this test should say so.
  /** The reply, and what the server logged for it once it has written nothing more for half a second. */
  async function sendAndLog(address: string, method: string): Promise<{ reply: Reply; logged: string }> {
    const start = statSync(LOG).size;
    const reply = await send(address, { method });
    let size = -1;
    for (let waited = 0; waited < 5_000 && statSync(LOG).size !== size; waited += 500) {
      size = statSync(LOG).size;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return { reply, logged: readFileSync(LOG).subarray(start).toString("utf8") };
  }

  it("OPEN RISK (USE-97): TRACE /.well-known/assetlinks.json gets a 500 with the fixed policy, and the error is logged", async () => {
    const { reply, logged } = await sendAndLog("/.well-known/assetlinks.json", "TRACE");
    expect(reply.status).toBe(500);
    expect(reply.headers.get("allow")).toBeUndefined();
    expect(reply.headers.get("content-type")?.[0]).toMatch(/^text\/plain/);
    expect(reply.body).toBe("Internal Server Error");
    expect(reply.headers.get("set-cookie")).toBeUndefined();
    expectSecurityHeaders(reply, false);
    expect(logged).toContain("'TRACE' HTTP method is unsupported");
  });

  it.each(["/manifest.webmanifest", "/sw.js"])("OPEN RISK (USE-97): TRACE %s gets the bare-text 500 of threat 180, with the fixed policy, and nothing is logged", async (address) => {
    const { reply, logged } = await sendAndLog(address, "TRACE");
    expect(reply.status).toBe(500);
    expect(reply.headers.get("allow")).toEqual(["GET", "HEAD"]);
    expect(reply.headers.get("content-type")?.[0]).toMatch(/^text\/plain/);
    expect(reply.body).toBe("Internal Server Error");
    expectSecurityHeaders(reply, false);
    expect(logged).toBe("");
  });

  it.each(["/favicon.ico", "/apple-icon.png"])("TRACE %s, a prerendered route, gets 405 with the fixed policy, and nothing is logged", async (address) => {
    const { reply, logged } = await sendAndLog(address, "TRACE");
    expect(reply.status).toBe(405);
    expect(reply.headers.get("allow")).toEqual(["GET", "HEAD"]);
    expectSecurityHeaders(reply, false);
    expect(logged).toBe("");
  });

  // OPEN RISK, threat 180 in docs/THREAT_MODEL.md; accepted in decision 98,
  // taken on the owner's behalf. A method other than GET or HEAD on a real file the proxy does
  // not see, under /_next/static/ or in public/, gets a bare-text 500 with
  // Allow: GET, HEAD. Next.js sets 405 (router-server.js) and goes straight
  // to renderError(…, '/_error') (base-server.js); renderErrorToResponseImpl
  // looks only for a /500 page and then the Pages Router's /_error, never a
  // /405 page. An app with only the App Router has neither, so it answers 500
  // "Internal Server Error". The fixed policy and the companions are on it,
  // no application code runs and nothing is logged. The files Next.js serves
  // as routes, the favicon and the Apple touch icon, answer 405. This records
  // what happens today: when it starts failing, the documents and this test
  // should say so.
  const realFiles = () => {
    const chunks = readdirSync(path.join(ROOT, ".next", "static", "chunks"));
    const font = readdirSync(path.join(ROOT, ".next", "static", "media")).find((name) => name.endsWith(".woff2"));
    return [
      `/_next/static/chunks/${chunks.find((name) => name.endsWith(".js"))}`,
      `/_next/static/chunks/${chunks.find((name) => name.endsWith(".css"))}`,
      `/_next/static/media/${font}`,
      "/manifest.webmanifest",
      "/sw.js",
      "/icons/icon-192.png",
    ];
  };
  // The methods a browser can send, and others Node.js accepts that are not GET or HEAD.
  const WRITES = ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "PROPFIND", "PURGE", "SEARCH", "LOCK", "MKCOL"];
  // A body only where a browser would send one.
  const bodyFor = (method: string) => (["POST", "PUT", "PATCH"].includes(method) ? "x" : undefined);

  it.each(realFiles().flatMap((address) => WRITES.map((method) => [method, address] as const)))(
    "OPEN RISK (USE-43): %s %s gets a bare-text 500 that carries the fixed policy",
    async (method, address) => {
      const reply = await send(address, { method, body: bodyFor(method) });
      expect(reply.status).toBe(500);
      expect(reply.headers.get("allow")).toEqual(["GET", "HEAD"]);
      expect(reply.headers.get("content-type")?.[0]).toMatch(/^text\/plain/);
      expect(reply.body).toBe("Internal Server Error");
      expectSecurityHeaders(reply, false);
    },
  );

  it.each(["/favicon.ico", "/apple-icon.png"].flatMap((address) => WRITES.map((method) => [method, address] as const)))(
    "%s %s gets 405 with the fixed policy",
    async (method, address) => {
      const reply = await send(address, { method, body: bodyFor(method) });
      expect(reply.status).toBe(405);
      expect(reply.headers.get("allow")).toEqual(["GET", "HEAD"]);
      expectSecurityHeaders(reply, false);
    },
  );

  it("TRACE where the proxy does not run gets the fixed policy", async () => {
    expectSecurityHeaders(await send("/_next/static/chunks/no-such-file.js", { method: "TRACE" }), false);
  });

  it("the image optimizer's 500 for a value broken after a second decoding carries the fixed policy", async () => {
    const reply = await send("/_next/image?url=%2F%25zz&w=64&q=75");
    expect(reply.status).toBe(500);
    expectSecurityHeaders(reply, false);
  });

  it("a trailing slash under /_next/static/, which the proxy does not see, gets the fixed policy", async () => {
    expectSecurityHeaders(await send("/_next/static/chunks/"), false);
  });

  it("a decodable /_next/static/ address with a percent sign gets Next.js's plain 404, with the nonce", async () => {
    const reply = await send("/_next/static/%41", { cookie: cookieHeader(owner.jar) });
    expect(reply.status).toBe(404);
    expect(reply.headers.get("content-type")?.[0]).toMatch(/^text\/plain/);
    expectSecurityHeaders(reply, true);
  });
});

// A page from another site in the installed app's window could post a form
// to /share-target there, and the share page would count the worker's 303 as
// its own (USE-212, threat 98). So no redirect of the app's may take the
// window to another site: not Next.js's own 308 for "//" and "\" (threat 77),
// and not the proxy's sign-in redirects, whatever `next` says. The hostile
// inputs are safeNextPath's (src/lib/auth/routes.test.ts). Google's sign-in,
// the one way out, is checked in ./google.test.ts.
describe("No redirect leaves the site (USE-212)", () => {
  const HOSTILE_NEXT = ["//evil.example", "/\\evil.example", "/\\\\evil.example", "https://evil.example", "javascript:alert(1)", "/\t/evil.example", "/items\n/1", "/items\u0000"];
  type Row = { address: string; signedIn: boolean; redirects: boolean };
  const rows: Row[] = [
    // Next.js answers these itself, before the proxy, whoever asks.
    ...["//evil.example", "/\\evil.example", "//evil.example/x"].flatMap((address) => [false, true].map((signedIn) => ({ address, signedIn, redirects: true }))),
    ...HOSTILE_NEXT.flatMap((next) =>
      [false, true].flatMap((signedIn) => [
        // Signed out, the sign-in page is drawn where it is; every other pair is sent on.
        { address: `/sign-in?next=${encodeURIComponent(next)}`, signedIn, redirects: signedIn },
        { address: `/sign-in/app-code?next=${encodeURIComponent(next)}`, signedIn, redirects: true },
      ]),
    ),
  ];

  it.each(rows.map((row) => [JSON.stringify(row.address), row.signedIn ? "signed in" : "signed out", row] as const))("%s, %s, stays on the app's origin", async (_address, _who, { address, signedIn, redirects }) => {
    const reply = await send(address, { cookie: signedIn ? cookieHeader(owner.jar) : undefined });
    const locations = reply.headers.get("location") ?? [];
    if (!redirects) {
      expect(reply.status).toBe(200);
      expect(locations).toEqual([]);
      return;
    }
    expect([303, 307, 308]).toContain(reply.status);
    expect(locations).toHaveLength(1);
    expect(new URL(locations[0], BASE).origin).toBe(new URL(BASE).origin);
  });
});

describe("Next.js's prebuilt not-found and error pages", () => {
  // Built ahead of any request and marked for a shared cache, so they can
  // carry no nonce. Asked for directly they get the unknown-address answer.
  it.each(["/_not-found", "/_global-error", "/%5Fglobal-error"])("%s, signed in, is sent to the not-found screen", async (address) => {
    const reply = await send(address, { cookie: cookieHeader(owner.jar) });
    expect(reply.status).toBe(307);
    expect(new URL(reply.headers.get("location")?.[0] ?? "", BASE).pathname).toBe("/not-found");
    expectSecurityHeaders(reply, true);
  });

  it.each(["/_not-found", "/_global-error"])("%s, signed out, is sent to sign-in", async (address) => {
    const reply = await send(address);
    expect(reply.status).toBe(307);
    expect(new URL(reply.headers.get("location")?.[0] ?? "", BASE).pathname).toBe(SIGN_IN);
    expectSecurityHeaders(reply, true);
  });

  it("the prebuilt not-found page needs no inline style the policy would refuse", () => {
    const html = readFileSync(path.join(ROOT, ".next", "server", "app", "_not-found.html"), "utf8");
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/<[a-z][^>]*\sstyle=/i);
  });
});

describe("an address no route has (USE-32)", () => {
  const signedIn = () => cookieHeader(owner.jar);

  // The redirect target for a page address that cannot be decoded is one of them.
  it.each(["/no/such/page", "/items", "/not-found", "/settings/x"])("%s, signed in, gets a complete not-found page with status 404 that needs no script", async (address) => {
    const nonces = new Set<string>();
    for (let i = 0; i < 3; i += 1) {
      const reply = await send(address, { cookie: signedIn() });
      expect(reply.status).toBe(404);
      expect(reply.headers.get("content-type")?.[0]).toMatch(/^text\/html/);
      const nonce = expectSecurityHeaders(reply, true)!;
      expectNoncedPage(reply, nonce);
      nonces.add(nonce);
      // Everything is in the HTML before any script runs: the language, the
      // title in the head, the app's styles, the words and a plain link home.
      const [head, body] = reply.body.split("</head>");
      expect(reply.body).toMatch(/^<!DOCTYPE html><html lang="en"/);
      expect(head).toContain("<title>Page not found · Tuckaway</title>");
      expect(head).toMatch(/<link rel="stylesheet" href="\/_next\/static\/[^"]+\.css"/);
      expect(body).toContain(">Page not found</h1>");
      expect(body).toMatch(/<a href="\/"[^>]*>Go to your items<\/a>/);
      // The top bar holds the app icon and the wordmark alone, as one plain link home: no Save and no "Back".
      const header = body.match(/<header\b.*?<\/header>/s)?.[0] ?? "";
      expect(header).toMatch(/<a [^>]*href="\/"[^>]*><svg\b[^>]*aria-hidden="true"(?:(?!<\/svg>).)*<\/svg>Tuckaway<\/a>/s);
      expect(header.match(/<a\b/g)).toHaveLength(1);
      // Nothing hidden that a script would have to reveal, and no control that does nothing.
      expect(body).not.toMatch(/<template\b/);
      expect(body).not.toContain("<button");
    }
    expect(nonces.size).toBe(3);
  });

  it.each(["/api/nothing-here", "/api", "/api/items/00000000-0000-4000-8000-000000000000/nothing"])("%s, signed in, gets the JSON 404 for every method", async (address) => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      const reply = await send(address, { method, cookie: signedIn(), headers: { "content-type": "application/json" }, body: method === "POST" || method === "PUT" || method === "PATCH" ? "{}" : undefined });
      expect(reply.status, `${method}: ${reply.body}`).toBe(404);
      expect(reply.headers.get("content-type")?.[0]).toMatch(/^application\/json/);
      expect(JSON.parse(reply.body)).toEqual({ error: "not_found", message: "There is nothing at this address." });
      expectSecurityHeaders(reply, true);
    }
  });

  it("/api/nothing-here, signed out, still gets the proxy's 401", async () => {
    const reply = await send("/api/nothing-here");
    expect(reply.status).toBe(401);
    expectSecurityHeaders(reply, true);
  });

  it.each(["/_next/static/no-such-thing", "/_next/static/chunks/no-such-file.js"])("%s, signed out, shows nothing of the signed-in area", async (address) => {
    const reply = await send(address);
    expect(reply.status).toBe(404);
    expect(reply.body).not.toContain("<header");
    expect(reply.body).not.toContain("Tuckaway");
    expect(reply.body).not.toContain("Page not found");
  });
});
