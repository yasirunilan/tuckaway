import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { readSessionBusy } from "@/lib/auth/session-busy";
import { parseBudgetStatus } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import type { ImportBacklog } from "@/lib/import/backlog";
import { parseDataBudget, type DataBudget } from "@/lib/limits/data-budget";
import { readSlowDown, type SlowDown } from "@/lib/limits/slow-down";

import { safeSmallImageRoute } from "./image-url";
import { readsOn, type ListState } from "./list-state";
import { UNREADABLE_TITLE, withinTitleLength, type ItemsPage, type ListItem } from "./summary";

// "Show more", and home shown again (USE-154), from the browser. The reply is
// checked field by field before it reaches the list, so the list only ever
// holds the shapes it draws.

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
  // content, whatever else the reply holds: no title, site or picture. Its
  // heading is the fixed words.
  if (item.unreadable === true) return { ...row, title: "", site: null, thumbUrl: null, unreadable: true, heading: UNREADABLE_TITLE };
  return {
    ...row,
    title: item.title,
    site: typeof item.site === "string" ? item.site : null,
    // A picture is loaded only from its own item's small copy (USE-115):
    // never the original, which only the item page shows.
    thumbUrl: safeSmallImageRoute(item.thumbUrl, item.id),
    unreadable: false,
    // Words within the row's own bound, or none: the item page's first frame
    // then draws the title bar (USE-313).
    heading: typeof item.heading === "string" && item.heading.trim() !== "" && withinTitleLength(item.heading) ? item.heading : null,
  };
}

/**
 * One page, as the server sent it. `budget`: the daily AI ceiling as the
 * server last saw it, in the first page and in one that holds a waiting row
 * (USE-38). `importBacklog`, in the first page only: imported images waiting
 * to be read (USE-24), or null for none. Left out when it could not be read.
 * `dataBudget`: the image allowance (USE-166), in every page. Left out when
 * the server could not read it or sent one that is not usable.
 */
export type LoadedPage = ItemsPage & { budget?: BudgetStatus; importBacklog?: ImportBacklog | null; dataBudget?: DataBudget };

export type MoreResult =
  | LoadedPage
  /** The session is gone: trying again cannot help. */
  | "signed_out"
  /** The session now belongs to another account than the page was drawn for. Nothing may be drawn. */
  | "account_changed"
  /** Turned away for the account's request limits (USE-116). */
  | { slowDown: SlowDown }
  /** Tuckaway is busy (USE-162): nothing was read, and the same page can be asked for again. */
  | "session_busy"
  /** It could not be loaded. */
  | null;

/**
 * The page after `cursor`, for `owner`: the account this page was drawn for.
 * The request names that account so the server can refuse it when the session
 * has become someone else's, and the reply is checked for the same account
 * before a single row is handed on. Never throws.
 */
export function fetchMore(fetcher: Fetcher, cursor: string, owner: string): Promise<MoreResult> {
  return fetchPage(fetcher, `/api/items?cursor=${encodeURIComponent(cursor)}`, owner);
}

/** The first page for `owner`, with what home loads beside it: what is saved now, for home shown again (USE-154). Otherwise as `fetchMore`. */
export function fetchFirst(fetcher: Fetcher, owner: string): Promise<MoreResult> {
  return fetchPage(fetcher, "/api/items", owner);
}

const isPage = (result: MoreResult): result is LoadedPage => result !== null && typeof result === "object" && "items" in result;

/**
 * The most pages home reads each time it is shown again, so that coming back
 * to a long list does not use up the account's request limits. The rows held
 * further down stay as they are (`withFirstPage`).
 */
const MOST_PAGES = 5;

/**
 * What is saved now, for home shown again with `held` (USE-154): the first
 * page, and those after it only as far as they are needed to join it to the
 * rows held, one after the other, as one long page. It reads on when
 * `readsOn` says so: more than a page was saved meanwhile, or the first
 * page's imported images say one has been read since the rows held were
 * (decision 214). Otherwise one request. All of it or none: with one
 * missing, home stays as it was left.
 */
export async function fetchAgain(fetcher: Fetcher, owner: string, held: ListState): Promise<MoreResult> {
  let read = await fetchFirst(fetcher, owner);
  for (let pages = 1; pages < MOST_PAGES; pages++) {
    if (!isPage(read) || read.nextCursor === null || !readsOn(held, owner, read)) return read;
    const next = await fetchMore(fetcher, read.nextCursor, owner);
    if (!isPage(next)) return next;
    read = { ...read, items: [...read.items, ...next.items], nextCursor: next.nextCursor };
  }
  return read;
}

/** An `importBacklog` field, checked: null for none, undefined when the reply holds none that can be used. */
function toBacklog(value: unknown): ImportBacklog | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object") return undefined;
  const { waiting, total, latest } = value as Record<string, unknown>;
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  return count(waiting) && count(total) && typeof latest === "string" ? { waiting, total, latest } : undefined;
}

async function fetchPage(fetcher: Fetcher, address: string, owner: string): Promise<MoreResult> {
  try {
    const response = await fetcher(address, {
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
    if (await readSessionBusy(response)) return "session_busy";
    if (response.status !== 200) return null;
    const body = (await response.json()) as { items?: unknown; nextCursor?: unknown; owner?: unknown; budget?: unknown; importBacklog?: unknown; dataBudget?: unknown } | null;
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
    const importBacklog = toBacklog(body.importBacklog);
    const dataBudget = parseDataBudget(body.dataBudget);
    return {
      items,
      nextCursor: typeof body.nextCursor === "string" ? body.nextCursor : null,
      ...(budget ? { budget } : {}),
      ...(dataBudget ? { dataBudget } : {}),
      ...(importBacklog !== undefined ? { importBacklog } : {}),
    };
  } catch {
    return null;
  }
}
