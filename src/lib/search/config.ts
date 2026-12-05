// The three settings of the meaning half of search. They matter only when an
// embedding model is set; keyword search has no settings.

export type SearchSettings = {
  /** A meaning match must be at least this similar (cosine, 0 to 1) to count. */
  minSimilarity: number;
  /** Query embeddings one user may cause in a day. 0 switches them off. */
  dailyEmbedCap: number;
  /** How long a search waits for the embedding before it goes on without it. */
  embedTimeoutMs: number;
};

// The floor and the timeout were measured with openai/text-embedding-3-small
// (USE-27, see docs/ARCHITECTURE.md section 4). The right floor differs from
// model to model and must be measured again when the model changes.
export const DEFAULT_SEARCH_SETTINGS: SearchSettings = { minSimilarity: 0.3, dailyEmbedCap: 1000, embedTimeoutMs: 2500 };

export const SEARCH_LIMITS = {
  embedTimeoutMs: { min: 100, max: 5000 },
  dailyEmbedCap: { max: 1_000_000 },
} as const;

export class SearchConfigError extends Error {
  constructor() {
    super(
      "SEARCH_MIN_SIMILARITY must be a number from 0 to 1; SEARCH_DAILY_EMBED_CAP a whole number from 0 to 1000000; SEARCH_EMBED_TIMEOUT_MS a whole number from 100 to 5000.",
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
  return {
    minSimilarity: read(env.SEARCH_MIN_SIMILARITY, DECIMAL, DEFAULT_SEARCH_SETTINGS.minSimilarity, 0, 1),
    dailyEmbedCap: read(env.SEARCH_DAILY_EMBED_CAP, WHOLE, DEFAULT_SEARCH_SETTINGS.dailyEmbedCap, 0, SEARCH_LIMITS.dailyEmbedCap.max),
    embedTimeoutMs: read(env.SEARCH_EMBED_TIMEOUT_MS, WHOLE, DEFAULT_SEARCH_SETTINGS.embedTimeoutMs, SEARCH_LIMITS.embedTimeoutMs.min, SEARCH_LIMITS.embedTimeoutMs.max),
  };
}
