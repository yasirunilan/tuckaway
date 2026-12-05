import { EnrichError } from "../errors";
import type { Enricher } from "./types";

export const FALLBACK_TITLE_CHARS = 80;

export const enrichNote: Enricher = async (item) => {
  const note = item.userNote?.trim();
  // The database requires a note to have text, so this means the row changed
  // shape under us. Trying again would not help.
  if (!note) throw new EnrichError("item_missing", false);

  const firstLine = note.split("\n", 1)[0].trim().slice(0, FALLBACK_TITLE_CHARS);
  return {
    input: { kind: "text", text: note },
    embedText: note,
    fallback: { title: firstLine, itemType: "note" },
  };
};
