import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The server client (route handlers and server actions) with the real sign-in
// library, and only the network and Next.js's cookie store replaced (USE-162):
// a refresh the sign-in service turns away clears no cookie here either.

const SUPABASE = "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = ["sb", "publishable", "test"].join("_");

const store = vi.hoisted(() => ({ cookies: new Map<string, string>(), written: [] as { name: string; value: string }[] }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...store.cookies].map(([name, value]) => ({ name, value })),
    get: (name: string) => (store.cookies.has(name) ? { name, value: store.cookies.get(name) as string } : undefined),
    set: (name: string, value: string) => store.written.push({ name, value }),
  }),
}));

const { createClient } = await import("./server");

const SUB = "22222222-2222-4222-8222-222222222222";
const USER = { id: SUB, aud: "authenticated", role: "authenticated", email: "server@example.com", app_metadata: {}, user_metadata: {}, created_at: "2026-12-01T00:00:00Z" };
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = (exp: number) => `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: SUB, exp, iat: exp - 3600, aud: "authenticated", role: "authenticated" })}.${part("signature")}`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-supabase-api-version": "2024-01-01" } });

let tokenAnswer: () => Response;
const logouts: string[] = [];

/** The request's session, whose access token runs out `inSeconds` from now. */
function storeSession(inSeconds: number) {
  const expiresAt = Math.floor(Date.now() / 1000) + inSeconds;
  store.cookies = new Map([["tuckaway-auth-token", `base64-${part({ access_token: token(expiresAt), token_type: "bearer", expires_in: 3600, expires_at: expiresAt, refresh_token: "made-up-refresh", user: USER })}`]]);
}

beforeEach(() => {
  storeSession(-600);
  store.written = [];
  logouts.length = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === "/auth/v1/token") return tokenAnswer();
    if (url.pathname === "/auth/v1/user") return json(200, USER);
    if (url.pathname === "/auth/v1/logout") {
      logouts.push(url.searchParams.get("scope") ?? "");
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected call to ${url.pathname}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the server client", () => {
  it("clears no cookie when a refresh is turned away with 429", async () => {
    tokenAnswer = () => json(429, { code: "over_request_rate_limit", message: "Request rate limit reached" });
    const supabase = await createClient();
    const { error } = await supabase.auth.getClaims();
    expect(error?.code).toBe("over_request_rate_limit");
    expect(store.written).toEqual([]);
  });

  // A refusal inside the token's last 90 seconds leaves the session signed
  // in, and holds nothing back: Sign in again, and the local steps of Sign
  // out everywhere and Delete account, still clear this browser's cookies
  // (arch194's review of #201).
  it("lets a sign-out clear the cookies after a refusal inside the token's last 90 seconds", async () => {
    tokenAnswer = () => json(429, { code: "over_request_rate_limit", message: "Request rate limit reached" });
    storeSession(30);
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut({ scope: "local" });
    expect(error).toBeNull();
    expect(logouts).toEqual(["local"]);
    expect(store.written).toContainEqual({ name: "tuckaway-auth-token", value: "" });
  });

  // The control: without the watch, the same refusal would delete the cookie.
  it("still clears the cookies of a session whose refresh token is gone", async () => {
    tokenAnswer = () => json(400, { code: "refresh_token_not_found", message: "Invalid Refresh Token: Refresh Token Not Found" });
    const supabase = await createClient();
    await supabase.auth.getClaims();
    expect(store.written).toContainEqual({ name: "tuckaway-auth-token", value: "" });
  });
});
