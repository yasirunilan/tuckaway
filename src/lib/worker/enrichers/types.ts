import type { DescribeInput } from "@/lib/ai/adapter";
import type { ItemType } from "@/lib/ai/schema";

import type { FileRead, ItemKind, WorkerItem } from "../queue";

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
  /**
   * Links only: the address the fetcher finally reached, when it differs
   * from the saved one and passed the enricher's own check; otherwise null.
   * Stored with the item and searchable, never embedded or sent to a model.
   */
  finalUrl?: string | null;
  /** The item's own words, embedded together with the description. */
  embedText: string;
  /** Used when the model's reply is invalid twice, so the item is still usable. The type is one of the fixed list, as a reply's is. */
  fallback: { title: string; itemType: ItemType };
};

/** What every enricher is given. */
export type EnrichContext = { signal: AbortSignal };

/** What an enricher that reads a stored file is given as well. */
export type FileEnrichContext = EnrichContext & {
  /**
   * Read a stored file of this job's user, holding at most `maxBytes` in
   * memory. It is tied to the job: a path outside its user's folder comes
   * back as `refused` and is not read. Rejects when storage fails.
   */
  readFile: (path: string, maxBytes: number) => Promise<FileRead>;
};

/**
 * Turns one kind of item into describe input. An enricher either returns or
 * throws an `EnrichError` with a fixed code; it must pass `signal` to anything
 * slow, and must not put item content or URLs into an error.
 */
export type Enricher<Context extends EnrichContext = EnrichContext> = (item: WorkerItem, context: Context) => Promise<Enriched>;

/**
 * One enricher per kind of item. A kind with no entry is never claimed. The
 * worker offers every enricher the file reader; only one that asks for it in
 * its type can use it.
 */
export type EnricherRegistry = Partial<Record<ItemKind, Enricher<FileEnrichContext>>>;
