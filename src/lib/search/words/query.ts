import { lowerWord } from "./chars";
import { MAX_POSITION, toLexemes } from "./english";
import { SHORTEST_BEGINNING } from "./terms";

/** The word search read this many characters of a query (USE-135), and the app still does. */
const QUERY_CHARS = 200;
/** And keeps this many terms. */
const MAX_TERMS = 12;

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]+/g;
/** A run of letters and digits. */
const WORD = /[\p{L}\p{N}]+/gu;

/** The part of a query that is searched for. */
const queryText = (query: string): string => Array.from(query.toWellFormed()).slice(0, QUERY_CHARS).join("");

/**
 * The terms of a search query, the same as `search_items` made them
 * (20261208070000_search_ranking.sql) until USE-143 dropped it: the first 200 characters, cut as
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
  const text = queryText(query);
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

/** A query's term as search on fingerprints looks for it: its stem, and another form that finds it too, or the stem again. */
export type QueryTerm = { stem: string; other: string };

/**
 * The terms of a query for search on fingerprints (USE-138), in the order of
 * `queryTerms`. Stored words are found by their beginnings of 3 characters
 * or more, and stemming can leave a typed word shorter than that: "ins",
 * typed for "insurance", becomes "in". Such a term is also looked for by the
 * first 3 characters as they were typed, which finds all that begins as the
 * word does. Its stem is still needed: a saved "ads" is stored as "ad". All
 * that either finds, today's search finds by the stem.
 */
export function queryForms(query: string): QueryTerm[] {
  const beginnings = new Map<string, string>();
  for (const word of queryText(query).match(WORD) ?? []) {
    const typed = Array.from(lowerWord(word));
    if (typed.length < SHORTEST_BEGINNING) continue;
    for (const stem of toLexemes(word).keys()) {
      if (Array.from(stem).length < SHORTEST_BEGINNING && !beginnings.has(stem)) beginnings.set(stem, typed.slice(0, SHORTEST_BEGINNING).join(""));
    }
  }
  return queryTerms(query).map((stem) => ({ stem, other: beginnings.get(stem) ?? stem }));
}
