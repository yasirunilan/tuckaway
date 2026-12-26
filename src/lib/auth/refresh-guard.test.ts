import { createServerClient } from "@supabase/ssr";
import type { JWK } from "@supabase/supabase-js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { cookieOptions } from "@/lib/supabase/cookie-options";

import { claimsFor, madeUpToken, makeSigningKey, part, signedToken, storedSession, type SigningKey } from "../../../tests/made-up-signing-keys";
import { GUARD_NUMBERS, RefreshGuard, refreshDue, type GuardVerdict, type Verify } from "./refresh-guard";

// The refresh guard's decisions (USE-225, the plan's test 9), with keys made
// up here and the library's own signature check. src/proxy-guard.test.ts runs
// the guard inside the proxy, with the refreshes it lets through.

const SUPABASE = "http://127.0.0.1:54321";
const PUBLISHABLE = ["sb", "publishable", "test"].join("_");
const KEY_SET = `${SUPABASE}/auth/v1/.well-known/jwks.json`;
const COOKIE = cookieOptions.name!;
const SUB = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_SESSION_ID = "33333333-3333-4333-8333-333333333333";
const START = Date.parse("2026-12-26T00:00:00Z");
const MINUTE = 60_000;
const seconds = (ms: number) => Math.floor(ms / 1000);

let es: SigningKey;
let rs: SigningKey;
let stranger: SigningKey;

beforeAll(async () => {
  es = await makeSigningKey("ES256", "es-key-1");
  rs = await makeSigningKey("RS256", "rs-key-1");
  // A key no set lists, under the same key id as the published ES256 key.
  stranger = await makeSigningKey("ES256", "es-key-1");
});

// The library's own check, as the proxy hands it to the guard. Given the
// key, it makes no call; the network below would throw if it did.
const client = createServerClient(SUPABASE, PUBLISHABLE, { cookieOptions, cookies: { getAll: () => [], setAll: () => {} } });
const verified: string[] = [];
const verify: Verify = async (token, jwks) => {
  verified.push(token);
  const { data, error } = await client.auth.getClaims(token, { allowExpired: true, jwks });
  return error === null && data !== null;
};

const net = {
  keys: [] as JWK[],
  /** How the key set answers; by default with `keys`. */
  answer: null as null | ((init?: RequestInit) => Promise<Response> | Response),
  keyFetches: [] as Array<{ url: string; headers: Headers }>,
  other: [] as string[],
};

const fetcher: typeof fetch = async (input, init) => {
  const url = String(input);
  if (url !== KEY_SET) {
    net.other.push(url);
    throw new Error(`unexpected call to ${url}`);
  }
  net.keyFetches.push({ url, headers: new Headers(init?.headers) });
  return net.answer ? net.answer(init) : Response.json({ keys: net.keys });
};

beforeEach(() => {
  net.keys = [es.jwk, rs.jwk];
  net.answer = null;
  net.keyFetches = [];
  net.other = [];
  verified.length = 0;
  // Anything the library sent would land here.
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    net.other.push(String(input));
    throw new Error("unexpected call");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(net.other).toEqual([]);
});

const guard = () => new RefreshGuard({ url: SUPABASE, publishableKey: PUBLISHABLE, fetch: fetcher });

/** The cookies of a request holding `session`, in one cookie. */
const holding = (session: Record<string, unknown> | string) => ({
  get: (name: string) => (name === COOKIE ? { value: typeof session === "string" ? session : `base64-${part(session)}` } : undefined),
});
const from = (address?: string) => new Headers(address ? { "x-forwarded-for": address } : {});
const NOBODY = { get: () => undefined };

/** A session cookie whose token is `token`, running out at `expiresAt` (seconds). */
const cookieWith = (token: string, expiresAt: number, refresh = "made-up-refresh") => holding(storedSession(token, refresh, expiresAt));
/** Ten minutes ago: a refresh is due. */
const ranOut = (now: number) => seconds(now) - 600;
/** In an hour: nothing is due. */
const works = (now: number) => seconds(now) + 3600;

const real = (key: SigningKey, exp: number, sessionId = SESSION_ID) => signedToken(key, claimsFor(SUB, sessionId, exp));
const handMade = (header: Record<string, unknown>, exp: number, sessionId = SESSION_ID) => madeUpToken(header, claimsFor(SUB, sessionId, exp));

async function check(g: RefreshGuard, cookies: { get(name: string): { value: string } | undefined }, now: number, address?: string): Promise<GuardVerdict> {
  return g.check(cookies, from(address), verify, now);
}

describe("the numbers", () => {
  it("are the plan's, held in one place", () => {
    expect(GUARD_NUMBERS).toEqual({
      address: { size: 12, everyMs: 15_000 },
      session: { size: 12, everyMs: 300_000 },
      unverifiable: { size: 6, everyMs: 60_000 },
      keysKeptMs: 600_000,
      keysRetryMs: 60_000,
      refreshMarginMs: 90_000,
      remembered: 10_000,
    });
  });

  it("count a session as due as the library does: within 90 seconds of running out, and never at a time of 0", () => {
    expect(refreshDue({ expiresAt: seconds(START) + 91 }, START)).toBe(false);
    expect(refreshDue({ expiresAt: seconds(START) + 89 }, START)).toBe(true);
    expect(refreshDue({ expiresAt: seconds(START) - 1 }, START)).toBe(true);
    expect(refreshDue({ expiresAt: 0 }, START)).toBe(false);
  });
});

describe("the shape", () => {
  it("leaves a request with no session cookie to the library, which asks nothing, and fetches no key set", async () => {
    expect(await check(guard(), NOBODY, START)).toEqual({ kind: "no_session" });
    expect(net.keyFetches).toEqual([]);
  });

  it.each([
    ["garbage", "garbage"],
    ["base64 garbage", "base64-garbage"],
    ["an empty object", `base64-${part({})}`],
    ["a token in two parts", `base64-${part({ access_token: "a.b", refresh_token: "r", expires_at: 1 })}`],
    ["a session id that is not a UUID", `base64-${part({ access_token: madeUpToken({ alg: "ES256", kid: "es-key-1" }, { sub: SUB, session_id: "s-1", exp: 1 }), refresh_token: "r", expires_at: 1 })}`],
  ])("finds no session in %s, without fetching the key set", async (_name, value) => {
    expect(await check(guard(), holding(value), START)).toEqual({ kind: "not_a_session" });
    expect(net.keyFetches).toEqual([]);
  });
});

describe.each(["ES256", "RS256"] as const)("with published keys, for an %s token", (alg) => {
  const key = () => (alg === "ES256" ? es : rs);

  it("lets a good signature on a known key through to the library with the set, whatever its expiry", async () => {
    const g = guard();
    for (const exp of [ranOut(START), works(START)]) {
      expect(await check(g, cookieWith(await real(key(), exp), exp), START)).toEqual({ kind: "ask_library", jwks: { keys: [es.jwk, rs.jwk] } });
    }
    expect(verified).toHaveLength(2);
    expect(net.keyFetches).toHaveLength(1);
  });

  it("finds no session behind a made-up signature on the known key id, expired or not", async () => {
    const g = guard();
    for (const exp of [ranOut(START), works(START)]) {
      expect(await check(g, cookieWith(handMade({ alg, kid: key().kid }, exp), exp), START)).toEqual({ kind: "not_a_session" });
    }
  });

  it("finds no session behind an asymmetric token with no key id", async () => {
    expect(await check(guard(), cookieWith(handMade({ alg }, ranOut(START)), ranOut(START)), START)).toEqual({ kind: "not_a_session" });
    expect(verified).toEqual([]);
  });

  it("treats an unknown key id as unverifiable: one refresh, and the library never asked to check it", async () => {
    const g = guard();
    for (const exp of [ranOut(START), works(START)]) {
      const verdict = await check(g, cookieWith(handMade({ alg, kid: "no-such-key" }, exp), exp), START);
      expect(verdict).toMatchObject({ kind: "refresh", jwks: { keys: [es.jwk, rs.jwk] }, due: exp === ranOut(START) });
    }
    expect(verified).toEqual([]);
  });
});

describe("with published keys, the other tokens", () => {
  it("finds no session behind a signature made with a key the set doesn't hold, under the set's key id", async () => {
    const exp = ranOut(START);
    expect(await check(guard(), cookieWith(await real(stranger, exp), exp), START)).toEqual({ kind: "not_a_session" });
  });

  it("finds no session behind a token naming a key of another kind", async () => {
    const exp = ranOut(START);
    const data = `${part({ alg: "RS256", kid: es.kid, typ: "JWT" })}.${part(claimsFor(SUB, SESSION_ID, exp))}`;
    expect(await check(guard(), cookieWith(`${data}.${await rs.sign(data)}`, exp), START)).toEqual({ kind: "not_a_session" });
  });

  it.each([
    ["no algorithm", { kid: "es-key-1" }],
    ["the algorithm none", { alg: "none", kid: "es-key-1" }],
    ["an algorithm the service never uses", { alg: "PS256", kid: "es-key-1" }],
  ])("finds no session behind a token with %s", async (_name, header) => {
    expect(await check(guard(), cookieWith(handMade(header, ranOut(START)), ranOut(START)), START)).toEqual({ kind: "not_a_session" });
    expect(verified).toEqual([]);
  });

  it("treats an HS256 token as unverifiable, with a key id or without, and fetches nothing more for it", async () => {
    const g = guard();
    for (const header of [{ alg: "HS256" }, { alg: "HS256", kid: "es-key-1" }, { alg: "HS512", kid: "no-such-key" }]) {
      expect(await check(g, cookieWith(handMade(header, ranOut(START)), ranOut(START)), START)).toMatchObject({ kind: "refresh" });
    }
    expect(verified).toEqual([]);
    expect(net.keyFetches).toHaveLength(1);
  });

  it("names the refresh's access token, so the proxy can tell a renewal from a kept session", async () => {
    const token = handMade({ alg: "HS256" }, ranOut(START));
    expect(await check(guard(), cookieWith(token, ranOut(START)), START)).toMatchObject({ kind: "refresh", accessToken: token });
  });
});

describe("the key set", () => {
  it("is fetched from the project's fixed address with the publishable key, never from the request", async () => {
    const cookies = cookieWith(handMade({ alg: "ES256", kid: "no-such-key", jku: "https://evil.example/keys" }, ranOut(START)), ranOut(START));
    await guard().check(cookies, new Headers({ host: "evil.example", "x-forwarded-host": "evil.example" }), verify, START);
    expect(net.keyFetches.map(({ url }) => url)).toEqual([KEY_SET]);
    expect(net.keyFetches[0].headers.get("apikey")).toBe(PUBLISHABLE);
  });

  it("is kept 10 minutes, then fetched again", async () => {
    const g = guard();
    const exp = works(START);
    const token = await real(es, exp);
    for (const at of [0, 1, MINUTE, 9 * MINUTE, 10 * MINUTE - 1]) await check(g, cookieWith(token, exp), START + at);
    expect(net.keyFetches).toHaveLength(1);
    await check(g, cookieWith(token, exp), START + 10 * MINUTE);
    expect(net.keyFetches).toHaveLength(2);
  });

  it("is fetched once for requests that come at the same moment", async () => {
    const g = guard();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    net.answer = async () => {
      await held;
      return Response.json({ keys: net.keys });
    };
    const exp = works(START);
    const token = await real(es, exp);
    const all = Promise.all(Array.from({ length: 10 }, () => check(g, cookieWith(token, exp), START)));
    release();
    expect((await all).map((verdict) => verdict.kind)).toEqual(Array(10).fill("ask_library"));
    expect(net.keyFetches).toHaveLength(1);
  });

  it("is fetched again for a key id it doesn't hold at most once a minute", async () => {
    const g = guard();
    const exp = ranOut(START);
    await check(g, cookieWith(await real(es, exp), exp), START);
    expect(net.keyFetches).toHaveLength(1);
    for (let i = 0; i < 50; i += 1) await check(g, cookieWith(handMade({ alg: "ES256", kid: `made-up-${i}` }, exp), exp), START + MINUTE + i);
    expect(net.keyFetches).toHaveLength(2);
    await check(g, cookieWith(handMade({ alg: "ES256", kid: "made-up-again" }, exp), exp), START + 2 * MINUTE - 1);
    expect(net.keyFetches).toHaveLength(2);
    await check(g, cookieWith(handMade({ alg: "ES256", kid: "made-up-again" }, exp), exp), START + 2 * MINUTE);
    expect(net.keyFetches).toHaveLength(3);
  });

  it("finds a key newer than its copy, by fetching again for its key id", async () => {
    const g = guard();
    const exp = ranOut(START);
    await check(g, cookieWith(await real(es, exp), exp), START);
    const newer = await makeSigningKey("ES256", "es-key-2");
    net.keys = [es.jwk, newer.jwk];
    expect(await check(g, cookieWith(await real(newer, exp), exp), START + MINUTE)).toEqual({ kind: "ask_library", jwks: { keys: [es.jwk, newer.jwk] } });
    expect(net.keyFetches).toHaveLength(2);
  });

  it("treats a token signed by a key taken out of the set as unverifiable, never as a wrong signature", async () => {
    const g = guard();
    net.keys = [rs.jwk];
    const exp = ranOut(START);
    expect(await check(g, cookieWith(await real(es, exp), exp), START)).toMatchObject({ kind: "refresh" });
  });

  it.each([
    ["an error status", () => new Response("{}", { status: 500 })],
    ["no answer", () => Promise.reject(new TypeError("fetch failed"))],
    ["an answer that is not JSON", () => new Response("<html>", { status: 200 })],
    ["JSON of another shape", () => Response.json({ keys: "none" })],
    ["a key without its kind", () => Response.json({ keys: [{ kid: "x" }] })],
    ["an answer bigger than any key set", () => new Response(JSON.stringify({ keys: [], padding: "x".repeat(70_000) }))],
  ])("keeps the set it holds after %s, and with none works as for legacy keys, trying again a minute later", async (_name, failure) => {
    const g = guard();
    const exp = ranOut(START);
    const token = await real(es, exp);
    expect(await check(g, cookieWith(token, exp), START)).toMatchObject({ kind: "ask_library", jwks: { keys: [es.jwk, rs.jwk] } });
    net.answer = failure;
    expect(await check(g, cookieWith(token, exp), START + 10 * MINUTE)).toMatchObject({ kind: "ask_library", jwks: { keys: [es.jwk, rs.jwk] } });
    expect(net.keyFetches).toHaveLength(2);

    const fresh = guard();
    net.keyFetches = [];
    expect(await check(fresh, cookieWith(token, exp), START)).toEqual({ kind: "ask_library", jwks: null });
    // The shape is still checked.
    expect(await check(fresh, holding("garbage"), START)).toEqual({ kind: "not_a_session" });
    expect(await check(fresh, cookieWith(token, exp), START + MINUTE - 1)).toEqual({ kind: "ask_library", jwks: null });
    expect(net.keyFetches).toHaveLength(1);
    net.answer = null;
    expect(await check(fresh, cookieWith(token, exp), START + MINUTE)).toMatchObject({ kind: "ask_library", jwks: { keys: [es.jwk, rs.jwk] } });
    expect(net.keyFetches).toHaveLength(2);
  });

  it("gives up on a key set that hasn't answered after the probe's 1.5 seconds, and works as for legacy keys", async () => {
    const late = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(late.signal);
    // A fetch that answers only when its signal gives up, as fetch does.
    net.answer = (init) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    const asked = check(guard(), cookieWith(await real(es, ranOut(START)), ranOut(START)), START);
    await vi.waitFor(() => expect(net.keyFetches).toHaveLength(1));
    expect(timeout).toHaveBeenCalledWith(1500);
    late.abort(new DOMException("timed out", "TimeoutError"));
    expect(await asked).toEqual({ kind: "ask_library", jwks: null });
    timeout.mockRestore();
  });

  it("drops keys without a key id, which no token can name", async () => {
    net.keys = [{ ...es.jwk, kid: undefined } as JWK, rs.jwk];
    expect(await check(guard(), cookieWith(await real(rs, works(START)), works(START)), START)).toEqual({ kind: "ask_library", jwks: { keys: [rs.jwk] } });
  });
});

describe("legacy keys: an empty key set", () => {
  beforeEach(() => {
    net.keys = [];
  });

  it("leaves every token of the right shape to the library, as today", async () => {
    const g = guard();
    for (const header of [{ alg: "HS256" }, { alg: "ES256", kid: "no-such-key" }, { alg: "none" }]) {
      expect(await check(g, cookieWith(handMade(header, ranOut(START)), ranOut(START)), START)).toEqual({ kind: "ask_library", jwks: null });
    }
    expect(verified).toEqual([]);
  });

  it("has no shared allowance for unverifiable tokens, or everyone would share it", async () => {
    const g = guard();
    const verdicts = [];
    for (let i = 0; i < 100; i += 1) verdicts.push(await check(g, cookieWith(handMade({ alg: "HS256" }, ranOut(START)), ranOut(START)), START));
    expect(verdicts.every((verdict) => verdict.kind === "ask_library")).toBe(true);
  });

  it("still holds a refresh to the address's budget: 12 at once, then one every 15 seconds", async () => {
    const g = guard();
    const due = cookieWith(handMade({ alg: "HS256" }, ranOut(START)), ranOut(START));
    const kinds = [];
    for (let i = 0; i < 13; i += 1) kinds.push((await check(g, due, START, "203.0.113.7")).kind);
    expect(kinds).toEqual([...Array(12).fill("ask_library"), "over_budget"]);
    expect((await check(g, due, START + 14_999, "203.0.113.7")).kind).toBe("over_budget");
    expect((await check(g, due, START + 15_000, "203.0.113.7")).kind).toBe("ask_library");
    expect((await check(g, due, START + 15_000, "203.0.113.7")).kind).toBe("over_budget");
    // Another address keeps its own.
    expect((await check(g, due, START + 15_000, "198.51.100.1")).kind).toBe("ask_library");
  });

  it("has no per-session budget, which only a checked signature could key", async () => {
    const g = guard();
    const kinds = [];
    for (let i = 0; i < 30; i += 1) kinds.push((await check(g, cookieWith(handMade({ alg: "HS256" }, ranOut(START)), ranOut(START)), START, `203.0.113.${i}`)).kind);
    expect(new Set(kinds)).toEqual(new Set(["ask_library"]));
  });
});

describe("the budgets, with published keys", () => {
  it("count only a request that would refresh: a session whose token works spends nothing", async () => {
    const g = guard();
    const live = cookieWith(await real(es, works(START)), works(START));
    for (let i = 0; i < 100; i += 1) expect((await check(g, live, START, "203.0.113.7")).kind).toBe("ask_library");
    const due = cookieWith(await real(es, ranOut(START)), ranOut(START));
    expect((await check(g, due, START, "203.0.113.7")).kind).toBe("ask_library");
  });

  it("give each address 12 refreshes at once, then 4 a minute, and leave other addresses alone", async () => {
    const g = guard();
    const kinds: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const sessionId = `22222222-2222-4222-8222-${String(i).padStart(12, "0")}`;
      kinds.push((await check(g, cookieWith(await real(es, ranOut(START), sessionId), ranOut(START)), START, "203.0.113.7")).kind);
    }
    expect(kinds).toEqual([...Array(12).fill("ask_library"), ...Array(8).fill("over_budget")]);
    const next = cookieWith(await real(es, ranOut(START), "22222222-2222-4222-8222-999999999999"), ranOut(START));
    let allowed = 0;
    for (let at = 1_000; at <= MINUTE; at += 1_000) if ((await check(g, next, START + at, "203.0.113.7")).kind === "ask_library") allowed += 1;
    expect(allowed).toBe(4);
    expect((await check(g, next, START, "198.51.100.1")).kind).toBe("ask_library");
  });

  it("group an IPv6 address by its /64", async () => {
    const g = guard();
    const due = (i: number) => real(es, ranOut(START), `22222222-2222-4222-8222-${String(i).padStart(12, "0")}`);
    const kinds: string[] = [];
    for (let i = 1; i <= 13; i += 1) kinds.push((await check(g, cookieWith(await due(i), ranOut(START)), START, `2001:db8:1:2::${i.toString(16)}`)).kind);
    expect(kinds).toEqual([...Array(12).fill("ask_library"), "over_budget"]);
    expect((await check(g, cookieWith(await due(14), ranOut(START)), START, "2001:db8:1:3::1")).kind).toBe("ask_library");
  });

  it("give a verified session 12 refreshes at once, then one every 5 minutes, from any address, and leave other sessions alone", async () => {
    const g = guard();
    const due = cookieWith(await real(es, ranOut(START)), ranOut(START), "one");
    const kinds: string[] = [];
    for (let i = 0; i < 13; i += 1) kinds.push((await check(g, due, START, `203.0.113.${i}`)).kind);
    expect(kinds).toEqual([...Array(12).fill("ask_library"), "over_budget"]);
    expect((await check(g, due, START + 5 * MINUTE - 1, "198.51.100.1")).kind).toBe("over_budget");
    expect((await check(g, due, START + 5 * MINUTE, "198.51.100.1")).kind).toBe("ask_library");
    expect((await check(g, due, START + 5 * MINUTE, "198.51.100.2")).kind).toBe("over_budget");
    const other = cookieWith(await real(es, ranOut(START), OTHER_SESSION_ID), ranOut(START));
    expect((await check(g, other, START + 5 * MINUTE, "198.51.100.3")).kind).toBe("ask_library");
  });

  it("give unverifiable tokens one allowance: 6 at once, then one a minute, whatever expiry they claim and whatever their address", async () => {
    const g = guard();
    const kinds: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const exp = i % 2 === 0 ? ranOut(START) : works(START);
      kinds.push((await check(g, cookieWith(handMade({ alg: "HS256" }, exp, `22222222-2222-4222-8222-${String(i).padStart(12, "0")}`), exp), START, `203.0.113.${i}`)).kind);
    }
    expect(kinds).toEqual([...Array(6).fill("refresh"), ...Array(4).fill("over_budget")]);
    const next = cookieWith(handMade({ alg: "ES256", kid: "no-such-key" }, works(START)), works(START));
    expect((await check(g, next, START + MINUTE - 1, "198.51.100.1")).kind).toBe("over_budget");
    expect((await check(g, next, START + MINUTE, "198.51.100.1")).kind).toBe("refresh");
    expect((await check(g, next, START + MINUTE, "198.51.100.2")).kind).toBe("over_budget");
    // A verified session is not held to it.
    expect((await check(g, cookieWith(await real(es, ranOut(START)), ranOut(START)), START + MINUTE, "198.51.100.3")).kind).toBe("ask_library");
  });

  it("count an unverifiable token's refresh against its address too, and take nothing when either is spent", async () => {
    const g = guard();
    const exp = ranOut(START);
    // The address spends its 12 on verified sessions.
    for (let i = 0; i < 12; i += 1) await check(g, cookieWith(await real(es, exp, `22222222-2222-4222-8222-${String(i).padStart(12, "0")}`), exp), START, "203.0.113.7");
    const unverifiable = cookieWith(handMade({ alg: "HS256" }, exp), exp);
    expect((await check(g, unverifiable, START, "203.0.113.7")).kind).toBe("over_budget");
    // Nothing was taken from the shared allowance: six from elsewhere still go.
    const kinds: string[] = [];
    for (let i = 0; i < 6; i += 1) kinds.push((await check(g, unverifiable, START, `198.51.100.${i}`)).kind);
    expect(kinds).toEqual(Array(6).fill("refresh"));
  });

  it("forget the address used longest ago once 10,000 are remembered, which only gives it a full budget again", async () => {
    net.keys = [];
    const g = guard();
    const due = cookieWith(handMade({ alg: "HS256" }, ranOut(START)), ranOut(START));
    const spend = async (address: string, at: number) => (await check(g, due, at, address)).kind;
    for (let i = 0; i < 12; i += 1) await spend("10.0.0.1", START);
    expect(await spend("10.0.0.1", START)).toBe("over_budget");
    for (let i = 0; i < 12; i += 1) await spend("10.0.0.2", START);
    // 10,000 remembered: the two above and 9,998 more.
    for (let i = 0; i < GUARD_NUMBERS.remembered - 2; i += 1) await spend(`10.1.${i >> 8}.${i & 255}`, START);
    // 10.0.0.1 is used again once it has one back, so 10.0.0.2 is now the one used longest ago.
    expect(await spend("10.0.0.1", START + 15_000)).toBe("ask_library");
    await spend("10.2.0.0", START + 15_000);
    expect(await spend("10.0.0.1", START + 15_000)).toBe("over_budget");
    expect(await spend("10.0.0.2", START + 15_000)).toBe("ask_library");
    expect(await spend("10.0.0.2", START + 15_000)).toBe("ask_library");
  });
});

describe("an over-budget verdict", () => {
  it("says whether the token was checked: verified, or only a shape to check with legacy keys, but not an unverifiable one", async () => {
    const g = guard();
    const exp = ranOut(START);
    const verifiedDue = cookieWith(await real(es, exp), exp);
    for (let i = 0; i < 12; i += 1) await check(g, verifiedDue, START, `203.0.113.${i}`);
    expect(await check(g, verifiedDue, START, "203.0.113.99")).toEqual({ kind: "over_budget", checked: true });
    for (let i = 0; i < 6; i += 1) await check(g, cookieWith(handMade({ alg: "HS256" }, exp), exp), START, `198.51.100.${i}`);
    expect(await check(g, cookieWith(handMade({ alg: "HS256" }, exp), exp), START, "198.51.100.99")).toEqual({ kind: "over_budget", checked: false });
    expect(await check(g, cookieWith(handMade({ alg: "ES256", kid: "no-such-key" }, works(START)), works(START)), START, "198.51.100.98")).toEqual({ kind: "over_budget", checked: false });

    net.keys = [];
    const legacy = guard();
    for (let i = 0; i < 12; i += 1) await check(legacy, cookieWith(handMade({ alg: "HS256" }, exp), exp), START, "192.0.2.1");
    expect(await check(legacy, cookieWith(handMade({ alg: "HS256" }, exp), exp), START, "192.0.2.1")).toEqual({ kind: "over_budget", checked: true });
  });
});

describe("the signing record", () => {
  /** A token as the service issues one, issued at `iat` (seconds). */
  const issued = (header: Record<string, unknown>, iat: number) => madeUpToken(header, { ...claimsFor(SUB, SESSION_ID, iat + 3600), iat });
  const verifiedAt = (iat: number) => signedToken(es, { ...claimsFor(SUB, SESSION_ID, iat + 3600), iat });
  const hsCookie = (exp: number) => cookieWith(handMade({ alg: "HS256" }, exp), exp);

  it("starts empty on each new guard, which treats an HS256 token as unverifiable", async () => {
    const learned = guard();
    learned.learn(issued({ alg: "HS256", typ: "JWT" }, seconds(START)));
    expect(learned.signingRecord()).toEqual({ kind: "shared_secret", iat: seconds(START) });
    const g = guard();
    expect(g.signingRecord()).toBeNull();
    expect(await check(g, hsCookie(works(START)), START)).toMatchObject({ kind: "refresh" });
  });

  it("is set by a token verified with a known public key, at that token's issue time", async () => {
    const g = guard();
    const iat = seconds(START) - 100;
    const token = await verifiedAt(iat);
    expect(await check(g, cookieWith(token, iat + 3600), START)).toMatchObject({ kind: "ask_library" });
    expect(g.signingRecord()).toEqual({ kind: "asymmetric", iat });
  });

  it("is set by a renewal's token, and then an HS256 token is checked as with legacy keys: by the address's budget alone", async () => {
    const g = guard();
    g.learn(issued({ alg: "HS256", typ: "JWT" }, seconds(START)));
    expect(g.signingRecord()).toEqual({ kind: "shared_secret", iat: seconds(START) });
    expect(await check(g, hsCookie(works(START)), START)).toEqual({ kind: "ask_library", jwks: null });
    // No shared allowance: 12 due ones from one address, then its budget is spent.
    const kinds: string[] = [];
    for (let i = 0; i < 13; i += 1) kinds.push((await check(g, hsCookie(ranOut(START)), START, "203.0.113.7")).kind);
    expect(kinds).toEqual([...Array(12).fill("ask_library"), "over_budget"]);
    expect(await check(g, hsCookie(ranOut(START)), START, "198.51.100.1")).toEqual({ kind: "ask_library", jwks: null });
    // An asymmetric token is checked with the keys as before.
    expect(await check(g, cookieWith(await real(es, works(START)), works(START)), START)).toEqual({ kind: "ask_library", jwks: { keys: [es.jwk, rs.jwk] } });
  });

  it("is never set by a cookie: made-up signatures, unknown key ids and HS256 tokens leave it empty", async () => {
    const g = guard();
    for (let i = 0; i < 1000; i += 1) {
      const header = [{ alg: "HS256" }, { alg: "ES256", kid: es.kid }, { alg: "ES256", kid: `made-up-${i}` }, { alg: "RS256", kid: rs.kid }][i % 4];
      await check(g, cookieWith(handMade(header, ranOut(START)), ranOut(START)), START + i, `203.0.113.${i % 200}`);
    }
    expect(g.signingRecord()).toBeNull();
    expect(await check(g, hsCookie(works(START)), START + 1000 * MINUTE, "198.51.100.1")).toMatchObject({ kind: "refresh" });
  });

  it("follows a project going back to its legacy secret, by the newer issue time alone", async () => {
    const g = guard();
    const t = seconds(START);
    await check(g, cookieWith(await verifiedAt(t - 200), t + 3400), START);
    expect(g.signingRecord()).toEqual({ kind: "asymmetric", iat: t - 200 });
    expect(await check(g, hsCookie(works(START)), START)).toMatchObject({ kind: "refresh" });

    // A renewal after the switch back: shared secret, newer than the record.
    g.learn(issued({ alg: "HS256", typ: "JWT" }, t - 100));
    expect(g.signingRecord()).toEqual({ kind: "shared_secret", iat: t - 100 });
    expect(await check(g, hsCookie(works(START)), START)).toEqual({ kind: "ask_library", jwks: null });

    // An older verified ES256 token, replayed or not yet renewed, doesn't move it back.
    await check(g, cookieWith(await verifiedAt(t - 150), t + 3450), START);
    g.learn(issued({ alg: "ES256", kid: es.kid }, t - 100));
    expect(g.signingRecord()).toEqual({ kind: "shared_secret", iat: t - 100 });
    expect(await check(g, hsCookie(works(START)), START)).toEqual({ kind: "ask_library", jwks: null });

    // A newer one does: the project has rotated to its key again.
    await check(g, cookieWith(await verifiedAt(t - 50), t + 3550), START);
    expect(g.signingRecord()).toEqual({ kind: "asymmetric", iat: t - 50 });
    expect(await check(g, hsCookie(works(START)), START)).toMatchObject({ kind: "refresh" });
    g.learn(issued({ alg: "HS256", typ: "JWT" }, t));
    expect(g.signingRecord()).toEqual({ kind: "shared_secret", iat: t });
  });

  it.each([
    ["a token that can't be read", "garbage"],
    ["a token without an issue time", madeUpToken({ alg: "HS256" }, { sub: SUB, session_id: SESSION_ID, exp: 10 })],
    ["an issue time that is not a number", madeUpToken({ alg: "HS256" }, { sub: SUB, iat: "10" })],
    ["no algorithm", madeUpToken({}, { iat: 10 })],
    ["the algorithm none", madeUpToken({ alg: "none" }, { iat: 10 })],
    ["an algorithm the service never uses", madeUpToken({ alg: "PS256" }, { iat: 10 })],
  ])("learns nothing from a renewal's token with %s", (_name, token) => {
    const g = guard();
    g.learn(token);
    expect(g.signingRecord()).toBeNull();
  });

  it("keeps the record for a token issued in the same second", () => {
    const g = guard();
    g.learn(issued({ alg: "ES256", kid: es.kid }, 100));
    g.learn(issued({ alg: "HS256" }, 100));
    expect(g.signingRecord()).toEqual({ kind: "asymmetric", iat: 100 });
  });

  it("is a copy: changing what it gives changes nothing", () => {
    const g = guard();
    g.learn(issued({ alg: "HS256" }, 100));
    const record = g.signingRecord();
    if (record) record.kind = "asymmetric";
    expect(g.signingRecord()).toEqual({ kind: "shared_secret", iat: 100 });
  });
});

describe("cross-account", () => {
  it("lets a hand-made cookie naming another account's sub and session spend nothing of that session's budget", async () => {
    const g = guard();
    // Someone else's session, as its own browser holds it.
    const theirs = cookieWith(await real(es, ranOut(START)), ranOut(START), "theirs");
    // Hand-made cookies naming the same account and session, with a made-up signature on the real key id.
    for (let i = 0; i < 50; i += 1) {
      expect((await check(g, cookieWith(handMade({ alg: "ES256", kid: es.kid }, ranOut(START)), ranOut(START)), START, `203.0.113.${i}`)).kind).toBe("not_a_session");
    }
    // Their own refresh still has its whole budget.
    const kinds: string[] = [];
    for (let i = 0; i < 12; i += 1) kinds.push((await check(g, theirs, START, "198.51.100.1")).kind);
    expect(kinds).toEqual(Array(12).fill("ask_library"));
  });
});
