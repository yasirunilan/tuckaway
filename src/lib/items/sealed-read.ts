import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { AccountKeyError, ContentKeyError, openList, openText, sealedFromDatabase, SealedValueError, type AccountKey, type ListField, type TextField } from "@/lib/crypto";
import { sessionAccountKey } from "@/lib/keys/session";

import { unreadableLine, type UnreadableCode } from "./unreadable";

// The one rule every read of saved content follows (USE-136, decision 128).
// Each content column has a sealed twin, and at most one of the two is set
// (decision 125). For each field a read uses:
//
//   * its form is decided by whether the sealed column is null, never by
//     whether it opens. A sealed value that is set and won't open makes the
//     item unreadable; the readable twin beside it is never used instead;
//   * a sealed value is opened with the session's own account key, bound to
//     the field, the row's own item id and the key's own account;
//   * one field that won't open, decode or parse makes the whole item
//     unreadable for this read: one fixed state per item, never per field,
//     and one log line with the item's id and a fixed code.
//
// The account key is asked for only when a row holds a sealed value, at most
// once per request, and never made by a read. It lives in the request's own
// closure: never at module level, never across requests.

/** The account's key for this request, or why there is none. */
export type KeyAnswer = AccountKey | Exclude<UnreadableCode, "unreadable">;

/** The account's key, asked for the first time it is called; the same answer after that. */
export type ReadKey = () => Promise<KeyAnswer>;

/**
 * The key reader for one request, made inside it. The first call reads the
 * account's key with the session's own client and keeps the answer: the key,
 * `content_key` when the main key is refused, or `account_key` when the
 * account has no key or its stored key does not open. A key that cannot be
 * read at all (`KeyStoreError`: a database error, a timeout, an ended session)
 * is thrown, every time, and each read turns it into its own failed read.
 */
export function readKeyOnce(supabase: SupabaseClient, userId: string): ReadKey {
  let answer: Promise<KeyAnswer> | null = null;
  const ask = async (): Promise<KeyAnswer> => {
    try {
      // `create: false`: a read never makes a key.
      return (await sessionAccountKey(supabase, userId, { create: false })) ?? "account_key";
    } catch (error) {
      if (error instanceof ContentKeyError) return "content_key";
      if (error instanceof AccountKeyError) return "account_key";
      throw error;
    }
  };
  return () => (answer ??= ask());
}

type Sealed = string | null | undefined;
type TextRead = { field: TextField; readable: string | null | undefined; sealed: Sealed };
type ListRead = { field: ListField; readable: string[] | null | undefined; sealed: Sealed };
/** One field a read uses: its readable column and its sealed one, as the database sent them. */
export type FieldRead = TextRead | ListRead;

type ValueOf<Read extends FieldRead> = Read extends ListRead ? string[] | null : string | null;
/** Each field in its one form: opened when sealed, as stored when readable. */
export type Opened<Reads extends Record<string, FieldRead>> = { [Name in keyof Reads]: ValueOf<Reads[Name]> };
export type Unreadable = { unreadable: UnreadableCode };

const LIST_FIELDS: readonly string[] = ["item_content.tags", "item_content.owner_tags_added", "item_content.owner_tags_removed"];
const isList = (read: FieldRead): read is ListRead => LIST_FIELDS.includes(read.field);
// SQL null, and a column a unit test's row leaves out, are "not sealed".
const isSealed = (read: FieldRead) => read.sealed !== null && read.sealed !== undefined;

/**
 * The fields of item `itemId` that a read uses, each in its one form, or
 * `{ unreadable }` when any of them can't be read, after its log line is
 * written with `writeLine`. With no sealed value among them the key is never
 * asked for. Errors from opening are dropped: they say nothing about the
 * value, but nothing is passed on. A key that cannot be read is thrown.
 */
export async function openFields<Reads extends Record<string, FieldRead>>(
  itemId: string,
  fields: Reads,
  key: ReadKey,
  writeLine: (line: string) => void,
): Promise<Opened<Reads> | Unreadable> {
  const names = Object.keys(fields) as (keyof Reads & string)[];
  const opened: Record<string, string | string[] | null> = {};
  if (!names.some((name) => isSealed(fields[name]))) {
    for (const name of names) opened[name] = fields[name].readable ?? null;
    return opened as Opened<Reads>;
  }
  const answer = await key();
  if (typeof answer === "string") {
    writeLine(unreadableLine(itemId, answer));
    return { unreadable: answer };
  }
  try {
    for (const name of names) {
      const read = fields[name];
      if (!isSealed(read)) {
        opened[name] = read.readable ?? null;
        continue;
      }
      const bytes = sealedFromDatabase(read.sealed);
      // Set, but not bytes in the database's form: it can't be read, and it is not absent.
      if (!bytes) throw new SealedValueError();
      opened[name] = isList(read) ? openList(answer, read.field, itemId, bytes) : openText(answer, read.field, itemId, bytes);
    }
  } catch (error) {
    if (!(error instanceof SealedValueError)) throw error;
    writeLine(unreadableLine(itemId, "unreadable"));
    return { unreadable: "unreadable" };
  }
  return opened as Opened<Reads>;
}

/** True when `result` is the item that can't be read. */
export function isUnreadable(result: object): result is Unreadable {
  return "unreadable" in result;
}
