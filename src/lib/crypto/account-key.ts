import "server-only";

import { createHmac, createSecretKey, hkdfSync, randomBytes, type KeyObject } from "node:crypto";
import { inspect } from "node:util";

import { ENVELOPE_OVERHEAD, ENVELOPE_VERSION, EnvelopeError, open, seal } from "./envelope";
import { AccountKeyError } from "./errors";
import { contentAad, KEK_ID, searchTerm, wrapAad, type ContentField, type SearchField } from "./fields";
import { readMainKeys } from "./main-key";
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
//
// While the main key is being replaced (USE-142, decision 141), a new account
// key is wrapped with the next main key, a stored one opens with whichever of
// the two its row names, and the scheduled run moves the rest across one
// account at a time (rewrapAccountKey, src/lib/worker/rewrap.ts). Only the
// wrapping changes: the account key inside it, and so everything sealed with
// it, stays as it is.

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
 * A new key for the account, wrapped: what to offer the database. Wrapped
 * with the next main key while one is set, so no new row needs moving. The
 * key itself is wiped once it is sealed, so the caller can only store this,
 * then open whatever the database kept. Throws `ContentKeyError` when either
 * main key cannot be used, so nothing is offered under a wrong key.
 */
export function newWrappedCandidate(userId: string): WrappedKey {
  const { main, next } = readMainKeys();
  const wrapping = next ?? main;
  const key = randomBytes(ACCOUNT_KEY_BYTES);
  try {
    return { kekId: wrapping.kekId, wrapped: seal(wrapping.key, key, wrapAad(wrapping.kekId, userId)) };
  } finally {
    key.fill(0);
  }
}

/**
 * The account key's 32 bytes from a stored row, opened with the main key its
 * row names. The caller wipes them. Throws as `openAccountKey` does.
 */
function unwrap(userId: string, row: WrappedKey): Buffer {
  const { main, next } = readMainKeys();
  const named = [main, next].find((candidate) => candidate?.kekId === row.kekId);
  if (!named) throw new AccountKeyError("other_main_key");
  let bytes: Buffer;
  try {
    bytes = open(named.key, row.wrapped, wrapAad(row.kekId, userId));
  } catch (error) {
    if (error instanceof EnvelopeError) throw new AccountKeyError("unwrap_failed");
    throw error;
  }
  // A row sealed by a main key always holds 32 bytes; anything else was not
  // made here, and is never used as a key.
  if (bytes.length !== ACCOUNT_KEY_BYTES) {
    bytes.fill(0);
    throw new AccountKeyError("unwrap_failed");
  }
  return bytes;
}

/**
 * The account's key from its stored row. Throws `ContentKeyError` when a
 * main key cannot be used, and `AccountKeyError` when the row does not open
 * with the main key its id names and this account's id. A user id that is not
 * a canonical UUID is a fault in the caller: `wrapAad` refuses it with
 * `RangeError`.
 */
export function openAccountKey(userId: string, row: WrappedKey): AccountKey {
  const bytes = unwrap(userId, row);
  try {
    // Node 26 copies the bytes into the key object, so they can be wiped here.
    return fromOpened(userId, createSecretKey(bytes));
  } finally {
    bytes.fill(0);
  }
}

/** Checks both main keys, and hands nothing out. Throws `ContentKeyError`. */
export function requireMainKey(): void {
  readMainKeys();
}

/**
 * While the main key is being replaced, the ids of the two keys: rows under
 * `from` are to be rewrapped under `to`. Null when no next key is set. Ids
 * only, never a key. Throws `ContentKeyError` when either cannot be used.
 */
export function mainKeyChange(): { from: string; to: string } | null {
  const { main, next } = readMainKeys();
  return next ? { from: main.kekId, to: next.kekId } : null;
}

/**
 * Why a row is not rewrapped: no next key is set, the row is not under the
 * main key, or the new wrapping did not open again to the same key.
 */
export class RewrapError extends Error {
  constructor(readonly code: "no_next_key" | "not_under_main_key" | "round_trip_failed") {
    super(`account key not rewrapped: ${code}`);
    this.name = "RewrapError";
  }
}

/**
 * The same account key, wrapped with the next main key instead of the main
 * key (USE-142): what the database's compare-and-set stores in place of
 * `row`. The new wrapping is opened again with the next key and compared
 * with the bytes it was made from before it is handed back, so a fault here
 * can never store a key that is not the account's own (threat 236). Throws
 * `RewrapError` when there is no next key or the row is not under the main
 * key, and as `openAccountKey` does when the row does not open.
 */
export function rewrapAccountKey(userId: string, row: WrappedKey): WrappedKey {
  const { main, next } = readMainKeys();
  if (!next) throw new RewrapError("no_next_key");
  if (row.kekId !== main.kekId) throw new RewrapError("not_under_main_key");
  const bytes = unwrap(userId, row);
  let again: Buffer | null = null;
  try {
    const wrapped = seal(next.key, bytes, wrapAad(next.kekId, userId));
    again = open(next.key, wrapped, wrapAad(next.kekId, userId));
    if (!again.equals(bytes)) throw new RewrapError("round_trip_failed");
    return { kekId: next.kekId, wrapped };
  } finally {
    bytes.fill(0);
    again?.fill(0);
  }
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
