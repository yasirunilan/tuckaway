import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionCookieOptions } from "@/lib/supabase/cookie-options";

import { finishGoogleSignIn, googleSignInEnabled, startGoogleSignIn, type GoogleCallbackSettings } from "./google-flow";

// "Continue with Google", stage 1 (USE-119), through the real sign-in
// library with Supabase's endpoints mocked: nothing here calls Google or
// Supabase. The library writes the PKCE verifier on the start step; the
// callback reads it back, as a browser would carry it.

const SUPABASE = "https://abcdefghijklmnopqrst.supabase.co";
const APP = "https://app.example.com";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const CODE = "2b7f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";

type Call = { method: string; path: string; body: unknown };
let calls: Call[] = [];
let tokenReply: () => Response;
let factors: { status: string }[] = [];
let signUpState: ReturnType<typeof vi.fn<() => Promise<unknown>>>;

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** An access token shaped like Supabase's. Nothing here checks its signature: Supabase's /user does, and it is mocked. */
function accessToken(aal = "aal1"): string {
  const now = Math.floor(Date.now() / 1000);
  return [
    base64url({ alg: "HS256", typ: "JWT" }),
    base64url({ sub: USER_ID, aal, amr: [{ method: "oauth", timestamp: now }], exp: now + 3600, iat: now, role: "authenticated", session_id: "s1" }),
    Buffer.from("signature").toString("base64url"),
  ].join(".");
}

function session() {
  const token = accessToken();
  return { access_token: token, refresh_token: "refresh-x", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: "bearer", user: { id: USER_ID, aud: "authenticated", app_metadata: {}, user_metadata: { name: "Made-up Name", picture: "https://pictures.example.com/made-up" }, created_at: "2026-12-09T00:00:00Z" } };
}

const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
  calls.push({ method: init?.method ?? "GET", path: `${url.pathname}${url.search}`, body });
  if (url.origin !== SUPABASE) throw new Error(`unexpected host ${url.origin}`);
  if (url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "pkce") return tokenReply();
  if (url.pathname === "/auth/v1/user") return Response.json({ ...session().user, factors });
  throw new Error(`unexpected call ${url.pathname}`);
};

function settings(secure: boolean, overrides: Partial<GoogleCallbackSettings> = {}): GoogleCallbackSettings {
  return { supabaseUrl: SUPABASE, publishableKey: ["sb", "publishable", "test"].join("_"), cookieOptions: sessionCookieOptions(secure), secure, enabled: true, fetch: fakeFetch, signUpState, ...overrides };
}

type Cookie = { name: string; value: string };
const get = (path: string) => new NextRequest(`${APP}${path}`);

/** The reply's Set-Cookie lines by cookie name. */
function setCookies(response: Response): Map<string, string> {
  return new Map(response.headers.getSetCookie().map((line) => [line.slice(0, line.indexOf("=")), line]));
}

/** What a browser would hold after the reply: every cookie set with a value and not expired. */
function jarAfter(response: Response, before: Cookie[] = []): Cookie[] {
  const jar = new Map(before.map((cookie) => [cookie.name, cookie.value]));
  for (const cookie of (response as unknown as { cookies: { getAll(): { name: string; value: string; maxAge?: number }[] } }).cookies.getAll()) {
    if (cookie.value === "" || cookie.maxAge === 0) jar.delete(cookie.name);
    else jar.set(cookie.name, cookie.value);
  }
  return [...jar].map(([name, value]) => ({ name, value }));
}

/**
 * Where the reply sends the browser. The app's own redirects are relative
 * paths, so the browser stays on the host it used; the one to Supabase is
 * absolute.
 */
function location(response: Response): string {
  const raw = response.headers.get("location") ?? "";
  if (raw.startsWith("/")) {
    expect(raw.startsWith("//")).toBe(false);
    return raw;
  }
  return new URL(raw).href;
}

let errors: string[] = [];
beforeEach(() => {
  calls = [];
  factors = [];
  tokenReply = () => Response.json(session());
  signUpState = vi.fn(async (): Promise<unknown> => "open");
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args.join(" ")));
});
afterEach(() => vi.restoreAllMocks());

describe("the setting", () => {
  it("is on only for exactly `on`", () => {
    expect(googleSignInEnabled({ GOOGLE_SIGN_IN: "on" })).toBe(true);
    for (const value of [undefined, "", "true", "1", "ON", "on ", "yes"]) expect(googleSignInEnabled({ GOOGLE_SIGN_IN: value }), String(value)).toBe(false);
  });
});

describe.each([
  { mode: "production", secure: true, session: "__Host-tuckaway-auth-token", after: "__Host-tuckaway-after-sign-in" },
  { mode: "development", secure: false, session: "tuckaway-auth-token", after: "tuckaway-after-sign-in" },
])("the start step, $mode", ({ secure, session: base, after }) => {
  it("sends the browser to Supabase's authorize endpoint only, with a PKCE challenge and the exact return address, and asks Supabase nothing", async () => {
    const response = await startGoogleSignIn(get("/sign-in/google"), [], settings(secure));
    expect(response.status).toBe(303);
    const to = new URL(response.headers.get("location") ?? "");
    expect(to.origin).toBe(SUPABASE);
    expect(to.pathname).toBe("/auth/v1/authorize");
    expect(to.searchParams.get("provider")).toBe("google");
    expect(to.searchParams.get("redirect_to")).toBe(`${APP}/sign-in/google/callback`);
    expect(to.searchParams.get("code_challenge_method")).toBe("s256");
    expect(to.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(to.searchParams.get("prompt")).toBe("select_account");
    // Not asked for: the flow is PKCE, and the nonce check stays on at Supabase.
    expect(to.searchParams.has("skip_nonce_check")).toBe(false);
    expect(calls).toEqual([]);
  });

  it(`sets the verifier as ${base}-…-code-verifier: HttpOnly, Lax, Path=/, no Domain, ten minutes, Secure exactly in production`, async () => {
    const response = await startGoogleSignIn(get("/sign-in/google"), [], settings(secure));
    const verifiers = [...setCookies(response)].filter(([name]) => name.startsWith(`${base}-`) && name.endsWith("code-verifier"));
    expect(verifiers.map(([name]) => name).sort()).toEqual(
      expect.arrayContaining([`${base}-code-verifier`, `${base}-flows-code-verifier`, expect.stringMatching(new RegExp(`^${base}-flow-[0-9a-f]{32}-code-verifier$`))]),
    );
    for (const [name, line] of verifiers) {
      expect(line, name).toMatch(/; Path=\/(;|$)/);
      expect(line, name).toMatch(/; Max-Age=600(;|$)/);
      expect(line, name).toMatch(/; HttpOnly(;|$)/);
      expect(line, name).toMatch(/; SameSite=lax(;|$)/i);
      expect(line, name).not.toMatch(/; Domain=/i);
      expect(/; Secure(;|$)/.test(line), name).toBe(secure);
    }
  });

  it("keeps next in its own cookie, checked, and never in the return address", async () => {
    const response = await startGoogleSignIn(get(`/sign-in/google?next=${encodeURIComponent("/settings?x=1#sign-in")}`), [], settings(secure));
    const line = setCookies(response).get(after) ?? "";
    expect(line).toMatch(/; Max-Age=600(;|$)/);
    expect(line).toMatch(/; HttpOnly(;|$)/);
    expect(line).toMatch(/; SameSite=lax(;|$)/i);
    expect(line).not.toMatch(/; Domain=/i);
    expect(/; Secure(;|$)/.test(line)).toBe(secure);
    expect(jarAfter(response).find((cookie) => cookie.name === after)?.value).toBe("/settings?x=1#sign-in");
    expect(new URL(response.headers.get("location") ?? "").searchParams.get("redirect_to")).toBe(`${APP}/sign-in/google/callback`);
  });

  it.each(["//evil.example", "https://evil.example", "/%2F%2Fevil.example", "/sign-in/google", "/sign-in", "\\\\evil.example", "/x\u0000"])("treats next=%s as home: no cookie for it", async (next) => {
    const response = await startGoogleSignIn(get(`/sign-in/google?next=${encodeURIComponent(next)}`), [], settings(secure));
    expect(response.status).toBe(303);
    expect(setCookies(response).has(after)).toBe(false);
  });

  it("clears an older after-sign-in cookie when this one leads home", async () => {
    const response = await startGoogleSignIn(get("/sign-in/google"), [{ name: after, value: "/settings" }], settings(secure));
    expect(setCookies(response).get(after)).toMatch(/Max-Age=0/);
  });

  it("sends a complete session home, and starts nothing", async () => {
    const cookie = { name: base, value: `base64-${Buffer.from(JSON.stringify(session())).toString("base64url")}` };
    const response = await startGoogleSignIn(get("/sign-in/google?next=%2Fsettings"), [cookie], settings(secure));
    expect(response.status).toBe(303);
    expect(location(response)).toBe("/");
    expect([...setCookies(response).keys()].filter((name) => name.includes("code-verifier"))).toEqual([]);
    expect(setCookies(response).has(after)).toBe(false);
  });

  it("starts as usual for a stale session cookie that no longer signs anyone in", async () => {
    const response = await startGoogleSignIn(get("/sign-in/google"), [{ name: base, value: "base64-bm90IGpzb24" }], settings(secure));
    expect(new URL(response.headers.get("location") ?? "").origin).toBe(SUPABASE);
  });

  it("comes back to the address the platform says the visitor used, X-Forwarded-Host first, then Host", async () => {
    const forwarded = new NextRequest(`${APP}/sign-in/google`, { headers: { host: "internal.example:3000", "x-forwarded-host": "app.example.org", "x-forwarded-proto": "https" } });
    let to = new URL((await startGoogleSignIn(forwarded, [], settings(secure))).headers.get("location") ?? "");
    expect(to.searchParams.get("redirect_to")).toBe("https://app.example.org/sign-in/google/callback");
    const hosted = new NextRequest("http://localhost:3000/sign-in/google", { headers: { host: "127.0.0.1:3000" } });
    to = new URL((await startGoogleSignIn(hosted, [], settings(secure))).headers.get("location") ?? "");
    expect(to.searchParams.get("redirect_to")).toBe("http://127.0.0.1:3000/sign-in/google/callback");
  });

  it.each(["evil.example/x", "a@evil.example", "evil.example:3000/sign-in", "evil example", "evil.example?x", "-x.example", "[zz]"])(
    "starts nothing for a host header of %j, and says it failed",
    async (host) => {
      const request = new NextRequest(`${APP}/sign-in/google`, { headers: { "x-forwarded-host": host } });
      const response = await startGoogleSignIn(request, [], settings(secure));
      expect(location(response)).toBe("/sign-in?google=failed");
      expect([...setCookies(response).keys()].filter((name) => name.includes("code-verifier"))).toEqual([]);
    },
  );

  // USE-389: while a marker is there, the sign-in page hasn't cleared this
  // device yet, and leaving now would leave that to nobody.
  describe("while a sign-out's marker is there", () => {
    const names = secure ? ["__Host-tuckaway-session-ended", "__Host-tuckaway-account-deleted"] : ["tuckaway-session-ended", "tuckaway-account-deleted"];

    it.each([0, 1])("goes back to sign-in once, keeping next, and asks Supabase and sets nothing (cookie %i)", async (which) => {
      const marked = [{ name: names[which], value: "1" }];
      const response = await startGoogleSignIn(get("/sign-in/google?next=%2Fsettings%23sign-in"), marked, settings(secure));
      expect(response.status).toBe(303);
      expect(location(response)).toBe("/sign-in?next=%2Fsettings%23sign-in&google=again");
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(calls).toEqual([]);
      // The next press says so, and goes on, whether or not the marker is still there.
      const next = await startGoogleSignIn(get("/sign-in/google?next=%2Fsettings%23sign-in&google=again"), marked, settings(secure));
      expect(new URL(next.headers.get("location") ?? "").origin).toBe(SUPABASE);
    });

    it("sends an unsafe next back as home", async () => {
      const response = await startGoogleSignIn(get("/sign-in/google?next=https%3A%2F%2Fevil.example"), [{ name: names[0], value: "out" }], settings(secure));
      expect(location(response)).toBe("/sign-in?google=again");
    });

    it("is not stopped by another cookie, or by any other google value", async () => {
      const response = await startGoogleSignIn(get("/sign-in/google"), [{ name: `x${names[0]}`, value: "1" }], settings(secure));
      expect(new URL(response.headers.get("location") ?? "").origin).toBe(SUPABASE);
      expect(location(await startGoogleSignIn(get("/sign-in/google?google=failed"), [{ name: names[0], value: "1" }], settings(secure)))).toBe("/sign-in?google=again");
    });
  });

  it("goes back to sign-in with the plain page, asking nothing, when the deployment has Google off", async () => {
    const response = await startGoogleSignIn(get("/sign-in/google?next=%2Fsettings"), [], settings(secure, { enabled: false }));
    expect(location(response)).toBe("/sign-in?next=%2Fsettings");
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(calls).toEqual([]);
  });
});

/** A browser that pressed the button: the cookies the start step left. */
async function started(secure: boolean, next = "/"): Promise<Cookie[]> {
  const response = await startGoogleSignIn(get(`/sign-in/google${next === "/" ? "" : `?next=${encodeURIComponent(next)}`}`), [], settings(secure));
  return jarAfter(response);
}

describe.each([
  { mode: "production", secure: true, session: "__Host-tuckaway-auth-token", after: "__Host-tuckaway-after-sign-in" },
  { mode: "development", secure: false, session: "tuckaway-auth-token", after: "tuckaway-after-sign-in" },
])("the callback, $mode", ({ secure, session: base, after }) => {
  /** Every verifier and the after-sign-in cookie are gone from the browser after the reply. */
  function expectFlowCleared(response: Response, before: Cookie[]) {
    const left = jarAfter(response, before).map((cookie) => cookie.name);
    expect(left.filter((name) => name.includes("code-verifier") || name === after)).toEqual([]);
    for (const [name, line] of setCookies(response)) {
      if (!line.includes("Max-Age=0")) continue;
      expect(line, name).toMatch(/; Path=\/(;|$)/);
      expect(/; Secure(;|$)/.test(line), name).toBe(secure);
    }
  }

  it("exchanges the code with this browser's verifier, writes the session, clears the verifier and goes where the sign-in led", async () => {
    const jar = await started(secure, "/settings#sign-in");
    const verifier = jar.find((cookie) => cookie.name === `${base}-code-verifier`);
    expect(verifier).toBeDefined();
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
    expect(response.status).toBe(303);
    expect(location(response)).toBe("/settings#sign-in");
    const exchange = calls.find((call) => call.path === "/auth/v1/token?grant_type=pkce");
    expect(exchange?.method).toBe("POST");
    expect(exchange?.body).toEqual({ auth_code: CODE, code_verifier: expect.stringMatching(/^[A-Za-z0-9_-]{43,128}$/) });
    const after_ = jarAfter(response, jar);
    expect(after_.some((cookie) => cookie.name === base || cookie.name === `${base}.0`)).toBe(true);
    expectFlowCleared(response, jar);
    const sessionLine = setCookies(response).get(base) ?? "";
    // The tokens, and neither the name nor the picture Google sent (USE-409).
    const held = JSON.parse(Buffer.from(sessionLine.slice(`${base}=base64-`.length).split(";")[0], "base64url").toString("utf8")) as Record<string, unknown>;
    expect(Object.keys(held).sort()).toEqual(["access_token", "expires_at", "expires_in", "refresh_token", "token_type"]);
    expect(sessionLine).toMatch(/; HttpOnly(;|$)/);
    expect(/; Secure(;|$)/.test(sessionLine)).toBe(secure);
  });

  // USE-409. Supabase passes Google's own tokens on beside the session, and the library would keep them in the cookie.
  it("keeps Google's own tokens out of the browser, with the session as Supabase gave it", async () => {
    const given = session();
    tokenReply = () => Response.json({ ...given, provider_token: "made-up-google-access", provider_refresh_token: "made-up-google-refresh" });
    const jar = await started(secure);
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
    expect(location(response)).toBe("/");
    const written = jarAfter(response, jar).filter((cookie) => cookie.name.startsWith(base));
    expect(written.map((cookie) => cookie.name)).toEqual([base]);
    const held = JSON.parse(Buffer.from(written[0].value.slice("base64-".length), "base64url").toString("utf8")) as Record<string, unknown>;
    expect(Object.keys(held)).not.toContain("user");
    expect({ ...held, user: given.user }).toEqual(given);
    expect(errors).toEqual([]);
  });

  // USE-389, as after an email code: one left from an earlier session would clear this device again in this one.
  it("deletes both markers of an earlier session's end when a session starts, and neither when none does", async () => {
    const jar = await started(secure);
    const names = secure ? ["__Host-tuckaway-session-ended", "__Host-tuckaway-account-deleted"] : ["tuckaway-session-ended", "tuckaway-account-deleted"];
    const lines = setCookies(await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure)));
    for (const name of names) {
      expect(lines.get(name), name).toMatch(/^[^=]+=; Path=\/;.*Max-Age=0/);
      expect(/; Secure(;|$)/.test(lines.get(name) ?? ""), name).toBe(secure);
    }
    const failed = setCookies(await finishGoogleSignIn(get("/sign-in/google/callback?code=abc"), jar, settings(secure)));
    for (const name of names) expect(failed.has(name), name).toBe(false);
  });

  // A session that had given only the email code arrives with its cookies
  // taken off the request by the proxy; its parts must not outlive the new one.
  it("clears every part of the session cookie the new session did not write", async () => {
    const jar = await started(secure);
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
    const lines = setCookies(response);
    const written = [...lines].filter(([name, line]) => (name === base || name.startsWith(`${base}.`)) && !line.includes("Max-Age=0")).map(([name]) => name);
    expect(written.length).toBeGreaterThan(0);
    for (const name of [base, `${base}.0`, `${base}.1`, `${base}.4`].filter((each) => !written.includes(each))) {
      expect(lines.get(name), name).toMatch(/Max-Age=0/);
      expect(/; Secure(;|$)/.test(lines.get(name) ?? ""), name).toBe(secure);
    }
  });

  it("clears no session cookie when no session was written", async () => {
    const jar = await started(secure);
    const response = await finishGoogleSignIn(get("/sign-in/google/callback?code=abc"), jar, settings(secure));
    expect([...setCookies(response).keys()].filter((name) => name === base || name.startsWith(`${base}.`))).toEqual([]);
  });

  it("sends an account with an authenticator app to the app-code step, keeping next", async () => {
    factors = [{ status: "verified" }];
    const jar = await started(secure, "/settings");
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
    expect(location(response)).toBe("/sign-in/app-code?next=%2Fsettings");
    expectFlowCleared(response, jar);
  });

  it("goes home when no next was kept", async () => {
    const jar = await started(secure);
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
    expect(location(response)).toBe("/");
  });

  it.each(["//evil.example", "https://evil.example/", "/%2F%2Fevil.example", "/sign-in/google", "/sign-in/app-code", "\\evil.example", "/\u0000x"])(
    "checks the after-sign-in cookie again on the way back: %s lands home",
    async (planted) => {
      const jar = [...(await started(secure)), { name: after, value: planted }];
      const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
      expect(location(response)).toBe("/");
    },
  );

  it.each([
    ["no code", ""],
    ["an empty code", "?code="],
    ["a code that is not a UUID", "?code=abc"],
    ["a very long code", `?code=${"a".repeat(10_000)}`],
    ["markup", `?code=${encodeURIComponent("<script>")}`],
    ["a UUID with more after it", `?code=${CODE}x`],
  ])("never asks Supabase with %s, and says it failed", async (_what, query) => {
    const jar = await started(secure, "/settings");
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback${query}`), jar, settings(secure));
    expect(location(response)).toBe("/sign-in?next=%2Fsettings&google=failed");
    expect(calls).toEqual([]);
    expectFlowCleared(response, jar);
  });

  it("never asks Supabase from a browser that holds no verifier: a code made in another browser signs nobody in", async () => {
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), [], settings(secure));
    expect(location(response)).toBe("/sign-in?google=failed");
    expect(calls).toEqual([]);
    expect(jarAfter(response).filter((cookie) => cookie.name.startsWith(base))).toEqual([]);
  });

  it.each([
    ["Supabase refusing the verifier", () => Response.json({ code: "bad_code_verifier", error_code: "bad_code_verifier", msg: "x" }, { status: 400 })],
    ["an expired flow", () => Response.json({ code: "flow_state_expired", error_code: "flow_state_expired", msg: "x" }, { status: 400 })],
    ["Supabase's rate limit", () => Response.json({ code: "over_request_rate_limit", error_code: "over_request_rate_limit", msg: "x" }, { status: 429 })],
    ["a server error", () => new Response("upstream down", { status: 500 })],
    ["a reply with no session", () => Response.json({})],
    ["a reply that isn't JSON", () => new Response("made-up page")],
    ["a reply that is JSON, but no object", () => Response.json("made-up")],
  ])("after %s: says it failed, writes no session, clears every verifier", async (_what, reply) => {
    tokenReply = reply;
    const jar = await started(secure, "/settings");
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
    expect(location(response)).toBe("/sign-in?next=%2Fsettings&google=failed");
    expect(jarAfter(response, jar).some((cookie) => cookie.name === base || cookie.name === `${base}.0`)).toBe(false);
    expectFlowCleared(response, jar);
  });

  it("after Supabase answers that the account is banned: says the account can't sign in (USE-116), and writes no session", async () => {
    tokenReply = () => Response.json({ code: "user_banned", error_code: "user_banned", msg: "User is banned" }, { status: 403 });
    const jar = await started(secure, "/settings");
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
    expect(location(response)).toBe("/sign-in?next=%2Fsettings&google=stopped");
    expect(jarAfter(response, jar).some((cookie) => cookie.name === base || cookie.name === `${base}.0`)).toBe(false);
    expectFlowCleared(response, jar);
  });

  // USE-106, decision 136: the database refuses a new account's first
  // sign-in when there is no place left, and Supabase reports that only as a
  // 500. The state is asked then, and only then, as at the email code step.
  describe("when a new account's first sign-in finds no place left", () => {
    const refusedByDatabase = () => Response.json({ code: "unexpected_failure", error_code: "unexpected_failure", msg: "Database error granting user" }, { status: 500 });

    it.each(["full", "closed"])("says Tuckaway couldn't sign you in, as no error, when the state is %s, and writes no session", async (state) => {
      signUpState.mockResolvedValue(state);
      tokenReply = refusedByDatabase;
      const jar = await started(secure, "/settings");
      const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
      expect(location(response)).toBe("/sign-in?next=%2Fsettings&google=no_room");
      expect(signUpState).toHaveBeenCalledOnce();
      expect(jarAfter(response, jar).some((cookie) => cookie.name === base || cookie.name === `${base}.0`)).toBe(false);
      expectFlowCleared(response, jar);
    });

    it("says it failed for a 500 when there is room, or when the state can't be asked", async () => {
      tokenReply = refusedByDatabase;
      for (const answer of [async () => "open", async () => "OPEN", async () => null, async () => Promise.reject(new Error("network"))]) {
        signUpState.mockImplementationOnce(answer);
        const jar = await started(secure, "/settings");
        const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
        expect(location(response)).toBe("/sign-in?next=%2Fsettings&google=failed");
      }
    });

    it.each([
      ["a banned account", () => Response.json({ code: "user_banned", error_code: "user_banned", msg: "x" }, { status: 403 }), "stopped"],
      ["a refused verifier", () => Response.json({ code: "bad_code_verifier", error_code: "bad_code_verifier", msg: "x" }, { status: 400 }), "failed"],
      ["Supabase's rate limit", () => Response.json({ code: "over_request_rate_limit", error_code: "over_request_rate_limit", msg: "x" }, { status: 429 }), "failed"],
    ])("never asks the state after %s", async (_what, reply, notice) => {
      signUpState.mockResolvedValue("full");
      tokenReply = reply;
      const jar = await started(secure, "/settings");
      const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
      expect(location(response)).toBe(`/sign-in?next=%2Fsettings&google=${notice}`);
      expect(signUpState).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["error=access_denied&error_code=access_denied", "cancelled"],
    ["error=access_denied", "cancelled"],
    ["error=server_error&error_code=signup_disabled", "no_account"],
    ["error=server_error&error_code=unexpected_failure", "failed"],
    // A Google return the database refused because its account had gone (USE-242): the service sends its OAuth error, with no error_code.
    ["error=server_error", "failed"],
    ["error_code=bad_oauth_state", "failed"],
    [`error=x&code=${CODE}`, "failed"],
  ])("maps %s to the fixed notice %s, without asking Supabase", async (query, notice) => {
    const jar = await started(secure, "/settings");
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback?${query}&error_description=${encodeURIComponent("Secret <b>text</b> about x@example.com")}`), jar, settings(secure));
    expect(location(response)).toBe(`/sign-in?next=%2Fsettings&google=${notice}`);
    expect(calls).toEqual([]);
    expectFlowCleared(response, jar);
    expect(response.headers.get("location")).not.toMatch(/Secret|x@example|error_description/);
  });

  it("logs only fixed error codes: never the code, the description, an address or a token", async () => {
    tokenReply = () => Response.json({ code: "bad_code_verifier", error_code: "bad_code_verifier", msg: "Secret x@example.com" }, { status: 400 });
    const jar = await started(secure);
    await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure));
    await finishGoogleSignIn(get(`/sign-in/google/callback?error=x&error_code=${encodeURIComponent("Secret x@example.com")}&error_description=Secret`), jar, settings(secure));
    expect(errors.length).toBeGreaterThan(0);
    for (const line of errors) {
      expect(line).toMatch(/^Google sign-in[a-z ,]* failed: [a-z0-9_]+$/);
      expect(line).not.toContain(CODE);
      expect(line).not.toMatch(/Secret|example\.com/);
    }
  });

  it("goes back to the plain sign-in page and asks nothing when the deployment has Google off, still clearing the flow", async () => {
    const jar = await started(secure, "/settings");
    const response = await finishGoogleSignIn(get(`/sign-in/google/callback?code=${CODE}`), jar, settings(secure, { enabled: false }));
    expect(location(response)).toBe("/sign-in?next=%2Fsettings");
    expect(calls).toEqual([]);
    expectFlowCleared(response, jar);
  });
});
