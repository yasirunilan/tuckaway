import { cutText } from "@/lib/text";

import { EnrichError } from "../errors";
import type { Enricher } from "./types";

export const FALLBACK_TITLE_CHARS = 80;

export const enrichNote: Enricher = async (item) => {
  const note = item.userNote?.trim();
  // A note of nothing but spaces has nothing to describe, and trying again
  // would not help. Capture should refuse such a note in the first place.
  if (!note) throw new EnrichError("empty_note", false);

  const firstLine = cutText(note.split("\n", 1)[0].trim(), FALLBACK_TITLE_CHARS);
  return {
    // Introduced to the model as a note, so it is not read as a web page.
    input: { kind: "text", source: "note", text: note },
    embedText: note,
    fallback: { title: firstLine, itemType: "note" },
  };
};
