// Makes the content main key (USE-134, README "The content key"). An owner's
// tool, run by hand on the owner's own computer. Never imported by the app,
// which only reads the key (src/lib/crypto/main-key.ts).
//
//   pnpm content-key:new --out ~/tuckaway-content-key.txt [--id k1]
//     A new key, written with its check value to a new file outside the
//     repository and every other checkout of it, readable by you only. Prints
//     the file's path and the check value, never the key. A key with an id
//     other than k1 is one that replaces the main key (USE-142): its two
//     values go on Vercel first as CONTENT_KEY_NEXT and
//     CONTENT_KEY_NEXT_CHECK, which the file and the output say. The file
//     keeps the names CONTENT_KEY and CONTENT_KEY_CHECK, which is what the
//     offline copies hold once the key is the main key.
//
//   pnpm content-key:new --made-up --out .env.local
//     A made-up key with the id k0, for `pnpm dev` on this computer. Fills in
//     the two empty lines that .env.example has, or adds them. Production
//     refuses a k0 key.
//
//   pnpm content-key:check
//     Reads CONTENT_KEY and CONTENT_KEY_CHECK from the shell, each as the
//     value alone or as its whole line as stored (`CONTENT_KEY=k1.…`), and
//     prints only "match" or "no match", for checking a copy of the key
//     against the check value set on Vercel.
//
// The formats are the app's, written again here because the app's own module
// runs on the server only. src/lib/crypto/main-key.test.ts opens what this
// makes with the app's code.

import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, existsSync, fchmodSync, ftruncateSync, lstatSync, openSync, readFileSync, realpathSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { settingValue } from "./setting-value.mjs";

export const MADE_UP_ID = "k0";
// A key id has one written form, as in the app (src/lib/crypto/fields.ts,
// decision 124): k0 for made-up keys, or k1 to k999 with no leading zero.
const ID_PATTERN = "k(?:0|[1-9][0-9]{0,2})";
const ID = new RegExp(`^${ID_PATTERN}$`);
const KEY = new RegExp(`^(${ID_PATTERN})\\.([A-Za-z0-9_-]{43})$`);
const CHECK = new RegExp(`^(${ID_PATTERN})\\.([A-Za-z0-9_-]+)$`);
const ID_FORM = "A key id is k and a number from 1 to 999 with no leading zero, such as k1. k0 is for made-up keys.";
const CHECK_TEXT = "tuckaway content key check 1";
const KEY_NAME = "CONTENT_KEY";
const CHECK_NAME = "CONTENT_KEY_CHECK";
// The next main key's check value, while it replaces the main key (USE-142).
const NEXT_CHECK_NAME = "CONTENT_KEY_NEXT_CHECK";
const ROOT = path.resolve(import.meta.dirname, "..");
const NO_CHECKOUTS = "git could not list this repository's checkouts, so nothing was written. Run this where `git worktree list` works.";
const GIT_TIMEOUT_MS = 5000;
const USAGE = [
  "Usage: pnpm content-key:new --out <file outside the repository> [--id k1]",
  "       pnpm content-key:new --made-up --out .env.local",
  "       pnpm content-key:check",
].join("\n");

const checkAad = (id) => Buffer.from(`tuckaway:1:content-key-check:${id}`, "utf8");

function sealCheck(key, id) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(checkAad(id));
  const body = Buffer.concat([cipher.update(CHECK_TEXT, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.of(1), nonce, cipher.getAuthTag(), body]);
}

/** A new main key with this id, and its check value, as the two settings' values. */
export function makeContentKey(id = "k1") {
  if (!ID.test(id)) throw new Error(ID_FORM);
  const key = randomBytes(32);
  try {
    return { key: `${id}.${key.toString("base64url")}`, check: `${id}.${sealCheck(key, id).toString("base64url")}` };
  } finally {
    key.fill(0);
  }
}

/** A made-up key, for `pnpm dev` and the tests. */
export function madeUpContentKey() {
  return makeContentKey(MADE_UP_ID);
}

/** Whether the check value was made with this key. Anything malformed is no match. */
export function keyMatchesCheck(keyText, checkText) {
  const key = KEY.exec((keyText ?? "").trim());
  const check = CHECK.exec((checkText ?? "").trim());
  if (!key || !check || key[1] !== check[1]) return false;
  const bytes = Buffer.from(key[2], "base64url");
  const sealed = Buffer.from(check[2], "base64url");
  try {
    if (bytes.length !== 32 || bytes.toString("base64url") !== key[2] || sealed.toString("base64url") !== check[2]) return false;
    if (sealed.length < 29 || sealed[0] !== 1) return false;
    const decipher = createDecipheriv("aes-256-gcm", bytes, sealed.subarray(1, 13), { authTagLength: 16 });
    decipher.setAAD(checkAad(key[1]));
    decipher.setAuthTag(sealed.subarray(13, 29));
    return Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString("utf8") === CHECK_TEXT;
  } catch {
    return false;
  } finally {
    bytes.fill(0);
  }
}

/** The key's text in blocks of four, for copying onto paper. */
export function paperBlocks(keyText) {
  const [id, encoded] = keyText.split(".");
  return `${id}. ${encoded.match(/.{1,4}/g).join(" ")}`;
}

class Refused extends Error {}

/**
 * A folder's path as the system gives it: links followed and, on a disk that
 * ignores case such as macOS's default, each name spelt as stored (Node 26 on
 * macOS). The JavaScript realpathSync keeps the capitals as they were typed.
 */
const canonical = (folder) => realpathSync.native(folder);

/** Where a path really is, its folder's links followed. The folder must exist. */
function realTarget(target) {
  const absolute = path.resolve(target);
  let folder;
  try {
    folder = canonical(path.dirname(absolute));
  } catch {
    throw new Refused(`The folder for ${absolute} does not exist.`);
  }
  return path.join(folder, path.basename(absolute));
}

/** Where a path is on disk, its device and inode, or null when it cannot be looked at. */
function identity(at) {
  try {
    return statSync(at, { bigint: true });
  } catch {
    return null;
  }
}

/**
 * Every checkout of the repository at `root` (USE-153): `root` itself, the
 * main checkout and each linked worktree, as `git worktree list` gives them,
 * wherever they are. A key written into any of them is one `git add -A` away
 * from a commit. A folder with no `.git` entry has no repository to commit
 * into, so it is the only checkout. When git cannot list them, nothing is
 * written: it is refused with a fixed message, and git's own output is never
 * shown.
 */
export function checkouts(root = ROOT) {
  try {
    lstatSync(path.join(root, ".git"));
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return [root];
    throw new Refused(NO_CHECKOUTS);
  }
  // A repository named by the shell, as inside a git hook, is not this one.
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"]) delete env[name];
  let listed;
  try {
    listed = execFileSync("git", ["-C", root, "worktree", "list", "--porcelain", "-z"], {
      env,
      timeout: GIT_TIMEOUT_MS,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw new Refused(NO_CHECKOUTS);
  }
  // NUL ends each line, so a path with a line break in it is read whole.
  const listedPaths = listed.split("\0").flatMap((line) => (line.startsWith("worktree ") ? [line.slice("worktree ".length)] : []));
  if (listedPaths.length === 0) throw new Refused(NO_CHECKOUTS);
  return [root, ...listedPaths];
}

/**
 * Whether a path is inside a checkout of the repository, or is one (see
 * `checkouts`). Decided by what the disk holds, not by how the path is
 * written: the path and each folder above it are compared with each
 * checkout's folder by device and inode, so other capitals, another Unicode
 * form, a link or a second mount of the folder are all still inside. A
 * folder that cannot be looked at cannot be written beneath either. A listed
 * checkout that is no longer there is skipped.
 */
export function insideRepository(resolved, root = ROOT) {
  const repository = statSync(root, { bigint: true });
  const folders = [repository, ...checkouts(root).flatMap((checkout) => identity(checkout) ?? [])];
  for (let at = path.resolve(resolved); ; at = path.dirname(at)) {
    const found = identity(at);
    if (found && folders.some((folder) => found.dev === folder.dev && found.ino === folder.ino)) return true;
    if (path.dirname(at) === at) return false;
  }
}

/** Write a new file that only its owner can read. Never over a file that is there. */
function writeNew(file, text) {
  let fd;
  try {
    fd = openSync(file, "wx", 0o600);
  } catch (error) {
    if (error?.code === "EEXIST") throw new Refused(`${file} is already there. Choose another name; this never writes over a file.`);
    throw new Refused(`${file} could not be created.`);
  }
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** .env.local with the two settings filled in. Only empty or missing lines are filled. */
export function fillIn(text, values) {
  const lines = text.split("\n");
  for (const name of Object.keys(values)) {
    const found = lines.flatMap((line, index) => (line.startsWith(`${name}=`) ? [index] : []));
    if (found.length > 1) throw new Refused(`.env.local sets ${name} more than once. Remove all but one, then run this again.`);
    if (found.length === 1 && lines[found[0]].slice(name.length + 1).trim() !== "") {
      throw new Refused(`.env.local already holds ${name}. This never replaces a key: empty that line first if you mean to.`);
    }
  }
  for (const [name, value] of Object.entries(values)) {
    const index = lines.findIndex((line) => line.startsWith(`${name}=`));
    if (index >= 0) lines[index] = `${name}=${value}`;
    else {
      if (lines.at(-1) === "") lines.pop();
      lines.push(`${name}=${value}`, "");
    }
  }
  return lines.join("\n");
}

function keyFile(made, date, replacing) {
  return [
    `# Tuckaway content key, made ${date}. This file holds the main key: keep it secret.`,
    ...(replacing
      ? [
          "# It replaces the main key: on Vercel, set these two values first as CONTENT_KEY_NEXT",
          '# and CONTENT_KEY_NEXT_CHECK (README, "Replacing the main key").',
        ]
      : []),
    "# Copy both lines into your password manager, and onto paper or an offline drive,",
    "# next to the backup key. Losing every copy of CONTENT_KEY loses every saved item",
    "# for good, backups included: nobody can recover it. Then delete this file",
    '# (README, "The content key").',
    `${KEY_NAME}=${made.key}`,
    `${CHECK_NAME}=${made.check}`,
    "",
    "# For paper, the same key in blocks of four. The spaces are not part of it.",
    "# Capitals and small letters differ, and - and _ are part of the key.",
    `# ${paperBlocks(made.key)}`,
    "",
  ].join("\n");
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, out: null, id: null, madeUp: false };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--made-up") options.madeUp = true;
    else if (arg === "--out" && i + 1 < rest.length) options.out = rest[(i += 1)];
    else if (arg === "--id" && i + 1 < rest.length) options.id = rest[(i += 1)];
    else throw new Refused(USAGE);
  }
  return options;
}

function makeNew(options, { log, root, now }) {
  if (!options.out) throw new Refused(USAGE);
  const target = realTarget(options.out);
  const date = now().toISOString().slice(0, 10);
  if (options.madeUp) {
    if (options.id !== null) throw new Refused("A made-up key always has the id k0.");
    const made = madeUpContentKey();
    const envLocal = path.join(canonical(root), ".env.local");
    if (target === envLocal && existsSync(target)) {
      rewrite(target, fillIn(readFileSync(target, "utf8"), { [KEY_NAME]: made.key, [CHECK_NAME]: made.check }));
    } else {
      // This checkout's own .env.local is the one place in a checkout a made-up key may go.
      if (target !== envLocal && insideRepository(target, root)) throw new Refused("A made-up key goes into .env.local, or a file outside the repository and its other checkouts.");
      writeNew(target, [`# A made-up content key, for this computer only (${date}). Production refuses it.`, `${KEY_NAME}=${made.key}`, `${CHECK_NAME}=${made.check}`, ""].join("\n"));
    }
    log(`Wrote a made-up content key (id k0) to ${target}. Production refuses it.`);
    return;
  }
  const id = options.id ?? "k1";
  if (id === MADE_UP_ID) throw new Refused("k0 is for made-up keys. Leave --id out for k1.");
  if (!ID.test(id)) throw new Refused(ID_FORM);
  if (insideRepository(target, root)) {
    throw new Refused("The key must not be written inside the repository, or inside any other checkout of it, where it could be committed. Choose a file in your home folder.");
  }
  const made = makeContentKey(id);
  // k1 is the first main key; any other replaces one (USE-142).
  const replacing = id !== "k1";
  writeNew(target, keyFile(made, date, replacing));
  log(`Wrote ${target}, readable by you only. It holds CONTENT_KEY, which this command never shows.`);
  if (replacing) {
    log('Next: README, "Replacing the main key", step 2. It goes on Vercel as CONTENT_KEY_NEXT, with this check value, which is not secret:');
    log(`${NEXT_CHECK_NAME}=${made.check}`);
  } else {
    log('Next: README, "The content key", step 2. The check value, which is not secret:');
    log(`${CHECK_NAME}=${made.check}`);
  }
}

/** Replace a file's text in place, and make it readable by its owner only. */
function rewrite(file, text) {
  const fd = openSync(file, "r+");
  try {
    fchmodSync(fd, 0o600);
    ftruncateSync(fd, 0);
    writeSync(fd, text, 0);
  } finally {
    closeSync(fd);
  }
}

/**
 * Returns the exit code.
 * @param {string[]} [argv]
 * @param {{ log?: (line: string) => void, error?: (line: string) => void, env?: Record<string, string | undefined>, root?: string, now?: () => Date }} [options]
 */
export function main(argv = process.argv.slice(2), { log = console.log, error = console.error, env = process.env, root = ROOT, now = () => new Date() } = {}) {
  try {
    const options = parseArgs(argv);
    if (options.command === "new") {
      makeNew(options, { log, root, now });
      return 0;
    }
    if (options.command === "check" && !options.out && !options.id && !options.madeUp) {
      // Each as stored: the whole line or the value alone. keyMatchesCheck
      // stays as strict as the app's reader.
      const match = keyMatchesCheck(settingValue(KEY_NAME, env[KEY_NAME]), settingValue(CHECK_NAME, env[CHECK_NAME]));
      log(match ? "match" : "no match");
      return match ? 0 : 1;
    }
    throw new Refused(USAGE);
  } catch (caught) {
    if (!(caught instanceof Refused)) throw caught;
    error(caught.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
