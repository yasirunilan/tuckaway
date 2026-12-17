// Counted in UTF-16 units. The check on items.file_path counts it in code points,
// so a path holding an emoji can pass there and fail here; the app's own
// paths are ASCII, where the two agree.
const MAX_PATH_CHARS = 512;

/**
 * Whether a stored file path lies in this user's own folder: the first part
 * of the path is exactly the user's id, and no part can climb out of it.
 *
 * This is the one rule for every storage call made with the service key,
 * which no storage rule holds back (threat 4). It belongs to none of its callers:
 *
 *   - the worker asks it twice before every read: the image step with the
 *     item's owner, and the queue module with the job's owner;
 *   - the capture-token context asks it before it stores or looks a file
 *     up, with the user the database returned for the token;
 *   - the image route asks it (through `isOwnImagePath`) before it reads an
 *     item's picture for the browser, with the signed-in user (USE-130), and
 *     the image-read module asks it again before it reads the file with the
 *     service key (USE-133), so no storage rule applies to that read.
 *
 * The database check on `items.file_path` refuses the same paths since
 * USE-30 (`tests/db/file-path.test.ts`). It guards what is stored; this
 * function stays the defence where storage is reached, because a caller may
 * hold a path that did not come from that column.
 *
 * `private.in_own_folder` is this rule in SQL, length counting included, for
 * the sweep's listing (USE-90); `tests/db/orphan-files.test.ts` holds the two
 * equal. Change both together.
 */
export function isInOwnFolder(userId: string, path: string): boolean {
  if (!userId || path.length > MAX_PATH_CHARS) return false;
  // Storage addresses are URLs: a backslash, a control character, a query, a
  // fragment or a percent escape has no place in a path the app built.
  if (/[\\?#%\u0000-\u001f\u007f]/.test(path)) return false;
  const parts = path.split("/");
  if (parts.length < 2 || parts[0] !== userId) return false;
  return parts.every((part) => part !== "" && part !== "." && part !== "..");
}

// The name the app gives a stored picture: the item's id and the extension
// of an accepted type (`imagePath` in src/lib/capture/capture.ts).
const APP_IMAGE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpg|png|webp)$/;

/**
 * Whether a path is an app-made picture directly in this user's own folder.
 * The image route reads no other path (USE-130), and the list, search and
 * item page give a picture's address only for such a path.
 */
export function isOwnImagePath(userId: string, path: string): boolean {
  if (!isInOwnFolder(userId, path)) return false;
  const parts = path.split("/");
  return parts.length === 2 && APP_IMAGE_NAME.test(parts[1]);
}
