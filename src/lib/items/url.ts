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
