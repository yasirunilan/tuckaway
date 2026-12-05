const MAX_PATH_CHARS = 512;

/**
 * Whether a stored file path lies in this user's own folder: the first part
 * of the path is exactly the user's id, and no part can climb out of it.
 *
 * The worker reads files with the service key, which no storage rule holds
 * back, so this is asked twice before every read: by the image step with the
 * item's owner, and by the queue module with the job's owner. A database
 * check on `items.file_path` says the same and is the backstop (threat 4).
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
