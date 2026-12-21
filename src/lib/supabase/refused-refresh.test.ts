import { describe, expect, it } from "vitest";

import { isRefreshCall, watchRefresh } from "./refused-refresh";

// USE-162: only a refresh of a stored session, turned away with 429, is a
// refused refresh. Every call passes through unchanged.

const SUPABASE = "http://127.0.0.1:54321";
const TOKEN = `${SUPABASE}/auth/v1/token`;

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
    const watch = watchRefresh(SUPABASE, inner);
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
    const watch = watchRefresh(SUPABASE, inner);
    await watch.fetch(address, { method });
    expect(watch.refused()).toBe(false);
  });

  it("reads the address and method from a URL or a Request too", () => {
    expect(isRefreshCall(SUPABASE, new URL(`${TOKEN}?grant_type=refresh_token`), { method: "post" })).toBe(true);
    expect(isRefreshCall(SUPABASE, new Request(`${TOKEN}?grant_type=refresh_token`, { method: "POST" }))).toBe(true);
    expect(isRefreshCall(`${SUPABASE}/`, `${TOKEN}?grant_type=refresh_token`, { method: "POST" })).toBe(true);
    expect(isRefreshCall(SUPABASE, "not an address", { method: "POST" })).toBe(false);
  });

  it("is one watch per client: another is not marked", async () => {
    const first = watchRefresh(SUPABASE, answering(429).inner);
    const second = watchRefresh(SUPABASE, answering(429).inner);
    await first.fetch(`${TOKEN}?grant_type=refresh_token`, { method: "POST" });
    expect(first.refused()).toBe(true);
    expect(second.refused()).toBe(false);
  });
});
