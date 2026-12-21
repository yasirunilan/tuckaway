import { afterEach, describe, expect, it, vi } from "vitest";

import { cookieOptions } from "./cookie-options";
import { isRefreshCall, watchRefresh } from "./refused-refresh";

// USE-162: only a refresh of a stored session, turned away with 429, is a
// refused refresh. Every call passes through unchanged.

const SUPABASE = "http://127.0.0.1:54321";
const TOKEN = `${SUPABASE}/auth/v1/token`;
const REFRESH = `${TOKEN}?grant_type=refresh_token`;

/** The request's cookies, holding a stored session whose access token runs out at `expiresAt` (seconds), or none. */
function jar(expiresAt?: number) {
  const value = expiresAt === undefined ? undefined : `base64-${Buffer.from(JSON.stringify({ access_token: "made-up-access", expires_at: expiresAt, refresh_token: "made-up-refresh" })).toString("base64url")}`;
  return { get: (name: string) => (name === cookieOptions.name && value !== undefined ? { value } : undefined) };
}
const nowSeconds = () => Math.floor(Date.now() / 1000);

afterEach(() => {
  vi.useRealTimers();
});

function answering(status: number) {
  const seen: { input: unknown; init: RequestInit | undefined }[] = [];
  const inner = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    seen.push({ input, init });
    return new Response("{}", { status });
  };
  return { seen, inner: inner as typeof fetch };
}

describe("the refresh watch", () => {
  it("marks a refresh turned away with 429, and passes the call and its answer through", async () => {
    const { seen, inner } = answering(429);
    const watch = watchRefresh(SUPABASE, jar(nowSeconds() - 600), inner);
    expect(watch.refused()).toBe(false);
    const init = { method: "POST", body: "{}" };
    const response = await watch.fetch(`${TOKEN}?grant_type=refresh_token`, init);
    expect(response.status).toBe(429);
    expect(seen).toEqual([{ input: `${TOKEN}?grant_type=refresh_token`, init }]);
    expect(watch.refused()).toBe(true);
  });

  it.each([
    ["a 429 on the PKCE grant", `${TOKEN}?grant_type=pkce`, "POST", 429],
    ["a 429 on a password sign-in", `${TOKEN}?grant_type=password`, "POST", 429],
    ["a 429 from /user", `${SUPABASE}/auth/v1/user`, "GET", 429],
    ["a 429 from the database", `${SUPABASE}/rest/v1/rpc/session_state`, "POST", 429],
    ["a refresh answered 400", `${TOKEN}?grant_type=refresh_token`, "POST", 400],
    ["a refresh answered 503", `${TOKEN}?grant_type=refresh_token`, "POST", 503],
    ["a refresh answered 200", `${TOKEN}?grant_type=refresh_token`, "POST", 200],
    ["a GET of the token address", `${TOKEN}?grant_type=refresh_token`, "GET", 429],
    ["another service's token address", "http://127.0.0.1:9999/auth/v1/token?grant_type=refresh_token", "POST", 429],
  ])("does not mark %s", async (_name, address, method, status) => {
    const { inner } = answering(status);
    const watch = watchRefresh(SUPABASE, jar(nowSeconds() - 600), inner);
    await watch.fetch(address, { method });
    expect(watch.refused()).toBe(false);
    expect(watch.holding()).toBe(false);
  });

  it("reads the address and method from a URL or a Request too", () => {
    expect(isRefreshCall(SUPABASE, new URL(`${TOKEN}?grant_type=refresh_token`), { method: "post" })).toBe(true);
    expect(isRefreshCall(SUPABASE, new Request(`${TOKEN}?grant_type=refresh_token`, { method: "POST" }))).toBe(true);
    expect(isRefreshCall(`${SUPABASE}/`, `${TOKEN}?grant_type=refresh_token`, { method: "POST" })).toBe(true);
    expect(isRefreshCall(SUPABASE, "not an address", { method: "POST" })).toBe(false);
  });

  it("is one watch per client: another is not marked", async () => {
    const first = watchRefresh(SUPABASE, jar(nowSeconds() - 600), answering(429).inner);
    const second = watchRefresh(SUPABASE, jar(nowSeconds() - 600), answering(429).inner);
    await first.fetch(REFRESH, { method: "POST" });
    expect(first.refused()).toBe(true);
    expect(second.refused()).toBe(false);
  });
});

// What the cookie writer drops: only the library's removal for a refusal,
// which it makes once the access token has run out (auth-js
// `_callRefreshToken`). Inside the token's last 90 seconds the library keeps
// the session, the request is signed in, and a sign-out in it goes through.
describe("what the watch holds back", () => {
  it("holds the writes after a refusal once the stored access token has run out", async () => {
    const watch = watchRefresh(SUPABASE, jar(nowSeconds() - 600), answering(429).inner);
    expect(watch.holding()).toBe(false);
    await watch.fetch(REFRESH, { method: "POST" });
    expect(watch.holding()).toBe(true);
  });

  it("holds nothing after a refusal inside the token's last 90 seconds, until the token runs out", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-22T00:00:00Z"), toFake: ["Date"] });
    const watch = watchRefresh(SUPABASE, jar(nowSeconds() + 30), answering(429).inner);
    await watch.fetch(REFRESH, { method: "POST" });
    expect(watch.refused()).toBe(true);
    expect(watch.holding()).toBe(false);
    // Asked again at each write: once the token has run out, the library may remove the session.
    vi.setSystemTime(Date.parse("2026-12-22T00:00:30Z"));
    expect(watch.holding()).toBe(true);
  });

  it("holds the writes after a refusal when no stored session can be read", async () => {
    const watch = watchRefresh(SUPABASE, jar(), answering(429).inner);
    await watch.fetch(REFRESH, { method: "POST" });
    expect(watch.holding()).toBe(true);
  });
});
