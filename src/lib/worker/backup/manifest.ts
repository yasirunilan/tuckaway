import { proveBackupSnapshot } from "@/lib/crypto";

import { SNAPSHOT_PREFIX } from "./store";
import type { ObjectKind } from "./objects";

// The daily snapshot (USE-47): one encrypted file under runs/ that names one
// version of every object of every account, so a restore takes exactly what
// was there at that moment, whatever has been uploaded since. B2's lifecycle
// rule keeps it 30 days, and every version it names is kept at least as long
// (README, "Backups"). It holds ids, hashes and sizes, never content, and is
// encrypted like every object.
//
// Format 2 (decision 162) carries a proof made with the main key
// (src/lib/crypto/backup-proof.ts), which the restore tool checks before it
// uses anything the snapshot says. Stored, before gzip and age:
//
//   tuckaway-backup-snapshot 2
//   proof k1 <the tag, 43 base64url characters>
//   {"format":"tuckaway-backup-snapshot","version":2,...}
//
// The tag covers the JSON's bytes as written, so the JSON needs no canonical
// form: they are made once, proved and stored as they are.

export const SNAPSHOT_FORMAT = "tuckaway-backup-snapshot";
export const SNAPSHOT_VERSION = 2;

/**
 * The largest snapshot: its text before gzip (the two lines and the JSON),
 * and the file stored (gzipped, then encrypted). The restore tool refuses
 * anything larger before it reads it, with the same numbers (a test pins the
 * two equal), so a run stores none larger (`snapshot_too_large`). At this
 * deployment's size a snapshot is a few MiB.
 */
export const SNAPSHOT_LIMITS = { textBytes: 256 * 1024 * 1024, storedBytes: 64 * 1024 * 1024 } as const;

export type SnapshotObject = {
  kind: ObjectKind;
  /** The item's id, for an item or a file; null for the account object. */
  item: string | null;
  name: string;
  versionId: string;
  /** SHA-256 of the stored object, hex. */
  sha256: string;
  size: number;
};

export type Snapshot = {
  format: typeof SNAPSHOT_FORMAT;
  version: typeof SNAPSHOT_VERSION;
  createdAt: string;
  /** The newest migration applied: a restore needs a project at the same one. */
  migration: string;
  /** The app's commit (VERCEL_GIT_COMMIT_SHA), or null off Vercel. */
  commit: string | null;
  accounts: { user: string; objects: SnapshotObject[] }[];
  counts: { accounts: number; items: number; files: number; objects: number; bytes: number };
};

/** `runs/20261218T012000Z.age`: the time the snapshot was made, to the second, in UTC. */
export function snapshotName(at: Date): string {
  const stamp = at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return `${SNAPSHOT_PREFIX}${stamp}.age`;
}

const SNAPSHOT_NAME = /^runs\/([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z\.age$/;

/** The time a snapshot's name gives, in ms; null for a name no run makes, a date that does not exist included. */
export function snapshotStamp(name: string): number | null {
  const parts = SNAPSHOT_NAME.exec(name);
  if (!parts) return null;
  const [year, month, day, hour, minute, second] = parts.slice(1).map(Number);
  const at = Date.UTC(year, month - 1, day, hour, minute, second);
  return snapshotName(new Date(at)) === name ? at : null;
}

/**
 * What is stored for a snapshot named `name`, before gzip and age: the
 * format's line, the proof's line and then `body`, the JSON's bytes, exactly
 * as proved. Throws `ContentKeyError` when the main key cannot be used.
 */
export function provenSnapshot(name: string, body: Uint8Array): Buffer {
  const { kekId, tag } = proveBackupSnapshot(name, body);
  return Buffer.concat([Buffer.from(`${SNAPSHOT_FORMAT} ${SNAPSHOT_VERSION}\nproof ${kekId} ${tag}\n`, "utf8"), body]);
}

export function buildSnapshot(args: { at: Date; migration: string; commit: string | null; accounts: { user: string; objects: SnapshotObject[] }[] }): Snapshot {
  const all = args.accounts.flatMap((account) => account.objects);
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    createdAt: args.at.toISOString(),
    migration: args.migration,
    commit: args.commit,
    accounts: args.accounts,
    counts: {
      accounts: args.accounts.length,
      items: all.filter((object) => object.kind === "item").length,
      files: all.filter((object) => object.kind === "file").length,
      objects: all.length,
      bytes: all.reduce((sum, object) => sum + object.size, 0),
    },
  };
}
