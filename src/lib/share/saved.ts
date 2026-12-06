import { toListItem, type ListItem } from "@/lib/items/summary";

import type { Interpretation } from "./interpret";

/** The row the page shows once the server has confirmed the save, as home would show it. */
export function savedRow(what: Extract<Interpretation, { kind: "link" | "note" | "image" }>, id: string, createdAt: string, skipAi: boolean | null, previewUrl: string | null): ListItem {
  return toListItem(
    {
      id,
      kind: what.kind,
      status: skipAi ? "ready" : "pending",
      sourceUrl: what.kind === "link" ? what.url : null,
      note: what.kind === "note" ? what.note : null,
      skipAi: skipAi === true,
      createdAt,
      title: null,
    },
    what.kind === "image" ? previewUrl : null,
  );
}
