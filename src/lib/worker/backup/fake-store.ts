import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { OBJECT_PREFIX, SNAPSHOT_PREFIX, VERSION_LIST_LIMIT, type BackupStore, type ListedVersion, type StoredVersion } from "./store";

// A stand-in for the B2 bucket (USE-47), for the tests and the restore drill:
// no real B2 is ever called from either. It keeps what B2 keeps that the
// backup relies on: every version of every name, hide markers, the newest
// visible version per name, the two lifecycle rules the README sets, and
// the bucket's default lock of 30 days in governance mode.
//
// In memory, or in a folder (the drill, BACKUP_FAKE_STORE_DIR): index.json
// lists the versions in upload order, and blobs/<fileId> holds each one.
// scripts/backup-restore.mjs reads the same folder with --from-dir.

export const FAKE_STORE_FORMAT = "tuckaway-fake-b2";

export type FakeVersion = {
  fileId: string;
  name: string;
  action: "upload" | "hide";
  size: number;
  /** SHA-1 of the bytes, as B2 keeps it; null for a hide marker. */
  sha1: string | null;
  uploadedAt: number;
};

type Index = { format: typeof FAKE_STORE_FORMAT; version: 1; versions: FakeVersion[] };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The bucket's lifecycle rules and lock, as the README sets them (decision 152). */
export const LIFECYCLE = {
  [OBJECT_PREFIX]: { daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
  [SNAPSHOT_PREFIX]: { daysFromUploadingToHiding: 30, daysFromHidingToDeleting: 1 },
} as const;
export const LOCK_DAYS = 30;

export type FakeStoreOptions = { dir?: string; now?: () => number };

export class FakeStore implements BackupStore {
  private versions: FakeVersion[] = [];
  private readonly blobs = new Map<string, Uint8Array>();
  private readonly dir: string | null;
  private readonly now: () => number;
  private sequence = 0;
  /** Every call the job made, in order, for the tests. */
  readonly calls: { op: "put" | "hide" | "list" | "listVersions"; name: string }[] = [];

  constructor({ dir, now = Date.now }: FakeStoreOptions = {}) {
    this.dir = dir ?? null;
    this.now = now;
    if (this.dir && existsSync(path.join(this.dir, "index.json"))) {
      const index = JSON.parse(readFileSync(path.join(this.dir, "index.json"), "utf8")) as Index;
      if (index.format !== FAKE_STORE_FORMAT || index.version !== 1) throw new Error("not a fake store folder");
      this.versions = index.versions;
      this.sequence = index.versions.length;
    }
  }

  async put(name: string, bytes: Uint8Array): Promise<{ versionId: string }> {
    this.calls.push({ op: "put", name });
    return { versionId: this.add(name, "upload", bytes) };
  }

  async hide(name: string): Promise<void> {
    this.calls.push({ op: "hide", name });
    const latest = this.latest(name);
    if (latest?.action === "upload") this.add(name, "hide", null);
  }

  async list(prefix: string): Promise<Map<string, StoredVersion>> {
    this.calls.push({ op: "list", name: prefix });
    const found = new Map<string, StoredVersion>();
    for (const name of this.names()) {
      if (!name.startsWith(prefix)) continue;
      const latest = this.latest(name)!;
      if (latest.action === "upload") found.set(name, { versionId: latest.fileId, size: latest.size, uploadedAt: latest.uploadedAt });
    }
    return found;
  }

  async listVersions(prefix: string): Promise<{ versions: ListedVersion[]; complete: boolean }> {
    this.calls.push({ op: "listVersions", name: prefix });
    const listed = this.names()
      .filter((name) => name.startsWith(prefix))
      .flatMap((name) => this.versionsOf(name))
      .map(({ fileId, name, action, size, sha1, uploadedAt }) => ({ versionId: fileId, name, action, size, sha1, uploadedAt }));
    return { versions: listed.slice(0, VERSION_LIST_LIMIT), complete: listed.length <= VERSION_LIST_LIMIT };
  }

  // --- For the tests and the drill --------------------------------------

  /** Every name with any version left, in order. */
  names(): string[] {
    return [...new Set(this.versions.map((version) => version.name))].sort();
  }

  /** A name's versions, newest first, as b2_list_file_versions gives them. */
  versionsOf(name: string): FakeVersion[] {
    return this.versions.filter((version) => version.name === name).reverse();
  }

  latest(name: string): FakeVersion | null {
    return this.versionsOf(name)[0] ?? null;
  }

  /** The bytes of one version, as b2_download_file_by_id gives them, hidden or not. Null once it is deleted. */
  download(fileId: string): Uint8Array | null {
    if (!this.versions.some((version) => version.fileId === fileId && version.action === "upload")) return null;
    if (this.blobs.has(fileId)) return this.blobs.get(fileId)!;
    if (this.dir) {
      const file = path.join(this.dir, "blobs", fileId);
      if (existsSync(file)) return new Uint8Array(readFileSync(file));
    }
    return null;
  }

  /** What someone else holding the writer key could do: upload over a name. */
  uploadAsOther(name: string, bytes: Uint8Array): string {
    return this.add(name, "upload", bytes);
  }

  /** What someone else holding the writer key could do: hide a name. */
  hideAsOther(name: string): void {
    if (this.latest(name)?.action === "upload") this.add(name, "hide", null);
  }

  /** A name's versions gone, as no key the job or the restore holds could do, for the tamper check's tests. */
  removeAsOther(name: string): void {
    for (const version of this.versionsOf(name)) this.blobs.delete(version.fileId);
    this.versions = this.versions.filter((version) => version.name !== name);
    this.save();
  }

  /**
   * B2's daily lifecycle run, at `at`: under runs/, a version is hidden 30
   * days after its upload and deleted a day after it was hidden; under o/, a
   * version is deleted 30 days after it was hidden or replaced. A locked
   * version (less than 30 days old) is never deleted, and a hide marker left
   * with nothing before it goes too.
   */
  runLifecycle(at: number): void {
    for (const name of this.names()) {
      const rule = name.startsWith(SNAPSHOT_PREFIX) ? LIFECYCLE[SNAPSHOT_PREFIX] : name.startsWith(OBJECT_PREFIX) ? LIFECYCLE[OBJECT_PREFIX] : null;
      if (!rule) continue;
      const latest = this.latest(name)!;
      if (rule.daysFromUploadingToHiding !== null && latest.action === "upload" && latest.uploadedAt + rule.daysFromUploadingToHiding * DAY_MS <= at) {
        this.add(name, "hide", null, latest.uploadedAt + rule.daysFromUploadingToHiding * DAY_MS);
      }
      // Oldest first: each version was hidden when the next one came.
      const ordered = this.versions.filter((version) => version.name === name);
      const gone = new Set<string>();
      for (let i = 0; i < ordered.length - 1; i++) {
        const version = ordered[i];
        const hiddenAt = ordered[i + 1].uploadedAt;
        const locked = version.action === "upload" && version.uploadedAt + LOCK_DAYS * DAY_MS > at;
        if (!locked && hiddenAt + rule.daysFromHidingToDeleting * DAY_MS <= at) gone.add(version.fileId);
      }
      const left = ordered.filter((version) => !gone.has(version.fileId));
      if (left.length === 1 && left[0].action === "hide") gone.add(left[0].fileId);
      if (gone.size > 0) {
        this.versions = this.versions.filter((version) => !gone.has(version.fileId));
        for (const fileId of gone) this.blobs.delete(fileId);
      }
    }
    this.save();
  }

  private add(name: string, action: FakeVersion["action"], bytes: Uint8Array | null, at: number = this.now()): string {
    this.sequence += 1;
    const fileId = `fake_f${String(this.sequence).padStart(6, "0")}_${randomBytes(6).toString("hex")}`;
    const version: FakeVersion = {
      fileId,
      name,
      action,
      size: bytes?.byteLength ?? 0,
      sha1: bytes ? createHash("sha1").update(bytes).digest("hex") : null,
      uploadedAt: at,
    };
    this.versions.push(version);
    if (bytes) {
      if (this.dir) {
        mkdirSync(path.join(this.dir, "blobs"), { recursive: true });
        writeFileSync(path.join(this.dir, "blobs", fileId), bytes);
      } else {
        this.blobs.set(fileId, new Uint8Array(bytes));
      }
    }
    this.save();
    return fileId;
  }

  private save(): void {
    if (!this.dir) return;
    mkdirSync(this.dir, { recursive: true });
    const index: Index = { format: FAKE_STORE_FORMAT, version: 1, versions: this.versions };
    const temporary = path.join(this.dir, "index.json.tmp");
    writeFileSync(temporary, JSON.stringify(index));
    renameSync(temporary, path.join(this.dir, "index.json"));
  }
}
