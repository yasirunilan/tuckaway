import type { JWK } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { claimsFor, madeUpToken, makeSigningKey, part, signedToken, storedSession, type SigningKey } from "../tests/made-up-signing-keys";

// The refresh guard in the proxy (USE-225, the plan's tests 9 and 10), with
// the real sign-in library and @supabase/ssr, and only the network replaced.
// The token endpoint plays the sign-in service's allowance for the server's
// address: 30 at once, then one every 2 seconds, and a refresh past it is
// answered 429. A script's made-up cookies must not use it up for the people
// signed in.

const SUPABASE = "http://127.0.0.1:54321";
const PUBLISHABLE = ["sb", "publishable", "test"].join("_");
process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = PUBLISHABLE;

// Each sign-in client made with the request's cookies, counted as it is
// made: making one is enough to refresh a session that has run out. The
// guard's own signature check makes one with none.
const clients = vi.hoisted(() => ({ withCookies: 0 }));
vi.mock("@supabase/ssr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@supabase/ssr")>();
  return {
    ...actual,
    createServerClient: (url: string, key: string, options: Parameters<typeof actual.createServerClient>[2]) => {
      const held = options.cookies.getAll();
      if (Array.isArray(held) && held.length > 0) clients.withCookies += 1;
      return actual.createServerClient(url, key, options);
    },
  };
});

// Tests run in the development mode: the cookies have no prefix.
const SESSION_COOKIE = "tuckaway-auth-token";
const MARKER = "tuckaway-session-ended";
const START = Date.parse("2026-12-26T00:00:00Z");
const MINUTE = 60_000;
const SUB = "11111111-1111-4111-8111-111111111111";
const OTHER_SUB = "44444444-4444-4444-8444-444444444444";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const USER = { id: SUB, aud: "authenticated", role: "authenticated", email: "guard@example.com", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-12-01T00:00:00Z" };
const nowSeconds = () => Math.floor(Date.now() / 1000);
const sessionIdOf = (i: number) => `22222222-2222-4222-8222-${String(i).padStart(12, "0")}`;

let current: SigningKey;
let removed: SigningKey;

beforeAll(async () => {
  current = await makeSigningKey("ES256", "current-key");
  // A key the project used before and has since taken out of its set.
  removed = await makeSigningKey("ES256", "removed-key");
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-supabase-api-version": "2024-01-01" } });

/** The sign-in service, as the server sees it. */
const service = {
  /** The key set it publishes. */
  keys: [] as JWK[],
  /** Each refresh token it would renew, and for whom. */
  live: new Map<string, { sub: string; sessionId: string }>(),
  /** Refresh tokens of an account the owner has stopped. */
  stopped: new Set<string>(),
  /** Access tokens `/user` accepts: a legacy project's tokens are checked there. */
  accepted: new Set<string>(),
  /** How it refuses a refresh token it doesn't know. */
  refusal: "refresh_token_not_found" as "refresh_token_not_found" | "codeless",
  /** Replaces every refresh's answer while set. */
  down: false,
  /** It signs with its legacy secret while it publishes a standby key, after "Migrate JWT secret". */
  secret: false,
  bucket: { tokens: 30, at: 0 },
  renewals: 0,
  calls: { token: 0, user: 0, logout: 0, keys: 0, other: [] as string[] },
};

function allowanceLeft(): boolean {
  const now = Date.now();
  service.bucket.tokens = Math.min(30, service.bucket.tokens + Math.max(0, now - service.bucket.at) / 2000);
  service.bucket.at = now;
  if (service.bucket.tokens < 1) return false;
  service.bucket.tokens -= 1;
  return true;
}

async function refresh(body: string): Promise<Response> {
  if (service.down) return json(503, { message: "upstream unavailable" });
  // Every refresh counts, refused ones too (threat 253).
  if (!allowanceLeft()) return json(429, { code: "over_request_rate_limit", message: "Request rate limit reached" });
  const { refresh_token: token } = JSON.parse(body) as { refresh_token: string };
  if (service.stopped.has(token)) return json(400, { code: "user_banned", message: "Invalid Refresh Token" });
  const owner = service.live.get(token);
  if (!owner) {
    if (service.refusal === "codeless") return new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid Refresh Token" }), { status: 400, headers: { "content-type": "application/json" } });
    return json(400, { code: "refresh_token_not_found", message: "Invalid Refresh Token: Refresh Token Not Found" });
  }
  service.live.delete(token);
  service.renewals += 1;
  const next = `renewed-refresh-${service.renewals}`;
  service.live.set(next, owner);
  const exp = nowSeconds() + 3600;
  const claims = claimsFor(owner.sub, owner.sessionId, exp);
  // A legacy project signs with its shared secret, and /user checks the token.
  const shared = service.keys.length === 0 || service.secret;
  const access = shared ? madeUpToken({ alg: "HS256", typ: "JWT" }, claims) : await signedToken(current, claims);
  if (shared) service.accepted.add(access);
  return json(200, { ...storedSession(access, next, exp, USER) });
}

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  service.keys = [current.jwk];
  service.live = new Map();
  service.stopped = new Set();
  service.accepted = new Set();
  service.refusal = "refresh_token_not_found";
  service.down = false;
  service.secret = false;
  service.bucket = { tokens: 30, at: START };
  clients.withCookies = 0;
  service.renewals = 0;
  service.calls = { token: 0, user: 0, logout: 0, keys: 0, other: [] };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== SUPABASE) throw new Error(`unexpected call to ${url.origin}`);
    if (url.pathname === "/auth/v1/.well-known/jwks.json") {
      service.calls.keys += 1;
      return json(200, { keys: service.keys });
    }
    if (url.pathname === "/auth/v1/token") {
      service.calls.token += 1;
      return refresh(String(init?.body ?? ""));
    }
    if (url.pathname === "/auth/v1/user") {
      service.calls.user += 1;
      const sent = new Headers(init?.headers).get("authorization")?.split(" ")[1] ?? "";
      return service.accepted.has(sent) ? json(200, USER) : json(403, { code: "bad_jwt", message: "invalid JWT" });
    }
    if (url.pathname === "/auth/v1/logout") {
      service.calls.logout += 1;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/rest/v1/rpc/session_state") return json(200, "live");
    service.calls.other.push(url.pathname);
    throw new Error(`unexpected call to ${url.pathname}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(service.calls.other).toEqual([]);
});

/** The proxy as one new server instance has it: the guard's memory starts empty. */
async function freshProxy() {
  vi.resetModules();
  return (await import("./proxy")).proxy;
}

/** The signing record of the instance `freshProxy` last made. */
async function signingRecord() {
  return (await import("./lib/auth/refresh-guard")).refreshGuardFor(SUPABASE, PUBLISHABLE).signingRecord();
}

function ask(path: string, options: { method?: string; cookie?: string; from?: string; headers?: Record<string, string> } = {}) {
  const headers = new Headers(options.headers);
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.from) headers.set("x-forwarded-for", options.from);
  return new NextRequest(`https://tuckaway.example${path}`, { method: options.method ?? "GET", headers });
}

const cookieOf = (session: Record<string, unknown>) => `${SESSION_COOKIE}=base64-${part(session)}`;
const passed = (response: Response) => response.headers.get("x-middleware-next") === "1";
const passedCookies = (response: Response) => response.headers.get("x-middleware-request-cookie") ?? "";
const setCookies = (response: Response) => response.headers.getSetCookie();
const clearsSession = (response: Response) => setCookies(response).some((line) => line.startsWith(`${SESSION_COOKIE}=;`));
/** The marker's value, or null. The proxy's two are in its header too, and the sign-out route's never is (USE-389). */
const marker = (response: Response) => {
  const value = setCookies(response).find((line) => line.startsWith(`${MARKER}=`))?.split(";")[0].slice(MARKER.length + 1) ?? null;
  expect(response.headers.get("x-tuckaway-session-ended")).toBe(value === "out" ? null : value);
  return value;
};
const renewedRefresh = (response: Response) => {
  const line = setCookies(response).find((each) => each.startsWith(`${SESSION_COOKIE}=base64-`));
  return line ? (JSON.parse(Buffer.from(line.split(";")[0].slice(SESSION_COOKIE.length + "=base64-".length), "base64url").toString()) as { refresh_token: string }).refresh_token : null;
};
const signedOut = (response: Response) => response.status === 307 && response.headers.get("location")?.startsWith("https://tuckaway.example/sign-in") === true;
const isBusy = (response: Response) => response.status === 503 && response.headers.get("x-tuckaway-busy") === "1" && response.headers.get("retry-after") === "60";

/** Ten minutes ago, as a cookie claims: the library would refresh it. */
const ranOut = () => nowSeconds() - 600;
/** In an hour: nothing is due. */
const works = () => nowSeconds() + 3600;

/** A real session: signed with `key`, its refresh token one the service knows. */
async function realSession(key: SigningKey, expiresAt: number, refreshToken = "real-refresh", sessionId = SESSION_ID) {
  service.live.set(refreshToken, { sub: SUB, sessionId });
  return cookieOf(storedSession(await signedToken(key, claimsFor(SUB, sessionId, expiresAt)), refreshToken, expiresAt, USER));
}

/** A hand-made cookie: a session that never existed, with a signature nobody made. */
const handMade = (header: Record<string, unknown>, expiresAt: number, i = 0) =>
  cookieOf(storedSession(madeUpToken(header, claimsFor(i % 2 ? OTHER_SUB : SUB, sessionIdOf(i), expiresAt)), `made-up-refresh-${i}`, expiresAt));

describe("hand-made cookies, while the project publishes its keys (test 10)", () => {
  it("make no call at all with a made-up signature on the real key id, 1,000 from one address and 1,000 from 50", async () => {
    const proxy = await freshProxy();
    for (const spread of [1, 50]) {
      for (let i = 0; i < 1000; i += 1) {
        const response = await proxy(ask("/", { cookie: handMade({ alg: "ES256", kid: current.kid, typ: "JWT" }, i % 3 ? ranOut() : works(), i), from: `203.0.113.${i % spread}` }));
        expect(signedOut(response)).toBe(true);
        expect(clearsSession(response)).toBe(true);
        expect(marker(response)).toBeNull();
      }
    }
    expect(service.calls).toMatchObject({ token: 0, user: 0, logout: 0, keys: 1 });
  });

  it("reach the token endpoint no more than the shared allowance lets them, with made-up key ids or HS256, and never /user", async () => {
    const proxy = await freshProxy();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const send = async (count: number, offset: number) => {
      const outcomes = { signedOut: 0, busy: 0 };
      for (let i = offset; i < offset + count; i += 1) {
        const header = i % 2 ? { alg: "HS256", typ: "JWT" } : { alg: "ES256", kid: `made-up-${i}`, typ: "JWT" };
        const response = await proxy(ask("/", { cookie: handMade(header, i % 3 ? ranOut() : works(), i), from: `203.0.113.${i % 50}` }));
        expect(marker(response)).toBeNull();
        if (signedOut(response)) {
          expect(clearsSession(response)).toBe(true);
          outcomes.signedOut += 1;
        } else {
          expect(isBusy(response)).toBe(true);
          expect(setCookies(response)).toEqual([]);
          outcomes.busy += 1;
        }
      }
      return outcomes;
    };
    expect(await send(1000, 0)).toEqual({ signedOut: 6, busy: 994 });
    expect(service.calls.token).toBe(6);
    vi.setSystemTime(START + MINUTE);
    expect(await send(100, 1000)).toEqual({ signedOut: 1, busy: 99 });
    vi.setSystemTime(START + 3 * MINUTE);
    expect(await send(100, 1100)).toEqual({ signedOut: 2, busy: 98 });
    expect(service.calls.token).toBe(9);
    expect(service.calls.user).toBe(0);
    // Unknown key ids fetch the key set at most once a minute.
    expect(service.calls.keys).toBeLessThanOrEqual(3);
    expect(log.mock.calls.filter(([line]) => line === JSON.stringify({ source: "auth", event: "refresh_budget", kind: "page" }))).toHaveLength(994 + 99 + 98);

    // Someone signed in, at another address, then refreshes as usual.
    const response = await proxy(ask("/settings", { cookie: await realSession(current, ranOut()), from: "198.51.100.1" }));
    expect(passed(response)).toBe(true);
    expect(renewedRefresh(response)).toBe("renewed-refresh-1");
  });

  it("can't make a signed-in person at another address see busy, from 1,000 addresses at once", async () => {
    const proxy = await freshProxy();
    vi.spyOn(console, "log").mockImplementation(() => {});
    for (let i = 0; i < 1000; i += 1) {
      const header = [{ alg: "ES256", kid: current.kid }, { alg: "ES256", kid: `made-up-${i}` }, { alg: "HS256" }, { alg: "RS256" }][i % 4];
      await proxy(ask("/api/items", { cookie: handMade(header, ranOut(), i), from: `198.18.${i >> 8}.${i & 255}` }));
    }
    // The service's 30 at once were never used up.
    expect(service.calls.token).toBeLessThanOrEqual(6);
    for (let i = 0; i < 10; i += 1) {
      const response = await proxy(ask("/settings", { cookie: await realSession(current, ranOut(), `person-${i}`, sessionIdOf(500 + i)), from: `192.0.2.${i}` }));
      expect(passed(response), `person ${i}`).toBe(true);
    }
  });

  it("make a session busy for no one else: one real access token with made-up refresh tokens gets the session's budget alone", async () => {
    const proxy = await freshProxy();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const expiresAt = ranOut();
    const token = await signedToken(current, claimsFor(SUB, SESSION_ID, expiresAt));
    let busy = 0;
    for (let i = 0; i < 100; i += 1) {
      const response = await proxy(ask("/settings", { cookie: cookieOf(storedSession(token, `made-up-refresh-${i}`, expiresAt)), from: `203.0.113.${i}` }));
      if (isBusy(response)) busy += 1;
    }
    expect(service.calls.token).toBe(12);
    expect(busy).toBe(88);
    vi.setSystemTime(START + 5 * MINUTE);
    await proxy(ask("/settings", { cookie: cookieOf(storedSession(token, "made-up-refresh-again", expiresAt)), from: "203.0.113.200" }));
    expect(service.calls.token).toBe(13);
    // Another account's session, refreshing at the same moment, has its own.
    const response = await proxy(ask("/settings", { cookie: await realSession(current, ranOut(), "someone-else", sessionIdOf(7)), from: "203.0.113.201" }));
    expect(passed(response)).toBe(true);
  });

  it("give PR 1's busy answers over a budget, each logged by cause and kind alone", async () => {
    const proxy = await freshProxy();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    for (let i = 0; i < 6; i += 1) await proxy(ask("/", { cookie: handMade({ alg: "HS256" }, ranOut(), i), from: `203.0.113.${i}` }));
    log.mockClear();
    const cookie = handMade({ alg: "HS256" }, ranOut(), 99);
    const page = await proxy(ask("/settings", { cookie, from: "198.51.100.9" }));
    expect(isBusy(page)).toBe(true);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await page.text()).toContain("<h1>Tuckaway is busy</h1>");
    const api = await proxy(ask("/api/items", { cookie, from: "198.51.100.9" }));
    expect(isBusy(api)).toBe(true);
    expect(await api.json()).toEqual({ error: "session_busy", message: expect.any(String) });
    expect(log.mock.calls).toEqual([[JSON.stringify({ source: "auth", event: "refresh_budget", kind: "page" })], [JSON.stringify({ source: "auth", event: "refresh_budget", kind: "api" })]]);
    expect(service.calls.token).toBe(6);
  });
});

describe("with legacy keys (an empty key set)", () => {
  beforeEach(() => {
    service.keys = [];
  });

  it("let at most 12, then 4 a minute, of 1,000 hand-made cookies from one address reach the token endpoint, and a person elsewhere still refreshes", async () => {
    const proxy = await freshProxy();
    vi.spyOn(console, "log").mockImplementation(() => {});
    for (let i = 0; i < 1000; i += 1) await proxy(ask("/", { cookie: handMade({ alg: "HS256" }, ranOut(), i), from: "203.0.113.7" }));
    expect(service.calls.token).toBe(12);
    vi.setSystemTime(START + MINUTE);
    for (let i = 0; i < 100; i += 1) await proxy(ask("/", { cookie: handMade({ alg: "HS256" }, ranOut(), i), from: "203.0.113.7" }));
    expect(service.calls.token).toBe(16);

    // A legacy project's own token, checked with /user as today.
    const expiresAt = ranOut();
    service.live.set("legacy-refresh", { sub: SUB, sessionId: SESSION_ID });
    const response = await proxy(ask("/settings", { cookie: cookieOf(storedSession(madeUpToken({ alg: "HS256", typ: "JWT" }, claimsFor(SUB, SESSION_ID, expiresAt)), "legacy-refresh", expiresAt)), from: "198.51.100.1" }));
    // Renewed: the service now signs with its new key, which the library checks.
    expect(passed(response)).toBe(true);
    expect(renewedRefresh(response)).toBe("renewed-refresh-1");
  });
});

describe("Sign out, posted with a hand-made cookie and the app's own headers", () => {
  const OWN = { "sec-fetch-site": "same-origin", origin: "https://tuckaway.example", host: "tuckaway.example" };
  const POST_OF = async (gate: Response) => (await import("./app/api/sign-out/route")).POST(ask("/api/sign-out", { method: "POST", cookie: passedCookies(gate), headers: OWN }));

  it.each([
    ["a cookie of the wrong shape", () => `${SESSION_COOKIE}=base64-${part({ access_token: "made.up", expires_at: nowSeconds() + 3600 })}`],
    ["a made-up signature on the real key id", () => handMade({ alg: "ES256", kid: "current-key" }, works())],
  ])("makes no call for %s, and the reply clears the cookies and signs this browser out", async (_name, made) => {
    const proxy = await freshProxy();
    const { POST } = await import("./app/api/sign-out/route");
    const cookie = `${made()}; other=kept`;
    const gate = await proxy(ask("/api/sign-out", { method: "POST", cookie, headers: OWN }));
    expect(passed(gate)).toBe(true);
    // The route gets the request without the session's cookies...
    expect(passedCookies(gate)).toBe("other=kept");
    expect(clearsSession(gate)).toBe(true);
    expect(marker(gate)).toBeNull();
    // ...so it finds no session to end.
    const reply = await POST(ask("/api/sign-out", { method: "POST", cookie: passedCookies(gate), headers: OWN }));
    expect(reply.status).toBe(303);
    expect(marker(reply)).toBe("out");
    expect(service.calls).toMatchObject({ token: 0, user: 0, logout: 0 });
  });

  it("passes on no cookie it couldn't check: an unknown key id claiming a working token, while the shared allowance is used up, makes no call", async () => {
    const proxy = await freshProxy();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { POST } = await import("./app/api/sign-out/route");
    for (let i = 0; i < 6; i += 1) await proxy(ask("/", { cookie: handMade({ alg: "HS256" }, ranOut(), i), from: `203.0.113.${i}` }));
    expect(service.calls.token).toBe(6);
    const gate = await proxy(ask("/api/sign-out", { method: "POST", cookie: `${handMade({ alg: "ES256", kid: "made-up-key" }, works(), 77)}; other=kept`, from: "198.51.100.5", headers: OWN }));
    expect(passed(gate)).toBe(true);
    expect(passedCookies(gate)).toBe("other=kept");
    expect(clearsSession(gate)).toBe(true);
    expect(marker(gate)).toBeNull();
    const reply = await POST(ask("/api/sign-out", { method: "POST", cookie: passedCookies(gate), headers: OWN }));
    expect(reply.status).toBe(303);
    expect(marker(reply)).toBe("out");
    expect(service.calls).toMatchObject({ token: 6, user: 0, logout: 0 });
  });

  it("passes on the cookies of a verified session over its budget, as PR 1's busy Sign out", async () => {
    const proxy = await freshProxy();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const expiresAt = ranOut();
    const token = await signedToken(current, claimsFor(SUB, SESSION_ID, expiresAt));
    for (let i = 0; i < 12; i += 1) await proxy(ask("/settings", { cookie: cookieOf(storedSession(token, `made-up-refresh-${i}`, expiresAt)), from: `203.0.113.${i}` }));
    expect(service.calls.token).toBe(12);
    const cookie = cookieOf(storedSession(token, "made-up-refresh-12", expiresAt));
    const gate = await proxy(ask("/api/sign-out", { method: "POST", cookie, from: "198.51.100.5", headers: OWN }));
    expect(passed(gate)).toBe(true);
    expect(passedCookies(gate)).toBe(cookie);
    expect(setCookies(gate)).toEqual([]);
    // Its token has run out, so the route signs this browser out and asks the service nothing.
    const reply = await POST_OF(gate);
    expect(marker(reply)).toBe("out");
    expect(service.calls).toMatchObject({ token: 12, user: 0, logout: 0 });
  });

  it("refreshes a real session it can't check once, then passes Sign out the renewed session, which it ends", async () => {
    const proxy = await freshProxy();
    const gate = await proxy(ask("/api/sign-out", { method: "POST", cookie: await realSession(removed, works()), headers: OWN }));
    expect(passed(gate)).toBe(true);
    expect(renewedRefresh(gate)).toBe("renewed-refresh-1");
    expect(passedCookies(gate)).toContain(`${SESSION_COOKIE}=base64-`);
    const reply = await POST_OF(gate);
    expect(marker(reply)).toBe("out");
    expect(service.calls).toMatchObject({ token: 1, user: 0, logout: 1 });
  });

  it("still ends a real session with one logout, as before", async () => {
    const proxy = await freshProxy();
    const { POST } = await import("./app/api/sign-out/route");
    const cookie = await realSession(current, works());
    const gate = await proxy(ask("/api/sign-out", { method: "POST", cookie, headers: OWN }));
    expect(passedCookies(gate)).toBe(cookie);
    const reply = await POST(ask("/api/sign-out", { method: "POST", cookie: passedCookies(gate), headers: OWN }));
    expect(marker(reply)).toBe("out");
    expect(service.calls).toMatchObject({ token: 0, user: 0, logout: 1 });
  });
});

describe("a capture with a token, whatever session cookie comes with it", () => {
  const TOKEN = { authorization: "Bearer tk_made_up_token_value" };

  it("is passed on without the cookie: not a session, over a budget, or refused", async () => {
    const proxy = await freshProxy();
    vi.spyOn(console, "log").mockImplementation(() => {});
    for (let i = 0; i < 6; i += 1) await proxy(ask("/", { cookie: handMade({ alg: "HS256" }, ranOut(), i), from: `203.0.113.${i}` }));
    for (const cookie of ["garbage", handMade({ alg: "ES256", kid: "current-key" }, ranOut(), 10), handMade({ alg: "HS256" }, ranOut(), 11)]) {
      for (const path of ["/api/capture", "/api/capture/upload"]) {
        const response = await proxy(ask(path, { method: "POST", cookie: `${cookie.startsWith(SESSION_COOKIE) ? cookie : `${SESSION_COOKIE}=${cookie}`}; other=kept`, from: "198.51.100.4", headers: TOKEN }));
        expect(passed(response), path).toBe(true);
        expect(passedCookies(response), path).toBe("other=kept");
      }
    }
    expect(service.calls.token).toBe(6);
  });
});

describe("an unverifiable cookie's one refresh", () => {
  type Expiry = { name: string; at: () => number };
  const EXPIRIES: Expiry[] = [
    { name: "ran out", at: ranOut },
    { name: "in its last 90 seconds", at: () => nowSeconds() + 30 },
    { name: "still working", at: works },
  ];

  describe.each(EXPIRIES)("for a session that $name", ({ at }) => {
    it.each([
      ["signed by a key taken out of the set", () => realSession(removed, at())],
      [
        "from before a key change, with an HS256 token",
        async () => {
          service.live.set("old-refresh", { sub: SUB, sessionId: SESSION_ID });
          return cookieOf(storedSession(madeUpToken({ alg: "HS256", typ: "JWT" }, claimsFor(SUB, SESSION_ID, at())), "old-refresh", at(), USER));
        },
      ],
    ])("carries a real session %s on after exactly one refresh, with no sign-out and no /user", async (_name, made) => {
      const proxy = await freshProxy();
      const response = await proxy(ask("/settings", { cookie: await made(), from: "203.0.113.7" }));
      expect(passed(response)).toBe(true);
      expect(renewedRefresh(response)).toBe("renewed-refresh-1");
      expect(marker(response)).toBeNull();
      expect(service.calls).toMatchObject({ token: 1, user: 0, keys: 1 });
    });

    it("signs the session of an account the owner has stopped out with the stopped marker, clearing the cookies", async () => {
      const proxy = await freshProxy();
      service.stopped.add("stopped-refresh");
      const cookie = cookieOf(storedSession(madeUpToken({ alg: "ES256", kid: "removed-key" }, claimsFor(SUB, SESSION_ID, at())), "stopped-refresh", at()));
      const response = await proxy(ask("/settings", { cookie: `${cookie}; other=kept` }));
      expect(signedOut(response)).toBe(true);
      expect(marker(response)).toBe("stopped");
      expect(clearsSession(response)).toBe(true);
      // After the failed refresh the library was not asked to check the old token.
      expect(service.calls).toMatchObject({ token: 1, user: 0, keys: 1 });
    });

    it.each(["refresh_token_not_found", "codeless"] as const)("finds no session when the service refuses the refresh token (%s): signed out, cleared, and no marker", async (refusal) => {
      const proxy = await freshProxy();
      service.refusal = refusal;
      const passedOn = await proxy(ask("/sign-in", { cookie: `${handMade({ alg: "HS256" }, at())}; other=kept` }));
      expect(passed(passedOn)).toBe(true);
      expect(passedCookies(passedOn)).toBe("other=kept");
      expect(clearsSession(passedOn)).toBe(true);
      expect(marker(passedOn)).toBeNull();
      expect(service.calls).toMatchObject({ token: 1, user: 0, keys: 1 });
    });

    it("is busy, keeping the cookies, when the refresh is turned away for the allowance", async () => {
      const proxy = await freshProxy();
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      service.bucket = { tokens: 0, at: Date.now() };
      const response = await proxy(ask("/settings", { cookie: handMade({ alg: "ES256", kid: "removed-key" }, at()) }));
      expect(isBusy(response)).toBe(true);
      expect(setCookies(response)).toEqual([]);
      expect(log.mock.calls).toEqual([[JSON.stringify({ source: "auth", event: "refresh_limited", kind: "page" })]]);
      expect(service.calls).toMatchObject({ token: 1, user: 0, keys: 1 });
    });
  });

  it("is busy, keeping the cookies, when the service gives no answer after the library's own retries", async () => {
    const proxy = await freshProxy();
    vi.useFakeTimers({ now: START });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    service.down = true;
    const asked = proxy(ask("/api/items", { cookie: handMade({ alg: "HS256" }, ranOut()) }));
    await vi.runAllTimersAsync();
    const response = await asked;
    expect(isBusy(response)).toBe(true);
    expect(setCookies(response)).toEqual([]);
    expect(log.mock.calls).toEqual([[JSON.stringify({ source: "auth", event: "refresh_unavailable", kind: "api" })]]);
    expect(service.calls.token).toBeGreaterThan(1);
    expect(service.calls).toMatchObject({ user: 0, keys: 1 });
  });
});

describe("a verified session, as today", () => {
  it("is checked with the guard's keys and makes no call while its token works", async () => {
    const proxy = await freshProxy();
    for (let i = 0; i < 20; i += 1) expect(passed(await proxy(ask("/settings", { cookie: await realSession(current, works()) })))).toBe(true);
    expect(service.calls).toMatchObject({ token: 0, user: 0, keys: 1 });
  });

  it("is refreshed once when its token has run out, and the new one is checked with the same keys", async () => {
    const proxy = await freshProxy();
    const response = await proxy(ask("/settings", { cookie: await realSession(current, ranOut()) }));
    expect(passed(response)).toBe(true);
    expect(renewedRefresh(response)).toBe("renewed-refresh-1");
    expect(service.calls).toMatchObject({ token: 1, user: 0, keys: 1 });
  });

  it("still gets the ended marker when its refresh token is gone, as before", async () => {
    const proxy = await freshProxy();
    const expiresAt = ranOut();
    const response = await proxy(ask("/settings", { cookie: cookieOf(storedSession(await signedToken(current, claimsFor(SUB, SESSION_ID, expiresAt)), "gone-refresh", expiresAt)) }));
    expect(signedOut(response)).toBe(true);
    expect(marker(response)).toBe("1");
  });
});

describe("the client with the request's cookies (test 9)", () => {
  it("is never made for a cookie that is not a session, or over a budget", async () => {
    const proxy = await freshProxy();
    vi.spyOn(console, "log").mockImplementation(() => {});
    for (const cookie of [`${SESSION_COOKIE}=garbage`, handMade({ alg: "ES256", kid: current.kid }, ranOut())]) {
      expect(signedOut(await proxy(ask("/settings", { cookie })))).toBe(true);
    }
    expect(clients.withCookies).toBe(0);
    for (let i = 0; i < 6; i += 1) await proxy(ask("/", { cookie: handMade({ alg: "HS256" }, ranOut(), i), from: `203.0.113.${i}` }));
    clients.withCookies = 0;
    expect(isBusy(await proxy(ask("/settings", { cookie: handMade({ alg: "HS256" }, ranOut(), 50), from: "198.51.100.1" })))).toBe(true);
    expect(clients.withCookies).toBe(0);
    expect(service.calls.token).toBe(6);
  });

  it("is made for a session the guard lets through, so the count above can see one", async () => {
    const proxy = await freshProxy();
    expect(passed(await proxy(ask("/settings", { cookie: await realSession(current, works()) })))).toBe(true);
    expect(clients.withCookies).toBe(1);
  });
});

describe("a project still signing with its legacy secret while it publishes a standby key", () => {
  beforeEach(() => {
    service.secret = true;
  });

  /** A real session there: an HS256 token that /user accepts. */
  const legacySession = (i: number) => {
    const refreshToken = `standby-refresh-${i}`;
    service.live.set(refreshToken, { sub: SUB, sessionId: sessionIdOf(i) });
    const access = madeUpToken({ alg: "HS256", typ: "JWT" }, claimsFor(SUB, sessionIdOf(i), works()));
    service.accepted.add(access);
    return cookieOf(storedSession(access, refreshToken, works(), USER));
  };

  it("refreshes one of 50 real sessions to learn how the service signs, checks the rest as with legacy keys, and makes none busy", async () => {
    const proxy = await freshProxy();
    for (let i = 0; i < 50; i += 1) {
      const response = await proxy(ask("/settings", { cookie: legacySession(i), from: `203.0.113.${i}` }));
      expect(passed(response), `session ${i}`).toBe(true);
      expect(isBusy(response)).toBe(false);
    }
    expect(service.calls).toMatchObject({ token: 1, user: 50, logout: 0 });
    expect(await signingRecord()).toMatchObject({ kind: "shared_secret" });

    // A new instance starts with no record, and learns once again.
    const next = await freshProxy();
    expect(await signingRecord()).toBeNull();
    for (let i = 50; i < 55; i += 1) expect(passed(await next(ask("/settings", { cookie: legacySession(i), from: `203.0.113.${i}` })))).toBe(true);
    expect(service.calls.token).toBe(2);
  });

  it("learns nothing from 1,000 made-up HS256 cookies whose refresh is refused, and lets no more than the shared allowance reach the token endpoint", async () => {
    const proxy = await freshProxy();
    vi.spyOn(console, "log").mockImplementation(() => {});
    for (let i = 0; i < 1000; i += 1) await proxy(ask("/", { cookie: handMade({ alg: "HS256", typ: "JWT" }, i % 2 ? ranOut() : works(), i), from: `203.0.113.${i % 50}` }));
    expect(service.calls).toMatchObject({ token: 6, user: 0 });
    expect(await signingRecord()).toBeNull();
  });
});

describe("this project's mode: the service signs with the key it publishes", () => {
  it("keeps made-up HS256 cookies unverifiable after any number of real refreshes", async () => {
    const proxy = await freshProxy();
    vi.spyOn(console, "log").mockImplementation(() => {});
    // Real refreshes of both kinds: five through the guard, for tokens of a
    // key taken out of the set, and twenty by the library, for verified ones.
    for (let i = 0; i < 5; i += 1) {
      expect(renewedRefresh(await proxy(ask("/settings", { cookie: await realSession(removed, ranOut(), `old-key-${i}`, sessionIdOf(i)), from: `192.0.2.${i}` })))).not.toBeNull();
    }
    for (let i = 0; i < 20; i += 1) {
      expect(renewedRefresh(await proxy(ask("/settings", { cookie: await realSession(current, ranOut(), `current-${i}`, sessionIdOf(100 + i)), from: `198.51.100.${i}` })))).not.toBeNull();
    }
    expect(service.calls.token).toBe(25);
    expect(await signingRecord()).toMatchObject({ kind: "asymmetric" });
    let busy = 0;
    for (let i = 0; i < 100; i += 1) if (isBusy(await proxy(ask("/", { cookie: handMade({ alg: "HS256", typ: "JWT" }, works(), i), from: `203.0.113.${i}` })))) busy += 1;
    // The one left of the shared six, and never /user, as checking them as with legacy keys would.
    expect(service.calls.token).toBe(26);
    expect(service.calls.user).toBe(0);
    expect(busy).toBe(99);
    expect(await signingRecord()).toMatchObject({ kind: "asymmetric" });
  });
});
