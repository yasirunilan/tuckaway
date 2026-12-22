// `pnpm backup:drill <check|start|reset|stop>` (USE-233, threat 286): the
// local stack of README health check 42, the restore drill with the real
// backup, and the check the restore tool makes of a target on this computer.
//
// Every checkout's supabase/config.toml names the same local stack: project
// id `tuckaway`, with the API on 54321 and the database on 54322. On a
// computer where coding agents work, that is the stack they share. From a
// checkout that still names it, `supabase start` joins it, `supabase db
// reset` wipes it, the restore puts every account where the agents' tests
// reach it, and `supabase stop --no-backup` deletes it. The CLI names a
// stack's containers and volumes after the project id, so the drill's stack
// needs an id of its own, and ports of its own, so that nothing aimed at the
// shared stack reaches it.
//
// Each subcommand first checks this checkout's file, and stops, running
// nothing, while it names the shared stack's id, as the CLI and Docker take
// it, or one of its two ports. Then it runs the repository's own CLI from
// this checkout, with the subcommand's own arguments only, and with no
// SUPABASE_* variable, NODE_ENV, BUN_ENV, BUN_OPTIONS or NODE_OPTIONS
// (LOADERS). CLI 3.7.0 takes each setting of the file from a SUPABASE_*
// variable too (SUPABASE_DB_PORT, SUPABASE_PROJECT_ID), SUPABASE_WORKDIR
// points it at another file, and SUPABASE_STACK at another stack: a port
// given that way took a reset to the shared stack on 10 December. The CLI
// also reads those variables from .env files, which this Mac's disk opens in
// any letter case, the Bun it is built with picks more of them by NODE_ENV or
// BUN_ENV, and that Bun runs the preload of a bunfig.toml in the folder it
// runs in. So a subcommand also stops while any .env file in the checkout's
// folder or in supabase/, other than the committed .env.example, sets one, or
// while the checkout's folder holds a bunfig.toml.
//
//   check  the checks alone; prints the drill's project id and ports
//   start  refuses while anything of an earlier drill is left, then starts
//          the stack as `pnpm db:start` does (scripts/db-start.mjs, USE-219),
//          on a Docker network of its own that publishes its ports on
//          127.0.0.1, with the same environment as the CLI
//   reset  empties the drill's database and applies the migrations
//   stop   deletes the drill's stack, its data and its network, then shows
//          that nothing of it is left
//
// Docker is asked only about the drill's own project id, by the CLI's label
// and by the names the CLI gives. Other running stacks get a warning, not a
// refusal: what keeps the real accounts from an agent is that no agent works
// during the drill, which no code can check.
//
// Node's standard library only.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { sanitizeProjectId } from "./db-ports.mjs";

/** The project id every checkout's supabase/config.toml names. */
export const SHARED_PROJECT_ID = "tuckaway";

/** The shared stack's API and database ports, which every checkout's file names. */
export const SHARED_API_PORT = 54321;
export const SHARED_DB_PORT = 54322;

/** The label Supabase CLI puts on a local stack's containers, volumes and network. */
export const PROJECT_LABEL = "com.supabase.cli.project";

/** This checkout. */
export const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The repository's own CLI (USE-146), never one installed some other way. */
export const CLI = path.join(ROOT, "node_modules", ".bin", "supabase");

/**
 * `pnpm db:start`'s script (USE-219). It runs the CLI above when it is
 * installed, and otherwise any `supabase` on PATH, for CI, so `start` checks
 * first that it is.
 */
export const DB_START = path.join(ROOT, "scripts", "db-start.mjs");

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

const STOPS = "The drill stops here: nothing was run.";
const NOT_INSTALLED = "The repository's Supabase CLI isn't installed in this checkout: run `pnpm install` first.";
const USAGE = "Usage: pnpm backup:drill <check|start|reset|stop> (README, health check 42)";

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string, error?: Error & { code?: string } }} Ran
 * @typedef {{ [name: string]: string | undefined }} Env
 * @typedef {{ cwd?: string, env?: Record<string, string>, stdio?: "inherit" | "pipe", timeout?: number }} RunOptions
 * @typedef {(command: string, args: string[], options?: RunOptions) => Ran} Run
 * @typedef {{ containers: string[], volumes: string[], networks: string[], others: string[] }} Holds
 */

/** @type {Run} */
export function runCommand(command, args, options = {}) {
  const ran = spawnSync(command, args, { encoding: "utf8", timeout: 60_000, ...options });
  return { status: ran.status, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "", error: ran.error };
}

/**
 * This checkout's supabase/config.toml, or null when it has none.
 * @returns {string | null}
 */
export function readStackConfig() {
  try {
    return readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8");
  } catch {
    return null;
  }
}

/**
 * A file of this checkout, or null when it has none.
 * @param {string} file relative to the checkout
 * @param {string} [root] the checkout
 * @returns {string | null}
 */
export function readCheckoutFile(file, root = ROOT) {
  try {
    return readFileSync(path.join(root, file), "utf8");
  } catch {
    return null;
  }
}

/**
 * The project_id at the top of a supabase/config.toml, before its first
 * table, as written between its quotes. Null when there is none.
 * @param {string} config
 * @returns {string | null}
 */
export function writtenProjectId(config) {
  const top = config.split(/^[ \t]*\[/m)[0];
  const match = /^[ \t]*project_id[ \t]*=[ \t]*(?:"([^"\n]*)"|'([^'\n]*)')/m.exec(top);
  return match ? (match[1] ?? match[2]) : null;
}

/**
 * The `port` of one table, such as `db`, when it is written as a plain
 * number. Null otherwise: with none, the CLI uses the shared stack's, and a
 * string can be an `env(…)` the CLI fills in.
 * @param {string} config
 * @param {string} table
 * @returns {number | null}
 */
export function tablePort(config, table) {
  let current = "";
  for (const line of config.split("\n")) {
    const header = /^[ \t]*\[([^\]]*)\][ \t]*(?:#.*)?$/.exec(line);
    if (header) {
      current = header[1].trim();
      continue;
    }
    const setting = current === table ? /^[ \t]*port[ \t]*=[ \t]*(.*?)[ \t]*(?:#.*)?$/.exec(line) : null;
    if (setting) return /^[0-9]{1,5}$/.test(setting[1]) ? Number(setting[1]) : null;
  }
  return null;
}

/**
 * This checkout's local stack as its supabase/config.toml names it, and why
 * it isn't one of its own: one line per reason, none when it is. The id is
 * the CLI's (`sanitizeProjectId`).
 * @param {string} config
 * @returns {{ id: string | null, api: number | null, db: number | null, problems: string[] }}
 */
export function stackCheck(config) {
  const problems = [];
  const written = writtenProjectId(config);
  const id = written === null ? null : sanitizeProjectId(written) || null;
  if (written === null || id === null) {
    problems.push("supabase/config.toml names no project_id, so the CLI would choose one.");
  } else if (/\\|env\(/i.test(written)) {
    // The CLI decodes TOML's escapes, such as `\u0074` for `t`, and fills in an
    // `env(…)`, so what is written there isn't the id it uses.
    problems.push("supabase/config.toml writes its project_id with an escape or an env(…), so this can't tell which stack it names.");
  } else if (id.toLowerCase() === SHARED_PROJECT_ID) {
    problems.push(
      written === SHARED_PROJECT_ID
        ? `supabase/config.toml still has the project_id every checkout has, "${SHARED_PROJECT_ID}".`
        : `supabase/config.toml has project_id ${JSON.stringify(written)}, the same stack as "${SHARED_PROJECT_ID}", the project_id every checkout has.`,
    );
  }
  const api = tablePort(config, "api");
  const db = tablePort(config, "db");
  for (const [table, port] of /** @type {const} */ ([["api", api], ["db", db]])) {
    if (port === null) problems.push(`supabase/config.toml has no port written as a number in [${table}], so this can't tell it from the shared stack's.`);
    else if (port === SHARED_API_PORT || port === SHARED_DB_PORT) {
      problems.push(`supabase/config.toml still has port = ${port} in [${table}], a port of the shared stack (the API on ${SHARED_API_PORT}, the database on ${SHARED_DB_PORT}).`);
    }
  }
  return { id, api, db, problems };
}

/**
 * The .env files that set a SUPABASE_* variable, which the CLI would take in
 * place of the file's setting: one line per file, naming the variables and
 * never their values. Before the name, and after `export`, any space that
 * doesn't end a line counts: CLI 3.7.0 takes a no-break space or a vertical
 * tab after `export`, and a byte-order mark can come first in a file.
 * @param {string[]} files relative to the checkout
 * @param {(file: string) => string | null} read
 * @returns {string[]}
 */
export function envFileProblems(files, read) {
  const problems = [];
  for (const file of files) {
    const content = read(file);
    if (content === null) continue;
    const names = [...new Set(Array.from(content.matchAll(/^[^\S\r\n]*(?:export[^\S\r\n]+)?["']?(supabase_[A-Za-z0-9_]*)/gim), (match) => match[1]))];
    if (names.length > 0) problems.push(`${file} sets ${names.join(", ")}, which the CLI would take in place of supabase/config.toml's settings.`);
  }
  return problems;
}

/**
 * The variables, besides SUPABASE_*, by which the CLI would load settings from
 * elsewhere than this checkout's file: NODE_ENV and BUN_ENV make the Bun it is
 * built with pick more .env files; BUN_OPTIONS gives that Bun options, such as
 * --env-file or --preload; and NODE_OPTIONS gives the CLI's Node launcher, and
 * db-start.mjs, options such as --require or --import, which run code that
 * can set a SUPABASE_* variable before the CLI starts.
 */
const LOADERS = new Set(["NODE_ENV", "BUN_ENV", "BUN_OPTIONS", "NODE_OPTIONS"]);

/**
 * The CLI's environment: `env` without any SUPABASE_* variable or any of
 * LOADERS, in any letter case, and the names left out.
 * @param {Env} env
 * @returns {{ env: Record<string, string>, removed: string[] }}
 */
export function cliEnvironment(env) {
  /** @type {Record<string, string>} */
  const kept = {};
  const removed = [];
  for (const [name, value] of Object.entries(env)) {
    if (/^supabase_/i.test(name) || LOADERS.has(name.toUpperCase())) removed.push(name);
    else if (value !== undefined) kept[name] = value;
  }
  return { env: kept, removed: removed.sort() };
}

/**
 * What Docker holds of one project id: each container, volume and network
 * with the CLI's label for it, or with a name the CLI gives it,
 * `supabase_<what>_<id>`. Also the project ids of the other stacks running.
 * Null when Docker didn't answer.
 * @param {string} id
 * @param {Run} run
 * @returns {Holds | null}
 */
export function dockerHolds(id, run) {
  const label = `{{.Label "${PROJECT_LABEL}"}}`;
  const lists = [
    run("docker", ["ps", "--all", "--format", `{{.Names}}\t${label}\t{{.State}}`]),
    run("docker", ["volume", "ls", "--format", `{{.Name}}\t${label}`]),
    run("docker", ["network", "ls", "--format", `{{.Name}}\t${label}`]),
  ];
  if (lists.some((ran) => ran.error || ran.status !== 0)) return null;
  const [containers, volumes, networks] = lists.map((ran) =>
    ran.stdout
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => line.split("\t")),
  );
  const ours = (rows) => rows.filter(([name, project]) => project === id || (name.startsWith("supabase_") && name.endsWith(`_${id}`))).map(([name]) => name);
  const others = containers.filter(([, project, state]) => state === "running" && project && project !== id).map(([, project]) => project);
  return { containers: ours(containers), volumes: ours(volumes), networks: ours(networks), others: [...new Set(others)].sort() };
}

/**
 * "2 containers and 1 volume", for what Docker holds.
 * @param {Partial<Holds>} holds
 */
function counted({ containers = [], volumes = [], networks = [] }) {
  const parts = [
    [containers.length, "container"],
    [volumes.length, "volume"],
    [networks.length, "network"],
  ]
    .filter(([count]) => count > 0)
    .map(([count, what]) => `${count} ${what}${count === 1 ? "" : "s"}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
}

/**
 * How to see what Docker holds of the drill's stack.
 * @param {string} id
 * @param {boolean} [network]
 */
const seeIt = (id, network = false) =>
  network
    ? `\`docker ps -a --filter label=${PROJECT_LABEL}=${id}\`, \`docker volume ls --filter label=${PROJECT_LABEL}=${id}\` and \`docker network ls --filter name=supabase_network_${id}\` list them.`
    : `\`docker ps -a --filter label=${PROJECT_LABEL}=${id}\` and \`docker volume ls --filter label=${PROJECT_LABEL}=${id}\` list them.`;

const DEFAULT_PORT = { "postgres:": 5432, "postgresql:": 5432, "http:": 80, "https:": 443 };

/**
 * An address's host and port, or null when it isn't one.
 * @param {string} value
 */
function addressOf(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return { host: url.hostname, port: url.port === "" ? (DEFAULT_PORT[url.protocol] ?? null) : Number(url.port) };
}

/**
 * Why the restore tool must not load into --db and --api, or null.
 *
 * The shared stack's two ports are refused on any host, so that an address
 * on this computer written another way can't reach it. `local` holds the
 * host names the restore tool reaches without TLS: a target there must be
 * this checkout's own stack, with both --db and --api there, at the ports of
 * a supabase/config.toml that passes `stackCheck`. `config` reads that file,
 * only then. Any other target must pass TLS with its certificate checked,
 * which no local stack can. An address that isn't one passes here: the tool
 * refuses it before it connects.
 * @param {{ db?: string, api?: string, local: Set<string>, config: () => string | null }} target
 * @returns {string | null}
 */
export function localTargetProblem({ db, api, local, config }) {
  const given = /** @type {const} */ ([
    ["--db", db],
    ["--api", api],
  ]).filter(([, value]) => value !== undefined);
  const targets = given.map(([flag, value]) => /** @type {const} */ ([flag, addressOf(value)]));
  for (const [flag, target] of targets) {
    if (target && (target.port === SHARED_API_PORT || target.port === SHARED_DB_PORT)) {
      return `${flag} is at port ${target.port}, a port of the shared local stack, which a restore never loads into, whatever the host.`;
    }
  }
  if (targets.some(([, target]) => target === null)) return null;
  const here = targets.filter(([, target]) => target && local.has(target.host)).map(([flag]) => flag);
  if (here.length === 0) return null;
  if (here.length < 2) {
    return `${here[0]} is on this computer and ${here[0] === "--db" ? "--api" : "--db"} isn't. A restore goes either to this checkout's own local stack, with both on this computer, or to a hosted project, with neither.`;
  }
  const text = config();
  if (text === null) return "--db and --api are on this computer, and this checkout has no supabase/config.toml to say which local stack is its own.";
  const own = stackCheck(text);
  if (own.problems.length > 0) return `--db and --api are on this computer, and this checkout's local stack isn't one of its own: ${own.problems.join(" ")}`;
  const ports = Object.fromEntries(targets.map(([flag, target]) => [flag, target?.port]));
  if (ports["--db"] !== own.db || ports["--api"] !== own.api) {
    return `--db and --api must be this checkout's own local stack, at the ports its supabase/config.toml names: the database on ${own.db} and the API on ${own.api}.`;
  }
  return null;
}

/**
 * Runs the repository's CLI, or `pnpm db:start`'s script, which runs it, from
 * this checkout with `args` only, in the environment cliEnvironment leaves,
 * its output shown as it comes. Returns null when it succeeded, or why not.
 * @param {"cli" | "db:start"} what
 * @param {string[]} args
 * @param {{ env: Env, run: Run, log: (line: string) => void }} options
 * @returns {string | null}
 */
function runClean(what, args, { env, run, log }) {
  const { env: cliEnv, removed } = cliEnvironment(env);
  if (removed.length > 0) log(`Left out of the CLI's environment: ${removed.join(", ")}.`);
  const [command, all, name] = what === "cli" ? [CLI, args, `supabase ${args.join(" ")}`] : [process.execPath, [DB_START, ...args], "pnpm db:start"];
  const ran = run(command, all, { cwd: ROOT, env: cliEnv, stdio: "inherit", timeout: undefined });
  if (ran.error?.code === "ENOENT") return NOT_INSTALLED;
  if (ran.error || ran.status !== 0) return `\`${name}\` failed.`;
  return null;
}

/**
 * @param {string[]} [argv]
 * @param {{ config?: () => string | null, envFiles?: () => string[], envFile?: (file: string) => string | null, bunConfigs?: () => string[], env?: Env, run?: Run, exists?: (file: string) => boolean, log?: (line: string) => void, error?: (line: string) => void }} [options]
 * @returns {number}
 */
export function main(
  argv = process.argv.slice(2),
  {
    config = readStackConfig,
    envFiles = listEnvFiles,
    envFile = readCheckoutFile,
    bunConfigs = listBunConfigs,
    env = process.env,
    run = runCommand,
    exists = existsSync,
    log = console.log,
    error = console.error,
  } = {},
) {
  const [step, ...extra] = argv;
  if (!["check", "start", "reset", "stop"].includes(step) || extra.length > 0) {
    error(USAGE);
    return 1;
  }
  const text = config();
  if (text === null) {
    error(`This checkout has no supabase/config.toml. ${STOPS}`);
    return 1;
  }
  const stack = stackCheck(text);
  const problems = [
    ...stack.problems,
    ...envFileProblems(envFiles(), envFile),
    ...bunConfigs().map((file) => `${file} is in this checkout's folder: the Bun the CLI is built with reads it, and its preload could set SUPABASE_* variables inside the CLI.`),
  ];
  if (problems.length > 0) {
    error(["This checkout's local stack isn't one of its own (README, health check 42):", ...problems.map((problem) => `  ${problem}`), STOPS].join("\n"));
    return 1;
  }
  const { id } = stack;
  const warnOthers = (others) => {
    if (others.length === 0) log("No other local stack is running.");
    else {
      error(
        `Warning: other local stacks are running: ${others.join(", ")}. Health check 42 runs the drill only while no coding agent works on this computer: whatever runs here can reach the drill's stack until \`pnpm backup:drill stop\`.`,
      );
    }
  };

  if (step === "check" || step === "start") {
    if (step === "check") log(`The drill's stack: project_id ${id}, the API on ${stack.api} and the database on ${stack.db}.`);
    const holds = dockerHolds(id, run);
    if (holds === null) {
      error(`Docker didn't answer, so this can't check that nothing of an earlier drill is left. Start Docker, then run this again. ${STOPS}`);
      return 1;
    }
    if (holds.containers.length > 0 || holds.volumes.length > 0) {
      error(
        `Docker still holds ${counted({ containers: holds.containers, volumes: holds.volumes })} with project_id ${id}, left by an earlier drill, which may hold real accounts, or by another stack with that id. Run \`pnpm backup:drill stop\` first. ${seeIt(id)} ${STOPS}`,
      );
      return 1;
    }
    warnOthers(holds.others);
    if (step === "check") return 0;
    if (!exists(CLI)) {
      error(`${NOT_INSTALLED} ${STOPS}`);
      return 1;
    }
    const failed = runClean("db:start", [], { env, run, log });
    if (failed) {
      error(`${failed} Run \`pnpm backup:drill stop\` before anything else.`);
      return 1;
    }
    return 0;
  }

  if (step === "reset") {
    const failed = runClean("cli", ["db", "reset"], { env, run, log });
    if (failed) {
      error(failed);
      return 1;
    }
    return 0;
  }

  // stop: by the checked id, whatever the CLI would read, then the network,
  // which a stop leaves when it isn't the CLI's own (USE-219's).
  const failed = runClean("cli", ["stop", "--no-backup", "--project-id", id], { env, run, log });
  if (failed) error(failed);
  // "No such network" counts as removed: the check below says what is left.
  run("docker", ["network", "rm", `supabase_network_${id}`]);
  const after = dockerHolds(id, run);
  if (after === null) {
    error("Docker didn't answer, so this can't show that nothing of the drill's stack is left. Run `pnpm backup:drill stop` again.");
    return 1;
  }
  const left = after.containers.length + after.volumes.length + after.networks.length;
  if (left > 0) {
    error(
      `Docker still holds ${counted(after)} with project_id ${id}${after.containers.length + after.volumes.length > 0 ? ", which may hold real accounts" : ""}. Run \`pnpm backup:drill stop\` again, and if they stay, remove them with Docker. ${seeIt(id, true)}`,
    );
    return 1;
  }
  log(`Nothing of the drill's stack is left: no container, volume or network with project_id ${id}.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
