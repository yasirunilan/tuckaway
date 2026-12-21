// `pnpm drill:check` (USE-233): before the restore drill with the real backup
// starts a local stack, checks that the stack is this checkout's own and that
// no other local stack is running (README, health check 42).
//
//   pnpm drill:check && pnpm db:start && pnpm db:reset
//
// Every checkout's supabase/config.toml names the same local stack: the
// project id `tuckaway`, with the API on 54321 and the database on 54322. On
// a computer where coding agents work, that is the stack they share. From a
// fresh checkout, `pnpm db:start` would join it, `pnpm db:reset` would wipe
// it, and the restore would put every account where the agents' tests reach
// it. The CLI names a stack's containers, volumes and network after the
// project id alone, so the id must differ, and every port too, since the
// agents' tools and Studio open the shared stack's ports.
//
// The restore tool makes the same check of the file for a target on this
// computer, and also needs --db and --api at the file's own ports
// (`localTargetProblem`, used by scripts/backup-restore.mjs).
//
// Exit code 0: the stack is the checkout's own, and no other is running.
// Exit code 1: it isn't, another is running, or Docker didn't answer.
//
// Node's standard library only.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The project id every checkout's supabase/config.toml names. */
export const SHARED_PROJECT_ID = "tuckaway";

/** The ports every checkout's supabase/config.toml uses, and the block they sit in. */
export const SHARED_PORTS = Object.freeze([8083, 54320, 54321, 54322, 54323, 54324, 54325, 54326, 54327, 54328, 54329]);

/** The label Supabase CLI puts on each container of a local stack, naming its project. */
export const PROJECT_LABEL = "com.supabase.cli.project";

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string, error?: Error }} Ran
 * @typedef {(command: string, args: string[]) => Ran} Run
 * @typedef {{ table: string, key: string, value: string }} PortSetting
 */

/** @type {Run} */
export function runCommand(command, args) {
  const ran = spawnSync(command, args, { encoding: "utf8", timeout: 60_000 });
  return { status: ran.status, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "", error: ran.error };
}

/**
 * A project id as Supabase CLI 3.7.0 uses it in its container, volume and
 * network names (`M_` in its bundle): each run of other characters becomes
 * `_`, leading `_`, `.` and `-` go, and it is cut at 40 characters.
 * @param {string} id
 * @returns {string}
 */
export function sanitizeProjectId(id) {
  return id.replaceAll(/[^a-zA-Z0-9_.-]+/g, "_").replace(/^[_.-]+/, "").slice(0, 40);
}

/**
 * The project id at the top of a supabase/config.toml, before its first
 * table, as the CLI uses it. Null when there is none.
 * @param {string} config
 * @returns {string | null}
 */
export function projectIdIn(config) {
  const top = config.split(/^[ \t]*\[/m)[0];
  const match = /^[ \t]*project_id[ \t]*=[ \t]*(?:"([^"\n]*)"|'([^'\n]*)')/m.exec(top);
  const id = match ? sanitizeProjectId(match[1] ?? match[2]) : "";
  return id === "" ? null : id;
}

/**
 * Every setting whose key ends in `port`, with its table, as written.
 * @param {string} config
 * @returns {PortSetting[]}
 */
export function portSettings(config) {
  const settings = [];
  let table = "";
  for (const line of config.split("\n")) {
    const header = /^[ \t]*\[([^\]]*)\][ \t]*(?:#.*)?$/.exec(line);
    if (header) {
      table = header[1].trim();
      continue;
    }
    const setting = /^[ \t]*([A-Za-z0-9_]*port)[ \t]*=[ \t]*(.*?)[ \t]*(?:#.*)?$/.exec(line);
    if (setting) settings.push({ table, key: setting[1], value: setting[2] });
  }
  return settings;
}

/**
 * The `port` of one table, such as `db`, when it is written as a plain
 * number. Null otherwise: with none, the CLI uses the shared stack's.
 * @param {string} config
 * @param {string} table
 * @returns {number | null}
 */
export function tablePort(config, table) {
  const setting = portSettings(config).find((each) => each.table === table && each.key === "port");
  return setting && /^[0-9]{1,5}$/.test(setting.value) ? Number(setting.value) : null;
}

/**
 * Why a supabase/config.toml doesn't name a stack of its own: one line per
 * reason, none when it does.
 * @param {string} config
 * @returns {string[]}
 */
export function ownStackProblems(config) {
  const problems = [];
  const id = projectIdIn(config);
  if (id === null) problems.push("supabase/config.toml names no project_id, so the CLI would choose one.");
  else if (id === SHARED_PROJECT_ID) problems.push(`supabase/config.toml still has the project_id every checkout has, "${SHARED_PROJECT_ID}".`);
  for (const table of ["api", "db"]) {
    if (tablePort(config, table) === null) problems.push(`supabase/config.toml has no port written as a number in [${table}], so the CLI would use the shared stack's.`);
  }
  for (const { table, key, value } of portSettings(config)) {
    if (/^[0-9]{1,5}$/.test(value) && SHARED_PORTS.includes(Number(value))) {
      problems.push(`supabase/config.toml still has ${key} = ${value}${table ? ` in [${table}]` : ""}, a port every checkout uses.`);
    }
  }
  return problems;
}

/**
 * The project ids of the local stacks running on this computer, from the
 * label on their containers. Null when Docker didn't answer.
 * @param {Run} run
 * @returns {string[] | null}
 */
export function runningStacks(run) {
  const ran = run("docker", ["ps", "--filter", `label=${PROJECT_LABEL}`, "--format", `{{.Label "${PROJECT_LABEL}"}}`]);
  if (ran.error || ran.status !== 0) return null;
  return [...new Set(ran.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== ""))].sort();
}

/**
 * This checkout's supabase/config.toml, or null when it has none.
 * @param {string} root
 * @returns {string | null}
 */
export function configAt(root) {
  try {
    return readFileSync(path.join(root, "supabase", "config.toml"), "utf8");
  } catch {
    return null;
  }
}

const DEFAULT_PORT = { "postgres:": 5432, "postgresql:": 5432, "http:": 80, "https:": 443 };

/** The port of an address on this computer, or null for any other address. */
function localPort(address, local) {
  let url;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (!local.has(url.hostname)) return null;
  return url.port === "" ? (DEFAULT_PORT[url.protocol] ?? 0) : Number(url.port);
}

/**
 * Why a restore's target on this computer isn't this checkout's own stack, or
 * null. `local` holds the host names the restore tool reaches without TLS;
 * any other address must pass TLS with its certificate checked, which no
 * local stack can, so it isn't checked here.
 * @param {{ db: string, api: string, local: Set<string>, config: () => string | null }} target
 * @returns {string | null}
 */
export function localTargetProblem({ db, api, local, config }) {
  const ports = { db: localPort(db, local), api: localPort(api, local) };
  if (ports.db === null && ports.api === null) return null;
  const text = config();
  if (text === null) return "--db or --api is on this computer, and this checkout has no supabase/config.toml to say which local stack is its own.";
  const problems = ownStackProblems(text);
  if (problems.length > 0) return `--db or --api is on this computer, and this checkout's local stack isn't one of its own: ${problems.join(" ")}`;
  const own = { db: tablePort(text, "db"), api: tablePort(text, "api") };
  if (ports.db !== own.db || ports.api !== own.api) {
    return `--db and --api must both be this checkout's own local stack, at the ports its supabase/config.toml names: the database on ${own.db} and the API on ${own.api}.`;
  }
  return null;
}

/**
 * @param {string[]} argv
 * @param {{ root?: string, run?: Run, log?: (line: string) => void, error?: (line: string) => void }} [options]
 * @returns {number}
 */
export function main(argv = process.argv.slice(2), { root = path.join(import.meta.dirname, ".."), run = runCommand, log = console.log, error = console.error } = {}) {
  if (argv.length > 0) {
    error("Usage: pnpm drill:check (it takes no arguments)");
    return 1;
  }
  const config = configAt(root);
  if (config === null) {
    error("There is no supabase/config.toml here: run this in the drill's checkout. The drill stops here: nothing was started or wiped.");
    return 1;
  }
  const id = projectIdIn(config);
  const problems = ownStackProblems(config);
  const stacks = runningStacks(run);
  if (stacks === null) {
    problems.push("Docker didn't answer, so this couldn't check that no other local stack is running.");
  } else {
    // The checkout's own stack may still run from a drill that stopped halfway; the shared one never counts as its own.
    const own = id === SHARED_PROJECT_ID ? null : id;
    const others = stacks.filter((each) => each !== own);
    if (others.length > 0) problems.push(`Other local stacks are running: ${others.join(", ")}. The drill runs only when none is.`);
  }
  if (problems.length > 0) {
    error(
      [
        "This checkout's local stack isn't one of its own, or isn't alone (README, health check 42):",
        ...problems.map((problem) => `  ${problem}`),
        "The drill stops here: nothing was started or wiped.",
      ].join("\n"),
    );
    return 1;
  }
  log(`This checkout's local stack is its own: project_id ${id}, the API on ${tablePort(config, "api")} and the database on ${tablePort(config, "db")}. No other local stack is running.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
