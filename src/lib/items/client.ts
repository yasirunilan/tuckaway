import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { parseBudgetStatus } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import { readSlowDown, type SlowDown } from "@/lib/limits/slow-down";

import { safeImageRoute } from "./image-url";
import type { ItemsPage, ListItem } from "./summary";

// "Show more", from the browser. The reply is checked field by field before
// it reaches the list, so the list only ever holds the shapes it draws.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

const KINDS = ["link", "image", "note"];
const STATUSES = ["pending", "ready", "failed"];
const TIMEOUT_MS = 15_000;

/** One row of a reply, checked field by field, or null when it is not a row. Search results are read with it too. */
export function toItem(value: unknown): ListItem | null {
  if (value === null || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== "string" || typeof item.title !== "string" || typeof item.createdAt !== "string") return null;
  if (typeof item.kind !== "string" || !KINDS.includes(item.kind)) return null;
  if (typeof item.status !== "string" || !STATUSES.includes(item.status)) return null;
  const row = { id: item.id, kind: item.kind as ListItem["kind"], status: item.status as ListItem["status"], notAnalyzed: item.notAnalyzed === true, createdAt: item.createdAt };
  // A row whose content can't be read (USE-136) keeps nothing of its
  // content, whatever else the reply holds: no title, site or picture.
  if (item.unreadable === true) return { ...row, title: "", site: null, thumbUrl: null, unreadable: true };
  return {
    ...row,
    title: item.title,
    site: typeof item.site === "string" ? item.site : null,
    // A picture is loaded only from its own item's image route.
    thumbUrl: safeImageRoute(item.thumbUrl, item.id),
    unreadable: false,
  };
}

export type MoreResult =
  /** `budget`: the daily AI ceiling as the server last saw it, when the page holds a waiting row (USE-38). */
  | (ItemsPage & { budget?: BudgetStatus })
  /** The session is gone: trying again cannot help. */
  | "signed_out"
  /** The session now belongs to another account than the page was drawn for. Nothing may be drawn. */
  | "account_changed"
  /** Turned away for the account's request limits (USE-116). */
  | { slowDown: SlowDown }
  /** It could not be loaded. */
  | null;

/**
 * The page after `cursor`, for `owner`: the account this page was drawn for.
 * The request names that account so the server can refuse it when the session
 * has become someone else's, and the reply is checked for the same account
 * before a single row is handed on. Never throws.
 */
export async function fetchMore(fetcher: Fetcher, cursor: string, owner: string): Promise<MoreResult> {
  try {
    const response = await fetcher(`/api/items?cursor=${encodeURIComponent(cursor)}`, {
      headers: { accept: "application/json", [PAGE_ACCOUNT_HEADER]: owner },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) return "signed_out";
    if (response.status === 409) {
      const refusal = (await response.json().catch(() => null)) as { error?: unknown } | null;
      return refusal?.error === "account_changed" ? "account_changed" : null;
    }
    const slowDown = await readSlowDown(response, Date.now());
    if (slowDown) return { slowDown };
    if (response.status !== 200) return null;
    const body = (await response.json()) as { items?: unknown; nextCursor?: unknown; owner?: unknown; budget?: unknown } | null;
    if (!body) return null;
    // Rows for anyone but this page's account are not looked at, let alone drawn.
    if (body.owner !== owner) return "account_changed";
    if (!Array.isArray(body.items)) return null;
    const items: ListItem[] = [];
    for (const value of body.items) {
      const item = toItem(value);
      if (!item) return null;
      items.push(item);
    }
    const budget = parseBudgetStatus(body.budget);
    return { items, nextCursor: typeof body.nextCursor === "string" ? body.nextCursor : null, ...(budget ? { budget } : {}) };
  } catch {
    return null;
  }
}
