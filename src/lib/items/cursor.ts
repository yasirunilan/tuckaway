// Where the next page starts: the time and id of the last row shown. It is
// sent to the browser and comes back in a request, so it is untrusted and is
// put into a database filter only after it matches these two shapes exactly.
// It names no user: whose rows are read is decided by the session alone, so a
// cursor copied from another account only picks a starting time.

export type Cursor = { createdAt: string; id: string };

// The form the database API prints a timestamp in.
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SEPARATOR = "~";
const MAX_LENGTH = 80;

export function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && TIMESTAMP.test(value) && Number.isFinite(Date.parse(value));
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function encodeCursor(cursor: Cursor): string {
  return `${cursor.createdAt}${SEPARATOR}${cursor.id}`;
}

export function decodeCursor(text: unknown): Cursor | null {
  if (typeof text !== "string" || text.length > MAX_LENGTH) return null;
  const parts = text.split(SEPARATOR);
  if (parts.length !== 2) return null;
  const [createdAt, id] = parts;
  return isTimestamp(createdAt) && isUuid(id) ? { createdAt, id } : null;
}
