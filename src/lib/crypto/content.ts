import "server-only";

import { bytesForDatabase, type AccountKey } from "./account-key";
import { EnvelopeError } from "./envelope";
import type { ContentField } from "./fields";

// Saved content sealed with its account's own key (USE-136, decision 125;
// USE-137 writes it). Each content column has a bytea twin, <column>_sealed,
// and at most one of the two is set. A value is sealed with AccountKey.seal,
// bound to the readable column's name, the account and the item, so a value
// moved to another column, item or account does not open. Text is sealed as
// its UTF-8; the three tag lists as a JSON array of strings. "No value" is
// SQL null in both columns: nothing here seals it.
//
// A value that does not open, is not UTF-8, or is not a list of the column's
// shape is one fault, `SealedValueError`, whose message is fixed and holds
// nothing of the value or the key. The item then shows "This item can't be
// read" (src/lib/items/sealed-read.ts).

declare const brand: unique symbol;

/**
 * A value sealed for field `F`, in the form the database API takes for a
 * bytea (`\x…`). Only this module's seal functions make one, so a path that
 * writes a sealed column cannot pass it a plain string.
 */
export type SealedHex<F extends ContentField> = string & { readonly [brand]: F };

/** The columns that hold a list of tags. */
export type ListField = "item_content.tags" | "item_content.owner_tags_added" | "item_content.owner_tags_removed";
/** The columns that hold text. The stored image, `storage.items`, is USE-140's. */
export type TextField = Exclude<ContentField, ListField | "storage.items">;

/** The most entries each list holds: the columns' own limits. */
export const LIST_LIMITS: Readonly<Record<ListField, number>> = {
  "item_content.tags": 20,
  "item_content.owner_tags_added": 20,
  "item_content.owner_tags_removed": 40,
};

/** A sealed value that cannot be read. Carries nothing about the value or the key. */
export class SealedValueError extends Error {
  constructor() {
    super("sealed content can't be read");
    this.name = "SealedValueError";
  }
}

// `fatal`: a byte sequence that is not UTF-8 is a fault, never replaced.
// `ignoreBOM`: a text that starts with U+FEFF keeps it, so what opens is
// exactly what was sealed. One instance serves every call: without
// `stream`, decode keeps nothing between calls.
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function openBytes(key: AccountKey, field: TextField | ListField, itemId: string, bytes: Uint8Array): string {
  let plain: Buffer;
  try {
    plain = key.open(field, itemId, bytes);
  } catch (error) {
    // A field or id that is not in its fixed form is the caller's fault
    // (RangeError) and passes through; only a value that does not open is
    // this one's.
    if (error instanceof EnvelopeError) throw new SealedValueError();
    throw error;
  }
  try {
    return DECODER.decode(plain);
  } catch {
    throw new SealedValueError();
  }
}

/** `text` sealed for `field` of item `itemId`, with the account's own key. */
export function sealText<F extends TextField>(key: AccountKey, field: F, itemId: string, text: string): SealedHex<F> {
  return bytesForDatabase(key.seal(field, itemId, Buffer.from(text, "utf8"))) as SealedHex<F>;
}

/**
 * `list` sealed for `field` of item `itemId`. Throws RangeError for a list
 * the column would not open: more entries than it holds, or one that is not
 * a string.
 */
export function sealList<F extends ListField>(key: AccountKey, field: F, itemId: string, list: readonly string[]): SealedHex<F> {
  if (list.length > LIST_LIMITS[field] || !list.every((entry) => typeof entry === "string")) throw new RangeError("A list does not fit its column.");
  return bytesForDatabase(key.seal(field, itemId, Buffer.from(JSON.stringify(list), "utf8"))) as SealedHex<F>;
}

/** The text sealed for `field` of item `itemId`, or `SealedValueError`. */
export function openText(key: AccountKey, field: TextField, itemId: string, bytes: Uint8Array): string {
  return openBytes(key, field, itemId, bytes);
}

/** The list sealed for `field` of item `itemId`: an array of strings within the column's count, or `SealedValueError`. */
export function openList(key: AccountKey, field: ListField, itemId: string, bytes: Uint8Array): string[] {
  const text = openBytes(key, field, itemId, bytes);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SealedValueError();
  }
  if (!Array.isArray(value) || value.length > LIST_LIMITS[field] || !value.every((entry) => typeof entry === "string")) throw new SealedValueError();
  return value;
}

/**
 * The bytes of a sealed column as the database API sends them: Postgres's
 * hex form, `\x` and lower-case pairs. Null for anything else. Whether a
 * column is set is decided from its SQL null before this is asked, so a set
 * value that gives null here cannot be read; it is never taken for absent.
 * The value can be 1.6 MB, so it is checked with one search for a character
 * outside the hex digits, which cannot backtrack, and its length.
 */
export function sealedFromDatabase(value: unknown): Buffer | null {
  if (typeof value !== "string" || !value.startsWith("\\x")) return null;
  const hex = value.slice(2);
  if (hex.length === 0 || hex.length % 2 !== 0 || /[^0-9a-f]/.test(hex)) return null;
  return Buffer.from(hex, "hex");
}
