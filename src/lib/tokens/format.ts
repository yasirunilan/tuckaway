import { createHash, randomBytes } from "node:crypto";

// A capture token is `tka_` followed by 32 random bytes in base64url: 47
// characters, 256 random bits. The prefix lets secret scanners and log filters
// recognise one. Only its SHA-256 is ever stored or sent to the database.

export const TOKEN_PREFIX = "tka_";
const TOKEN_SHAPE = /^tka_[A-Za-z0-9_-]{43}$/;
// The header names the Bearer scheme: the word, in any case, and then the end
// of the header or a character that cannot be part of a scheme name. So
// `Bearer`, `bearer x` and `Bearer,x` do; `Bearerx` and `Basic x` do not.
const BEARER_SCHEME = /^bearer(?![A-Za-z0-9!#$%&'*+.^_`|~-])/i;

/** A new token. The caller shows it once and keeps no copy. */
export function generateToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

/** True for a string with the shape of a token. Says nothing about whether one was issued. */
export function isTokenShaped(value: unknown): value is string {
  return typeof value === "string" && TOKEN_SHAPE.test(value);
}

/**
 * What is stored and looked up: the lowercase hex SHA-256 of the whole token.
 * A fast hash is enough because the input is 256 random bits, not a password,
 * and it allows an indexed lookup: no secret string is ever compared in code.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * True when an `Authorization` header names the Bearer scheme, whatever
 * follows the word. Such a request carries, or means to carry, a capture
 * token. The capture endpoints treat it as a token request and nothing else;
 * the settings page and its server functions refuse it.
 */
export function namesBearerScheme(header: string | null | undefined): boolean {
  return typeof header === "string" && BEARER_SCHEME.test(header.trim());
}
