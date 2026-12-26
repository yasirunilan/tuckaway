// Checks one Android build's permissions against threat 195 (USE-210): the
// owner's tool, run by hand on the owner's own computer before a build is
// installed or uploaded. README, "Android app (Play Store)", step 4.
//
//   pnpm android:permissions [--aapt2 <path to aapt2>] <build.apk | build.aab>
//
// It runs the two `aapt2` dumps that threat 195's row names on the file:
// `dump permissions` and `dump xmltree --file AndroidManifest.xml`. An AAB
// is read as a proto APK first: its `base/manifest/AndroidManifest.xml` and
// `base/resources.pb`, unzipped into a new temporary folder and zipped
// together there, which is removed afterwards. Only base's manifest is read,
// so an AAB with another module's manifest fails. It prints the permissions the
// build declares and asks for, then passes only when both dumps show exactly
// the one permission the row allows: `<package>.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`,
// declared once with `protectionLevel` signature (2) and used once, and no
// other permission element of any kind. Anything else fails, and each line
// that fails names what it found.
//
// It reads the build and nothing else: no keystore, no password, no
// signing, aligning or other change to the file, and nothing sent over the
// network. The only programs it runs are `aapt2`, and `unzip` and `zip` for
// an AAB, each with no input and no terminal, so none can ask for anything.
// Exit codes: 0 passed, 1 the build fails threat 195, 2 the build
// couldn't be checked, and 128 plus the signal's number when it was stopped
// (130 for Ctrl-C).

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The one permission threat 195 allows, after the app's own package name. */
export const ALLOWED_SUFFIX = "DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION";
/** `protectionLevel` signature, and no flag added to it. */
export const SIGNATURE = 2;
/** The same, as `aapt2 dump xmltree` prints it. */
const SIGNATURE_PRINTED = `0x${SIGNATURE.toString(16).padStart(8, "0")}`;
/** The two files of an AAB that make its proto APK, as the README's step 4 used to do by hand. */
export const BUNDLE_ENTRIES = ["base/manifest/AndroidManifest.xml", "base/resources.pb"];

const USAGE = "Usage: pnpm android:permissions [--aapt2 <path to aapt2>] <build.apk | build.aab> (README, \"Android app (Play Store)\", step 4)";
const ANDROID = "http://schemas.android.com/apk/res/android";
/** A Java package name, as Android requires for an app's. */
const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
/** The manifest's permission elements: those threat 195 allows, and every other kind it doesn't. */
export const PERMISSION_ELEMENTS = new Set(["permission", "permission-group", "permission-tree", "uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m"]);

/**
 * @typedef {{ status: number | null, signal?: string | null, stdout: string, stderr: string, error?: Error }} Ran
 * @typedef {(command: string, args: string[], stop?: AbortSignal) => Ran | Promise<Ran>} Run
 * @typedef {{ kind: string, name: string | null, protectionLevel: string | null }} PermissionElement
 */

/** @param {string} pkg */
export const allowedPermission = (pkg) => `${pkg}.${ALLOWED_SUFFIX}`;

/** A name as printed: as it is when it is a plain name, quoted otherwise, so no control character reaches the terminal. */
/** Text from a tool, with every character outside printable ASCII escaped, so none reaches the terminal as itself. */
const printable = (/** @type {string} */ text) => text.replace(/[^\x20-\x7e]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** A name as printed: as it is when it is a plain name, quoted and escaped otherwise. */
const shown = (/** @type {string} */ name) => (/^[\w.$:/-]+$/.test(name) ? name : `"${printable(name.replace(/["\\]/g, "\\$&"))}"`);

/**
 * What `aapt2 dump permissions` lists.
 * @param {string} text
 */
export function readPermissionsDump(text) {
  /** @type {string | null} */
  let pkg = null;
  /** @type {string[]} */
  const declared = [];
  /** @type {{ kind: string, name: string }[]} */
  const used = [];
  /** @type {string[]} */
  const unknown = [];
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (line === "") continue;
    let match;
    if ((match = /^package: (\S+)$/.exec(line)) && pkg === null) pkg = match[1];
    else if ((match = /^permission: (\S+)$/.exec(line))) declared.push(match[1]);
    else if ((match = /^(uses-permission|uses-permission-sdk-23): name='([^']*)'/.exec(line))) used.push({ kind: match[1], name: match[2] });
    else unknown.push(line);
  }
  return { pkg, declared, used, unknown };
}

/**
 * The permission elements of `aapt2 dump xmltree`'s tree, at any depth, with
 * their `android:name` and `android:protectionLevel` as written.
 * @param {string} text
 * @returns {PermissionElement[]}
 */
export function readManifestTree(text) {
  /** @type {PermissionElement[]} */
  const elements = [];
  /** @type {{ element: PermissionElement | null, indent: number } | null} */
  let current = null;
  for (const line of text.split("\n")) {
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    const element = /^E: (\S+) \(line=\d+\)$/.exec(body);
    if (element) {
      const found = PERMISSION_ELEMENTS.has(element[1]) ? { kind: element[1], name: null, protectionLevel: null } : null;
      if (found) elements.push(found);
      current = { element: found, indent };
      continue;
    }
    // An attribute belongs to the element above it, and is printed deeper.
    const attribute = /^A: ([^=]+?)(?:\(0x[0-9a-f]{8}\))?=(.*)$/.exec(body);
    if (attribute && current?.element && indent > current.indent) {
      const [, name, value] = attribute;
      if (name === `${ANDROID}:name`) current.element.name = /^"([^"]*)"/.exec(value)?.[1] ?? null;
      else if (name === `${ANDROID}:protectionLevel`) current.element.protectionLevel = /^0x[0-9a-f]{8}/.exec(value)?.[0] ?? value;
    } else if (!attribute) current = null;
  }
  return elements;
}

/**
 * The manifests of an AAB's modules other than base, from `unzip -Z1`'s list
 * of its files. Only base's is read, so any other fails rather than going
 * unchecked.
 * @param {string} listing
 */
export function otherManifests(listing) {
  return listing
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((name) => /(^|\/)manifest\/AndroidManifest\.xml$/.test(name) && name !== BUNDLE_ENTRIES[0]);
}

/**
 * Every way the two dumps differ from threat 195's row, each naming what it
 * found. None means the build passes.
 * @param {string} permissionsText `aapt2 dump permissions`
 * @param {string} treeText `aapt2 dump xmltree --file AndroidManifest.xml`
 */
export function judge(permissionsText, treeText) {
  const listed = readPermissionsDump(permissionsText);
  /** @type {string[]} */
  const problems = [];
  if (listed.pkg === null || !PACKAGE.test(listed.pkg)) {
    problems.push("aapt2 dump permissions names no package, so the allowed permission's name isn't known.");
    return { pkg: null, declared: listed.declared, used: listed.used, problems };
  }
  const allowed = allowedPermission(listed.pkg);

  // `aapt2 dump permissions`.
  for (const line of listed.unknown) problems.push(`aapt2 dump permissions: a line this check doesn't know, so it can't be allowed: ${shown(line)}`);
  for (const name of listed.declared) if (name !== allowed) problems.push(`aapt2 dump permissions: declares ${shown(name)}, which threat 195 doesn't allow.`);
  for (const { kind, name } of listed.used) {
    if (kind !== "uses-permission") problems.push(`aapt2 dump permissions: asks for ${shown(name)} with ${kind}, which threat 195 doesn't allow.`);
    else if (name !== allowed) problems.push(`aapt2 dump permissions: asks for ${shown(name)}, which threat 195 doesn't allow.`);
  }
  const declaredAllowed = listed.declared.filter((name) => name === allowed).length;
  const usedAllowed = listed.used.filter(({ kind, name }) => kind === "uses-permission" && name === allowed).length;
  if (declaredAllowed !== 1) problems.push(`aapt2 dump permissions: declares ${allowed} ${declaredAllowed} times, not once.`);
  if (usedAllowed !== 1) problems.push(`aapt2 dump permissions: asks for ${allowed} ${usedAllowed} times, not once.`);

  // The decoded manifest, which alone shows the protection level.
  const tree = readManifestTree(treeText);
  for (const { kind, name, protectionLevel } of tree) {
    const what = name === null ? `a ${kind} element with no android:name` : `${shown(name)} (${kind})`;
    if (name !== allowed || (kind !== "permission" && kind !== "uses-permission")) {
      problems.push(`the manifest: ${what}, which threat 195 doesn't allow.`);
    } else if (kind === "permission" && protectionLevel !== SIGNATURE_PRINTED) {
      problems.push(`the manifest: declares ${allowed} with protectionLevel ${protectionLevel === null ? "unset" : shown(protectionLevel)}, not signature (${SIGNATURE_PRINTED}).`);
    }
  }
  const treeDeclared = tree.filter(({ kind, name }) => kind === "permission" && name === allowed).length;
  const treeUsed = tree.filter(({ kind, name }) => kind === "uses-permission" && name === allowed).length;
  if (treeDeclared !== 1) problems.push(`the manifest: declares ${allowed} ${treeDeclared} times, not once.`);
  if (treeUsed !== 1) problems.push(`the manifest: asks for ${allowed} ${treeUsed} times, not once.`);

  return { pkg: listed.pkg, declared: listed.declared, used: listed.used, problems };
}

/** The longest a tool may run, and the most it may print, before it is stopped. */
const TOOL_LIMITS = { seconds: 60, megabytes: 64 };

/**
 * Runs one tool and waits for it, without blocking, so a signal to this
 * command is heard while the tool runs: `stop`, aborted with the signal's
 * name, sends the tool the same signal. The tool gets no input, and runs in
 * a session of its own, which has no terminal.
 * @param {string} command
 * @param {string[]} args
 * @param {AbortSignal} [stop]
 * @param {{ seconds: number, megabytes: number }} [limits]
 * @returns {Promise<Ran>}
 */
export function runTool(command, args, stop, limits = TOOL_LIMITS) {
  return new Promise((settle) => {
    // Nothing typed reaches it. Its input is empty, and with no terminal a tool
    // that opens one itself can't either: unzip, asked for an encrypted AAB's
    // password, says "unable to get password" at once instead of reading the
    // owner's typing. A Ctrl-C in the terminal therefore reaches only this
    // command, which passes it on through `stop`.
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], detached: true });
    /** @type {Error | undefined} */
    let error;
    const end = (/** @type {Error | undefined} */ why, /** @type {NodeJS.Signals} */ signal = "SIGTERM") => {
      error ??= why;
      child.kill(signal);
    };
    const onStop = () => end(undefined, stop?.reason);
    stop?.addEventListener("abort", onStop, { once: true });
    const timer = setTimeout(() => end(new Error(`took more than ${limits.seconds} seconds`)), limits.seconds * 1000);
    /** @type {Buffer[][]} */
    const printed = [[], []];
    let size = 0;
    for (const [at, stream] of [child.stdout, child.stderr].entries()) {
      stream.on("data", (/** @type {Buffer} */ chunk) => {
        size += chunk.length;
        if (size > limits.megabytes * 1024 * 1024) end(new Error(`printed more than ${limits.megabytes} MB`));
        else printed[at].push(chunk);
      });
    }
    // A tool that can't be started gives "error" and then "close" too.
    child.on("error", (failure) => {
      error ??= failure;
    });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      stop?.removeEventListener("abort", onStop);
      const [stdout, stderr] = printed.map((chunks) => Buffer.concat(chunks).toString("utf8"));
      settle({ status, signal, stdout, stderr, error });
    });
  });
}

class CannotCheck extends Error {}

/**
 * Runs one command, and stops the check when it doesn't succeed or the
 * check was stopped while it ran, whatever the command printed.
 * @param {Run} run
 * @param {AbortSignal | undefined} stop
 * @param {string} command
 * @param {string[]} args
 * @param {string} what
 */
async function mustRun(run, stop, command, args, what) {
  const ran = await run(command, args, stop);
  if (stop?.aborted) throw new CannotCheck(`${what} failed (stopped by ${stop.reason}).`);
  if (ran.error || ran.status !== 0) {
    const said = ran.stderr.trim() ? `: ${printable(ran.stderr.trim().split("\n").slice(0, 3).join(" / "))}` : "";
    const why = ran.error ? printable(ran.error.message) : ran.signal ? `stopped by ${ran.signal}` : `exit ${ran.status}${said}`;
    throw new CannotCheck(`${what} failed (${why}).`);
  }
  return ran.stdout;
}

/**
 * The command line: an optional `--aapt2 <path>`, then one build.
 * @param {string[]} argv
 */
export function parseArguments(argv) {
  let aapt2 = "aapt2";
  /** @type {string[]} */
  const rest = [];
  for (let at = 0; at < argv.length; at += 1) {
    if (argv[at] === "--aapt2") {
      const value = argv[at + 1];
      if (value === undefined || value.trim() === "" || value.startsWith("--")) throw new CannotCheck(`--aapt2 needs the path to aapt2. ${USAGE}`);
      aapt2 = resolve(value);
      at += 1;
    } else rest.push(argv[at]);
  }
  if (rest.length !== 1 || rest[0].startsWith("--")) throw new CannotCheck(USAGE);
  const kind = /\.apk$/i.test(rest[0]) ? "APK" : /\.aab$/i.test(rest[0]) ? "AAB" : null;
  if (kind === null) throw new CannotCheck(`The build must be an .apk or an .aab file. ${USAGE}`);
  return { aapt2, build: resolve(rest[0]), kind };
}

/**
 * Returns the exit code. `stop` is aborted with a signal's name when the
 * command is signalled.
 * @param {string[]} [argv]
 * @param {{ log?: (line: string) => void, error?: (line: string) => void, run?: Run, stop?: AbortSignal }} [options]
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2), { log = console.log, error = console.error, run = runTool, stop } = {}) {
  /** @type {string | null} */
  let folder = null;
  try {
    const { aapt2, build, kind } = parseArguments(argv);
    let isFile = false;
    try {
      isFile = statSync(build).isFile();
    } catch {}
    if (!isFile) throw new CannotCheck(`There is no file at the path given. ${USAGE}`);

    let target = build;
    /** @type {string[]} */
    let bundleProblems = [];
    if (kind === "AAB") {
      const listing = await mustRun(run, stop, "unzip", ["-Z1", build], "Listing the AAB's files");
      bundleProblems = otherManifests(listing).map((name) => `the AAB: ${shown(name)} is another module's manifest, which this check doesn't read, so the build can't pass.`);
      folder = mkdtempSync(join(tmpdir(), "android-permissions-"));
      await mustRun(run, stop, "unzip", ["-q", "-n", "-j", build, ...BUNDLE_ENTRIES, "-d", folder], `Reading ${BUNDLE_ENTRIES.join(" and ")} from the AAB`);
      target = join(folder, "proto.apk");
      await mustRun(run, stop, "zip", ["-q", "-j", "-X", target, join(folder, "AndroidManifest.xml"), join(folder, "resources.pb")], "Making the proto APK");
    }
    const permissions = await mustRun(run, stop, aapt2, ["dump", "permissions", target], "aapt2 dump permissions");
    const tree = await mustRun(run, stop, aapt2, ["dump", "xmltree", "--file", "AndroidManifest.xml", target], "aapt2 dump xmltree");

    const judged = judge(permissions, tree);
    const { pkg, declared, used } = judged;
    const problems = [...judged.problems, ...bundleProblems];
    log(`Checked ${shown(basename(build))} (${kind}) against threat 195 with aapt2.`);
    log(`Package: ${pkg === null ? "none named" : pkg}`);
    log(`Declares: ${declared.length === 0 ? "nothing" : declared.map(shown).join(", ")}`);
    log(`Asks for: ${used.length === 0 ? "nothing" : used.map(({ kind: usedAs, name }) => (usedAs === "uses-permission" ? shown(name) : `${shown(name)} (${usedAs})`)).join(", ")}`);
    if (problems.length === 0) {
      log(`Passed: only ${allowedPermission(/** @type {string} */ (pkg))}, declared with protectionLevel signature (${SIGNATURE_PRINTED}) and asked for once.`);
      return 0;
    }
    log("Failed: this build doesn't meet threat 195. Don't install or upload it until the change is reviewed and threat 195's row is changed.");
    for (const problem of problems) log(`- ${problem}`);
    return 1;
  } catch (failure) {
    if (!(failure instanceof CannotCheck)) throw failure;
    error(`Not checked: ${failure.message}`);
    return stop?.aborted ? 128 + constants.signals[/** @type {NodeJS.Signals} */ (stop.reason)] : 2;
  } finally {
    if (folder !== null) rmSync(folder, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // A signal to this command, a Ctrl-C or a `kill`, stops the tool that is
  // running: the tool has a session of its own, so the signal is passed on to
  // it. The check then ends as "Not checked", never with a verdict, and the
  // AAB's temporary folder is still removed. Listening keeps Node from ending
  // at once.
  const stopping = new AbortController();
  for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"])) {
    process.on(signal, () => stopping.abort(signal));
  }
  process.exitCode = await main(process.argv.slice(2), { stop: stopping.signal });
}
