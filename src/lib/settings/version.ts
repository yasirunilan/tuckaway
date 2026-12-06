// "Don't analyze new items" as the server held it at one moment. A page can be
// told the setting more than once, and not in the order the values were made:
// the browser's Back shows a page again with the props it was first drawn
// with, and its effects run again. So every value carries the row's
// `updated_at`, and a value never replaces a newer one.

export type SkipAiValue = {
  skipAiByDefault: boolean;
  /** The row's `updated_at`. Null when the account has no row: the setting was never changed, and is off. */
  updatedAt: string | null;
};

// Postgres writes `updated_at` with up to six digits of fraction and an offset.
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/;

/**
 * Microseconds since 1970, to the full precision Postgres keeps, or null for
 * text that is not such a time. Two changes a millisecond apart still order.
 */
export function microsOf(updatedAt: string): number | null {
  const match = TIMESTAMP.exec(updatedAt);
  if (!match) return null;
  const offset = match[3] === "Z" ? "Z" : match[3].length === 3 ? `${match[3]}:00` : match[3].replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
  const seconds = Date.parse(`${match[1]}${offset}`);
  if (Number.isNaN(seconds)) return null;
  return seconds * 1000 + Number((match[2] ?? "").padEnd(6, "0"));
}

/**
 * How recent a value is. Not known (the read failed) is oldest of all, so it
 * never hides a known value. No row, or a time that cannot be read, comes
 * next: any value the server has written since is newer.
 */
export function rankOf(skipAiByDefault: boolean | null, updatedAt: string | null): number {
  if (skipAiByDefault === null) return Number.NEGATIVE_INFINITY;
  const micros = updatedAt === null ? null : microsOf(updatedAt);
  return micros ?? Number.MIN_SAFE_INTEGER;
}
