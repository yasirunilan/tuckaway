import { FREE_LIMITS, OTHER_EGRESS_PERCENT } from "@/lib/capacity/limits";

import type { WorkerLogger } from "../log";
import type { BackupObjectPut, BackupObjectRow, BackupQueue, FileOwner } from "../queue";

import { sealFileCopy, sealText } from "./crypt";
import { DumpError, type AccountState, type BackupDatabase } from "./dump";
import { buildSnapshot, snapshotName, type SnapshotObject } from "./manifest";
import type { PingKind } from "./notify";
import { objectName, payloadText, sha256Hex, type ObjectKind } from "./objects";
import { OBJECT_PREFIX, SNAPSHOT_PREFIX, StoreError, type BackupStore, type StoredVersion } from "./store";

// One backup run (USE-47, decisions 151 to 157). The schedule calls it every
// 6 hours; each account is backed up once a day, and the later runs finish
// what a run left.
//
//  1. Accounts that are gone (departed) first: each of their names is
//     hidden, which starts B2's 30-day removal, and then forgotten.
//  2. Live accounts last finished 20 hours ago or more, oldest first. For
//     each, the database says which objects changed since they were stored
//     (fingerprints), and only those are read, encrypted and uploaded as a
//     new version of their name. A deleted item's names are hidden. Images
//     are copied four at a time, and wait while the egress estimate is at
//     90% of the free 5 GB (threat 143).
//  3. When every due account is finished, the snapshot: the names in the
//     bucket are checked against the bookkeeping (a name hidden, missing or
//     replaced is uploaded again, and the run is `tampered`), names nobody
//     recorded are hidden, and runs/<stamp>.age names one version of every
//     object. Only then is the success ping sent.
//
// Every call names one account, except the account list, which is ids and
// times. Nothing about an account, an item or a name is logged or answered:
// counts and fixed codes only.

export const BACKUP_OUTCOMES = [
  "ok",
  "partial",
  "already_done",
  "not_configured",
  "config_error",
  "db_error",
  "storage_error",
  "store_error",
  "timeout",
  "tampered",
] as const;
export type BackupOutcome = (typeof BACKUP_OUTCOMES)[number];

/** The outcomes the route answers 200 for: nothing went wrong. */
export const EXPECTED_OUTCOMES: ReadonlySet<BackupOutcome> = new Set(["ok", "partial", "already_done", "not_configured"]);

export type BackupCounts = {
  /** Live accounts finished. */
  accounts: number;
  /** Departed accounts whose names were all hidden. */
  departed: number;
  /** Due accounts left for the next run. */
  left: number;
  uploaded: number;
  hidden: number;
  /** Names nobody recorded, hidden. */
  strays: number;
  /** Objects found hidden, missing or replaced in the bucket, and uploaded again. */
  repaired: number;
  snapshot: boolean;
};

export type BackupResult = BackupCounts & { outcome: BackupOutcome; setting?: string };

export type BackupLimits = {
  /** No account is started after this long. */
  newAccountUntilMs: number;
  /** No upload or image copy starts after this long. */
  copyUntilMs: number;
  /** No snapshot pass starts after this long. */
  snapshotUntilMs: number;
  /**
   * Past this, the run stops where it is (`timeout`), before the host's own
   * limit: no store call starts after it, and one going on is cut off at it.
   */
  hardStopMs: number;
  /** An account is due again this long after a run finished it. */
  dueAfterMs: number;
  /** Image bytes one run may read. */
  fileBytesPerRun: number;
  /** Image copies wait at this share of the free egress, with the share for everything else added. */
  egressStopPercent: number;
  /** Uploads and image copies at once. */
  concurrency: number;
  /** The largest stored image read. The bucket takes 10 MiB. */
  fileMaxBytes: number;
  /** A name nobody recorded is hidden only once it is this old: a run going on at the same time may not have recorded it yet. */
  strayAfterMs: number;
  /** A version uploaded after the run started, less this, is a run's going on at the same time, not a replacement. */
  inFlightMs: number;
  /**
   * How far apart the database's clock (when an account was finished) and
   * the bucket's (when the snapshot was stored) may be: an account finished
   * within this of the newest snapshot counts as in it, so a little skew
   * does not make every run write another snapshot.
   */
  clockSkewMs: number;
};

export const BACKUP_LIMITS: BackupLimits = {
  newAccountUntilMs: 200_000,
  copyUntilMs: 240_000,
  snapshotUntilMs: 260_000,
  hardStopMs: 285_000,
  dueAfterMs: 20 * 60 * 60 * 1000,
  fileBytesPerRun: 300_000_000,
  egressStopPercent: 90,
  concurrency: 4,
  fileMaxBytes: 16 * 1024 * 1024,
  strayAfterMs: 60 * 60 * 1000,
  inFlightMs: 60_000,
  clockSkewMs: 60_000,
};

export type BackupDeps = {
  recipient: string;
  commit: string | null;
  store: BackupStore;
  database: BackupDatabase;
  queue: BackupQueue;
  log: WorkerLogger;
  now: () => number;
  /** The dead-man's switch (notify.ts). Never throws. */
  ping: (kind: PingKind, outcome: BackupOutcome) => Promise<unknown>;
};

/** Why a run stopped, as an outcome and a fixed code. */
class Stop extends Error {
  constructor(
    readonly outcome: BackupOutcome,
    readonly code?: string,
  ) {
    super(outcome);
    this.name = "Stop";
  }
}

const key = (kind: ObjectKind, itemId: string | null) => `${kind}:${itemId ?? ""}`;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** Runs `work` on each entry, `limit` at a time. The first failure stops new work and is thrown once the rest have settled. */
async function eachLimited<T>(entries: readonly T[], limit: number, work: (entry: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const lane = async () => {
    while (failure === null && next < entries.length) {
      const entry = entries[next++];
      try {
        await work(entry);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, entries.length) }, lane));
  if (failure !== null) throw (failure as { error: unknown }).error;
}

export async function runBackup(deps: BackupDeps, limits: BackupLimits = BACKUP_LIMITS): Promise<BackupResult> {
  const startedAt = deps.now();
  const elapsed = () => deps.now() - startedAt;
  const counts: BackupCounts = { accounts: 0, departed: 0, left: 0, uploaded: 0, hidden: 0, strays: 0, repaired: 0, snapshot: false };
  let runFileBytes = 0;
  // Image copies stop for the rest of the run once the egress estimate is high.
  let egressHigh = false;

  const hardStop = () => {
    if (elapsed() >= limits.hardStopMs) throw new Stop("timeout");
  };
  const owned = (userId: string): FileOwner => ({ userId });
  const nameOf = (kind: ObjectKind, userId: string, itemId: string | null) => objectName(deps.recipient, kind, userId, itemId);

  /**
   * A store call, given the time left before the hard stop. Cut off there,
   * the run ends `timeout`, with time for its log line and alert before the
   * host's limit; any other failure is the run's `store_error`.
   */
  const store = async <T>(call: (withinMs: number) => Promise<T>): Promise<T> => {
    hardStop();
    try {
      return await call(limits.hardStopMs - elapsed());
    } catch (error) {
      if (error instanceof Stop) throw error;
      if (error instanceof StoreError && error.code === "deadline") throw new Stop("timeout");
      throw new Stop("store_error", error instanceof StoreError ? error.code : "store_error");
    }
  };
  /** A call to the database's bookkeeping, through the queue. */
  const books = async <T>(call: () => Promise<T>): Promise<T> => {
    hardStop();
    try {
      return await call();
    } catch {
      throw new Stop("db_error", "bookkeeping");
    }
  };

  /** Hides each name, then forgets those hidden, even when a hide failed. True when all were. */
  async function retire(userId: string, names: readonly string[], untilMs: number): Promise<boolean> {
    const hidden: string[] = [];
    let all = true;
    let failure: { error: unknown } | null = null;
    try {
      await eachLimited(names, limits.concurrency * 2, async (name) => {
        if (elapsed() >= untilMs) {
          all = false;
          return;
        }
        await store((within) => deps.store.hide(name, within));
        hidden.push(name);
        counts.hidden += 1;
      });
    } catch (error) {
      failure = { error };
    }
    if (hidden.length > 0) await books(() => deps.queue.backupRecord(owned(userId), [], hidden, false));
    if (failure) throw failure.error;
    return all;
  }

  /**
   * One live account: its changed rows and images uploaded, its deleted
   * items' names hidden, all of it recorded. `finished` when nothing was left
   * for a later run, `left` when time or egress stopped it, `gone` when the
   * account was deleted meanwhile (the next run retires it).
   */
  async function backupAccount(userId: string): Promise<"finished" | "left" | "gone"> {
    const owner = owned(userId);
    const rows = await books(() => deps.queue.backupObjectsOf(owner));
    const recorded = new Map<string, BackupObjectRow>(rows.map((row) => [key(row.kind, row.itemId), row]));
    const changed = (kind: ObjectKind, itemId: string | null, fingerprint: Uint8Array) => {
      const row = recorded.get(key(kind, itemId));
      return !row || row.fingerprint !== hex(fingerprint) || row.name !== nameOf(kind, userId, itemId);
    };

    hardStop();
    const read = await deps.database.readAccount(userId, (found) => ({
      account: changed("account", null, found.account),
      items: [...found.items].filter(([itemId, fingerprint]) => changed("item", itemId, fingerprint)).map(([itemId]) => itemId),
    }));
    if (read.accountFingerprint === null) return "gone";

    const put: BackupObjectPut[] = [];
    const forget: string[] = [];
    let finished = true;

    // The account's rows and its items' rows.
    const uploads: { kind: ObjectKind; itemId: string | null; fingerprint: string; text: string }[] = [];
    if (read.account) uploads.push({ kind: "account", itemId: null, fingerprint: hex(read.accountFingerprint), text: payloadText(read.account) });
    for (const [itemId, blocks] of read.itemBlocks) uploads.push({ kind: "item", itemId, fingerprint: hex(read.items.get(itemId)!), text: payloadText(blocks) });

    const stored = async (kind: ObjectKind, itemId: string | null, fingerprint: string, sealed: Uint8Array) => {
      const name = nameOf(kind, userId, itemId);
      const { versionId } = await store((within) => deps.store.put(name, sealed, within));
      put.push({ kind, itemId, name, fingerprint, contentSha256: sha256Hex(sealed), versionId, size: sealed.byteLength });
      counts.uploaded += 1;
      // A new age key names every object anew: the old name goes.
      const old = recorded.get(key(kind, itemId));
      if (old && old.name !== name) {
        await store((within) => deps.store.hide(old.name, within));
        counts.hidden += 1;
        forget.push(old.name);
      }
    };

    // What the database read is egress (USE-108): counted at once, and the
    // answer is the cycle's estimate the image copies are held against.
    const estimate = await books(() => deps.queue.countBackupRead(owner, read.bytes));

    let fileBytes = 0;
    let failure: { error: unknown } | null = null;
    try {
      await eachLimited(uploads, limits.concurrency, async (upload) => {
        if (elapsed() >= limits.copyUntilMs) {
          finished = false;
          return;
        }
        await stored(upload.kind, upload.itemId, upload.fingerprint, await sealText(deps.recipient, upload.text));
      });

      // The account's images whose stored record changed.
      const files = read.files.filter((file) => changed("file", file.itemId, file.fingerprint));
      await eachLimited(files, limits.concurrency, async (file) => {
        const projected = ((estimate + fileBytes + file.size) * (100 + OTHER_EGRESS_PERCENT)) / 100;
        if (projected >= (FREE_LIMITS.egressBytes * limits.egressStopPercent) / 100) egressHigh = true;
        if (egressHigh || elapsed() >= limits.copyUntilMs || runFileBytes + file.size > limits.fileBytesPerRun) {
          finished = false;
          return;
        }
        hardStop();
        let copy;
        try {
          copy = await deps.queue.readFileForBackup(owner, file.path, {
            maxBytes: limits.fileMaxBytes,
            tally: (bytes) => {
              fileBytes += bytes;
              runFileBytes += bytes;
            },
          });
        } catch {
          throw new Stop("storage_error", "read_failed");
        }
        // Larger than the bucket takes: something is wrong with storage.
        if (copy.status === "too_large") throw new Stop("storage_error", "too_large");
        // Gone meanwhile, or not in the account's folder: nothing to copy.
        if (copy.status !== "ok") return;
        await stored("file", file.itemId, hex(file.fingerprint), await sealFileCopy(deps.recipient, copy.data));
      });
    } catch (error) {
      failure = { error };
    }
    // Every image byte read is egress, however the copies ended.
    if (fileBytes > 0) {
      try {
        await books(() => deps.queue.countBackupRead(owner, fileBytes));
      } catch (error) {
        failure ??= { error };
      }
    }
    if (failure) {
      // What was stored is still recorded, so the next run does not upload it again.
      if (put.length > 0 || forget.length > 0) await books(() => deps.queue.backupRecord(owner, put, forget, false)).catch(() => {});
      throw failure.error;
    }

    // A deleted item's names, and a file no longer stored for an item.
    const fileItems = new Set(read.files.map((file) => file.itemId));
    const gone = rows.filter((row) => (row.kind === "item" && !read.items.has(row.itemId!)) || (row.kind === "file" && !fileItems.has(row.itemId!)));
    await eachLimited(gone, limits.concurrency * 2, async (row) => {
      await store((within) => deps.store.hide(row.name, within));
      counts.hidden += 1;
      forget.push(row.name);
    });

    await books(() => deps.queue.backupRecord(owner, put, forget, finished));
    return finished ? "finished" : "left";
  }

  /**
   * The snapshot pass: the bucket checked against the bookkeeping, then the
   * snapshot. `tampered` when a recorded name was hidden, missing or
   * replaced; those are uploaded again first.
   */
  async function snapshotPass(): Promise<"written" | "tampered" | "left"> {
    const accounts = await database(() => deps.database.accounts());
    const live = accounts.filter((account) => !account.departed);
    const recordedBy = new Map<string, BackupObjectRow[]>();
    for (const account of accounts) recordedBy.set(account.userId, await books(() => deps.queue.backupObjectsOf(owned(account.userId))));
    const listed = await store((within) => deps.store.list(OBJECT_PREFIX, within));

    // A recorded name must be listed with the recorded version. A version
    // uploaded since this run started is a run's going on at the same time.
    const mismatched = (row: BackupObjectRow, found: StoredVersion | undefined) =>
      !found || (found.versionId !== row.versionId && found.uploadedAt < startedAt - limits.inFlightMs);
    let tampered = false;
    for (const account of live) {
      const rows = recordedBy.get(account.userId)!;
      if (!rows.some((row) => mismatched(row, listed.get(row.name)))) continue;
      // Read again: a run going on at the same time may have recorded a
      // new version since.
      const again = await books(() => deps.queue.backupObjectsOf(owned(account.userId)));
      const bad = again.filter((row) => mismatched(row, listed.get(row.name)));
      if (bad.length === 0) {
        recordedBy.set(account.userId, again);
        continue;
      }
      tampered = true;
      counts.repaired += bad.length;
      // Forgotten, with the account's own row, so the account is due and
      // those objects are uploaded again, now or by the next run.
      const accountRow = again.find((row) => row.kind === "account");
      const names = new Set(bad.map((row) => row.name));
      if (accountRow) names.add(accountRow.name);
      await books(() => deps.queue.backupRecord(owned(account.userId), [], [...names], false));
      if (elapsed() >= limits.newAccountUntilMs) return "left";
      const result = await backupAccount(account.userId);
      if (result === "left") return "left";
      recordedBy.set(account.userId, result === "gone" ? [] : await books(() => deps.queue.backupObjectsOf(owned(account.userId))));
    }

    // Names nobody recorded: a run cut off before it recorded an upload, or
    // someone else's. Hidden, so that they are removed too.
    const known = new Set([...recordedBy.values()].flat().map((row) => row.name));
    const strays = [...listed].filter(([name, found]) => !known.has(name) && found.uploadedAt < startedAt - limits.strayAfterMs).map(([name]) => name);
    await eachLimited(strays, limits.concurrency * 2, async (name) => {
      await store((within) => deps.store.hide(name, within));
      counts.strays += 1;
      counts.hidden += 1;
    });

    // Every live account finished at least once is in the snapshot, with
    // the versions recorded. One created during the run is in the next.
    const snapshotAccounts: { user: string; objects: SnapshotObject[] }[] = [];
    for (const account of live) {
      const rows = recordedBy.get(account.userId) ?? [];
      if (!rows.some((row) => row.kind === "account")) continue;
      snapshotAccounts.push({
        user: account.userId,
        objects: rows
          .map((row) => ({ kind: row.kind, item: row.itemId, name: row.name, versionId: row.versionId, sha256: row.contentSha256, size: row.size }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      });
    }
    const migration = await database(() => deps.database.newestMigration());
    const at = new Date(deps.now());
    const snapshot = buildSnapshot({ at, migration, commit: deps.commit, accounts: snapshotAccounts });
    const sealed = await sealText(deps.recipient, JSON.stringify(snapshot));
    await store((within) => deps.store.put(snapshotName(at), sealed, within));
    counts.snapshot = true;
    return tampered ? "tampered" : "written";
  }

  /** A call to the database through the backup role, with its failure as the run's. */
  async function database<T>(call: () => Promise<T>): Promise<T> {
    hardStop();
    try {
      return await call();
    } catch (error) {
      throw new Stop("db_error", error instanceof DumpError ? error.code : "db");
    }
  }

  let outcome: BackupOutcome;
  let errorCode: string | undefined;
  try {
    outcome = await (async (): Promise<BackupOutcome> => {
      const accounts: AccountState[] = await database(() => deps.database.accounts());
      const departed = accounts.filter((account) => account.departed);
      const live = accounts.filter((account) => !account.departed);
      const now = deps.now();
      const due = live.filter((account) => account.checkedAt === null || now - account.checkedAt >= limits.dueAfterMs);

      // The newest snapshot: one is due when an account was finished after it.
      const snapshots = await store((within) => deps.store.list(SNAPSHOT_PREFIX, within));
      const newest = Math.max(-Infinity, ...[...snapshots.values()].map((found) => found.uploadedAt));
      const lastFinished = Math.max(-Infinity, ...live.map((account) => account.checkedAt ?? -Infinity));
      const snapshotStale = newest === -Infinity || lastFinished > newest + limits.clockSkewMs || (live.length === 0 && now - newest >= limits.dueAfterMs);

      if (departed.length === 0 && due.length === 0 && !snapshotStale) return "already_done";

      // Departed accounts first: their names hidden, then forgotten.
      for (const account of departed) {
        const rows = await books(() => deps.queue.backupObjectsOf(owned(account.userId)));
        if (await retire(account.userId, rows.map((row) => row.name), limits.newAccountUntilMs)) counts.departed += 1;
        else counts.left += 1;
      }

      // Then the live accounts that are due, the oldest check first.
      for (const [index, account] of due.entries()) {
        if (elapsed() >= limits.newAccountUntilMs) {
          counts.left += due.length - index;
          break;
        }
        const result = await backupAccount(account.userId);
        if (result === "finished") counts.accounts += 1;
        else if (result === "left") counts.left += 1;
      }

      if (counts.left > 0) return "partial";
      // Nothing changed since the newest snapshot, and nothing was done.
      if (counts.accounts === 0 && counts.departed === 0 && !snapshotStale) return "already_done";
      if (elapsed() >= limits.snapshotUntilMs) {
        counts.left += 1;
        return "partial";
      }
      const pass = await snapshotPass();
      if (pass === "left") {
        counts.left += 1;
        return "tampered";
      }
      return pass === "tampered" ? "tampered" : "ok";
    })();
  } catch (error) {
    if (error instanceof Stop) {
      outcome = error.outcome;
      errorCode = error.code;
    } else {
      // Not expected: encryption or a bug. Nothing of it is kept.
      outcome = "store_error";
      errorCode = "unexpected";
    }
  }

  deps.log({ event: "backup_run", outcome, errorCode, ...counts, ms: Math.max(0, elapsed()) });
  if (outcome === "ok") await deps.ping("success", outcome);
  else if (!EXPECTED_OUTCOMES.has(outcome)) await deps.ping("fail", outcome);
  return { outcome, ...counts };
}
