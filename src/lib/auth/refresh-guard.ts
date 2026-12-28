import type { JWK } from "@supabase/supabase-js";
import { z } from "zod";

import { clientAddress } from "./client-address";
import { type CookieReader, decodeToken, type FullSession, readFullSession } from "./session-cookie";
import { PROBE_TIMEOUT_MS } from "./session-ended";

// The refresh guard (USE-225, threat 253's second measure; the plan's pull
// request 2). Before the auth library is asked anything, the proxy reads the
// stored session itself and lets a call to the sign-in service through only
// for a session that can be real and that is within its budgets. A visitor
// with no account could otherwise send hand-made cookies holding an expired
// session, and each request would spend one of the sign-in service's refreshes,
// which every account shares (150 in 5 minutes, at most 30 at once).
//
// 1. Shape. A cookie that is not of the shape the service writes is not a
//    session (`readFullSession`).
// 2. Signature, when the project publishes public keys, as the hosted one
//    does (one EC P-256 key, ES256). The guard keeps the project's key set
//    from its fixed address, never one taken from the request.
//    - verified: the key is known and the signature good, whatever the
//      expiry. The library then runs as today, and checks the token with the
//      guard's keys, with no call.
//    - invalid: the key is known and the signature wrong, or an asymmetric
//      token with no key id, or an algorithm the service never uses. The
//      service never issues such a token: not a session.
//    - unverifiable: an `HS*` token, or an asymmetric one whose key id is not
//      in the set after the guard's own fetch. It can be a real session (a key
//      revoked after use, a token from before a key change, a key newer than
//      the guard's copy) or a hand-made cookie, and the guard can't tell
//      which. So the library is never asked to check it, which would cost a
//      key-set fetch and a `/user` call, and the guard never signs it out on
//      its own: it asks for one refresh, within a small allowance that such
//      tokens share. The service's answer says what it was.
// 3. Budgets, which count only a request that would refresh: per client
//    address, per session for a verified token, and the shared allowance for
//    unverifiable tokens. A refresh over any of them is not sent, and the
//    request is busy, with USE-162's answers.
//
// With an empty key set (legacy HS256 keys, another deployment) or none held
// (every fetch failed), only the shape and the address's budget apply, and
// the library checks the token as today. The shared allowance never applies
// then, or every session would share it.
//
// A project can publish a key and still sign with its legacy secret: after
// "Migrate JWT secret" the new key waits as a standby key, and the project
// can stay there, or go back to the secret after a rotation. So the guard
// keeps a signing record, learned from the service alone: the kind of key
// and the issue time of the newest token it knows the service issued, from a
// refresh the service answered (`learn`) and from a token verified with a
// known public key. The newer issue time wins. While the newest says shared
// secret, an `HS*` token is checked as with legacy keys; with no record, or
// one that says asymmetric, it is unverifiable. A made-up cookie can't move
// it: a shared-secret record needs a renewal, which needs a real refresh
// token, and an asymmetric one needs a real signature.
//
// All state is this instance's, in memory: Next.js says the proxy must not
// rely on shared modules or globals. Losing it only loosens the budgets; no
// answer depends on it being kept.

/** The guard's numbers, in one place (the plan, "Why these numbers"). */
export const GUARD_NUMBERS = Object.freeze({
  /**
   * Per client address: 12 at once, then one every 15 seconds (4 a minute).
   * A stale tab can send about 10 requests at once (USE-123), so 12 covers one
   * device; one address on one instance stays under the service's refill of 30
   * a minute unless it reaches 8 instances.
   */
  address: Object.freeze({ size: 12, everyMs: 15_000 }),
  /** Per session, for a verified token only: 12 at once, then one every 5 minutes. A device refreshes about once an hour. */
  session: Object.freeze({ size: 12, everyMs: 300_000 }),
  /** Unverifiable tokens, one allowance per instance: 6 at once, then one a minute. */
  unverifiable: Object.freeze({ size: 6, everyMs: 60_000 }),
  /** The key set is kept 10 minutes, as the library keeps its own. */
  keysKeptMs: 600_000,
  /** It is fetched at most once a minute otherwise: for a key id it doesn't hold, or after a fetch that failed. */
  keysRetryMs: 60_000,
  /** The library refreshes a session whose token runs out within 90 seconds (auth-js `EXPIRY_MARGIN_MS`). */
  refreshMarginMs: 90_000,
  /** At most this many addresses, and as many sessions, are remembered; forgetting one only gives it a full budget again. */
  remembered: 10_000,
});

/** How the sign-in service signs now, as this instance has learned it from the service. */
export type SigningRecord = { kind: "asymmetric" | "shared_secret"; iat: number };

/** The algorithms the auth library can check a token's signature with. */
const ASYMMETRIC = new Set(["RS256", "ES256", "ES384", "ES512"]);

/** What the proxy does with a request's session cookie. */
export type GuardVerdict =
  /** No session cookie the library would read: it asks nothing. */
  | { kind: "no_session" }
  /** Not a session: the visitor is signed out, the library is asked nothing, and the cookies are cleared. */
  | { kind: "not_a_session" }
  /**
   * A refresh would be over a budget: busy, with nothing sent. `checked`:
   * the token was verified, or with legacy keys only its shape was there to
   * check; false for an unverifiable one.
   */
  | { kind: "over_budget"; checked: boolean }
  /** The library runs as today, with the guard's keys when it holds a set. */
  | { kind: "ask_library"; jwks: { keys: JWK[] } | null }
  /** An unverifiable token within its budgets: one refresh, then the library as today on the new session. */
  | { kind: "refresh"; jwks: { keys: JWK[] }; due: boolean; accessToken: string };

/**
 * Whether the library would refresh this session now: its token runs out
 * within 90 seconds, or has. As the library reads it, a time of 0 is none.
 */
export function refreshDue(session: Pick<FullSession, "expiresAt">, now: number): boolean {
  return session.expiresAt !== 0 && session.expiresAt * 1000 - now < GUARD_NUMBERS.refreshMarginMs;
}

/**
 * Checks a token's signature with keys from the set, as the library's own
 * `getClaims(token, { allowExpired: true, jwks })` does, which then makes no
 * call. True only for a good signature.
 */
export type Verify = (token: string, jwks: { keys: JWK[] }) => Promise<boolean>;

/** Tokens that refill at one every `everyMs`, up to `size`, kept for at most `remembered` keys. */
class Budget {
  private readonly levels = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly size: number,
    private readonly everyMs: number,
    private readonly remembered: number,
  ) {}

  private level(key: string, now: number): number {
    const kept = this.levels.get(key);
    if (!kept) return this.size;
    return Math.min(this.size, kept.tokens + Math.max(0, now - kept.at) / this.everyMs);
  }

  has(key: string, now: number): boolean {
    return this.level(key, now) >= 1;
  }

  take(key: string, now: number): void {
    const tokens = this.level(key, now) - 1;
    // Kept in the order last used, so the one forgotten first is the one used longest ago.
    this.levels.delete(key);
    this.levels.set(key, { tokens, at: now });
    while (this.levels.size > this.remembered) {
      const oldest = this.levels.keys().next().value;
      if (oldest === undefined) break;
      this.levels.delete(oldest);
    }
  }
}

// The key set's answer: anything else is a failed fetch. Only keys with a key
// id can match a token, and a set this project's service sends is small.
const keySetAnswer = z.object({
  keys: z
    .array(z.looseObject({ kty: z.string().min(1), kid: z.string().min(1).max(256).optional() }))
    .max(100),
});
/** Bigger than any key set the service sends. */
const LARGEST_KEY_SET = 64 * 1024;

export type GuardOptions = {
  /** The project's address, NEXT_PUBLIC_SUPABASE_URL: the key set is fetched from it alone. */
  url: string;
  /** Sent as the library's own calls send it. */
  publishableKey: string;
  /** The fetch for the key set; the global one, looked up at each call. */
  fetch?: typeof fetch;
};

export class RefreshGuard {
  private readonly keySetUrl: string;
  private readonly publishableKey: string;
  private readonly fetcher: typeof fetch;
  /** The last set fetched: null until one is, and kept when a later fetch fails. */
  private keys: JWK[] | null = null;
  private keysAt = Number.NEGATIVE_INFINITY;
  private triedAt = Number.NEGATIVE_INFINITY;
  private fetching: Promise<void> | null = null;
  private readonly addresses = new Budget(GUARD_NUMBERS.address.size, GUARD_NUMBERS.address.everyMs, GUARD_NUMBERS.remembered);
  private readonly sessions = new Budget(GUARD_NUMBERS.session.size, GUARD_NUMBERS.session.everyMs, GUARD_NUMBERS.remembered);
  private readonly unverifiable = new Budget(GUARD_NUMBERS.unverifiable.size, GUARD_NUMBERS.unverifiable.everyMs, 1);
  /** Empty on each new instance. */
  private record: SigningRecord | null = null;

  constructor(options: GuardOptions) {
    this.keySetUrl = `${options.url.replace(/\/+$/, "")}/auth/v1/.well-known/jwks.json`;
    this.publishableKey = options.publishableKey;
    this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
  }

  /**
   * The key set held after a fetch, if one is due: none is held, the one held
   * is 10 minutes old, or it lacks `kid`. Fetches are at most one a minute,
   * and requests at the same moment share one.
   */
  private async keySet(now: number, kid: string | null): Promise<JWK[] | null> {
    const fresh = this.keys !== null && now - this.keysAt < GUARD_NUMBERS.keysKeptMs;
    const lacks = kid !== null && this.keys !== null && !this.keys.some((key) => key.kid === kid);
    if ((fresh && !lacks) || now - this.triedAt < GUARD_NUMBERS.keysRetryMs) {
      if (this.fetching) await this.fetching;
      return this.keys;
    }
    this.triedAt = now;
    this.fetching ??= this.fetchKeys(now).finally(() => {
      this.fetching = null;
    });
    await this.fetching;
    return this.keys;
  }

  private async fetchKeys(now: number): Promise<void> {
    try {
      const response = await this.fetcher(this.keySetUrl, { headers: { apikey: this.publishableKey }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      if (!response.ok) return;
      const text = await response.text();
      if (text.length > LARGEST_KEY_SET) return;
      const parsed = keySetAnswer.safeParse(JSON.parse(text));
      if (!parsed.success) return;
      this.keys = parsed.data.keys.filter((key) => key.kid !== undefined) as JWK[];
      this.keysAt = now;
    } catch {
      // The set held stays; with none, the guard works as for legacy keys.
    }
  }

  /** The signing record, as a copy. */
  signingRecord(): SigningRecord | null {
    return this.record === null ? null : { ...this.record };
  }

  private note(kind: SigningRecord["kind"], iat: number | null): void {
    if (iat === null || !Number.isFinite(iat)) return;
    if (this.record === null || iat > this.record.iat) this.record = { kind, iat };
  }

  /**
   * Learns how the service signs from the access token of a refresh it
   * answered with a new session. The proxy calls this for that token alone,
   * never for one a cookie holds.
   */
  learn(accessToken: string): void {
    const token = decodeToken(accessToken);
    if (token === null) return;
    const { alg } = token.header;
    const { iat } = token.payload;
    if (typeof alg !== "string" || typeof iat !== "number") return;
    if (alg.startsWith("HS")) this.note("shared_secret", iat);
    else if (ASYMMETRIC.has(alg)) this.note("asymmetric", iat);
  }

  /** Takes one from each budget named, or none when any is empty. A null key has no budget. */
  private take(now: number, wanted: Array<[Budget, string | null]>): boolean {
    const named = wanted.filter((entry): entry is [Budget, string] => entry[1] !== null);
    if (!named.every(([budget, key]) => budget.has(key, now))) return false;
    for (const [budget, key] of named) budget.take(key, now);
    return true;
  }

  /** `as_legacy`: checked as with legacy keys, by its shape alone. */
  private async signature(session: FullSession, now: number, verify: Verify): Promise<{ result: "verified" | "invalid" | "unverifiable" | "as_legacy"; keys: JWK[] }> {
    const { alg, kid } = session.header;
    const asymmetric = alg !== null && ASYMMETRIC.has(alg);
    const keys = await this.keySet(now, asymmetric ? kid : null);
    if (keys === null || keys.length === 0) return { result: "as_legacy", keys: [] };
    if (alg === null) return { result: "invalid", keys };
    if (alg.startsWith("HS")) return { result: this.record?.kind === "shared_secret" ? "as_legacy" : "unverifiable", keys };
    if (!asymmetric || kid === null) return { result: "invalid", keys };
    if (!keys.some((key) => key.kid === kid)) return { result: "unverifiable", keys };
    let good: boolean;
    try {
      good = await verify(session.accessToken, { keys });
    } catch {
      // A key that doesn't fit the token's algorithm, for one.
      good = false;
    }
    if (!good) return { result: "invalid", keys };
    this.note("asymmetric", session.claims.iat);
    return { result: "verified", keys };
  }

  /** What the proxy does with this request's session cookie. */
  async check(cookies: CookieReader, headers: Pick<Headers, "get">, verify: Verify, now: number = Date.now()): Promise<GuardVerdict> {
    const session = await readFullSession(cookies);
    if (session === "none") return { kind: "no_session" };
    if (session === "malformed") return { kind: "not_a_session" };
    const address = clientAddress(headers);
    const due = refreshDue(session, now);
    const { result, keys } = await this.signature(session, now, verify);
    if (result === "invalid") return { kind: "not_a_session" };
    if (result === "as_legacy") {
      if (due && !this.take(now, [[this.addresses, address]])) return { kind: "over_budget", checked: true };
      return { kind: "ask_library", jwks: null };
    }
    if (result === "verified") {
      if (due && !this.take(now, [[this.addresses, address], [this.sessions, session.claims.sessionId]])) return { kind: "over_budget", checked: true };
      return { kind: "ask_library", jwks: { keys } };
    }
    // Asked whatever expiry the cookie claims: only a refresh can turn it into a verified session.
    if (!this.take(now, [[this.addresses, address], [this.unverifiable, "all"]])) return { kind: "over_budget", checked: false };
    return { kind: "refresh", jwks: { keys }, due, accessToken: session.accessToken };
  }
}

let shared: { url: string; publishableKey: string; guard: RefreshGuard } | null = null;

/** This instance's guard for the project, made on first use. */
export function refreshGuardFor(url: string, publishableKey: string): RefreshGuard {
  if (shared === null || shared.url !== url || shared.publishableKey !== publishableKey) {
    shared = { url, publishableKey, guard: new RefreshGuard({ url, publishableKey }) };
  }
  return shared.guard;
}
