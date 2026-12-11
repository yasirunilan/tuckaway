import { z } from "zod";

import { isUnfinished, MAX_FILES, type Batch, type Entry } from "./state";

// The device's record of an import (USE-24), so an import interrupted by a
// closed tab, a reload or a lost session can be carried on by choosing the
// same images again. File handles do not survive a closed tab and image bytes
// must not go to the server, so the record holds, per file, its name, size,
// last-modified time, the item id chosen for it and its state; never the
// image.
//
// Threat 106: a file name can say something private. So the record is kept
// per account and only the signed-in account's is ever read or shown. It is
// deleted when the owner is done with the import ("Done", "Import more",
// "Stop import", "Discard"), 7 days after this device last worked on it, on
// an explicit "Sign out", and
// when another account is signed in on this device (the coordinator's
// decision of 6 Dec 2026; signing in again as the same account keeps it).

export const RECORD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const DB_NAME = "tuckaway-imports";
const STORE = "imports";

/** What the record needs of a store. In the browser it is IndexedDB; tests pass their own. */
export type RecordStore = {
  all(): Promise<unknown[]>;
  put(record: ImportRecord): Promise<void>;
  delete(importId: string): Promise<void>;
  clear(): Promise<void>;
};

const reason = z.enum(["unsupported_type", "too_large", "failed", "server", "refused", "rejected"]);

const entrySchema = z.object({
  name: z.string().max(4096),
  size: z.number().int().nonnegative(),
  lastModified: z.number(),
  itemId: z.uuid(),
  // A file on its way when the record was written waits again.
  state: z.enum(["waiting", "saved", "failed"]),
  reason: reason.nullable(),
  failedOrder: z.number().int().nonnegative().nullable(),
});

const recordSchema = z.object({
  version: z.literal(1),
  account: z.uuid(),
  importId: z.uuid(),
  skipAi: z.boolean(),
  // Optional: records written before USE-54 have no such field.
  analysisStopped: z.boolean().optional(),
  createdAt: z.number(),
  savedAt: z.number(),
  entries: z.array(entrySchema).max(MAX_FILES),
});

export type ImportRecord = z.infer<typeof recordSchema>;

export function recordOf(account: string, batch: Batch, now: number): ImportRecord {
  return {
    version: 1,
    account,
    importId: batch.importId,
    skipAi: batch.skipAi,
    analysisStopped: batch.analysisStopped,
    createdAt: batch.createdAt,
    savedAt: now,
    entries: batch.entries.map((entry) => ({
      name: entry.name,
      size: entry.size,
      lastModified: entry.lastModified,
      itemId: entry.itemId,
      state: entry.state === "saved" || entry.state === "failed" ? entry.state : "waiting",
      reason: entry.state === "failed" ? entry.reason : null,
      failedOrder: entry.state === "failed" ? entry.failedOrder : null,
    })),
  };
}

export function entriesOf(record: ImportRecord): Entry[] {
  return record.entries.map((entry) => ({ ...entry }));
}

export type Unfinished = {
  /** The signed-in account's unfinished import, or null. */
  record: ImportRecord | null;
  /**
   * A record that could not be read was found and deleted: it was this
   * account's, or its account could not be told. The screen says so, so an
   * import never disappears without a word.
   */
  unreadable: boolean;
};

/**
 * The signed-in account's unfinished import on this device. On the way it
 * deletes what must not stay: records that cannot be read (and reports them),
 * records older than 7 days, and this account's records with nothing left to
 * do. Another account's records are not read beyond their account and age.
 *
 * `keepUnreadable`: a record that cannot be read is left alone and not
 * reported, for a read after which the screen could not say so (a summary
 * shown again, Settings' line). The import page's next read deletes it and
 * says so (USE-149).
 */
export async function readUnfinished(store: RecordStore, account: string, now: number, { keepUnreadable = false } = {}): Promise<Unfinished> {
  let found: ImportRecord | null = null;
  let unreadable = false;
  for (const raw of await store.all()) {
    const parsed = recordSchema.safeParse(raw);
    const importId = (raw as { importId?: unknown } | null)?.importId;
    if (!parsed.success) {
      if (keepUnreadable) continue;
      const owner = (raw as { account?: unknown } | null)?.account;
      if (owner === account || typeof owner !== "string") unreadable = true;
      if (typeof importId === "string") await store.delete(importId);
      continue;
    }
    const record = parsed.data;
    // Seven days from the last time this device worked on it, so an import a
    // daily limit cuts into parts can be carried on day after day (USE-102).
    const last = Math.max(record.createdAt, record.savedAt);
    if (now - last > RECORD_MAX_AGE_MS || record.createdAt > now + RECORD_MAX_AGE_MS || record.savedAt > now + RECORD_MAX_AGE_MS) {
      await store.delete(record.importId);
      continue;
    }
    if (record.account !== account) continue;
    if (!isUnfinished(record.entries)) {
      await store.delete(record.importId);
      continue;
    }
    // Only one is offered: the newest. An older one stays until it expires.
    if (!found || record.createdAt > found.createdAt) found = record;
  }
  return { record: found, unreadable };
}

/**
 * What `store` holds of `account`'s import `importId`, read now (USE-149).
 * - `held`: its record is there, can be read, and has something left to do.
 * - `gone`: another tab discarded, finished or stopped it.
 * - `unreadable`: its record doesn't parse.
 * - `unavailable`: there is no store, or the read fails, so the device can't
 *   say. Carrying a page's own import on skips the record then (it can't tell
 *   whether another tab ended it); carrying on from the record fails.
 * Records are only read here: the import page's next read deletes one that
 * can't be read, and says so.
 */
export async function findImport(store: RecordStore | null, account: string, importId: string): Promise<"held" | "gone" | "unreadable" | "unavailable"> {
  if (!store) return "unavailable";
  let all: unknown[];
  try {
    all = await store.all();
  } catch {
    return "unavailable";
  }
  for (const raw of all) {
    if ((raw as { importId?: unknown } | null)?.importId !== importId) continue;
    const parsed = recordSchema.safeParse(raw);
    if (!parsed.success) return "unreadable";
    return parsed.data.account === account && isUnfinished(parsed.data.entries) ? "held" : "gone";
  }
  return "gone";
}

/** Called when a page is drawn for `account`: every other account's record goes (threat 106). */
export async function clearOtherAccounts(store: RecordStore, account: string): Promise<void> {
  for (const raw of await store.all()) {
    const owner = (raw as { account?: unknown } | null)?.account;
    const importId = (raw as { importId?: unknown } | null)?.importId;
    if (owner !== account && typeof importId === "string") await store.delete(importId);
  }
}

// ---------------------------------------------------------------------------
// IndexedDB
// ---------------------------------------------------------------------------

function request<T>(call: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    call.onsuccess = () => resolve(call.result);
    call.onerror = () => reject(call.error);
  });
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  const opening = factory.open(DB_NAME, 1);
  opening.onupgradeneeded = () => {
    if (!opening.result.objectStoreNames.contains(STORE)) opening.result.createObjectStore(STORE, { keyPath: "importId" });
  };
  return request(opening);
}

async function withStore<T>(factory: IDBFactory, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase(factory);
  try {
    const transaction = db.transaction(STORE, mode);
    const result = await request(work(transaction.objectStore(STORE)));
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    return result;
  } finally {
    db.close();
  }
}

/** The browser's IndexedDB, or null where there is none (a private window in some browsers, an old browser). */
export function browserRecordStore(): RecordStore | null {
  if (typeof indexedDB === "undefined") return null;
  const factory = indexedDB;
  return {
    all: () => withStore(factory, "readonly", (store) => store.getAll()),
    put: async (record) => void (await withStore(factory, "readwrite", (store) => store.put(record))),
    delete: async (importId) => void (await withStore(factory, "readwrite", (store) => store.delete(importId))),
    clear: async () => void (await withStore(factory, "readwrite", (store) => store.clear())),
  };
}

/** Every import record on this device goes, whoever's. Used on "Sign out". Never throws. */
export async function clearAllImportRecords(): Promise<void> {
  try {
    await browserRecordStore()?.clear();
  } catch {
    // Expires within 7 days, and is never shown to another account.
  }
}

/** Every record but `account`'s goes. Never throws. */
export async function clearOtherImportRecords(account: string): Promise<void> {
  try {
    const store = browserRecordStore();
    if (store) await clearOtherAccounts(store, account);
  } catch {
    // Never shown to another account, and expires within 7 days.
  }
}
