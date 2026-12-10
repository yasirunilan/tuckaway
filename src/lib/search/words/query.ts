import { MAX_POSITION, toLexemes } from "./english";

/** `search_items` reads this many characters of a query. */
const QUERY_CHARS = 200;
/** And keeps this many terms. */
const MAX_TERMS = 12;

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]+/g;

/**
 * The terms of a search query, the same as `search_items` makes them today
 * (20261208070000_search_ranking.sql): the first 200 characters, cut as
 * typed and again with ASCII punctuation turned into spaces (so
 * "example.com/guide" also gives "exampl" and "guid"), each lexeme placed at
 * its first position in the two joined as `||` joins them, in that order,
 * at most 12.
 *
 * A position is never shared by two lexemes, so the order needs no other
 * rule; equal positions would fall back to code-point order, where Postgres
 * uses the database's collation.
 */
export function queryTerms(query: string): string[] {
  const text = Array.from(query.toWellFormed()).slice(0, QUERY_CHARS).join("");
  const typed = toLexemes(text);
  const spaced = toLexemes(text.replace(ASCII_PUNCTUATION, " "));

  // `||` moves the right side's positions past the left side's last.
  let shift = 0;
  for (const positions of typed.values()) for (const p of positions) shift = Math.max(shift, p);

  const first = new Map<string, number>();
  for (const [lexeme, positions] of typed) first.set(lexeme, positions[0]);
  for (const [lexeme, positions] of spaced) {
    const at = Math.min(positions[0] + shift, MAX_POSITION);
    first.set(lexeme, Math.min(first.get(lexeme) ?? at, at));
  }

  return [...first.entries()]
    .sort(([a, p], [b, q]) => p - q || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_TERMS)
    .map(([lexeme]) => lexeme);
}
