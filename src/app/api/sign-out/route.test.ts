import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The Sign out route with the real auth library and only the network
// replaced (USE-162): one logout call with the session's own token and the
// publishable key, never a refresh, and nothing at all for a token that has
// run out.

const SUPABASE = "http://127.0.0.1:54321";
const PUBLISHABLE = ["sb", "publishable", "test"].join("_");
process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = PUBLISHABLE;

const route = await import("./route");

const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const nowSeconds = () => Math.floor(Date.now() / 1000);
const cookie = (expiresAt: number) => `tuckaway-auth-token=base64-${part({ access_token: `made-up-access-${expiresAt}`, token_type: "bearer", expires_at: expiresAt, refresh_token: "made-up-refresh" })}`;

function record() {
  const calls: { method: string; url: string; authorization: string | null; apikey: string | null }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ method: init?.method ?? "GET", url: String(input), authorization: headers.get("authorization"), apikey: headers.get("apikey") });
    return new Response(null, { status: 204 });
  });
  return calls;
}

const signOut = (cookieLine: string) =>
  route.POST(new NextRequest("https://tuckaway.example/api/sign-out", { method: "POST", headers: { "sec-fetch-site": "same-origin", origin: "https://tuckaway.example", host: "tuckaway.example", cookie: cookieLine } }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/sign-out", () => {
  it("ends a session whose token works with one logout, by that token, and nothing else", async () => {
    const calls = record();
    const expiresAt = nowSeconds() + 600;
    const response = await signOut(cookie(expiresAt));
    expect(response.status).toBe(303);
    expect(calls).toEqual([{ method: "POST", url: `${SUPABASE}/auth/v1/logout?scope=local`, authorization: `Bearer made-up-access-${expiresAt}`, apikey: PUBLISHABLE }]);
  });

  it("asks nothing of the service for a token that has run out", async () => {
    const calls = record();
    const response = await signOut(cookie(nowSeconds() - 600));
    expect(response.status).toBe(303);
    expect(calls).toEqual([]);
  });

  it("is POST only: Next.js answers any other method 405", () => {
    expect(Object.keys(route).sort()).toEqual(["POST", "maxDuration"]);
  });
});
