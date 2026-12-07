import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PROBE_TIMEOUT_MS } from "@/lib/auth/session-ended";

// The proxy's session probe (USE-48), with the sign-in library replaced: the
// session's signature is good, and the database's answer is whatever each
// case sets. Only a definite "ended" signs the visitor out; a database that
// is slow, down or strange lets the request through, quickly (threat 124).

const fake = vi.hoisted(() => ({
  probe: (() => Promise.resolve({ data: "live", error: null })) as () => PromiseLike<{ data: unknown; error: unknown }>,
  signOuts: [] as unknown[],
  signal: null as AbortSignal | null,
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getClaims: async () => ({ data: { claims: { sub: "11111111-1111-4111-8111-111111111111" } }, error: null }),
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
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = ["sb", "publishable", "test"].join("_");
const { proxy } = await import("./proxy");

const page = () => new NextRequest("https://tuckaway.example/settings", { headers: { cookie: "sb-127-auth-token=base64-x" } });
const passed = (response: Response) => response.headers.get("x-middleware-next") === "1";
const marker = (response: Response) => response.headers.getSetCookie().some((line) => line.startsWith("tuckaway-session-ended="));

beforeEach(() => {
  fake.signOuts = [];
  fake.signal = null;
});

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
    expect(marker(response)).toBe(true);
    expect(fake.signOuts).toEqual([{ scope: "local" }]);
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
// nothing else; it is not signed out, and leaves no marker.
describe("the proxy and a session that has given only the email code", () => {
  const SESSION = "sb-127-auth-token";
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
