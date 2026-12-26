import { createServerClient } from "@supabase/ssr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cookieOptions } from "@/lib/supabase/cookie-options";

import { isAuthStorageCookie, readStoredSession, stillValid } from "./session-cookie";

// The stored session read without the auth library (USE-162), checked
// against cookies the real @supabase/ssr writes, in one cookie and in chunks.

const SUPABASE = "http://127.0.0.1:54321";
const KEY = cookieOptions.name!;
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = (exp: number) => `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: "33333333-3333-4333-8333-333333333333", exp, aud: "authenticated", role: "authenticated" })}.${part("signature")}`;

/** The cookies @supabase/ssr writes for a session, with `/user` answering the made-up account. */
async function written(userMetadata: Record<string, string>) {
  vi.stubGlobal("fetch", async () =>
    Response.json({ id: "33333333-3333-4333-8333-333333333333", aud: "authenticated", role: "authenticated", email: "cookie@example.com", app_metadata: {}, user_metadata: userMetadata, created_at: "2026-12-01T00:00:00Z" }),
  );
  const jar = new Map<string, string>();
  const client = createServerClient(SUPABASE, ["sb", "publishable", "test"].join("_"), {
    cookieOptions,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
    },
  });
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const accessToken = token(expiresAt);
  const { error } = await client.auth.setSession({ access_token: accessToken, refresh_token: "made-up-refresh" });
  expect(error).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { jar, accessToken, expiresAt };
}

const reader = (jar: Map<string, string>) => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name)! } : undefined) });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readStoredSession", () => {
  it("reads a session @supabase/ssr wrote in one cookie", async () => {
    const { jar, accessToken, expiresAt } = await written({});
    expect([...jar.keys()]).toEqual([KEY]);
    expect(await readStoredSession(reader(jar))).toEqual({ accessToken, expiresAt });
  });

  it("reads a session @supabase/ssr wrote in chunks", async () => {
    const { jar, accessToken, expiresAt } = await written({ note: "x".repeat(5000) });
    const names = [...jar.keys()].sort();
    expect(names.length).toBeGreaterThan(1);
    expect(names).toEqual(names.map((_name, index) => `${KEY}.${index}`));
    expect(await readStoredSession(reader(jar))).toEqual({ accessToken, expiresAt });
  });

  it("reads none when a chunk is missing", async () => {
    const { jar } = await written({ note: "x".repeat(5000) });
    jar.delete(`${KEY}.1`);
    expect(await readStoredSession(reader(jar))).toBeNull();
  });

  it.each([
    ["no cookie", new Map<string, string>()],
    ["a value that is not base64url JSON", new Map([[KEY, "base64-%%%"]])],
    ["JSON without the fields", new Map([[KEY, `base64-${part({ refresh_token: "r" })}`]])],
    ["an empty token", new Map([[KEY, `base64-${part({ access_token: "", expires_at: 1 })}`]])],
    ["a time that is not a whole number", new Map([[KEY, `base64-${part({ access_token: "t", expires_at: "soon" })}`]])],
    ["plain text", new Map([[KEY, "hello"]])],
  ])("reads none for %s", async (_name, jar) => {
    expect(await readStoredSession(reader(jar))).toBeNull();
  });

  it("reads a value written as plain JSON, as older versions of the library did", async () => {
    const jar = new Map([[KEY, JSON.stringify({ access_token: "t", expires_at: 10 })]]);
    expect(await readStoredSession(reader(jar))).toEqual({ accessToken: "t", expiresAt: 10 });
  });
});

describe("stillValid", () => {
  it("is true until the second the token runs out", () => {
    expect(stillValid({ accessToken: "t", expiresAt: 100 }, 99_999)).toBe(true);
    expect(stillValid({ accessToken: "t", expiresAt: 100 }, 100_000)).toBe(false);
  });
});

describe("isAuthStorageCookie", () => {
  it.each([KEY, `${KEY}.0`, `${KEY}.12`, `${KEY}-code-verifier`, `${KEY}-flows-code-verifier`, `${KEY}-flow-abc-code-verifier`, `${KEY}-user`])("is true for %s", (name) => {
    expect(isAuthStorageCookie(name)).toBe(true);
  });

  it.each([`${KEY}x`, `x${KEY}`, "tuckaway-session-ended", "tuckaway-account-deleted", "other", `${KEY}.x`])("is false for %s", (name) => {
    expect(isAuthStorageCookie(name)).toBe(false);
  });
});
