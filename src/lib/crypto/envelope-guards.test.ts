import { createSecretKey, randomBytes } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { newWrappedCandidate, openAccountKey } from "./account-key";
import { EnvelopeError, open, seal } from "./envelope";
import { AccountKeyError } from "./errors";

// The guards of `open` (USE-153), seen from Node's side: Node's own
// createDecipheriv is wrapped, so each decipher still runs, and this file
// records what it was told and what it handed back. The wrapping is in a
// file of its own so that ./envelope.test.ts opens values with Node alone.
//
// A value with a short tag is not used to test these guards: Node 26 refuses
// a 12-byte tag even when it is not told the length, so such a test passes
// with both guards gone.

type Seen = { options: unknown; outputs: Buffer[] };
const seen = vi.hoisted(() => ({ deciphers: [] as Seen[] }));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    createDecipheriv(...args: Parameters<typeof actual.createDecipheriv>) {
      const decipher = actual.createDecipheriv(...args);
      const record: Seen = { options: args[3], outputs: [] };
      seen.deciphers.push(record);
      const update = decipher.update.bind(decipher) as (...input: unknown[]) => Buffer;
      const final = decipher.final.bind(decipher) as (...input: unknown[]) => Buffer;
      // A call that throws hands nothing back, so nothing is recorded for it.
      const recording =
        (call: (...input: unknown[]) => Buffer) =>
        (...input: unknown[]) => {
          const output = call(...input);
          record.outputs.push(output);
          return output;
        };
      decipher.update = recording(update) as unknown as typeof decipher.update;
      decipher.final = recording(final) as unknown as typeof decipher.final;
      return decipher;
    },
  };
});

const key = createSecretKey(randomBytes(32));
const AAD = Buffer.from("tuckaway:1:items.user_note:11111111-1111-4111-8111-111111111111:3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f");
const A = "11111111-1111-4111-8111-111111111111";
const TAG_BYTE = 20;

const wiped = (buffer: Buffer) => buffer.every((byte) => byte === 0);

beforeEach(() => {
  seen.deciphers.length = 0;
});

describe("open, before any crypto call", () => {
  it.each([
    ["nothing", () => Buffer.alloc(0)],
    ["one byte short of the fixed parts, version byte included", () => seal(key, Buffer.alloc(0), AAD).subarray(0, 28)],
    ["a whole value cut to 28 bytes", () => seal(key, randomBytes(32), AAD).subarray(0, 28)],
    ["a whole value with the first byte 2", () => Object.assign(seal(key, randomBytes(32), AAD), { 0: 2 })],
    ["a whole value with the first byte 0", () => Object.assign(seal(key, randomBytes(32), AAD), { 0: 0 })],
  ])("refuses %s, and makes no decipher", (_name, value) => {
    const sealed = value();
    expect(() => open(key, sealed, AAD)).toThrow(EnvelopeError);
    expect(seen.deciphers).toEqual([]);
  });

  it("makes a decipher for a value of the right length and version, so the refusals above are the guards'", () => {
    expect(open(key, seal(key, randomBytes(32), AAD), AAD).length).toBe(32);
    expect(seen.deciphers).toHaveLength(1);
  });
});

describe("each decipher open makes", () => {
  it("is told the tag is 16 bytes, for a value that opens and for one that does not", () => {
    const good = seal(key, randomBytes(32), AAD);
    const bad = seal(key, randomBytes(32), AAD);
    bad[TAG_BYTE] ^= 1;
    open(key, good, AAD);
    expect(() => open(key, bad, AAD)).toThrow(EnvelopeError);
    expect(seen.deciphers.map((decipher) => decipher.options)).toEqual([{ authTagLength: 16 }, { authTagLength: 16 }]);
  });
});

describe("what the decipher hands back", () => {
  it("is wiped once the plaintext is copied out", () => {
    const plaintext = randomBytes(32);
    expect(open(key, seal(key, plaintext, AAD), AAD).equals(plaintext)).toBe(true);
    const [{ outputs }] = seen.deciphers;
    // update() held all 32 bytes; final() hands back none for GCM.
    expect(outputs.map((output) => output.length)).toEqual([32, 0]);
    expect(outputs.every(wiped)).toBe(true);
  });

  it("is wiped when the tag is wrong, though update() had already decrypted it", () => {
    const sealed = seal(key, randomBytes(32), AAD);
    sealed[TAG_BYTE] ^= 1;
    expect(() => open(key, sealed, AAD)).toThrow(EnvelopeError);
    const [{ outputs }] = seen.deciphers;
    // final() threw, so update()'s 32 bytes are all there is.
    expect(outputs.map((output) => output.length)).toEqual([32]);
    expect(outputs.every(wiped)).toBe(true);
  });
});

describe("opening an account's key", () => {
  // The account key is opened last; the check value may be opened first.
  const accountKeyDecipher = () => seen.deciphers.at(-1)!;

  it("leaves no copy of the key in what the decipher handed back", () => {
    const stored = newWrappedCandidate(A);
    seen.deciphers.length = 0;
    expect(openAccountKey(A, stored).userId).toBe(A);
    const { outputs, options } = accountKeyDecipher();
    expect(options).toEqual({ authTagLength: 16 });
    expect(outputs.map((output) => output.length)).toEqual([32, 0]);
    expect(outputs.every(wiped)).toBe(true);
  });

  it("leaves no copy of the key when its stored tag is wrong", () => {
    const stored = newWrappedCandidate(A);
    stored.wrapped[TAG_BYTE] ^= 1;
    seen.deciphers.length = 0;
    expect(() => openAccountKey(A, stored)).toThrow(new AccountKeyError("unwrap_failed"));
    const { outputs } = accountKeyDecipher();
    expect(outputs.map((output) => output.length)).toEqual([32]);
    expect(outputs.every(wiped)).toBe(true);
  });
});
