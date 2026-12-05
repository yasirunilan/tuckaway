// Where the next page starts: the time and id of the last row shown. It is
// sent to the browser and comes back in a request, so it is untrusted and is
// put into a database filter only after it passes `decodeCursor`. It names no
// user: whose rows are read is decided by the session alone, so a cursor
// copied from another account only picks a starting time.
//
// A cursor has exactly one written form, the one `encodeCursor` produces:
//
//   2026-12-05T09:24:52.464123Z~3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b
//
// UTC, always six digits of fraction (the database keeps microseconds), then
// the item id in lower case. Anything else is refused, including other ways
// of writing the same moment.

export type Cursor = { createdAt: string; id: string };

const CURSOR_TIME = /^(\d{4})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
// What the database API prints: an offset, and a fraction only as long as it needs.
const DATABASE_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SEPARATOR = "~";
// Wide enough for any item this app will hold, and well inside what both
// JavaScript and the database can represent.
const MIN_YEAR = 1970;
const MAX_YEAR = 2999;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/**
 * A real moment in the cursor's own form. The shape alone is not enough: it
 * also fits 30 February, which the database refuses. So the text is read as a
 * date and written out again, and must come back unchanged.
 */
export function isCursorTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const year = Number(CURSOR_TIME.exec(value)?.[1]);
  if (!(year >= MIN_YEAR && year <= MAX_YEAR)) return false;
  const whole = value.slice(0, 19);
  const read = Date.parse(`${whole}Z`);
  return Number.isFinite(read) && new Date(read).toISOString().slice(0, 19) === whole;
}

/** A timestamp as the database API printed it, in the cursor's form. Null if it is not one. */
export function toCursorTime(databaseTime: unknown): string | null {
  if (typeof databaseTime !== "string") return null;
  const match = DATABASE_TIME.exec(databaseTime);
  if (!match) return null;
  const [, whole, fraction = "", zone] = match;
  // The same check as above, on the time as printed: no 30 February here either.
  const local = Date.parse(`${whole}Z`);
  if (!Number.isFinite(local) || new Date(local).toISOString().slice(0, 19) !== whole) return null;
  // Offsets are whole minutes, so the fraction is the same in UTC.
  const read = Date.parse(`${whole}${zone}`);
  if (!Number.isFinite(read)) return null;
  const time = `${new Date(read).toISOString().slice(0, 19)}.${fraction.padEnd(6, "0")}Z`;
  return isCursorTime(time) ? time : null;
}

export function encodeCursor(cursor: Cursor): string {
  return `${cursor.createdAt}${SEPARATOR}${cursor.id}`;
}

export function decodeCursor(text: unknown): Cursor | null {
  if (typeof text !== "string") return null;
  const parts = text.split(SEPARATOR);
  if (parts.length !== 2) return null;
  const [createdAt, id] = parts;
  return isCursorTime(createdAt) && isUuid(id) ? { createdAt, id } : null;
}
