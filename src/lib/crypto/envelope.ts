import "server-only";

import { createCipheriv, createDecipheriv, randomBytes, type KeyObject } from "node:crypto";

// A sealed value, the one format every encrypted thing is stored in (USE-134,
// decision 119): AES-256-GCM from Node's own crypto, as
//
//   0x01 ‖ IV (12 bytes) ‖ tag (16 bytes) ‖ ciphertext
//
// 29 bytes longer than what it holds. 0x01 names this cipher and layout; any
// other first byte is reserved and never opens. Every value gets a fresh
// random 12-byte IV (GCM's nonce). The associated data names what the value
// is and whose, so a value moved anywhere else does not open (./fields.ts).

export const ENVELOPE_VERSION = 0x01;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;
/** What sealing adds to the plaintext. */
export const ENVELOPE_OVERHEAD = 1 + IV_BYTES + TAG_BYTES;

const CIPHER = "aes-256-gcm";

/** A sealed value that does not open. Carries nothing about the value or the key. */
export class EnvelopeError extends Error {
  constructor() {
    super("sealed value does not open");
    this.name = "EnvelopeError";
  }
}

export function seal(key: KeyObject, plaintext: Uint8Array, aad: Uint8Array): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.of(ENVELOPE_VERSION), iv, cipher.getAuthTag(), body]);
}

/**
 * The plaintext, or `EnvelopeError`. The tag is always 16 bytes: the length is
 * checked before any crypto call, and the decipher is told the tag's length,
 * because Node otherwise accepts a shorter tag, which is easier to forge.
 */
export function open(key: KeyObject, envelope: Uint8Array, aad: Uint8Array): Buffer {
  if (envelope.byteLength < ENVELOPE_OVERHEAD || envelope[0] !== ENVELOPE_VERSION) throw new EnvelopeError();
  const iv = envelope.subarray(1, 1 + IV_BYTES);
  const tag = envelope.subarray(1 + IV_BYTES, ENVELOPE_OVERHEAD);
  const body = envelope.subarray(ENVELOPE_OVERHEAD);
  try {
    const decipher = createDecipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    // Node's own message is not passed on.
    throw new EnvelopeError();
  }
}
