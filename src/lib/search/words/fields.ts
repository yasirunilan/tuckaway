/*
 * The text of the database's search columns, which USE-143 dropped, built in
 * the app. Each function returns the text of one field; toLexemes cuts it.
 * The words must not change (TOKENIZER_VERSION): stored fingerprints were
 * made from them. tests/db/words-parity.test.ts compares them with the same
 * expressions, run on Postgres.
 *
 * Since USE-145 the columns passed each field's text, the link words excepted,
 * to private.search_words (20261210110000_bounded_search_words.sql), the note
 * cut to its cap of 10,000 characters first; each address is cut to its cap
 * of 2,048 characters before its words are made. Stored notes and addresses
 * are within their caps, so those cuts change no words. The function reads
 * at most 200,000 characters of each text, puts a space between an "@" and
 * a "<" and after every 255th character of a stretch with no break
 * character, parses it in pieces of at most 2,048 characters with
 * `to_tsvector('english', …)`, each piece after the first with a space
 * before it, and joins the pieces while they fit a budget of 1,000,000
 * bytes. Since USE-157 (20261211100000_search_words_stand_ins.sql) it also
 * reads, in each piece, every "@" that ASCII letters or digits, or none, and
 * then another "@" follow as a stand-in that it puts back in link words, and
 * the "<" of a "<!--" that nothing closes as a blank, which takes the
 * parser's slowest guesses away and changes no word, apart from one
 * difference in link words that ordinary text can meet, though rarely
 * (docs/ARCHITECTURE.md, section 4, "Differences on purpose"). Apart from it,
 * text with no longer stretch and no piece end gets the same words as
 * `to_tsvector('english', …)` over the whole field, which is what toLexemes
 * gives. pieces.ts applies the same rules before toLexemes (USE-138), of
 * USE-157's only that difference, and not the budget: terms.ts has limits of
 * its own. tests/fixtures/index-cases.ts holds the rules' numbers and
 * characters.
 */

const SCHEME = /^https?:\/\/(www\.)?/i;
const NOT_ASCII_ALNUM = /[^a-zA-Z0-9]+/g;

/** One address as `items.search_text` cut it: scheme and "www." off, then each run of letters and digits. */
function addressWords(url: string | null): string {
  return (url ?? "").replace(SCHEME, "").replace(NOT_ASCII_ALNUM, " ");
}

/**
 * The words of a link's two addresses, weight D of `items.search_text` before USE-143
 * (20261208030000_final_address.sql): the saved address and the address
 * after redirects, each cut into its runs of ASCII letters and digits.
 */
export function linkWords(sourceUrl: string | null, finalUrl: string | null): string {
  return `${addressWords(sourceUrl)} ${addressWords(finalUrl)}`;
}

/**
 * The summary and tags, weight B of `item_content.search_text` before USE-143
 * (20261207070000_owner_corrections.sql). `tags` are the tags as shown: the
 * AI's without those the owner removed, then those the owner added.
 */
export function aboutText(summary: string | null, tags: readonly string[]): string {
  return `${summary ?? ""} ${tags.join(" ")}`;
}
