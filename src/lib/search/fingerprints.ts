import "server-only";

import type { AccountKey, SearchField } from "@/lib/crypto";

import { headTerms, ownTerms, queryTerms, textTerms, type Term } from "./words";

// Word fingerprints (USE-138, decision 129): what word search stores and
// compares in place of words. Each is a keyed hash of a field and a word
// stem, made with the account's own key (src/lib/crypto/account-key.ts), so
// the database sees only numbers. Built and tested, not switched on: USE-137
// stores them and makes the app's search use them.

/** Sorted, each number once: the order words come in would tell more about the text. */
function stored(key: AccountKey, terms: Term[]): number[] {
  const numbers = new Set(terms.map(({ field, stem }) => key.fingerprint(field, stem)));
  return [...numbers].sort((a, b) => a - b);
}

/** `items.own_words`. */
export function ownWords(key: AccountKey, fields: Parameters<typeof ownTerms>[0]): number[] {
  return stored(key, ownTerms(fields));
}

/** `item_content.head_words`. `title` and `tags` are those shown: the owner's over the AI's. */
export function headWords(key: AccountKey, fields: Parameters<typeof headTerms>[0]): number[] {
  return stored(key, headTerms(fields));
}

/** `item_content.text_words`. */
export function textWords(key: AccountKey, text: string | null): number[] {
  return stored(key, textTerms(text));
}

/** A query as `search_sealed_items` takes it: in each field, one fingerprint for each of its terms, at most 12, in one order. */
export type QueryWords = Record<SearchField, number[]>;

export function queryWords(key: AccountKey, query: string): QueryWords {
  const terms = queryTerms(query);
  const inField = (field: SearchField) => terms.map((stem) => key.fingerprint(field, stem));
  return { title: inField("title"), about: inField("about"), text: inField("text"), note: inField("note"), link: inField("link") };
}
