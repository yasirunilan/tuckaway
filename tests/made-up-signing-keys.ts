import type { JWK } from "@supabase/supabase-js";

// Signing keys made up in a test, and tokens of the sign-in service's shape
// signed with them, for the refresh guard's tests (USE-225). The keys live
// only in the test's memory. ES256 is the hosted project's kind (one EC P-256
// key); RS256 is the other kind the service can publish.

export type SigningAlgorithm = "ES256" | "RS256";

export type SigningKey = {
  alg: SigningAlgorithm;
  kid: string;
  /** The public half, as the service's key set lists it. */
  jwk: JWK;
  /** A token's signature over `header.payload`, as base64url. */
  sign(data: string): Promise<string>;
};

const PARAMETERS = {
  ES256: { generate: { name: "ECDSA", namedCurve: "P-256" }, sign: { name: "ECDSA", hash: "SHA-256" } },
  RS256: {
    generate: { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    sign: { name: "RSASSA-PKCS1-v1_5" },
  },
} as const;

export async function makeSigningKey(alg: SigningAlgorithm, kid: string): Promise<SigningKey> {
  const pair = (await crypto.subtle.generateKey(PARAMETERS[alg].generate, true, ["sign", "verify"])) as CryptoKeyPair;
  const exported = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const jwk = { kty: exported.kty ?? "", ...exported, kid, alg, use: "sig", key_ops: ["verify"] } as JWK;
  return {
    alg,
    kid,
    jwk,
    sign: async (data) => Buffer.from(await crypto.subtle.sign(PARAMETERS[alg].sign, pair.privateKey, new TextEncoder().encode(data))).toString("base64url"),
  };
}

/** JSON as base64url, as a token's parts are written. */
export const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** The claims the service puts in an access token, for one session. */
export function claimsFor(sub: string, sessionId: string, exp: number): Record<string, unknown> {
  return { sub, session_id: sessionId, exp, iat: exp - 3600, aud: "authenticated", role: "authenticated", aal: "aal1", is_anonymous: false };
}

/** A token signed with `key`, as the service signs one. */
export async function signedToken(key: SigningKey, claims: Record<string, unknown>): Promise<string> {
  const data = `${part({ alg: key.alg, kid: key.kid, typ: "JWT" })}.${part(claims)}`;
  return `${data}.${await key.sign(data)}`;
}

/** A token with any header and a signature nobody made. */
export function madeUpToken(header: Record<string, unknown>, claims: Record<string, unknown>, signature = part("made-up signature")): string {
  return `${part(header)}.${part(claims)}.${signature}`;
}

/** The session as @supabase/ssr stores it. */
export function storedSession(accessToken: string, refreshToken: string, expiresAt: number, user: unknown = null): Record<string, unknown> {
  return { access_token: accessToken, token_type: "bearer", expires_in: 3600, expires_at: expiresAt, refresh_token: refreshToken, user };
}

/** The session cookie line for a stored session, in one cookie, as @supabase/ssr writes a short one. */
export function sessionCookieLine(name: string, session: Record<string, unknown>): string {
  return `${name}=base64-${part(session)}`;
}
