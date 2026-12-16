import "server-only";

import { createCipheriv, hkdfSync, type KeyObject } from "node:crypto";

// Meaning vectors scrambled with the account's key (USE-139, decision 132).
// A stored vector reveals much of the text it was made from, and anyone
// holding plain vectors can find the items closest to a guess. So every
// vector is turned by a rotation made from the account's key before it is
// stored or searched with. A rotation keeps every distance, so search by
// meaning finds the same items, in the same order, with the same floor and
// strong mark. It hides the numbers; it is not encryption: which of one
// account's items are close to each other stays visible (threat 224).
//
// The rotation for vectors of n numbers, n a power of two:
//   three rounds of: flip the sign of some numbers, reorder them, then a
//   fast Walsh-Hadamard transform scaled by 1/sqrt(n).
// Each is orthogonal, so their product is too. A vector is first padded with
// zeros to the next power of two: text-embedding-3-small's 1,536 numbers
// become 2,048. Padding changes no distance, and for text-embedding-3-small
// the size keeps vectors stored before USE-139 (1,536 numbers) out of every
// search. That holds only because 1,536 is not a power of two: a model whose
// own size is 1,024, 2,048 or 4,096 stores plain and scrambled vectors at the
// same size, so USE-143 would need another marker before relying on size.
//
// The signs and orders come from a keystream: AES-256-CTR with a zero IV,
// under HKDF-SHA-256(vector subkey, salt "tuckaway:1", info "rotation:<n>").
// Per round: n bytes, one sign each from its lowest bit (1 flips); then a
// Fisher-Yates shuffle from the top, each draw a big-endian 32-bit number
// taken modulo i + 1 after numbers at or above the largest multiple of i + 1
// are skipped. Round r's output at place k is sign[k] * input[order[k]].
// This exact recipe is what stored vectors depend on: changing any of it
// loses every account's search by meaning. tests/sealed.ts writes it again
// from this description, and a test pins its output.

declare const scrambled: unique symbol;

/** A vector turned by an account's rotation. Only `AccountKey.scramble` makes one, so no path stores or searches with a plain vector. */
export type ScrambledVector = number[] & { readonly [scrambled]: true };

/** Longest vector that is scrambled, before padding: what search's database function takes. */
export const MAX_VECTOR_LENGTH = 4096;
/**
 * Largest number a vector may hold: 1e30, what search's database function
 * takes (it ignores a query vector with any number past it), divided by 64.
 * The bound is on the turned numbers, not the given ones. A rotation keeps a
 * vector's length, and no number can exceed the length, which is at most
 * sqrt(4096) = 64 times the largest number given, so the turned ones stay
 * within 1e30 too.
 */
export const MAX_VECTOR_VALUE = 1e30 / 64;

const ROUNDS = 3;
const SALT = "tuckaway:1";
const STREAM_CHUNK = 4096;

/** Whether `vector` can be scrambled: 1 to 4,096 finite numbers, none larger than 1e30 / 64. */
export function isScramblable(vector: unknown): vector is readonly number[] {
  return (
    Array.isArray(vector) &&
    vector.length >= 1 &&
    vector.length <= MAX_VECTOR_LENGTH &&
    vector.every((value) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_VECTOR_VALUE)
  );
}

/** The size a vector of `length` numbers is padded to: the next power of two. */
export function paddedLength(length: number): number {
  let size = 1;
  while (size < length) size *= 2;
  return size;
}

/** The keystream's bytes, in order, as much as is asked. */
class Stream {
  readonly #cipher;
  #buffer = Buffer.alloc(0);
  #at = 0;

  constructor(key: Buffer) {
    this.#cipher = createCipheriv("aes-256-ctr", key, Buffer.alloc(16));
  }

  #fill(needed: number) {
    if (this.#buffer.length - this.#at >= needed) return;
    const rest = this.#buffer.subarray(this.#at);
    this.#buffer = Buffer.concat([rest, this.#cipher.update(Buffer.alloc(Math.max(STREAM_CHUNK, needed)))]);
    this.#at = 0;
  }

  byte(): number {
    this.#fill(1);
    return this.#buffer[this.#at++];
  }

  uint32(): number {
    this.#fill(4);
    const value = this.#buffer.readUInt32BE(this.#at);
    this.#at += 4;
    return value;
  }

  /** A number from 0 to `bound` - 1, every one equally likely. */
  below(bound: number): number {
    const limit = Math.floor(0x1_0000_0000 / bound) * bound;
    for (;;) {
      const value = this.uint32();
      if (value < limit) return value % bound;
    }
  }

  wipe() {
    this.#buffer.fill(0);
  }
}

type Round = { signs: Int8Array; order: Uint16Array };

/** One account's rotation for vectors of `size` numbers. Held only inside an `AccountKey`, for one request or one job. */
export class Rotation {
  readonly #rounds: Round[] = [];
  readonly #scale: number;

  constructor(
    subkey: KeyObject,
    readonly size: number,
  ) {
    if (size < 1 || size > MAX_VECTOR_LENGTH || paddedLength(size) !== size) throw new RangeError("a rotation's size is a power of two up to 4096");
    const key = Buffer.from(hkdfSync("sha256", subkey, SALT, `rotation:${size}`, 32));
    const stream = new Stream(key);
    key.fill(0);
    try {
      for (let round = 0; round < ROUNDS; round += 1) {
        const signs = new Int8Array(size);
        for (let k = 0; k < size; k += 1) signs[k] = (stream.byte() & 1) === 1 ? -1 : 1;
        const order = new Uint16Array(size);
        for (let k = 0; k < size; k += 1) order[k] = k;
        for (let i = size - 1; i > 0; i -= 1) {
          const j = stream.below(i + 1);
          const swap = order[i];
          order[i] = order[j];
          order[j] = swap;
        }
        this.#rounds.push({ signs, order });
      }
    } finally {
      stream.wipe();
    }
    this.#scale = 1 / Math.sqrt(size);
  }

  /** `vector`, padded with zeros to this size, turned. */
  apply(vector: readonly number[]): number[] {
    const size = this.size;
    let current = new Float64Array(size);
    current.set(vector);
    let next = new Float64Array(size);
    for (const { signs, order } of this.#rounds) {
      for (let k = 0; k < size; k += 1) next[k] = signs[k] * current[order[k]];
      hadamard(next, this.#scale);
      [current, next] = [next, current];
    }
    return Array.from(current);
  }
}

/** The fast Walsh-Hadamard transform, in place, times `scale`. */
function hadamard(values: Float64Array, scale: number) {
  const size = values.length;
  for (let half = 1; half < size; half *= 2) {
    for (let start = 0; start < size; start += half * 2) {
      for (let k = start; k < start + half; k += 1) {
        const a = values[k];
        const b = values[k + half];
        values[k] = a + b;
        values[k + half] = a - b;
      }
    }
  }
  for (let k = 0; k < size; k += 1) values[k] *= scale;
}
