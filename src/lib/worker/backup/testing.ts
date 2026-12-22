import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";

import { Decrypter } from "age-encryption";

import type { BackupObjectPut, BackupObjectRow, BackupQueue, FileRead } from "../queue";

import type { AccountRead, AccountState, BackupDatabase, CopyBlock } from "./dump";
import { EXPECTED_TRIGGERS, type TriggerRow } from "./triggers";

// For the backup's unit tests: a made-up deployment the run can back up,
// with no database. `World` holds the accounts' rows and images, and the
// bookkeeping; `FakeDatabase` reads it as the backup role would, and
// `FakeBooks` keeps the bookkeeping as the database functions do, one
// account per call.

export type FakeItem = { text: string; image?: { path: string; version: string; bytes: Uint8Array } };
export type FakeAccount = { text: string; items: Map<string, FakeItem> };

const sha256 = (text: string) => createHash("sha256").update(text).digest();

export class World {
  readonly users = new Map<string, FakeAccount>();
  readonly books = new Map<string, BackupObjectRow & { userId: string }>();
  /** Bytes counted into the egress estimate so far. */
  egress = 0;
  /** Calls made, each naming its account: `<call>:<account>`. */
  readonly calls: string[] = [];
  constructor(public now: () => number) {}

  addAccount(userId: string, text = `account of ${userId}`): FakeAccount {
    const account = { text, items: new Map<string, FakeItem>() };
    this.users.set(userId, account);
    return account;
  }
}

export class FakeDatabase implements BackupDatabase {
  readonly reads: string[] = [];
  failNext: Error | null = null;
  /** Called after the fingerprints are read, as if the account changed meanwhile. */
  during: ((userId: string) => void) | null = null;
  /** The catalog's rows for the listed triggers (USE-246): each as listed and on, unless a test changes them. */
  triggerRows: TriggerRow[] = EXPECTED_TRIGGERS.map(({ schema, table, name, definition }) => ({ schema, table, name, definition, enabled: "O" }));
  failTriggers: Error | null = null;
  constructor(private readonly world: World) {}

  async accounts(): Promise<AccountState[]> {
    this.world.calls.push("accounts");
    if (this.failNext) throw this.failNext;
    const checked = (userId: string) => [...this.world.books.values()].find((row) => row.userId === userId && row.kind === "account")?.checkedAt ?? null;
    const live = [...this.world.users.keys()].map((userId) => ({ userId, departed: false, checkedAt: checked(userId) }));
    const departed = [...new Set([...this.world.books.values()].map((row) => row.userId))].filter((userId) => !this.world.users.has(userId)).map((userId) => ({ userId, departed: true, checkedAt: null }));
    live.sort((a, b) => (a.checkedAt ?? -1) - (b.checkedAt ?? -1) || a.userId.localeCompare(b.userId));
    return [...departed, ...live];
  }

  async newestMigration(): Promise<string> {
    return "20261218150000";
  }

  async readAccount(userId: string, pick: (found: { account: Buffer; items: Map<string, Buffer> }) => { account: boolean; items: readonly string[] }): Promise<AccountRead> {
    this.world.calls.push(`read:${userId}`);
    this.reads.push(userId);
    const account = this.world.users.get(userId);
    if (!account) return { accountFingerprint: null, items: new Map(), files: [], account: null, itemBlocks: new Map(), bytes: 0 };
    const items = new Map([...account.items].map(([itemId, item]) => [itemId, sha256(item.text)]));
    const files = [...account.items]
      .filter(([, item]) => item.image)
      .map(([itemId, item]) => ({ itemId, path: item.image!.path, size: item.image!.bytes.byteLength, fingerprint: sha256(`${item.image!.path}\n${item.image!.version}`) }));
    const accountFingerprint = sha256(account.text);
    const chosen = pick({ account: accountFingerprint, items });
    this.during?.(userId);
    const block = (table: string, text: string): CopyBlock => ({ table, columns: ["user_id", "text"], data: `${userId}\t${text}\n` });
    const itemBlocks = new Map(chosen.items.map((itemId) => [itemId, [block("public.items", account.items.get(itemId)!.text)]]));
    return {
      accountFingerprint,
      items,
      files,
      account: chosen.account ? [block("public.user_settings", account.text)] : null,
      itemBlocks,
      bytes: 100,
    };
  }

  async triggers(): Promise<TriggerRow[]> {
    this.world.calls.push("triggers");
    if (this.failTriggers) throw this.failTriggers;
    return this.triggerRows.map((row) => ({ ...row }));
  }

  async close(): Promise<void> {}
}

export class FakeBooks implements BackupQueue {
  failRecord = false;
  constructor(private readonly world: World) {}

  async backupObjectsOf({ userId }: { userId: string }): Promise<BackupObjectRow[]> {
    this.world.calls.push(`books:${userId}`);
    return [...this.world.books.values()]
      .filter((row) => row.userId === userId)
      .map((row) => ({ kind: row.kind, itemId: row.itemId, name: row.name, fingerprint: row.fingerprint, contentSha256: row.contentSha256, versionId: row.versionId, size: row.size, checkedAt: row.checkedAt }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async backupRecord({ userId }: { userId: string }, put: readonly BackupObjectPut[], forget: readonly string[], checked: boolean): Promise<void> {
    this.world.calls.push(`record:${userId}`);
    if (this.failRecord) throw new Error("record failed");
    for (const name of forget) if (this.world.books.get(name)?.userId === userId) this.world.books.delete(name);
    for (const entry of put) {
      const held = this.world.books.get(entry.name);
      if (held && held.userId !== userId) throw new Error("another account's name");
      for (const [name, row] of this.world.books) {
        if (row.userId === userId && row.kind === entry.kind && row.itemId === entry.itemId && name !== entry.name) this.world.books.delete(name);
      }
      this.world.books.set(entry.name, { ...entry, userId, checkedAt: held?.checkedAt ?? null });
    }
    if (checked) {
      for (const row of this.world.books.values()) if (row.userId === userId && row.kind === "account") row.checkedAt = this.world.now();
    }
  }

  async countBackupRead({ userId }: { userId: string }, bytes: number): Promise<number> {
    this.world.calls.push(`count:${userId}`);
    this.world.egress += bytes;
    return this.world.egress;
  }

  async readFileForBackup({ userId }: { userId: string }, path: string, { tally }: { maxBytes: number; signal?: AbortSignal; tally: (bytes: number) => void }): Promise<FileRead> {
    this.world.calls.push(`file:${userId}`);
    if (!path.startsWith(`${userId}/`)) return { status: "refused" };
    for (const item of this.world.users.get(userId)?.items.values() ?? []) {
      if (item.image?.path === path) {
        tally(item.image.bytes.byteLength);
        return { status: "ok", data: item.image.bytes };
      }
    }
    return { status: "missing" };
  }
}

/** What an object or a snapshot holds, opened with the age identity. */
export async function openObject(identity: string, bytes: Uint8Array, gzipped = true): Promise<Uint8Array> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  const plain = await decrypter.decrypt(bytes);
  return gzipped ? new Uint8Array(gunzipSync(plain)) : plain;
}
