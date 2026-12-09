// The four settings of the meaning half of search. They matter only when an
// embedding model is set; keyword search has no settings.

export type SearchSettings = {
  /** A meaning match must be at least this similar (cosine, 0 to 1) to count. */
  minSimilarity: number;
  /**
   * A meaning match this similar or more counts as much as an item holding
   * every word of the query (USE-42). Always above `minSimilarity`.
   */
  strongSimilarity: number;
  /** Query embeddings one user may cause in a day. 0 switches them off. */
  dailyEmbedCap: number;
  /** How long a search waits for the embedding before it goes on without it. */
  embedTimeoutMs: number;
};

// The floor and the timeout were measured with openai/text-embedding-3-small
// (USE-27, see docs/ARCHITECTURE.md section 4). The strong mark sits in the
// middle of the paraphrase similarities measured there (0.31 to 0.56). Both
// numbers differ from model to model and must be measured again when the
// model changes. The daily cap of 200 is the owner's number of 9 December 2026
// for many accounts (USE-117); it was 1,000 for one owner.
export const DEFAULT_SEARCH_SETTINGS: SearchSettings = { minSimilarity: 0.3, strongSimilarity: 0.45, dailyEmbedCap: 200, embedTimeoutMs: 2500 };

export const SEARCH_LIMITS = {
  embedTimeoutMs: { min: 100, max: 5000 },
  // The database counts at most 1,000 query embeddings a day per account
  // (record_search_embedding, USE-100): a cap above it could embed queries
  // it would not count.
  dailyEmbedCap: { max: 1000 },
} as const;

export class SearchConfigError extends Error {
  constructor() {
    super(
      "SEARCH_MIN_SIMILARITY must be a number from 0 to 1; SEARCH_STRONG_SIMILARITY a number from 0 to 1 above SEARCH_MIN_SIMILARITY; SEARCH_DAILY_EMBED_CAP a whole number from 0 to 1000; SEARCH_EMBED_TIMEOUT_MS a whole number from 100 to 5000.",
    );
    this.name = "SearchConfigError";
  }
}

const DECIMAL = /^(?:\d+\.?\d*|\.\d+)$/;
const WHOLE = /^\d{1,9}$/;

function read(value: string | undefined, shape: RegExp, fallback: number, min: number, max: number): number {
  const text = value?.trim() ?? "";
  if (text === "") return fallback;
  const number = shape.test(text) ? Number(text) : Number.NaN;
  if (!Number.isFinite(number) || number < min || number > max) throw new SearchConfigError();
  return number;
}

/** Blank means the default. A value outside its range is a configuration error, never a silent default. */
export function readSearchSettings(env: Record<string, string | undefined> = process.env): SearchSettings {
  const minSimilarity = read(env.SEARCH_MIN_SIMILARITY, DECIMAL, DEFAULT_SEARCH_SETTINGS.minSimilarity, 0, 1);
  const strongSimilarity = read(env.SEARCH_STRONG_SIMILARITY, DECIMAL, DEFAULT_SEARCH_SETTINGS.strongSimilarity, 0, 1);
  // The meaning part of the score is scaled over the gap between the two. With
  // no gap it could not be scaled, and a mark under the floor makes no sense.
  if (strongSimilarity <= minSimilarity) throw new SearchConfigError();
  return {
    minSimilarity,
    strongSimilarity,
    dailyEmbedCap: read(env.SEARCH_DAILY_EMBED_CAP, WHOLE, DEFAULT_SEARCH_SETTINGS.dailyEmbedCap, 0, SEARCH_LIMITS.dailyEmbedCap.max),
    embedTimeoutMs: read(env.SEARCH_EMBED_TIMEOUT_MS, WHOLE, DEFAULT_SEARCH_SETTINGS.embedTimeoutMs, SEARCH_LIMITS.embedTimeoutMs.min, SEARCH_LIMITS.embedTimeoutMs.max),
  };
}
