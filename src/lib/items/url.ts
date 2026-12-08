// A stored address is untrusted: it was typed by someone, or came from a page
// or a model (threat 17). This is the one rule for turning such a value into
// something the browser will load or follow. Anything it refuses is shown as
// plain text and nothing else.

const MAX_LENGTH = 2048;
// The URL parser silently drops tabs and line breaks and trims spaces, so
// "java\tscript:" style tricks are refused before parsing, not after.
const UNSAFE_CHARACTERS = /[\u0000- \u007f-\u009f]/;

/** The parsed address when it is a plain `http` or `https` one, otherwise null. */
export function safeHttpUrl(value: unknown): URL | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_LENGTH) return null;
  if (UNSAFE_CHARACTERS.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.hostname === "" || url.username !== "" || url.password !== "") return null;
  return url;
}

/** The site a saved link points at, for the metadata line: the host without "www.". */
export function siteName(value: unknown): string | null {
  const url = safeHttpUrl(value);
  if (!url) return null;
  return url.hostname.replace(/^www\./, "") || null;
}

/**
 * A signed image link, accepted only when it points at the storage service
 * this deployment is configured with. The link is made by the server, so this
 * is a second check, not the first.
 */
export function safeStorageUrl(value: unknown, storageBase: string): string | null {
  const url = safeHttpUrl(value);
  const base = safeHttpUrl(storageBase);
  if (!url || !base || url.origin !== base.origin) return null;
  return url.href;
}

/** The longest final address an item keeps. The database's check `items_final_url_shape` has the same limit. */
export const FINAL_URL_MAX_LENGTH = 2048;
// The database's check `items_final_url_shape` uses this same pattern. The
// URL parser prints an address in ASCII, so a parsed address always fits it;
// anything with a space, a control character or a letter outside ASCII does
// not.
const FINAL_URL_SHAPE = /^https?:\/\/[!-~]+$/;

/**
 * Whether the column `items.final_url` would take `value`. The worker stores
 * null in place of a value that would not fit, so the database's check never
 * fails a job. A test holds this rule and the check equal.
 */
export function fitsFinalUrlColumn(value: unknown): value is string {
  return typeof value === "string" && value.length <= FINAL_URL_MAX_LENGTH && FINAL_URL_SHAPE.test(value);
}

/** The address without its fragment, as the parser prints it, or null when it cannot be parsed. */
function withoutFragment(value: unknown): string | null {
  if (typeof value !== "string" || value === "") return null;
  try {
    const url = new URL(value);
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

/**
 * The address a link led to, when it is worth keeping or showing: `final`
 * when it differs from `saved`, otherwise null. Two addresses are the same
 * when the parser prints them alike once the fragment is removed: no
 * redirect, a redirect back to the same page, and a saved `#section` that a
 * redirect dropped. `http` to `https`, `www.` and a trailing slash count as
 * different, because they are. A `final` that cannot be parsed is null.
 */
export function finalAddress(saved: unknown, final: unknown): string | null {
  const finalPage = withoutFragment(final);
  if (finalPage === null) return null;
  return finalPage === withoutFragment(saved) ? null : (final as string);
}
