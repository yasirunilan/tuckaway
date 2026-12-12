import "server-only";

import { createHmac, createSecretKey, hkdfSync, randomBytes, type KeyObject } from "node:crypto";
import { inspect } from "node:util";

import { ENVELOPE_OVERHEAD, ENVELOPE_VERSION, EnvelopeError, open, seal } from "./envelope";
import { AccountKeyError } from "./errors";
import { contentAad, KEK_ID, searchTerm, wrapAad, type ContentField, type SearchField } from "./fields";
import { readMainKey } from "./main-key";
import { isScramblable, paddedLength, Rotation, type ScrambledVector } from "./vector";

// Each account's own key (USE-134, decision 119): 32 random bytes, made the
// first time the account saves, and stored only wrapped (sealed with the main
// key, bound to the main key's id and the account's id) in `account_keys`.
// The database keeps the first key it is offered and never replaces it, so
// the app encrypts only with the key the database returned: a candidate hands
// back nothing that could encrypt.
//
// An opened key lives in memory for one request or one job, as a key object
// that prints as "[account key]". It is never logged, returned or stored.

export const ACCOUNT_KEY_BYTES = 32;
/** A wrapped account key: the 32 bytes, sealed. */
export const WRAPPED_KEY_BYTES = ACCOUNT_KEY_BYTES + ENVELOPE_OVERHEAD;

// Subkeys come from the account key with HKDF-SHA-256, one for each use.
// `content` seals, `search` makes word fingerprints (USE-138), and `vector`
// makes the rotation that scrambles meaning vectors (USE-139).
const HKDF_SALT = "tuckaway:1";
type Purpose = "content" | "search" | "vector";
const PRINTED = "[account key]";

/** An account key as the database stores it: the main key's id and the sealed bytes. */
export type WrappedKey = { kekId: string; wrapped: Buffer };

function subkey(key: KeyObject, purpose: Purpose): KeyObject {
  const bytes = Buffer.from(hkdfSync("sha256", key, HKDF_SALT, purpose, ACCOUNT_KEY_BYTES));
  const derived = createSecretKey(bytes);
  bytes.fill(0);
  return derived;
}

// The one way to make an `AccountKey`, kept inside this module for
// `openAccountKey`: from what the database stored, and nothing else.
let fromOpened: (userId: string, key: KeyObject) => AccountKey;

export class AccountKey {
  readonly #content: KeyObject;
  readonly #search: KeyObject;
  readonly #vector: KeyObject;
  // Made on first use and kept for this key's life, one request or one job:
  // a job or a search turns one vector, so a longer-lived copy would only
  // keep key material in memory for nothing (decision 132).
  readonly #rotations = new Map<number, Rotation>();

  static {
    fromOpened = (userId, key) => new AccountKey(userId, key);
  }

  private constructor(
    readonly userId: string,
    key: KeyObject,
  ) {
    this.#content = subkey(key, "content");
    this.#search = subkey(key, "search");
    this.#vector = subkey(key, "vector");
  }

  /** Seal content for this account, bound to its field and item. */
  seal(field: ContentField, itemId: string, plaintext: Uint8Array | string): Buffer {
    const bytes = typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext;
    return seal(this.#content, bytes, contentAad(field, this.userId, itemId));
  }

  /** The plaintext, or `EnvelopeError` for a value sealed for another account, field or item, or changed. */
  open(field: ContentField, itemId: string, sealed: Uint8Array): Buffer {
    return open(this.#content, sealed, contentAad(field, this.userId, itemId));
  }

  /**
   * The fingerprint of one word stem in one field (USE-138): the first 4
   * bytes of a keyed hash, as the signed number an `int4` column holds. The
   * same stem in the same field always gives this account the same number,
   * and another account another one.
   */
  fingerprint(field: SearchField, stem: string): number {
    return createHmac("sha256", this.#search).update(searchTerm(field, stem), "utf8").digest().readInt32BE(0);
  }

  /**
   * A meaning vector scrambled with this account's rotation (USE-139):
   * padded with zeros to the next power of two (1,536 numbers become 2,048),
   * then turned, so every distance between this account's vectors stays as
   * it was. The same vector always gives this account the same numbers, and
   * another account other ones. Throws `RangeError` for a vector that
   * `isScramblable` refuses.
   */
  scramble(vector: readonly number[]): ScrambledVector {
    if (!isScramblable(vector)) throw new RangeError("a vector to scramble is 1 to 4096 finite numbers");
    const size = paddedLength(vector.length);
    let rotation = this.#rotations.get(size);
    if (!rotation) {
      rotation = new Rotation(this.#vector, size);
      this.#rotations.set(size, rotation);
    }
    return rotation.apply(vector) as ScrambledVector;
  }

  toJSON(): string {
    return PRINTED;
  }

  toString(): string {
    return PRINTED;
  }

  [inspect.custom](): string {
    return PRINTED;
  }
}

/**
 * A new key for the account, wrapped: what to offer the database. The key
 * itself is wiped once it is sealed, so the caller can only store this, then
 * open whatever the database kept. Throws `ContentKeyError` when the main key
 * cannot be used, so nothing is offered under a wrong key.
 */
export function newWrappedCandidate(userId: string): WrappedKey {
  const main = readMainKey();
  const key = randomBytes(ACCOUNT_KEY_BYTES);
  try {
    return { kekId: main.kekId, wrapped: seal(main.key, key, wrapAad(main.kekId, userId)) };
  } finally {
    key.fill(0);
  }
}

/**
 * The account's key from its stored row. Throws `ContentKeyError` when the
 * main key cannot be used, and `AccountKeyError` when the row does not open
 * with it and this account's id. A user id that is not a canonical UUID is a
 * fault in the caller: `wrapAad` refuses it with `RangeError`.
 */
export function openAccountKey(userId: string, row: WrappedKey): AccountKey {
  const main = readMainKey();
  // Until the main key can change (USE-142), every row names the one key.
  if (row.kekId !== main.kekId) throw new AccountKeyError("other_main_key");
  let bytes: Buffer;
  try {
    bytes = open(main.key, row.wrapped, wrapAad(row.kekId, userId));
  } catch (error) {
    if (error instanceof EnvelopeError) throw new AccountKeyError("unwrap_failed");
    throw error;
  }
  try {
    // A row sealed by the main key always holds 32 bytes; anything else was
    // not made by newWrappedCandidate, and is never used as a key.
    if (bytes.length !== ACCOUNT_KEY_BYTES) throw new AccountKeyError("unwrap_failed");
    // Node 26 copies the bytes into the key object, so they can be wiped here.
    return fromOpened(userId, createSecretKey(bytes));
  } finally {
    bytes.fill(0);
  }
}

/** Checks the main key, and hands nothing out. Throws `ContentKeyError`. */
export function requireMainKey(): void {
  readMainKey();
}

const WRAPPED_HEX = new RegExp(`^\\\\x([0-9a-f]{${WRAPPED_KEY_BYTES * 2}})$`);

/**
 * A row as the database API sends it, `{ kek_id, wrapped }` with the bytes in
 * Postgres's hex form (`\x01…`), or null when it is anything else.
 */
export function keyRowFromDatabase(value: unknown): WrappedKey | null {
  const row = value as { kek_id?: unknown; wrapped?: unknown } | null | undefined;
  if (typeof row?.kek_id !== "string" || !KEK_ID.test(row.kek_id) || typeof row.wrapped !== "string") return null;
  const hex = WRAPPED_HEX.exec(row.wrapped)?.[1];
  if (!hex) return null;
  const wrapped = Buffer.from(hex, "hex");
  return wrapped[0] === ENVELOPE_VERSION ? { kekId: row.kek_id, wrapped } : null;
}

/** Bytes as the database API takes them for a `bytea` argument. */
export function bytesForDatabase(bytes: Uint8Array): string {
  return `\\x${Buffer.from(bytes).toString("hex")}`;
}
