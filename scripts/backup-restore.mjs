// Restores a Tuckaway backup into an empty project (USE-47; README,
// "Restoring from a backup"). The owner runs it on their own computer, with
// the three things a restore needs, none of which is on any server that
// holds the backup:
//
//   * the backup's own age key (the file age-keygen wrote; age's passphrase
//     is asked for when the file has one);
//   * the main key, from one of the owner's offline copies (the file
//     `pnpm content-key:new` wrote: CONTENT_KEY and CONTENT_KEY_CHECK);
//   * the new project's database address, its database password and its
//     secret key.
//
//   BACKUP_B2_KEY_ID=… BACKUP_B2_KEY=… BACKUP_B2_BUCKET=… SUPABASE_SECRET_KEY=… \
//   pnpm backup:restore --age-key <file> --main-key <file> \
//     --db <postgres address, without its password> [--db-ca <file>] --api <project address> [--at <stamp>] \
//     [--deletions-from <stamp>] [--check]
//
// The database password is asked for at a hidden prompt (decision 235,
// USE-306): a command's arguments are listed to every user of the computer,
// so --db holds the address without it, and an address that holds one is
// refused, except the drill's stack on this computer, whose password every
// local stack shares. The prompt comes after the other arguments and settings
// are checked, and before a key file, a snapshot or the target is read. The
// password goes only into the database driver's options: never into an
// address, a message or a file.
//
//   pnpm backup:restore --list
//     Lists the snapshots in the bucket, oldest first, with every stored
//     version of each, and checks and changes nothing.
//
// --deletions-from names the snapshot deletions are taken from, the newest
// by default (step 2). --check runs every check through the rows' checks and
// prints what a restore would load and leave out, and loads nothing.
//
// With --from-dir <folder> it reads the folder the restore drill's backup
// wrote (BACKUP_FAKE_STORE_DIR) instead of the bucket.
//
// Nothing in the bucket is trusted until a snapshot's proof checks with the
// main key (decision 162): B2, or anyone with the writer key and the public
// recipient, can put a snapshot there that decrypts.
//
// A target on this computer must be this checkout's own local stack, at the
// ports its supabase/config.toml names, never the stack every checkout names:
// on a computer where coding agents work, that one is theirs (USE-233, threat
// 286; README, health check 42). That stack's ports are refused on any host.
// The check comes straight after the arguments are read, before the snapshot
// store is opened or a key read, and refuses with `local_target_refused`
// (`localTargetProblem` in scripts/backup-drill.mjs).
//
// What it does, in this order, stopping before anything is written at the
// first refusal:
//   1. Takes the newest snapshot under runs/ (or --at): every stored version
//      of its name, hidden ones included, each within the size limits,
//      decrypted, unzipped and its proof checked with the main key it names
//      before anything in it is read; the first proven version is used.
//      Without --at, a newest snapshot with no proven version stops it
//      (`newer_snapshots_failed`), naming the newest proven one.
//   2. Takes deletions from the newest snapshot, or the one --deletions-from
//      names, no older than the one restored, opened and proven the same way
//      (decision 196). A newest snapshot with no proven version stops it
//      (`newer_snapshots_failed`) until --deletions-from names one. Only two
//      sets are kept from it, the ids of its accounts and the (account, item)
//      pairs of its item objects, never object names or hide markers: an
//      account it doesn't name is left out whole, and an item it doesn't name
//      under the same account is left out with its image, never fetched. When
//      it is the snapshot restored, nothing is left out because of it. Then
//      it checks the target: no accounts, no items, and the same newest
//      migration as the snapshot restored.
//   3. Fetches exactly the version of every account and item object the
//      snapshot names (from B2, no more bytes than its size), checks its
//      SHA-256, decrypts it and reads it as Postgres COPY blocks for the
//      tables it may hold. One that can't be fetched, decrypted or read, or
//      an item object whose item isn't the one named, leaves out its whole
//      account, if it is the account's own, or else its item. A row that
//      names another account stops it at once with `snapshot_rejected`.
//   4. The main-key check: the key file's check value must open with its
//      key, and every restored account key must unwrap with a main key
//      given. Any failure stops here with `main_key_check_failed`, having
//      loaded nothing.
//   5. The rows' checks (decision 163): a sign-in row, identity or
//      authenticator factor the database's own rules would refuse, or an
//      account with items and no key, stops it with `snapshot_rejected`,
//      having loaded nothing. With --check it stops here and reports.
//   6. Loads the rows in one transaction, with triggers off, leaving out any
//      item any account's deletions list, adds a tombstone, with the time of
//      the snapshot deletions are taken from, for each item step 2 left out,
//      and checks every foreign key of the tables it loaded before it
//      commits. A row the target refuses, for a key, a constraint or a value
//      its column's type can't hold, rolls it all back too
//      (`snapshot_rejected`).
//   7. In a second transaction: every capture token is revoked, running jobs
//      and clean-ups go back to the queue.
//   8. Uploads each item's stored image, still sealed, to the path its item
//      names, after the rows, so the orphan sweep cannot take it.
//   9. Reports counts against the snapshot, with what step 2 left out:
//      "complete", or "incomplete" with every missing or bad object's opaque
//      name, never "complete" then, and a warning naming any version of
//      either snapshot's name that failed. What step 2 left out is never
//      fetched, so it is never missing.
//
// Exit codes: 0 complete, 2 incomplete, 1 refused or failed (nothing was
// loaded unless the report says so). With --check, 0 when every object
// read, 2 when one is missing or bad, 1 on a refusal. It prints counts,
// stamps, fixed codes and opaque names only: no account, item, address, key,
// password or content.

import { createDecipheriv, createHash, createHmac, createSecretKey, hkdfSync, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

import { createClient } from "@supabase/supabase-js";
import { armor, Decrypter } from "age-encryption";
import postgres from "postgres";
import { z } from "zod";

import { keyMatchesCheck } from "./content-key.mjs";
import { localTargetProblem, readStackConfig } from "./backup-drill.mjs";

export const USAGE = [
  "Usage: pnpm backup:restore --age-key <file> --main-key <file> --db <postgres address, without its password> --api <project address>",
  "                           [--db-ca <file>] [--at <stamp>] [--deletions-from <stamp>] [--check] [--from-dir <folder>]",
  "       pnpm backup:restore --list [--from-dir <folder>]",
  "The bucket's restore key comes from BACKUP_B2_KEY_ID, BACKUP_B2_KEY and BACKUP_B2_BUCKET, and the",
  "new project's secret key from SUPABASE_SECRET_KEY, set in the shell for this one command. The tool",
  "asks for the new project's database password.",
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
  /**
   * `facts` says the same as the message, for a caller that acts on it: which
   * key a snapshot needs, which snapshot passes.
   * @param {string} code @param {string} message @param {Record<string, unknown>} [facts]
   */
  constructor(code, message, facts = {}) {
    super(message);
    this.code = code;
    this.facts = facts;
  }
}

// ---------------------------------------------------------------------------
// Arguments and keys
// ---------------------------------------------------------------------------

/** Why a --deletions-from older than the snapshot restored is refused. */
const OLDER_DELETIONS =
  "--deletions-from must name the snapshot restored or a newer one: an older one doesn't name what was saved after it. Name the snapshot restored to leave nothing out because of a later one.";

export function parseArgs(argv) {
  const options = { mainKeys: [], list: false, check: false };
  const single = { "--age-key": "ageKey", "--db": "db", "--db-ca": "dbCa", "--api": "api", "--at": "at", "--deletions-from": "deletionsFrom", "--from-dir": "fromDir" };
  const switches = { "--list": "list", "--check": "check" };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (Object.hasOwn(switches, flag)) {
      options[switches[flag]] = true;
      continue;
    }
    const value = argv[i + 1];
    if ((flag === "--main-key" || Object.hasOwn(single, flag)) && (value === undefined || value.startsWith("--"))) throw new Refused("usage", USAGE);
    if (flag === "--main-key") options.mainKeys.push(value);
    else if (Object.hasOwn(single, flag) && options[single[flag]] === undefined) options[single[flag]] = value;
    else throw new Refused("usage", USAGE);
    i++;
  }
  if (!options.list && (!options.ageKey || options.mainKeys.length === 0 || !options.db || !options.api)) throw new Refused("usage", USAGE);
  if (options.at !== undefined && !STAMP.test(options.at)) throw new Refused("usage", "--at takes a snapshot's stamp as --list shows it, such as 20261218T012000Z.");
  if (options.deletionsFrom !== undefined && !STAMP.test(options.deletionsFrom)) {
    throw new Refused("usage", "--deletions-from takes a snapshot's stamp as --list shows it, such as 20261218T012000Z.");
  }
  // Stamps sort as their times do.
  if (options.at !== undefined && options.deletionsFrom !== undefined && options.deletionsFrom < options.at) throw new Refused("usage", OLDER_DELETIONS);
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
      throw new Refused("age_key_unreadable", "The age key file did not open with that passphrase.", { passphrase: true });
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

/** The first table with a row that doesn't name this account, or that has no column to name it; null when every row does. */
function ownersOtherThan(blocks, allowed, userId) {
  const found = blocks.find((block) => {
    const values = valuesOf(block, allowed[block.table]);
    return values === null || values.some((value) => value !== userId);
  });
  return found ? found.table : null;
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

/**
 * A download's body, read no further than `limit` bytes: past it the rest is
 * never fetched, and the first `limit + 1` bytes are answered, which the
 * caller refuses as too large (QA's finding 5).
 */
async function readBody(response, limit) {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  const bytes = Buffer.concat(chunks).subarray(0, Math.min(total, limit + 1));
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

const b2Url = (value, hosts) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port || !hosts.some((host) => url.hostname.endsWith(host))) throw new Refused("store_address", "B2 named an address that is not one of Backblaze's.");
  return url;
};

/**
 * The bucket, through B2's native API, with the restore key: list and download
 * only. Without a bucket's name it is the one bucket B2 says the key reaches.
 */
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
    if (!response.ok) throw new Refused("store_auth", "B2 refused the restore key (BACKUP_B2_KEY_ID, BACKUP_B2_KEY).", { why: "key" });
    const body = await response.json().catch(() => null);
    const storage = body?.apiInfo?.storageApi;
    const allowed = storage?.allowed;
    const buckets = allowed?.buckets ?? [];
    const found = bucket === undefined ? (buckets.length === 1 ? buckets[0] : undefined) : buckets.find((entry) => entry?.name === bucket);
    const can = (capability) => Array.isArray(allowed?.capabilities) && allowed.capabilities.includes(capability);
    if (typeof body?.authorizationToken !== "string" || !found || !can("listFiles") || !can("readFiles")) {
      // The writer key is the one that lists and can't read (README, "The keys, and where each one lives").
      const why = !can("listFiles") ? "capabilities" : !can("readFiles") ? "writer" : bucket === undefined && buckets.length > 1 ? "bucket" : "reach";
      throw new Refused("store_auth", "The restore key must reach BACKUP_B2_BUCKET with listFiles and readFiles.", { why });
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
          if (!Number.isSafeInteger(file.contentLength) || file.contentLength < 0 || !Number.isSafeInteger(file.uploadTimestamp)) continue;
          found.push({ fileId: file.fileId, name: file.fileName, action: file.action, size: file.contentLength, uploadedAt: file.uploadTimestamp });
        }
        if (!body.nextFileName) return found;
        start = { name: body.nextFileName, id: body.nextFileId };
      }
      throw new Refused("store_error", "B2's listing did not end.");
    },
    /** One version, by its id. Past `maxBytes` the download stops, and `maxBytes + 1` bytes are answered, for the caller to refuse. */
    async download(fileId, maxBytes = Infinity) {
      const { token, downloadUrl } = await current();
      const url = new URL("/b2api/v4/b2_download_file_by_id", downloadUrl);
      url.searchParams.set("fileId", fileId);
      const response = await send(url, { headers: { authorization: token } });
      if (response.status === 404) return null;
      if (!response.ok) throw new Refused("store_error", `B2 refused a download (${response.status}).`);
      let bytes;
      try {
        bytes = await readBody(response, maxBytes);
      } catch {
        throw new Refused("store_error", "B2 could not be reached.");
      }
      if (bytes.byteLength > maxBytes) return bytes;
      const sha1 = response.headers.get("x-bz-content-sha1");
      if (sha1 && /^[0-9a-f]{40}$/.test(sha1) && createHash("sha1").update(bytes).digest("hex") !== sha1) return null;
      return bytes;
    },
  };
}

// ---------------------------------------------------------------------------
// The snapshot
// ---------------------------------------------------------------------------

/**
 * The largest snapshot the tool reads: its text once unzipped, and the file
 * stored. The run stores none larger (src/lib/worker/backup/manifest.ts,
 * SNAPSHOT_LIMITS; a test pins the two equal).
 */
export const SNAPSHOT_LIMITS = Object.freeze({ textBytes: 256 * 1024 * 1024, storedBytes: 64 * 1024 * 1024 });

const SNAPSHOT_FIRST_LINE = "tuckaway-backup-snapshot 2";
// The main key's id in its one form, k0 (made up) to k999, as in its file.
const PROOF_LINE = /^proof (k(?:0|[1-9][0-9]{0,2})) ([A-Za-z0-9_-]{43})$/;
const PROOF_LABEL = "tuckaway:1:backup-snapshot:2\n";

/**
 * A snapshot's proof (decision 162), made as src/lib/crypto/backup-proof.ts
 * makes it: HMAC-SHA-256 over the snapshot's name and its JSON's exact
 * bytes, under a key derived from the main key with HKDF-SHA-256. 32 bytes.
 */
export function snapshotProofTag(mainKey, kekId, name, body) {
  const proofKey = Buffer.from(hkdfSync("sha256", mainKey, "tuckaway:1", `backup-snapshot:${kekId}`, 32));
  try {
    return createHmac("sha256", proofKey).update(PROOF_LABEL, "utf8").update(name, "utf8").update("\n", "utf8").update(body).digest();
  } finally {
    proofKey.fill(0);
  }
}

const snapshotSchema = z.object({
  format: z.literal("tuckaway-backup-snapshot"),
  version: z.literal(2),
  createdAt: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/),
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

/** A stamp's time, in ms. */
const stampTime = (stamp) =>
  Date.UTC(Number(stamp.slice(0, 4)), Number(stamp.slice(4, 6)) - 1, Number(stamp.slice(6, 8)), Number(stamp.slice(9, 11)), Number(stamp.slice(11, 13)), Number(stamp.slice(13, 15)));

/** An upload time as it is printed. */
const when = (ms) => (Number.isSafeInteger(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : "an unknown time");

/** A name that is not a snapshot's, printed so that nothing in it can act on the terminal. */
const escapedName = (name) => JSON.stringify(name).replace(/[^\x20-\x7e]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);

/**
 * The snapshots there are, oldest first, each with every uploaded version of
 * its name, oldest upload first. Hide markers are left out: a hidden version
 * is still stored, and is read like any other (decision 162). `others` are
 * the versions under runs/ whose name is not a snapshot's.
 */
export async function listSnapshots(reader) {
  const byStamp = new Map();
  const others = [];
  for (const version of await reader.listVersions("runs/")) {
    if (version.action !== "upload") continue;
    const match = SNAPSHOT_NAME.exec(version.name);
    if (!match) {
      others.push(version);
      continue;
    }
    const entry = byStamp.get(match[1]) ?? { stamp: match[1], name: version.name, versions: [] };
    entry.versions.push(version);
    byStamp.set(match[1], entry);
  }
  const snapshots = [...byStamp.values()].sort((a, b) => a.stamp.localeCompare(b.stamp));
  for (const entry of snapshots) entry.versions.sort((a, b) => a.uploadedAt - b.uploadedAt || a.fileId.localeCompare(b.fileId));
  return { snapshots, others };
}

const decryptWith = async (identities, bytes) => {
  const decrypter = new Decrypter();
  for (const identity of identities) decrypter.addIdentity(identity);
  return decrypter.decrypt(bytes);
};

/**
 * One stored version of a snapshot, checked in this order, stopping at the
 * first failure (decision 162): its size, its download (with its SHA-1), age,
 * gunzip within the limit, the format's line, the proof's line, the main key
 * it names, the proof, and only then the JSON and its schema. Nothing in it
 * is used, or printed, before the proof passes. Answers `{ snapshot }`, or
 * `{ reason }` with the check it failed.
 */
export async function checkSnapshotVersion({ reader, identities, mainKeys, entry, version, limits = SNAPSHOT_LIMITS }) {
  if (version.size > limits.storedBytes) return { reason: "too_large" };
  const bytes = await reader.download(version.fileId, limits.storedBytes);
  if (!bytes) return { reason: "not_downloadable" };
  if (bytes.byteLength > limits.storedBytes) return { reason: "too_large" };
  let opened;
  try {
    opened = await decryptWith(identities, bytes);
  } catch {
    return { reason: "not_decryptable" };
  }
  let text;
  try {
    text = gunzipSync(opened, { maxOutputLength: limits.textBytes });
  } catch (error) {
    return { reason: error?.code === "ERR_BUFFER_TOO_LARGE" ? "too_large" : "malformed" };
  }
  // A snapshot made before the proof is its JSON alone.
  if (text[0] === 0x7b) return { reason: "older_format" };
  const first = text.indexOf(0x0a);
  const second = first < 0 ? -1 : text.indexOf(0x0a, first + 1);
  if (second < 0 || text.subarray(0, first).toString("latin1") !== SNAPSHOT_FIRST_LINE) return { reason: "malformed" };
  const proof = PROOF_LINE.exec(text.subarray(first + 1, second).toString("latin1"));
  if (!proof) return { reason: "malformed" };
  const [, kekId, tag] = proof;
  const given = Buffer.from(tag, "base64url");
  // Only the one way of writing 32 bytes.
  if (given.length !== 32 || given.toString("base64url") !== tag) return { reason: "malformed" };
  const mainKey = mainKeys.get(kekId);
  if (!mainKey) return { reason: `needs_main_key ${kekId}` };
  const body = text.subarray(second + 1);
  if (!timingSafeEqual(snapshotProofTag(mainKey, kekId, entry.name, body), given)) return { reason: "proof_fails" };
  // Proven: only now is anything in it read.
  let snapshot;
  try {
    snapshot = snapshotSchema.parse(JSON.parse(body.toString("utf8")));
  } catch {
    return { reason: "malformed" };
  }
  if (Math.floor(Date.parse(snapshot.createdAt) / 1000) * 1000 !== stampTime(entry.stamp)) return { reason: "malformed" };
  return { snapshot };
}

const failedLine = ({ entry, version, reason }) => `  ${entry.name}, uploaded ${when(version.uploadedAt)}, version ${version.fileId}: ${reason}`;

/** What a refusal about snapshots carries beside its text: each version that failed, and the newest snapshot that passes. */
const snapshotFacts = (passedOver, passes = null) => ({ failed: passedOver.map((one) => ({ stamp: one.entry.stamp, reason: one.reason, line: failedLine(one) })), passes });

/**
 * The first of `candidates` with a proven version (decision 162), and every
 * failed version of those before it. Within a snapshot the versions are tried
 * oldest first and the first proven one is used; for the first candidate the
 * rest are checked too, and `failed` lists those that fail, for the warning,
 * while a later candidate need only be shown proven. `index` is -1 when none
 * is proven.
 */
async function firstProven({ candidates, reader, identities, mainKeys, limits }) {
  const passedOver = [];
  for (const [index, entry] of candidates.entries()) {
    const failed = [];
    let proven = null;
    for (const version of entry.versions) {
      if (proven && index > 0) break;
      const result = await checkSnapshotVersion({ reader, identities, mainKeys, entry, version, limits });
      if (result.snapshot) proven ??= result.snapshot;
      else failed.push({ entry, version, reason: result.reason });
    }
    if (proven) return { index, stamp: entry.stamp, snapshot: proven, failed, passedOver };
    passedOver.push(...failed);
  }
  return { index: -1, passedOver };
}

/** The newest snapshots had no proven version: each one's failed versions, then what to run instead. */
const newerFailed = (passedOver, passes, instead) =>
  new Refused(
    "newer_snapshots_failed",
    [
      "newer_snapshots_failed: no version of the newest snapshots passed its checks, so nothing was loaded:",
      ...passedOver.map(failedLine),
      instead,
      'needs_main_key or not_decryptable: give the key it needs, and run this again. proof_fails, malformed or too_large: someone else uploaded it, so replace the writer key (README, "Replacing a backup key").',
    ].join("\n"),
    snapshotFacts(passedOver, passes),
  );

/**
 * The snapshot to restore: the newest, or the one `at` names, and only a
 * version whose proof checks (decision 162). Without `at`, a newest snapshot
 * with no proven version stops it (`newer_snapshots_failed`), naming the
 * newest proven one with the flags that restore it, so it never falls back
 * to older data by itself. No proven version at all: `snapshot_unverified`.
 * Answers the listing too, for the snapshot deletions are taken from.
 */
export async function openSnapshot({ reader, identities, mainKeys, at, limits = SNAPSHOT_LIMITS }) {
  const { snapshots } = await listSnapshots(reader);
  if (snapshots.length === 0) throw new Refused("no_snapshot", "There is no snapshot under runs/.");
  const candidates = at ? snapshots.filter((entry) => entry.stamp === at) : [...snapshots].reverse();
  if (candidates.length === 0) throw new Refused("no_snapshot", "There is no snapshot with that stamp. --list shows them.");
  const found = await firstProven({ candidates, reader, identities, mainKeys, limits });
  if (found.index === 0) return { stamp: found.stamp, snapshot: found.snapshot, failed: found.failed, snapshots };
  if (found.index > 0) {
    // Its deletions too, or the newer snapshots that failed would stop it again.
    throw newerFailed(found.passedOver, found.stamp, `The newest snapshot that passes is ${found.stamp}. To restore it, losing what is newer, run this again with --at ${found.stamp} --deletions-from ${found.stamp}.`);
  }
  throw new Refused(
    "snapshot_unverified",
    [`snapshot_unverified: no version of ${at ? `snapshot ${at}` : "any snapshot"} passed its checks, so nothing was loaded:`, ...found.passedOver.map(failedLine)].join("\n"),
    snapshotFacts(found.passedOver),
  );
}

/**
 * What a snapshot names, by the ids in its JSON (decision 196): its accounts,
 * and the (account, item) pair of each of its item objects. Never object
 * names, which change with the age key, or hide markers, which the writer
 * key can make.
 */
export function namedIn(snapshot) {
  const accounts = new Set();
  const items = new Set();
  for (const entry of snapshot.accounts) {
    accounts.add(entry.user);
    for (const object of entry.objects) if (object.kind === "item") items.add(`${entry.user} ${object.item}`);
  }
  return { accounts, items };
}

/**
 * The snapshot a restore takes deletions from (decision 196): the one `from`
 * names (--deletions-from), else the newest, proven as the one restored is,
 * and never older than it. When it is the snapshot restored, nothing more is
 * downloaded. The newest with no proven version stops it
 * (`newer_snapshots_failed`), naming each newer one and the newest that
 * passes, to give as --deletions-from. Answers its stamp, its time, the
 * versions of its name that failed, and what it names; its JSON is not kept,
 * since two snapshots may each be 256 MiB of text.
 */
export async function openDeletions({ reader, identities, mainKeys, snapshots, restored, from, limits = SNAPSHOT_LIMITS }) {
  if (from !== undefined && from < restored.stamp) throw new Refused("usage", OLDER_DELETIONS);
  const stamp = from ?? snapshots.at(-1).stamp;
  if (stamp === restored.stamp) return { stamp, createdAt: restored.snapshot.createdAt, failed: [], ...namedIn(restored.snapshot) };
  let found;
  if (from !== undefined) {
    const candidates = snapshots.filter((entry) => entry.stamp === from);
    if (candidates.length === 0) throw new Refused("no_snapshot", "There is no snapshot with the stamp --deletions-from names. --list shows them.");
    found = await firstProven({ candidates, reader, identities, mainKeys, limits });
    if (found.index !== 0) {
      throw new Refused(
        "snapshot_unverified",
        [`snapshot_unverified: no version of snapshot ${from}, which --deletions-from names, passed its checks, so nothing was loaded:`, ...found.passedOver.map(failedLine)].join("\n"),
        snapshotFacts(found.passedOver),
      );
    }
  } else {
    // Newest first, down to the one restored, which is proven.
    const newer = snapshots.filter((entry) => entry.stamp > restored.stamp).reverse();
    found = await firstProven({ candidates: newer, reader, identities, mainKeys, limits });
    if (found.index !== 0) {
      const passes = found.index > 0 ? found.stamp : restored.stamp;
      throw newerFailed(found.passedOver, passes, `The newest snapshot that passes is ${passes}. To restore ${restored.stamp} taking deletions from ${passes}, run this again with --deletions-from ${passes}.`);
    }
  }
  return { stamp: found.stamp, createdAt: found.snapshot.createdAt, failed: found.failed, ...namedIn(found.snapshot) };
}

/** One object, exactly the version the snapshot names, checked against its hash, decrypted. Null when missing or bad. */
async function fetchObject(reader, identities, object) {
  const bytes = await reader.download(object.versionId, object.size);
  if (!bytes || bytes.byteLength !== object.size || createHash("sha256").update(bytes).digest("hex") !== object.sha256) return null;
  try {
    return await decryptWith(identities, bytes);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The rows' checks (decision 163)
// ---------------------------------------------------------------------------

// The rows load with triggers and foreign-key checks off, so what the
// database's own rules would have refused is checked here first. A proven
// snapshot should hold none of it: this guards against a fault in a run, or
// the main key leaking with the writer key, on a target where one wrong
// sign-in row is a key to the whole project.

/** The one-time codes and links in a sign-in row, which a run writes empty (decision 157). */
const ONE_TIME_TOKENS = ["confirmation_token", "recovery_token", "email_change_token_new", "email_change_token_current", "phone_change_token", "reauthentication_token"];

/** JSON as jsonb prints it: a space after each comma and colon, so text with none never equals one with members. */
const jsonbText = (value) =>
  Array.isArray(value)
    ? `[${value.map(jsonbText).join(", ")}]`
    : value !== null && typeof value === "object"
      ? `{${Object.entries(value)
          .map(([key, inner]) => `${JSON.stringify(key)}: ${jsonbText(inner)}`)
          .join(", ")}}`
      : JSON.stringify(value);

/** A JSON value as `->>` then `coalesce(…, '')` give it: a string as it is, null or nothing as '', anything else as its JSON. */
const jsonText = (value) => (value === undefined || value === null ? "" : typeof value === "string" ? value : jsonbText(value));

/**
 * The rule of private.google_identity_allowed
 * (supabase/migrations/20261209050000_google_identities.sql), written again:
 * printable ASCII with one @, the account's own address in any case, a
 * verified address, and Gmail, Googlemail or a Workspace domain its `hd`
 * names.
 */
export function googleIdentityAllowed(data, accountEmail) {
  const raw = jsonText(data?.email);
  const address = raw.toLowerCase();
  const domain = address.split("@")[1] ?? "";
  const claims = data?.custom_claims;
  const hosted = claims !== null && typeof claims === "object" && !Array.isArray(claims) ? jsonText(claims.hd).toLowerCase() : "";
  const account = accountEmail ?? "";
  return (
    /^[!-~]+$/.test(raw) &&
    /^[^@]+@[^@]+$/.test(address) &&
    /^[!-~]+$/.test(account) &&
    account.toLowerCase() === address &&
    jsonText(data?.email_verified) === "true" &&
    (domain === "gmail.com" || domain === "googlemail.com" || (hosted !== "" && hosted === domain))
  );
}

/** Each row of a block, as a map of column to decoded value. */
const rowsOf = (block) => (block ? block.rows.map((row) => new Map(block.columns.map((column, at) => [column, decodeCopyField(row[at])]))) : []);

/**
 * A boolean column is false only as a run writes it: left out, null (`\N`)
 * or `f`. Postgres reads `true`, `T`, `yes`, `on`, `1`, ` t` and more as true,
 * so anything else is refused, not read as a spelling (QA's finding 1).
 */
const isFalse = (row, column) => !row.has(column) || row.get(column) === null || row.get(column) === "f";

/**
 * The first rule an account's rows break, as { table, rule }, or null. The
 * account's own object holds its sign-in rows; `items` are those it loads.
 */
export function brokenRule(account) {
  const blocks = (table) => account.blocks.find((block) => block.table === table);
  const users = blocks("auth.users");
  // Every row names the account (ownersOtherThan): one row is the account's own.
  const userRows = rowsOf(users);
  if (userRows.length !== 1) return { table: "auth.users", rule: "one row, the account's own" };
  if (!users.columns.includes("role") || !users.columns.includes("aud")) return { table: "auth.users", rule: "carries role and aud" };
  const [user] = userRows;
  const empty = (column) => (user.get(column) ?? "") === "";
  if (user.get("role") !== "authenticated") return { table: "auth.users", rule: "role is authenticated" };
  if (user.get("aud") !== "authenticated") return { table: "auth.users", rule: "aud is authenticated" };
  if (!isFalse(user, "is_super_admin")) return { table: "auth.users", rule: "not a super admin" };
  if (!isFalse(user, "is_sso_user")) return { table: "auth.users", rule: "not a single-sign-on user" };
  if (!isFalse(user, "is_anonymous")) return { table: "auth.users", rule: "not anonymous" };
  if (!ONE_TIME_TOKENS.every(empty)) return { table: "auth.users", rule: "no one-time token" };
  if (!empty("encrypted_password")) return { table: "auth.users", rule: "no password" };
  if (!empty("phone")) return { table: "auth.users", rule: "no phone number" };

  for (const identity of rowsOf(blocks("auth.identities"))) {
    let data;
    try {
      data = JSON.parse(identity.get("identity_data") ?? "");
    } catch {
      data = null;
    }
    const provider = identity.get("provider");
    if (provider === "email") {
      if (identity.get("provider_id") !== account.user || jsonText(data?.sub) !== account.user) return { table: "auth.identities", rule: "the account's own email identity" };
    } else if (provider === "google") {
      if (!googleIdentityAllowed(data, user.get("email"))) return { table: "auth.identities", rule: "a Google identity google_identity_allowed takes" };
    } else {
      return { table: "auth.identities", rule: "email or Google only" };
    }
  }

  const factors = rowsOf(blocks("auth.mfa_factors"));
  if (factors.some((factor) => factor.get("factor_type") !== "totp" || factor.get("status") !== "verified")) return { table: "auth.mfa_factors", rule: "verified TOTP only" };
  if (factors.length > 1) return { table: "auth.mfa_factors", rule: "one authenticator" };

  if (account.items.length > 0 && rowsOf(blocks("public.account_keys")).length === 0) return { table: "public.account_keys", rule: "an account with items has its key" };
  return null;
}

/**
 * Steps 3 to 5: every account's and item's rows fetched and read, the
 * main-key check, and the rows' checks. Refuses with `main_key_check_failed`
 * or `snapshot_rejected` before anything is loaded. `deletionsFrom` is what
 * the snapshot deletions are taken from names, and when (openDeletions): an
 * account it doesn't name is left out whole, and an item it doesn't name
 * under the same account is left out and listed in its account's `gone`, for
 * a tombstone (decision 196). Neither is fetched. Without it, nothing is left
 * out because of a later snapshot.
 */
export async function prepare({ reader, identities, snapshot, mainKeys, deletionsFrom = null }) {
  const named = deletionsFrom ?? namedIn(snapshot);
  const accounts = [];
  const bad = [];
  let accountsGone = 0;
  // Null, left out and reported, when storage can't give the object back:
  // missing, not what the snapshot names, not decryptable or not readable.
  const readRows = async (entry, object, allowed, check) => {
    const bytes = await fetchObject(reader, identities, object);
    if (!bytes) return null;
    let blocks;
    try {
      blocks = parsePayload(gunzipSync(bytes).toString("utf8"), allowed);
    } catch {
      return null;
    }
    // Read whole and as the proven snapshot pins it, yet with a row of
    // another account's: an attack or a run's fault, so nothing in the
    // snapshot is trusted. Refused at once, before the main-key check, so a
    // key row of another account's is not taken for a wrong main key
    // (decision 163).
    const foreign = ownersOtherThan(blocks, allowed, entry.user);
    if (foreign) throw new Refused("snapshot_rejected", `snapshot_rejected: ${foreign}, rule "every row is the account's own", in object ${object.name}. Nothing was loaded.`);
    return check(blocks) ? blocks : null;
  };

  // Every account's own object first: an item any account's tombstones list
  // is left out, as items_after_insert refuses it on a live project.
  const opened = [];
  for (const entry of snapshot.accounts) {
    // Deleted after the snapshot: nothing of it is fetched.
    if (!named.accounts.has(entry.user)) {
      accountsGone += 1;
      continue;
    }
    const accountObject = entry.objects.find((object) => object.kind === "account");
    const blocks = accountObject ? await readRows(entry, accountObject, ACCOUNT_OBJECT_TABLES, () => true) : null;
    if (!blocks) {
      // Without its account row nothing of the account can be loaded.
      bad.push(...entry.objects.map((object) => object.name));
      continue;
    }
    opened.push({ entry, accountObject, blocks });
  }
  const deletions = new Set(opened.flatMap(({ blocks }) => valuesOf(blocks.find((block) => block.table === "public.item_deletions") ?? { columns: ["item_id"], rows: [] }, "item_id")));

  for (const { entry, accountObject, blocks } of opened) {
    const items = [];
    const gone = [];
    let deleted = 0;
    // Per item, never per file object: an item left out takes its image with it.
    for (const object of entry.objects.filter((candidate) => candidate.kind === "item")) {
      if (deletions.has(object.item)) {
        deleted += 1;
        continue;
      }
      // Deleted after the snapshot: never fetched, and given a tombstone when loaded.
      if (!named.items.has(`${entry.user} ${object.item}`)) {
        gone.push(object.item);
        continue;
      }
      const itemBlocks = await readRows(entry, object, ITEM_OBJECT_TABLES, (found) => {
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
    accounts.push({ user: entry.user, name: accountObject.name, blocks, items, deleted, gone });
  }

  // The main-key check, second half: every restored account key unwraps.
  // An account with items and no key at all is the rows' checks' to refuse.
  for (const account of accounts) {
    for (const key of rowsOf(account.blocks.find((block) => block.table === "public.account_keys"))) {
      const bytes = byteaFromText(key.get("wrapped"));
      if (!bytes || key.get("user_id") !== account.user || !unwrapsAccountKey(mainKeys, key.get("kek_id"), account.user, bytes)) {
        // The id only when it is one, and names a key that wasn't given: with it, the restore can go on.
        const kekId = key.get("kek_id") ?? "";
        const facts = KEK_ID.test(kekId) && !mainKeys.has(kekId) ? { mainKey: kekId } : {};
        throw new Refused("main_key_check_failed", "main_key_check_failed: an account's key does not unwrap with the main key given. Nothing was loaded.", facts);
      }
    }
  }

  // The rows' checks: what the database would have refused.
  for (const account of accounts) {
    const broken = brokenRule(account);
    if (broken) throw new Refused("snapshot_rejected", `snapshot_rejected: ${broken.table}, rule "${broken.rule}", in object ${account.name}. Nothing was loaded.`);
  }
  return { accounts, bad, accountsGone, goneAt: (deletionsFrom ?? snapshot).createdAt };
}

// ---------------------------------------------------------------------------
// The target
// ---------------------------------------------------------------------------

export const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const quote = (name) => `"${name.replace(/"/g, '""')}"`;

const NOT_POSTGRES = "--db is not a Postgres address.";
export const PASSWORD_QUESTION = "Password for the new project's database: ";
export const PASSWORD_IN_DB = "--db holds a password. Give the address without it, and the tool asks for it.";
export const NO_PASSWORD = "No database password was given. Run it again, and paste the new project's database password when it asks.";

function postgresUrl(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new Refused("usage", NOT_POSTGRES);
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") throw new Refused("usage", NOT_POSTGRES);
  return url;
}

/**
 * The --db address, read before anything else is (decision 235): whether it
 * is on this computer, and the password it holds there, or null when the
 * tool must ask for one. A password anywhere else is in the command's
 * arguments, which every program on the computer can list, so it is refused
 * without repeating it. On this computer only the drill's stack is reached,
 * and its password is the one every local stack has.
 */
export function targetAddress(address) {
  const url = postgresUrl(address);
  const local = LOOPBACK.has(url.hostname);
  if (!local) {
    if (url.password !== "" || url.searchParams.has("password")) throw new Refused("usage", PASSWORD_IN_DB);
    return { local, password: null };
  }
  try {
    return { local, password: url.password === "" ? null : decodeURIComponent(url.password) };
  } catch {
    throw new Refused("usage", NOT_POSTGRES);
  }
}

/** postgres.js for the target, with the password given: never one from the address. */
export function openTarget(address, caText, password) {
  const url = postgresUrl(address);
  // postgres.js takes PGPASSWORD, or no password, in place of an empty one.
  if (typeof password !== "string" || password === "") throw new Refused("usage", NO_PASSWORD);
  const loopback = LOOPBACK.has(url.hostname);
  return postgres({
    host: url.hostname,
    port: url.port === "" ? 5432 : Number(url.port),
    database: decodeURIComponent(url.pathname.replace(/^\//, "")) || "postgres",
    username: decodeURIComponent(url.username),
    password,
    // A hosted project is reached over TLS with its certificate checked.
    ssl: loopback ? false : caText ? { ca: caText, rejectUnauthorized: true } : "verify-full",
    max: 1,
    onnotice: () => {},
    connection: { application_name: "tuckaway-restore" },
  });
}

/** The target through postgres.js: step 2's checks, its columns against the rows, then steps 6 and 7. */
export function postgresTarget(address, caText, password) {
  const sql = openTarget(address, caText, password);
  return {
    /** Whether it can be reached, and logged in to, at all. */
    reach: async () => {
      await sql`select 1`;
    },
    check: (snapshot) => checkTarget(sql, snapshot),
    fits: async (prepared, columns) => checkColumns(prepared, columns),
    load: (prepared, columns) => loadRows(sql, prepared, columns),
    end: () => sql.end({ timeout: 5 }),
  };
}

/** Step 2's checks on the target, and the columns it has. */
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

/**
 * Every foreign key of the tables loaded, read from the catalogue, so a later
 * table or key is covered too: one row whose key columns are all set and
 * match no row refuses the load, naming the constraint (decision 163).
 */
async function checkForeignKeys(tx, tables) {
  if (tables.length === 0) return;
  const keys = await tx`
    select c.conname::text as name, tn.nspname::text as table_schema, t.relname::text as table_name,
           rn.nspname::text as ref_schema, r.relname::text as ref_name,
           array(select a.attname::text from unnest(c.conkey) with ordinality as k(attnum, n)
                   join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum order by k.n) as columns,
           array(select a.attname::text from unnest(c.confkey) with ordinality as k(attnum, n)
                   join pg_catalog.pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum order by k.n) as ref_columns
      from pg_catalog.pg_constraint c
      join pg_catalog.pg_class t on t.oid = c.conrelid
      join pg_catalog.pg_namespace tn on tn.oid = t.relnamespace
      join pg_catalog.pg_class r on r.oid = c.confrelid
      join pg_catalog.pg_namespace rn on rn.oid = r.relnamespace
     where c.contype = 'f' and tn.nspname || '.' || t.relname in ${tx(tables)}
     order by 2, 3, 1`;
  for (const key of keys) {
    const set = key.columns.map((column) => `t.${quote(column)} is not null`).join(" and ");
    const matched = key.columns.map((column, at) => `r.${quote(key.ref_columns[at])} = t.${quote(column)}`).join(" and ");
    const [{ broken }] = await tx.unsafe(
      `select exists (select 1 from ${quote(key.table_schema)}.${quote(key.table_name)} t
                       where ${set} and not exists (select 1 from ${quote(key.ref_schema)}.${quote(key.ref_name)} r where ${matched})) as broken`,
    );
    if (broken) {
      throw new Refused("snapshot_rejected", `snapshot_rejected: ${key.table_schema}.${key.table_name}, foreign key ${key.name}: a row points at no row. The load was rolled back, so nothing was loaded.`);
    }
  }
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
// Postgres names the column of a value its type refused only in COPY's
// context line, `COPY <table>, line <n>, column <column>: "<value>"`. The
// name is read, and only when it is a plain identifier; the value never is.
const COPY_COLUMN = /^COPY [^\n,]+, line \d+, column ([A-Za-z_][A-Za-z0-9_$]{0,62}):/;

/**
 * A row the target refused during the load, as `snapshot_rejected` naming the
 * table and the key, constraint or column; null for any other error. SQLSTATE
 * class 23 is a key two rows share, a check or a value that may not be empty
 * (QA's round 2, finding 4); class 22 is a value its column's type can't hold,
 * such as `zzz` for a uuid (QA's round 3, finding 2). Only names that are
 * plain identifiers are read from the error: its message, detail and context
 * can hold the row.
 */
export function loadRefusal(error, table) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (!code.startsWith("23") && !code.startsWith("22")) return null;
  const constraint = IDENTIFIER.test(error.constraint_name ?? "") ? error.constraint_name : null;
  const column = IDENTIFIER.test(error.column_name ?? "") ? error.column_name : (COPY_COLUMN.exec(typeof error.where === "string" ? error.where : "")?.[1] ?? null);
  const broken =
    code === "23505" && constraint
      ? `unique key ${constraint}: two rows have the same key`
      : constraint
        ? `constraint ${constraint}: a row breaks it`
        : column && code.startsWith("22")
          ? `column ${column}: a value its type can't hold`
          : column
            ? `column ${column}: a row breaks its rule`
            : "a row breaks one of its rules";
  return new Refused("snapshot_rejected", `snapshot_rejected: ${table}, ${broken}. The load was rolled back, so nothing was loaded.`);
}

/**
 * A block as it is loaded. Only an item's original is backed up
 * (`backup.files` reads `file_path`), so a small copy's name (USE-115) would
 * name a file the new project never gets: the list would ask for it and get
 * `file_missing`, and neither the item page nor the upload makes one while a
 * name is recorded. It is loaded as none, with its row, so the row's
 * `updated_at` stays as backed up, and the item page makes the copy again the
 * first time it is opened. A snapshot from before USE-115 has no such column,
 * and its blocks are loaded as they are.
 */
export function withoutSmallCopy(block) {
  const at = block.table === "public.items" ? block.columns.indexOf("small_file_path") : -1;
  if (at === -1) return block;
  return { ...block, rows: block.rows.map((row) => row.map((field, column) => (column === at ? "\\N" : field))) };
}

/** Every column the rows name is one the target has, or `columns_differ` before anything is loaded. */
export function checkColumns(prepared, columns) {
  for (const account of prepared.accounts) {
    for (const block of [...account.blocks, ...account.items.flatMap((item) => item.blocks)]) {
      const has = columns.get(block.table) ?? [];
      const missing = block.columns.find((column) => !has.includes(column));
      if (missing) throw new Refused("columns_differ", `The target's ${block.table} has no column ${missing}. Nothing was loaded.`);
    }
  }
}

/** Steps 6 and 7. */
export async function loadRows(sql, prepared, columns) {
  checkColumns(prepared, columns);
  await sql.begin(async (tx) => {
    // Triggers and foreign keys off, as pg_dump's data does: rows go in as
    // they were, in any order.
    await tx`set local session_replication_role = replica`;
    const loaded = new Set();
    for (const account of prepared.accounts) {
      for (const block of [...account.blocks, ...account.items.flatMap((item) => item.blocks)]) {
        if (block.rows.length === 0) continue;
        try {
          await copyIn(tx, withoutSmallCopy(block));
        } catch (error) {
          throw loadRefusal(error, block.table) ?? error;
        }
        loaded.add(block.table);
      }
      // Deleted after the snapshot (decision 196): a tombstone each, at the
      // time of the snapshot deletions were taken from, by which they were
      // gone, so a replayed save can't bring them back (threat 115).
      if (account.gone?.length > 0) {
        try {
          await tx`
            insert into public.item_deletions (item_id, user_id, deleted_at)
            select gone.item_id, ${account.user}::uuid, ${prepared.goneAt}::timestamptz from unnest(${account.gone}::uuid[]) as gone(item_id)`;
        } catch (error) {
          throw loadRefusal(error, "public.item_deletions") ?? error;
        }
        loaded.add("public.item_deletions");
      }
    }
    // Off for the load, so checked here, before it commits.
    await checkForeignKeys(tx, [...loaded]);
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

export function storageUploader(api, secretKey) {
  const supabase = createClient(api, secretKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  return async (target, bytes) => {
    const { error } = await supabase.storage.from("items").upload(target, bytes, { contentType: "application/octet-stream", upsert: false });
    return !error;
  };
}

/**
 * Whether the secret key given reads the settings of the project's `items`
 * bucket, which it needs for the images. With a wrong one every row would load
 * and every image fail. "missing": the key works, and the project has no such
 * bucket, so its migrations aren't there yet.
 * @returns {Promise<"ok" | "refused" | "missing" | "unreachable">}
 */
export async function readsItemsBucket(api, secretKey, fetchImpl = fetch) {
  const supabase = createClient(api, secretKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: fetchImpl } });
  const { error } = await supabase.storage.getBucket("items");
  if (!error) return "ok";
  if (String(error.statusCode) === "404") return "missing";
  return error.status >= 400 && error.status < 500 ? "refused" : "unreachable";
}

export function checkApi(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Refused("usage", "--api is not an address.");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) throw new Refused("usage", "--api must be https, or http on this computer.");
  return url.origin;
}

/** Versions of a snapshot's name that failed their checks, which a restore does not use. */
const warning = (stamp, failed) =>
  [
    `Warning: other versions of snapshot ${stamp} did not pass their checks, and are not used:`,
    ...failed.map(failedLine),
    'Someone else may have uploaded them with the writer key: replace it (README, "Replacing a backup key").',
  ].join("\n");

/** What is said when a restore stops on an error of its own: a database's or a library's message can hold row data, so it is never printed. */
export const UNEXPECTED = "The restore stopped on an unexpected error. Nothing was loaded.";
export const UNEXPECTED_LOADING =
  "The restore stopped on an unexpected error while loading. The rows' transaction was rolled back if it had not finished; check the target before trying again.";

const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * The counts line: what was loaded, or with --check would be, against the
 * snapshot. `named` adds what the snapshot deletions were taken from left
 * out, when it is another snapshot or --deletions-from was given.
 */
function countsLine(verb, prepared, snapshot, named) {
  const sum = (count) => prepared.accounts.reduce((total, account) => total + count(account), 0);
  const items = sum((account) => account.items.length);
  const deleted = sum((account) => account.deleted);
  const loaded = `${verb} ${prepared.accounts.length} of ${snapshot.counts.accounts} accounts and ${items} of ${snapshot.counts.items} items`;
  if (!named) return `${loaded} (${deleted} left out as deleted).`;
  const gone = sum((account) => account.gone.length);
  return `${loaded} (${deleted} left out as deleted before the snapshot; ${plural(prepared.accountsGone, "account")} and ${plural(gone, "item")} left out as deleted after it).`;
}

/**
 * A question answered on the terminal, the answer never shown. Off a
 * terminal it refuses with `notTerminal()`; Ctrl-C stops the tool.
 */
const hiddenReader =
  (notTerminal) =>
  (question, input = process.stdin, output = process.stdout) =>
    askHidden(question, notTerminal, input, output);

export const askHiddenPassphrase = hiddenReader(() => new Refused("age_key_unreadable", "The age key file has a passphrase. Run this in a terminal, so it can ask for it."));
export const askHiddenPassword = hiddenReader(() => new Refused("usage", "Run this in a terminal, so it can ask for the new project's database password."));

async function askHidden(question, notTerminal, input, output) {
  if (!input.isTTY) throw notTerminal();
  output.write(question);
  input.setRawMode(true);
  input.resume();
  input.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const done = () => {
      input.setRawMode(false);
      input.pause();
      input.off("data", onData);
      output.write("\n");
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

/**
 * A restore in three steps (USE-410), which a restore with flags and one that
 * asks for each value both go through. This is the first, steps 1 and 2's
 * snapshots: the one restored, and the one deletions are taken from. Every
 * line it logs is a stamp, a count or a fixed word.
 */
export async function openBackup({ reader, identities, mainKeys, at, deletionsFrom: from, limits = SNAPSHOT_LIMITS, log }) {
  const { stamp, snapshot, failed, snapshots } = await openSnapshot({ reader, identities, mainKeys, at, limits });
  log(`Snapshot ${stamp}, made ${snapshot.createdAt}, at migration ${snapshot.migration}, its proof checked: accounts ${snapshot.counts.accounts}, items ${snapshot.counts.items}, images ${snapshot.counts.files}.`);
  if (failed.length > 0) log(warning(stamp, failed));
  const deletionsFrom = await openDeletions({ reader, identities, mainKeys, snapshots, restored: { stamp, snapshot }, from, limits });
  // Said whenever it can change what is loaded: from a later snapshot, or the one the owner named.
  const named = deletionsFrom.stamp !== stamp || from !== undefined;
  if (named) log(`Deletions taken from snapshot ${deletionsFrom.stamp}.`);
  if (deletionsFrom.failed.length > 0) log(warning(deletionsFrom.stamp, deletionsFrom.failed));
  return { stamp, snapshot, snapshots, deletionsFrom, named };
}

/** The second step: the target's checks, and steps 3 to 5, all before anything is loaded. */
export async function makeReady({ reader, identities, mainKeys, backup, target, log }) {
  const columns = await target.check(backup.snapshot);
  const prepared = await prepare({ reader, identities, snapshot: backup.snapshot, mainKeys, deletionsFrom: backup.deletionsFrom });
  log("Main-key check passed. Row checks passed.");
  await target.fits(prepared, columns);
  return { columns, prepared };
}

/** What --check prints instead of the third step. Answers the exit code. */
export function reportCheck({ backup, prepared, log }) {
  log(countsLine("Would load", prepared, backup.snapshot, backup.named));
  if (prepared.bad.length > 0) log(`Missing or bad objects (${prepared.bad.length}):\n${prepared.bad.join("\n")}`);
  log("Check only: nothing was loaded, and the images were not checked.");
  return prepared.bad.length > 0 ? 2 : 0;
}

/** The third step, the only one that writes: steps 6 to 9. Answers the exit code. */
export async function loadBackup({ reader, identities, backup, columns, prepared, target, openUpload, log }) {
  const after = await target.load(prepared, columns);
  log(countsLine("Loaded", prepared, backup.snapshot, backup.named));
  log(`Capture tokens revoked: ${after.tokens}. Jobs put back in the queue: ${after.jobs}. Clean-ups put back: ${after.cleanups}.`);

  const images = await uploadImages({ reader, identities, prepared, upload: openUpload() });
  log(`Images: ${images.restored} of ${images.wanted} restored.`);

  const bad = [...prepared.bad, ...images.bad];
  if (bad.length > 0) {
    log(`Missing or bad objects (${bad.length}):\n${bad.join("\n")}`);
    log("Result: incomplete.");
    return 2;
  }
  log("Result: complete.");
  return 0;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const {
    env = process.env,
    log = console.log,
    error = console.error,
    fetchImpl = fetch,
    askPassphrase = askHiddenPassphrase,
    askPassword = askHiddenPassword,
    target = postgresTarget,
    uploader = storageUploader,
    limits = SNAPSHOT_LIMITS,
    stackConfig = readStackConfig,
  } = deps;
  let opened = null;
  let loading = false;
  try {
    const options = parseArgs(argv);
    const local = localTargetProblem({ db: options.db, api: options.api, local: LOOPBACK, config: stackConfig });
    if (local) throw new Refused("local_target_refused", `local_target_refused: ${local} Nothing was loaded.`);
    const address = options.db === undefined ? null : targetAddress(options.db);
    if (!options.fromDir && !(env.BACKUP_B2_KEY_ID && env.BACKUP_B2_KEY && env.BACKUP_B2_BUCKET)) throw new Refused("usage", USAGE);
    const reader = options.fromDir
      ? createDirReader(options.fromDir)
      : createB2Reader({ keyId: env.BACKUP_B2_KEY_ID.trim(), key: env.BACKUP_B2_KEY.trim(), bucket: env.BACKUP_B2_BUCKET.trim() }, fetchImpl);

    if (options.list) {
      const { snapshots, others } = await listSnapshots(reader);
      const lines = ["Snapshots, oldest first, with every stored version of each. This list checks nothing: a restore uses only a version whose proof checks with your main key."];
      if (snapshots.length === 0) lines.push("No snapshots.");
      for (const entry of snapshots) {
        lines.push(entry.stamp);
        for (const version of entry.versions) lines.push(`  uploaded ${when(version.uploadedAt)}, ${version.size} bytes, version ${version.fileId}`);
      }
      if (others.length > 0) {
        lines.push("Under runs/ but not a snapshot's name, never restored:");
        for (const version of others) lines.push(`  ${escapedName(version.name)}, uploaded ${when(version.uploadedAt)}, ${version.size} bytes`);
      }
      log(lines.join("\n"));
      return 0;
    }

    const secretKey = (env.SUPABASE_SECRET_KEY ?? "").trim();
    if (!secretKey) throw new Refused("usage", "Set SUPABASE_SECRET_KEY, the new project's secret key, in the shell for this command.");
    const api = checkApi(options.api);
    // Asked once every argument and setting has passed, so a missing or wrong
    // one is refused before the owner types the password, and before any key,
    // snapshot or target is read.
    const password = address?.password ?? (await askPassword(PASSWORD_QUESTION));
    if (typeof password !== "string" || password === "") throw new Refused("usage", NO_PASSWORD);
    const mainKeys = readMainKeys(options.mainKeys.map((file) => readFileSync(file, "utf8")));
    const identities = await readAgeIdentities(readFileSync(options.ageKey), askPassphrase);

    const backup = await openBackup({ reader, identities, mainKeys, at: options.at, deletionsFrom: options.deletionsFrom, limits, log });
    opened = target(options.db, options.dbCa ? readFileSync(options.dbCa, "utf8") : null, password);
    const { columns, prepared } = await makeReady({ reader, identities, mainKeys, backup, target: opened, log });
    if (options.check) return reportCheck({ backup, prepared, log });
    loading = true;
    return await loadBackup({ reader, identities, backup, columns, prepared, target: opened, openUpload: () => uploader(api, secretKey), log });
  } catch (caught) {
    if (caught instanceof Refused) error(caught.message);
    else error(loading ? UNEXPECTED_LOADING : UNEXPECTED);
    return 1;
  } finally {
    await opened?.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
