import "server-only";

import { openList, openText, sealedFromDatabase, SealedValueError, sealList, sealText, type AccountKey, type ListField, type SealedHex, type TextField } from "@/lib/crypto";
import { headWords, ownWords, textWords } from "@/lib/search/fingerprints";
import { effectiveTags } from "@/lib/items/corrections";
import { isUnreadable, openFields } from "@/lib/items/sealed-read";
import { TOKENIZER_VERSION } from "@/lib/search/words";

import { EnrichError } from "./errors";
import type { JobResult, WorkerItem } from "./queue";

// What an enrich job reads and stores of its item (USE-137). It reads the
// link and the note, opened with the account's own key. It stores the
// description and the final link sealed with that key, each bound to its
// field and the job's own item, and the words that find the item, as
// fingerprints made with it. Only `completeJob` in queue.ts stores.

/**
 * The item with its link and note opened, whichever form they are stored in:
 * one saved before USE-137 holds them readable. Throws `unreadable`, for
 * good, when one won't open: the same bytes won't open next time either, and
 * there is nothing to fetch or describe.
 */
export async function openItem(key: AccountKey, item: WorkerItem): Promise<WorkerItem> {
  // Nothing is written here for one that can't be read: the job's own line
  // in the log says it.
  const opened = await openFields(
    item.id,
    {
      sourceUrl: { field: "items.source_url", readable: item.sourceUrl, sealed: item.sourceUrlSealed },
      userNote: { field: "items.user_note", readable: item.userNote, sealed: item.userNoteSealed },
    },
    async () => key,
    () => {},
  );
  if (isUnreadable(opened)) throw new EnrichError("unreadable", false);
  return { ...item, sourceUrl: opened.sourceUrl, userNote: opened.userNote };
}

type Content = NonNullable<JobResult["content"]>;

/** `complete_enrich_job`'s arguments for one description, apart from the words that follow the owner's corrections. */
export type SealedDescription = {
  p_title_sealed: SealedHex<"item_content.title">;
  p_summary_sealed: SealedHex<"item_content.summary"> | null;
  p_item_type_sealed: SealedHex<"item_content.item_type">;
  p_tags_sealed: SealedHex<"item_content.tags">;
  p_extracted_text_sealed: SealedHex<"item_content.extracted_text"> | null;
  p_final_url_sealed: SealedHex<"items.final_url"> | null;
  p_model: string;
  p_own_words: number[];
  p_text_words: number[];
  p_words_version: number;
};

/** The description of item `itemId`, sealed, and its words. */
export function sealDescription(itemId: string, content: Content): SealedDescription {
  const { key, item } = content;
  return {
    p_title_sealed: sealText(key, "item_content.title", itemId, content.title),
    p_summary_sealed: content.summary === null ? null : sealText(key, "item_content.summary", itemId, content.summary),
    p_item_type_sealed: sealText(key, "item_content.item_type", itemId, content.itemType),
    // No tags is a list of none.
    p_tags_sealed: sealList(key, "item_content.tags", itemId, content.tags),
    p_extracted_text_sealed: content.extractedText === null ? null : sealText(key, "item_content.extracted_text", itemId, content.extractedText),
    p_final_url_sealed: content.finalUrl === null ? null : sealText(key, "items.final_url", itemId, content.finalUrl),
    p_model: content.model,
    // Made again for every kind: a link's follow the address it led to, and
    // an item saved before USE-137 has none yet.
    p_own_words: ownWords(key, { note: item.userNote, sourceUrl: item.sourceUrl, finalUrl: content.finalUrl }),
    p_text_words: textWords(key, content.extractedText),
    p_words_version: TOKENIZER_VERSION,
  };
}

/** What the owner changed about the item (USE-50). Null: not changed. */
export type OwnerValues = { title: string | null; tagsAdded: string[] | null; tagsRemoved: string[] | null };

/** The owner's columns of a content row, as the database API sends them. */
export type OwnerRow = { owner_title_sealed: string | null; owner_tags_added_sealed: string | null; owner_tags_removed_sealed: string | null };

/**
 * What the owner changed, opened. A value that won't open counts as not
 * changed: it decides only which words find the item, and the app already
 * shows such an item as one that can't be shown.
 */
export function openOwnerValues(key: Content["key"], itemId: string, row: OwnerRow | null): OwnerValues {
  const open = <Value>(sealed: string | null | undefined, read: (bytes: Uint8Array) => Value): Value | null => {
    const bytes = sealedFromDatabase(sealed);
    if (!bytes) return null;
    try {
      return read(bytes);
    } catch (error) {
      if (error instanceof SealedValueError) return null;
      throw error;
    }
  };
  const text = (field: TextField) => (bytes: Uint8Array) => openText(key, field, itemId, bytes);
  const list = (field: ListField) => (bytes: Uint8Array) => openList(key, field, itemId, bytes);
  return {
    title: open(row?.owner_title_sealed, text("item_content.owner_title")),
    tagsAdded: open(row?.owner_tags_added_sealed, list("item_content.owner_tags_added")),
    tagsRemoved: open(row?.owner_tags_removed_sealed, list("item_content.owner_tags_removed")),
  };
}

/** The words of the title and tags as shown, with the owner's corrections, and of the summary. */
export function shownWords(content: Content, owner: OwnerValues): number[] {
  return headWords(content.key, {
    title: owner.title ?? content.title,
    summary: content.summary,
    tags: effectiveTags(content.tags, owner.tagsAdded, owner.tagsRemoved),
  });
}
