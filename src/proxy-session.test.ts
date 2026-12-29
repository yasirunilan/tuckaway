import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PROBE_TIMEOUT_MS } from "@/lib/auth/session-ended";

// The proxy's session probe (USE-48), with the sign-in library replaced: the
// session's signature is good, and the database's answer is whatever each
// case sets. Only a definite "ended" signs the visitor out; a database that
// is slow, down or strange lets the request through, quickly (threat 124).

const fake = vi.hoisted(() => ({
  probe: (() => Promise.resolve({ data: "live", error: null })) as () => PromiseLike<{ data: unknown; error: unknown }>,
  signOuts: [] as unknown[],
  signal: null as AbortSignal | null,
  signedIn: true,
  // The sign-in library's error when the visitor is not signed in.
  claimsError: { code: "no_session" } as { code: string },
  // The cookie options the proxy gave the sign-in library, one per request.
  options: [] as unknown[],
}));

// The rest of the library (isChunkLike) is the real one.
vi.mock("@supabase/ssr", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@supabase/ssr")>()),
  createServerClient: (_url: string, _key: string, settings: { cookieOptions?: unknown }) => {
    fake.options.push(settings.cookieOptions);
    return {
      auth: {
        getClaims: async () =>
          fake.signedIn ? { data: { claims: { sub: "11111111-1111-4111-8111-111111111111" } }, error: null } : { data: { claims: null }, error: fake.claimsError },
        signOut: async (options: unknown) => {
          fake.signOuts.push(options);
          return { error: null };
        },
      },
      rpc: (name: string) => {
        if (name !== "session_state") throw new Error(`unexpected rpc ${name}`);
        const answer = fake.probe();
        return Object.assign(answer, {
          abortSignal: (signal: AbortSignal) => {
            fake.signal = signal;
            return answer;
          },
        });
      },
    };
  },
}));

// The refresh guard (USE-225) is replaced too, by one that leaves every
// cookie to the library: these cases are about the probe, and
// src/proxy-guard.test.ts runs the real guard with the real library.
vi.mock("@/lib/auth/refresh-guard", () => ({
  refreshGuardFor: () => ({ check: async () => ({ kind: "ask_library", jwks: null }) }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = ["sb", "publishable", "test"].join("_");
const { proxy } = await import("./proxy");

const page = () => new NextRequest("https://tuckaway.example/settings", { headers: { cookie: "tuckaway-auth-token=base64-x" } });
const passed = (response: Response) => response.headers.get("x-middleware-next") === "1";
/** The ended marker's value on the reply, or null when it sets none. The header that says the same to a page's own request is there exactly then (USE-389). */
const markerValue = (response: Response) => {
  const line = response.headers.getSetCookie().find((each) => /^(?:__Host-)?tuckaway-session-ended=/.test(each));
  const value = line === undefined ? null : line.slice(line.indexOf("=") + 1).split(";")[0];
  expect(response.headers.get("x-tuckaway-session-ended")).toBe(value);
  return value;
};
const marker = (response: Response) => markerValue(response) !== null;

beforeEach(() => {
  fake.signOuts = [];
  fake.signal = null;
  fake.signedIn = true;
  fake.claimsError = { code: "no_session" };
  fake.options = [];
});

/** The proxy as a build of this mode has it: the cookie names are fixed when its modules load. */
async function proxyIn(mode: "production" | "development") {
  vi.stubEnv("NODE_ENV", mode);
  vi.resetModules();
  return (await import("./proxy")).proxy;
}

const MODES = [
  { mode: "production", session: "__Host-tuckaway-auth-token" },
  { mode: "development", session: "tuckaway-auth-token" },
] as const;

describe("the proxy's session probe", () => {
  it("lets a live session through, with no marker", async () => {
    fake.probe = () => Promise.resolve({ data: "live", error: null });
    const response = await proxy(page());
    expect(passed(response)).toBe(true);
    expect(marker(response)).toBe(false);
    expect(fake.signOuts).toEqual([]);
  });

  it.each([
    ["the rule's answer", { data: "ended", error: null }],
    ["the pre-request's refusal", { data: null, error: { code: "session_ended" } }],
  ])("signs an ended session out on %s: sign-in, the marker, and a local sign-out only", async (_name, answer) => {
    fake.probe = () => Promise.resolve(answer);
    const response = await proxy(page());
    expect(new URL(response.headers.get("location")!).pathname).toBe("/sign-in");
    expect(markerValue(response)).toBe("1");
    expect(fake.signOuts).toEqual([{ scope: "local" }]);
  });

  // USE-265: as an ended session, with the marker's stopped value, so the
  // sign-in page says why.
  it.each([
    ["the rule's answer", { data: "stopped", error: null }],
    ["the pre-request's refusal", { data: null, error: { code: "account_stopped" } }],
  ])("signs a stopped account's session out on %s: sign-in, the stopped marker, and a local sign-out only", async (_name, answer) => {
    fake.probe = () => Promise.resolve(answer);
    const response = await proxy(page());
    expect(new URL(response.headers.get("location")!).pathname).toBe("/sign-in");
    expect(markerValue(response)).toBe("stopped");
    const line = response.headers.getSetCookie().find((each) => each.startsWith("tuckaway-session-ended="))!;
    expect(line.split(/;\s*/).slice(1).map((part) => part.toLowerCase())).toEqual(expect.arrayContaining(["path=/", "max-age=600", "samesite=lax"]));
    expect(fake.signOuts).toEqual([{ scope: "local" }]);
  });

  it("answers a stopped account's endpoint request with 401, and lets the sign-in page through, with the stopped marker on both", async () => {
    fake.probe = () => Promise.resolve({ data: "stopped", error: null });
    const at = (path: string) => new NextRequest(`https://tuckaway.example${path}`, { headers: { cookie: "tuckaway-auth-token=base64-x" } });
    const endpoint = await proxy(at("/api/items"));
    expect(endpoint.status).toBe(401);
    expect(await endpoint.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    expect(markerValue(endpoint)).toBe("stopped");
    const signIn = await proxy(at("/sign-in"));
    expect(passed(signIn)).toBe(true);
    expect(markerValue(signIn)).toBe("stopped");
  });

  // A renewal that was refused. The library has removed the session by then;
  // the proxy sets the marker that says why.
  it.each([
    ["its refresh token is gone", "refresh_token_not_found", "1"],
    ["the account is stopped (USE-265)", "user_banned", "stopped"],
  ])("sends a session whose renewal was refused because %s to sign-in, with the marker %s", async (_name, code, value) => {
    fake.signedIn = false;
    fake.claimsError = { code };
    const response = await proxy(page());
    expect(new URL(response.headers.get("location")!).pathname).toBe("/sign-in");
    expect(markerValue(response)).toBe(value);
    // Nothing more to sign out, and no probe of a session that is gone.
    expect(fake.signOuts).toEqual([]);
  });

  it.each(["no_session", "session_not_found", "bad_jwt", "user_not_found", "over_request_rate_limit"])("sets no marker for a visitor who is signed out for another reason (%s)", async (code) => {
    fake.signedIn = false;
    fake.claimsError = { code };
    const response = await proxy(page());
    expect(new URL(response.headers.get("location")!).pathname).toBe("/sign-in");
    expect(marker(response)).toBe(false);
  });

  it.each([
    ["an error", () => Promise.resolve({ data: null, error: { code: "PGRST000" } })],
    ["a thrown error", () => Promise.reject(new TypeError("fetch failed"))],
    ["an answer that is not one of the rule's", () => Promise.resolve({ data: "false", error: null })],
    ["the old probe's answer", () => Promise.resolve({ data: true, error: null })],
  ])("lets the request through on %s, and signs nobody out", async (_name, probe) => {
    fake.probe = probe;
    const response = await proxy(page());
    expect(passed(response)).toBe(true);
    expect(marker(response)).toBe(false);
    expect(fake.signOuts).toEqual([]);
  });

  it("does not wait for a database that never answers: it lets the request through within the timeout, aborts the call, and signs nobody out", async () => {
    fake.probe = () => new Promise(() => {});
    const started = Date.now();
    const response = await proxy(page());
    const took = Date.now() - started;
    expect(PROBE_TIMEOUT_MS).toBeLessThanOrEqual(1_500);
    expect(took).toBeLessThan(PROBE_TIMEOUT_MS + 1_000);
    expect(passed(response)).toBe(true);
    expect(marker(response)).toBe(false);
    expect(fake.signOuts).toEqual([]);
    // The request itself is given up too, not only waited out.
    expect(fake.signal?.aborted).toBe(true);
  });
});

// USE-49: a session that has given only the email code, on an account with an
// authenticator app. It reaches the app-code step and the public paths, and
// nothing else; it is not signed out, and leaves no marker. In both cookie
// modes, so the session's cookies are found by the mode's name (USE-70).
describe.each(MODES)("the proxy and a session that has given only the email code, in $mode mode", ({ mode, session: SESSION }) => {
  let proxy: Awaited<ReturnType<typeof proxyIn>>;
  beforeAll(async () => {
    proxy = await proxyIn(mode);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("gives the sign-in library the mode's cookie name", async () => {
    fake.probe = () => Promise.resolve({ data: "live", error: null });
    await proxy(at("/settings"));
    expect(fake.options).toEqual([expect.objectContaining({ name: SESSION, secure: mode === "production", path: "/" })]);
    expect(fake.options[0]).not.toHaveProperty("domain");
  });

  const cookies = `${SESSION}.0=base64-a; ${SESSION}.1=b; theme=dark`;
  const at = (path: string, method = "GET") => new NextRequest(`https://tuckaway.example${path}`, { method, headers: { cookie: cookies } });
  /** The cookie header passed on to the page or endpoint, when the proxy changed it. */
  const passedCookies = (response: Response) => response.headers.get("x-middleware-request-cookie");

  it.each([
    ["the rule's answer", { data: "second_factor_required", error: null }],
    ["the pre-request's refusal", { data: null, error: { code: "second_factor_required" } }],
  ])("sends a page to the app-code step on %s, remembering the page, and signs nobody out", async (_name, answer) => {
    fake.probe = () => Promise.resolve(answer);
    const response = await proxy(at("/settings?x=1"));
    const to = new URL(response.headers.get("location")!);
    expect(to.pathname).toBe("/sign-in/app-code");
    expect(to.searchParams.get("next")).toBe("/settings?x=1");
    expect(marker(response)).toBe(false);
    expect(fake.signOuts).toEqual([]);
  });

  it("sends the sign-in page to the app-code step too", async () => {
    fake.probe = () => Promise.resolve({ data: "second_factor_required", error: null });
    expect(new URL((await proxy(at("/sign-in"))).headers.get("location")!).pathname).toBe("/sign-in/app-code");
  });

  it("answers an endpoint with 401", async () => {
    fake.probe = () => Promise.resolve({ data: "second_factor_required", error: null });
    for (const path of ["/api/items", "/api/session", "/api/export"]) {
      const response = await proxy(at(path));
      expect(response.status, path).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    }
  });

  it("passes the app-code step on with the session's cookies", async () => {
    fake.probe = () => Promise.resolve({ data: "second_factor_required", error: null });
    const response = await proxy(at("/sign-in/app-code?next=%2Fsettings"));
    expect(passed(response)).toBe(true);
    // The cookie header is passed on untouched.
    expect(passedCookies(response) ?? cookies).toContain(`${SESSION}.0=base64-a`);
    expect(fake.signOuts).toEqual([]);
  });

  it.each(["/api/capture", "/api/capture/upload", "/share-target"])("passes the public path %s on without the session's cookies, and leaves the browser's alone", async (path) => {
    fake.probe = () => Promise.resolve({ data: "second_factor_required", error: null });
    const response = await proxy(at(path, "POST"));
    expect(passed(response)).toBe(true);
    const sent = passedCookies(response);
    expect(sent).not.toBeNull();
    expect(sent).not.toContain(SESSION);
    // Other cookies are left as they were.
    expect(sent).toContain("theme=dark");
    // Nothing is cleared in the browser: it still needs them for the app-code step.
    expect(response.headers.getSetCookie().filter((line) => line.startsWith(SESSION))).toEqual([]);
    expect(fake.signOuts).toEqual([]);
  });

  it("leaves a complete session's cookies on a public path", async () => {
    fake.probe = () => Promise.resolve({ data: "live", error: null });
    const response = await proxy(at("/api/capture", "POST"));
    expect(passed(response)).toBe(true);
    expect(passedCookies(response) ?? cookies).toContain(SESSION);
  });

  it("sends a complete session away from the app-code step, to where the sign-in was leading", async () => {
    fake.probe = () => Promise.resolve({ data: "live", error: null });
    const response = await proxy(at("/sign-in/app-code?next=%2Fsettings%23sign-in"));
    const to = new URL(response.headers.get("location")!);
    expect(to.pathname + to.hash).toBe("/settings#sign-in");
  });
});

// USE-130, threat 208: a header the proxy sets replaces the route handler's
// own, so a picture passed on to the image route gets the picture's policy and
// no Cache-Control from the proxy; the route sets its own.
describe("a picture passed on to the image route", () => {
  const picture = (path: string, method = "GET") => new NextRequest(`https://tuckaway.example${path}`, { method, headers: { cookie: "tuckaway-auth-token=base64-x" } });

  it("carries the picture's sandboxing policy, not the page's, and no Cache-Control of the proxy's", async () => {
    fake.probe = () => Promise.resolve({ data: "live", error: null });
    const response = await proxy(picture("/api/items/3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b/image"));
    expect(passed(response)).toBe(true);
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; img-src 'self'; sandbox");
    expect(response.headers.get("cache-control")).toBeNull();
  });

  it("keeps the page policy and no-store on every other address and method, and on the proxy's own refusal of the same address", async () => {
    fake.probe = () => Promise.resolve({ data: "live", error: null });
    for (const request of [picture("/api/items/3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b/text"), picture("/api/items/x/image/y"), picture("/api/items/x/image", "POST"), picture("/api/items/x/image", "HEAD"), page()]) {
      const response = await proxy(request);
      expect(response.headers.get("content-security-policy"), request.url).toMatch(/'nonce-/);
      expect(response.headers.get("cache-control"), request.url).toBe("private, no-store");
    }
    fake.signedIn = false;
    const refused = await proxy(picture("/api/items/x/image"));
    expect(refused.status).toBe(401);
    expect(refused.headers.get("content-security-policy")).toMatch(/'nonce-/);
    expect(refused.headers.get("cache-control")).toBe("private, no-store");
  });
});

// USE-173, threat 244: no reply the proxy handles asks the browser to empty
// its cache. Chrome holds such a reply for as long as its clear takes, about
// 30 seconds in a long-used profile, and Next.js copies a redirect target's
// headers onto a server action's reply, so a header on the sign-in page held
// the code check and sign-out too. The sign-in pages clear in the background
// instead (src/lib/security/picture-cache.ts), and the static test there keeps
// the header's name out of the rest of src/; this checks the replies.
describe("no reply asks the browser to empty its cache", () => {
  const SESSIONS = [
    ["no session", false, "live"],
    ["a session just found ended", true, "ended"],
    ["a session of a stopped account", true, "stopped"],
    ["a session that has given only the email code", true, "second_factor_required"],
    ["a complete session", true, "live"],
  ] as const;
  const PATHS = ["/sign-in", "/sign-in?signed_out=everywhere", "/sign-in?next=%2Fsettings", "/sign-in/create", "/sign-in/app-code", "/", "/settings", "/api/items", "/api/session/clear-cache", "/api/items/x/image"];

  it.each(SESSIONS)("for %s, on every page and endpoint, GET and POST", async (_what, signedIn, state) => {
    fake.signedIn = signedIn;
    fake.probe = () => Promise.resolve({ data: state, error: null });
    for (const path of PATHS) {
      for (const method of ["GET", "POST"]) {
        const response = await proxy(new NextRequest(`https://tuckaway.example${path}`, { method, headers: { cookie: "tuckaway-auth-token=base64-x; tuckaway-pictures-cached=1" } }));
        expect([...response.headers.keys()].filter((name) => /^clear-site/i.test(name)), `${method} ${path}`).toEqual([]);
      }
    }
  });
});

// USE-173: a picture passed on to the image route marks this browser as one
// that may hold pictures, so the sign-in pages know to empty its cache. The
// proxy cannot tell the route's 200 from its 304 (or its refusals); it marks
// them all, which costs nothing more than a clear that finds nothing.
describe.each(MODES)("the picture marker, in $mode mode", ({ mode }) => {
  let proxy: Awaited<ReturnType<typeof proxyIn>>;
  beforeAll(async () => {
    proxy = await proxyIn(mode);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const NAME = mode === "production" ? "__Host-tuckaway-pictures-cached" : "tuckaway-pictures-cached";
  const session = mode === "production" ? "__Host-tuckaway-auth-token" : "tuckaway-auth-token";
  const at = (path: string, method = "GET", headers: Record<string, string> = {}) => new NextRequest(`https://tuckaway.example${path}`, { method, headers: { cookie: `${session}=base64-x`, ...headers } });
  const markers = (response: Response) => response.headers.getSetCookie().filter((line) => line.startsWith(`${NAME}=`) || line.includes("pictures-cached"));
  const IMAGE = "/api/items/3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b/image";

  it("is set on a picture passed on, asked for fresh or with the browser's ETag, for 400 days on the whole site", async () => {
    fake.signedIn = true;
    fake.probe = () => Promise.resolve({ data: "live", error: null });
    for (const headers of <Record<string, string>[]>[{}, { "if-none-match": '"abc"' }]) {
      const response = await proxy(at(IMAGE, "GET", headers));
      expect(passed(response)).toBe(true);
      const lines = markers(response);
      expect(lines).toHaveLength(1);
      const [pair, ...attributes] = lines[0].split(/;\s*/);
      expect(pair).toBe(`${NAME}=1`);
      const lower = attributes.map((part) => part.toLowerCase());
      expect(lower).toEqual(expect.arrayContaining(["path=/", "max-age=34560000", "samesite=lax"]));
      expect(lower.includes("secure")).toBe(mode === "production");
      expect(lower.some((part) => part.startsWith("domain") || part === "httponly")).toBe(false);
    }
  });

  it("is not set on a picture refused by the proxy, another address, or another method", async () => {
    fake.probe = () => Promise.resolve({ data: "live", error: null });
    fake.signedIn = true;
    for (const request of [at(IMAGE, "POST"), at(IMAGE, "HEAD"), at(`${IMAGE}/x`), at("/api/items/x/text"), at("/"), at("/sign-in")]) {
      expect(markers(await proxy(request)), `${request.method} ${request.nextUrl.pathname}`).toEqual([]);
    }
    // Signed out: the proxy's own 401.
    fake.signedIn = false;
    const refused = await proxy(at(IMAGE));
    expect(refused.status).toBe(401);
    expect(markers(refused)).toEqual([]);
    // Only the email code given: the proxy's own 401 too.
    fake.signedIn = true;
    fake.probe = () => Promise.resolve({ data: "second_factor_required", error: null });
    const halfway = await proxy(at(IMAGE));
    expect(halfway.status).toBe(401);
    expect(markers(halfway)).toEqual([]);
  });
});

describe("in production, cookies of other names are not the session (USE-70, threat 185)", () => {
  let proxy: Awaited<ReturnType<typeof proxyIn>>;
  beforeAll(async () => {
    proxy = await proxyIn("production");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("leaves a planted unprefixed or old-name cookie on a public path, as nobody's session", async () => {
    fake.probe = () => Promise.resolve({ data: "second_factor_required", error: null });
    const planted = "tuckaway-auth-token=base64-p; sb-other-auth-token=base64-q";
    const request = new NextRequest("https://tuckaway.example/api/capture", {
      method: "POST",
      headers: { cookie: `__Host-tuckaway-auth-token=base64-a; ${planted}` },
    });
    const sent = (await proxy(request)).headers.get("x-middleware-request-cookie");
    // The mode's own session is taken off; the planted ones are left, and the server never reads them.
    expect(sent).not.toContain("__Host-tuckaway-auth-token");
    expect(sent).toContain("tuckaway-auth-token=base64-p");
    expect(sent).toContain("sb-other-auth-token=base64-q");
  });
});

// The session cookie of versions before USE-70 is deleted from the browser at
// its first request, in production only. Nothing else is touched, and no
// ended marker is set, so the device keeps its import records.
describe("the cookie of earlier versions", () => {
  const OLD = "sb-127-auth-token";
  const cookies = `${OLD}=base64-a; ${OLD}.0=base64-b; ${OLD}.1=c; sb-other-auth-token=d; ${OLD}.01=e; theme=dark`;
  const request = (path = "/settings") => new NextRequest(`https://tuckaway.example${path}`, { headers: { cookie: `__Host-tuckaway-auth-token=base64-x; ${cookies}` } });
  /** The Set-Cookie lines for one name. */
  const linesFor = (response: Response, name: string) => response.headers.getSetCookie().filter((line) => line.startsWith(`${name}=`));

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["a signed-in page", true, "/settings"],
    ["a signed-out page", false, "/settings"],
    ["a signed-out endpoint", false, "/api/items"],
  ])("is deleted in production on %s, each chunk once, Secure, HttpOnly, Path=/ and no Domain", async (_what, signedIn, path) => {
    const proxy = await proxyIn("production");
    fake.probe = () => Promise.resolve({ data: "live", error: null });
    fake.signedIn = signedIn;
    const response = await proxy(request(path));
    for (const name of [OLD, `${OLD}.0`, `${OLD}.1`]) {
      const lines = linesFor(response, name);
      expect(lines, name).toHaveLength(1);
      const attributes = lines[0].split(/;\s*/).slice(1).map((part) => part.toLowerCase());
      expect(lines[0], name).toMatch(new RegExp(`^${name.replace(".", "\\.")}=;`));
      expect(attributes, name).toEqual(expect.arrayContaining(["path=/", "max-age=0", "secure", "httponly", "samesite=lax"]));
      expect(attributes.some((part) => part.startsWith("domain")), name).toBe(false);
    }
    // Not another project's cookie, not a name the library would not read, not the app's own.
    for (const name of ["sb-other-auth-token", `${OLD}.01`, "theme", "__Host-tuckaway-auth-token"]) expect(linesFor(response, name), name).toEqual([]);
    expect(marker(response)).toBe(false);
    expect(fake.signOuts).toEqual([]);
  });

  it("is left alone in development, where localhost's cookies are shared with other apps", async () => {
    const proxy = await proxyIn("development");
    fake.probe = () => Promise.resolve({ data: "live", error: null });
    const response = await proxy(request());
    expect(response.headers.getSetCookie().filter((line) => line.startsWith("sb-"))).toEqual([]);
  });
});
