import type { DescribeInput } from "@/lib/ai/adapter";

import type { ItemKind, WorkerItem } from "../queue";

/** What an enricher hands to the describe and embed steps. */
export type Enriched = {
  input: DescribeInput;
  /**
   * Text the enricher read itself, such as page text. Stored for search.
   * `null`: the enricher read the source and there was none, so nothing is
   * stored. Left out: the enricher does not read text, and the text the model
   * read out of the item (an image) is stored instead.
   */
  extractedText?: string | null;
  /** The item's own words, embedded together with the description. */
  embedText: string;
  /** Used when the model's reply is invalid twice, so the item is still usable. */
  fallback: { title: string; itemType: string };
};

/**
 * Turns one kind of item into describe input. An enricher either returns or
 * throws an `EnrichError` with a fixed code; it must pass `signal` to anything
 * slow, and must not put item content or URLs into an error.
 */
export type Enricher = (item: WorkerItem, context: { signal: AbortSignal }) => Promise<Enriched>;

/** One enricher per kind of item. A kind with no entry is never claimed. */
export type EnricherRegistry = Partial<Record<ItemKind, Enricher>>;
