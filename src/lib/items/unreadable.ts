// An item whose saved content can't be read (USE-136, decision 128): a
// sealed value that does not open, decode or parse, or an account key that
// cannot be had. Every screen shows it as one fixed state, and the server
// writes one line for it. Pure, so the browser's code can import it.

/**
 * Why, as the log says it. `unreadable`: a sealed value did not open with the
 * account's key, or did not decode or parse. `account_key`: the account has
 * no key, or its stored key does not open. `content_key`: the main key is
 * refused, so no account key can be opened. The screens never say which.
 */
export const UNREADABLE_CODES = ["unreadable", "account_key", "content_key"] as const;
export type UnreadableCode = (typeof UNREADABLE_CODES)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isCode = (value: unknown): value is UnreadableCode => typeof value === "string" && (UNREADABLE_CODES as readonly string[]).includes(value);

/**
 * The log line for one item that could not be read: the item's id and a
 * fixed code, and nothing else (threat 24). Built from an allow-list, like
 * the item endpoints' lines, so nothing from the row, the key or an error can
 * get into it: an id that is not a lower-case UUID is left out, and a code
 * that is not one of the three is written as `unreadable`.
 */
export function unreadableLine(itemId: string, code: UnreadableCode): string {
  return JSON.stringify({
    source: "content",
    event: "unreadable",
    ...(typeof itemId === "string" && UUID.test(itemId) ? { itemId } : {}),
    code: isCode(code) ? code : "unreadable",
  });
}
