import "server-only";

import { bytesForDatabase, type AccountKey } from "./account-key";
import { EnvelopeError } from "./envelope";
import type { ContentField } from "./fields";

// Saved content sealed with its account's own key (USE-136, decision 125;
// USE-137 writes it). Each content value is stored in a bytea column,
// <name>_sealed, and nowhere readable since USE-143. A value is sealed with
// AccountKey.seal, bound to the field's name (the readable column's, which
// USE-143 dropped; the name stays, as every stored value is bound to it), the
// account and the item, so a value moved to another column, item or account
// does not open. Text is sealed as its UTF-8; the three tag lists as a JSON
// array of strings. "No value" is SQL null: nothing here seals it.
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
/** The stored files: the image (USE-140) and its small copy (USE-115). */
export type FileField = "storage.items" | "storage.items.small";
/** The columns that hold text. */
export type TextField = Exclude<ContentField, ListField | FileField>;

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
 * A stored image sealed whole for `storage.items` (USE-140, decision 134):
 * one sealed value per file, 29 bytes longer than the image. Only `sealFile`
 * makes one, and the two storage writes (capture's `storeFile`, the
 * clean-up's `replaceFile`) take nothing else, so no path can hand storage a
 * plain picture.
 */
export type SealedFile = Buffer & { readonly [brand]: "storage.items" };

/** The one label every sealed file is stored with. The type comes from the path's extension and a check after opening. */
export const SEALED_FILE_LABEL = "application/octet-stream";

/** `bytes`, an image already checked to be one, sealed for item `itemId`'s file with the account's own key. */
export function sealFile(key: AccountKey, itemId: string, bytes: Uint8Array): SealedFile {
  return key.seal("storage.items", itemId, bytes) as SealedFile;
}

/**
 * The image inside a stored file, or `SealedValueError` for a file sealed for
 * another account or item, changed, or never sealed (one saved before
 * USE-140). The caller owns the bytes, and they are still untrusted: what
 * opens is only what was sealed, so its type is checked after.
 */
export function openFile(key: AccountKey, itemId: string, bytes: Uint8Array): Buffer {
  try {
    return key.open("storage.items", itemId, bytes);
  } catch (error) {
    if (error instanceof EnvelopeError) throw new SealedValueError();
    throw error;
  }
}

/**
 * A picture's small copy for the home list and search (USE-115, decision
 * 165), sealed whole for `storage.items.small`: its own field, so it never
 * opens as the original (or the original as it), nor for another item or
 * account. Only `sealSmallFile` makes one, and the small copy's endpoint
 * stores nothing else.
 */
export type SealedSmallFile = Buffer & { readonly [brand]: "storage.items.small" };

/** `bytes`, a small copy already checked and cleaned, sealed for item `itemId`'s small copy with the account's own key. */
export function sealSmallFile(key: AccountKey, itemId: string, bytes: Uint8Array): SealedSmallFile {
  return key.seal("storage.items.small", itemId, bytes) as SealedSmallFile;
}

/**
 * The picture inside a stored small copy, or `SealedValueError` for one
 * sealed for another account, item or field (the original's own sealed
 * bytes included), changed, or never sealed. Still untrusted: its type is
 * checked after.
 */
export function openSmallFile(key: AccountKey, itemId: string, bytes: Uint8Array): Buffer {
  try {
    return key.open("storage.items.small", itemId, bytes);
  } catch (error) {
    if (error instanceof EnvelopeError) throw new SealedValueError();
    throw error;
  }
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
