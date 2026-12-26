import { isOwnImagePath, smallImageExtensionOf } from "@/lib/storage-path";

import { isUuid } from "./cursor";

// The one address a stored picture is shown from (USE-130): the app's own
// route, which reads the file with the signed-in session. No link to storage
// is ever made for the browser, so there is nothing to copy, share or reuse;
// the address is useless without the owner's session.
//
// Two addresses per picture since USE-115 (threat 250): the original's, for
// the item page only, and its small copy's (`?size=small`), for the home list
// and search results only. A row with no small copy gets no address at all,
// so it shows the placeholder and asks for nothing: never the original.

/** The image route's address for an item. `id` must be a lower-case UUID. */
export function imageRoute(id: string): string {
  return `/api/items/${id}/image`;
}

/**
 * The address the server sends for an item's picture, or null when the item
 * has none the route would serve: not an image, no recorded file, or a
 * recorded path that is not an app-made picture in the caller's own folder
 * (`isOwnImagePath`). Storage is not asked: a file that is missing shows the
 * placeholder when the browser loads it.
 */
export function imageUrlOf(userId: string, row: { id: string; kind: string; file_path: string | null }): string | null {
  if (row.kind !== "image" || !row.file_path || !isUuid(row.id) || !isOwnImagePath(userId, row.file_path)) return null;
  return imageRoute(row.id);
}

/**
 * The address in a reply, accepted only when it is exactly the image route
 * for the item it came with. Anything else, another item's route included,
 * is null: the page then shows the placeholder.
 */
export function safeImageRoute(value: unknown, id: unknown): string | null {
  if (typeof value !== "string" || !isUuid(id)) return null;
  return value === imageRoute(id) ? value : null;
}

/** The small copy's address for an item (USE-115): the image route with `?size=small` and nothing else. */
export function smallImageRoute(id: string): string {
  return `${imageRoute(id)}?size=small`;
}

/**
 * The address a home or search row gets for an item's picture (USE-115):
 * its small copy's, when the item records one under the one name derived
 * for it in the caller's own folder; otherwise null, and the row shows the
 * placeholder. Never the original's.
 */
export function smallImageUrlOf(userId: string, row: { id: string; kind: string; small_file_path?: string | null }): string | null {
  if (row.kind !== "image" || !isUuid(row.id) || smallImageExtensionOf(userId, row.id, row.small_file_path ?? null) === null) return null;
  return smallImageRoute(row.id);
}

/**
 * The address in a list or search reply, accepted only when it is exactly
 * the small copy's for the item it came with. The original's, another
 * item's, or one with any other query is null: the row then shows the
 * placeholder.
 */
export function safeSmallImageRoute(value: unknown, id: unknown): string | null {
  if (typeof value !== "string" || !isUuid(id)) return null;
  return value === smallImageRoute(id) ? value : null;
}
