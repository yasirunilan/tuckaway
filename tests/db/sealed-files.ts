import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { inject } from "vitest";

import { madeUpAccountKey, openContent, sealContent, wrapAccountKey, type TestAccountKey } from "../sealed";
import { accountKeyOf } from "./opened";

// Stored images as the app stores them since USE-140: sealed whole with the
// account's own key, bound to `storage.items`, the account and the item, and
// labelled application/octet-stream. Sealed and opened here with the tests'
// own copy of the format (tests/sealed.ts), so a mistake in the app's code
// is not repeated in the files it is tested with.

// As the database's owner: no API role may write a key row.
const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {}, unref_sockets: true });

/** The one label every sealed file is stored with. */
export const SEALED_LABEL = "application/octet-stream";
/** What sealing adds to an image. */
export const SEALED_OVERHEAD = 29;

/**
 * The account's own key: the one it has, or a made-up one stored the way the
 * account's first save would store it.
 */
export async function fileKeyOf(userId: string): Promise<TestAccountKey> {
  const existing = await accountKeyOf(userId);
  if (existing) return existing;
  const made = wrapAccountKey(madeUpAccountKey(userId));
  await sql`insert into public.account_keys (user_id, kek_id, wrapped) values (${userId}, ${made.kekId}, ${made.wrapped}) on conflict (user_id) do nothing`;
  const kept = await accountKeyOf(userId);
  if (!kept) throw new Error("the account's key was not stored");
  return kept;
}

/** `bytes` sealed for item `itemId`'s file with the account's own key. */
export async function sealImage(userId: string, itemId: string, bytes: Uint8Array): Promise<Buffer> {
  return sealContent(await fileKeyOf(userId), "storage.items", itemId, bytes);
}

/** The image inside a stored file of item `itemId`. Throws when it does not open with the account's key for that item. */
export async function openStoredImage(userId: string, itemId: string, stored: Uint8Array): Promise<Buffer> {
  return openContent(await fileKeyOf(userId), "storage.items", itemId, stored);
}

/**
 * Store `bytes` sealed for `userId`'s item `itemId` at `path`, with `client`
 * (the owner's session or the service key), as the upload route does.
 */
export async function storeSealedImage(client: SupabaseClient, path: string, userId: string, itemId: string, bytes: Uint8Array): Promise<Buffer> {
  const sealed = await sealImage(userId, itemId, bytes);
  const { error } = await client.storage.from("items").upload(path, sealed, { contentType: SEALED_LABEL });
  if (error) throw new Error(`store a sealed image: ${error.message}`);
  return sealed;
}

/**
 * `bytes` sealed as item `itemId`'s small copy (USE-115): the same account
 * key, bound to the copy's own field, `storage.items.small`, so it never
 * opens as the original and the original never opens as it.
 */
export async function sealSmallImage(userId: string, itemId: string, bytes: Uint8Array): Promise<Buffer> {
  return sealContent(await fileKeyOf(userId), "storage.items.small", itemId, bytes);
}

/** The picture inside a stored small copy of item `itemId`. Throws when it does not open as that item's small copy. */
export async function openStoredSmallImage(userId: string, itemId: string, stored: Uint8Array): Promise<Buffer> {
  return openContent(await fileKeyOf(userId), "storage.items.small", itemId, stored);
}
