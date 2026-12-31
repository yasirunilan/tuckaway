import { showsSharedTitle } from "@/lib/items/shared-title";
import { toListItem, type ListItem } from "@/lib/items/summary";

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
