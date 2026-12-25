// The check `pnpm db:start`, `pnpm db:stop` and `pnpm db:reset` run first,
// and the stack's test runs before they ask for its status (USE-247, USE-298,
// threat 291, decision 230): no setting in the checkout's .env files or in the
// shell may point the Supabase CLI at another stack, or at another Docker or
// Podman. It also reads those commands' flags (below).
//
//   node scripts/stack-guard.mjs    the check alone; runs nothing else
//
// Supabase CLI 3.7.0 takes a SUPABASE_* variable in place of the setting in
// supabase/config.toml, and other SUPABASE_* names move it too, such as
// SUPABASE_WORKDIR. On 10 December one given in the environment sent a reset
// to the shared local stack. The CLI is a Bun executable, and Bun loads every
// name in the .env files of the folder it runs in into it, past whatever
// environment a script passes. The CLI also reads those files, and the ones in
// supabase/, itself. So the check reads each such file and refuses:
//
// - any SUPABASE_* name, in any letter case, other than exactly the app's own
//   SUPABASE_SECRET_KEY, which CLI 3.7.0 doesn't take as a setting (its local
//   key is SUPABASE_AUTH_SECRET_KEY);
// - Docker's six own names, the CLI's own list of them: the CLI would use the
//   Docker they name, while db-start.mjs's network step, run by Node, which
//   loads no .env file, would use the shell's (threat 276);
// - Podman's two, CONTAINER_HOST and CONTAINER_CONNECTION, in any letter
//   case: CLI 3.7.0 reaches Podman through them when Docker doesn't answer,
//   and `pnpm db:reset` has no Docker step of its own to stop first.
//
// It also refuses a bunfig.toml in the checkout's folder, whose preload Bun
// runs inside the CLI, and, in the shell, any SUPABASE_* name other than
// SUPABASE_SECRET_KEY and SUPABASE_ACCESS_TOKEN, which only hosted commands
// use, and a BUN_OPTIONS. A shell's setting is refused, never dropped: dropped,
// a command meant for another stack would run on the one this checkout's
// config names, which can be the shared one. Docker's and Podman's names in
// the shell are a developer's own choice, as for any `docker` command, and
// pass.
//
// Messages name files and variables, never a value: .env.local holds the
// local secret key and the content key. A name that isn't plain is printed
// in quotes, with every character outside printable ASCII escaped (shown,
// below), so that a file's name can't change what the terminal shows
// (USE-304). `pnpm db:start` and the backup drill repeat lines from Docker
// with lineShown, below, which escapes only control characters and bidi
// marks (USE-307).
//
// A flag can choose another stack too: `--remote`, `--linked`, `--db-url` and
// `--project-ref` send `db reset` to a hosted database, `--workdir` makes the
// CLI read another folder's config and .env files, which this check never
// reads, `--stack` opens another stack, and `stop`'s `--all` and
// `--project-id` stop other checkouts' stacks. So `pnpm db:reset` and
// `pnpm db:stop` take only the flags they list, and refuse every other word:
// a list of refused flags would let through whatever flag a later CLI adds.
// Refusals name the flag, never its value or any other word, since a typed
// database URL can hold a password.
//
// Node's standard library only: CI starts the stack before `pnpm install`.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** This checkout. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Whether a file is there, through a symbolic link, as the CLI reads it. A
 * folder, or a link that leads nowhere, is nothing the CLI can read.
 * @param {string} file
 * @returns {boolean}
 */
function readable(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * A folder's names, or none when it can't be read.
 * @param {(folder: string) => string[]} list
 * @param {string} folder
 * @returns {string[]}
 */
function namesIn(list, folder) {
  try {
    return list(folder);
  } catch {
    return [];
  }
}

/**
 * The .env files, relative to the checkout, that could hand the CLI a
 * variable: every file whose name starts with `.env`, in any letter case, in
 * the checkout's folder and in `supabase/`, a symbolic link to one too, other
 * than the committed `.env.example`, which the CLI never reads. CLI 3.7.0
 * reads four of these names in each folder (`v3` in its bundle), the Bun it is
 * built with picks more by NODE_ENV or BUN_ENV, and a later CLI may read
 * others. This Mac's disk ignores letter case, so `.ENV.LOCAL` is
 * `.env.local` to the CLI. Sorted, so that a message names them in the same
 * order every time.
 * @param {string} [root] the checkout
 * @param {(folder: string) => string[]} [list] a folder's names, in any order
 * @returns {string[]}
 */
export function listEnvFiles(root = ROOT, list = (folder) => readdirSync(folder)) {
  const files = [];
  for (const folder of ["", "supabase"]) {
    for (const name of namesIn(list, path.join(root, folder))) {
      const lower = name.toLowerCase();
      if (!lower.startsWith(".env") || (folder === "" && lower === ".env.example")) continue;
      const file = folder === "" ? name : `${folder}/${name}`;
      if (readable(path.join(root, file))) files.push(file);
    }
  }
  return files.sort();
}

/**
 * The checkout folder's bunfig.toml, in any letter case: the Bun the CLI is
 * built with reads it in the folder the CLI runs in, and runs its `preload`
 * inside the CLI, before the CLI reads its settings. CLI 3.7.0 reads none in
 * `supabase/`, in a folder above or in the home folder.
 * @param {string} [root] the checkout
 * @param {(folder: string) => string[]} [list] a folder's names, in any order
 * @returns {string[]}
 */
export function listBunConfigs(root = ROOT, list = (folder) => readdirSync(folder)) {
  return namesIn(list, root).filter((name) => name.toLowerCase() === "bunfig.toml" && readable(path.join(root, name)));
}

/** The one SUPABASE_* name a checkout's file may set: the app's own, exactly. */
export const APP_SECRET = "SUPABASE_SECRET_KEY";

/** The SUPABASE_* names the shell may set, exactly: the app's key, and the hosted commands' token. */
export const SHELL_ALLOWED = Object.freeze([APP_SECRET, "SUPABASE_ACCESS_TOKEN"]);

/** Docker's own client variables, as CLI 3.7.0 lists them (docker-create-args.ts). */
export const DOCKER_NAMES = Object.freeze(["DOCKER_HOST", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH", "DOCKER_CONTEXT", "DOCKER_API_VERSION", "DOCKER_CONFIG"]);

/** Podman's, which CLI 3.7.0 reads when Docker doesn't answer (Container.resolvePodmanTarget). */
export const PODMAN_NAMES = Object.freeze(["CONTAINER_HOST", "CONTAINER_CONNECTION"]);

/**
 * What the CLI runs without, in any letter case. It needs neither key for a
 * local start or reset; NODE_ENV and BUN_ENV choose which .env files Bun
 * loads, and with NODE_ENV=example it would load the .env.example this check
 * skips; and the CLI's Node launcher would run NODE_OPTIONS's options again.
 */
export const LEFT_OUT = Object.freeze([...SHELL_ALLOWED, "NODE_ENV", "BUN_ENV", "NODE_OPTIONS"]);

/**
 * The names an .env file sets, once each, in order. A line counts when it
 * starts with a name: after any space, a byte-order mark, an `export` and a
 * quote. CLI 3.7.0 takes a no-break space or a vertical tab after `export`.
 * A line inside a quoted value that looks like one counts too, which is the
 * safe side.
 * @param {string} text
 * @returns {string[]}
 */
export function namesSet(text) {
  return [...new Set(Array.from(text.matchAll(/^[^\S\r\n]*(?:export[^\S\r\n]+)?["']?([A-Za-z_][A-Za-z0-9_]*)/gm), (match) => match[1]))];
}

/**
 * Whether a file may not set a name.
 * @param {string} name
 */
const refusedInFile = (name) => {
  const upper = name.toUpperCase();
  return (upper.startsWith("SUPABASE_") && name !== APP_SECRET) || DOCKER_NAMES.includes(upper) || PODMAN_NAMES.includes(upper);
};

/**
 * One UTF-16 unit as `\u` and its four hex digits.
 * @param {string} unit
 */
const escaped = (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`;

/**
 * Text with every character outside printable ASCII escaped as `\u` and four
 * hex digits, so that none reaches the terminal as itself.
 * @param {string} text
 */
const printable = (text) => text.replace(/[^\x20-\x7e]/g, escaped);

/**
 * Whether a name prints as it is: made of ASCII letters, digits and
 * `_ . $ : / -` alone, the set android-permissions.mjs uses (USE-210).
 * @param {string} name
 */
export const plainName = (name) => /^[\w.$:/-]+$/.test(name);

/**
 * A line another program wrote, such as one of Docker's, as a message
 * repeats it: with each control character (C0, DEL and C1) and each bidi
 * mark, such as U+202E, escaped as `\u` and four hex digits, and nothing
 * else changed. A line isn't a name, so it is never put in quotes, and its
 * spaces, punctuation and other letters print as they came (USE-307, the
 * product owner's note of 25 December 2026).
 * @param {string} line
 * @returns {string}
 */
export const lineShown = (line) => line.replace(/[\p{Cc}\p{Bidi_Control}]/gu, escaped);

/**
 * A file's or a variable's name as a message prints it: as it is when it is
 * plain, made of ASCII letters, digits and `_ . $ : / -` alone, and otherwise
 * in double quotes, with a quote or a backslash escaped by a backslash and
 * every character outside printable ASCII escaped. A file's name can hold a
 * control character, such as ESC or a newline, or a direction mark, such as
 * U+202E, and so can a variable's name in the shell. Printed as it is, such a
 * character could change what the terminal shows around the refusal
 * (USE-304). The model is android-permissions.mjs's (USE-210).
 * @param {string} name
 * @returns {string}
 */
export const shown = (name) => (plainName(name) ? name : `"${printable(name.replace(/["\\]/g, "\\$&"))}"`);

/**
 * "A", "A and B", "A, B and C".
 * @param {readonly string[]} names
 */
const andList = (names) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]);

/**
 * One line for each .env file that sets a name the CLI would take to another
 * stack, or another Docker or Podman, naming the names and never a value, and
 * for each one that can't be read.
 * @param {string[]} files relative to the checkout
 * @param {(file: string) => string | null} read the text, or null when it can't be read
 * @returns {string[]}
 */
export function fileProblems(files, read) {
  const problems = [];
  for (const file of files) {
    const text = read(file);
    if (text === null) {
      problems.push(`${shown(file)} can't be read, so this can't tell what it sets, and the Supabase CLI may read it. Make it readable, or move it out of this checkout.`);
      continue;
    }
    const names = namesSet(text).filter(refusedInFile);
    if (names.length > 0) {
      problems.push(
        `${shown(file)} sets ${andList(names.map(shown))}. The Supabase CLI takes every name in this file, so ${names.length > 1 ? "these" : "this"} could point it at another stack, or at another Docker or Podman. Remove ${names.length > 1 ? "them" : "it"} from the file.`,
      );
    }
  }
  return problems;
}

/**
 * One line for each bunfig.toml in the checkout's folder.
 * @param {string[]} configs
 * @returns {string[]}
 */
export function bunConfigProblems(configs) {
  return configs.map(
    (file) => `${shown(file)} is in this checkout's folder: the Bun the Supabase CLI is built with reads it, and its preload could set variables inside the CLI. Move it out of this checkout.`,
  );
}

/**
 * The shell's settings that would send the CLI elsewhere, by name only.
 * @param {{ [name: string]: string | undefined }} env
 * @returns {string[]}
 */
export function shellProblems(env) {
  const set = Object.keys(env)
    .filter((name) => typeof env[name] === "string")
    .sort();
  const problems = [];
  const supabase = set.filter((name) => /^supabase_/i.test(name) && !SHELL_ALLOWED.includes(name));
  if (supabase.length > 0) {
    const it = supabase.length > 1 ? "them" : "it";
    problems.push(
      `Your shell sets ${andList(supabase.map(shown))}. Unset ${it}, then run this again. The Supabase CLI would take ${it} in place of supabase/config.toml's settings, and this never drops ${it} and carries on: a command meant for another stack would then run on the one this checkout names.`,
    );
  }
  if (env.BUN_OPTIONS !== undefined && env.BUN_OPTIONS !== "") {
    problems.push("Your shell sets BUN_OPTIONS. Unset it, then run this again: the Bun the Supabase CLI is built with would take its options, such as another .env file or a preload.");
  }
  return problems;
}

/**
 * The CLI's environment: the shell's, without LEFT_OUT's names in any letter
 * case, and the names left out, sorted.
 * @param {{ [name: string]: string | undefined }} env
 * @returns {{ env: Record<string, string>, removed: string[] }}
 */
export function cliEnvironment(env) {
  /** @type {Record<string, string>} */
  const kept = {};
  const removed = [];
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (LEFT_OUT.includes(name.toUpperCase())) removed.push(name);
    else kept[name] = value;
  }
  return { env: kept, removed: removed.sort() };
}

/**
 * A file of a checkout, or null when it can't be read.
 * @param {string} root
 * @returns {(file: string) => string | null}
 */
const reader = (root) => (file) => {
  try {
    return readFileSync(path.join(root, file), "utf8");
  } catch {
    return null;
  }
};

/**
 * The whole check, for a checkout and a shell: why the CLI must not run, one
 * line each, and the environment it runs with when it may.
 * @param {string} [root] the checkout
 * @param {{ [name: string]: string | undefined }} [env] the shell's
 * @param {{ read?: (file: string) => string | null }} [options]
 * @returns {{ problems: string[], env: Record<string, string>, removed: string[] }}
 */
export function checkStack(root = ROOT, env = process.env, { read = reader(root) } = {}) {
  const problems = [...fileProblems(listEnvFiles(root), read), ...bunConfigProblems(listBunConfigs(root)), ...shellProblems(env)];
  return { problems, ...cliEnvironment(env) };
}

/** The first line of a refusal. */
export const REFUSED = "A setting could point the Supabase CLI at another stack, or at another Docker or Podman (README, \"Running locally\"):";

/** The last line of a command's refusal. */
export const NOTHING_RUN = "Nothing was run.";

/**
 * How a refusal names a word of a command's arguments: a flag by its name,
 * before any `=` (`--remote` for `--remote=<url>`, `-o` for `-ojson`), and
 * `--` as itself. Any other word gets null and is never shown: it can be a
 * value, such as a database URL with its password.
 * @param {string} word
 * @returns {string | null}
 */
export function flagName(word) {
  if (word === "--") return word;
  return /^--[A-Za-z][A-Za-z0-9-]*(?==|$)/.exec(word)?.[0] ?? /^-[A-Za-z]/.exec(word)?.[0] ?? null;
}

/**
 * The words of a command's arguments that it doesn't take: each flag outside
 * `takes`, and each flag of `takes` given in a form it doesn't take, named
 * once each and sorted, and whether any other word was given. A flag that
 * takes a value has it as `=value` or as the next word, unless that word
 * starts with `-`: it is then checked as a flag of its own. Supabase CLI
 * 3.7.0's parser matches a flag's name exactly, letter case included, and
 * never by a prefix, so neither does this. Short flags written together,
 * such as `-hx`, are named by the first one and JOINED, as `-h` and an
 * ellipsis: the rest can be other flags or a value, and is never shown.
 * @param {readonly string[]} argv
 * @param {Readonly<Record<string, boolean>>} takes each flag taken, and whether it takes a value
 * @returns {{ flags: string[], words: boolean }}
 */
export function untakenWords(argv, takes) {
  const flags = new Set();
  let words = false;
  for (let index = 0; index < argv.length; index++) {
    const word = argv[index];
    const equals = word.indexOf("=");
    const name = equals === -1 ? word : word.slice(0, equals);
    if (Object.hasOwn(takes, name)) {
      if (takes[name]) {
        if (equals === -1 && index + 1 < argv.length && !argv[index + 1].startsWith("-")) index++;
        continue;
      }
      if (equals === -1) continue;
      flags.add(`${name} with a value`);
      continue;
    }
    if (/^-[A-Za-z][^=]/.test(word)) {
      flags.add(`${word.slice(0, 2)}${JOINED}`);
      continue;
    }
    const shown = flagName(word);
    if (shown === null) words = true;
    else flags.add(shown);
  }
  return { flags: [...flags].sort(), words };
}

/** What follows a short flag's letter when more was written after it, as in a refusal of `-hx`: an ellipsis. */
export const JOINED = "\u2026";

/**
 * "A", "A or B", "A, B or C".
 * @param {readonly string[]} names
 */
export const orList = (/** @type {string[]} */ names) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0]);

/**
 * The line refusing a command's arguments, or null when it takes them all.
 * @param {string} only what the command does, such as "`pnpm db:reset` resets only this checkout's local stack"
 * @param {{ flags: string[], words: boolean }} untaken
 * @param {readonly string[]} taken the flags it takes, as the line lists them
 * @returns {string | null}
 */
export function flagLine(only, { flags, words }, taken) {
  if (flags.length === 0 && !words) return null;
  const not =
    flags.length === 0
      ? "words other than its flags, which aren't shown here"
      : `${orList(flags)}${words ? ", or other words, which aren't shown here" : ""}`;
  // An ellipsis ends its sentence with no full stop after it.
  const stop = not.endsWith(JOINED) ? "" : ".";
  const joined = flags.some((flag) => flag.endsWith(JOINED)) ? " It doesn't take short flags written together; each flag goes on its own." : "";
  return `${only}, so it doesn't take ${not}${stop}${joined} It takes ${andList(taken)}.`;
}

/**
 * A command's refusal: the settings' lines first, under REFUSED, then the
 * line refusing its arguments, then the last line. Null when nothing is
 * refused.
 * @param {string[]} problems checkStack's
 * @param {string | null} [flags] flagLine's
 * @param {string} [last]
 * @returns {string | null}
 */
export function refusal(problems, flags = null, last = NOTHING_RUN) {
  if (problems.length === 0 && flags === null) return null;
  const settings = problems.length === 0 ? [] : [REFUSED, ...problems.map((problem) => `  ${problem}`)];
  return [...settings, ...(flags === null ? [] : [flags]), last].join("\n");
}

/** The line naming what the CLI runs without. */
export const leftOutLine = (/** @type {string[]} */ removed) => `Left out of the Supabase CLI's environment, which doesn't need them: ${removed.join(", ")}.`;

/**
 * @param {{ root?: string, env?: { [name: string]: string | undefined }, log?: (line: string) => void, error?: (line: string) => void }} [options]
 * @returns {number}
 */
export function main({ root = process.cwd(), env = process.env, log = console.log, error = console.error } = {}) {
  const { problems } = checkStack(root, env);
  if (problems.length === 0) {
    log("No setting in this checkout or shell would point the Supabase CLI at another stack.");
    return 0;
  }
  error([REFUSED, ...problems.map((problem) => `  ${problem}`)].join("\n"));
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
