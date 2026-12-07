import { createHmac } from "node:crypto";

// The code an authenticator app shows, computed here so the tests can give
// real app codes (RFC 6238: HMAC-SHA-1, 30-second steps, 6 digits; the
// sign-in service's settings). node:crypto only: no new dependency.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** A setup key as an authenticator app reads it: base32 (RFC 4648), spaces and padding ignored. */
function decodeKey(key: string): Buffer {
  const clean = key.replace(/[\s=]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of clean) {
    const index = ALPHABET.indexOf(character);
    if (index === -1) throw new Error("totp: the key is not base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/**
 * The 6-digit code for `key` at `at` (milliseconds), `steps` 30-second steps
 * later (negative for earlier).
 */
export function totp(key: string, at = Date.now(), steps = 0): string {
  const counter = Math.floor(at / 30_000) + steps;
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", decodeKey(key)).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const number = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(number).padStart(6, "0");
}

/** A 6-digit code that is none of the codes the service accepts now (the one before, now and the next). */
export function wrongCode(key: string, at = Date.now()): string {
  const accepted = new Set([-1, 0, 1].map((steps) => totp(key, at, steps)));
  for (let n = 0; ; n += 1) {
    const candidate = String((Number(totp(key, at)) + 500_000 + n) % 1_000_000).padStart(6, "0");
    if (!accepted.has(candidate)) return candidate;
  }
}
