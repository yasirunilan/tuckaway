import { createSecretKey } from "node:crypto";

import { describe, expect, it } from "vitest";

import { madeUpAccountKey, wrapAccountKey } from "../../../tests/sealed";
import { openAccountKey } from "./account-key";
import { isScramblable, MAX_VECTOR_LENGTH, MAX_VECTOR_VALUE, paddedLength, Rotation } from "./vector";

// Meaning vectors scrambled with the account's key (USE-139). Everything
// here is made up: the account keys, and vectors drawn from a fixed seed.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const keyFor = (userId: string, bytes?: Buffer) => {
  const made = madeUpAccountKey(userId);
  if (bytes) made.key = bytes;
  return openAccountKey(userId, wrapAccountKey(made));
};

/** Made-up numbers from a seed: the same seed, the same vector. */
function madeUpVector(seed: number, length = 1536): number[] {
  let state = seed >>> 0;
  return Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32 - 0.5;
  });
}

const dot = (x: readonly number[], y: readonly number[]) => x.reduce((sum, value, k) => sum + value * (y[k] ?? 0), 0);
const cosine = (x: readonly number[], y: readonly number[]) => dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y));

describe("a scrambled vector", () => {
  it("is 1,536 numbers padded to 2,048, and other sizes to the next power of two", () => {
    const key = keyFor(A);
    expect(key.scramble(madeUpVector(1))).toHaveLength(2048);
    expect(key.scramble(madeUpVector(2, 64))).toHaveLength(64);
    expect(key.scramble(madeUpVector(3, 100))).toHaveLength(128);
    expect(key.scramble([0.5])).toHaveLength(1);
    expect(key.scramble(madeUpVector(4, MAX_VECTOR_LENGTH))).toHaveLength(4096);
    expect([1, 2, 3, 1536, 2048, 2049, 4096].map(paddedLength)).toEqual([1, 2, 4, 2048, 2048, 4096, 4096]);
  });

  it("keeps every length and every angle, so search by meaning ranks as before", () => {
    const key = keyFor(A);
    const vectors = [1, 2, 3, 4, 5].map((seed) => madeUpVector(seed));
    const turned = vectors.map((vector) => key.scramble(vector));
    for (let i = 0; i < vectors.length; i += 1) {
      expect(dot(turned[i], turned[i])).toBeCloseTo(dot(vectors[i], vectors[i]), 9);
      for (let j = i + 1; j < vectors.length; j += 1) {
        expect(dot(turned[i], turned[j])).toBeCloseTo(dot(vectors[i], vectors[j]), 9);
        expect(cosine(turned[i], turned[j])).toBeCloseTo(cosine(vectors[i], vectors[j]), 12);
      }
    }
  });

  it("holds other numbers than the vector it came from, which it no longer resembles", () => {
    const key = keyFor(A);
    const vector = madeUpVector(7);
    const turned = key.scramble(vector);
    const padded = [...vector, ...new Array<number>(512).fill(0)];
    expect(turned).not.toEqual(padded);
    // Not the vector reordered or with signs flipped: no number survives as it was.
    const before = new Set(vector.map((value) => Math.abs(value)));
    expect(turned.filter((value) => before.has(Math.abs(value)))).toEqual([]);
    expect(Math.abs(cosine(turned, padded))).toBeLessThan(0.15);
    // Every padded place holds a number: the zeros are spread too.
    expect(turned.slice(1536).every((value) => value !== 0)).toBe(true);
  });

  it("is the same for the same account each time, however often its key is opened", () => {
    const made = madeUpAccountKey(A);
    const first = openAccountKey(A, wrapAccountKey(made));
    const second = openAccountKey(A, wrapAccountKey(made));
    const vector = madeUpVector(8);
    expect(first.scramble(vector)).toEqual(first.scramble(vector));
    expect(second.scramble(vector)).toEqual(first.scramble(vector));
  });

  it("differs between two accounts for the same vector, which then look unrelated", () => {
    const vector = madeUpVector(9);
    const ofA = keyFor(A).scramble(vector);
    const ofB = keyFor(B).scramble(vector);
    expect(ofA).not.toEqual(ofB);
    expect(Math.abs(cosine(ofA, ofB))).toBeLessThan(0.15);
    // Two keys for the same account id differ as much: the key decides, not the id.
    expect(Math.abs(cosine(ofA, keyFor(A).scramble(vector)))).toBeLessThan(0.15);
  });

  it("does not change the vector it was given", () => {
    const vector = madeUpVector(10, 64);
    const copy = [...vector];
    keyFor(A).scramble(vector);
    expect(vector).toEqual(copy);
  });

  it("is pinned: a fixed made-up key and vector give these numbers, so a change to the recipe fails here", () => {
    const key = keyFor(A, Buffer.alloc(32, 7));
    const turned = key.scramble(madeUpVector(11));
    expect(turned.slice(0, 4).map((value) => Number(value.toFixed(12)))).toEqual(PINNED_START);
    expect(Number(turned[2047].toFixed(12))).toBe(PINNED_LAST);
    expect(key.scramble([1, 0, 0, 0]).map((value) => Number(value.toFixed(12)))).toEqual(PINNED_SMALL);
  });

  it.each([
    ["no numbers", []],
    ["4,097 numbers", new Array(4097).fill(0.1)],
    ["NaN", [0.1, Number.NaN]],
    ["infinity", [0.1, Number.POSITIVE_INFINITY]],
    ["a number past 1e30", [0.1, 2e30]],
    ["a number past 1e30 / 64", [0.1, 1e30 / 64 + 1e15]],
    ["a string", [0.1, "0.2"]],
    ["not a list", "0.1,0.2"],
  ])("is refused for %s", (_name, vector) => {
    expect(isScramblable(vector)).toBe(false);
    expect(() => keyFor(A).scramble(vector as number[])).toThrow(RangeError);
  });

  it("accepts the largest numbers allowed, and stays finite", () => {
    const turned = keyFor(A).scramble(new Array(MAX_VECTOR_LENGTH).fill(MAX_VECTOR_VALUE));
    expect(turned.every((value) => Number.isFinite(value) && Math.abs(value) < 3.4e38)).toBe(true);
  });

  // Search's database function ignores a query vector with any number past
  // 1e30, and the search would then go on without its meaning half while
  // reporting it used. A rotation can make one number up to sqrt(n) times the
  // largest given, so the bound must hold after scrambling, not only before.
  // Seconds of work on a busy machine, past the five a test then had
  // (USE-158); nothing here is timed.
  it("stays within 1e30 after scrambling, for the allowed vector that grows one number most", () => {
    const key = keyFor(A);
    for (const size of [64, MAX_VECTOR_LENGTH]) {
      // Place 0 of the turned vector is the dot product of the given one with
      // this column, so numbers of the largest size, with its signs, make it largest.
      const column = Array.from({ length: size }, (_, j) => {
        const basis = new Array<number>(size).fill(0);
        basis[j] = 1;
        return key.scramble(basis)[0];
      });
      const worst = column.map((value) => (value < 0 ? -MAX_VECTOR_VALUE : MAX_VECTOR_VALUE));
      expect(isScramblable(worst)).toBe(true);
      const turned = key.scramble(worst);
      expect(Math.abs(turned[0])).toBeGreaterThan(MAX_VECTOR_VALUE * 4);
      expect(turned.every((value) => Math.abs(value) <= 1e30)).toBe(true);
    }
  }, 60_000);
});

describe("a rotation", () => {
  it("is made only for a power of two up to 4,096", () => {
    const subkey = createSecretKey(Buffer.alloc(32, 1));
    for (const size of [0, 3, 1536, 8192]) expect(() => new Rotation(subkey, size)).toThrow(RangeError);
    expect(new Rotation(subkey, 2048).size).toBe(2048);
  });
});

// Worked out with the recipe in vector.ts on 12 December 2026, and equal to
// tests/sealed.ts's copy (tests/sealed.test.ts).
const PINNED_START = [0.097586516385, -0.104005068984, 0.145359323452, 0.220003425251];
const PINNED_LAST = -0.015953312075;
const PINNED_SMALL = [0.5, 0.5, -0.5, -0.5];
