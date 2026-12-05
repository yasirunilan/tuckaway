import type { ItemsPage, ListItem } from "./summary";
import { safeStorageUrl } from "./url";

// "Show more", from the browser. The reply is checked field by field before
// it reaches the list, so the list only ever holds the shapes it draws.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

const KINDS = ["link", "image", "note"];
const STATUSES = ["pending", "ready", "failed"];
const TIMEOUT_MS = 15_000;

function toItem(value: unknown, storageBase: string): ListItem | null {
  if (value === null || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== "string" || typeof item.title !== "string" || typeof item.createdAt !== "string") return null;
  if (typeof item.kind !== "string" || !KINDS.includes(item.kind)) return null;
  if (typeof item.status !== "string" || !STATUSES.includes(item.status)) return null;
  return {
    id: item.id,
    kind: item.kind as ListItem["kind"],
    status: item.status as ListItem["status"],
    title: item.title,
    site: typeof item.site === "string" ? item.site : null,
    notAnalyzed: item.notAnalyzed === true,
    createdAt: item.createdAt,
    // An image is loaded only from this app's own storage.
    thumbUrl: safeStorageUrl(item.thumbUrl, storageBase),
  };
}

/**
 * The page after `cursor`. `signed_out` when the session is gone, so trying
 * again cannot help; null when it could not be loaded. Never throws.
 */
export async function fetchMore(fetcher: Fetcher, cursor: string, storageBase: string): Promise<ItemsPage | "signed_out" | null> {
  try {
    const response = await fetcher(`/api/items?cursor=${encodeURIComponent(cursor)}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) return "signed_out";
    if (response.status !== 200) return null;
    const body = (await response.json()) as { items?: unknown; nextCursor?: unknown } | null;
    if (!body || !Array.isArray(body.items)) return null;
    const items: ListItem[] = [];
    for (const value of body.items) {
      const item = toItem(value, storageBase);
      if (!item) return null;
      items.push(item);
    }
    return { items, nextCursor: typeof body.nextCursor === "string" ? body.nextCursor : null };
  } catch {
    return null;
  }
}
