import { FREE_LIMITS, OTHER_EGRESS_PERCENT } from "@/lib/capacity/limits";
import { ContentKeyError, requireMainKey } from "@/lib/crypto";

import type { WorkerLogger } from "../log";
import type { BackupObjectPut, BackupObjectRow, BackupQueue, FileOwner } from "../queue";

import { sealFileCopy, sealSnapshot, sealText } from "./crypt";
import { DumpError, type AccountState, type BackupDatabase } from "./dump";
import { buildSnapshot, provenSnapshot, SNAPSHOT_LIMITS, snapshotName, type SnapshotObject } from "./manifest";
import { PING_TIMEOUT_MS, type PingKind } from "./notify";
import { objectName, payloadText, sha256Hex, type ObjectKind } from "./objects";
import { runsAlarms, type RunsAlarm } from "./runs-check";
import { SIGN_IN_VERSION_OK, isSignInVersionField } from "./sign-in-version";
import { OBJECT_PREFIX, SNAPSHOT_PREFIX, StoreError, type BackupStore, type StoredVersion } from "./store";
import { triggerAlarms, triggersField, TRIGGERS_OK, UNREADABLE } from "./triggers";

// One backup run (USE-47, decisions 151 to 157 and 162). The schedule calls
// it every 6 hours; each account is backed up once a day, and at the next run
// after one of its items is deleted (USE-178, decision 196), and the later
// runs finish what a run left. The main key comes first: it proves each
// snapshot, so without it no account is read (`config_error`,
// `content_key`).
//
//  1. Accounts that are gone (departed) first: each of their names is
//     hidden, which starts B2's 30-day removal, and then forgotten.
//  2. Live accounts last finished 20 hours ago or more, or with an item
//     deleted since a little before that (accountDue), oldest first. For
//     each, the database says which objects changed since they were stored
//     (fingerprints), and only those are read, encrypted and uploaded as a
//     new version of their name. A deleted item's names are hidden. Images
//     are copied four at a time, and wait while the egress estimate is at
//     90% of the free 5 GB (threat 143).
//  3. When every due account is finished, the snapshot: the names in the
//     bucket are checked against the bookkeeping (a name hidden, missing or
//     replaced is uploaded again, and the run is `tampered`), names nobody
//     recorded are hidden, the versions under runs/ are checked for what no
//     run makes (`tampered`, and nothing there is changed: ./runs-check.ts),
//     and runs/<stamp>.age names one version of every object, with a proof
//     made with the main key (./manifest.ts). Only then is the success ping
//     sent.
//
// Every run that gets past the account list also reads back the app's
// triggers on Supabase's tables (./triggers.ts, USE-246, decision 217), and
// reports them in their own field, `triggers`, beside the outcome. The
// outcome stays the backup's own: a trigger missing, turned off or changed,
// or a read that fails, is an alarm, never a stop, and never a failed backup.
// It pings /fail, whose body gives the backup's outcome first.
//
// The same runs read the live sign-in service's version (./sign-in-version.ts,
// USE-290, decision 229), at the same time as the triggers, into a field of
// their own, `signInVersion`, which never changes the outcome either. A
// version other than the one the team last read is told with the backup's own
// check, at most once a UTC day: the day's first run that writes a snapshot
// pings /fail and then, once that has answered, the success ping. Healthchecks
// emails each change of the check's state, so the owner gets a DOWN email and
// an UP one, and the check ends up: a backup that fails later still turns it
// down and emails, as it does on any other day (alertPings).
//
// The run's clock starts when the request arrived (`startedAt`), and every
// call to B2, the database or storage is cut off at the hard stop.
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
  "snapshot_too_large",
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

/**
 * `setting` names the setting a `config_error` is about, as a fixed code.
 * `triggers` is the trigger check's own result (./triggers.ts): `ok`, the
 * listed triggers missing or changed, or `unreadable`. `signInVersion` is the
 * sign-in service's version compared with the one the team last read
 * (./sign-in-version.ts). Both are there on every run that got past the
 * account list, and neither changes `outcome`.
 */
/** `expects`: what a refused setting takes, in fixed words, only for the age key's (USE-335). */
export type BackupResult = BackupCounts & { outcome: BackupOutcome; triggers?: string; signInVersion?: string; setting?: string; expects?: string };

export type BackupLimits = {
  /** No account is started after this long. */
  newAccountUntilMs: number;
  /** No upload or image copy starts after this long. */
  copyUntilMs: number;
  /** No snapshot pass starts after this long. */
  snapshotUntilMs: number;
  /**
   * Past this, the run stops where it is (`timeout`), before the host's own
   * limit: no call starts after it, and a store call, database read or image
   * read going on is cut off at it. A bookkeeping call already going on, or
   * the count of the image bytes a copy cut off there had read, has its own
   * 5 seconds, the alert 5 and closing the database 5, so all of it ends by
   * 285 of Vercel's 300.
   */
  hardStopMs: number;
  /** An account is due again this long after a run finished it. */
  dueAfterMs: number;
  /**
   * An account is also due when one of its items was deleted after this long
   * before a run last finished it: Vercel's 300 seconds, so a deletion made
   * while a run was copying the account still counts, and at worst the
   * account is copied once more (USE-178).
   */
  deletionOverlapMs: number;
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
  /** The largest snapshot stored: its text before gzip, and its file (./manifest.ts, the restore tool's own limits). */
  snapshotTextBytes: number;
  snapshotStoredBytes: number;
  /** The trigger check's own time, or less when the run has less left: past it, `triggers` is `unreadable` and the run goes on. */
  triggersMs: number;
  /** The version read's own time, body included, or less when the run has less left: past it, `signInVersion` is `unreadable`. */
  signInVersionMs: number;
  /**
   * A failed success ping after a version alarm's /fail is sent again only if
   * the second try, with its own 5 seconds, ends by this: the bound the run's
   * log line and alert keep (`hardStopMs`).
   */
  pingRetryEndMs: number;
};

export const BACKUP_LIMITS: BackupLimits = {
  newAccountUntilMs: 185_000,
  copyUntilMs: 225_000,
  snapshotUntilMs: 245_000,
  hardStopMs: 270_000,
  dueAfterMs: 20 * 60 * 60 * 1000,
  deletionOverlapMs: 300_000,
  fileBytesPerRun: 300_000_000,
  egressStopPercent: 90,
  concurrency: 4,
  fileMaxBytes: 16 * 1024 * 1024,
  strayAfterMs: 60 * 60 * 1000,
  inFlightMs: 60_000,
  clockSkewMs: 60_000,
  snapshotTextBytes: SNAPSHOT_LIMITS.textBytes,
  snapshotStoredBytes: SNAPSHOT_LIMITS.storedBytes,
  triggersMs: 10_000,
  signInVersionMs: 5_000,
  pingRetryEndMs: 285_000,
};

export type BackupDeps = {
  recipient: string;
  commit: string | null;
  store: BackupStore;
  database: BackupDatabase;
  queue: BackupQueue;
  log: WorkerLogger;
  now: () => number;
  /** When the request arrived, which the run's limits count from; `now()` when not given. */
  startedAt?: number;
  /** The live sign-in service's version, as the `signInVersion` field (./sign-in-version.ts), within the time given. Never throws. */
  signInVersion: (withinMs: number) => Promise<string>;
  /** The dead-man's switch (notify.ts), with the `triggers` and `signInVersion` fields once the run has them. Never throws. */
  ping: (kind: PingKind, outcome: BackupOutcome, triggers?: string, signInVersion?: string) => Promise<"ok" | "failed">;
};

/** Why a run stopped, as an outcome and a fixed code, and for `config_error` the setting. */
class Stop extends Error {
  constructor(
    readonly outcome: BackupOutcome,
    readonly code?: string,
    readonly setting?: string,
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

/** The main key's settings, as a `config_error` names them. */
const MAIN_KEY_SETTING = "content_key";

/**
 * Whether a live account is due: never finished, finished `dueAfterMs` ago or
 * more, or with an item deleted after `deletionOverlapMs` before a run last
 * finished it (USE-178), so the next snapshot no longer names that item. The
 * two times of the last rule are both the database's. While the database
 * still has the account list from before USE-178's migration, `deletedAt` is
 * null and the rule is the one before it.
 */
export function accountDue(account: AccountState, now: number, limits: Pick<BackupLimits, "dueAfterMs" | "deletionOverlapMs">): boolean {
  if (account.checkedAt === null || now - account.checkedAt >= limits.dueAfterMs) return true;
  return account.deletedAt !== null && account.deletedAt > account.checkedAt - limits.deletionOverlapMs;
}

/** What decides a run's pings. `snapshotToday`: the run's first listing of runs/ held a snapshot from earlier in the run's UTC day. */
export type AlertState = { outcome: BackupOutcome; triggers?: string; signInVersion?: string; snapshotToday: boolean };

/**
 * The pings a run sends, in order (decision 229). A failure, or a trigger
 * alarm, pings /fail, as before. A run that wrote a snapshot pings success,
 * and while the sign-in service's version isn't the one the team last read,
 * the UTC day's first such run pings /fail first: Healthchecks emails each
 * change of state, so the owner hears of the version, and the success ping
 * brings the check back up, where a later failed backup can still turn it
 * down. Any other run pings nothing.
 */
export function alertPings({ outcome, triggers, signInVersion, snapshotToday }: AlertState): PingKind[] {
  if (!EXPECTED_OUTCOMES.has(outcome) || (triggers !== undefined && triggers !== TRIGGERS_OK)) return ["fail"];
  if (outcome !== "ok" || triggers !== TRIGGERS_OK) return [];
  const versionAlarm = signInVersion !== undefined && signInVersion !== SIGN_IN_VERSION_OK;
  return versionAlarm && !snapshotToday ? ["fail", "success"] : ["success"];
}

const DAY_MS = 24 * 60 * 60 * 1000;

export async function runBackup(deps: BackupDeps, limits: BackupLimits = BACKUP_LIMITS): Promise<BackupResult> {
  const startedAt = deps.startedAt ?? deps.now();
  const elapsed = () => deps.now() - startedAt;
  const left = () => limits.hardStopMs - elapsed();
  const counts: BackupCounts = { accounts: 0, departed: 0, left: 0, uploaded: 0, hidden: 0, strays: 0, repaired: 0, snapshot: false };
  let runFileBytes = 0;
  // Image copies stop for the rest of the run once the egress estimate is high.
  let egressHigh = false;
  // What the check under runs/ found: logged, and the run is `tampered`.
  let alarms: RunsAlarm[] = [];
  // The trigger check's result, the `triggers` field: undefined until the account list is read.
  let triggers: string | undefined;
  // The version read's result, the `signInVersion` field: undefined until the account list is read.
  let signInVersion: string | undefined;
  // Whether runs/ held a snapshot from earlier in the run's UTC day when the run first listed it.
  let snapshotToday = false;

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
      return await call(left());
    } catch (error) {
      if (error instanceof Stop) throw error;
      if (error instanceof StoreError && error.code === "deadline") throw new Stop("timeout");
      throw new Stop("store_error", error instanceof StoreError ? error.code : "store_error");
    }
  };
  /**
   * A call to the database's bookkeeping, through the queue. With `late`, it
   * is made even past the hard stop: it has its own 5 seconds (`hardStopMs`).
   */
  const books = async <T>(call: () => Promise<T>, { late = false } = {}): Promise<T> => {
    if (!late) hardStop();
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

    const read = await database((within) =>
      deps.database.readAccount(
        userId,
        (found) => ({
          account: changed("account", null, found.account),
          items: [...found.items].filter(([itemId, fingerprint]) => changed("item", itemId, fingerprint)).map(([itemId]) => itemId),
        }),
        within,
      ),
    );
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
        // Cut off at the hard stop, as store calls are.
        const signal = AbortSignal.timeout(Math.max(1, Math.ceil(left())));
        let copy;
        try {
          copy = await deps.queue.readFileForBackup(owner, file.path, {
            maxBytes: limits.fileMaxBytes,
            signal,
            tally: (bytes) => {
              fileBytes += bytes;
              runFileBytes += bytes;
            },
          });
        } catch {
          if (signal.aborted) throw new Stop("timeout");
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
    // Every image byte read is egress, however the copies ended: counted even
    // when the hard stop cut a copy off (QA's finding 2).
    if (fileBytes > 0) {
      try {
        await books(() => deps.queue.countBackupRead(owner, fileBytes), { late: true });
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
    const accounts = await database((within) => deps.database.accounts(within));
    const live = accounts.filter((account) => !account.departed);
    const recordedBy = new Map<string, BackupObjectRow[]>();
    for (const account of accounts) recordedBy.set(account.userId, await books(() => deps.queue.backupObjectsOf(owned(account.userId))));
    const listed = await store((within) => deps.store.list(OBJECT_PREFIX, within));
    // Every version under runs/, for what no run makes: an alarm only.
    alarms = runsAlarms(await store((within) => deps.store.listVersions(SNAPSHOT_PREFIX, within)), deps.now());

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
    const migration = await database((within) => deps.database.newestMigration(within));
    const at = new Date(deps.now());
    const name = snapshotName(at);
    // Made once: the bytes proved are the bytes stored.
    const body = Buffer.from(JSON.stringify(buildSnapshot({ at, migration, commit: deps.commit, accounts: snapshotAccounts })), "utf8");
    if (body.byteLength > limits.snapshotTextBytes) throw new Stop("snapshot_too_large");
    const text = mainKey(() => provenSnapshot(name, body));
    if (text.byteLength > limits.snapshotTextBytes) throw new Stop("snapshot_too_large");
    const sealed = await sealSnapshot(deps.recipient, text);
    if (sealed.byteLength > limits.snapshotStoredBytes) throw new Stop("snapshot_too_large");
    await store((within) => deps.store.put(name, sealed, within));
    counts.snapshot = true;
    return tampered ? "tampered" : "written";
  }

  /** A call to the database through the backup role, given the time left: cut off there, the run ends `timeout`. */
  async function database<T>(call: (withinMs: number) => Promise<T>): Promise<T> {
    hardStop();
    try {
      return await call(left());
    } catch (error) {
      if (error instanceof DumpError && error.code === "deadline") throw new Stop("timeout");
      throw new Stop("db_error", error instanceof DumpError ? error.code : "db");
    }
  }

  /**
   * The app's triggers on Supabase's tables, compared with the list. Outside
   * `database()`, so a failure or a cut-off is `unreadable`, never the run's
   * `db_error` or `timeout`: the backup goes on as it would have.
   */
  async function checkTriggers(leftMs: number): Promise<string> {
    try {
      return triggersField(triggerAlarms(await deps.database.triggers(Math.min(limits.triggersMs, leftMs))));
    } catch {
      return UNREADABLE;
    }
  }

  /**
   * The sign-in service's version, outside the run's wrappers as the trigger
   * check is: whatever happens to the read, the field is `unreadable` at worst
   * and the backup goes on. Only a field in its fixed form is kept, so the
   * route's answer holds nothing else either.
   */
  async function checkSignInVersion(leftMs: number): Promise<string> {
    try {
      const field = await deps.signInVersion(Math.min(limits.signInVersionMs, leftMs));
      return isSignInVersionField(field) ? field : UNREADABLE;
    } catch {
      return UNREADABLE;
    }
  }

  /** `call`, which uses the main key: a key that cannot be used is the run's `config_error`. */
  function mainKey<T>(call: () => T): T {
    try {
      return call();
    } catch (error) {
      // src/lib/crypto has written the fault's own line, once per process.
      if (error instanceof ContentKeyError) throw new Stop("config_error", error.code, MAIN_KEY_SETTING);
      throw error;
    }
  }

  let outcome: BackupOutcome;
  let errorCode: string | undefined;
  let setting: string | undefined;
  try {
    outcome = await (async (): Promise<BackupOutcome> => {
      // The main key proves each snapshot: without it, no account is read.
      mainKey(requireMainKey);
      const accounts: AccountState[] = await database((within) => deps.database.accounts(within));
      // Every run that gets past the account list: `already_done`, and a run started by hand, too.
      // The two reads at the same time, each given its time from the same moment.
      const leftMs = left();
      [triggers, signInVersion] = await Promise.all([checkTriggers(leftMs), checkSignInVersion(leftMs)]);
      const departed = accounts.filter((account) => account.departed);
      const live = accounts.filter((account) => !account.departed);
      const now = deps.now();
      const due = live.filter((account) => accountDue(account, now, limits));

      // The newest snapshot: one is due when an account was finished after it.
      const snapshots = await store((within) => deps.store.list(SNAPSHOT_PREFIX, within));
      const newest = Math.max(-Infinity, ...[...snapshots.values()].map((found) => found.uploadedAt));
      // Listed before this run writes its own: a version alarm is told at the UTC day's first snapshot only.
      snapshotToday = [...snapshots.values()].some((found) => Math.floor(found.uploadedAt / DAY_MS) === Math.floor(startedAt / DAY_MS));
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
      setting = error.setting;
    } else {
      // Not expected: encryption or a bug. Nothing of it is kept.
      outcome = "store_error";
      errorCode = "unexpected";
    }
  }
  // Something under runs/ that no run makes: the run says so, whatever else went well.
  if (alarms.length > 0 && EXPECTED_OUTCOMES.has(outcome)) outcome = "tampered";

  // The backup's own outcome, untouched by the two checks, then their fields (the logger keeps that order).
  deps.log({ event: "backup_run", outcome, triggers, signInVersion, errorCode, setting, alarms: alarms.length > 0 ? alarms.join(",") : undefined, ...counts, ms: Math.max(0, elapsed()) });
  // One after the other: a success ping that reached Healthchecks before the
  // /fail would leave the check down for the rest of the day.
  const kinds = alertPings({ outcome, triggers, signInVersion, snapshotToday });
  for (const kind of kinds) {
    const sent = await deps.ping(kind, outcome, triggers, signInVersion);
    // The pair's success ping is what brings the check back up, so it gets a
    // second try, if that can still end in time. Any other ping gets none.
    const pairUp = kinds.length === 2 && kind === "success";
    if (sent === "failed" && pairUp && elapsed() + PING_TIMEOUT_MS <= limits.pingRetryEndMs) await deps.ping(kind, outcome, triggers, signInVersion);
  }
  return {
    outcome,
    ...(triggers !== undefined ? { triggers } : {}),
    ...(signInVersion !== undefined ? { signInVersion } : {}),
    ...(setting ? { setting } : {}),
    ...counts,
  };
}
