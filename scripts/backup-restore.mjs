// Restores a Tuckaway backup into an empty project (USE-47; README,
// "Restoring from a backup"). The owner runs it on their own computer, with
// the three things a restore needs, none of which is on any server that
// holds the backup:
//
//   * the backup's own age key (the file age-keygen wrote; age's passphrase
//     is asked for when the file has one);
//   * the main key, from one of the owner's offline copies (the file
//     `pnpm content-key:new` wrote: CONTENT_KEY and CONTENT_KEY_CHECK);
//   * the new project's database address and secret key.
//
//   BACKUP_B2_KEY_ID=… BACKUP_B2_KEY=… BACKUP_B2_BUCKET=… SUPABASE_SECRET_KEY=… \
//   pnpm backup:restore --age-key <file> --main-key <file> \
//     --db <postgres address> [--db-ca <file>] --api <project address> [--at <stamp>]
//
//   pnpm backup:restore --list
//     Lists the snapshots in the bucket, newest last, and changes nothing.
//
// With --from-dir <folder> it reads the folder the restore drill's backup
// wrote (BACKUP_FAKE_STORE_DIR) instead of the bucket.
//
// What it does, in this order, stopping before anything is written at the
// first refusal:
//   1. Takes the newest snapshot under runs/ (or --at), decrypts it, and
//      checks the target: no accounts, no items, and the same newest
//      migration as the snapshot.
//   2. Fetches exactly the version of every account and item object the
//      snapshot names, checks its SHA-256, decrypts it and reads it as
//      Postgres COPY blocks for the tables it may hold. A bad account object
//      leaves its whole account out; a bad item object, that item.
//   3. The main-key check: the key file's check value must open with its
//      key, and every restored account key must unwrap with a main key
//      given. Any failure stops here with `main_key_check_failed`, having
//      loaded nothing.
//   4. Loads the rows in one transaction, with triggers off, leaving out any
//      item its account's deletions list.
//   5. In a second transaction: every capture token is revoked, running jobs
//      and clean-ups go back to the queue.
//   6. Uploads each item's stored image, still sealed, to the path its item
//      names, after the rows, so the orphan sweep cannot take it.
//   7. Reports counts against the snapshot: "complete", or "incomplete" with
//      every missing or bad object's opaque name, never "complete" then.
//
// Exit codes: 0 complete, 2 incomplete, 1 refused or failed (nothing was
// loaded unless the report says so). It prints counts, fixed codes and
// opaque names only: no account, address, key or content.

import { createDecipheriv, createHash, createSecretKey } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

import { createClient } from "@supabase/supabase-js";
import { armor, Decrypter } from "age-encryption";
import postgres from "postgres";
import { z } from "zod";

import { keyMatchesCheck } from "./content-key.mjs";

export const USAGE = [
  "Usage: pnpm backup:restore --age-key <file> --main-key <file> --db <postgres address> --api <project address> [--db-ca <file>] [--at <stamp>] [--from-dir <folder>]",
  "       pnpm backup:restore --list [--from-dir <folder>]",
  "The bucket's restore key comes from BACKUP_B2_KEY_ID, BACKUP_B2_KEY and BACKUP_B2_BUCKET, and the",
  "new project's secret key from SUPABASE_SECRET_KEY, set in the shell for this one command.",
].join("\n");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STAMP = /^[0-9]{8}T[0-9]{6}Z$/;
const SNAPSHOT_NAME = /^runs\/([0-9]{8}T[0-9]{6}Z)\.age$/;
const OBJECT_NAME = /^o\/[a-z2-7]{52}$/;
const VERSION_ID = /^[\x21-\x7e]{1,1024}$/;
const KEK_ID = /^k(?:0|[1-9][0-9]{0,2})$/;
const KEY_LINE = /^CONTENT_KEY=(k(?:0|[1-9][0-9]{0,2})\.[A-Za-z0-9_-]{43})$/;
const CHECK_LINE = /^CONTENT_KEY_CHECK=(k(?:0|[1-9][0-9]{0,2})\.[A-Za-z0-9_-]+)$/;
const ACCOUNT_KEY_BYTES = 32;
const ENVELOPE_OVERHEAD = 29;

/** The first lines of every rows object (src/lib/worker/backup/objects.ts, PAYLOAD_HEADER). */
export const PAYLOAD_HEADER = [
  "-- Tuckaway backup object, format 1 (USE-47). COPY blocks for psql.",
  "-- Load into a project at the same migration, in one transaction, after",
  '-- SET session_replication_role = replica (README, "Restoring by hand").',
  "SET client_encoding = 'UTF8';",
  "SET standard_conforming_strings = on;",
  "SET datestyle = 'ISO, YMD';",
  "SET timezone = 'UTC';",
].join("\n");

/** The tables each kind of object may hold, and the column that names its account. */
export const ACCOUNT_OBJECT_TABLES = {
  "auth.users": "id",
  "auth.identities": "user_id",
  "auth.mfa_factors": "user_id",
  "public.account_keys": "user_id",
  "public.capture_tokens": "user_id",
  "public.imports": "user_id",
  "public.item_deletions": "user_id",
  "public.queue_served": "user_id",
  "public.usage": "user_id",
  "public.user_settings": "user_id",
};
export const ITEM_OBJECT_TABLES = {
  "public.items": "user_id",
  "public.item_content": "user_id",
  "public.item_embeddings": "user_id",
  "public.jobs": "user_id",
  "public.image_cleanups": "user_id",
};

export class Refused extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Arguments and keys
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const options = { mainKeys: [], list: false };
  const single = { "--age-key": "ageKey", "--db": "db", "--db-ca": "dbCa", "--api": "api", "--at": "at", "--from-dir": "fromDir" };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--list") {
      options.list = true;
      continue;
    }
    const value = argv[i + 1];
    if ((flag === "--main-key" || flag in single) && (value === undefined || value.startsWith("--"))) throw new Refused("usage", USAGE);
    if (flag === "--main-key") options.mainKeys.push(value);
    else if (flag in single && options[single[flag]] === undefined) options[single[flag]] = value;
    else throw new Refused("usage", USAGE);
    i++;
  }
  if (!options.list && (!options.ageKey || options.mainKeys.length === 0 || !options.db || !options.api)) throw new Refused("usage", USAGE);
  if (options.at !== undefined && !STAMP.test(options.at)) throw new Refused("usage", "--at takes a snapshot's stamp as --list shows it, such as 20261218T012000Z.");
  return options;
}

/**
 * The age identities in a key file: the lines age-keygen writes, or, when
 * the file is itself encrypted with a passphrase (age -p), those inside it.
 */
export async function readAgeIdentities(bytes, askPassphrase) {
  let text = Buffer.from(bytes).toString("utf8");
  const encrypted = text.startsWith("age-encryption.org/") || text.trimStart().startsWith("-----BEGIN AGE ENCRYPTED FILE-----");
  if (encrypted) {
    const decrypter = new Decrypter();
    decrypter.addPassphrase(await askPassphrase("Passphrase for the age key file: "));
    try {
      const sealed = text.trimStart().startsWith("-----BEGIN") ? armor.decode(text) : new Uint8Array(bytes);
      text = await decrypter.decrypt(sealed, "text");
    } catch {
      throw new Refused("age_key_unreadable", "The age key file did not open with that passphrase.");
    }
  }
  const identities = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("AGE-SECRET-KEY-"));
  if (identities.length === 0) throw new Refused("age_key_unreadable", "The age key file holds no age secret key (a line starting AGE-SECRET-KEY-).");
  const decrypter = new Decrypter();
  try {
    for (const identity of identities) decrypter.addIdentity(identity);
  } catch {
    throw new Refused("age_key_unreadable", "The age key file holds a line that is not an age secret key.");
  }
  return identities;
}

/**
 * The main keys, by id, from the owner's key files. Each file must hold
 * CONTENT_KEY and CONTENT_KEY_CHECK, and the check value must open with the
 * key: the first half of the main-key check.
 */
export function readMainKeys(texts) {
  const keys = new Map();
  for (const text of texts) {
    const lines = text.split(/\r?\n/).map((line) => line.trim());
    const key = lines.map((line) => KEY_LINE.exec(line)).find(Boolean);
    const check = lines.map((line) => CHECK_LINE.exec(line)).find(Boolean);
    if (!key || !check || !keyMatchesCheck(key[1], check[1])) {
      throw new Refused("main_key_check_failed", "main_key_check_failed: a main-key file's check value does not open with its key. Nothing was loaded.");
    }
    const [id, encoded] = key[1].split(".");
    keys.set(id, Buffer.from(encoded, "base64url"));
  }
  return keys;
}

/** Whether a wrapped account key opens with the main key it names, for this account: the second half of the check. */
export function unwrapsAccountKey(mainKeys, kekId, userId, wrapped) {
  const main = mainKeys.get(kekId);
  if (!main || !KEK_ID.test(kekId) || !UUID.test(userId) || wrapped.length !== ENVELOPE_OVERHEAD + ACCOUNT_KEY_BYTES || wrapped[0] !== 1) return false;
  try {
    const decipher = createDecipheriv("aes-256-gcm", createSecretKey(main), wrapped.subarray(1, 13), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`tuckaway:1:account-key:${kekId}:${userId}`, "utf8"));
    decipher.setAuthTag(wrapped.subarray(13, 29));
    const key = Buffer.concat([decipher.update(wrapped.subarray(29)), decipher.final()]);
    const ok = key.length === ACCOUNT_KEY_BYTES;
    key.fill(0);
    return ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// COPY text
// ---------------------------------------------------------------------------

/** One field of Postgres's COPY text format: null for \N, the text otherwise. */
export function decodeCopyField(field) {
  if (field === "\\N") return null;
  let out = "";
  for (let i = 0; i < field.length; i++) {
    const ch = field[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = field[++i];
    if (next === undefined) throw new Refused("bad_object", "A field ends in a lone backslash.");
    const simple = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\" }[next];
    if (simple !== undefined) out += simple;
    else if (/[0-7]/.test(next)) {
      const digits = /^[0-7]{1,3}/.exec(field.slice(i))[0];
      out += String.fromCharCode(parseInt(digits, 8));
      i += digits.length - 1;
    } else if (next === "x" && /^[0-9a-fA-F]/.test(field[i + 1] ?? "")) {
      const digits = /^[0-9a-fA-F]{1,2}/.exec(field.slice(i + 1))[0];
      out += String.fromCharCode(parseInt(digits, 16));
      i += digits.length;
    } else out += next;
  }
  return out;
}

/** A bytea value as Postgres writes it with bytea_output = hex. */
export function byteaFromText(text) {
  if (typeof text !== "string" || !/^\\x([0-9a-f]{2})*$/.test(text)) return null;
  return Buffer.from(text.slice(2), "hex");
}

/**
 * A rows object's text: the fixed header, then COPY blocks for the tables
 * this kind of object may hold, each at most once, each line with one field
 * per column. Anything else refuses the object.
 */
export function parsePayload(text, allowed) {
  if (!text.startsWith(`${PAYLOAD_HEADER}\n\n`)) throw new Refused("bad_object", "An object does not start with the backup's header.");
  const lines = text.slice(PAYLOAD_HEADER.length + 2).split("\n");
  const blocks = [];
  const seen = new Set();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i++];
    if (line === "") continue;
    const head = /^COPY "([a-z_]+)"\."([a-z_]+)" \(((?:"[a-z_0-9]+", )*"[a-z_0-9]+")\) FROM stdin;$/.exec(line);
    if (!head) throw new Refused("bad_object", "An object holds a line that is not a COPY block.");
    const table = `${head[1]}.${head[2]}`;
    if (!Object.hasOwn(allowed, table) || seen.has(table)) throw new Refused("bad_object", "An object holds a table it may not hold.");
    seen.add(table);
    const columns = head[3].split(", ").map((column) => column.slice(1, -1));
    if (new Set(columns).size !== columns.length) throw new Refused("bad_object", "An object names a column twice.");
    const rows = [];
    for (;;) {
      if (i >= lines.length) throw new Refused("bad_object", "A COPY block has no end.");
      const data = lines[i++];
      if (data === "\\.") break;
      const fields = data.split("\t");
      if (fields.length !== columns.length) throw new Refused("bad_object", "A row does not have one field per column.");
      rows.push(fields);
    }
    blocks.push({ table, columns, rows });
  }
  return blocks;
}

/** The decoded value of `column` in each row of a block. */
const valuesOf = (block, column) => {
  const at = block.columns.indexOf(column);
  return at < 0 ? null : block.rows.map((row) => decodeCopyField(row[at]));
};

/** Every row of every block names this account. */
function allOwnedBy(blocks, allowed, userId) {
  return blocks.every((block) => {
    const values = valuesOf(block, allowed[block.table]);
    return values !== null && values.every((value) => value === userId);
  });
}

// ---------------------------------------------------------------------------
// Where the backup is read from
// ---------------------------------------------------------------------------

const fakeIndexSchema = z.object({
  format: z.literal("tuckaway-fake-b2"),
  version: z.literal(1),
  versions: z.array(
    z.object({
      fileId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
      name: z.string().max(1024),
      action: z.enum(["upload", "hide"]),
      size: z.number().int().min(0),
      uploadedAt: z.number(),
    }),
  ),
});

/** The restore drill's folder (src/lib/worker/backup/fake-store.ts). */
export function createDirReader(dir) {
  let index;
  try {
    index = fakeIndexSchema.parse(JSON.parse(readFileSync(path.join(dir, "index.json"), "utf8")));
  } catch {
    throw new Refused("store_unreadable", "--from-dir is not a backup folder.");
  }
  return {
    async listVersions(prefix) {
      return index.versions.filter((version) => version.name.startsWith(prefix)).map(({ fileId, name, action, size, uploadedAt }) => ({ fileId, name, action, size, uploadedAt }));
    },
    async download(fileId) {
      if (!index.versions.some((version) => version.fileId === fileId && version.action === "upload")) return null;
      try {
        return new Uint8Array(readFileSync(path.join(dir, "blobs", fileId)));
      } catch {
        return null;
      }
    },
  };
}

const b2Url = (value, hosts) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port || !hosts.some((host) => url.hostname.endsWith(host))) throw new Refused("store_address", "B2 named an address that is not one of Backblaze's.");
  return url;
};

/** The bucket, through B2's native API, with the restore key: list and download only. */
export function createB2Reader({ keyId, key, bucket }, fetchImpl = fetch) {
  let session = null;
  const send = async (url, init) => {
    try {
      return await fetchImpl(url, { ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(120_000) });
    } catch {
      throw new Refused("store_error", "B2 could not be reached.");
    }
  };
  async function authorize() {
    const response = await send(new URL("https://api.backblazeb2.com/b2api/v4/b2_authorize_account"), {
      headers: { authorization: `Basic ${Buffer.from(`${keyId}:${key}`).toString("base64")}` },
    });
    if (!response.ok) throw new Refused("store_auth", "B2 refused the restore key (BACKUP_B2_KEY_ID, BACKUP_B2_KEY).");
    const body = await response.json().catch(() => null);
    const storage = body?.apiInfo?.storageApi;
    const allowed = storage?.allowed;
    const found = (allowed?.buckets ?? []).find((entry) => entry?.name === bucket);
    if (typeof body?.authorizationToken !== "string" || !found || !Array.isArray(allowed.capabilities) || !["listFiles", "readFiles"].every((need) => allowed.capabilities.includes(need))) {
      throw new Refused("store_auth", "The restore key must reach BACKUP_B2_BUCKET with listFiles and readFiles.");
    }
    return { token: body.authorizationToken, apiUrl: b2Url(storage.apiUrl, [".backblazeb2.com"]), downloadUrl: b2Url(storage.downloadUrl, [".backblazeb2.com"]), bucketId: found.id };
  }
  const current = async () => (session ??= await authorize());
  return {
    async listVersions(prefix) {
      const { token, apiUrl, bucketId } = await current();
      const found = [];
      let start = null;
      for (let page = 0; page < 10_000; page++) {
        const url = new URL("/b2api/v4/b2_list_file_versions", apiUrl);
        url.searchParams.set("bucketId", bucketId);
        url.searchParams.set("prefix", prefix);
        url.searchParams.set("maxFileCount", "1000");
        if (start) {
          url.searchParams.set("startFileName", start.name);
          url.searchParams.set("startFileId", start.id);
        }
        const response = await send(url, { headers: { authorization: token } });
        if (!response.ok) throw new Refused("store_error", `B2 refused the listing (${response.status}).`);
        const body = await response.json();
        for (const file of body.files ?? []) {
          if (typeof file.fileName !== "string" || typeof file.fileId !== "string" || !VERSION_ID.test(file.fileId)) continue;
          found.push({ fileId: file.fileId, name: file.fileName, action: file.action, size: file.contentLength, uploadedAt: file.uploadTimestamp });
        }
        if (!body.nextFileName) return found;
        start = { name: body.nextFileName, id: body.nextFileId };
      }
      throw new Refused("store_error", "B2's listing did not end.");
    },
    async download(fileId) {
      const { token, downloadUrl } = await current();
      const url = new URL("/b2api/v4/b2_download_file_by_id", downloadUrl);
      url.searchParams.set("fileId", fileId);
      const response = await send(url, { headers: { authorization: token } });
      if (response.status === 404) return null;
      if (!response.ok) throw new Refused("store_error", `B2 refused a download (${response.status}).`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const sha1 = response.headers.get("x-bz-content-sha1");
      if (sha1 && /^[0-9a-f]{40}$/.test(sha1) && createHash("sha1").update(bytes).digest("hex") !== sha1) return null;
      return bytes;
    },
  };
}

// ---------------------------------------------------------------------------
// The snapshot
// ---------------------------------------------------------------------------

const snapshotSchema = z.object({
  format: z.literal("tuckaway-backup-snapshot"),
  version: z.literal(1),
  createdAt: z.string(),
  migration: z.string().regex(/^[0-9]{14}$/),
  commit: z.string().nullable(),
  accounts: z.array(
    z.object({
      user: z.string().regex(UUID),
      objects: z.array(
        z.object({
          kind: z.enum(["account", "item", "file"]),
          item: z.string().regex(UUID).nullable(),
          name: z.string().regex(OBJECT_NAME),
          versionId: z.string().regex(VERSION_ID),
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
          size: z.number().int().min(0),
        }),
      ),
    }),
  ),
  counts: z.object({ accounts: z.number(), items: z.number(), files: z.number(), objects: z.number(), bytes: z.number() }),
});

/** The snapshots there are, oldest first: each name's newest uploaded version. */
export async function listSnapshots(reader) {
  const newest = new Map();
  for (const version of await reader.listVersions("runs/")) {
    const match = SNAPSHOT_NAME.exec(version.name);
    if (!match || version.action !== "upload") continue;
    const known = newest.get(version.name);
    if (!known || version.uploadedAt > known.uploadedAt) newest.set(version.name, { ...version, stamp: match[1] });
  }
  return [...newest.values()].sort((a, b) => a.stamp.localeCompare(b.stamp));
}

const decryptWith = async (identities, bytes) => {
  const decrypter = new Decrypter();
  for (const identity of identities) decrypter.addIdentity(identity);
  return decrypter.decrypt(bytes);
};

export async function openSnapshot(reader, identities, at) {
  const snapshots = await listSnapshots(reader);
  const chosen = at ? snapshots.find((snapshot) => snapshot.stamp === at) : snapshots.at(-1);
  if (!chosen) throw new Refused("no_snapshot", at ? "There is no snapshot with that stamp. --list shows them." : "There is no snapshot under runs/.");
  const bytes = await reader.download(chosen.fileId);
  if (!bytes) throw new Refused("no_snapshot", "The snapshot could not be downloaded.");
  let snapshot;
  try {
    snapshot = snapshotSchema.parse(JSON.parse(gunzipSync(await decryptWith(identities, bytes)).toString("utf8")));
  } catch {
    throw new Refused("snapshot_unreadable", "The snapshot did not open: a wrong age key, or a damaged snapshot.");
  }
  return { stamp: chosen.stamp, snapshot };
}

/** One object, exactly the version the snapshot names, checked against its hash, decrypted. Null when missing or bad. */
async function fetchObject(reader, identities, object) {
  const bytes = await reader.download(object.versionId);
  if (!bytes || bytes.byteLength !== object.size || createHash("sha256").update(bytes).digest("hex") !== object.sha256) return null;
  try {
    return await decryptWith(identities, bytes);
  } catch {
    return null;
  }
}

/**
 * Steps 2 and 3: every account's and item's rows fetched and read, then the
 * main-key check. Refuses with `main_key_check_failed` before anything is
 * loaded.
 */
export async function prepare({ reader, identities, snapshot, mainKeys }) {
  const accounts = [];
  const bad = [];
  for (const entry of snapshot.accounts) {
    const accountObject = entry.objects.find((object) => object.kind === "account");
    const readRows = async (object, allowed, check) => {
      const bytes = await fetchObject(reader, identities, object);
      if (!bytes) return null;
      try {
        const blocks = parsePayload(gunzipSync(bytes).toString("utf8"), allowed);
        return allOwnedBy(blocks, allowed, entry.user) && check(blocks) ? blocks : null;
      } catch {
        return null;
      }
    };
    const blocks = accountObject
      ? await readRows(accountObject, ACCOUNT_OBJECT_TABLES, (found) => {
          const users = found.find((block) => block.table === "auth.users");
          return users !== undefined && users.rows.length === 1;
        })
      : null;
    if (!blocks) {
      // Without its account row nothing of the account can be loaded.
      bad.push(...entry.objects.map((object) => object.name));
      continue;
    }
    const deletions = new Set(valuesOf(blocks.find((block) => block.table === "public.item_deletions") ?? { columns: ["item_id"], rows: [] }, "item_id"));
    const items = [];
    let deleted = 0;
    for (const object of entry.objects.filter((candidate) => candidate.kind === "item")) {
      if (deletions.has(object.item)) {
        deleted += 1;
        continue;
      }
      const itemBlocks = await readRows(object, ITEM_OBJECT_TABLES, (found) => {
        const item = found.find((block) => block.table === "public.items");
        return item !== undefined && item.rows.length === 1 && valuesOf(item, "id")[0] === object.item;
      });
      if (!itemBlocks) {
        bad.push(object.name);
        continue;
      }
      const filePath = valuesOf(itemBlocks.find((block) => block.table === "public.items"), "file_path")?.[0] ?? null;
      const file = entry.objects.find((candidate) => candidate.kind === "file" && candidate.item === object.item) ?? null;
      items.push({ id: object.item, blocks: itemBlocks, file, filePath });
    }
    accounts.push({ user: entry.user, blocks, items, deleted });
  }

  // The main-key check, second half: every restored account key unwraps.
  for (const account of accounts) {
    const keys = account.blocks.find((block) => block.table === "public.account_keys");
    if (!keys) continue;
    const ids = valuesOf(keys, "kek_id");
    const wrapped = valuesOf(keys, "wrapped");
    const users = valuesOf(keys, "user_id");
    for (let row = 0; row < keys.rows.length; row++) {
      const bytes = byteaFromText(wrapped?.[row]);
      if (!bytes || users?.[row] !== account.user || !unwrapsAccountKey(mainKeys, ids?.[row], account.user, bytes)) {
        throw new Refused("main_key_check_failed", "main_key_check_failed: an account's key does not unwrap with the main key given. Nothing was loaded.");
      }
    }
  }
  return { accounts, bad };
}

// ---------------------------------------------------------------------------
// The target
// ---------------------------------------------------------------------------

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const quote = (name) => `"${name.replace(/"/g, '""')}"`;

export function openTarget(address, caText) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new Refused("usage", "--db is not a Postgres address.");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") throw new Refused("usage", "--db is not a Postgres address.");
  const loopback = LOOPBACK.has(url.hostname);
  return postgres({
    host: url.hostname,
    port: url.port === "" ? 5432 : Number(url.port),
    database: decodeURIComponent(url.pathname.replace(/^\//, "")) || "postgres",
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    // A hosted project is reached over TLS with its certificate checked.
    ssl: loopback ? false : caText ? { ca: caText, rejectUnauthorized: true } : "verify-full",
    max: 1,
    onnotice: () => {},
    connection: { application_name: "tuckaway-restore" },
  });
}

/** The target through postgres.js: step 1's checks, then steps 4 and 5. */
export function postgresTarget(address, caText) {
  const sql = openTarget(address, caText);
  return {
    check: (snapshot) => checkTarget(sql, snapshot),
    load: (prepared, columns) => loadRows(sql, prepared, columns),
    end: () => sql.end({ timeout: 5 }),
  };
}

/** Step 1's checks on the target, and the columns it has. */
export async function checkTarget(sql, snapshot) {
  const [{ users }] = await sql`select count(*)::int as users from auth.users`;
  const [{ items }] = await sql`select count(*)::int as items from public.items`;
  if (users !== 0 || items !== 0) throw new Refused("target_not_empty", "The target project is not empty: it has accounts or items. Restore only into a new project.");
  const [{ version }] = await sql`select max(version) as version from supabase_migrations.schema_migrations`;
  if (version !== snapshot.migration) {
    throw new Refused("migration_mismatch", `The target is at migration ${version ?? "none"}, the snapshot at ${snapshot.migration}. Push the same migrations first.`);
  }
  const rows = await sql`
    select n.nspname || '.' || c.relname as "table", a.attname as "column"
      from pg_catalog.pg_attribute a
      join pg_catalog.pg_class c on c.oid = a.attrelid
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('auth', 'public') and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''`;
  const columns = new Map();
  for (const row of rows) columns.set(row.table, [...(columns.get(row.table) ?? []), row.column]);
  return columns;
}

async function copyIn(tx, block) {
  const [schema, table] = block.table.split(".");
  const stream = await tx.unsafe(`copy ${quote(schema)}.${quote(table)} (${block.columns.map(quote).join(", ")}) from stdin`).writable();
  await new Promise((resolve, reject) => {
    stream.on("error", reject);
    stream.on("finish", resolve);
    stream.end(block.rows.map((row) => `${row.join("\t")}\n`).join(""));
  });
}

/** Steps 4 and 5. */
export async function loadRows(sql, prepared, columns) {
  for (const account of prepared.accounts) {
    for (const block of [...account.blocks, ...account.items.flatMap((item) => item.blocks)]) {
      const has = columns.get(block.table) ?? [];
      const missing = block.columns.find((column) => !has.includes(column));
      if (missing) throw new Refused("columns_differ", `The target's ${block.table} has no column ${missing}. Nothing was loaded.`);
    }
  }
  await sql.begin(async (tx) => {
    // Triggers and foreign keys off, as pg_dump's data does: rows go in as
    // they were, in any order.
    await tx`set local session_replication_role = replica`;
    for (const account of prepared.accounts) {
      for (const block of account.blocks) if (block.rows.length > 0) await copyIn(tx, block);
      for (const item of account.items) for (const block of item.blocks) if (block.rows.length > 0) await copyIn(tx, block);
    }
  });
  return sql.begin(async (tx) => {
    // A restored device's token would let it save into the new project.
    const tokens = await tx`update public.capture_tokens set revoked_at = now() where revoked_at is null`;
    // A run cut off by the backup's moment: back in the queue, its attempt given back.
    const jobs = await tx`
      update public.jobs set status = 'queued', attempts = greatest(attempts - 1, 0), run_after = now(), locked_at = null, lock_token = null
       where status = 'running'`;
    const cleanups = await tx`
      update public.image_cleanups set status = 'queued', attempts = greatest(attempts - 1, 0), run_after = now(), locked_at = null, lock_token = null
       where status = 'running'`;
    return { tokens: tokens.count, jobs: jobs.count, cleanups: cleanups.count };
  });
}

/** The path an image may be restored to: the app's own, in the account's folder, named by its item. */
export function imagePathFor(userId, itemId, filePath) {
  if (typeof filePath !== "string") return null;
  const match = /^([0-9a-f-]{36})\/([0-9a-f-]{36})\.(jpg|png|webp)$/.exec(filePath);
  return match && match[1] === userId && match[2] === itemId && UUID.test(userId) && UUID.test(itemId) ? filePath : null;
}

/** Step 6: each loaded item's image, uploaded still sealed. Missing or bad ones are listed. */
export async function uploadImages({ reader, identities, prepared, upload, concurrency = 4 }) {
  const work = prepared.accounts.flatMap((account) => account.items.filter((item) => item.file).map((item) => ({ account, item })));
  const bad = [];
  let restored = 0;
  let next = 0;
  const lane = async () => {
    while (next < work.length) {
      const { account, item } = work[next++];
      const target = imagePathFor(account.user, item.id, item.filePath);
      let done = false;
      try {
        const bytes = target ? await fetchObject(reader, identities, item.file) : null;
        done = bytes !== null && (await upload(target, bytes));
      } catch {
        // The rows are in: one image that fails is listed, and the rest go on.
        done = false;
      }
      if (done) restored += 1;
      else bad.push(item.file.name);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, work.length) }, lane));
  return { restored, bad, wanted: work.length };
}

function storageUploader(api, secretKey) {
  const supabase = createClient(api, secretKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  return async (target, bytes) => {
    const { error } = await supabase.storage.from("items").upload(target, bytes, { contentType: "application/octet-stream", upsert: false });
    return !error;
  };
}

function checkApi(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Refused("usage", "--api is not an address.");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) throw new Refused("usage", "--api must be https, or http on this computer.");
  return url.origin;
}

async function askHidden(question) {
  const input = process.stdin;
  if (!input.isTTY) throw new Refused("age_key_unreadable", "The age key file has a passphrase. Run this in a terminal, so it can ask for it.");
  process.stdout.write(question);
  input.setRawMode(true);
  input.resume();
  input.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const done = () => {
      input.setRawMode(false);
      input.pause();
      input.off("data", onData);
      process.stdout.write("\n");
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          done();
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          done();
          reject(new Refused("stopped", "Stopped."));
          return;
        }
        value = ch === "\u007f" || ch === "\b" ? value.slice(0, -1) : value + ch;
      }
    };
    input.on("data", onData);
  });
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { env = process.env, log = console.log, error = console.error, fetchImpl = fetch, askPassphrase = askHidden, target = postgresTarget, uploader = storageUploader } = deps;
  let opened = null;
  let loading = false;
  try {
    const options = parseArgs(argv);
    if (!options.fromDir && !(env.BACKUP_B2_KEY_ID && env.BACKUP_B2_KEY && env.BACKUP_B2_BUCKET)) throw new Refused("usage", USAGE);
    const reader = options.fromDir
      ? createDirReader(options.fromDir)
      : createB2Reader({ keyId: env.BACKUP_B2_KEY_ID.trim(), key: env.BACKUP_B2_KEY.trim(), bucket: env.BACKUP_B2_BUCKET.trim() }, fetchImpl);

    if (options.list) {
      const snapshots = await listSnapshots(reader);
      log(snapshots.length === 0 ? "No snapshots." : snapshots.map((snapshot) => snapshot.stamp).join("\n"));
      return 0;
    }

    const secretKey = (env.SUPABASE_SECRET_KEY ?? "").trim();
    if (!secretKey) throw new Refused("usage", "Set SUPABASE_SECRET_KEY, the new project's secret key, in the shell for this command.");
    const api = checkApi(options.api);
    const mainKeys = readMainKeys(options.mainKeys.map((file) => readFileSync(file, "utf8")));
    const identities = await readAgeIdentities(readFileSync(options.ageKey), askPassphrase);

    const { stamp, snapshot } = await openSnapshot(reader, identities, options.at);
    log(`Snapshot ${stamp}, made ${snapshot.createdAt}, at migration ${snapshot.migration}: accounts ${snapshot.counts.accounts}, items ${snapshot.counts.items}, images ${snapshot.counts.files}.`);
    opened = target(options.db, options.dbCa ? readFileSync(options.dbCa, "utf8") : null);
    const columns = await opened.check(snapshot);

    const prepared = await prepare({ reader, identities, snapshot, mainKeys });
    log("Main-key check passed.");
    loading = true;
    const after = await opened.load(prepared, columns);
    const items = prepared.accounts.reduce((sum, account) => sum + account.items.length, 0);
    const deleted = prepared.accounts.reduce((sum, account) => sum + account.deleted, 0);
    log(`Loaded ${prepared.accounts.length} of ${snapshot.counts.accounts} accounts and ${items} of ${snapshot.counts.items} items (${deleted} left out as deleted).`);
    log(`Capture tokens revoked: ${after.tokens}. Jobs put back in the queue: ${after.jobs}. Clean-ups put back: ${after.cleanups}.`);

    const images = await uploadImages({ reader, identities, prepared, upload: uploader(api, secretKey) });
    log(`Images: ${images.restored} of ${images.wanted} restored.`);

    const bad = [...prepared.bad, ...images.bad];
    if (bad.length > 0) {
      log(`Missing or bad objects (${bad.length}):\n${bad.join("\n")}`);
      log("Result: incomplete.");
      return 2;
    }
    log("Result: complete.");
    return 0;
  } catch (caught) {
    if (caught instanceof Refused) error(caught.message);
    // A database's or library's message can hold row data: never printed.
    else error(loading ? "The restore stopped on an unexpected error while loading. The rows' transaction was rolled back if it had not finished; check the target before trying again." : "The restore stopped on an unexpected error. Nothing was loaded.");
    return 1;
  } finally {
    await opened?.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
