import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { gunzipSync } from "node:zlib";

import { armor, Decrypter, Encrypter, generateHybridIdentity, generateX25519Identity, identityToRecipient } from "age-encryption";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { newWrappedCandidate } from "@/lib/crypto";
import { sealFileCopy, sealSnapshot, sealText } from "@/lib/worker/backup/crypt";
import { ACCOUNT_TABLES, AUTH_SOURCES, ITEM_TABLES } from "@/lib/worker/backup/dump";
import { FakeStore } from "@/lib/worker/backup/fake-store";
import { buildSnapshot, provenSnapshot, SNAPSHOT_LIMITS as RUN_LIMITS, snapshotName, type Snapshot, type SnapshotObject } from "@/lib/worker/backup/manifest";
import { objectName, PAYLOAD_HEADER as WRITTEN_HEADER, payloadText, sha256Hex, type ObjectKind } from "@/lib/worker/backup/objects";

import { mainKeySettings, withMainKey, type MainKeySettings } from "../tests/content-key-env";
import {
  ACCOUNT_OBJECT_TABLES,
  askHiddenPassphrase,
  askHiddenPassword,
  byteaFromText,
  checkSnapshotVersion,
  checkTarget,
  createB2Reader,
  decodeCopyField,
  googleIdentityAllowed,
  imagePathFor,
  ITEM_OBJECT_TABLES,
  loadRefusal,
  loadRows,
  main,
  NO_PASSWORD,
  openTarget,
  PASSWORD_IN_DB,
  PASSWORD_QUESTION,
  PAYLOAD_HEADER,
  parseArgs,
  parsePayload,
  readAgeIdentities,
  readMainKeys,
  Refused,
  SNAPSHOT_LIMITS,
  snapshotProofTag,
  targetAddress,
  USAGE,
  unwrapsAccountKey,
  withoutSmallCopy,
} from "./backup-restore.mjs";
import { readStackConfig } from "./backup-drill.mjs";
import { makeContentKey } from "./content-key.mjs";

// The restore tool (USE-47) against a backup the app's own modules wrote into
// a drill folder: the same folder format, header, encryption, proof and
// snapshot as the scheduled run. The target project is a stand-in here; the
// real load into Postgres, with its foreign-key check, is
// tests/db/backup.test.ts and the README's drill. Every key, address and
// account is made up. The main key is the test run's made-up one
// (tests/content-key-setup.ts), which wraps the made-up accounts' keys and
// proves the snapshots, unless a test says otherwise. "Planted" is what
// someone with the writer key and the public recipient could upload.

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";
const A3 = "00000000-0000-4000-8000-0000000000a3";
const B1 = "00000000-0000-4000-8000-0000000000b1";
const T0 = Date.UTC(2026, 11, 18, 1, 20);
const STAMP0 = "20261218T012000Z";
const HOUR = 60 * 60 * 1000;
const IMAGE = new Uint8Array(Array.from({ length: 300 }, (_, index) => (index * 7) % 256));
// Built here, so this file names the setting only as the key file does.
const KEY_NAME = ["CONTENT", "KEY"].join("_");
const EMAILS: Record<string, string> = { [A]: "kim.a@example.com", [B]: "b@example.com" };

let identity: string;
let recipient: string;
const folders: string[] = [];

beforeAll(async () => {
  identity = await generateX25519Identity();
  recipient = await identityToRecipient(identity);
});

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const made = mkdtempSync(path.join(tmpdir(), "tuckaway-restore-"));
  folders.push(made);
  return made;
}

const keyFileText = (key: string, check: string) => `# Tuckaway content key, made up for a test.\n${KEY_NAME}=${key}\n${KEY_NAME}_CHECK=${check}\n`;
const ageKeyText = (secret: string, publicKey: string) => `# created: 2026-12-18T01:20:00Z\n# public key: ${publicKey}\n${secret}\n`;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const stampOf = (at: number) => snapshotName(new Date(at)).slice("runs/".length, -".age".length);
const madeUpId = () => mainKeySettings().key!.split(".")[0];

// ---------------------------------------------------------------------------
// Rows as the run writes them
// ---------------------------------------------------------------------------

/** Column to value; null is SQL's null, and undefined leaves the column out. */
type Row = Record<string, string | null | undefined>;

const copyField = (value: string | null) => (value === null ? "\\N" : value.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r"));

/** A COPY block, its columns those of its first row unless given. */
function block(table: string, rows: Row[], columns?: string[]) {
  const kept = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as Record<string, string | null>);
  const names = columns ?? Object.keys(kept[0] ?? {});
  return { table, columns: names, data: kept.map((row) => `${names.map((name) => copyField(row[name] ?? null)).join("\t")}\n`).join("") };
}

/** A sign-in row as backup.auth_user gives it: one-time tokens blank, no password, no phone. */
const userRow = (user: string, change: Row = {}): Row => ({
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
const USER_COLUMNS = Object.keys(userRow(A));

/** The email identity Supabase writes: the account's id as provider_id and as sub (checked on the local stack). */
const emailIdentity = (user: string, change: Row = {}): Row => ({
  provider_id: user,
  user_id: user,
  identity_data: JSON.stringify({ sub: user, email: EMAILS[user], email_verified: false, phone_verified: false }),
  provider: "email",
  id: user === A ? "00000000-0000-4000-8000-0000000000e1" : "00000000-0000-4000-8000-0000000000e2",
  ...change,
});
const IDENTITY_COLUMNS = Object.keys(emailIdentity(A));

const GOOGLE_SUB = "100000000000000000001";
const googleData = (email: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  iss: "https://accounts.google.com",
  sub: GOOGLE_SUB,
  email,
  email_verified: true,
  name: "Test Person",
  ...extra,
});
const googleIdentity = (user: string, data: Record<string, unknown>): Row => ({
  provider_id: GOOGLE_SUB,
  user_id: user,
  identity_data: JSON.stringify(data),
  provider: "google",
  id: "00000000-0000-4000-8000-0000000000e9",
});
/** A's address at its own Workspace domain, which the rule takes with a matching hd. */
const workspaceData = (extra: Record<string, unknown> = {}) => googleData(EMAILS[A], { custom_claims: { hd: "example.com" }, ...extra });

/** A verified authenticator-app factor, the only kind backup.auth_factors keeps. */
const totpFactor = (user: string, change: Row = {}): Row => ({
  id: "00000000-0000-4000-8000-0000000000f1",
  user_id: user,
  friendly_name: "Phone",
  factor_type: "totp",
  status: "verified",
  secret: "MADEUPSECRETMADEUPSECRET",
  ...change,
});
const FACTOR_COLUMNS = Object.keys(totpFactor(A));

type AccountRows = { users?: Row[]; identities?: Row[]; factors?: Row[]; key?: false };

type BackupOptions = {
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

type Fixture = {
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
async function putSnapshot(store: FakeStore, at: number, snapshot: unknown, prove: MainKeySettings = mainKeySettings(), to: string = recipient) {
  const name = snapshotName(new Date(at));
  const text = await withMainKey(prove, () => provenSnapshot(name, Buffer.from(JSON.stringify(snapshot))));
  return store.put(name, await sealSnapshot(to, text));
}

/** A snapshot's text with a proof by a key the deployment never had: well-formed, and it decrypts. */
function plantedText(name: string, snapshot: unknown, kekId = madeUpId()): Buffer {
  const body = Buffer.from(JSON.stringify(snapshot));
  const tag = snapshotProofTag(randomBytes(32), kekId, name, body).toString("base64url");
  return Buffer.concat([Buffer.from(`tuckaway-backup-snapshot 2\nproof ${kekId} ${tag}\n`), body]);
}

const plant = async (store: FakeStore, name: string, text: Uint8Array) => store.put(name, await sealSnapshot(recipient, text));

/**
 * Two accounts as the run backs them up: A with a note, a picture and an item
 * it deleted after the item's object was made, and B with one link.
 */
async function writeBackup(options: BackupOptions = {}): Promise<Fixture> {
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
async function putLater(fixture: Fixture, at: number, keep: Record<string, string[]>, { to, prove }: { to?: string; prove?: MainKeySettings } = {}) {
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

type LoadedBlock = { table: string; columns: string[]; rows: string[][] };
type Loaded = {
  accounts: { user: string; blocks: LoadedBlock[]; items: { id: string; blocks: LoadedBlock[] }[]; deleted: number; gone: string[] }[];
  bad: string[];
  accountsGone: number;
  goneAt: string;
};

type LoadCounts = { tokens: number; jobs: number; cleanups: number };

/** A stand-in for the new project: what was checked, loaded and uploaded. `load` runs in place of the stand-in's own answer. */
function project({ notEmpty = false, load }: { notEmpty?: boolean; load?: (prepared: Loaded) => Promise<LoadCounts> } = {}) {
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

// The new project's made-up database password, which the stand-in prompt answers (USE-306).
const DB_PASSWORD = "made-up database password";

// The drill's checkout: a local stack of its own, at its own ports (USE-233).
const OWN_CONFIG = 'project_id = "restore-test"\n\n[api]\nport = 56721\n\n[db]\nport = 56722\nshadow_port = 56720\n';
const OWN_DB = "postgresql://postgres:postgres@127.0.0.1:56722/postgres";
const OWN_API = "http://127.0.0.1:56721";

type MainKeyFile = { key: string; check: string };
type RunOptions = {
  mainKeys?: MainKeyFile[];
  ageKey?: string;
  extra?: string[];
  dir: string;
  project?: ReturnType<typeof project>;
  limits?: { textBytes: number; storedBytes: number };
  stackConfig?: () => string | null;
  db?: string;
  api?: string;
  password?: string;
  ask?: (question: string) => Promise<string>;
};

async function restore({
  mainKeys = [mainKeySettings() as MainKeyFile],
  ageKey,
  extra = [],
  dir,
  project: stand = project(),
  limits,
  stackConfig = () => OWN_CONFIG,
  db = OWN_DB,
  api = OWN_API,
  password = DB_PASSWORD,
  ask,
}: RunOptions) {
  const files = folder();
  const keyArgs = mainKeys.flatMap((mainKey, at) => {
    const file = path.join(files, `main-key-${at}.txt`);
    writeFileSync(file, keyFileText(mainKey.key, mainKey.check));
    return ["--main-key", file];
  });
  writeFileSync(path.join(files, "age-key.txt"), ageKey ?? ageKeyText(identity, recipient));
  const out: string[] = [];
  const errors: string[] = [];
  const asked: string[] = [];
  const code = await main(
    ["--age-key", path.join(files, "age-key.txt"), ...keyArgs, "--db", db, "--api", api, "--from-dir", dir, ...extra],
    {
      env: { SUPABASE_SECRET_KEY: "made-up-secret-key" },
      log: (line: string) => out.push(line),
      error: (line: string) => errors.push(line),
      askPassphrase: async () => "made-up passphrase",
      askPassword: async (question: string) => {
        asked.push(question);
        return ask ? ask(question) : password;
      },
      target: stand.target,
      uploader: stand.uploader,
      stackConfig,
      ...(limits ? { limits } : {}),
    },
  );
  return { code, out: out.join("\n"), errors: errors.join("\n"), asked, project: stand };
}

/**
 * postgres.js as loadRows uses it, with no database: what each COPY sends,
 * kept by table, and every other statement answered with no rows.
 */
function recordingSql() {
  const copied = new Map<string, string>();
  const tx = Object.assign(async () => Object.assign([], { count: 0 }), {
    unsafe: (text: string) => ({
      writable: async () => {
        const table = /^copy "([a-z_]+)"\."([a-z_]+)"/.exec(text)!.slice(1).join(".");
        return new Writable({
          write(chunk, _encoding, done) {
            copied.set(table, (copied.get(table) ?? "") + String(chunk));
            done();
          },
        });
      },
    }),
  });
  return { sql: { begin: async (run: (inner: typeof tx) => Promise<unknown>) => run(tx) }, copied };
}

/** Every column the prepared blocks name, as a target that has them all would list them. */
function columnsIn(prepared: Loaded) {
  const columns = new Map<string, string[]>();
  for (const account of prepared.accounts) {
    for (const block of [...account.blocks, ...account.items.flatMap((item) => item.blocks)]) columns.set(block.table, [...new Set([...(columns.get(block.table) ?? []), ...block.columns])]);
  }
  return columns;
}

/** A refusal that loaded and uploaded nothing. */
function expectNothingLoaded(run: Awaited<ReturnType<typeof restore>>) {
  expect(run.code).toBe(1);
  expect(run.project.calls).not.toContain("load");
  expect(run.project.loaded()).toBeNull();
  expect(run.project.uploads).toEqual([]);
  expect(run.out).not.toContain("Result: complete.");
}

describe("a restore from the drill's folder", () => {
  it("loads every account and item, leaves out the deleted one, uploads the image still sealed, and reports complete", async () => {
    const { dir } = await writeBackup();

    const run = await restore({ dir });

    expect(run.errors).toBe("");
    expect(run.code).toBe(0);
    expect(run.out).toContain(`Snapshot ${STAMP0}, made 2026-12-18T01:20:00.000Z, at migration 20261218150000, its proof checked`);
    expect(run.out).not.toContain("Warning");
    // Deletions come from the snapshot restored, the newest: nothing more is said (USE-178).
    expect(run.out).not.toContain("Deletions taken from");
    expect(run.out).toContain("Main-key check passed.");
    expect(run.out).toContain("Loaded 2 of 2 accounts and 3 of 4 items (1 left out as deleted).");
    expect(run.out).toContain("Capture tokens revoked: 2. Jobs put back in the queue: 3.");
    expect(run.out).toContain("Images: 1 of 1 restored.");
    expect(run.out).toContain("Result: complete.");
    const loaded = run.project.loaded()!;
    expect(loaded.accounts.map((account) => [account.user, account.items.map((item) => item.id), account.deleted])).toEqual([
      [A, [A1, A2], 1],
      [B, [B1], 0],
    ]);
    expect(run.project.uploads).toEqual([{ target: `${A}/${A2}.png`, bytes: IMAGE }]);
    expect(run.project.calls).toEqual(["check", "fits", "load", "end"]);
  });

  it("loads a picture's small copy as none, since no backup holds it, uploads the original only, and reports complete (USE-115)", async () => {
    const small = `${A}/${A2}.small.webp`;
    const { dir } = await writeBackup({
      change: (kind, _user, item, text) =>
        kind === "item" && item === A2 ? text.replace('"file_path") FROM stdin;', '"file_path", "small_file_path") FROM stdin;').replace(`\t${A}/${A2}.png\n`, `\t${A}/${A2}.png\t${small}\n`) : text,
    });
    const database = recordingSql();

    const run = await restore({ dir, project: project({ load: (prepared) => loadRows(database.sql, prepared, columnsIn(prepared)) }) });

    expect(run.errors).toBe("");
    expect(run.code).toBe(0);
    expect(run.out).toContain("Images: 1 of 1 restored.");
    expect(run.out).toContain("Result: complete.");
    expect(run.project.uploads).toEqual([{ target: `${A}/${A2}.png`, bytes: IMAGE }]);
    // The snapshot records the name, which passed every check...
    const picture = run.project.loaded()!.accounts[0].items.find((item) => item.id === A2)!.blocks.find((block) => block.table === "public.items")!;
    expect(picture.columns).toEqual(["id", "user_id", "file_path", "small_file_path"]);
    expect(picture.rows).toEqual([[A2, A, `${A}/${A2}.png`, small]]);
    // ... and the load sends none in its place; the note, from before the column, goes as it was.
    const items = database.copied.get("public.items")!.split("\n").filter(Boolean);
    expect(items).toContain(`${A2}\t${A}\t${A}/${A2}.png\t\\N`);
    expect(items).toContain(`${A1}\t${A}\t\\N`);
    expect(database.copied.get("public.items")).not.toContain(".small.");
  });

  it("prints counts and opaque names only: no account, address or key", async () => {
    const fixture = await writeBackup();
    const blob = path.join(fixture.dir, "blobs", fixture.ids[`item:${A1}`]);
    writeFileSync(blob, Buffer.concat([readFileSync(blob), Buffer.from([0])]));

    const run = await restore({ dir: fixture.dir });

    const printed = `${run.out}\n${run.errors}`;
    for (const secret of [A, B, A1, A2, "example.com", mainKeySettings().key!, identity, "made-up-secret-key"]) expect(printed).not.toContain(secret);
    expect(printed).toContain(fixture.names[`item:${A1}`]);
  });

  it("finds no proven snapshot with a wrong main key (snapshot_unverified, proof_fails), and loads nothing", async () => {
    const fixture = await writeBackup();
    // The same id as the made-up key, so only the key itself is wrong.
    const other = makeContentKey(madeUpId());

    const run = await restore({ dir: fixture.dir, mainKeys: [other] });

    expectNothingLoaded(run);
    expect(run.errors).toContain(`snapshot_unverified: no version of any snapshot passed its checks, so nothing was loaded:\n  runs/${STAMP0}.age, uploaded 2026-12-18T01:20:00.000Z, version ${fixture.snapshotVersion}: proof_fails`);
    expect(run.project.calls).toEqual([]);
  });

  it("refuses, with main_key_check_failed, a proven snapshot whose account key the main key given did not wrap", async () => {
    const other = makeContentKey(madeUpId());
    const { dir } = await writeBackup({ wrapWith: { [A]: other } });

    const run = await restore({ dir });

    expectNothingLoaded(run);
    expect(run.errors).toContain("main_key_check_failed");
    expect(run.out).not.toContain("Main-key check passed.");
  });

  it("needs the main key the proof names (needs_main_key)", async () => {
    const { dir } = await writeBackup();
    const run = await restore({ dir, mainKeys: [makeContentKey("k7")] });
    expectNothingLoaded(run);
    expect(run.errors).toContain(`: needs_main_key ${madeUpId()}`);
  });

  it("refuses a key file whose check value belongs to another key, before it reads the backup", async () => {
    const { dir } = await writeBackup();
    const right = mainKeySettings();

    const run = await restore({ dir, mainKeys: [{ key: right.key!, check: makeContentKey("k0").check }] });

    expect(run.code).toBe(1);
    expect(run.errors).toContain("main_key_check_failed");
    expect(run.project.calls).toEqual([]);
  });

  it("refuses another age key: no snapshot opens (not_decryptable), and nothing is loaded", async () => {
    const { dir } = await writeBackup();
    const other = await generateX25519Identity();

    const run = await restore({ dir, ageKey: ageKeyText(other, await identityToRecipient(other)) });

    expectNothingLoaded(run);
    expect(run.errors).toContain(": not_decryptable");
    expect(run.project.calls).toEqual([]);
  });

  it("refuses a target that is not empty, and loads nothing", async () => {
    const { dir } = await writeBackup();
    const stand = project({ notEmpty: true });

    const run = await restore({ dir, project: stand });

    expect(run.code).toBe(1);
    expect(run.errors).toContain("not empty");
    expect(stand.calls).toEqual(["check", "end"]);
  });

  it("reports incomplete, never complete, and names the object, when an item's copy is not what the snapshot names", async () => {
    const fixture = await writeBackup();
    const blob = path.join(fixture.dir, "blobs", fixture.ids[`item:${A1}`]);
    const bytes = readFileSync(blob);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(blob, bytes);

    const run = await restore({ dir: fixture.dir });

    expect(run.code).toBe(2);
    expect(run.out).toContain(`Missing or bad objects (1):\n${fixture.names[`item:${A1}`]}`);
    expect(run.out).toContain("Result: incomplete.");
    expect(run.out).not.toContain("Result: complete.");
    expect(run.project.loaded()!.accounts[0].items.map((item) => item.id)).toEqual([A2]);
  });

  it("leaves a whole account out when its account object is missing, lists its objects, and loads the rest (incomplete)", async () => {
    const fixture = await writeBackup();
    rmSync(path.join(fixture.dir, "blobs", fixture.ids[`account:${A}`]));

    const run = await restore({ dir: fixture.dir });

    expect(run.code).toBe(2);
    expect(run.out).toContain("Result: incomplete.");
    expect(run.project.loaded()!.accounts.map((account) => account.user)).toEqual([B]);
    for (const key of [`account:${A}`, `item:${A1}`, `item:${A2}`, `item:${A3}`, `file:${A2}`]) expect(run.out).toContain(fixture.names[key]);
  });

  it("still reports incomplete, leaving the item out, for an object it fetched and decrypted but can't read", async () => {
    // What the run sealed is not the backup's text: the snapshot's SHA-256 matches, the rows can't be read.
    const fixture = await writeBackup({ change: (kind, _user, item, text) => (kind === "item" && item === A1 ? "not a backup's rows" : text) });

    const run = await restore({ dir: fixture.dir });

    expect(run.code).toBe(2);
    expect(run.out).toContain(`Missing or bad objects (1):\n${fixture.names[`item:${A1}`]}`);
    expect(run.out).toContain("Result: incomplete.");
    expect(run.project.loaded()!.accounts[0].items.map((item) => item.id)).toEqual([A2]);
  });

  it("lists every version of every snapshot, oldest first, checking nothing, with any other name under runs/ escaped", async () => {
    const fixture = await writeBackup();
    const later = T0 + 6 * HOUR;
    fixture.at(later);
    const empty = await putSnapshot(fixture.store, later, buildSnapshot({ at: new Date(later), migration: "20261218150000", commit: null, accounts: [] }));
    const planted = await plant(fixture.store, snapshotName(new Date(T0)), Buffer.from("anything"));
    await fixture.store.put("runs/notes‮.txt", new Uint8Array([1]));

    const listed: string[] = [];
    expect(await main(["--list", "--from-dir", fixture.dir], { env: {}, log: (line: string) => listed.push(line), error: () => {} })).toBe(0);
    const text = listed.join("\n");
    expect(text).toContain("This list checks nothing: a restore uses only a version whose proof checks with your main key.");
    expect(text).toMatch(new RegExp(`\\n${STAMP0}\\n  uploaded 2026-12-18T01:20:00\\.000Z, \\d+ bytes, version ${fixture.snapshotVersion}\\n  uploaded 2026-12-18T07:20:00\\.000Z, \\d+ bytes, version ${planted.versionId}\\n${stampOf(later)}\\n  uploaded 2026-12-18T07:20:00\\.000Z, \\d+ bytes, version ${empty.versionId}\\n`));
    expect(text).toContain('Under runs/ but not a snapshot\'s name, never restored:\n  "runs/notes\\u202e.txt", uploaded 2026-12-18T07:20:00.000Z, 1 bytes');
    expect(text).not.toContain("‮");

    const newest = await restore({ dir: fixture.dir });
    expect(newest.out).toContain(`Snapshot ${stampOf(later)}`);
    expect(newest.out).toContain("Loaded 0 of 0 accounts");
    // The later snapshot names no account, as after every account was
    // deleted: deletions taken from it would leave both out (USE-178).
    const chosen = await restore({ dir: fixture.dir, extra: ["--at", STAMP0, "--deletions-from", STAMP0] });
    expect(chosen.code).toBe(0);
    expect(chosen.out).toContain("Loaded 2 of 2 accounts");
  });

  it("refuses a folder with no snapshot", async () => {
    const dir = folder();
    await new FakeStore({ dir }).put(objectName(recipient, "account", A, null), new Uint8Array([1]));

    const run = await restore({ dir });

    expect(run.code).toBe(1);
    expect(run.errors).toContain("There is no snapshot under runs/.");
  });
});

describe("what someone else put in the bucket (decision 162)", () => {
  it.each([
    ["after the genuine one", T0 + HOUR],
    ["before the genuine one", T0 - 60_000],
  ])("restores the genuine version when another is uploaded over its name %s, loads none of it, and warns", async (_when, uploadedAt) => {
    const fixture = await writeBackup();
    fixture.at(uploadedAt);
    // An account object of their own, with QA's service_role sign-in row, as a version of A's name, and a snapshot naming it.
    const rows = await sealText(recipient, payloadText([block("auth.users", [userRow(A, { role: "service_role" })]), block("auth.identities", [emailIdentity(A)])]));
    const object = await fixture.store.put(fixture.names[`account:${A}`], rows);
    const name = snapshotName(new Date(T0));
    const theirs = buildSnapshot({
      at: new Date(T0),
      migration: "20261218150000",
      commit: null,
      accounts: [{ user: A, objects: [{ kind: "account", item: null, name: fixture.names[`account:${A}`], versionId: object.versionId, sha256: sha256Hex(rows), size: rows.byteLength }] }],
    });
    const planted = await plant(fixture.store, name, plantedText(name, theirs));

    const run = await restore({ dir: fixture.dir });

    expect(run.code).toBe(0);
    expect(run.out).toContain("Result: complete.");
    expect(run.out).toContain(`Warning: other versions of snapshot ${STAMP0} did not pass their checks, and are not used:\n  ${name}, uploaded ${new Date(uploadedAt).toISOString()}, version ${planted.versionId}: proof_fails`);
    expect(run.out).toContain("replace it");
    const loaded = run.project.loaded()!;
    expect(loaded.accounts.map((account) => account.user)).toEqual([A, B]);
    expect(JSON.stringify(loaded)).not.toContain("service_role");
  });

  it("stops at a newer snapshot with no proven version (newer_snapshots_failed), naming it and the newest proven one; the flags it gives restore that one at once", async () => {
    const fixture = await writeBackup();
    const later = T0 + 6 * HOUR;
    fixture.at(later);
    const name = snapshotName(new Date(later));
    const planted = await plant(fixture.store, name, plantedText(name, buildSnapshot({ at: new Date(later), migration: "20261218150000", commit: null, accounts: [] })));

    const run = await restore({ dir: fixture.dir });

    expectNothingLoaded(run);
    expect(run.project.calls).toEqual([]);
    expect(run.errors).toContain(`newer_snapshots_failed: no version of the newest snapshots passed its checks, so nothing was loaded:\n  ${name}, uploaded 2026-12-18T07:20:00.000Z, version ${planted.versionId}: proof_fails`);
    // With --deletions-from too, or the same planted snapshot would stop it again (USE-178).
    expect(run.errors).toContain(`The newest snapshot that passes is ${STAMP0}. To restore it, losing what is newer, run this again with --at ${STAMP0} --deletions-from ${STAMP0}.`);

    const chosen = await restore({ dir: fixture.dir, extra: ["--at", STAMP0, "--deletions-from", STAMP0] });
    expect(chosen.code).toBe(0);
    expect(chosen.out).toContain(`Deletions taken from snapshot ${STAMP0}.`);
    expect(chosen.out).toContain("Result: complete.");
  });

  it("with --at, uses only the snapshot named, even when an older one is proven", async () => {
    const fixture = await writeBackup();
    const later = T0 + 6 * HOUR;
    fixture.at(later);
    const name = snapshotName(new Date(later));
    await plant(fixture.store, name, plantedText(name, buildSnapshot({ at: new Date(later), migration: "20261218150000", commit: null, accounts: [] })));

    const run = await restore({ dir: fixture.dir, extra: ["--at", stampOf(later)] });

    expectNothingLoaded(run);
    expect(run.errors).toContain(`snapshot_unverified: no version of snapshot ${stampOf(later)} passed its checks`);
    expect(run.errors).not.toContain(STAMP0);
  });

  it("finds the genuine snapshot when its name is hidden", async () => {
    const fixture = await writeBackup();
    fixture.at(T0 + HOUR);
    await fixture.store.hide(snapshotName(new Date(T0)));

    const run = await restore({ dir: fixture.dir });

    expect(run.code).toBe(0);
    expect(run.out).toContain(`Snapshot ${STAMP0}`);
    expect(run.out).toContain("Result: complete.");
  });

  it("refuses a snapshot from before the proof (older_format); a bucket with only those has none to restore", async () => {
    const fixture = await writeBackup();
    const dir = folder();
    const store = new FakeStore({ dir, now: () => T0 });
    const older = await store.put(snapshotName(new Date(T0)), await sealText(recipient, JSON.stringify({ ...fixture.snapshot, version: 1 })));

    const run = await restore({ dir });

    expectNothingLoaded(run);
    expect(run.errors).toContain(`snapshot_unverified: no version of any snapshot passed its checks, so nothing was loaded:\n  runs/${STAMP0}.age, uploaded 2026-12-18T01:20:00.000Z, version ${older.versionId}: older_format`);
  });

  it("refuses a proven snapshot copied to another name (proof_fails), and one whose createdAt is not its stamp's second (malformed)", async () => {
    const fixture = await writeBackup();
    const later = T0 + HOUR;
    fixture.at(later);
    const copied = await fixture.store.put(snapshotName(new Date(later)), readFileSync(path.join(fixture.dir, "blobs", fixture.snapshotVersion)));
    const copiedRun = await restore({ dir: fixture.dir, extra: ["--at", stampOf(later)] });
    expectNothingLoaded(copiedRun);
    expect(copiedRun.errors).toContain(`version ${copied.versionId}: proof_fails`);

    // Proven by the right key, as a run would, but made at T0 and named an hour later.
    const shiftedAt = T0 + 2 * HOUR;
    fixture.at(shiftedAt);
    const shifted = await putSnapshot(fixture.store, shiftedAt, fixture.snapshot);
    const shiftedRun = await restore({ dir: fixture.dir, extra: ["--at", stampOf(shiftedAt)] });
    expectNothingLoaded(shiftedRun);
    expect(shiftedRun.errors).toContain(`version ${shifted.versionId}: malformed`);
  });

  const proven = (name: string, snapshot: unknown) => withMainKey(mainKeySettings(), () => provenSnapshot(name, Buffer.from(JSON.stringify(snapshot))));
  const tagStart = (text: Buffer) => text.indexOf(`\nproof ${madeUpId()} `) + `\nproof ${madeUpId()} `.length;
  const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

  it.each([
    ["a byte of the JSON", "proof_fails", (text: Buffer) => text.indexOf("20261218150000") + 13, () => "1".charCodeAt(0)],
    ["the tag's first character", "proof_fails", tagStart, (byte: number) => (byte === 0x41 ? 0x42 : 0x41)],
    // The same 32 bytes, written another way: only the one way is taken.
    ["the tag's unused last bits", "malformed", (text: Buffer) => tagStart(text) + 42, (byte: number) => BASE64URL.charCodeAt(BASE64URL.indexOf(String.fromCharCode(byte)) ^ 1)],
    ["the format line", "malformed", () => 0, () => "T".charCodeAt(0)],
  ])("refuses a snapshot with %s changed (%s)", async (_what, reason, where, value) => {
    const fixture = await writeBackup();
    const later = T0 + HOUR;
    fixture.at(later);
    const name = snapshotName(new Date(later));
    const text = Buffer.from(await proven(name, buildSnapshot({ at: new Date(later), migration: "20261218150000", commit: null, accounts: [] })));
    const at = where(text);
    text[at] = value(text[at]);
    const changed = await plant(fixture.store, name, text);

    const run = await restore({ dir: fixture.dir, extra: ["--at", stampOf(later)] });

    expectNothingLoaded(run);
    expect(run.errors).toContain(`version ${changed.versionId}: ${reason}`);
  });

  it("checks the proof before it reads the JSON: text that is not JSON fails its proof, not its parse", async () => {
    const fixture = await writeBackup();
    const later = T0 + HOUR;
    fixture.at(later);
    const name = snapshotName(new Date(later));
    const tag = snapshotProofTag(randomBytes(32), madeUpId(), name, Buffer.from("not json")).toString("base64url");
    const planted = await plant(fixture.store, name, Buffer.from(`tuckaway-backup-snapshot 2\nproof ${madeUpId()} ${tag}\nnot json`));

    const run = await restore({ dir: fixture.dir, extra: ["--at", stampOf(later)] });

    expect(run.errors).toContain(`version ${planted.versionId}: proof_fails`);
  });

  it("refuses a snapshot that unzips past the limit (too_large), and one stored over it", async () => {
    const fixture = await writeBackup();
    const later = T0 + HOUR;
    fixture.at(later);
    const name = snapshotName(new Date(later));
    // 8 MiB of spaces after the format line: a few kilobytes stored.
    const bomb = Buffer.alloc(8 * 1024 * 1024, 0x20);
    bomb.write("tuckaway-backup-snapshot 2\n");
    const planted = await plant(fixture.store, name, bomb);

    const run = await restore({ dir: fixture.dir, extra: ["--at", stampOf(later)], limits: { textBytes: 1024 * 1024, storedBytes: RUN_LIMITS.storedBytes } });
    expectNothingLoaded(run);
    expect(run.errors).toContain(`version ${planted.versionId}: too_large`);

    const small = await restore({ dir: fixture.dir, extra: ["--at", STAMP0], limits: { textBytes: RUN_LIMITS.textBytes, storedBytes: 100 } });
    expectNothingLoaded(small);
    expect(small.errors).toContain(`version ${fixture.snapshotVersion}: too_large`);
  });
});

describe("deletions taken from a later snapshot (USE-178, decision 196)", () => {
  const LATER = T0 + 6 * HOUR;
  const STAMP_LATER = "20261218T072000Z";
  const EVERYTHING = { [A]: [A1, A2], [B]: [B1] };

  /** Each loaded account with its loaded items, what it left out as deleted before the snapshot, and what after. */
  const shape = (run: Awaited<ReturnType<typeof restore>>) => run.project.loaded()!.accounts.map((account) => [account.user, account.items.map((item) => item.id), account.deleted, account.gone]);

  it("leaves out, whole, an account the later snapshot doesn't name: none of its rows, items or images (cross-account)", async () => {
    const fixture = await writeBackup();
    await putLater(fixture, LATER, { [A]: [A1, A2] });

    const run = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });

    expect(run.errors).toBe("");
    expect(run.code).toBe(0);
    expect(run.out).toContain(`Snapshot ${STAMP0}, made 2026-12-18T01:20:00.000Z`);
    expect(run.out).toContain(`Deletions taken from snapshot ${STAMP_LATER}.`);
    expect(run.out).toContain("Loaded 1 of 2 accounts and 2 of 4 items (1 left out as deleted before the snapshot; 1 account and 0 items left out as deleted after it).");
    expect(run.out).toContain("Result: complete.");
    expect(shape(run)).toEqual([[A, [A1, A2], 1, []]]);
    expect(run.project.loaded()!.accountsGone).toBe(1);
    // Nothing of B's: not its sign-in row, not its rows, not its item.
    expect(JSON.stringify(run.project.loaded())).not.toContain(B);
    expect(run.project.uploads).toEqual([{ target: `${A}/${A2}.png`, bytes: IMAGE }]);
  });

  it("leaves out, with its image, an item the later snapshot doesn't name, and gives it a tombstone at that snapshot's time", async () => {
    const fixture = await writeBackup();
    await putLater(fixture, LATER, { [A]: [A1], [B]: [B1] });

    const run = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });

    expect(run.code).toBe(0);
    expect(run.out).toContain("Loaded 2 of 2 accounts and 2 of 4 items (1 left out as deleted before the snapshot; 0 accounts and 1 item left out as deleted after it).");
    expect(run.out).toContain("Images: 0 of 0 restored.");
    expect(run.out).toContain("Result: complete.");
    expect(shape(run)).toEqual([
      [A, [A1], 1, [A2]],
      [B, [B1], 0, []],
    ]);
    // The tombstone's time: by then it was gone (tests/db/backup.test.ts loads it).
    expect(run.project.loaded()!.goneAt).toBe(new Date(LATER).toISOString());
    expect(run.project.uploads).toEqual([]);
  });

  it("matches (account, item) pairs, not bare item ids: an item the later snapshot names under another account is left out (cross-account)", async () => {
    const fixture = await writeBackup();
    await putLater(fixture, LATER, { [A]: [A2], [B]: [B1, A1] });

    const run = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });

    expect(run.code).toBe(0);
    expect(shape(run)).toEqual([
      [A, [A2], 1, [A1]],
      [B, [B1], 0, []],
    ]);
  });

  it("matches by the ids in the snapshots, so a later snapshot made under a new age key leaves nothing out wrongly", async () => {
    const fixture = await writeBackup();
    const newer = await generateX25519Identity();
    const newerRecipient = await identityToRecipient(newer);
    const later = await putLater(fixture, LATER, EVERYTHING, { to: newerRecipient });
    // Every object has a new name under the new key.
    const names = (snapshot: Snapshot) => snapshot.accounts.flatMap((account) => account.objects.map((object) => object.name));
    expect(names(later.snapshot).filter((name) => names(fixture.snapshot).includes(name))).toEqual([]);

    // The age key file holds both keys, one per line, as the README says.
    const both = `${ageKeyText(identity, recipient)}${ageKeyText(newer, newerRecipient)}`;
    const run = await restore({ dir: fixture.dir, ageKey: both, extra: ["--at", STAMP0] });

    expect(run.code).toBe(0);
    expect(run.out).toContain(`Deletions taken from snapshot ${STAMP_LATER}.`);
    expect(run.out).toContain("Loaded 2 of 2 accounts and 3 of 4 items (1 left out as deleted before the snapshot; 0 accounts and 0 items left out as deleted after it).");
    expect(shape(run)).toEqual([
      [A, [A1, A2], 1, []],
      [B, [B1], 0, []],
    ]);

    // With the old key alone the later snapshot can't be opened, and it says which flag restores anyway.
    const oldOnly = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });
    expectNothingLoaded(oldOnly);
    expect(oldOnly.errors).toContain(`version ${later.versionId}: not_decryptable`);
    expect(oldOnly.errors).toContain(`To restore ${STAMP0} taking deletions from ${STAMP0}, run this again with --deletions-from ${STAMP0}.`);
  });

  it("is still complete after the lifecycle rule deleted what was deleted after the snapshot; a missing object of an item still named is not", async () => {
    const fixture = await writeBackup();
    await putLater(fixture, LATER, { [A]: [A1] });
    // The later run hid the deleted account's names and the deleted item's, and 30 days later the lifecycle rule deleted them.
    for (const key of [`account:${B}`, `item:${B1}`, `item:${A2}`, `file:${A2}`]) await fixture.store.hide(fixture.names[key]);
    fixture.store.runLifecycle(T0 + 30 * 24 * HOUR + 12 * HOUR);
    for (const key of [`account:${B}`, `item:${B1}`, `item:${A2}`, `file:${A2}`]) expect(fixture.store.versionsOf(fixture.names[key])).toEqual([]);
    // Both snapshots are hidden by now, and still read.
    expect(fixture.store.latest(snapshotName(new Date(T0)))?.action).toBe("hide");
    expect(fixture.store.latest(snapshotName(new Date(LATER)))?.action).toBe("hide");

    const run = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });

    expect(run.code).toBe(0);
    expect(run.out).toContain("Loaded 1 of 2 accounts and 1 of 4 items (1 left out as deleted before the snapshot; 1 account and 1 item left out as deleted after it).");
    expect(run.out).toContain("Result: complete.");
    expect(shape(run)).toEqual([[A, [A1], 1, [A2]]]);

    fixture.store.removeAsOther(fixture.names[`item:${A1}`]);
    const missing = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });
    expect(missing.code).toBe(2);
    expect(missing.out).toContain(`Missing or bad objects (1):\n${fixture.names[`item:${A1}`]}`);
    expect(missing.out).toContain("Result: incomplete.");
  });

  it("reads no hide marker: one older than the snapshot on a name uploaded again, and one on each of the later snapshot's names, change nothing", async () => {
    const fixture = await writeBackup();
    // Before the snapshot, someone hid A1's name; the tamper check uploaded it again.
    fixture.at(T0 - HOUR);
    await fixture.store.hide(fixture.names[`item:${A1}`]);
    fixture.at(T0 + HOUR);
    await fixture.store.put(fixture.names[`item:${A1}`], readFileSync(path.join(fixture.dir, "blobs", fixture.ids[`item:${A1}`])));
    await putLater(fixture, LATER, EVERYTHING);
    fixture.at(LATER + HOUR);
    for (const name of [...Object.values(fixture.names), snapshotName(new Date(LATER))]) await fixture.store.hide(name);

    const run = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });

    expect(run.code).toBe(0);
    expect(run.out).toContain("Loaded 2 of 2 accounts and 3 of 4 items (1 left out as deleted before the snapshot; 0 accounts and 0 items left out as deleted after it).");
    expect(run.out).toContain("Result: complete.");
  });

  it("stops when the newest snapshot has no proven version (newer_snapshots_failed), naming it, and restores with the --deletions-from it gives", async () => {
    const fixture = await writeBackup();
    fixture.at(LATER);
    const name = snapshotName(new Date(LATER));
    const planted = await plant(fixture.store, name, plantedText(name, buildSnapshot({ at: new Date(LATER), migration: "20261218150000", commit: null, accounts: [] })));

    const run = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });

    expectNothingLoaded(run);
    expect(run.project.calls).toEqual([]);
    expect(run.errors).toContain(`newer_snapshots_failed: no version of the newest snapshots passed its checks, so nothing was loaded:\n  ${name}, uploaded 2026-12-18T07:20:00.000Z, version ${planted.versionId}: proof_fails`);
    expect(run.errors).toContain(`The newest snapshot that passes is ${STAMP0}. To restore ${STAMP0} taking deletions from ${STAMP0}, run this again with --deletions-from ${STAMP0}.`);
    expect(run.errors).toContain("replace the writer key");

    const named = await restore({ dir: fixture.dir, extra: ["--at", STAMP0, "--deletions-from", STAMP0] });
    expect(named.code).toBe(0);
    expect(named.out).toContain(`Deletions taken from snapshot ${STAMP0}.`);
    expect(named.out).toContain("Loaded 2 of 2 accounts and 3 of 4 items (1 left out as deleted before the snapshot; 0 accounts and 0 items left out as deleted after it).");
  });

  it("names each newer snapshot that failed and the newest that passes, when one between them passes", async () => {
    const fixture = await writeBackup();
    await putLater(fixture, LATER, { [A]: [A1], [B]: [B1] });
    const newest = T0 + 12 * HOUR;
    fixture.at(newest);
    const name = snapshotName(new Date(newest));
    const planted = await plant(fixture.store, name, plantedText(name, buildSnapshot({ at: new Date(newest), migration: "20261218150000", commit: null, accounts: [] })));

    const run = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });

    expectNothingLoaded(run);
    expect(run.errors).toContain(`  ${name}, uploaded 2026-12-18T13:20:00.000Z, version ${planted.versionId}: proof_fails`);
    expect(run.errors).toContain(`The newest snapshot that passes is ${STAMP_LATER}. To restore ${STAMP0} taking deletions from ${STAMP_LATER}, run this again with --deletions-from ${STAMP_LATER}.`);

    const named = await restore({ dir: fixture.dir, extra: ["--at", STAMP0, "--deletions-from", STAMP_LATER] });
    expect(named.code).toBe(0);
    expect(shape(named)).toEqual([
      [A, [A1], 1, [A2]],
      [B, [B1], 0, []],
    ]);
  });

  it("stops, naming the key, when the newest snapshot was proven with a main key not given (needs_main_key)", async () => {
    const fixture = await writeBackup();
    const k1 = makeContentKey("k1");
    await putLater(fixture, LATER, EVERYTHING, { prove: { key: k1.key, check: k1.check } });

    const run = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });

    expectNothingLoaded(run);
    expect(run.errors).toContain(": needs_main_key k1");
    expect(run.errors).toContain(`run this again with --deletions-from ${STAMP0}.`);
  });

  it("takes deletions from the snapshot --deletions-from names: the one restored leaves nothing out, one between leaves out only what it no longer holds", async () => {
    const fixture = await writeBackup();
    await putLater(fixture, LATER, { [A]: [A1], [B]: [B1] });
    await putLater(fixture, T0 + 12 * HOUR, { [A]: [A1] });

    const itself = await restore({ dir: fixture.dir, extra: ["--at", STAMP0, "--deletions-from", STAMP0] });
    expect(itself.code).toBe(0);
    expect(itself.out).toContain(`Deletions taken from snapshot ${STAMP0}.`);
    expect(itself.out).toContain("(1 left out as deleted before the snapshot; 0 accounts and 0 items left out as deleted after it).");
    expect(shape(itself)).toEqual([
      [A, [A1, A2], 1, []],
      [B, [B1], 0, []],
    ]);

    const between = await restore({ dir: fixture.dir, extra: ["--at", STAMP0, "--deletions-from", STAMP_LATER] });
    expect(between.out).toContain(`Deletions taken from snapshot ${STAMP_LATER}.`);
    expect(shape(between)).toEqual([
      [A, [A1], 1, [A2]],
      [B, [B1], 0, []],
    ]);

    const newest = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });
    expect(newest.out).toContain("Deletions taken from snapshot 20261218T132000Z.");
    expect(shape(newest)).toEqual([[A, [A1], 1, [A2]]]);
  });

  it("refuses --deletions-from older than the snapshot restored (usage), one that isn't there (no_snapshot), and one with no proven version (snapshot_unverified)", async () => {
    const fixture = await writeBackup();
    await putLater(fixture, LATER, EVERYTHING);

    const older = await restore({ dir: fixture.dir, extra: ["--at", STAMP_LATER, "--deletions-from", STAMP0] });
    expectNothingLoaded(older);
    expect(older.errors).toContain("--deletions-from must name the snapshot restored or a newer one");
    // Without --at the newest is restored, so it must be the newest.
    const olderThanNewest = await restore({ dir: fixture.dir, extra: ["--deletions-from", STAMP0] });
    expectNothingLoaded(olderThanNewest);
    expect(olderThanNewest.errors).toContain("--deletions-from must name the snapshot restored or a newer one");

    const absent = await restore({ dir: fixture.dir, extra: ["--at", STAMP0, "--deletions-from", "20261218T080000Z"] });
    expectNothingLoaded(absent);
    expect(absent.errors).toContain("There is no snapshot with the stamp --deletions-from names.");

    const plantedAt = T0 + 3 * HOUR;
    fixture.at(plantedAt);
    const name = snapshotName(new Date(plantedAt));
    const planted = await plant(fixture.store, name, plantedText(name, buildSnapshot({ at: new Date(plantedAt), migration: "20261218150000", commit: null, accounts: [] })));
    const unproven = await restore({ dir: fixture.dir, extra: ["--at", STAMP0, "--deletions-from", stampOf(plantedAt)] });
    expectNothingLoaded(unproven);
    expect(unproven.errors).toContain(`snapshot_unverified: no version of snapshot ${stampOf(plantedAt)}, which --deletions-from names, passed its checks, so nothing was loaded:\n  ${name}, uploaded 2026-12-18T04:20:00.000Z, version ${planted.versionId}: proof_fails`);
  });

  it("warns of a version of the later snapshot's name that failed, and uses the proven one", async () => {
    const fixture = await writeBackup();
    await putLater(fixture, LATER, { [A]: [A1, A2] });
    fixture.at(LATER + HOUR);
    const name = snapshotName(new Date(LATER));
    const planted = await plant(fixture.store, name, plantedText(name, buildSnapshot({ at: new Date(LATER), migration: "20261218150000", commit: null, accounts: [] })));

    const run = await restore({ dir: fixture.dir, extra: ["--at", STAMP0] });

    expect(run.code).toBe(0);
    expect(run.out).toContain(`Warning: other versions of snapshot ${STAMP_LATER} did not pass their checks, and are not used:\n  ${name}, uploaded 2026-12-18T08:20:00.000Z, version ${planted.versionId}: proof_fails`);
    expect(shape(run)).toEqual([[A, [A1, A2], 1, []]]);
  });

  describe("--check", () => {
    it("prints what a restore would load and leave out, and loads, revokes, puts back, uploads and downloads no image", async () => {
      const fixture = await writeBackup();
      await putLater(fixture, LATER, { [A]: [A1] });

      const run = await restore({ dir: fixture.dir, extra: ["--at", STAMP0, "--check"] });

      expect(run.errors).toBe("");
      expect(run.code).toBe(0);
      expect(run.out).toContain(`Deletions taken from snapshot ${STAMP_LATER}.`);
      expect(run.out).toContain("Main-key check passed. Row checks passed.");
      expect(run.out).toContain("Would load 1 of 2 accounts and 1 of 4 items (1 left out as deleted before the snapshot; 1 account and 1 item left out as deleted after it).");
      expect(run.out).toContain("Check only: nothing was loaded, and the images were not checked.");
      expect(run.out).not.toContain("Result:");
      expect(run.out).not.toContain("Capture tokens revoked");
      expect(run.project.calls).toEqual(["check", "fits", "end"]);
      expect(run.project.loaded()).toBeNull();
      expect(run.project.uploads).toEqual([]);
    });

    it("downloads no image: a missing one is found only by the restore", async () => {
      const fixture = await writeBackup();
      rmSync(path.join(fixture.dir, "blobs", fixture.ids[`file:${A2}`]));

      const check = await restore({ dir: fixture.dir, extra: ["--check"] });
      expect(check.code).toBe(0);
      expect(check.out).toContain("Would load 2 of 2 accounts and 3 of 4 items (1 left out as deleted).");

      const restored = await restore({ dir: fixture.dir });
      expect(restored.code).toBe(2);
      expect(restored.out).toContain(fixture.names[`file:${A2}`]);
    });

    it("exits 2 and lists a missing object; refuses a target that is not empty, as a restore does", async () => {
      const fixture = await writeBackup();
      rmSync(path.join(fixture.dir, "blobs", fixture.ids[`item:${A1}`]));

      const missing = await restore({ dir: fixture.dir, extra: ["--check"] });
      expect(missing.code).toBe(2);
      expect(missing.out).toContain(`Missing or bad objects (1):\n${fixture.names[`item:${A1}`]}`);
      expect(missing.out).toContain("Check only: nothing was loaded, and the images were not checked.");
      expect(missing.project.calls).toEqual(["check", "fits", "end"]);

      const stand = project({ notEmpty: true });
      const full = await restore({ dir: fixture.dir, extra: ["--check"], project: stand });
      expect(full.code).toBe(1);
      expect(full.errors).toContain("not empty");
      expect(stand.calls).toEqual(["check", "end"]);
    });
  });

  it("prints stamps, counts and opaque names only: no account, item, address or key", async () => {
    const fixture = await writeBackup();
    await putLater(fixture, LATER, { [A]: [A1] });
    const blob = path.join(fixture.dir, "blobs", fixture.ids[`item:${A1}`]);
    writeFileSync(blob, Buffer.concat([readFileSync(blob), Buffer.from([0])]));

    for (const extra of [["--at", STAMP0], ["--at", STAMP0, "--check"]]) {
      const run = await restore({ dir: fixture.dir, extra });
      expect(run.code).toBe(2);
      const printed = `${run.out}\n${run.errors}`;
      expect(printed).toContain(`Deletions taken from snapshot ${STAMP_LATER}.`);
      for (const secret of [A, B, A1, A2, A3, B1, "example.com", mainKeySettings().key!, identity, "made-up-secret-key"]) expect(printed).not.toContain(secret);
    }
  });
});

describe("main keys (decision 162)", () => {
  const k1 = makeContentKey("k1");
  const k2 = makeContentKey("k2");
  const oneKey: MainKeySettings = { key: k1.key, check: k1.check };
  const whileReplacing: MainKeySettings = { key: k1.key, check: k1.check, nextKey: k2.key, nextCheck: k2.check };

  it("needs the key that proved the snapshot (needs_main_key k1), and restores with it", async () => {
    const { dir } = await writeBackup({ wrapWith: { [A]: oneKey, [B]: oneKey }, proveWith: oneKey });

    const without = await restore({ dir, mainKeys: [k2] });
    expectNothingLoaded(without);
    expect(without.errors).toContain(": needs_main_key k1");

    const withBoth = await restore({ dir, mainKeys: [k2, k1] });
    expect(withBoth.code).toBe(0);
    expect(withBoth.out).toContain("Result: complete.");
  });

  it("restores a snapshot from while the main key was replaced (proof k2, accounts under k1 and k2) with both files", async () => {
    const { dir } = await writeBackup({ wrapWith: { [A]: oneKey, [B]: whileReplacing }, proveWith: whileReplacing });

    const both = await restore({ dir, mainKeys: [k1, k2] });
    expect(both.code).toBe(0);
    expect(both.out).toContain("Result: complete.");

    const newOnly = await restore({ dir, mainKeys: [k2] });
    expectNothingLoaded(newOnly);
    expect(newOnly.errors).toContain("main_key_check_failed");

    const oldOnly = await restore({ dir, mainKeys: [k1] });
    expectNothingLoaded(oldOnly);
    expect(oldOnly.errors).toContain(": needs_main_key k2");
  });
});

describe("the rows' checks (decision 163)", () => {
  const signIn = (change: Row): BackupOptions => ({ auth: { [A]: { users: [userRow(A, change)] } } });
  const identities = (rows: Row[]): BackupOptions => ({ auth: { [A]: { identities: rows } } });
  const factors = (rows: Row[]): BackupOptions => ({ auth: { [A]: { factors: rows } } });
  const TOKENS = ["confirmation_token", "recovery_token", "email_change_token_new", "email_change_token_current", "phone_change_token", "reauthentication_token"];

  it.each<[string, BackupOptions, string, string]>([
    ["a service_role sign-in row (QA's)", signIn({ role: "service_role" }), "auth.users", "role is authenticated"],
    ["another aud", signIn({ aud: "service_role" }), "auth.users", "aud is authenticated"],
    ["a sign-in row without role", signIn({ role: undefined }), "auth.users", "carries role and aud"],
    ["a sign-in row without aud", signIn({ aud: undefined }), "auth.users", "carries role and aud"],
    ["a super admin", signIn({ is_super_admin: "t" }), "auth.users", "not a super admin"],
    ["a single-sign-on user", signIn({ is_sso_user: "t" }), "auth.users", "not a single-sign-on user"],
    ["an anonymous user", signIn({ is_anonymous: "t" }), "auth.users", "not anonymous"],
    ...TOKENS.map((token): [string, BackupOptions, string, string] => [`a ${token}`, signIn({ [token]: "made-up-token" }), "auth.users", "no one-time token"]),
    ["a password", signIn({ encrypted_password: "$2a$10$madeupmadeupmadeupmadeuOmadeupmadeupmadeupmadeupmade" }), "auth.users", "no password"],
    ["a phone number", signIn({ phone: "15550100000" }), "auth.users", "no phone number"],
    ["two sign-in rows", { auth: { [A]: { users: [userRow(A), userRow(A)] } } }, "auth.users", "one row, the account's own"],
    ["no sign-in row", { auth: { [A]: { users: [] } } }, "auth.users", "one row, the account's own"],
    ["a github identity", identities([emailIdentity(A), { ...emailIdentity(A), provider: "github", provider_id: "12345", id: "00000000-0000-4000-8000-0000000000e3" }]), "auth.identities", "email or Google only"],
    ["an email identity whose provider_id is not the account's", identities([emailIdentity(A, { provider_id: B })]), "auth.identities", "the account's own email identity"],
    [
      "an email identity whose sub is not the account's",
      identities([emailIdentity(A, { identity_data: JSON.stringify({ sub: B, email: EMAILS[A], email_verified: false, phone_verified: false }) })]),
      "auth.identities",
      "the account's own email identity",
    ],
    ["an unverified factor", factors([totpFactor(A, { status: "unverified" })]), "auth.mfa_factors", "verified TOTP only"],
    ["a factor that isn't TOTP", factors([totpFactor(A, { factor_type: "phone" })]), "auth.mfa_factors", "verified TOTP only"],
    ["two verified factors", factors([totpFactor(A), totpFactor(A, { id: "00000000-0000-4000-8000-0000000000f2" })]), "auth.mfa_factors", "one authenticator"],
    ["an account with items and no key row", { auth: { [A]: { key: false } } }, "public.account_keys", "an account with items has its key"],
  ])("refuses %s (snapshot_rejected), naming the table, the rule and the object, and loads nothing", async (_what, options, table, rule) => {
    const fixture = await writeBackup(options);

    const run = await restore({ dir: fixture.dir });

    expectNothingLoaded(run);
    expect(run.errors).toBe(`snapshot_rejected: ${table}, rule "${rule}", in object ${fixture.names[`account:${A}`]}. Nothing was loaded.`);
    expect(run.project.calls).toEqual(["check", "end"]);
  });

  // Postgres reads each of these as true; a run writes only `f` or `\N` (QA's finding 1).
  const TRUE_SPELLINGS = ["true", "T", "TRUE", "yes", "on", "1", "y", " t", "t ", "tr", "Yes", "ON"];
  it.each(
    (
      [
        ["is_super_admin", "not a super admin"],
        ["is_sso_user", "not a single-sign-on user"],
        ["is_anonymous", "not anonymous"],
      ] as const
    ).flatMap(([column, rule]) => TRUE_SPELLINGS.map((spelling) => [column, JSON.stringify(spelling), spelling, rule] as const)),
  )("refuses %s written %s (snapshot_rejected), as Postgres would read it true", async (column, _shown, spelling, rule) => {
    const fixture = await writeBackup(signIn({ [column]: spelling }));

    const run = await restore({ dir: fixture.dir });

    expectNothingLoaded(run);
    expect(run.errors).toBe(`snapshot_rejected: auth.users, rule "${rule}", in object ${fixture.names[`account:${A}`]}. Nothing was loaded.`);
  });

  it("takes each of those flags left out, as \\N or as f, and nothing else", async () => {
    const flags = ["is_super_admin", "is_sso_user", "is_anonymous"];
    for (const value of [undefined, null, "f"]) {
      const run = await restore({ dir: (await writeBackup(signIn(Object.fromEntries(flags.map((flag) => [flag, value]))))).dir });
      expect(run.errors).toBe("");
      expect(run.code).toBe(0);
    }
    // False to Postgres too, but not as a run writes it.
    for (const value of ["false", "0", "n"]) {
      const run = await restore({ dir: (await writeBackup(signIn({ is_super_admin: value }))).dir });
      expectNothingLoaded(run);
      expect(run.errors).toContain('rule "not a super admin"');
    }
  });

  it.each<[string, BackupOptions, string, string]>([
    ["a sign-in row with another account's id", signIn({ id: B }), "auth.users", `account:${A}`],
    ["an identity row naming another account (QA's)", identities([emailIdentity(A, { user_id: B })]), "auth.identities", `account:${A}`],
    [
      "a key row naming another account, which is not taken for a wrong main key",
      { change: (kind, user, _item, text) => (kind === "account" && user === A ? text.replace(`\n${A}\t${madeUpId()}\t`, `\n${B}\t${madeUpId()}\t`) : text) },
      "public.account_keys",
      `account:${A}`,
    ],
    ["an item row naming another account", { change: (kind, _user, item, text) => (kind === "item" && item === A1 ? text.replace(`${A1}\t${A}`, `${A1}\t${B}`) : text) }, "public.items", `item:${A1}`],
    // QA round 3: the developer's choice that a block with no owner column is refused like one naming another account.
    [
      "an item block with no owner column",
      {
        change: (kind, _user, item, text) => {
          if (kind !== "item" || item !== A1) return text;
          const lines = text.split("\n");
          const head = lines.findIndex((line) => line.startsWith('COPY "public"."items" ('));
          const columns = /\((.*)\) FROM stdin;$/.exec(lines[head])![1].split(", ");
          const at = columns.indexOf('"user_id"');
          lines[head] = `COPY "public"."items" (${columns.filter((_, i) => i !== at).join(", ")}) FROM stdin;`;
          for (let i = head + 1; lines[i] !== "\\."; i++) lines[i] = lines[i].split("\t").filter((_, j) => j !== at).join("\t");
          return lines.join("\n");
        },
      },
      "public.items",
      `item:${A1}`,
    ],
  ])("refuses %s at once (snapshot_rejected), naming the table, the rule and the object, and loads nothing", async (_what, options, table, object) => {
    const fixture = await writeBackup(options);

    const run = await restore({ dir: fixture.dir });

    expectNothingLoaded(run);
    expect(run.errors).toBe(`snapshot_rejected: ${table}, rule "every row is the account's own", in object ${fixture.names[object]}. Nothing was loaded.`);
    expect(run.out).not.toContain("Main-key check passed.");
    expect(run.project.calls).toEqual(["check", "end"]);
  });

  it("refuses another account's item object listed under this one, in a proven snapshot (snapshot_rejected)", async () => {
    const fixture = await writeBackup();
    const later = T0 + HOUR;
    fixture.at(later);
    // B's item listed under A, in a snapshot proven with the main key.
    const [a, b] = fixture.snapshot.accounts;
    const accounts = [
      { user: A, objects: [...a.objects, ...b.objects.filter((object) => object.item === B1)] },
      { user: B, objects: b.objects.filter((object) => object.item !== B1) },
    ];
    await putSnapshot(fixture.store, later, buildSnapshot({ at: new Date(later), migration: "20261218150000", commit: null, accounts }));

    const run = await restore({ dir: fixture.dir });

    expectNothingLoaded(run);
    expect(run.errors).toBe(`snapshot_rejected: public.items, rule "every row is the account's own", in object ${fixture.names[`item:${B1}`]}. Nothing was loaded.`);
  });

  // The failing cases of tests/db/google-identities.test.ts, on A's address at its Workspace domain.
  const email = EMAILS[A];
  it.each<[string, Record<string, unknown>]>([
    ["an unverified address", workspaceData({ email_verified: false })],
    [
      "an address whose verification is missing",
      (() => {
        const data = workspaceData();
        delete data.email_verified;
        return data;
      })(),
    ],
    ["email_verified as the string false", workspaceData({ email_verified: "false" })],
    ["email_verified as 1", workspaceData({ email_verified: 1 })],
    ["another domain with no hd", googleData(email)],
    ["another domain with an empty hd", googleData(email, { custom_claims: { hd: "" } })],
    ["a Workspace address whose hd is another domain", googleData(email, { custom_claims: { hd: "example.org" } })],
    ["a Workspace address whose hd is its parent domain", googleData(email, { custom_claims: { hd: "com" } })],
    ["an hd at the top level instead of in custom_claims", googleData(email, { hd: "example.com" })],
    ["no address", googleData("", { custom_claims: { hd: "example.com" } })],
    ["an address with two @", googleData(`x@${email}`, { custom_claims: { hd: "example.com" } })],
    ["the account's address with the Kelvin sign for k", googleData(email.replace("k", "K"), { custom_claims: { hd: "example.com" } })],
    ["the account's address with a Cyrillic a", googleData(email.replace("a", "а"), { custom_claims: { hd: "example.com" } })],
    ["a full-width @", googleData(email.replace("@", "＠"), { custom_claims: { hd: "example.com" } })],
    ["a trailing space", googleData(`${email} `, { custom_claims: { hd: "example.com" } })],
    ["a trailing newline", googleData(`${email}\n`, { custom_claims: { hd: "example.com" } })],
    ["another account's address", googleData(EMAILS[B], { custom_claims: { hd: "example.com" } })],
  ])("refuses a Google identity with %s (snapshot_rejected)", async (_what, data) => {
    const fixture = await writeBackup(identities([emailIdentity(A), googleIdentity(A, data)]));

    const run = await restore({ dir: fixture.dir });

    expectNothingLoaded(run);
    expect(run.errors).toBe(`snapshot_rejected: auth.identities, rule "a Google identity google_identity_allowed takes", in object ${fixture.names[`account:${A}`]}. Nothing was loaded.`);
  });

  it("restores rows as Supabase writes them: an email identity, a Google identity and one verified authenticator factor", async () => {
    const { dir } = await writeBackup({ auth: { [A]: { identities: [emailIdentity(A), googleIdentity(A, workspaceData())], factors: [totpFactor(A)] } } });

    const run = await restore({ dir });

    expect(run.errors).toBe("");
    expect(run.code).toBe(0);
    const account = run.project.loaded()!.accounts.find((loaded) => loaded.user === A)!;
    const rowsIn = (table: string) => account.blocks.find((loaded) => loaded.table === table)!.rows.length;
    expect([rowsIn("auth.users"), rowsIn("auth.identities"), rowsIn("auth.mfa_factors")]).toEqual([1, 2, 1]);
  });

  it("leaves out an item any account's tombstones list, not only its own account's", async () => {
    const { dir } = await writeBackup({ deletions: { [A]: [A3, B1] } });

    const run = await restore({ dir });

    expect(run.code).toBe(0);
    expect(run.out).toContain("Loaded 2 of 2 accounts and 2 of 4 items (2 left out as deleted).");
    expect(run.project.loaded()!.accounts.map((account) => [account.user, account.items.map((item) => item.id), account.deleted])).toEqual([
      [A, [A1, A2], 1],
      [B, [], 1],
    ]);
  });
});

describe("its parts", () => {
  it("make the app's proof: the fixed vector of backup-proof.test.ts, and the run's limits", () => {
    const key = Buffer.from(Array.from({ length: 32 }, (_, index) => index));
    expect(snapshotProofTag(key, "k1", "runs/20261218T030000Z.age", Buffer.from('{"x":1}')).toString("base64url")).toBe("wSH6leOygN6Kvm5Zou7heYh3oZ8cIU_wXJ5o-g0xPEM");
    expect(SNAPSHOT_LIMITS).toEqual(RUN_LIMITS);
  });

  it("load a small copy's name as none, and every other block, or one from before USE-115, as it is (USE-115)", () => {
    const items = { table: "public.items", columns: ["id", "small_file_path", "file_path"], rows: [[A2, `${A}/${A2}.small.webp`, `${A}/${A2}.png`], [A1, "\\N", "\\N"]] };
    expect(withoutSmallCopy(items)).toEqual({ ...items, rows: [[A2, "\\N", `${A}/${A2}.png`], [A1, "\\N", "\\N"]] });
    expect(decodeCopyField(withoutSmallCopy(items).rows[0][1])).toBeNull();
    // A copy: the rows the checks read are left as they were.
    expect(items.rows[0][1]).toBe(`${A}/${A2}.small.webp`);
    const before = { table: "public.items", columns: ["id", "file_path"], rows: [[A2, `${A}/${A2}.png`]] };
    expect(withoutSmallCopy(before)).toBe(before);
    const other = { table: "public.jobs", columns: ["item_id", "small_file_path"], rows: [[A2, "kept"]] };
    expect(withoutSmallCopy(other)).toBe(other);
  });

  it("read the header and the tables the run writes", () => {
    expect(PAYLOAD_HEADER).toBe(WRITTEN_HEADER);
    expect(Object.keys(ACCOUNT_OBJECT_TABLES).sort()).toEqual([...AUTH_SOURCES.map((source) => `auth.${source.table}`), ...ACCOUNT_TABLES.map((table) => `public.${table}`)].sort());
    expect(Object.keys(ITEM_OBJECT_TABLES).sort()).toEqual(Object.keys(ITEM_TABLES).map((table) => `public.${table}`).sort());
  });

  it("take a Google identity only as google_identity_allowed does", () => {
    const gmail = "tuckaway-test-a@gmail.com";
    for (const [data, account] of [
      [googleData(gmail), gmail],
      [googleData("tuckaway-test-a@googlemail.com"), "tuckaway-test-a@googlemail.com"],
      [googleData(gmail.toUpperCase()), gmail],
      [googleData(gmail, { email_verified: "true" }), gmail],
      [workspaceData(), EMAILS[A]],
      [workspaceData({ custom_claims: { hd: "EXAMPLE.COM" } }), EMAILS[A]],
    ] as const) {
      expect(googleIdentityAllowed(data, account)).toBe(true);
    }
    for (const [data, account] of [
      [googleData(gmail), null],
      [googleData(gmail), `${gmail}K`],
      [googleData(gmail, { email: 5 }), gmail],
      // Printed as jsonb prints it, with spaces, an object is never an address.
      [googleData(gmail, { email: { a: "b@gmail.com" } }), '{"a":"b@gmail.com"}'],
      [workspaceData({ custom_claims: "example.com" }), EMAILS[A]],
      [workspaceData({ custom_claims: ["example.com"] }), EMAILS[A]],
      [null, gmail],
    ] as const) {
      expect(googleIdentityAllowed(data, account)).toBe(false);
    }
  });

  it("check a stored version's size before downloading it, and the bytes after", async () => {
    const downloads: string[] = [];
    const reader = {
      download: async (fileId: string) => {
        downloads.push(fileId);
        return new Uint8Array(200);
      },
    };
    const entry = { stamp: STAMP0, name: `runs/${STAMP0}.age`, versions: [] };
    const version = (size: number) => ({ fileId: "4_z1", name: entry.name, action: "upload", size, uploadedAt: T0 });
    const limits = { textBytes: 1000, storedBytes: 100 };

    expect(await checkSnapshotVersion({ reader, identities: [identity], mainKeys: new Map(), entry, version: version(101), limits })).toEqual({ reason: "too_large" });
    expect(downloads).toEqual([]);
    // Listed small, downloaded large.
    expect(await checkSnapshotVersion({ reader, identities: [identity], mainKeys: new Map(), entry, version: version(10), limits })).toEqual({ reason: "too_large" });
    expect(downloads).toEqual(["4_z1"]);
  });

  it("name only the table and the key, rule or column when the target refuses a row while loading", () => {
    // As postgres.js reports Postgres's errors. The message, detail and context hold the row: never printed.
    const row = { message: `duplicate key value violates unique constraint, ${A1}`, detail: `Key (id)=(${A1}) already exists.`, where: `COPY items, line 1: "${A1}"` };
    const said = (error: Record<string, unknown>) => {
      const refusal = loadRefusal(error, "public.items");
      expect(refusal).toBeInstanceOf(Refused);
      expect(refusal!.code).toBe("snapshot_rejected");
      expect(refusal!.message).not.toContain(A1);
      return refusal!.message;
    };
    const rolledBack = "The load was rolled back, so nothing was loaded.";

    expect(said({ code: "23505", constraint_name: "items_pkey", ...row })).toBe(`snapshot_rejected: public.items, unique key items_pkey: two rows have the same key. ${rolledBack}`);
    expect(said({ code: "23514", constraint_name: "items_kind_check", ...row })).toBe(`snapshot_rejected: public.items, constraint items_kind_check: a row breaks it. ${rolledBack}`);
    expect(said({ code: "23502", column_name: "user_id", ...row })).toBe(`snapshot_rejected: public.items, column user_id: a row breaks its rule. ${rolledBack}`);
    // A name that isn't a plain identifier is left out.
    expect(said({ code: "23505", constraint_name: `items_pkey ${A1}`, ...row })).toBe(`snapshot_rejected: public.items, a row breaks one of its rules. ${rolledBack}`);

    // A value its column's type can't hold (QA's round 3, finding 2): Postgres names the column only in COPY's context line, before the value.
    const value = (code: string, where: string) => said({ code, message: `invalid input syntax for type uuid: "${A1}zzz"`, where });
    expect(value("22P02", `COPY items, line 1, column import_id: "${A1}zzz"`)).toBe(`snapshot_rejected: public.items, column import_id: a value its type can't hold. ${rolledBack}`);
    expect(value("22007", `COPY items, line 3, column created_at: "${A1}"`)).toBe(`snapshot_rejected: public.items, column created_at: a value its type can't hold. ${rolledBack}`);
    expect(value("22004", `COPY items, line 1, column import_id: null input`)).toBe(`snapshot_rejected: public.items, column import_id: a value its type can't hold. ${rolledBack}`);
    // A line, not a column, or a column whose name isn't a plain identifier: the table only.
    expect(value("22P04", `COPY items, line 1: "${A1}\tzzz"`)).toBe(`snapshot_rejected: public.items, a row breaks one of its rules. ${rolledBack}`);
    expect(value("22P02", `COPY items, line 1, column import id: "${A1}"`)).toBe(`snapshot_rejected: public.items, a row breaks one of its rules. ${rolledBack}`);
    expect(value("22P02", `${A1}, COPY items, line 1, column import_id: "zzz"`)).toBe(`snapshot_rejected: public.items, a row breaks one of its rules. ${rolledBack}`);

    // Anything else is not a row the target refused.
    expect(loadRefusal({ code: "57014", ...row }, "public.items")).toBeNull();
    expect(loadRefusal({ code: "42P01", ...row }, "public.items")).toBeNull();
    expect(loadRefusal(new Error("Connection terminated"), "public.items")).toBeNull();
    expect(loadRefusal(undefined, "public.items")).toBeNull();
  });

  it("decode COPY's text format", () => {
    expect(decodeCopyField("\\N")).toBeNull();
    expect(decodeCopyField("plain")).toBe("plain");
    expect(decodeCopyField("a\\tb\\nc\\\\d")).toBe("a\tb\nc\\d");
    expect(decodeCopyField("\\101\\x42")).toBe("AB");
    expect(byteaFromText(decodeCopyField("\\\\x01ff"))).toEqual(Buffer.from([1, 255]));
    expect(byteaFromText("01ff")).toBeNull();
    expect(() => decodeCopyField("ends\\")).toThrow(Refused);
  });

  it.each([
    ["no header", "COPY \"public\".\"items\" (\"id\") FROM stdin;\n1\n\\.\n"],
    ["a table the object may not hold", `${PAYLOAD_HEADER}\n\nCOPY "public"."user_settings" ("user_id") FROM stdin;\n1\n\\.\n`],
    ["a table twice", `${PAYLOAD_HEADER}\n\nCOPY "public"."items" ("id") FROM stdin;\n1\n\\.\nCOPY "public"."items" ("id") FROM stdin;\n2\n\\.\n`],
    ["a row with a field too many", `${PAYLOAD_HEADER}\n\nCOPY "public"."items" ("id") FROM stdin;\n1\t2\n\\.\n`],
    ["a block with no end", `${PAYLOAD_HEADER}\n\nCOPY "public"."items" ("id") FROM stdin;\n1\n`],
    ["a statement that is not COPY", `${PAYLOAD_HEADER}\n\nDROP TABLE public.items;\n`],
  ])("refuse an object with %s", (_name, text) => {
    expect(() => parsePayload(text, ITEM_OBJECT_TABLES)).toThrow(Refused);
  });

  it("restore an image only to the app's own path for its item", () => {
    expect(imagePathFor(A, A2, `${A}/${A2}.png`)).toBe(`${A}/${A2}.png`);
    for (const wrong of [`${B}/${A2}.png`, `${A}/${A1}.png`, `${A}/${A2}.gif`, `${A}/../${A2}.png`, null]) expect(imagePathFor(A, A2, wrong)).toBeNull();
  });

  it("take its arguments only in full", () => {
    expect(parseArgs(["--list"])).toMatchObject({ list: true });
    expect(parseArgs(["--age-key", "a", "--main-key", "m1", "--main-key", "m2", "--db", "d", "--api", "x"])).toMatchObject({ ageKey: "a", mainKeys: ["m1", "m2"], db: "d", api: "x", check: false });
    const required = ["--age-key", "a", "--main-key", "m", "--db", "d", "--api", "x"];
    expect(parseArgs([...required, "--at", STAMP0, "--deletions-from", "20261218T072000Z", "--check"])).toMatchObject({ at: STAMP0, deletionsFrom: "20261218T072000Z", check: true });
    expect(parseArgs([...required, "--at", STAMP0, "--deletions-from", STAMP0])).toMatchObject({ at: STAMP0, deletionsFrom: STAMP0 });
    for (const wrong of [
      [],
      ["--age-key", "a"],
      ["--age-key", "--main-key", "m", "--db", "d", "--api", "x"],
      [...required, "--at", "yesterday"],
      ["--what"],
      // USE-178: a full stamp, given once, never older than --at; --check takes no value.
      [...required, "--deletions-from"],
      [...required, "--deletions-from", "--check"],
      [...required, "--deletions-from", "yesterday"],
      [...required, "--deletions-from", STAMP0, "--deletions-from", STAMP0],
      [...required, "--check", STAMP0],
      [...required, "--at", "20261218T072000Z", "--deletions-from", STAMP0],
      [...required, "constructor", "x"],
    ]) {
      expect(() => parseArgs(wrong)).toThrow(Refused);
    }
    expect(() => parseArgs([...required, "--at", "20261218T072000Z", "--deletions-from", STAMP0])).toThrow(/--deletions-from must name the snapshot restored or a newer one/);
  });

  it("read an age key file as written, behind a passphrase, or armored", async () => {
    expect(await readAgeIdentities(Buffer.from(ageKeyText(identity, recipient)), async () => "unused")).toEqual([identity]);

    const encrypter = new Encrypter();
    encrypter.setPassphrase("made-up passphrase");
    encrypter.setScryptWorkFactor(10);
    const sealed = await encrypter.encrypt(ageKeyText(identity, recipient));
    expect(await readAgeIdentities(sealed, async () => "made-up passphrase")).toEqual([identity]);
    expect(await readAgeIdentities(Buffer.from(armor.encode(sealed)), async () => "made-up passphrase")).toEqual([identity]);
    await expect(readAgeIdentities(sealed, async () => "another passphrase")).rejects.toThrow(Refused);
    await expect(readAgeIdentities(Buffer.from("# no key here\n"), async () => "")).rejects.toThrow(Refused);
  });

  // USE-335: a key from today's age-keygen, from the password manager's whole
  // file or typed in from the paper copy's one line, opens what the run sealed.
  it.each<[string, (secret: string, publicKey: string) => string]>([
    ["the whole post-quantum key file", (secret, publicKey) => ageKeyText(secret, publicKey)],
    ["a file holding only its AGE-SECRET-KEY- line", (secret) => `${secret}\n`],
    ["that line with Windows line ends and spaces after it", (secret) => `${secret}   \r\n`],
  ])("read a post-quantum key from %s, and open an object sealed to it", async (_name, file) => {
    const secret = await generateHybridIdentity();
    const publicKey = await identityToRecipient(secret);
    expect([secret.startsWith("AGE-SECRET-KEY-PQ-1"), publicKey.length]).toEqual([true, 1959]);

    const identities = await readAgeIdentities(Buffer.from(file(secret, publicKey)), async () => "unused");
    expect(identities).toEqual([secret]);
    const decrypter = new Decrypter();
    for (const identity of identities) decrypter.addIdentity(identity);
    const sealed = await sealText(publicKey, "a made-up row");
    expect(gunzipSync(await decrypter.decrypt(sealed)).toString("utf8")).toBe("a made-up row");
  });

  it("open an account key the app wrapped, for its own account only", () => {
    const right = mainKeySettings();
    const keys = readMainKeys([keyFileText(right.key!, right.check!)]);
    const { kekId, wrapped } = newWrappedCandidate(A);

    expect(unwrapsAccountKey(keys, kekId, A, Buffer.from(wrapped))).toBe(true);
    expect(unwrapsAccountKey(keys, kekId, B, Buffer.from(wrapped))).toBe(false);
    expect(unwrapsAccountKey(keys, "k9", A, Buffer.from(wrapped))).toBe(false);
    const changed = Buffer.from(wrapped);
    changed[40] ^= 1;
    expect(unwrapsAccountKey(keys, kekId, A, changed)).toBe(false);
  });
});

describe("the bucket, through B2 (fetch mocked: nothing leaves this process)", () => {
  const SETTINGS = { keyId: "005madeupkeyid0000000002", key: "K005MadeUpRestoreKeyValue00", bucket: "tuckaway-backups-test01" };
  const authorize = (capabilities = ["listBuckets", "listFiles", "readFiles"], apiUrl = "https://api005.backblazeb2.com") =>
    Response.json({ authorizationToken: "4_made_up", apiInfo: { storageApi: { apiUrl, downloadUrl: "https://f005.backblazeb2.com", allowed: { buckets: [{ id: "bucket01", name: SETTINGS.bucket }], capabilities, namePrefix: null } } } });

  function b2(answer: (url: URL) => Response) {
    const urls: URL[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      urls.push(url);
      return answer(url);
    }) as typeof fetch;
    return { urls, reader: createB2Reader(SETTINGS, fetchImpl) };
  }

  it("lists every version in pages, and downloads a version by its id with its SHA-1 checked", async () => {
    const pages = [
      {
        files: [
          { fileName: "runs/20261218T012000Z.age", fileId: "4_z1", action: "upload", contentLength: 5, uploadTimestamp: 1 },
          // Not in B2's form: left out.
          { fileName: "runs/20261218T012000Z.age", fileId: "4_z9", action: "upload", contentLength: -1, uploadTimestamp: 1 },
        ],
        nextFileName: "runs/20261218T072000Z.age",
        nextFileId: "4_z2",
      },
      { files: [{ fileName: "runs/20261218T072000Z.age", fileId: "4_z2", action: "upload", contentLength: 5, uploadTimestamp: 2 }], nextFileName: null, nextFileId: null },
    ];
    const body = new Uint8Array([1, 2, 3, 4, 5]);
    const sha1 = createHash("sha1").update(body).digest("hex");
    const { urls, reader } = b2((url) => {
      if (url.pathname.endsWith("b2_authorize_account")) return authorize();
      if (url.pathname.endsWith("b2_list_file_versions")) return Response.json(pages.shift());
      if (url.searchParams.get("fileId") === "4_z1") return new Response(body, { headers: { "x-bz-content-sha1": sha1 } });
      return new Response(body, { headers: { "x-bz-content-sha1": "0".repeat(40) } });
    });

    expect((await reader.listVersions("runs/")).map((version: { fileId: string }) => version.fileId)).toEqual(["4_z1", "4_z2"]);
    expect([...(await reader.download("4_z1"))!]).toEqual([1, 2, 3, 4, 5]);
    expect(await reader.download("4_z2")).toBeNull();
    const lists = urls.filter((url) => url.pathname.endsWith("b2_list_file_versions"));
    expect(lists[1].searchParams.get("startFileName")).toBe("runs/20261218T072000Z.age");
    expect(lists[1].searchParams.get("startFileId")).toBe("4_z2");
    expect(urls.filter((url) => url.pathname.endsWith("b2_authorize_account"))).toHaveLength(1);
    // Never a call that changes the bucket.
    for (const url of urls) expect(url.pathname).not.toMatch(/upload|hide|delete|update/);
  });

  it("stops a download past the size it may have, and reads no further (QA's finding 5)", async () => {
    let pulls = 0;
    let cancelled = false;
    // 4 MiB, a thousand times the limit given: a stand-in for a body without end.
    const huge = () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          controller.enqueue(new Uint8Array(1024));
          if (pulls === 4096) controller.close();
        },
        cancel() {
          cancelled = true;
        },
      });
    const { reader } = b2((url) => (url.pathname.endsWith("b2_authorize_account") ? authorize() : new Response(huge())));

    expect((await reader.download("4_z1", 4096))!.byteLength).toBe(4097);
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(20);

    // A snapshot listed small, then sent huge: too large, at the limit.
    const entry = { stamp: STAMP0, name: `runs/${STAMP0}.age`, versions: [] };
    const version = { fileId: "4_z2", name: entry.name, action: "upload", size: 10, uploadedAt: T0 };
    expect(await checkSnapshotVersion({ reader, identities: [identity], mainKeys: new Map(), entry, version, limits: { textBytes: 1_000_000, storedBytes: 4096 } })).toEqual({ reason: "too_large" });
  });

  it("refuses a key that cannot read files, and an address that is not Backblaze's", async () => {
    await expect(b2(() => authorize(["listFiles"])).reader.listVersions("runs/")).rejects.toThrow(Refused);
    await expect(b2(() => authorize(undefined, "https://api.example.com")).reader.listVersions("runs/")).rejects.toThrow(Refused);
  });
});

// QA round 4: the target's two schema checks, which no test reached.
describe("the target's schema checks", () => {
  /** A stand-in for postgres.js's tagged template: answers each query in turn, and records a transaction begun. */
  const fakeSql = (answers: unknown[][]) => {
    const asked: string[] = [];
    const sql = Object.assign(
      async (strings: TemplateStringsArray) => {
        asked.push(strings.join("?"));
        return answers.shift() ?? [];
      },
      {
        begin: async () => {
          asked.push("begin");
          throw new Error("no load expected");
        },
      },
    );
    return { sql, asked };
  };

  it("refuses a target at another migration (migration_mismatch), and takes one at the snapshot's", async () => {
    const other = fakeSql([[{ users: 0 }], [{ items: 0 }], [{ version: "20261218120000" }]]);
    await expect(checkTarget(other.sql, { migration: "20261218150000" })).rejects.toMatchObject({ code: "migration_mismatch" });
    expect(other.asked).toHaveLength(3);

    const same = fakeSql([[{ users: 0 }], [{ items: 0 }], [{ version: "20261218150000" }], []]);
    await expect(checkTarget(same.sql, { migration: "20261218150000" })).resolves.toBeInstanceOf(Map);
  });

  it("refuses a block naming a column the target lacks (columns_differ) before the load begins", async () => {
    const { sql, asked } = fakeSql([]);
    const prepared = { accounts: [{ user: A, blocks: [{ table: "public.items", columns: ["id", "user_id", "small_file_path"], rows: [] }], items: [], deleted: 0 }], bad: [] };
    await expect(loadRows(sql, prepared, new Map([["public.items", ["id", "user_id"]]]))).rejects.toMatchObject({
      code: "columns_differ",
      message: "The target's public.items has no column small_file_path. Nothing was loaded.",
    });
    expect(asked).toEqual([]);
  });
});

describe("a target on this computer (USE-233)", () => {
  // Only ever refused here: no test reaches a stack.
  const SHARED_DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  const SHARED_API = "http://127.0.0.1:54321";
  const DRILL_DB = "postgresql://postgres:postgres@127.0.0.1:58322/postgres";
  const DRILL_API = "http://127.0.0.1:58321";
  const SHARED_PORT = "--db is at port 54322, a port of the shared local stack, which a restore never loads into, whatever the host.";
  const MISMATCH = "--db and --api must be this checkout's own local stack, at the ports its supabase/config.toml names: the database on 56722 and the API on 56721.";
  const config = (id: string, api: number | string, db: number | string) => () => `project_id = "${id}"\n\n[api]\nport = ${api}\n\n[db]\nport = ${db}\n`;

  /** Refused before the snapshot was opened, a key file read or the target opened, saying why. */
  function expectRefusedFirst(run: Awaited<ReturnType<typeof restore>>, why: string) {
    expect(run.code).toBe(1);
    expect(run.errors).toBe(`local_target_refused: ${why} Nothing was loaded.`);
    expect(run.out).toBe("");
    expect(run.asked).toEqual([]);
    expect(run.project.calls).toEqual([]);
    expect(run.project.uploads).toEqual([]);
  }

  it("restores into the checkout's own stack, at the ports its supabase/config.toml names, with the password its address holds and no question", async () => {
    const { dir } = await writeBackup();

    const run = await restore({ dir });

    expect(run.errors).toBe("");
    expect(run.code).toBe(0);
    expect(run.asked).toEqual([]);
    expect(run.project.opened).toEqual([{ address: OWN_DB, ca: null, password: "postgres" }]);
    expect(run.project.calls).toEqual(["check", "fits", "load", "end"]);
  });

  it("refuses the shared stack's addresses with the committed supabase/config.toml, before the store, a key, a question, a fetch or the target", async () => {
    const missing = path.join(folder(), "not-there");
    const called: string[] = [];
    const stand = project();
    // Without --from-dir and the B2 settings, and with it on a folder that isn't there.
    for (const store of [[], ["--from-dir", missing]]) {
      const errors: string[] = [];
      const code = await main(["--age-key", path.join(missing, "age-key.txt"), "--main-key", path.join(missing, "main-key.txt"), "--db", SHARED_DB, "--api", SHARED_API, ...store], {
        env: {},
        log: () => {},
        error: (line: string) => errors.push(line),
        fetchImpl: (async () => {
          called.push("fetch");
          throw new Error("no fetch in this test");
        }) as typeof fetch,
        askPassphrase: async () => {
          called.push("passphrase");
          return "made-up passphrase";
        },
        askPassword: async () => {
          called.push("password");
          return DB_PASSWORD;
        },
        target: () => {
          called.push("target");
          return stand.target();
        },
        uploader: stand.uploader,
      });

      expect(code).toBe(1);
      expect(errors).toEqual([`local_target_refused: ${SHARED_PORT} Nothing was loaded.`]);
    }
    expect(called).toEqual([]);
    expect(stand.calls).toEqual([]);
  });

  it("refuses the drill's addresses with the committed supabase/config.toml, naming its project id and ports", async () => {
    const { dir } = await writeBackup();

    const run = await restore({ dir, stackConfig: readStackConfig, db: DRILL_DB, api: DRILL_API });

    expectRefusedFirst(
      run,
      "--db and --api are on this computer, and this checkout's local stack isn't one of its own: " +
        'supabase/config.toml still has the project_id every checkout has, "tuckaway". ' +
        "supabase/config.toml still has port = 54321 in [api], a port of the shared stack (the API on 54321, the database on 54322). " +
        "supabase/config.toml still has port = 54322 in [db], a port of the shared stack (the API on 54321, the database on 54322).",
    );
  });

  it.each([
    ["the shared project id", config("tuckaway", 56721, 56722), 'supabase/config.toml still has the project_id every checkout has, "tuckaway".'],
    ["the shared project id as the CLI reads it", config("-tuckaway", 56721, 56722), 'supabase/config.toml has project_id "-tuckaway", the same stack as "tuckaway", the project_id every checkout has.'],
    ["the shared project id in capitals", config("Tuckaway", 56721, 56722), 'supabase/config.toml has project_id "Tuckaway", the same stack as "tuckaway", the project_id every checkout has.'],
    ["the shared API port", config("restore-test", 54321, 56722), "supabase/config.toml still has port = 54321 in [api], a port of the shared stack (the API on 54321, the database on 54322)."],
    ["the shared database port", config("restore-test", 56721, 54322), "supabase/config.toml still has port = 54322 in [db], a port of the shared stack (the API on 54321, the database on 54322)."],
  ])("refuses a checkout whose file keeps %s, though --db and --api are elsewhere on this computer", async (_, stackConfig, why) => {
    const { dir } = await writeBackup();
    expectRefusedFirst(await restore({ dir, stackConfig }), `--db and --api are on this computer, and this checkout's local stack isn't one of its own: ${why}`);
  });

  it.each([
    ["--db at 54322 on another host", "postgresql://postgres@db.example.com:54322/postgres", "https://new-ref.example.com", SHARED_PORT],
    ["--db at 54322 on this computer written another way", "postgresql://postgres:postgres@127.1:54322/postgres", OWN_API, SHARED_PORT],
    ["--api at 54321 on another host", OWN_DB, "https://new-ref.example.com:54321", "--api is at port 54321, a port of the shared local stack, which a restore never loads into, whatever the host."],
    ["--db here and --api hosted", OWN_DB, "https://new-ref.example.com", "--db is on this computer and --api isn't. A restore goes either to this checkout's own local stack, with both on this computer, or to a hosted project, with neither."],
    ["--db hosted and --api here", "postgresql://postgres@db.example.com:5432/postgres", OWN_API, "--api is on this computer and --db isn't. A restore goes either to this checkout's own local stack, with both on this computer, or to a hosted project, with neither."],
    ["--db at another port on this computer", "postgresql://postgres:postgres@localhost:56799/postgres", OWN_API, MISMATCH],
    ["--api at the database's port", OWN_DB, "http://[::1]:56722", MISMATCH],
  ])("refuses %s, with the checkout's own stack named in its file", async (_, db, api, why) => {
    const { dir } = await writeBackup();
    expectRefusedFirst(await restore({ dir, db, api }), why);
  });

  it("refuses a target on this computer when the checkout has no supabase/config.toml", async () => {
    const { dir } = await writeBackup();
    expectRefusedFirst(await restore({ dir, stackConfig: () => null }), "--db and --api are on this computer, and this checkout has no supabase/config.toml to say which local stack is its own.");
  });

  it("leaves a hosted target to the other checks, without reading supabase/config.toml", async () => {
    const { dir } = await writeBackup();
    const stackConfig = () => {
      throw new Error("supabase/config.toml was read");
    };

    const run = await restore({ dir, stackConfig, db: "postgresql://postgres@db.example.com:5432/postgres", api: "https://new-ref.example.com" });

    expect(run.errors).toBe("");
    expect(run.code).toBe(0);
    expect(run.project.calls).toEqual(["check", "fits", "load", "end"]);
  });

  it("lists snapshots as before: --list has no target, and asks nothing", async () => {
    const { dir } = await writeBackup();
    const out: string[] = [];
    const asked: string[] = [];
    const stackConfig = () => {
      throw new Error("supabase/config.toml was read");
    };
    const askPassword = async (question: string) => {
      asked.push(question);
      return DB_PASSWORD;
    };

    expect(await main(["--list", "--from-dir", dir], { env: {}, log: (line: string) => out.push(line), error: () => {}, stackConfig, askPassword })).toBe(0);
    expect(out.join("\n")).toContain("Snapshots, oldest first");
    expect(asked).toEqual([]);
  });
});

describe("the new project's database password (USE-306, decision 235)", () => {
  // Every target here is a stand-in: no test reaches a database.
  const HOSTED_DB = "postgresql://postgres.new-ref@db.example.com:5432/postgres";
  const HOSTED_API = "https://new-ref.example.com";
  const B2_ENV = { BACKUP_B2_KEY_ID: "005madeupkeyid0000000002", BACKUP_B2_KEY: "K005MadeUpRestoreKeyValue00", BACKUP_B2_BUCKET: "tuckaway-backups-test01" };
  const NOT_A_TERMINAL = "Run this in a terminal, so it can ask for the new project's database password.";

  /** Standard input on a terminal, or off one, that types `typed` once the tool listens. */
  class Keyboard extends EventEmitter {
    readonly raw: boolean[] = [];
    constructor(
      readonly isTTY: boolean,
      readonly typed: string,
    ) {
      super();
    }
    setRawMode(on: boolean) {
      this.raw.push(on);
    }
    resume() {
      setImmediate(() => this.emit("data", this.typed));
    }
    pause() {}
    setEncoding() {}
  }

  /**
   * A terminal that types `typed` once the tool listens, with what the tool
   * showed on it and the raw modes it set. `reader` is the tool's own hidden
   * reader that asks on it: the database password's, unless told.
   */
  function terminal(typed: string, isTTY = true, reader = askHiddenPassword) {
    const input = new Keyboard(isTTY, typed);
    const { raw } = input;
    const shown: string[] = [];
    const output = {
      write: (text: string) => {
        shown.push(text);
        return true;
      },
    };
    const ask = (question: string): Promise<string> => reader(question, input as unknown as typeof process.stdin, output as unknown as typeof process.stdout);
    return { raw, shown, ask };
  }

  /** The tool run on its own arguments, with everything it asks for, opens or fetches recorded. */
  async function run(argv: string[], env: Record<string, string>) {
    const called: string[] = [];
    const errors: string[] = [];
    const stand = project();
    const code = await main(argv, {
      env,
      log: () => {},
      error: (line: string) => errors.push(line),
      fetchImpl: (async () => {
        called.push("fetch");
        throw new Error("no fetch in this test");
      }) as typeof fetch,
      askPassword: async () => {
        called.push("password");
        return DB_PASSWORD;
      },
      askPassphrase: async () => {
        called.push("passphrase");
        return "made-up passphrase";
      },
      target: (address = "", ca: string | null = null, password = "") => {
        called.push("target");
        return stand.target(address, ca, password);
      },
      uploader: stand.uploader,
    });
    return { code, errors, called, stand };
  }

  it("asks once, with its own question, after every argument and setting is checked and before a key file, the passphrase, the bucket or the target is read", async () => {
    const files = folder();
    const ageFile = path.join(files, "age-key.age");
    const keyFile = path.join(files, "main-key.txt");
    const encrypter = new Encrypter();
    encrypter.setPassphrase("made-up passphrase");
    encrypter.setScryptWorkFactor(10);
    const sealed = await encrypter.encrypt(ageKeyText(identity, recipient));
    const mainKey = mainKeySettings();
    const events: string[] = [];
    const errors: string[] = [];

    const code = await main(["--age-key", ageFile, "--main-key", keyFile, "--db", HOSTED_DB, "--api", HOSTED_API], {
      env: { ...B2_ENV, SUPABASE_SECRET_KEY: "made-up-secret-key" },
      log: () => {},
      error: (line: string) => errors.push(line),
      fetchImpl: (async () => {
        events.push("fetch");
        throw new Error("no fetch in this test");
      }) as typeof fetch,
      // Neither key file is there until the password is given, so a read before the question fails the run.
      askPassword: async (question: string) => {
        events.push(question);
        writeFileSync(ageFile, sealed);
        writeFileSync(keyFile, keyFileText(mainKey.key!, mainKey.check!));
        return DB_PASSWORD;
      },
      askPassphrase: async () => {
        events.push("passphrase");
        return "made-up passphrase";
      },
      target: () => {
        events.push("target");
        return project().target();
      },
    });

    expect(events).toEqual([PASSWORD_QUESTION, "passphrase", "fetch"]);
    expect(code).toBe(1);
    expect(errors).toEqual(["B2 could not be reached."]);
  });

  it.each([
    ["no password", HOSTED_DB, HOSTED_API],
    ["an empty password", "postgresql://postgres.new-ref:@db.example.com:5432/postgres", HOSTED_API],
    ["no password, for the checkout's own stack", "postgresql://postgres@127.0.0.1:56722/postgres", OWN_API],
  ])("asks for the password of an address with %s, and gives the target the address as written and that password", async (_, db, api) => {
    const { dir } = await writeBackup();

    const run = await restore({ dir, db, api });

    expect(run.errors).toBe("");
    expect(run.code).toBe(0);
    expect(run.asked).toEqual([PASSWORD_QUESTION]);
    expect(run.project.opened).toEqual([{ address: db, ca: null, password: DB_PASSWORD }]);
    expect(run.project.calls).toEqual(["check", "fits", "load", "end"]);
  });

  it.each([
    ["a password", "postgresql://postgres.new-ref:made-up-plain-password@db.example.com:5432/postgres", ["made-up-plain-password"]],
    ["a percent-encoded password", "postgresql://postgres.new-ref:made%40up%23pass@db.example.com:5432/postgres", ["made%40up%23pass", "made@up#pass"]],
    ["a password in its query", "postgresql://postgres.new-ref@db.example.com:5432/postgres?password=made-up-query-password", ["made-up-query-password"]],
    ["a password on 127.0.0.2, outside this computer's own names", "postgresql://postgres:made-up-pass@127.0.0.2:5432/postgres", ["made-up-pass"]],
  ])("refuses a hosted --db that holds %s, without repeating it, before the question and before the store or a key is read", async (_, db, secrets) => {
    const missing = path.join(folder(), "not-there");

    const result = await run(["--age-key", path.join(missing, "age-key.txt"), "--main-key", path.join(missing, "main-key.txt"), "--db", db, "--api", HOSTED_API, "--from-dir", missing], { SUPABASE_SECRET_KEY: "made-up-secret-key" });

    expect(result.code).toBe(1);
    expect(result.errors).toEqual([PASSWORD_IN_DB]);
    for (const secret of secrets) expect(result.errors.join("\n")).not.toContain(secret);
    expect(result.called).toEqual([]);
    expect(result.stand.calls).toEqual([]);
  });

  it("refuses every other argument and setting before the question", async () => {
    const { dir } = await writeBackup();
    const files = folder();
    const keys = ["--age-key", path.join(files, "age-key.txt"), "--main-key", path.join(files, "main-key.txt")];
    const secretKey = { SUPABASE_SECRET_KEY: "made-up-secret-key" };
    const cases: [string[], Record<string, string>, string][] = [
      [[...keys, "--db", HOSTED_DB, "--api", HOSTED_API], secretKey, USAGE],
      [[...keys, "--db", HOSTED_DB, "--api", HOSTED_API, "--from-dir", dir], {}, "Set SUPABASE_SECRET_KEY, the new project's secret key, in the shell for this command."],
      [[...keys, "--db", HOSTED_DB, "--api", "http://new-ref.example.com", "--from-dir", dir], secretKey, "--api must be https, or http on this computer."],
      [[...keys, "--db", "mysql://postgres@db.example.com/postgres", "--api", HOSTED_API, "--from-dir", dir], secretKey, "--db is not a Postgres address."],
    ];

    for (const [argv, env, why] of cases) {
      const result = await run(argv, env);
      expect(result.code).toBe(1);
      expect(result.errors).toEqual([why]);
      expect(result.called).toEqual([]);
    }
  });

  it("never prints the password, or any 16 characters of it: in a restore, a check, a refusal after the question, and from a target whose error holds it", async () => {
    const password = randomBytes(30).toString("base64url");
    expect(password).toHaveLength(40);
    const pieces = Array.from({ length: password.length - 15 }, (_, at) => password.slice(at, at + 16));
    const { dir } = await writeBackup();
    const hosted = { dir, db: HOSTED_DB, api: HOSTED_API, password };
    const leaking = project();
    const throwing = {
      ...leaking,
      target: (_address?: string, _ca?: string | null, given = "") => {
        throw new Error(`could not connect as postgres.new-ref:${given}@db.example.com`);
      },
    };

    const runs = [
      await restore(hosted),
      await restore({ ...hosted, extra: ["--check"] }),
      await restore({ ...hosted, project: project({ notEmpty: true }) }),
      await restore({ ...hosted, project: throwing }),
    ];

    expect(runs.map((one) => one.code)).toEqual([0, 0, 1, 1]);
    expect(runs[0].out).toContain("Result: complete.");
    expect(runs[0].project.opened).toEqual([{ address: HOSTED_DB, ca: null, password }]);
    expect(runs[2].errors).toBe("The target project is not empty: it has accounts or items. Restore only into a new project.");
    expect(runs[3].errors).toBe("The restore stopped on an unexpected error. Nothing was loaded.");
    for (const one of runs) {
      expect(one.asked).toEqual([PASSWORD_QUESTION]);
      for (const piece of pieces) expect(`${one.out}\n${one.errors}`).not.toContain(piece);
    }
  });

  it("can save nothing: the tool imports no way to write a file or start a program", () => {
    const source = readFileSync(path.join(process.cwd(), "scripts", "backup-restore.mjs"), "utf8");
    const imports = [...source.matchAll(/^import\s+(.+?)\s+from\s+"([^"]+)";$/gm)].map((match) => [match[2], match[1]]);

    expect(imports.map(([from]) => from)).toEqual(["node:crypto", "node:fs", "node:path", "node:url", "node:zlib", "@supabase/supabase-js", "age-encryption", "postgres", "zod", "./content-key.mjs", "./backup-drill.mjs"]);
    expect(imports.filter(([from]) => from === "node:fs")).toEqual([["node:fs", "{ readFileSync }"]]);
    // From the drill's module it takes only its two checks, which write nothing and read only the checkout's supabase/config.toml.
    expect(imports.filter(([from]) => from === "./backup-drill.mjs")).toEqual([["./backup-drill.mjs", "{ localTargetProblem, readStackConfig }"]]);
    expect(source).not.toMatch(/writeFile|appendFile|createWriteStream|writeSync|fs\/promises|child_process|\bimport\(|\brequire\(/);
  });

  it("reads the password hidden on a terminal: it shows only the question, takes Backspace and leaves raw mode", async () => {
    const tty = terminal("made-up pass\u007f\u007f\u007f\u007fpassword\r");

    expect(await tty.ask(PASSWORD_QUESTION)).toBe("made-up password");
    expect(tty.shown).toEqual([PASSWORD_QUESTION, "\n"]);
    expect(tty.raw).toEqual([true, false]);
  });

  it.each([
    ["off a terminal", "", false, NOT_A_TERMINAL],
    ["an empty answer", "\r", true, NO_PASSWORD],
    ["Ctrl-C at the question", "made-up\u0003", true, "Stopped."],
  ])("refuses %s with fixed text, and opens and loads nothing", async (_, typed, isTTY, why) => {
    const { dir } = await writeBackup();
    const tty = terminal(typed, isTTY);

    const run = await restore({ dir, db: HOSTED_DB, api: HOSTED_API, ask: tty.ask });

    expect(run.code).toBe(1);
    expect(run.errors).toBe(why);
    expect(run.out).toBe("");
    expect(run.asked).toEqual([PASSWORD_QUESTION]);
    expect(run.project.opened).toEqual([]);
    expectNothingLoaded(run);
    if (isTTY) expect(tty.raw).toEqual([true, false]);
  });

  // The plan's "--list never asks" (USE-334): a listing reads no database, so
  // a --db beside it, even one the tool would ask about, changes nothing.
  it.each([
    ["--db with no password", () => ["--db", HOSTED_DB]],
    ["--db with an empty password", () => ["--db", "postgresql://postgres.new-ref:@db.example.com:5432/postgres"]],
    [
      "every other argument of a restore",
      (files: string) => ["--age-key", path.join(files, "age-key.txt"), "--main-key", path.join(files, "main-key.txt"), "--db", HOSTED_DB, "--api", HOSTED_API],
    ],
  ])("--list given %s still lists, asks nothing and reads nothing from the terminal", async (_, given) => {
    const { dir } = await writeBackup();
    const files = folder();
    writeFileSync(path.join(files, "age-key.txt"), ageKeyText(identity, recipient));
    const argv = ["--list", "--from-dir", dir, ...given(files)];
    const env = { SUPABASE_SECRET_KEY: "made-up-secret-key" };
    const stackConfig = () => {
      throw new Error("supabase/config.toml was read");
    };
    // Any read of the terminal goes through standard input. None is let through.
    const stdin = process.stdin as NodeJS.ReadStream & { setRawMode?: (on: boolean) => unknown };
    const reads = [
      vi.spyOn(stdin, "on").mockImplementation(() => stdin),
      vi.spyOn(stdin, "once").mockImplementation(() => stdin),
      vi.spyOn(stdin, "resume").mockImplementation(() => stdin),
      vi.spyOn(stdin, "read").mockImplementation(() => null),
      ...(typeof stdin.setRawMode === "function" ? [vi.spyOn(stdin, "setRawMode").mockImplementation(() => stdin)] : []),
    ];
    try {
      const asked: string[] = [];
      const out: string[] = [];
      const errors: string[] = [];
      const code = await main(argv, {
        env,
        log: (line: string) => out.push(line),
        error: (line: string) => errors.push(line),
        stackConfig,
        askPassword: async (question: string) => {
          asked.push(question);
          return DB_PASSWORD;
        },
        askPassphrase: async (question: string) => {
          asked.push(question);
          return "made-up passphrase";
        },
      });

      expect(errors).toEqual([]);
      expect(code).toBe(0);
      expect(out.join("\n")).toContain("Snapshots, oldest first");
      expect(out.join("\n")).toMatch(/^\d{8}T\d{6}Z$/m);
      expect(asked).toEqual([]);

      // With the tool's own readers, which off a terminal refuse rather than ask.
      const own: string[] = [];
      const ownErrors: string[] = [];
      expect(await main(argv, { env, log: (line: string) => own.push(line), error: (line: string) => ownErrors.push(line), stackConfig })).toBe(0);
      expect(ownErrors).toEqual([]);
      expect(own).toEqual(out);

      for (const read of reads) expect(read).not.toHaveBeenCalled();
    } finally {
      for (const read of reads) read.mockRestore();
    }
  });

  // The plan's "the two questions must differ" (USE-334): both readers hide
  // what is typed, so the words are how the owner knows which secret to paste.
  it("asks for the database password and the age key's passphrase in different words, as the terminal shows them", async () => {
    const { dir } = await writeBackup();
    const files = folder();
    const ageFile = path.join(files, "age-key.age");
    const keyFile = path.join(files, "main-key.txt");
    const encrypter = new Encrypter();
    encrypter.setPassphrase("made-up passphrase");
    encrypter.setScryptWorkFactor(10);
    writeFileSync(ageFile, await encrypter.encrypt(ageKeyText(identity, recipient)));
    const mainKey = mainKeySettings();
    writeFileSync(keyFile, keyFileText(mainKey.key!, mainKey.check!));
    const password = terminal(`${DB_PASSWORD}\r`);
    const passphrase = terminal("made-up passphrase\r", true, askHiddenPassphrase);
    const stand = project();
    const out: string[] = [];
    const errors: string[] = [];

    const code = await main(["--age-key", ageFile, "--main-key", keyFile, "--db", HOSTED_DB, "--api", HOSTED_API, "--from-dir", dir], {
      env: { SUPABASE_SECRET_KEY: "made-up-secret-key" },
      log: (line: string) => out.push(line),
      error: (line: string) => errors.push(line),
      askPassword: password.ask,
      askPassphrase: passphrase.ask,
      target: stand.target,
      uploader: stand.uploader,
      stackConfig: () => OWN_CONFIG,
    });

    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("Result: complete.");
    expect(stand.opened).toEqual([{ address: HOSTED_DB, ca: null, password: DB_PASSWORD }]);
    // Each terminal showed one question, then the line the reader ends it with.
    expect(password.shown).toHaveLength(2);
    expect(passphrase.shown).toHaveLength(2);
    // The words alone, as the owner reads them: case, spaces and punctuation aside.
    const words = (shown: string[]) => shown.join(" ").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    expect(words(password.shown).length).toBeGreaterThan(1);
    expect(words(passphrase.shown).length).toBeGreaterThan(1);
    expect(words(password.shown)).not.toEqual(words(passphrase.shown));
  });

  it("takes a password in --db only on this computer, where the drill's stack is", () => {
    expect(targetAddress(OWN_DB)).toEqual({ local: true, password: "postgres" });
    expect(targetAddress("postgresql://postgres:made%40up@localhost:56722/postgres")).toEqual({ local: true, password: "made@up" });
    expect(targetAddress("postgres://postgres@[::1]:56722/postgres")).toEqual({ local: true, password: null });
    expect(targetAddress(HOSTED_DB)).toEqual({ local: false, password: null });
    expect(() => targetAddress("postgresql://postgres.new-ref:made-up@db.example.com:5432/postgres")).toThrow(PASSWORD_IN_DB);
    expect(() => targetAddress("https://db.example.com/postgres")).toThrow("--db is not a Postgres address.");
  });

  it("hands postgres.js the password given, never the address's own and never an empty one, without connecting", async () => {
    const sql = openTarget("postgresql://postgres.new-ref:address-password@db.example.com:5432/postgres", null, "made-up given password");

    expect(sql.options.pass).toBe("made-up given password");
    expect(sql.options.user).toBe("postgres.new-ref");
    await sql.end();
    // postgres.js would take PGPASSWORD, or no password, in place of either.
    for (const password of ["", undefined]) expect(() => openTarget(HOSTED_DB, null, password)).toThrow(NO_PASSWORD);
  });
});
