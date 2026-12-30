import { z } from "zod";

import { byWorkerOrPage } from "./ask-worker";
import { browserCaches } from "./inbox";
import { dismissRecord, isAccountId, isRecordOver, isShareId, keptOf, SHARE_CACHE } from "./store";

// What home and Settings show of the shares this phone keeps to be saved later
// (USE-402, decision 201): how many wait, and which ended without being saved.
// Read from this phone, never from the server, and only for the account the
// page was drawn for. Nothing keeps a share yet; this is live first, so that
// none can end without a word.

export const SHARE_KINDS = ["link", "note", "image"] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

/**
 * Why a kept share ended without being saved. `deleted`: it was saved, and the
 * item deleted since, so it has no line. `account_changed`: another account
 * signed in on this phone while it waited.
 */
export const END_CAUSES = ["expired", "daily_limit", "item_limit", "storage_full", "refused", "too_large", "unreadable", "deleted", "account_changed", "other"] as const;
export type EndCause = (typeof END_CAUSES)[number];

/** What became of a kept share, as the worker writes it: these fields and nothing that was shared. */
const recordSchema = z.object({
  id: z.string().refine(isShareId),
  account: z.string().refine(isAccountId),
  kind: z.enum(SHARE_KINDS),
  // Within what a date can hold, so that its line can always be drawn.
  sharedAt: z.number().min(0).max(8.64e15),
  state: z.enum(["saved", "ended"]),
  // One this version doesn't know has the line for any other reason.
  cause: z.enum(END_CAUSES).nullable().catch("other"),
  // Until when it is kept: 7 days from when the phone found that the share
  // couldn't be saved, or, for one that was saved, as long as the share could
  // have waited.
  until: z.number(),
  dismissed: z.boolean(),
});

export type ShareRecord = z.infer<typeof recordSchema>;

/** A share that ended without being saved: all that its line needs. */
export type EndedShare = { id: string; kind: ShareKind; sharedAt: number; cause: Exclude<EndCause, "deleted"> };

/** What this phone keeps for one account, as home and Settings show it. */
export type KeptShares = {
  /** How many shares wait to be saved. */
  waiting: number;
  /** Those that ended without being saved and aren't dismissed, the newest first. */
  ended: readonly EndedShare[];
};

export const NOTHING_KEPT: KeptShares = { waiting: 0, ended: [] };

export const isNothingKept = (kept: KeptShares) => kept.waiting === 0 && kept.ended.length === 0;

// The lines dismissed in this document: one doesn't come back when home reads
// the phone again before its record says so.
const dismissedHere = new Set<string>();

function recordsOf(records: ReadonlyMap<string, unknown>): ShareRecord[] {
  return [...records].flatMap(([id, stored]) => {
    const parsed = recordSchema.safeParse(stored);
    return parsed.success && parsed.data.id === id ? [parsed.data] : [];
  });
}

async function read(account: string): Promise<{ waiting: number; records: ShareRecord[] }> {
  try {
    const storage = browserCaches();
    // Looked for first: opening it would make it.
    if (!storage || !(await storage.has(SHARE_CACHE))) return { waiting: 0, records: [] };
    const { waiting, records } = await keptOf(await storage.open(SHARE_CACHE), account);
    return { waiting, records: recordsOf(records) };
  } catch {
    // Nothing to show. The next showing of the page reads it again.
    return { waiting: 0, records: [] };
  }
}

/** What this phone keeps for `account`. Never another account's. */
export async function readKept(account: string, now: number): Promise<KeptShares> {
  const { waiting, records } = await read(account);
  const ended = records.flatMap(({ id, kind, sharedAt, state, cause, until, dismissed }): EndedShare[] => {
    if (state !== "ended" || cause === "deleted" || dismissed || dismissedHere.has(id) || isRecordOver({ until }, now)) return [];
    return [{ id, kind, sharedAt, cause: cause ?? "other" }];
  });
  return { waiting, ended: ended.sort((one, other) => other.sharedAt - one.sharedAt) };
}

/** Those of `ids` that this phone's records say were saved for `account`. */
export async function savedOf(account: string, ids: ReadonlySet<string>): Promise<string[]> {
  const { records } = await read(account);
  return records.filter(({ id, state }) => state === "saved" && ids.has(id)).map(({ id }) => id);
}

/** The person dismissed this share's line: it never shows again. */
export function dismissShare(id: string): Promise<void> {
  dismissedHere.add(id);
  return byWorkerOrPage({ type: "dismiss", id }, (cache) => dismissRecord(cache, id));
}

/** For tests: forget which lines were dismissed in this document. */
export function resetDismissed(): void {
  dismissedHere.clear();
}
