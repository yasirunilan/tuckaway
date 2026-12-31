import type { ItemDetail } from "@/lib/items/detail";
import { showsSharedTitle } from "@/lib/items/shared-title";
import { toListItem, type ListItem, unreadableListItem } from "@/lib/items/summary";

import type { Interpretation } from "./interpret";

/**
 * The row the page shows once the server has confirmed the save, as home
 * would show it. `titleSent`: the save sent a link's shared title, so the
 * link keeps it, and one saved "don't analyze" shows it at once (USE-261).
 */
export function savedRow(
  what: Extract<Interpretation, { kind: "link" | "note" | "image" }>,
  id: string,
  createdAt: string,
  skipAi: boolean | null,
  previewUrl: string | null,
  titleSent: boolean,
): ListItem {
  const status = skipAi ? "ready" : "pending";
  const shown = showsSharedTitle({ kind: what.kind, status, skipAi: skipAi === true, readFailure: null, titleSealed: null, ownerTitleSealed: null });
  return toListItem(
    {
      id,
      kind: what.kind,
      status,
      sourceUrl: what.kind === "link" ? what.url : null,
      note: what.kind === "note" ? what.note : null,
      skipAi: skipAi === true,
      createdAt,
      title: null,
      sharedTitle: what.kind === "link" && titleSent && shown ? what.sharedTitle : null,
    },
    what.kind === "image" ? previewUrl : null,
  );
}

/** The row of an item the share worker saved (USE-404), read back by its id: the page may hold nothing of the share by then. */
export function savedItemRow(item: ItemDetail): ListItem {
  if (item.unreadable) return unreadableListItem(item);
  const { id, kind, status, url: sourceUrl, note, skipAi, createdAt, title, sharedTitle } = item;
  return toListItem({ id, kind, status, sourceUrl, note, skipAi, createdAt, title, sharedTitle }, item.image?.url ?? null);
}
