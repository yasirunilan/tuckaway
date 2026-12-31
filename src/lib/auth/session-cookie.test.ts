import { createServerClient } from "@supabase/ssr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cookieOptions, SESSION_CONTENT } from "@/lib/supabase/cookie-options";

import { decodeToken, isAuthStorageCookie, readFullSession, readStoredSession, stillValid } from "./session-cookie";

// The stored session read without the auth library (USE-162), checked
// against cookies the real @supabase/ssr writes, in one cookie and in chunks.
// The refresh guard's reader of the whole shape (USE-225) is checked the same
// way: a shape rule that refused what the library writes would sign people
// out. Since USE-409 the app's clients keep the account's details out of the
// cookie. Browsers still hold cookies from before it, which are read as well.

const SUPABASE = "http://127.0.0.1:54321";
const KEY = cookieOptions.name!;
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const SUB = "33333333-3333-4333-8333-333333333333";
const SESSION_ID = "44444444-4444-4444-8444-444444444444";
const HEADER = { alg: "ES256", kid: "made-up-key-id", typ: "JWT" };
const token = (exp: number) => `${part(HEADER)}.${part({ sub: SUB, session_id: SESSION_ID, exp, iat: exp - 3600, aud: "authenticated", role: "authenticated" })}.${part("signature")}`;

/** How the app wrote the cookie before USE-409: @supabase/ssr's default, with the account's details beside the tokens. */
const BEFORE = "user-and-tokens";
type Content = typeof SESSION_CONTENT | typeof BEFORE;

const account = (userMetadata: Record<string, string>) => ({ id: SUB, aud: "authenticated", role: "authenticated", email: "cookie@example.com", app_metadata: {}, user_metadata: userMetadata, created_at: "2026-12-01T00:00:00Z" });

/** The library's client on a jar, as the app makes it, or as it did before USE-409. */
const clientOn = (jar: Map<string, string>, encode: Content = SESSION_CONTENT) =>
  createServerClient(SUPABASE, ["sb", "publishable", "test"].join("_"), {
    cookieOptions,
    cookies: {
      encode,
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
    },
  });

/** The cookies @supabase/ssr writes for a session, with `/user` answering the made-up account. */
async function written(userMetadata: Record<string, string>, encode: Content = SESSION_CONTENT) {
  vi.stubGlobal("fetch", async () => Response.json(account(userMetadata)));
  const jar = new Map<string, string>();
  const client = clientOn(jar, encode);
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

/** What a jar's one session cookie holds. */
const heldIn = (jar: Map<string, string>) => {
  expect([...jar.keys()]).toEqual([KEY]);
  return JSON.parse(Buffer.from(jar.get(KEY)!.slice("base64-".length), "base64url").toString("utf8")) as Record<string, unknown>;
};

// The library calls the setting behind this experimental. These look at the
// cookie it really writes, so an update can't undo it unnoticed (USE-409).
describe("the session cookie the app writes", () => {
  const TOKENS = ["access_token", "expires_at", "expires_in", "refresh_token", "token_type"];
  const LONG = { note: "x".repeat(5000), name: "Made-up Name" };

  /** A network whose sign-in service answers a code check and a renewal with a session and the account's details. */
  function serviceWith(userMetadata: Record<string, string>) {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input);
      calls.push(`${url.pathname}${url.search}`);
      const expiresAt = Math.floor(Date.now() / 1000) + 3600;
      return Response.json({ access_token: token(expiresAt), token_type: "bearer", expires_in: 3600, expires_at: expiresAt, refresh_token: "made-up-renew", user: account(userMetadata) });
    });
    return calls;
  }

  it("holds the tokens and their times only", async () => {
    const { jar, accessToken } = await written(LONG);
    const held = heldIn(jar);
    expect(Object.keys(held).sort()).toEqual(TOKENS);
    expect(held.access_token).toBe(accessToken);
  });

  it("holds the same after a code sign-in, whose answer carries the account's details, and is as long with many as with none", async () => {
    const lengths = [];
    for (const details of [{}, LONG]) {
      serviceWith(details);
      const jar = new Map<string, string>();
      const { data, error } = await clientOn(jar).auth.verifyOtp({ email: "cookie@example.com", token: "0123456789", type: "email" });
      expect(error).toBeNull();
      // The answer itself still has them, so this is the setting's doing.
      expect(data.user?.user_metadata).toEqual(details);
      expect(Object.keys(heldIn(jar)).sort()).toEqual(TOKENS);
      lengths.push(jar.get(KEY)!.length);
    }
    expect(lengths[1]).toBe(lengths[0]);
  });

  it("replaces every part of a cookie from before at its renewal, with a short one", async () => {
    const { jar } = await written(LONG, BEFORE);
    expect(jar.size).toBeGreaterThan(1);
    const calls = serviceWith(LONG);
    expect((await clientOn(jar).auth.refreshSession()).error).toBeNull();
    expect(calls).toEqual(["/auth/v1/token?grant_type=refresh_token"]);
    const held = heldIn(jar);
    expect(Object.keys(held).sort()).toEqual(TOKENS);
    expect(held.refresh_token).toBe("made-up-renew");
  });

  // Nobody is signed out, and going back to the version before is safe.
  it.each([
    ["the app reads one from before it", BEFORE, SESSION_CONTENT],
    ["the version before reads one from the app", SESSION_CONTENT, BEFORE],
  ] as const)("is a session either way: %s, and asks the service nothing", async (_name, writer, by) => {
    const { jar, accessToken } = await written(LONG, writer);
    const before = new Map(jar);
    const calls = serviceWith(LONG);
    const { data, error } = await clientOn(jar, by).auth.getSession();
    expect(error).toBeNull();
    expect(data.session?.access_token).toBe(accessToken);
    expect(jar).toEqual(before);
    expect(calls).toEqual([]);
  });

  it("is cleared whole by a sign-out, one from before too", async () => {
    for (const writer of [BEFORE, SESSION_CONTENT] as const) {
      const { jar } = await written(LONG, writer);
      expect(jar.size, writer).toBeGreaterThan(0);
      vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
      expect((await clientOn(jar).auth.signOut({ scope: "local" })).error, writer).toBeNull();
      expect([...jar.keys()], writer).toEqual([]);
    }
  });
});

describe("readStoredSession", () => {
  it.each([SESSION_CONTENT, BEFORE] as const)("reads a session @supabase/ssr wrote in one cookie (%s)", async (encode) => {
    const { jar, accessToken, expiresAt } = await written({}, encode);
    expect([...jar.keys()]).toEqual([KEY]);
    expect(await readStoredSession(reader(jar))).toEqual({ accessToken, expiresAt });
  });

  it("reads a session @supabase/ssr wrote in chunks", async () => {
    const { jar, accessToken, expiresAt } = await written({ note: "x".repeat(5000) }, BEFORE);
    const names = [...jar.keys()].sort();
    expect(names.length).toBeGreaterThan(1);
    expect(names).toEqual(names.map((_name, index) => `${KEY}.${index}`));
    expect(await readStoredSession(reader(jar))).toEqual({ accessToken, expiresAt });
  });

  it("reads none when a chunk is missing", async () => {
    const { jar } = await written({ note: "x".repeat(5000) }, BEFORE);
    expect(jar.has(`${KEY}.1`)).toBe(true);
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

  it.each([SESSION_CONTENT, BEFORE] as const)("reads a session @supabase/ssr wrote in one cookie (%s)", async (encode) => {
    const { jar, accessToken, expiresAt } = await written({}, encode);
    expect([...jar.keys()]).toEqual([KEY]);
    expect(await readFullSession(reader(jar))).toEqual(whole(accessToken, expiresAt));
  });

  it("reads a session @supabase/ssr wrote in chunks", async () => {
    const { jar, accessToken, expiresAt } = await written({ note: "x".repeat(5000) }, BEFORE);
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
