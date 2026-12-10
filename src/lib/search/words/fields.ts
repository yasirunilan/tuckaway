/*
 * The text of today's search columns, built in the app. Each function returns
 * the text that Postgres passes to `to_tsvector('english', …)` for one field;
 * toLexemes cuts it. tests/db/words-parity.test.ts compares them with the
 * expressions of the generated columns.
 */

const SCHEME = /^https?:\/\/(www\.)?/i;
const NOT_ASCII_ALNUM = /[^a-zA-Z0-9]+/g;

/** One address as `items.search_text` cuts it: scheme and "www." off, then each run of letters and digits. */
function addressWords(url: string | null): string {
  return (url ?? "").replace(SCHEME, "").replace(NOT_ASCII_ALNUM, " ");
}

/**
 * The words of a link's two addresses, weight D of `items.search_text`
 * (20261208030000_final_address.sql): the saved address and the address
 * after redirects, each cut into its runs of ASCII letters and digits.
 */
export function linkWords(sourceUrl: string | null, finalUrl: string | null): string {
  return `${addressWords(sourceUrl)} ${addressWords(finalUrl)}`;
}

/**
 * The summary and tags, weight B of `item_content.search_text`
 * (20261207070000_owner_corrections.sql). `tags` are the tags as shown: the
 * AI's without those the owner removed, then those the owner added.
 */
export function aboutText(summary: string | null, tags: readonly string[]): string {
  return `${summary ?? ""} ${tags.join(" ")}`;
}
