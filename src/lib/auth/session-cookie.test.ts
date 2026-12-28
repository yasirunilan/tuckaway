import { createServerClient } from "@supabase/ssr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cookieOptions } from "@/lib/supabase/cookie-options";

import { decodeToken, isAuthStorageCookie, readFullSession, readStoredSession, stillValid } from "./session-cookie";

// The stored session read without the auth library (USE-162), checked
// against cookies the real @supabase/ssr writes, in one cookie and in chunks.
// The refresh guard's reader of the whole shape (USE-225) is checked the same
// way: a shape rule that refused what the library writes would sign people
// out.

const SUPABASE = "http://127.0.0.1:54321";
const KEY = cookieOptions.name!;
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const SUB = "33333333-3333-4333-8333-333333333333";
const SESSION_ID = "44444444-4444-4444-8444-444444444444";
const HEADER = { alg: "ES256", kid: "made-up-key-id", typ: "JWT" };
const token = (exp: number) => `${part(HEADER)}.${part({ sub: SUB, session_id: SESSION_ID, exp, iat: exp - 3600, aud: "authenticated", role: "authenticated" })}.${part("signature")}`;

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

describe("readFullSession", () => {
  /** What the reader gives for the session `written` makes. */
  const whole = (accessToken: string, expiresAt: number) => ({
    accessToken,
    refreshToken: "made-up-refresh",
    expiresAt,
    header: { alg: "ES256", kid: "made-up-key-id" },
    claims: { sub: SUB, sessionId: SESSION_ID, exp: expiresAt, iat: expiresAt - 3600 },
  });

  it("reads a session @supabase/ssr wrote in one cookie", async () => {
    const { jar, accessToken, expiresAt } = await written({});
    expect([...jar.keys()]).toEqual([KEY]);
    expect(await readFullSession(reader(jar))).toEqual(whole(accessToken, expiresAt));
  });

  it("reads a session @supabase/ssr wrote in chunks", async () => {
    const { jar, accessToken, expiresAt } = await written({ note: "x".repeat(5000) });
    expect(jar.size).toBeGreaterThan(1);
    expect(await readFullSession(reader(jar))).toEqual(whole(accessToken, expiresAt));
  });

  it("reads a value written as plain JSON, as older versions of the library did", async () => {
    const accessToken = token(10);
    const jar = new Map([[KEY, JSON.stringify({ access_token: accessToken, refresh_token: "made-up-refresh", expires_at: 10 })]]);
    expect(await readFullSession(reader(jar))).toEqual(whole(accessToken, 10));
  });

  it("reads none where the library would find none: no cookie, an empty one, or chunks that don't start at 0", async () => {
    expect(await readFullSession(reader(new Map()))).toBe("none");
    expect(await readFullSession(reader(new Map([[KEY, ""]])))).toBe("none");
    expect(await readFullSession(reader(new Map([[`${KEY}.1`, "base64-x"]])))).toBe("none");
  });

  it("reads a token without a key id, or with none of either, as such", async () => {
    const at = (header: object) => `${part(header)}.${part({ sub: SUB, session_id: SESSION_ID, exp: 10 })}.${part("signature")}`;
    const of = (header: object) => new Map([[KEY, `base64-${part({ access_token: at(header), refresh_token: "r", expires_at: 10 })}`]]);
    expect(await readFullSession(reader(of({ alg: "HS256" })))).toMatchObject({ header: { alg: "HS256", kid: null } });
    expect(await readFullSession(reader(of({})))).toMatchObject({ header: { alg: null, kid: null } });
  });

  it("reads a token without an issue time as such", async () => {
    const jar = new Map([[KEY, `base64-${part({ access_token: `${part(HEADER)}.${part({ sub: SUB, session_id: SESSION_ID, exp: 10 })}.${part("signature")}`, refresh_token: "r", expires_at: 10 })}`]]);
    expect(await readFullSession(reader(jar))).toMatchObject({ claims: { exp: 10, iat: null } });
  });

  // The service's own tokens have numbers here, so only the shape is held to: not a whole number, not even positive.
  it("reads an expiry that isn't a whole number, as the library does", async () => {
    const jar = new Map([[KEY, `base64-${part({ access_token: token(10), refresh_token: "r", expires_at: 10.5 })}`]]);
    expect(await readFullSession(reader(jar))).toMatchObject({ expiresAt: 10.5 });
  });

  const stored = (session: Record<string, unknown>) => new Map([[KEY, `base64-${part({ access_token: token(10), refresh_token: "made-up-refresh", expires_at: 10, ...session })}`]]);
  const tokenOf = (header: unknown, payload: unknown, signature = part("signature")) => `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${signature}`;
  const claims = { sub: SUB, session_id: SESSION_ID, exp: 10 };

  it.each([
    ["a value that is not base64url JSON", new Map([[KEY, "base64-%%%"]])],
    ["plain text", new Map([[KEY, "hello"]])],
    ["JSON that is not an object", new Map([[KEY, `base64-${part(["access_token"])}`]])],
    ["a missing chunk", new Map([[`${KEY}.0`, `base64-${part({ access_token: "x" }).slice(0, 16)}`]])],
    ["no refresh token", stored({ refresh_token: undefined })],
    ["an empty refresh token", stored({ refresh_token: "" })],
    ["a refresh token with a space", stored({ refresh_token: "made up" })],
    ["a refresh token with a control character", stored({ refresh_token: "made\u0000up" })],
    ["a refresh token past 512 characters", stored({ refresh_token: "r".repeat(513) })],
    ["an expiry that is not a number", stored({ expires_at: "10" })],
    ["no expiry", stored({ expires_at: undefined })],
    ["an empty access token", stored({ access_token: "" })],
    ["an access token in two parts", stored({ access_token: `${part(HEADER)}.${part(claims)}` })],
    ["an access token in four parts", stored({ access_token: `${token(10)}.${part("more")}` })],
    ["a part that is not base64url", stored({ access_token: `${part(HEADER)}.${part(claims)}.sig+nature` })],
    ["a part one character too long for base64url", stored({ access_token: `${part(HEADER)}.${part(claims)}a.${part("signature")}` })],
    ["a header that is not JSON", stored({ access_token: `${Buffer.from("not json").toString("base64url")}.${part(claims)}.${part("signature")}` })],
    ["a header that is an array", stored({ access_token: tokenOf(["ES256"], claims) })],
    ["a payload that is null", stored({ access_token: tokenOf(HEADER, null) })],
    ["an algorithm that is not a string", stored({ access_token: tokenOf({ alg: 256 }, claims) })],
    ["a key id that is not a string", stored({ access_token: tokenOf({ alg: "ES256", kid: 1 }, claims) })],
    ["no sub", stored({ access_token: tokenOf(HEADER, { ...claims, sub: undefined }) })],
    ["a sub that is not a UUID", stored({ access_token: tokenOf(HEADER, { ...claims, sub: "someone" }) })],
    ["no session id", stored({ access_token: tokenOf(HEADER, { ...claims, session_id: undefined }) })],
    ["a session id that is not a UUID", stored({ access_token: tokenOf(HEADER, { ...claims, session_id: "s-1" }) })],
    ["no exp", stored({ access_token: tokenOf(HEADER, { ...claims, exp: undefined }) })],
    ["an exp that is not a number", stored({ access_token: tokenOf(HEADER, { ...claims, exp: "10" }) })],
    ["an issue time that is not a number", stored({ access_token: tokenOf(HEADER, { ...claims, iat: "10" }) })],
  ])("reads %s as malformed", async (_name, jar) => {
    expect(await readFullSession(reader(jar))).toBe("malformed");
  });

  it("takes no issuer into account: a custom auth domain would change it", async () => {
    const jar = stored({ access_token: tokenOf(HEADER, { ...claims, iss: "https://auth.example.com/auth/v1" }) });
    expect(await readFullSession(reader(jar))).toMatchObject({ claims: { sub: SUB } });
  });
});

describe("decodeToken", () => {
  it("gives a token's header and payload, unchecked", () => {
    expect(decodeToken(token(10))).toEqual({ header: HEADER, payload: { sub: SUB, session_id: SESSION_ID, exp: 10, iat: -3590, aud: "authenticated", role: "authenticated" } });
  });

  it.each([
    ["two parts", `${part(HEADER)}.${part({})}`],
    ["four parts", `${token(10)}.${part("more")}`],
    ["a part that is not base64url", `${part(HEADER)}.${part({})}.sig+nature`],
    ["a header that is not JSON", `${Buffer.from("not json").toString("base64url")}.${part({})}.${part("signature")}`],
    ["a payload that is an array", `${part(HEADER)}.${part([1])}.${part("signature")}`],
    ["an empty string", ""],
  ])("gives null for %s", (_name, value) => {
    expect(decodeToken(value)).toBeNull();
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
