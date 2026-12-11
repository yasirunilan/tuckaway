import { createCipheriv, createDecipheriv, createSecretKey, randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { ENVELOPE_OVERHEAD, EnvelopeError, open, seal } from "./envelope";

// The sealed-value format every encrypted thing uses (USE-134): checked here
// from the bytes, so a later change to the layout fails.

const key = createSecretKey(randomBytes(32));
const AAD = Buffer.from("tuckaway:1:items.user_note:11111111-1111-4111-8111-111111111111:3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f");
const TEXT = Buffer.from("a note to keep");

describe("a sealed value", () => {
  it("opens with the key and the same associated data", () => {
    expect(open(key, seal(key, TEXT, AAD), AAD).equals(TEXT)).toBe(true);
  });

  it("is laid out as version 1, a 12-byte IV, a 16-byte tag and the ciphertext, 29 bytes over the plaintext", () => {
    const sealed = seal(key, TEXT, AAD);
    expect(ENVELOPE_OVERHEAD).toBe(29);
    expect(sealed.length).toBe(TEXT.length + 29);
    expect(sealed[0]).toBe(1);
    // Opened here with Node directly, from the documented offsets.
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(1, 13), { authTagLength: 16 });
    decipher.setAAD(AAD);
    decipher.setAuthTag(sealed.subarray(13, 29));
    expect(Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).equals(TEXT)).toBe(true);
  });

  it("is different each time the same text is sealed", () => {
    const first = seal(key, TEXT, AAD);
    const second = seal(key, TEXT, AAD);
    expect(first.equals(second)).toBe(false);
    expect(first.subarray(1, 13).equals(second.subarray(1, 13))).toBe(false);
  });

  it("holds an empty plaintext", () => {
    const sealed = seal(key, Buffer.alloc(0), AAD);
    expect(sealed.length).toBe(29);
    expect(open(key, sealed, AAD).length).toBe(0);
  });

  it("does not open with another key or other associated data", () => {
    const sealed = seal(key, TEXT, AAD);
    expect(() => open(createSecretKey(randomBytes(32)), sealed, AAD)).toThrow(EnvelopeError);
    expect(() => open(key, sealed, Buffer.from(`${AAD.toString()}x`))).toThrow(EnvelopeError);
    expect(() => open(key, sealed, Buffer.alloc(0))).toThrow(EnvelopeError);
  });

  it.each([
    ["the version byte", 0],
    ["the IV", 5],
    ["the tag", 20],
    ["the ciphertext", 30],
  ])("does not open with one bit of %s flipped", (_part, index) => {
    const sealed = seal(key, TEXT, AAD);
    sealed[index] ^= 0x01;
    expect(() => open(key, sealed, AAD)).toThrow(EnvelopeError);
  });

  it("does not open cut short, by one byte or down to its fixed parts", () => {
    const sealed = seal(key, TEXT, AAD);
    for (const length of [sealed.length - 1, 29, 28, 13, 1, 0]) {
      expect(() => open(key, sealed.subarray(0, length), AAD), String(length)).toThrow(EnvelopeError);
    }
  });

  it("does not open with a 12-byte tag, which Node would otherwise accept", () => {
    // A value made with a short tag, laid out the same way.
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 12 });
    cipher.setAAD(AAD);
    const body = Buffer.concat([cipher.update(TEXT), cipher.final()]);
    const short = Buffer.concat([Buffer.of(1), nonce, cipher.getAuthTag(), body]);
    expect(() => open(key, short, AAD)).toThrow(EnvelopeError);
  });

  it("does not open with another first byte, which is reserved", () => {
    const sealed = seal(key, TEXT, AAD);
    for (const version of [0, 2, 0xff]) {
      sealed[0] = version;
      expect(() => open(key, sealed, AAD)).toThrow(EnvelopeError);
    }
  });

  it("passes nothing of Node's own error on", () => {
    const sealed = seal(key, TEXT, AAD);
    sealed[30] ^= 1;
    const error = (() => {
      try {
        open(key, sealed, AAD);
      } catch (caught) {
        return caught as Error;
      }
    })();
    expect(error?.message).toBe("sealed value does not open");
  });
});
