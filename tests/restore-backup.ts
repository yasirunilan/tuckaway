import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { afterEach, beforeAll } from "vitest";

import { newWrappedCandidate } from "@/lib/crypto";
import { sealFileCopy, sealSnapshot, sealText } from "@/lib/worker/backup/crypt";
import { FakeStore } from "@/lib/worker/backup/fake-store";
import { buildSnapshot, provenSnapshot, snapshotName, type Snapshot, type SnapshotObject } from "@/lib/worker/backup/manifest";
import { objectName, payloadText, sha256Hex, type ObjectKind } from "@/lib/worker/backup/objects";

import { Refused, snapshotProofTag } from "../scripts/backup-restore.mjs";
import { mainKeySettings, withMainKey, type MainKeySettings } from "./content-key-env";

// Made-up backups, written as the scheduled run writes them, and a stand-in
// for the new project, for the restore tool's tests: the form with flags
// (scripts/backup-restore.test.ts) and the one that asks (USE-410,
// scripts/restore-questions.test.ts). The file that imports it gets its
// hooks: an age key made before its tests, and its folders deleted after each.

export const A = "00000000-0000-4000-8000-00000000000a";
export const B = "00000000-0000-4000-8000-00000000000b";
export const A1 = "00000000-0000-4000-8000-0000000000a1";
export const A2 = "00000000-0000-4000-8000-0000000000a2";
export const A3 = "00000000-0000-4000-8000-0000000000a3";
export const B1 = "00000000-0000-4000-8000-0000000000b1";
export const T0 = Date.UTC(2026, 11, 18, 1, 20);
export const STAMP0 = "20261218T012000Z";
export const HOUR = 60 * 60 * 1000;
export const IMAGE = new Uint8Array(Array.from({ length: 300 }, (_, index) => (index * 7) % 256));
// Built here, so this file names the setting only as the key file does.
export const KEY_NAME = ["CONTENT", "KEY"].join("_");
export const EMAILS: Record<string, string> = { [A]: "kim.a@example.com", [B]: "b@example.com" };

export let identity: string;
export let recipient: string;
export const folders: string[] = [];

beforeAll(async () => {
  identity = await generateX25519Identity();
  recipient = await identityToRecipient(identity);
});

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

export function folder(): string {
  const made = mkdtempSync(path.join(tmpdir(), "tuckaway-restore-"));
  folders.push(made);
  return made;
}

export const keyFileText = (key: string, check: string) => `# Tuckaway content key, made up for a test.\n${KEY_NAME}=${key}\n${KEY_NAME}_CHECK=${check}\n`;
export const ageKeyText = (secret: string, publicKey: string) => `# created: 2026-12-18T01:20:00Z\n# public key: ${publicKey}\n${secret}\n`;
export const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
export const stampOf = (at: number) => snapshotName(new Date(at)).slice("runs/".length, -".age".length);
export const madeUpId = () => mainKeySettings().key!.split(".")[0];

// ---------------------------------------------------------------------------
// Rows as the run writes them
// ---------------------------------------------------------------------------

/** Column to value; null is SQL's null, and undefined leaves the column out. */
export type Row = Record<string, string | null | undefined>;

export const copyField = (value: string | null) => (value === null ? "\\N" : value.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r"));

/** A COPY block, its columns those of its first row unless given. */
export function block(table: string, rows: Row[], columns?: string[]) {
  const kept = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as Record<string, string | null>);
  const names = columns ?? Object.keys(kept[0] ?? {});
  return { table, columns: names, data: kept.map((row) => `${names.map((name) => copyField(row[name] ?? null)).join("\t")}\n`).join("") };
}

/** A sign-in row as backup.auth_user gives it: one-time tokens blank, no password, no phone. */
export const userRow = (user: string, change: Row = {}): Row => ({
  instance_id: "00000000-0000-0000-0000-000000000000",
  id: user,
  aud: "authenticated",
  role: "authenticated",
  email: EMAILS[user],
  encrypted_password: "",
  email_confirmed_at: "2026-12-01 10:00:00+00",
  confirmation_token: "",
  recovery_token: "",
  email_change_token_new: "",
  email_change: "",
  phone: null,
  phone_change: "",
  phone_change_token: "",
  email_change_token_current: "",
  reauthentication_token: "",
  is_super_admin: null,
  is_sso_user: "f",
  is_anonymous: "f",
  raw_app_meta_data: JSON.stringify({ provider: "email", providers: ["email"] }),
  raw_user_meta_data: "{}",
  ...change,
});
export const USER_COLUMNS = Object.keys(userRow(A));

/** The email identity Supabase writes: the account's id as provider_id and as sub (checked on the local stack). */
export const emailIdentity = (user: string, change: Row = {}): Row => ({
  provider_id: user,
  user_id: user,
  identity_data: JSON.stringify({ sub: user, email: EMAILS[user], email_verified: false, phone_verified: false }),
  provider: "email",
  id: user === A ? "00000000-0000-4000-8000-0000000000e1" : "00000000-0000-4000-8000-0000000000e2",
  ...change,
});
export const IDENTITY_COLUMNS = Object.keys(emailIdentity(A));

export const GOOGLE_SUB = "100000000000000000001";
export const googleData = (email: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  iss: "https://accounts.google.com",
  sub: GOOGLE_SUB,
  email,
  email_verified: true,
  name: "Test Person",
  ...extra,
});
export const googleIdentity = (user: string, data: Record<string, unknown>): Row => ({
  provider_id: GOOGLE_SUB,
  user_id: user,
  identity_data: JSON.stringify(data),
  provider: "google",
  id: "00000000-0000-4000-8000-0000000000e9",
});
/** A's address at its own Workspace domain, which the rule takes with a matching hd. */
export const workspaceData = (extra: Record<string, unknown> = {}) => googleData(EMAILS[A], { custom_claims: { hd: "example.com" }, ...extra });

/** A verified authenticator-app factor, the only kind backup.auth_factors keeps. */
export const totpFactor = (user: string, change: Row = {}): Row => ({
  id: "00000000-0000-4000-8000-0000000000f1",
  user_id: user,
  friendly_name: "Phone",
  factor_type: "totp",
  status: "verified",
  secret: "MADEUPSECRETMADEUPSECRET",
  ...change,
});
export const FACTOR_COLUMNS = Object.keys(totpFactor(A));

export type AccountRows = { users?: Row[]; identities?: Row[]; factors?: Row[]; key?: false };

export type BackupOptions = {
  /** May alter one object's rows before it is sealed. */
  change?: (kind: ObjectKind, user: string, item: string | null, text: string) => string;
  /** An account's sign-in rows, and `key: false` for no key row. */
  auth?: Record<string, AccountRows>;
  /** Each account's tombstones. */
  deletions?: Record<string, string[]>;
  /** The main key each account's key is wrapped with, and the one that proves the snapshot. */
  wrapWith?: Record<string, MainKeySettings>;
  proveWith?: MainKeySettings;
};

export type Fixture = {
  dir: string;
  store: FakeStore;
  names: Record<string, string>;
  ids: Record<string, string>;
  snapshot: Snapshot;
  snapshotVersion: string;
  /** Sets the store's clock, for the uploads after it. */
  at: (time: number) => void;
};

/** A snapshot stored as the run stores it: proven, gzipped, sealed, to the test's age key unless `to` names another. */
export async function putSnapshot(store: FakeStore, at: number, snapshot: unknown, prove: MainKeySettings = mainKeySettings(), to: string = recipient) {
  const name = snapshotName(new Date(at));
  const text = await withMainKey(prove, () => provenSnapshot(name, Buffer.from(JSON.stringify(snapshot))));
  return store.put(name, await sealSnapshot(to, text));
}

/** A snapshot's text with a proof by a key the deployment never had: well-formed, and it decrypts. */
export function plantedText(name: string, snapshot: unknown, kekId = madeUpId()): Buffer {
  const body = Buffer.from(JSON.stringify(snapshot));
  const tag = snapshotProofTag(randomBytes(32), kekId, name, body).toString("base64url");
  return Buffer.concat([Buffer.from(`tuckaway-backup-snapshot 2\nproof ${kekId} ${tag}\n`), body]);
}

export const plant = async (store: FakeStore, name: string, text: Uint8Array) => store.put(name, await sealSnapshot(recipient, text));

/**
 * Two accounts as the run backs them up: A with a note, a picture and an item
 * it deleted after the item's object was made, and B with one link.
 */
export async function writeBackup(options: BackupOptions = {}): Promise<Fixture> {
  const { change = (_kind, _user, _item, text) => text, auth = {}, deletions = { [A]: [A3] }, wrapWith = {}, proveWith = mainKeySettings() } = options;
  const dir = folder();
  let clock = T0;
  const store = new FakeStore({ dir, now: () => clock });
  const names: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const accounts: { user: string; objects: SnapshotObject[] }[] = [];
  const add = async (objects: SnapshotObject[], kind: ObjectKind, user: string, item: string | null, sealed: Uint8Array) => {
    const name = objectName(recipient, kind, user, item);
    const { versionId } = await store.put(name, sealed);
    names[`${kind}:${item ?? user}`] = name;
    ids[`${kind}:${item ?? user}`] = versionId;
    objects.push({ kind, item, name, versionId, sha256: sha256Hex(sealed), size: sealed.byteLength });
  };
  const rows = (kind: ObjectKind, user: string, item: string | null, blocks: { table: string; columns: string[]; data: string }[]) => sealText(recipient, change(kind, user, item, payloadText(blocks)));

  const items: Record<string, { id: string; image: boolean }[]> = {
    [A]: [
      { id: A1, image: false },
      { id: A2, image: true },
      { id: A3, image: false },
    ],
    [B]: [{ id: B1, image: false }],
  };
  for (const user of [A, B]) {
    const objects: SnapshotObject[] = [];
    const own = auth[user] ?? {};
    const users = own.users ?? [userRow(user)];
    const key = await withMainKey(wrapWith[user] ?? mainKeySettings(), () => newWrappedCandidate(user));
    await add(
      objects,
      "account",
      user,
      null,
      await rows("account", user, null, [
        block("auth.users", users, users.length > 0 ? undefined : USER_COLUMNS),
        block("auth.identities", own.identities ?? [emailIdentity(user)], IDENTITY_COLUMNS),
        block("auth.mfa_factors", own.factors ?? [], FACTOR_COLUMNS),
        ...(own.key === false ? [] : [block("public.account_keys", [{ user_id: user, kek_id: key.kekId, wrapped: `\\x${hex(key.wrapped)}` }])]),
        block(
          "public.item_deletions",
          (deletions[user] ?? []).map((item) => ({ user_id: user, item_id: item })),
          ["user_id", "item_id"],
        ),
        block("public.capture_tokens", [{ user_id: user, label: "Phone" }]),
      ]),
    );
    for (const { id, image } of items[user]) {
      await add(
        objects,
        "item",
        user,
        id,
        await rows("item", user, id, [
          block("public.items", [{ id, user_id: user, file_path: image ? `${user}/${id}.png` : null }]),
          block("public.jobs", [{ user_id: user, item_id: id, status: "running" }]),
        ]),
      );
      if (image) await add(objects, "file", user, id, await sealFileCopy(recipient, IMAGE));
    }
    accounts.push({ user, objects });
  }
  const snapshot = buildSnapshot({ at: new Date(T0), migration: "20261218150000", commit: null, accounts });
  const { versionId } = await putSnapshot(store, T0, snapshot, proveWith);
  return {
    dir,
    store,
    names,
    ids,
    snapshot,
    snapshotVersion: versionId,
    at: (time) => {
      clock = time;
    },
  };
}

/**
 * A later snapshot, as a later run writes it: each account `keep` names, with
 * only the items it lists, under the names and versions the fixture's
 * snapshot gives them. An object the fixture has none of, or every object
 * with `to` (another age key's recipient, which names every object anew), is
 * named as the run would name it, with a version made up: a restore of an
 * older snapshot never fetches the later one's objects.
 */
export async function putLater(fixture: Fixture, at: number, keep: Record<string, string[]>, { to, prove }: { to?: string; prove?: MainKeySettings } = {}) {
  fixture.at(at);
  const accounts = Object.entries(keep).map(([user, items]) => {
    const own = fixture.snapshot.accounts.find((account) => account.user === user)?.objects ?? [];
    const object = (kind: ObjectKind, item: string | null): SnapshotObject => {
      const found = own.find((candidate) => candidate.kind === kind && candidate.item === item);
      if (found && !to) return found;
      return { kind, item, name: objectName(to ?? recipient, kind, user, item), versionId: `fake_made_up_${kind}_${(item ?? user).slice(-2)}`, sha256: "0".repeat(64), size: 1 };
    };
    return { user, objects: [object("account", null), ...items.map((item) => object("item", item))] };
  });
  const snapshot = buildSnapshot({ at: new Date(at), migration: "20261218150000", commit: null, accounts });
  const { versionId } = await putSnapshot(fixture.store, at, snapshot, prove, to);
  return { stamp: stampOf(at), versionId, snapshot };
}

export type LoadedBlock = { table: string; columns: string[]; rows: string[][] };
export type Loaded = {
  accounts: { user: string; blocks: LoadedBlock[]; items: { id: string; blocks: LoadedBlock[] }[]; deleted: number; gone: string[] }[];
  bad: string[];
  accountsGone: number;
  goneAt: string;
};

export type LoadCounts = { tokens: number; jobs: number; cleanups: number };

/** A stand-in for the new project: what was checked, loaded and uploaded. `load` runs in place of the stand-in's own answer. */
export function project({ notEmpty = false, load }: { notEmpty?: boolean; load?: (prepared: Loaded) => Promise<LoadCounts> } = {}) {
  const calls: string[] = [];
  const uploads: { target: string; bytes: Uint8Array }[] = [];
  const opened: { address: string; ca: string | null; password: string }[] = [];
  let loaded: Loaded | null = null;
  const target = (address = "", ca: string | null = null, password = "") => {
    opened.push({ address, ca, password });
    return stand;
  };
  const stand = {
    check: async () => {
      calls.push("check");
      if (notEmpty) throw new Refused("target_not_empty", "The target project is not empty: it has accounts or items. Restore only into a new project.");
      return new Map();
    },
    fits: async () => {
      calls.push("fits");
    },
    load: async (prepared: Loaded) => {
      calls.push("load");
      loaded = prepared;
      return load ? load(prepared) : { tokens: 2, jobs: 3, cleanups: 0 };
    },
    end: async () => {
      calls.push("end");
    },
  };
  const uploader = () => async (where: string, bytes: Uint8Array) => {
    uploads.push({ target: where, bytes });
    return true;
  };
  return { calls, uploads, opened, loaded: () => loaded, target, uploader };
}
