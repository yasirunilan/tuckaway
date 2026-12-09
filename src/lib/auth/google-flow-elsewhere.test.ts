import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { sessionCookieOptions } from "@/lib/supabase/cookie-options";

// USE-119: the start step redirects to Supabase's authorize endpoint and
// nowhere else, whatever the sign-in library hands back. The library is
// replaced here so that it can hand back any address, and so that the
// verifier cookie it writes can be seen being dropped.

const SUPABASE = "https://abcdefghijklmnopqrst.supabase.co";
const fake = vi.hoisted(() => ({ url: "", error: null as unknown, throws: false, exchanges: [] as string[] }));

vi.mock("@supabase/ssr", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@supabase/ssr")>()),
  createServerClient: (_url: string, _key: string, options: { cookies: { setAll(cookies: { name: string; value: string; options: object }[]): void } }) => ({
    auth: {
      signInWithOAuth: async () => {
        // What the library does first: store the verifier.
        options.cookies.setAll([{ name: "tuckaway-auth-token-code-verifier", value: "base64-x", options: { path: "/", maxAge: 400 * 86400 } }]);
        if (fake.throws) throw new Error("network");
        return fake.error ? { data: { provider: "google", url: null }, error: fake.error } : { data: { provider: "google", url: fake.url }, error: null };
      },
      // Records the call; the real library would refuse without a verifier too,
      // but the app must not rely on that.
      exchangeCodeForSession: async (code: string) => {
        fake.exchanges.push(code);
        return { data: { session: null, user: null }, error: { code: "bad_code_verifier" } };
      },
    },
  }),
}));

const { finishGoogleSignIn, startGoogleSignIn } = await import("./google-flow");

const settings = { supabaseUrl: SUPABASE, publishableKey: "k", cookieOptions: sessionCookieOptions(false), secure: false, enabled: true };
const start = () => startGoogleSignIn(new NextRequest("https://app.example.com/sign-in/google?next=%2Fsettings"), [], settings);

beforeEach(() => {
  fake.url = "";
  fake.error = null;
  fake.throws = false;
  fake.exchanges = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the start step, when the library hands back something unexpected", () => {
  it.each([
    "https://accounts.google.com/o/oauth2/v2/auth?client_id=x",
    "https://evil.example/auth/v1/authorize",
    "https://abcdefghijklmnopqrst.supabase.co.evil.example/auth/v1/authorize",
    "http://abcdefghijklmnopqrst.supabase.co/auth/v1/authorize",
    "https://abcdefghijklmnopqrst.supabase.co/auth/v1/token",
    "javascript:alert(1)",
    "/sign-in",
  ])("never redirects to %s, keeps no verifier and no next, and says it failed", async (url) => {
    fake.url = url;
    const response = await start();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://app.example.com/sign-in?next=%2Fsettings&google=failed");
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it("goes the same way when the library reports an error or throws", async () => {
    fake.error = { code: "provider_disabled" };
    expect((await start()).headers.get("location")).toBe("https://app.example.com/sign-in?next=%2Fsettings&google=failed");
    fake.error = null;
    fake.throws = true;
    const response = await start();
    expect(response.headers.get("location")).toBe("https://app.example.com/sign-in?next=%2Fsettings&google=failed");
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it("goes to the project's authorize endpoint when that is what it is given, with the verifier cut to ten minutes", async () => {
    fake.url = `${SUPABASE}/auth/v1/authorize?provider=google`;
    const response = await start();
    expect(response.headers.get("location")).toBe(fake.url);
    expect(response.headers.getSetCookie().find((line) => line.startsWith("tuckaway-auth-token-code-verifier="))).toMatch(/Max-Age=600(;|$)/);
  });
});

// The return step asks for an exchange only for a UUID-shaped code from a
// browser that holds the verifier: each exchange spends the app server's
// allowance at Supabase's token endpoint (threat 201).
describe("the return step's checks before Supabase is asked", () => {
  const CODE = "2b7f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
  const verifier = { name: "tuckaway-auth-token-code-verifier", value: "base64-x" };
  const back = (query: string, cookies: { name: string; value: string }[]) =>
    finishGoogleSignIn(new NextRequest(`https://app.example.com/sign-in/google/callback${query}`), cookies, settings);

  it("asks nothing without the verifier", async () => {
    const response = await back(`?code=${CODE}`, []);
    expect(response.headers.get("location")).toBe("https://app.example.com/sign-in?google=failed");
    expect(fake.exchanges).toEqual([]);
  });

  it("asks nothing for a code of the wrong shape, verifier or not", async () => {
    for (const code of ["abc", `${CODE}x`, CODE.replace(/-/g, ""), ""]) await back(`?code=${encodeURIComponent(code)}`, [verifier]);
    expect(fake.exchanges).toEqual([]);
  });

  it("asks once, with the code, for a UUID from a browser that holds the verifier", async () => {
    const response = await back(`?code=${CODE}`, [verifier]);
    expect(fake.exchanges).toEqual([CODE]);
    expect(response.headers.get("location")).toBe("https://app.example.com/sign-in?google=failed");
  });
});
