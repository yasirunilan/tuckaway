import { beforeEach, describe, expect, it, vi } from "vitest";

// The checks every settings server function makes before it does anything.
// The real functions are run against the database in tests/db/tokens.test.ts;
// here the request and the session are stand-ins, so each rule is seen alone.

const request = { headers: new Headers() };
const session = { user: null as { id: string } | null, asked: 0 };

vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("./session", () => ({
  getUser: async () => {
    session.asked += 1;
    return session.user;
  },
}));

const { checkCaller } = await import("./caller");

const OWNER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PAGE = { host: "tuckaway.example", origin: "https://tuckaway.example", "sec-fetch-site": "same-origin" };

beforeEach(() => {
  request.headers = new Headers(PAGE);
  session.user = { id: OWNER };
  session.asked = 0;
});

describe("checkCaller", () => {
  it("serves the page's own account, from the app's own pages", async () => {
    expect(await checkCaller(OWNER)).toEqual({ user: { id: OWNER } });
    // A browser that sends no Sec-Fetch-Site still passes on Origin.
    request.headers = new Headers({ host: "tuckaway.example", origin: "https://tuckaway.example" });
    expect(await checkCaller(OWNER)).toEqual({ user: { id: OWNER } });
  });

  it("refuses a page drawn for another account, or one that names none", async () => {
    for (const owner of [OTHER, "", undefined, null, 1, OWNER.toUpperCase(), ` ${OWNER}`, { id: OWNER }, [OWNER]]) {
      expect(await checkCaller(owner)).toEqual({ refused: "account_changed" });
    }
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
    expect(await checkCaller(OWNER)).toEqual({ user: { id: OWNER } });
  });
});
