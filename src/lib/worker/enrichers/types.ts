import type { DescribeInput } from "@/lib/ai/adapter";

import type { WorkerItem } from "../queue";

/** What an enricher hands to the describe and embed steps. */
export type Enriched = {
  input: DescribeInput;
  /** Text the enricher read itself, such as page text. Stored for search. */
  extractedText?: string;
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
