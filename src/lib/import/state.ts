// The state of one import on the device (USE-24): each file's state, the
// counts the screen shows, and the rules for pausing, stopping and trying
// again. Pure functions only; the driver (run.ts) does the work and the
// screen draws what is here. Wording is in docs/DESIGN.md, "Screenshot import".

import type { ImportDay, ImportStop, LimitRefusal } from "@/lib/limits/limits";

/** Why a file could not be imported. `rejected` is a refusal that the same request would get again. */
export type FailReason = "unsupported_type" | "too_large" | "failed" | "server" | "refused" | "rejected";

export const REASON_TEXT: Record<FailReason, string> = {
  unsupported_type: "Not a JPEG, PNG or WebP image",
  too_large: "Too large, or this device couldn't open it",
  failed: "Connection lost while uploading",
  server: "Something went wrong on our side",
  refused: "Couldn't be saved",
  rejected: "Couldn't be saved",
};

/** "Try again" sends these again. The others would get the same answer. */
export function canRetry(reason: FailReason | null): boolean {
  return reason === "failed" || reason === "server" || reason === "refused";
}

/**
 * `held`: not sent in this visit, because the account's limits leave room for
 * fewer (USE-102). It is "not imported" in the device's record, like a file
 * still waiting, so choosing the same images later carries it on.
 */
export type EntryState = "waiting" | "preparing" | "uploading" | "saved" | "failed" | "held";

/**
 * One chosen file. The name, size and last-modified time are what the device
 * knows of the file, kept to match it when the same images are chosen again;
 * none of them is ever sent to the server. The item id is chosen once, here,
 * so every try of this file, in this visit or a later one, is the same save.
 */
export type Entry = {
  name: string;
  size: number;
  lastModified: number;
  itemId: string;
  state: EntryState;
  reason: FailReason | null;
  /** When it failed, in the order failures happened, so rows are added at the bottom of a list and never move. */
  failedOrder: number | null;
};

/**
 * - `offline`: the browser went offline, or three files in a row lost their
 *   connection. It carries on by itself when the browser is back online.
 * - `signed_out`: the session ended. Nothing more is sent.
 * - `account_changed`: the tab is now signed in to another account. Stopped.
 * - `limited`: one of the account's limits stopped it (USE-102), as planned
 *   before it started or part of the way. Nothing more is sent, and the rest
 *   stays in the device's record to carry on later. `Batch.limit` says which.
 */
export type Phase = "running" | "paused" | "offline" | "signed_out" | "account_changed" | "cancelled" | "finished" | "limited";

export type Batch = {
  importId: string;
  /** The batch's "don't analyze", as the server set it when the import started. */
  skipAi: boolean;
  /**
   * The batch started analyzed, and the owner's "Don't analyze new items"
   * has since turned it to "don't analyze" (USE-54). The rest is not read.
   */
  analysisStopped: boolean;
  /** When the import started, in ms. */
  createdAt: number;
  entries: Entry[];
  phase: Phase;
  /** Files that ended `failed` one after another, most recent last. */
  streak: number[];
  nextFailedOrder: number;
  /** The limit that stopped the import, once it is `limited`. */
  limit: ImportStop | null;
  /**
   * Lanes waiting out a minute of too many requests (USE-116) before they
   * send again. The import carries on by itself; the screen says so.
   */
  waiting: number;
  /**
   * Tuckaway is busy (USE-162): a lane is waiting to send the same file again,
   * and the screen says why. It stays set across the waits and goes when the
   * import moves again (a file saved or failed, or the import stopped), so the
   * wait is said once.
   */
  busy: boolean;
  /** The limit that holds the `held` files back, named when the files sent before them are done. */
  plannedStop: LimitRefusal | null;
  /**
   * Today's room for imports as the page planned with it when this visit
   * started (USE-189), for the words at the end: the cap's numbers, and
   * whether the import was planned to use exactly what imports had left.
   * Null when the page had no limits to plan with, or nothing of the day is
   * kept from imports. The device's record does not keep it.
   */
  day: ImportDay | null;
};

/**
 * Room for fewer files than the import holds (USE-102): only the first
 * `room` files still to send are sent in this visit, and `stop` is the limit
 * the end state then names.
 */
export type Plan = { room: number; stop: LimitRefusal };

export type BatchAction =
  | { type: "preparing" | "uploading" | "saved" | "requeue"; index: number }
  | { type: "failed"; index: number; reason: FailReason }
  /** A save of this file was refused by one of the account's limits: it was not saved, and the import stops. */
  | { type: "limit"; index: number; stop: ImportStop }
  /** A lane starts, or ends, waiting out a minute of too many requests (USE-116). */
  | { type: "wait" | "waited" }
  /** This device's record of the import was read again, before it is carried on: what another tab saved meanwhile is saved here too (USE-155). */
  | { type: "recorded"; saved: ReadonlySet<string> }
  /** A lane waits because Tuckaway is busy (USE-162), to send the same file again. */
  | { type: "busy" }
  | { type: "pause" | "resume" | "offline" | "online" | "signed_out" | "account_changed" | "cancel" | "retry" | "analysis_stopped" };

/** After this many files in a row lose their connection, the import pauses instead of failing the rest. */
export const CONNECTION_STREAK = 3;

export function newBatch(
  importId: string,
  skipAi: boolean,
  createdAt: number,
  entries: Entry[],
  analysisStopped = false,
  plan: Plan | null = null,
  day: ImportDay | null = null,
): Batch {
  let room = plan?.room ?? Infinity;
  // The first files to send, in the import's order, take the room; the rest wait for another day.
  const planned = entries.map((entry) => {
    if (entry.state !== "waiting") return entry;
    if (room > 0) {
      room -= 1;
      return entry;
    }
    return { ...entry, state: "held" as const };
  });
  return {
    importId,
    skipAi,
    analysisStopped: analysisStopped && !skipAi,
    createdAt,
    entries: planned,
    phase: "running",
    streak: [],
    nextFailedOrder: 0,
    limit: null,
    waiting: 0,
    busy: false,
    plannedStop: plan?.stop ?? null,
    day,
  };
}

const inFlight = (entry: Entry) => entry.state === "preparing" || entry.state === "uploading";
const open = (entry: Entry) => entry.state === "waiting" || inFlight(entry);

function setEntry(batch: Batch, index: number, change: Partial<Entry>): Entry[] {
  const entries = batch.entries.slice();
  entries[index] = { ...entries[index], ...change };
  return entries;
}

/** A running import with nothing left to send has finished, or has stopped at the limit it was planned to. */
function settle(batch: Batch): Batch {
  if (batch.phase !== "running" || batch.entries.some(open)) return batch;
  if (batch.plannedStop && batch.entries.some((entry) => entry.state === "held")) return { ...batch, phase: "limited", limit: batch.plannedStop };
  return { ...batch, phase: "finished" };
}

/** Files that were on their way go back to wait for the next start. */
function requeueInFlight(entries: Entry[]): Entry[] {
  return entries.map((entry) => (inFlight(entry) ? { ...entry, state: "waiting" } : entry));
}

const STOPPED: readonly Phase[] = ["account_changed"];
const IN_PROGRESS: readonly Phase[] = ["running", "paused", "offline"];

// What leaves the busy note where it is: a lane sending or waiting is not the import moving again.
const KEEPS_BUSY: readonly BatchAction["type"][] = ["busy", "wait", "waited", "preparing", "uploading", "requeue"];

export function batchReducer(batch: Batch, action: BatchAction): Batch {
  const next = reduce(batch, action);
  return next.busy && !KEEPS_BUSY.includes(action.type) ? { ...next, busy: false } : next;
}

function reduce(batch: Batch, action: BatchAction): Batch {
  // Another account's tab: nothing more is recorded for this one.
  if (STOPPED.includes(batch.phase)) return batch;

  switch (action.type) {
    case "preparing": {
      if (batch.entries[action.index]?.state !== "waiting") return batch;
      return { ...batch, entries: setEntry(batch, action.index, { state: "preparing" }) };
    }
    case "uploading": {
      if (batch.entries[action.index]?.state !== "preparing") return batch;
      return { ...batch, entries: setEntry(batch, action.index, { state: "uploading" }) };
    }
    case "requeue": {
      if (!batch.entries[action.index] || !inFlight(batch.entries[action.index])) return batch;
      return settle({ ...batch, entries: setEntry(batch, action.index, { state: "waiting" }) });
    }
    case "saved": {
      if (!batch.entries[action.index]) return batch;
      return settle({ ...batch, entries: setEntry(batch, action.index, { state: "saved", reason: null, failedOrder: null }), streak: [] });
    }
    case "failed": {
      const entry = batch.entries[action.index];
      if (!entry || entry.state === "saved") return batch;
      if (action.reason !== "failed") {
        return settle({
          ...batch,
          entries: setEntry(batch, action.index, { state: "failed", reason: action.reason, failedOrder: batch.nextFailedOrder }),
          nextFailedOrder: batch.nextFailedOrder + 1,
          streak: [],
        });
      }
      // Lost its connection while the import was not running: it simply waits.
      if (batch.phase !== "running") return { ...batch, entries: setEntry(batch, action.index, { state: "waiting" }) };
      const streak = [...batch.streak, action.index];
      if (streak.length >= CONNECTION_STREAK) {
        // The connection, not these files: they wait for it with the rest.
        const entries = batch.entries.map((found, index) => (streak.includes(index) || index === action.index ? { ...found, state: "waiting" as const, reason: null, failedOrder: null } : found));
        return { ...batch, entries, phase: "offline", streak: [] };
      }
      return settle({
        ...batch,
        entries: setEntry(batch, action.index, { state: "failed", reason: "failed", failedOrder: batch.nextFailedOrder }),
        nextFailedOrder: batch.nextFailedOrder + 1,
        streak,
      });
    }
    case "limit": {
      const entry = batch.entries[action.index];
      if (!entry || entry.state === "saved") return batch;
      // Not saved: it waits with the rest, to be carried on later.
      const entries = setEntry(batch, action.index, { state: "waiting", reason: null, failedOrder: null });
      // The first limit met is the one named; a cancelled or finished import stays as it ended.
      if (!IN_PROGRESS.includes(batch.phase)) return { ...batch, entries };
      return { ...batch, entries, phase: "limited", limit: action.stop, streak: [] };
    }
    case "busy":
      return batch.phase === "running" && !batch.busy ? { ...batch, busy: true } : batch;
    case "wait":
      return { ...batch, waiting: batch.waiting + 1 };
    case "waited":
      return batch.waiting > 0 ? { ...batch, waiting: batch.waiting - 1 } : batch;
    case "pause":
      // From "connection lost" too, as "Leave" does: an import the owner left waits for "Resume", not for the connection (USE-149).
      return batch.phase === "running" || batch.phase === "offline" ? { ...batch, phase: "paused" } : batch;
    case "offline":
      return batch.phase === "running" ? { ...batch, phase: "offline", streak: [] } : batch;
    case "resume":
      return batch.phase === "paused" || batch.phase === "offline" ? settle({ ...batch, phase: "running", streak: [] }) : batch;
    case "online":
      return batch.phase === "offline" ? settle({ ...batch, phase: "running", streak: [] }) : batch;
    case "signed_out":
      if (batch.phase === "cancelled" || batch.phase === "finished" || batch.phase === "limited") return batch;
      return { ...batch, phase: "signed_out", entries: requeueInFlight(batch.entries) };
    case "account_changed":
      return { ...batch, phase: "account_changed" };
    case "cancel":
      return batch.phase === "finished" || batch.phase === "limited" ? batch : { ...batch, phase: "cancelled" };
    case "retry": {
      if (batch.phase !== "finished") return batch;
      const entries = batch.entries.map((entry) => (entry.state === "failed" && canRetry(entry.reason) ? { ...entry, state: "waiting" as const, reason: null, failedOrder: null } : entry));
      return settle({ ...batch, entries, phase: "running", streak: [] });
    }
    case "recorded": {
      // Only ever towards saved: this page may know of more than the record does.
      if (!batch.entries.some((entry) => entry.state !== "saved" && action.saved.has(entry.itemId))) return batch;
      const entries = batch.entries.map((entry) => (action.saved.has(entry.itemId) ? { ...entry, state: "saved" as const, reason: null, failedOrder: null } : entry));
      return settle({ ...batch, entries });
    }
    case "analysis_stopped":
      // Only ever towards "don't analyze", and only for a batch that started analyzed.
      return batch.skipAi || batch.analysisStopped ? batch : { ...batch, analysisStopped: true };
  }
}

export type Counts = {
  total: number;
  saved: number;
  /** Not saved and not failed, the ones on their way now included. */
  left: number;
  failed: number;
  retryable: number;
};

export function countsOf(entries: readonly Entry[]): Counts {
  const counts: Counts = { total: entries.length, saved: 0, left: 0, failed: 0, retryable: 0 };
  for (const entry of entries) {
    if (entry.state === "saved") counts.saved += 1;
    else if (entry.state === "failed") {
      counts.failed += 1;
      if (canRetry(entry.reason)) counts.retryable += 1;
    } else counts.left += 1;
  }
  return counts;
}

export type FailureRow = { index: number; name: string; reason: FailReason };

/** The two failure lists, retryable first, each in the order the files failed. */
export function failureLists(entries: readonly Entry[]): { retryable: FailureRow[]; permanent: FailureRow[] } {
  const failed = entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.state === "failed" && entry.reason !== null)
    .sort((a, b) => (a.entry.failedOrder ?? 0) - (b.entry.failedOrder ?? 0));
  const rows = (keep: (reason: FailReason) => boolean) => failed.filter(({ entry }) => keep(entry.reason as FailReason)).map(({ entry, index }) => ({ index, name: entry.name, reason: entry.reason as FailReason }));
  return { retryable: rows(canRetry), permanent: rows((reason) => !canRetry(reason)) };
}

/** The next file to send, or -1. */
export function nextWaiting(entries: readonly Entry[]): number {
  return entries.findIndex((entry) => entry.state === "waiting");
}

/**
 * An import this device should offer to carry on: some file is neither saved
 * nor failed for good.
 */
export function isUnfinished(entries: readonly Pick<Entry, "state" | "reason">[]): boolean {
  return entries.some(
    (entry) => entry.state === "waiting" || entry.state === "held" || entry.state === "preparing" || entry.state === "uploading" || (entry.state === "failed" && canRetry(entry.reason)),
  );
}

// ---------------------------------------------------------------------------
// Choosing files
// ---------------------------------------------------------------------------

/** The most files one import takes (threat 109; the owner's decision of 6 December 2026). */
export const MAX_FILES = 1000;

const USABLE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const USABLE_EXTENSIONS = /\.(jpe?g|png|webp)$/i;

/**
 * Usable by its declared type. A file with no declared type is judged by its
 * name's ending. Either way its bytes are checked before it is sent, and one
 * that is something else fails then with "Not a JPEG, PNG or WebP image".
 */
export function isUsableType(file: { type: string; name: string }): boolean {
  if (file.type !== "") return USABLE_TYPES.has(file.type);
  return USABLE_EXTENSIONS.test(file.name);
}

export type Choice =
  | { kind: "ok"; chosen: number; usable: number[]; unusable: number }
  | { kind: "none_usable"; chosen: number }
  | { kind: "too_many"; chosen: number };

export function classifyChoice(files: readonly { type: string; name: string }[]): Choice {
  if (files.length > MAX_FILES) return { kind: "too_many", chosen: files.length };
  const usable = files.flatMap((file, index) => (isUsableType(file) ? [index] : []));
  if (usable.length === 0) return { kind: "none_usable", chosen: files.length };
  return { kind: "ok", chosen: files.length, usable, unusable: files.length - usable.length };
}

export type FileFacts = { name: string; size: number; lastModified: number };

export function entryFor(file: FileFacts, itemId: string): Entry {
  return { name: file.name, size: file.size, lastModified: file.lastModified, itemId, state: "waiting", reason: null, failedOrder: null };
}

const keyOf = (file: FileFacts) => `${file.size}\u0000${file.lastModified}\u0000${file.name}`;

export type Match = {
  /** Entry index to the chosen file's index, for each entry not yet saved that was chosen again. */
  toImport: Map<number, number>;
  /** Entries already saved that were chosen again. */
  alreadySaved: number;
  /** Chosen files of a usable type that were not in the import. */
  extras: number[];
  /** Entries matched by any chosen file. */
  matched: number;
};

/**
 * Match the files chosen again with an unfinished import, by name, size and
 * last-modified time (the team's choice). Two different files
 * with all three equal are taken as the same. Each entry is matched at most
 * once, so a file chosen twice is only counted once.
 */
export function matchChosen(entries: readonly Entry[], files: readonly (FileFacts & { type: string })[]): Match {
  const byKey = new Map<string, number[]>();
  entries.forEach((entry, index) => {
    const key = keyOf(entry);
    byKey.set(key, [...(byKey.get(key) ?? []), index]);
  });
  const toImport = new Map<number, number>();
  const extras: number[] = [];
  let alreadySaved = 0;
  let matched = 0;
  files.forEach((file, fileIndex) => {
    const waiting = byKey.get(keyOf(file));
    const index = waiting?.shift();
    if (index === undefined) {
      if (isUsableType(file)) extras.push(fileIndex);
      return;
    }
    matched += 1;
    if (entries[index].state === "saved") alreadySaved += 1;
    else toImport.set(index, fileIndex);
  });
  return { toImport, alreadySaved, extras, matched };
}

/**
 * What carrying an import on keeps, and how many chosen files that were not
 * in it may join without the batch passing MAX_FILES. The batch keeps the
 * files already saved and the ones chosen again; the others leave it.
 */
export function continueRoom(entries: readonly Entry[], match: Match): { kept: number; room: number; extrasFit: boolean } {
  const kept = entries.filter((entry) => entry.state === "saved").length + match.toImport.size;
  const room = Math.max(0, MAX_FILES - kept);
  return { kept, room, extrasFit: match.extras.length <= room };
}

// ---------------------------------------------------------------------------
// Announcements (docs/DESIGN.md, "Announcements")
// ---------------------------------------------------------------------------

/** At most one quarter announcement in this long. */
export const QUARTER_GAP_MS = 30_000;

export type QuarterMemory = { quarter: number; at: number | null };

/**
 * "200 of 400 saved." when a new quarter (25, 50 or 75%) has been reached and
 * the last one was announced at least 30 seconds ago; a quarter reached sooner
 * is skipped. Null when there is nothing to say.
 */
export function quarterAnnouncement(counts: Counts, memory: QuarterMemory, now: number): { text: string; memory: QuarterMemory } | null {
  if (counts.total === 0) return null;
  const quarter = Math.min(3, Math.floor((counts.saved * 4) / counts.total));
  if (quarter <= memory.quarter) return null;
  if (memory.at !== null && now - memory.at < QUARTER_GAP_MS) return { text: "", memory: { quarter, at: memory.at } };
  const n = (value: number) => value.toLocaleString("en-GB");
  const failed = counts.failed > 0 ? ` ${n(counts.failed)} couldn't be imported.` : "";
  return { text: `${n(counts.saved)} of ${n(counts.total)} saved.${failed}`, memory: { quarter, at: now } };
}
