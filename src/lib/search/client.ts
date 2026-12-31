import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { readSessionBusy } from "@/lib/auth/session-busy";
import { toItem } from "@/lib/items/client";
import { readSlowDown, type SlowDown } from "@/lib/limits/slow-down";

import { MATCH_FIELDS, RESULT_LIMIT, type MatchField, type SearchItem, type SearchPage } from "./types";

// One search, from the browser. The query goes in the request body and
// nowhere else: not in the address, not in storage. The reply is checked
// field by field before it reaches the screen, so the screen only ever holds
// the shapes it draws.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 15_000;
const TITLE_SOURCES = ["title", "link", "note", "kind"] as const;

function toSearchItem(value: unknown): SearchItem | null {
  const item = toItem(value);
  if (!item) return null;
  const { titleFrom, match } = value as { titleFrom?: unknown; match?: { in?: unknown; meaning?: unknown; loose?: unknown } | null };
  const from = TITLE_SOURCES.find((source) => source === titleFrom);
  if (!from || match === null || typeof match !== "object" || !Array.isArray(match.in)) return null;
  const found: unknown[] = match.in;
  // Known reasons only, in the fixed order. Anything else in the list is dropped.
  const fields = MATCH_FIELDS.filter((field: MatchField) => found.includes(field));
  return { ...item, titleFrom: from, match: { in: fields, meaning: match.meaning === true, loose: match.loose === true } };
}

export type SearchResult =
  | SearchPage
  /** The session is gone: trying again cannot help. */
  | "signed_out"
  /** The session now belongs to another account than the page was drawn for. Nothing may be drawn. */
  | "account_changed"
  /** The caller gave the search up. There is nothing to show for it. */
  | "aborted"
  /** Too many searches for now, or for today (USE-116). */
  | { slowDown: SlowDown }
  /** Tuckaway is busy (USE-162): the same search can be sent again. */
  | "session_busy"
  /** It did not work. */
  | null;

/**
 * Search for `query` as `owner`: the account this page was drawn for. The
 * request names that account so the server can refuse it when the session
 * has become someone else's, and the reply is checked for the same account
 * before a single row is handed on. `signal` gives the search up, as when a
 * newer one replaces it. Never throws.
 */
export async function fetchSearch(fetcher: Fetcher, query: string, owner: string, signal: AbortSignal): Promise<SearchResult> {
  try {
    const response = await fetcher("/api/search", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", [PAGE_ACCOUNT_HEADER]: owner },
      body: JSON.stringify({ q: query }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
    if (response.status === 401) return "signed_out";
    const slowDown = await readSlowDown(response, Date.now());
    if (slowDown) return { slowDown };
    if (await readSessionBusy(response)) return "session_busy";
    if (response.status === 409) {
      const refusal = (await response.json().catch(() => null)) as { error?: unknown } | null;
      return refusal?.error === "account_changed" ? "account_changed" : null;
    }
    if (response.status !== 200) return null;
    const body = (await response.json()) as { items?: unknown; more?: unknown; owner?: unknown } | null;
    if (!body) return null;
    // Rows for anyone but this page's account are not looked at, let alone drawn.
    if (body.owner !== owner) return "account_changed";
    if (!Array.isArray(body.items) || body.items.length > RESULT_LIMIT) return null;
    const items: SearchItem[] = [];
    for (const value of body.items) {
      const item = toSearchItem(value);
      if (!item) return null;
      items.push(item);
    }
    return { items, more: body.more === true };
  } catch {
    return signal.aborted ? "aborted" : null;
  }
}
