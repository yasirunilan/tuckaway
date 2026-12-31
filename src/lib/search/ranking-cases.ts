// A fixed, made-up set of items and queries that shows how search orders
// keyword and meaning matches together (USE-42). The database tests seed these
// notes with the fake model's vectors and check the exact order;
// ranking-cases.test.ts pins the fake model's similarities, so a change to the
// fake model or to these words fails there first, with a clear message.
//
// The fake model reads a few words as others ("purchase" as "buy", "film" as
// "movie", "automobile" as "car"). The database does not: "automobile" stems
// to `automobil`, not `car`. So a short note made of synonyms of the query's
// words is a strong meaning match that holds none of the query's words.

/** The floor and the strong mark the cases are written for. */
export const RANKING_FLOOR = 0.3;
export const RANKING_STRONG = 0.45;

/** The close mark: halfway between the floor and the strong mark, never above the strong mark (USE-92). */
export const closeMark = (floor: number, strong: number) => Math.min(floor + Math.max(strong - floor, 0.01) / 2, strong);

export type RankingItem = {
  name: string;
  note: string;
  /** How many of the query's words the note holds, as the database counts them. */
  words: number;
  /** The fake model's cosine similarity between the note and the query. */
  similarity: number;
};

export type RankingCase = {
  query: string;
  /** How many terms the database makes of the query. */
  terms: number;
  items: RankingItem[];
  /** The order with the query's vector, by name. */
  order: string[];
  /** The order reciprocal rank fusion (k = 60) gave, before USE-42. */
  oldOrder: string[];
  /** The order with no vector: keyword matches only. */
  keywordOrder: string[];
  /** The reasons each returned item gives. */
  matched: Record<string, string[]>;
};

export const PURCHASE_CAR_SATURDAY: RankingCase = {
  query: "purchase car saturday",
  terms: 3,
  items: [
    { name: "full", note: "purchase the car on saturday at the dealership, bring trade-in papers", words: 3, similarity: 0.463 },
    { name: "strong", note: "buy automobile", words: 0, similarity: 0.816 },
    { name: "bothWeak", note: "saturday yoga class", words: 1, similarity: 0.333 },
    { name: "weak", note: "saturday farmers market flyer", words: 1, similarity: 0.289 },
    { name: "off", note: "tidy the garden shed", words: 0, similarity: 0 },
  ],
  order: ["full", "strong", "bothWeak", "weak"],
  oldOrder: ["full", "bothWeak", "strong", "weak"],
  keywordOrder: ["full", "bothWeak", "weak"],
  matched: { full: ["note", "meaning"], strong: ["meaning"], bothWeak: ["note", "meaning"], weak: ["note"] },
};

// The symptom the USE-27 live check found: one common word ("home") put an
// item above the one the query was really about, found by meaning.
export const FILM_HOME: RankingCase = {
  query: "film home",
  terms: 2,
  items: [
    { name: "target", note: "movie list", words: 0, similarity: 0.5 },
    { name: "weak", note: "home insurance renewal letter from the bank", words: 1, similarity: 0.267 },
  ],
  order: ["target", "weak"],
  oldOrder: ["weak", "target"],
  keywordOrder: ["weak"],
  matched: { target: ["meaning"], weak: ["note"] },
};

export const RANKING_CASES: readonly RankingCase[] = [PURCHASE_CAR_SATURDAY, FILM_HOME];

/**
 * A row found by meaning alone is loose under the close mark, 0.375 here
 * (USE-92). It has no order from before USE-42, so it is not one of
 * RANKING_CASES. The three meaning-only notes hold "doctor", which the fake
 * model reads "physician" as, and the last two rows show what is never loose:
 * an item holding one of the words, however far its meaning, and one under the
 * floor, which isn't found.
 */
export const LOOSE_MEANING: Omit<RankingCase, "oldOrder"> = {
  query: "physician appointment",
  terms: 2,
  items: [
    { name: "strong", note: "doctor fees", words: 0, similarity: 0.5 },
    { name: "close", note: "doctor opening hours", words: 0, similarity: 0.408 },
    { name: "loose", note: "doctor recommended these stretches", words: 0, similarity: 0.354 },
    { name: "word", note: "appointment with the plumber", words: 1, similarity: 0.354 },
    { name: "under", note: "which doctor did grandma like best there", words: 0, similarity: 0.267 },
  ],
  order: ["strong", "word", "close", "loose"],
  keywordOrder: ["word"],
  matched: { strong: ["meaning"], word: ["note", "meaning"], close: ["meaning"], loose: ["meaning", "loose"] },
};

/**
 * The score `search_sealed_items` gives an item: the share of the query's terms it
 * holds, plus its similarity scaled from 0 at the floor to 1 at the strong
 * mark. An item under the floor is not on the meaning list and gets no
 * meaning part.
 */
export function rankingScore(words: number, terms: number, similarity: number | null, floor = RANKING_FLOOR, strong = RANKING_STRONG): number {
  const keyword = terms > 0 ? words / terms : 0;
  const meaning = similarity === null || similarity < floor ? 0 : Math.min(Math.max((similarity - floor) / (strong - floor), 0), 1);
  return keyword + meaning;
}
