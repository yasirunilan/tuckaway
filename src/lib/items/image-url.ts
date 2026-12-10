import { isOwnImagePath } from "@/lib/storage-path";

import { isUuid } from "./cursor";

// The one address a stored picture is shown from (USE-130): the app's own
// route, which reads the file with the signed-in session. No link to storage
// is ever made for the browser, so there is nothing to copy, share or reuse;
// the address is useless without the owner's session.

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
