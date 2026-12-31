import type { ListItem, TitleSource } from "@/lib/items/summary";

// What a search reply holds, for the server that writes it and the browser
// that reads it. A result is a home list row plus why it matched. Nothing
// here is an excerpt, a score or a piece of the matched text.

/** The fields a keyword can match in, in the order the reason line names them after the title. */
export const MATCH_FIELDS = ["title", "note", "description", "text", "link"] as const;
export type MatchField = (typeof MATCH_FIELDS)[number];

export type SearchItem = ListItem & {
  /** Where the row's title text came from, so the reason line does not repeat what the title shows. */
  titleFrom: TitleSource;
  match: {
    /** Where a typed word was found. Empty for a row found by meaning alone. */
    in: MatchField[];
    /** The row is close in meaning to the query. Only ever true when an embedding model answered. */
    meaning: boolean;
    /** The row was found by meaning alone, and only just: its similarity is under the close mark (USE-92). */
    loose: boolean;
  };
};

/** At most `RESULT_LIMIT` rows, best first. `more` says that further rows matched and are not shown. */
export type SearchPage = { items: SearchItem[]; more: boolean };

export const RESULT_LIMIT = 50;
