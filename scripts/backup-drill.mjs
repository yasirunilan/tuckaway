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
// Each subcommand first checks this checkout, and stops, running nothing:
// while its file names the shared stack's id, as the CLI and Docker take it,
// or one of its two ports; while it holds an .env file, in its folder or in
// supabase/, other than the committed .env.example, whatever the file sets;
// and while its folder holds a bunfig.toml. The Bun the CLI is built with
// loads every variable in such an .env file into the CLI, and runs a
// bunfig.toml's preload, whatever the drill passes it, and the CLI reads
// those .env files itself for its file's env(…) values. It also stops while
// the shell sets DOCKER_HOST, DOCKER_CONTEXT or DOCKER_CONFIG, and unless
// Docker's current context reaches its daemon through a socket on this
// computer (`dockerAddress`).
//
// Then it runs the repository's own CLI from this checkout, with the
// subcommand's own arguments only. The CLI, `pnpm db:start`'s script and
// every Docker command the drill runs get only the variables of
// `childEnvironment`: PATH and HOME from the shell, DO_NOT_TRACK=1, and
// DOCKER_HOST set to the socket just checked (USE-260, decision 224). The
// reasons for each are beside FROM_SHELL, below.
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
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { checkPorts, sanitizeProjectId } from "./db-ports.mjs";
import { lineShown, listBunConfigs, listEnvFiles, plainName, shown } from "./stack-guard.mjs";

// Shared with `pnpm db:start` and `pnpm db:reset`'s check (USE-247).
export { listBunConfigs, listEnvFiles };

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

const STOPS = "The drill stops here: nothing was run.";
// After a restore, the drill's stack holds every account, so a refusal on
// `stop` says it is still there.
const LEFT_IN_PLACE =
  "The drill's stack, if one is running, is left as it is, with any accounts restored into it: fix this, then run `pnpm backup:drill stop` again at once.";
const LIST_LINE =
  "The CLI and Docker get only PATH and HOME from this shell, DO_NOT_TRACK=1, and DOCKER_HOST set to the socket checked above (the reasons are in scripts/backup-drill.mjs).";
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
    // The id as the checkout writes it, which can hold any character the CLI
    // drops, such as ESC or U+202E: a plain one in quotes, as before, and any
    // other as `shown` prints it (USE-307).
    problems.push(
      written === SHARED_PROJECT_ID
        ? `supabase/config.toml still has the project_id every checkout has, "${SHARED_PROJECT_ID}".`
        : `supabase/config.toml has project_id ${plainName(written) ? JSON.stringify(written) : shown(written)}, the same stack as "${SHARED_PROJECT_ID}", the project_id every checkout has.`,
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
 * One line for each .env file in the checkout, by its name alone. The file
 * isn't read: whatever it sets, the Bun the CLI is built with loads every
 * variable in it into the CLI, past the drill's list, and the CLI reads it
 * for its file's env(…) values. A plain name is printed in backticks, and
 * any other as stack-guard.mjs's `shown` prints it, in double quotes with
 * every character outside printable ASCII escaped, so that a file's name
 * can't change what the terminal shows (USE-307).
 * @param {string[]} files relative to the checkout
 * @returns {string[]}
 */
export function envFileProblems(files) {
  return files.map((file) => `${plainName(file) ? `\`${file}\`` : shown(file)} is an \`.env\` file. The CLI takes settings from it, whatever the drill passes. Move it out of this checkout.`);
}

// What the drill starts gets only the variables below, built from nothing:
// the repository's CLI, `pnpm db:start`'s script, which passes them on
// unchanged to its own Docker commands, port check and CLI, and every Docker
// command the drill runs. So no other variable in the shell reaches them,
// whatever its name. Beside each one: why the CLI or Docker needs it, and why
// it can't point the drill at another stack, another Docker, another settings
// file or other .env files (USE-260, decision 224). Sources are Supabase CLI
// 3.7.0's own files, at its v3.7.0 tag.
//
// From the shell (FROM_SHELL):
//
// - PATH. The CLI runs Docker by its name, `docker`, and Podman by name when
//   `docker` can't be started (container-cli.ts). db-start.mjs and the drill
//   run `docker`, the port check runs `lsof` on a Mac or `ss` on Linux, and
//   Docker runs Docker Desktop's credential helper by name when it pulls an
//   image. PATH picks programs: it holds no setting, and names no file the
//   CLI reads. The CLI, the Node its launcher runs on and db-start.mjs start
//   from full paths: the launcher prefers the checkout's own
//   node_modules/.bin/node, and `start` refuses before db-start.mjs would take
//   `supabase` from PATH. Whichever `docker` PATH finds, the drill asks that
//   same program where its daemon is, and runs only on a socket on this
//   computer. The CLI finds the same `docker`, so it never falls back to
//   Podman.
//
// - HOME. Docker reads its current context, and its credential settings, under
//   ~/.docker, and the address check needs it. The CLI keeps its telemetry
//   choice and its sign-in for hosted projects in ~/.supabase. The context can
//   name another machine's Docker, so the drill first asks
//   `docker context inspect` for its address, stops unless it is a unix:///
//   socket, and hands every later process that socket as DOCKER_HOST, which
//   Docker and the CLI read before any context. Nothing else HOME leads to can
//   move the drill:
//   - the CLI finds supabase/config.toml from the folder it runs in, never
//     from HOME;
//   - ~/.supabase reaches a hosted project only through --linked, --db-url or
//     --remote, and the drill passes none of them;
//   - ~/.pgpass and ~/.pg_service.conf only fill what a connection string
//     leaves out, the CLI's string for the local stack names its host, port,
//     user, password and database (local-config-values.ts), and PGSERVICE,
//     which would choose a service, isn't passed;
//   - Bun reads .env files and bunfig.toml only in the folder the CLI runs
//     in, never in HOME.
//
// Set by the drill (SET_BY_DRILL, and DOCKER_HOST):
//
// - DO_NOT_TRACK=1. CLI 3.7.0 reports usage to Supabase, with the commands run
//   and some variables, unless SUPABASE_TELEMETRY_DISABLED=1 or
//   DO_NOT_TRACK=1 is set, or ~/.supabase/telemetry.json says no
//   (consent.ts). Without it, the list would turn the reports back on for
//   anyone who turned them off with a variable. It also keeps Bun from
//   uploading a crash report. It is a fixed value, whatever the shell says,
//   and it only turns reports off.
//
// - DOCKER_HOST. Only the answer that has just passed the address check,
//   never the shell's, and never printed, since it holds the home folder's
//   path. The check itself runs without it. The CLI works out Docker's
//   address itself, as well as running `docker` (hostname.ts), and takes from
//   it the host it connects to for the stack's database and services: a
//   tcp:// address's host, and 127.0.0.1 for a socket. With the checked socket
//   here, the CLI and every `docker` command use that one socket, even if a
//   later Docker stored its contexts in a way the CLI read differently.
//   `docker create` keeps the CLI's own DOCKER_HOST (container-lifecycle.ts).
//
// Left out, with what each would do:
//
// - TMPDIR: the CLI's few temporary files, its own setup SQL, go to /tmp, in
//   folders only the owner can open.
// - TERM, COLORTERM, LANG: only the look of the output. The CLI prints no
//   colours without them.
// - SUPABASE_*: each setting of the file (SUPABASE_DB_PORT,
//   SUPABASE_PROJECT_ID), another file (SUPABASE_WORKDIR) or another stack
//   (SUPABASE_STACK). A port given that way took a reset to the shared stack
//   on 10 December.
// - NODE_ENV, BUN_ENV: make Bun load more .env files.
// - BUN_OPTIONS: gives Bun an --env-file or a --preload.
// - NODE_OPTIONS: runs code in the CLI's Node launcher and in db-start.mjs,
//   with --require or --import.
// - The shell's DOCKER_HOST, DOCKER_CONTEXT, DOCKER_CONFIG: refused while set
//   (DOCKER_SELECTORS).
// - DOCKER_TLS_VERIFY, DOCKER_CERT_PATH: only for a Docker reached over the
//   network, which the drill refuses.
// - DOCKER_API_VERSION: only pins the version of Docker's API.
// - PGHOST, PGPORT, PGSERVICE, PGSSLMODE and the other libpq names: the CLI
//   fills the parts of a connection it leaves out from them
//   (db-config.parse.ts).
// - OPENAI_API_KEY: the committed config gives it to the stack's Studio
//   container.
// - S3_HOST, S3_REGION, S3_ACCESS_KEY, S3_SECRET_KEY: the committed config's
//   [experimental] settings, which would keep the database in an S3 bucket
//   with OrioleDB turned on.
// - HTTP_PROXY, HTTPS_PROXY, NO_PROXY, NODE_TLS_REJECT_UNAUTHORIZED,
//   NODE_EXTRA_CA_CERTS, SSL_CERT_FILE: they govern the CLI's and Bun's own
//   requests. Docker's daemon pulls the images with Docker Desktop's own proxy
//   setting.
// - NODE_PATH: the pnpm shim sets its own.
// - CI: changes how the CLI treats its version lock.
//
// Below the drill, the pnpm shim's shell adds its own PWD, SHLVL and _, the
// shim sets NODE_PATH from the checkout's paths, and the CLI adds the loopback
// addresses to NO_PROXY for itself. None of these comes from the shell.
//
// Add a name only with both reasons written beside it, and a test. A CLI
// upgrade re-reads this list.

/** The variables copied from the shell, by their exact names. */
export const FROM_SHELL = Object.freeze(["PATH", "HOME"]);

/** The variables the drill sets itself, whatever the shell says. */
export const SET_BY_DRILL = Object.freeze({ DO_NOT_TRACK: "1" });

/**
 * The whole environment of what the drill starts: FROM_SHELL's names that the
 * shell sets, SET_BY_DRILL, and DOCKER_HOST when the checked socket is given.
 * A name the shell doesn't set is left out, never written as "undefined".
 * @param {Env} env the shell's
 * @param {string} [dockerHost] the socket that passed `dockerAddress`
 * @returns {Record<string, string>}
 */
export function childEnvironment(env, dockerHost) {
  /** @type {Record<string, string>} */
  const listed = {};
  for (const name of FROM_SHELL) {
    const value = env[name];
    if (typeof value === "string") listed[name] = value;
  }
  Object.assign(listed, SET_BY_DRILL);
  if (dockerHost !== undefined) listed.DOCKER_HOST = dockerHost;
  return listed;
}

/**
 * The shell's variables that choose another Docker than the current
 * context's. The drill refuses while any is set, rather than drop it, so that
 * it runs on the same Docker as the commands the owner types during health
 * check 42. Exact names, as Docker reads them.
 */
export const DOCKER_SELECTORS = Object.freeze(["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"]);

/** The question CLI 3.7.0 asks too (vector.service.ts). It reads files, and connects to nothing. */
export const ADDRESS_QUESTION = Object.freeze(["context", "inspect", "--format", "{{ .Endpoints.docker.Host }}"]);

/**
 * Where Docker's current context reaches its daemon, whatever the context is
 * called: the address when it is one socket path on this computer, one line
 * with no space that starts with unix:///, or why the drill stops. A refusal
 * names the address's scheme only: the rest can hold the home folder's path,
 * and an ssh:// address can hold a password.
 * @param {Run} run without DOCKER_HOST in its environment
 * @returns {{ socket: string, problem?: undefined } | { socket?: undefined, problem: string }}
 */
export function dockerAddress(run) {
  const ran = run("docker", [...ADDRESS_QUESTION]);
  if (ran.error || ran.status !== 0) {
    return {
      problem:
        "Docker didn't answer, so this can't check that its current context is a socket on this computer. Check that Docker Desktop is running, and that `docker context ls` marks its context with `*`, then run this again.",
    };
  }
  const answer = ran.stdout.trim();
  if (/^unix:\/\/\/\S+$/.test(answer)) return { socket: answer };
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(answer)?.[1];
  const tail = "The drill runs only on this computer's Docker (README, health check 42).";
  if (scheme === "unix") return { problem: `Docker's current context gives a \`unix\` address that isn't one path to a socket on this computer. ${tail}` };
  return { problem: `Docker's current context reaches its daemon through ${scheme ? `\`${scheme}\`` : "an address with no scheme"}, not a socket on this computer. ${tail}` };
}

/**
 * "A", "A and B", "A, B and C".
 * @param {readonly string[]} names
 */
const andList = (names) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]);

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
 * this checkout with `args` only, its output shown as it comes. Returns null
 * when it succeeded, or why not.
 * @param {"cli" | "db:start"} what
 * @param {string[]} args
 * @param {Run} run one that gives `childEnvironment`'s, with the checked socket
 * @returns {string | null}
 */
function runClean(what, args, run) {
  const [command, all, name] = what === "cli" ? [CLI, args, `supabase ${args.join(" ")}`] : [process.execPath, [DB_START, ...args], "pnpm db:start"];
  const ran = run(command, all, { cwd: ROOT, stdio: "inherit", timeout: undefined });
  if (ran.error?.code === "ENOENT") return NOT_INSTALLED;
  if (ran.error || ran.status !== 0) return `\`${name}\` failed.`;
  return null;
}

/**
 * @typedef {{ config?: () => string | null, envFiles?: () => string[], bunConfigs?: () => string[], env?: Env, run?: Run }} CheckOptions
 */

/**
 * What every step of the drill checks before it does anything: this checkout,
 * this shell and Docker's current context. Answers the drill's stack, and a
 * `run` that gives each later process the listed environment and the socket
 * just checked, or why the drill stops, ending with the sentence `stops`.
 * @param {CheckOptions & { stops?: string }} [options]
 * @returns {{ stack: { id: string | null, api: number | null, db: number | null }, run: Run, refusal?: undefined } | { refusal: string, stack?: undefined, run?: undefined }}
 */
export function checkDrill({ config = readStackConfig, envFiles = listEnvFiles, bunConfigs = listBunConfigs, env = process.env, run = runCommand, stops = STOPS } = {}) {
  const text = config();
  if (text === null) return { refusal: `This checkout has no supabase/config.toml. ${stops}` };
  const stack = stackCheck(text);
  const problems = [
    ...stack.problems,
    ...envFileProblems(envFiles()),
    ...bunConfigs().map(
      (file) => `${shown(file)} is in this checkout's folder: the Bun the CLI is built with reads it, and its preload could set SUPABASE_* variables inside the CLI. Move it out of this checkout.`,
    ),
  ];
  const refusals = problems.length > 0 ? ["This checkout's local stack isn't one of its own (README, health check 42):", ...problems.map((problem) => `  ${problem}`)] : [];
  // Named, never shown: a value can hold a path or a password.
  const selectors = DOCKER_SELECTORS.filter((name) => typeof env[name] === "string" && env[name] !== "");
  if (selectors.length > 0) {
    refusals.push(
      `This shell sets ${andList(selectors)}. Unset ${selectors.length > 1 ? "them" : "it"}, then run this again. The drill uses Docker's current context, and checks that it's a socket on this computer.`,
    );
  }
  if (refusals.length > 0) return { refusal: [...refusals, stops].join("\n") };

  // The first process the drill starts, and the only one without the socket.
  const bare = childEnvironment(env);
  const address = dockerAddress((command, args, options = {}) => run(command, args, { ...options, env: bare }));
  if (address.socket === undefined) return { refusal: `${address.problem} ${stops}` };
  const listed = childEnvironment(env, address.socket);
  // Every later process, the drill's own Docker commands included: spawnSync
  // without `env` would pass the whole shell.
  return { stack, run: (command, args, options = {}) => run(command, args, { ...options, env: listed }) };
}

/**
 * The drill's stack as `pnpm backup:restore --drill` loads into it (USE-410):
 * after the checks above, every port of it must answer only on this computer,
 * since it is about to hold every account. Its addresses come from the checked
 * supabase/config.toml and its secret key from the repository's CLI, whose
 * answer is never printed.
 * @param {CheckOptions & { platform?: string, kernel?: string }} [options]
 * @returns {{ id: string, db: string, api: string, secretKey: string, refusal?: undefined } | { refusal: string }}
 */
export function drillTarget({ platform, kernel, ...options } = {}) {
  const stops = "Nothing was loaded.";
  const checked = checkDrill({ ...options, stops });
  if (checked.stack === undefined) return { refusal: checked.refusal };
  const { stack, run } = checked;
  const id = String(stack.id);
  const ports = checkPorts({ projectId: id, run, ...(platform ? { platform } : {}), ...(kernel ? { kernel } : {}) });
  if (ports.code !== 0) return { refusal: [...ports.lines, `The drill's stack must be running, with every port answering only on this computer: \`pnpm backup:drill start\`, then \`pnpm backup:drill reset\`. ${stops}`].join("\n") };
  const ran = run(CLI, ["status", "-o", "json"], { cwd: ROOT, stdio: "pipe" });
  let secretKey;
  try {
    secretKey = JSON.parse(ran.stdout).SERVICE_ROLE_KEY;
  } catch {
    // Said below: the answer holds the stack's keys, so nothing of it is shown.
  }
  if (ran.error || ran.status !== 0 || typeof secretKey !== "string" || secretKey === "") {
    const why = ran.error?.code === "ENOENT" ? NOT_INSTALLED : "The Supabase CLI didn't give the drill's stack's own secret key. Run `pnpm backup:drill stop`, then `pnpm backup:drill start` and `pnpm backup:drill reset`.";
    return { refusal: `${why} ${stops}` };
  }
  return { id, db: `postgresql://postgres:postgres@127.0.0.1:${stack.db}/postgres`, api: `http://127.0.0.1:${stack.api}`, secretKey };
}

/**
 * @param {string[]} [argv]
 * @param {{ config?: () => string | null, envFiles?: () => string[], bunConfigs?: () => string[], env?: Env, run?: Run, exists?: (file: string) => boolean, log?: (line: string) => void, error?: (line: string) => void }} [options]
 * @returns {number}
 */
export function main(
  argv = process.argv.slice(2),
  {
    config = readStackConfig,
    envFiles = listEnvFiles,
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
  const stops = step === "stop" ? `${STOPS} ${LEFT_IN_PLACE}` : STOPS;
  const checked = checkDrill({ config, envFiles, bunConfigs, env, run, stops });
  if (checked.stack === undefined) {
    error(checked.refusal);
    return 1;
  }
  const { stack, run: runListed } = checked;
  const { id } = stack;
  if (step === "check") {
    log(`The drill's stack: project_id ${id}, the API on ${stack.api} and the database on ${stack.db}.`);
    log("Docker's current context is a socket on this computer.");
  }
  log(LIST_LINE);
  const warnOthers = (others) => {
    if (others.length === 0) log("No other local stack is running.");
    else {
      // Their project ids come from Docker's labels, which any stack sets:
      // repeated with any control character or bidi mark escaped (USE-307).
      error(
        `Warning: other local stacks are running: ${others.map(lineShown).join(", ")}. Health check 42 runs the drill only while no coding agent works on this computer: whatever runs here can reach the drill's stack until \`pnpm backup:drill stop\`.`,
      );
    }
  };

  if (step === "check" || step === "start") {
    const holds = dockerHolds(id, runListed);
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
    const failed = runClean("db:start", [], runListed);
    if (failed) {
      error(`${failed} Run \`pnpm backup:drill stop\` before anything else.`);
      return 1;
    }
    return 0;
  }

  if (step === "reset") {
    const failed = runClean("cli", ["db", "reset"], runListed);
    if (failed) {
      error(failed);
      return 1;
    }
    return 0;
  }

  // stop: by the checked id, whatever the CLI would read, then the network,
  // which a stop leaves when it isn't the CLI's own (USE-219's).
  const failed = runClean("cli", ["stop", "--no-backup", "--project-id", id], runListed);
  if (failed) error(failed);
  // "No such network" counts as removed: the check below says what is left.
  runListed("docker", ["network", "rm", `supabase_network_${id}`]);
  const after = dockerHolds(id, runListed);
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
