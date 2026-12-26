import { beforeEach, describe, expect, it, vi } from "vitest";

// The checks every settings server function makes before it does anything.
// The real functions are run against the database in tests/db/tokens.test.ts;
// here the request and the session are stand-ins, so each rule is seen alone.

const request = { headers: new Headers() };
const session = { user: null as { id: string } | null, asked: 0 };
// What the database says about the session: the probe's answer.
const probe = { answer: { data: "live" as unknown, error: null as unknown } as { data: unknown; error: unknown } | "never", asked: 0 };

vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string) => {
      if (name !== "session_state") throw new Error(`unexpected rpc ${name}`);
      probe.asked += 1;
      return probe.answer === "never" ? new Promise(() => {}) : probe.answer;
    },
  }),
}));
vi.mock("./session", () => ({
  getUser: async () => {
    session.asked += 1;
    return session.user;
  },
}));

const { checkCaller } = await import("./caller");

const OWNER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const OTHER = "22222222-2222-4222-8222-222222222222";
// As the deployed app receives a request from its own page: Vercel names the scheme (USE-182).
const PAGE = { host: "tuckaway.example", "x-forwarded-proto": "https", origin: "https://tuckaway.example", "sec-fetch-site": "same-origin" };

beforeEach(() => {
  request.headers = new Headers(PAGE);
  session.user = { id: OWNER };
  session.asked = 0;
  probe.answer = { data: "live", error: null };
  probe.asked = 0;
});

describe("checkCaller", () => {
  it("serves the page's own account, from the app's own pages", async () => {
    expect(await checkCaller(OWNER)).toEqual({ user: { id: OWNER }, live: true });
    // A browser that sends no Sec-Fetch-Site still passes on Origin.
    request.headers = new Headers({ host: "tuckaway.example", "x-forwarded-proto": "https", origin: "https://tuckaway.example" });
    expect(await checkCaller(OWNER)).toEqual({ user: { id: OWNER }, live: true });
  });

  it("refuses a page drawn for another account, or one that names none", async () => {
    for (const owner of [OTHER, "", undefined, null, 1, OWNER.toUpperCase(), ` ${OWNER}`, { id: OWNER }, [OWNER]]) {
      expect(await checkCaller(owner)).toEqual({ refused: "account_changed" });
    }
  });

  it("says signed out when the database says the session has ended, by its answer or by the pre-request's refusal", async () => {
    probe.answer = { data: "ended", error: null };
    expect(await checkCaller(OWNER)).toEqual({ refused: "signed_out" });
    probe.answer = { data: null, error: { code: "session_ended", message: "This session has ended. Sign in again." } };
    expect(await checkCaller(OWNER)).toEqual({ refused: "signed_out" });
  });

  // USE-49: a session that has given only the email code, on an account with
  // an authenticator app, is signed out to every server function.
  it("says signed out for a session that has not given its app code, by the rule's answer or by the pre-request's refusal", async () => {
    probe.answer = { data: "second_factor_required", error: null };
    expect(await checkCaller(OWNER)).toEqual({ refused: "signed_out" });
    probe.answer = { data: null, error: { code: "second_factor_required", message: "Give the code from your authenticator app first." } };
    expect(await checkCaller(OWNER)).toEqual({ refused: "signed_out" });
  });

  // USE-265: a stopped account's session, whatever it is, is signed out to every server function.
  it("says signed out for a stopped account's session, by the rule's answer or by the pre-request's refusal", async () => {
    probe.answer = { data: "stopped", error: null };
    expect(await checkCaller(OWNER)).toEqual({ refused: "signed_out" });
    probe.answer = { data: null, error: { code: "account_stopped", message: "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway." } };
    expect(await checkCaller(OWNER)).toEqual({ refused: "signed_out" });
  });

  it("lets a session through on no usable answer, and says so, so a function that uses the service key can refuse", async () => {
    for (const answer of [{ data: null, error: { code: "PGRST000", message: "down" } }, { data: "yes", error: null }, { data: true, error: null }, { data: null, error: null }]) {
      probe.answer = answer;
      expect(await checkCaller(OWNER)).toEqual({ user: { id: OWNER }, live: null });
    }
  });

  it("does not wait for a database that never answers: it lets the session through as unclear within the timeout", async () => {
    probe.answer = "never";
    const started = Date.now();
    expect(await checkCaller(OWNER)).toEqual({ user: { id: OWNER }, live: null });
    expect(Date.now() - started).toBeLessThan(2_500);
  });

  it("asks the database only once the session and the account are known to be right", async () => {
    await checkCaller(OTHER);
    session.user = null;
    await checkCaller(OWNER);
    expect(probe.asked).toBe(0);
    session.user = { id: OWNER };
    await checkCaller(OWNER);
    expect(probe.asked).toBe(1);
  });

  it("says signed out when there is no session", async () => {
    session.user = null;
    expect(await checkCaller(OWNER)).toEqual({ refused: "signed_out" });
  });

  it.each([
    ["no Origin", { host: "tuckaway.example" }],
    ["another site's Origin", { host: "tuckaway.example", origin: "https://evil.example" }],
    ["the Origin a sandboxed page sends", { host: "tuckaway.example", origin: "null" }],
    ["a cross-site fetch", { ...PAGE, "sec-fetch-site": "cross-site" }],
    ["a same-site but other-origin fetch", { ...PAGE, "sec-fetch-site": "same-site" }],
  ])("refuses a request with %s, before the session is read", async (_name, headers) => {
    request.headers = new Headers(headers);
    expect(await checkCaller(OWNER)).toEqual({ refused: "forbidden" });
    expect(session.asked).toBe(0);
  });

  it.each(["Bearer tka_" + "a".repeat(43), "bearer x", "BEARER", "Bearer,x", "  Bearer x"])("refuses a capture token (%s) even beside a session", async (authorization) => {
    request.headers = new Headers({ ...PAGE, authorization });
    expect(await checkCaller(OWNER)).toEqual({ refused: "forbidden" });
    expect(session.asked).toBe(0);
  });

  it.each(["Basic dXNlcjpwYXNz", "Bearerx y", "Token abc"])("ignores another scheme (%s), as the capture endpoints do", async (authorization) => {
    request.headers = new Headers({ ...PAGE, authorization });
    expect(await checkCaller(OWNER)).toEqual({ user: { id: OWNER }, live: true });
  });
});
