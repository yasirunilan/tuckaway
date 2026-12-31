import { createChunks } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_PAGE_POLICY } from "@/lib/auth/busy-page";

// "Tuckaway is busy" (USE-162), through the real sign-in library and
// @supabase/ssr, with only the network replaced. The other proxy tests replace
// the library, so they cannot show what this one does: when the sign-in
// service turns a refresh away (threat 253) or gives no answer (threat 124),
// the session's cookies are kept, and the proxy answers busy in the page's
// place instead of sending anyone to sign in.

const SUPABASE = "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = ["sb", "publishable", "test"].join("_");
const { proxy } = await import("./proxy");

const SUB = "11111111-1111-4111-8111-111111111111";
const USER = { id: SUB, aud: "authenticated", role: "authenticated", email: "busy@example.com", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-12-01T00:00:00Z" };
// Tests run in the development mode: the session cookie has no prefix.
const SESSION_COOKIE = "tuckaway-auth-token";

const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
/**
 * A token of the service's shape, made up here: HS256, and the project's key
 * set below is empty, as a project with legacy keys publishes. So the refresh
 * guard checks its shape alone (USE-225), and the library checks it with
 * `/user`, which answers below.
 */
const token = (exp: number) => `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: SUB, exp, iat: exp - 3600, aud: "authenticated", role: "authenticated", session_id: SESSION_ID })}.${part("signature")}`;
const session = (expiresAt: number, refresh = "made-up-refresh") => ({ access_token: token(expiresAt), token_type: "bearer", expires_in: 3600, expires_at: expiresAt, refresh_token: refresh, user: USER });
const cookieOf = (value: unknown) => `${SESSION_COOKIE}=base64-${part(value)}`;
const nowSeconds = () => Math.floor(Date.now() / 1000);
/** A session whose access token ran out ten minutes ago: the proxy must refresh it. */
const expired = () => cookieOf(session(nowSeconds() - 600));

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-supabase-api-version": "2024-01-01" } });
const TOKEN_ANSWERS = {
  limited: () => json(429, { code: "over_request_rate_limit", message: "Request rate limit reached" }),
  gone: () => json(400, { code: "refresh_token_not_found", message: "Invalid Refresh Token: Refresh Token Not Found" }),
  renewed: () => json(200, session(nowSeconds() + 3600, "renewed-refresh")),
  down: () => json(503, { message: "upstream unavailable" }),
  // The service's own error, as when the hook that keeps a session short is on and its function is missing or fails (USE-409).
  broken: () => json(500, { code: "unexpected_failure", message: "Error running hook URI: pg-functions://postgres/private/short_session" }),
};

type Call = { method: string; url: URL };
const net = {
  calls: [] as Call[],
  // The refresh guard's fetches of the key set, counted apart: this file is
  // about what the library asks (src/proxy-guard.test.ts counts them).
  keyFetches: 0,
  token: TOKEN_ANSWERS.limited as () => Response,
  state: "live" as string,
  // Runs as the database is asked for the session's state.
  asked: () => {},
};

beforeEach(() => {
  net.calls = [];
  net.token = TOKEN_ANSWERS.limited;
  net.state = "live";
  net.asked = () => {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.origin === SUPABASE && url.pathname === "/auth/v1/.well-known/jwks.json") {
      net.keyFetches += 1;
      return json(200, { keys: [] });
    }
    net.calls.push({ method, url });
    if (url.origin !== SUPABASE) throw new Error(`unexpected call to ${url.origin}`);
    if (url.pathname === "/auth/v1/token") return net.token();
    if (url.pathname === "/auth/v1/user") return json(200, USER);
    if (url.pathname === "/rest/v1/rpc/session_state") {
      net.asked();
      return json(200, net.state);
    }
    if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
    throw new Error(`unexpected call to ${url.pathname}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function ask(path: string, options: { method?: string; cookie?: string; headers?: Record<string, string> } = {}) {
  const headers = new Headers(options.headers);
  if (options.cookie) headers.set("cookie", options.cookie);
  return new NextRequest(`https://tuckaway.example${path}`, { method: options.method ?? "GET", headers });
}

const passed = (response: Response) => response.headers.get("x-middleware-next") === "1";
const setCookies = (response: Response) => response.headers.getSetCookie();
const passedCookies = (response: Response) => response.headers.get("x-middleware-request-cookie") ?? "";
const calledFor = (pathname: string) => net.calls.filter((call) => call.url.pathname === pathname);

/** What every busy answer carries, whatever its body. */
function expectBusyHeaders(response: Response) {
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe("60");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  // Fixed, so USE-208's service worker can tell busy from any other 5xx.
  expect(response.headers.get("x-tuckaway-busy")).toBe("1");
  // No session cookie written, none deleted, and no ended marker.
  expect(setCookies(response)).toEqual([]);
  expect(response.headers.get("x-tuckaway-session-ended")).toBeNull();
  expect(passed(response)).toBe(false);
  // Busy is decided before the session probe.
  expect(calledFor("/rest/v1/rpc/session_state")).toEqual([]);
}

describe("an expired session whose refresh the sign-in service turns away (429)", () => {
  it("gets the busy page for a page, at its own address, with the cookies kept", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const response = await proxy(ask("/settings", { cookie: expired() }));
    expectBusyHeaders(response);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toBe(BUSY_PAGE_POLICY);
    expect(response.headers.get("location")).toBeNull();
    const body = await response.text();
    expect(body).toContain("<h1>Tuckaway is busy</h1>");
    expect(body).not.toContain("<script");
    expect(body).not.toContain("Not saved yet");
    // One refresh, refused; nothing asked after it.
    expect(calledFor("/auth/v1/token")).toHaveLength(1);
    expect(net.calls).toHaveLength(1);
    // One line, naming the cause and the kind of address only.
    expect(log.mock.calls).toEqual([[JSON.stringify({ source: "auth", event: "refresh_limited", kind: "page" })]]);
  });

  it("puts nothing from the request in the page", async () => {
    for (const path of ["/share?id=<b>x</b>", "/items/%3Cb%3Ex%3C%2Fb%3E", "/settings?next=%22%3E%3Cscript%3E"]) {
      const body = await (await proxy(ask(path, { cookie: expired() }))).text();
      expect(body, path).not.toMatch(/<b>|%3C|script|x<\/b>/i);
    }
  });

  // The plan's addendum, 2: only where the worker kept a share is it true
  // that something was kept. `/share?missed=1` is where the share target's
  // fallback sends people when no worker caught the share.
  it("adds the share lines only at a share's address: one id of the inbox's shape, and no missed", async () => {
    const ID = "00000000-0000-4000-8000-000000000000";
    const share = await (await proxy(ask(`/share?id=${ID}`, { cookie: expired() }))).text();
    expect(share).toContain("Not saved yet");
    expect(share).toContain("What was shared is kept on this device for up to 10 minutes. Wait a minute, then try again.");
    for (const path of ["/share", "/share?missed=1", "/share?id=x", `/share?id=${ID}&missed=1`, `/share?id=${ID}&id=${ID}`, "/shared"]) {
      const response = await proxy(ask(path, { cookie: expired() }));
      expectBusyHeaders(response);
      const other = await response.text();
      expect(other, path).toContain("<h1>Tuckaway is busy</h1>");
      expect(other, path).toContain('<p class="body">Wait a minute, then try again.</p>');
      expect(other, path).not.toContain("Not saved yet");
      expect(other, path).not.toContain("kept on this device");
    }
  });

  // arch194's review of the filter (587e2078): when the library removes the
  // session it also clears every pending Google sign-in's verifier, and
  // @supabase/ssr writes those removals at once, in calls of their own, not
  // with the session's. Each of those calls is held back too.
  it("writes no cookie at all with a Google sign-in under way: its verifier slot and the index of flows are kept too", async () => {
    const FLOW = "AbCdEfGh12345678";
    const pending = [`${SESSION_COOKIE}-flows-code-verifier=base64-${part([FLOW])}`, `${SESSION_COOKIE}-flow-${FLOW}-code-verifier=base64-${part("made-up-verifier/PKCE")}`];
    const response = await proxy(ask("/settings", { cookie: [expired(), ...pending].join("; ") }));
    expectBusyHeaders(response);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(calledFor("/auth/v1/token")).toHaveLength(1);
  });

  it("answers HEAD with the same headers and no body", async () => {
    const response = await proxy(ask("/", { method: "HEAD", cookie: expired() }));
    expectBusyHeaders(response);
    expect(response.headers.get("content-security-policy")).toBe(BUSY_PAGE_POLICY);
    expect(await response.text()).toBe("");
  });

  it("gets the busy page at every sign-in page and both Google steps, never a code step", async () => {
    for (const path of ["/sign-in", "/sign-in/create", "/sign-in/app-code", "/sign-in/google", "/sign-in/google/callback?code=x"]) {
      const response = await proxy(ask(path, { cookie: expired() }));
      expectBusyHeaders(response);
      expect(await response.text(), path).toContain("<h1>Tuckaway is busy</h1>");
    }
  });

  it("answers an endpoint with the busy 503 and this request's policy", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const response = await proxy(ask("/api/items", { cookie: expired() }));
    expectBusyHeaders(response);
    expect(await response.json()).toEqual({ error: "session_busy", message: expect.any(String) });
    expect(response.headers.get("content-security-policy")).toMatch(/script-src [^;]*'nonce-/);
    expect(log.mock.calls).toEqual([[JSON.stringify({ source: "auth", event: "refresh_limited", kind: "api" })]]);
    // The session check too: the tab reads it as "unknown" and does nothing.
    expectBusyHeaders(await proxy(ask("/api/session", { cookie: expired() })));
  });

  it("answers a server action called by script with plain text, and a form posted before scripts ran with the busy page", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const action = await proxy(ask("/settings", { method: "POST", cookie: expired(), headers: { "next-action": "0123abcd" } }));
    expectBusyHeaders(action);
    expect(action.headers.get("content-type")).toBe("text/plain");
    expect(await action.text()).toBe("session_busy");

    const form = await proxy(ask("/settings", { method: "POST", cookie: expired(), headers: { "content-type": "application/x-www-form-urlencoded" } }));
    expectBusyHeaders(form);
    expect(form.headers.get("content-security-policy")).toBe(BUSY_PAGE_POLICY);
    expect(await form.text()).toContain("<h1>Tuckaway is busy</h1>");
  });

  it("passes a capture with a token on, without the session, and answers one without a token busy", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const cookie = `${expired()}; other=kept`;
    for (const path of ["/api/capture", "/api/capture/upload"]) {
      const withToken = await proxy(ask(path, { method: "POST", cookie, headers: { authorization: "Bearer tk_made_up_token_value" } }));
      expect(passed(withToken), path).toBe(true);
      expect(passedCookies(withToken)).toBe("other=kept");
      expect(setCookies(withToken)).toEqual([]);

      expectBusyHeaders(await proxy(ask(path, { method: "POST", cookie })));
      expectBusyHeaders(await proxy(ask(path, { method: "POST", cookie, headers: { authorization: "Basic dXNlcjpwYXNz" } })));
    }
  });

  it("passes the worker's, the backup's, the share target's and the picture cache's addresses on, without the session", async () => {
    for (const [path, method] of [["/api/worker/run", "POST"], ["/api/backup/run", "POST"], ["/share-target", "POST"], ["/api/session/clear-cache", "POST"]]) {
      const response = await proxy(ask(path, { method, cookie: `${expired()}; other=kept` }));
      expect(passed(response), path).toBe(true);
      expect(passedCookies(response), path).toBe("other=kept");
      expect(setCookies(response), path).toEqual([]);
    }
  });

  it("passes Sign out on with the session's cookies as they are", async () => {
    const cookie = `${expired()}; other=kept`;
    const response = await proxy(ask("/api/sign-out", { method: "POST", cookie }));
    expect(passed(response)).toBe(true);
    expect(passedCookies(response)).toBe(cookie);
    expect(setCookies(response)).toEqual([]);
  });

  it("answers an address no route has as today", async () => {
    const response = await proxy(ask("/api/%zz", { cookie: expired() }));
    expect(response.status).toBe(404);
    expect(setCookies(response)).toEqual([]);
  });
});

describe("Sign out, for a session that has given only the email code", () => {
  it("is passed on with its cookies, which every other public path loses", async () => {
    net.state = "second_factor_required";
    const live = cookieOf(session(nowSeconds() + 3600));
    const signOut = await proxy(ask("/api/sign-out", { method: "POST", cookie: live }));
    expect(passed(signOut)).toBe(true);
    expect(passedCookies(signOut)).toBe(live);

    const capture = await proxy(ask("/api/capture", { method: "POST", cookie: live }));
    expect(passed(capture)).toBe(true);
    expect(passedCookies(capture)).toBe("");
  });
});

describe("the controls", () => {
  it("clears a session whose refresh token is gone, with the ended marker, and sends it to sign-in, as before", async () => {
    net.token = TOKEN_ANSWERS.gone;
    const response = await proxy(ask("/settings", { cookie: expired() }));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://tuckaway.example/sign-in?next=%2Fsettings");
    expect(setCookies(response).some((line) => line.startsWith(`${SESSION_COOKIE}=;`))).toBe(true);
    expect(setCookies(response).some((line) => line.startsWith("tuckaway-session-ended=1"))).toBe(true);
  });

  it("keeps a renewed session, on the reply and on the request", async () => {
    net.token = TOKEN_ANSWERS.renewed;
    const response = await proxy(ask("/settings", { cookie: expired() }));
    expect(passed(response)).toBe(true);
    const written = setCookies(response).find((line) => line.startsWith(`${SESSION_COOKIE}=base64-`));
    expect(written).toBeDefined();
    const value = written!.split(";")[0].slice(SESSION_COOKIE.length + 1);
    expect(passedCookies(response)).toBe(`${SESSION_COOKIE}=${value}`);
    expect(JSON.parse(Buffer.from(value.slice("base64-".length), "base64url").toString()).refresh_token).toBe("renewed-refresh");
  });

  it("asks for no refresh while the access token works", async () => {
    const response = await proxy(ask("/settings", { cookie: cookieOf(session(nowSeconds() + 3600)) }));
    expect(passed(response)).toBe(true);
    expect(calledFor("/auth/v1/token")).toEqual([]);
  });

  it("lets a session through when the refusal comes inside its token's last 90 seconds, which the library keeps", async () => {
    const response = await proxy(ask("/settings", { cookie: cookieOf(session(nowSeconds() + 30)) }));
    expect(calledFor("/auth/v1/token")).toHaveLength(1);
    expect(passed(response)).toBe(true);
    expect(setCookies(response)).toEqual([]);
  });

  // The refusal holds nothing back once the request is signed in, so the
  // proxy's own sign-out of a session the database says has ended still
  // clears the cookies (arch194's review of #201).
  it("clears a session the database says has ended, with the ended marker, when the refusal came inside its token's last 90 seconds", async () => {
    net.state = "ended";
    const response = await proxy(ask("/settings", { cookie: cookieOf(session(nowSeconds() + 30)) }));
    expect(calledFor("/auth/v1/token")).toHaveLength(1);
    expect(calledFor("/auth/v1/logout").map((call) => call.url.searchParams.get("scope"))).toEqual(["local"]);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://tuckaway.example/sign-in?next=%2Fsettings");
    expect(setCookies(response).some((line) => line.startsWith(`${SESSION_COOKIE}=;`))).toBe(true);
    expect(setCookies(response).some((line) => line.startsWith("tuckaway-session-ended=1"))).toBe(true);
    // On the request too: a public page passed on doesn't see the session.
    const passedOn = await proxy(ask("/sign-in", { cookie: `${cookieOf(session(nowSeconds() + 30))}; other=kept` }));
    expect(passed(passedOn)).toBe(true);
    expect(passedCookies(passedOn)).toBe("other=kept");
    expect(setCookies(passedOn).some((line) => line.startsWith(`${SESSION_COOKIE}=;`))).toBe(true);
    expect(setCookies(passedOn).some((line) => line.startsWith("tuckaway-session-ended=1"))).toBe(true);
  });

  // qa206s's round 2 note 2 on #201: the token runs out between the refusal
  // and the database's answer, and the library's sign-out then ends on the
  // refusal it keeps, removing nothing. Nothing is kept for an ended session.
  it("clears a session the database says has ended when its token ran out after the refusal inside its last 90 seconds", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-22T00:00:00Z"), toFake: ["Date"] });
    net.state = "ended";
    net.asked = () => vi.setSystemTime(Date.now() + 2000);
    for (const [path, extra] of [["/settings", ""], ["/sign-in", "; other=kept"]] as const) {
      vi.setSystemTime(Date.parse("2026-12-22T00:00:00Z"));
      const response = await proxy(ask(path, { cookie: `${cookieOf(session(nowSeconds() + 1))}${extra}` }));
      expect(setCookies(response).some((line) => line.startsWith(`${SESSION_COOKIE}=;`)), path).toBe(true);
      expect(setCookies(response).some((line) => line.startsWith("tuckaway-session-ended=1")), path).toBe(true);
      if (path === "/settings") expect(response.headers.get("location")).toBe("https://tuckaway.example/sign-in?next=%2Fsettings");
      // On the request too: a public page passed on doesn't see the session.
      else expect(passedCookies(response)).toBe("other=kept");
    }
  });

  // qa206s's round 2 note 3 on #201: a hand-made cookie whose expiry isn't a
  // whole number, which the watch can't read, on an ended session.
  it("clears a session the database says has ended when its stored expiry isn't a whole number", async () => {
    net.state = "ended";
    const response = await proxy(ask("/settings", { cookie: cookieOf(session(nowSeconds() + 30.5)) }));
    expect(response.status).toBe(307);
    expect(setCookies(response).some((line) => line.startsWith(`${SESSION_COOKIE}=;`))).toBe(true);
    expect(setCookies(response).some((line) => line.startsWith("tuckaway-session-ended=1"))).toBe(true);
  });

  // arch194's review of the filter (587e2078): the hold is let go inside the
  // token's last 90 seconds only if the watch reads the session's expiry, and
  // a long session, as the app wrote one before USE-409, is in chunks.
  it("clears every chunk of a session the database says has ended, when the refusal came inside its token's last 90 seconds", async () => {
    net.state = "ended";
    const long = { ...session(nowSeconds() + 30), user: { ...USER, user_metadata: { note: "x".repeat(3000) } } };
    const chunks = createChunks(SESSION_COOKIE, `base64-${part(long)}`);
    expect(chunks.map((chunk) => chunk.name)).toEqual([`${SESSION_COOKIE}.0`, `${SESSION_COOKIE}.1`]);
    const response = await proxy(ask("/settings", { cookie: chunks.map(({ name, value }) => `${name}=${value}`).join("; ") }));
    expect(calledFor("/auth/v1/token")).toHaveLength(1);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://tuckaway.example/sign-in?next=%2Fsettings");
    for (const { name } of chunks) expect(setCookies(response).some((line) => line.startsWith(`${name}=;`)), name).toBe(true);
    expect(setCookies(response).some((line) => line.startsWith("tuckaway-session-ended=1"))).toBe(true);
  });

  it("sends a visitor with no session to sign in, asking nothing of the service", async () => {
    const response = await proxy(ask("/settings"));
    expect(response.status).toBe(307);
    expect(net.calls).toEqual([]);
  });
});

describe("the sign-in service down (threat 124, Done when 4)", () => {
  // A 500 too: with the session hook on and its function missing, nobody is
  // signed out, and turning the hook off is enough (USE-409).
  it.each(["down", "broken"] as const)("gives busy, with the cookies kept, once the library's own retries are spent (%s)", async (answer) => {
    vi.useFakeTimers();
    net.token = TOKEN_ANSWERS[answer];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const asked = proxy(ask("/settings", { cookie: expired() }));
    await vi.runAllTimersAsync();
    const response = await asked;
    expectBusyHeaders(response);
    expect(await response.text()).toContain("<h1>Tuckaway is busy</h1>");
    // The library tried more than once: a 500 and a 503 are ones it retries.
    expect(calledFor("/auth/v1/token").length).toBeGreaterThan(1);
    expect(log.mock.calls).toEqual([[JSON.stringify({ source: "auth", event: "refresh_unavailable", kind: "page" })]]);
  });

  it("gives busy, with the cookies kept, when the service cannot be reached at all", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let tries = 0;
    vi.stubGlobal("fetch", async () => {
      tries += 1;
      throw new TypeError("fetch failed");
    });
    const asked = proxy(ask("/api/items", { cookie: expired() }));
    await vi.runAllTimersAsync();
    const response = await asked;
    expectBusyHeaders(response);
    expect(await response.json()).toEqual({ error: "session_busy", message: expect.any(String) });
    // The library tried more than once: a network failure is one it retries.
    expect(tries).toBeGreaterThan(1);
    expect(log.mock.calls).toEqual([[JSON.stringify({ source: "auth", event: "refresh_unavailable", kind: "api" })]]);
  });
});
