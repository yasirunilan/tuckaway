import { SNAPSHOT_PREFIX } from "./store";
import type { ObjectKind } from "./objects";

// The daily snapshot (USE-47): one encrypted file under runs/ that names one
// version of every object of every account, so a restore takes exactly what
// was there at that moment, whatever has been uploaded since. B2's lifecycle
// rule keeps it 30 days, and every version it names is kept at least as long
// (README, "Backups"). It holds ids, hashes and sizes, never content, and is
// encrypted like every object.

export const SNAPSHOT_FORMAT = "tuckaway-backup-snapshot";
export const SNAPSHOT_VERSION = 1;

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
