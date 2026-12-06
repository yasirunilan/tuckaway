import { toListItem, type ListItem } from "@/lib/items/summary";

import type { Interpretation } from "./interpret";

/**
 * Whether the saved item will be analyzed, from the capture endpoint's reply
 * when it says so, else null. The page sends no `skipAi`, so the owner's
 * setting decides (USE-25); until the reply carries it, null means the
 * current wording: it will be analyzed.
 */
export function skipAiOfReply(body: unknown): boolean | null {
  if (typeof body !== "object" || body === null) return null;
  const value = (body as { skipAi?: unknown }).skipAi;
  return typeof value === "boolean" ? value : null;
}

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
