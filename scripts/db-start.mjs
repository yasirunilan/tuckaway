// `pnpm db:start` (USE-219, threat 276, decision 193): starts the local stack
// on its own Docker network, whose published ports default to 127.0.0.1, then
// says where they answer.
//
//   pnpm db:start [supabase start's flags]
//   node scripts/db-start.mjs [flags]      CI, before `pnpm install`
//
// Supabase CLI 3.7.0 publishes every port with no address, which Docker puts
// on every network, and it refuses `[local] listen_address = "127.0.0.1"` for
// a Docker stack. A network's default address is the one lever left. Docker
// Engine honours it. Docker Desktop doesn't pass it on to the Mac, where its
// own setting or a firewall closes the ports (README, "Running locally").
//
// The network is the one the CLI picks when none is named,
// `supabase_network_<project id>`, so a bare `supabase start` or
// `supabase db reset` later uses it too. It has none of the CLI's labels, so
// `supabase stop` leaves it, and the next start stays closed. This script
// touches no other network, and it removes this one only when it lacks the
// address and no container is on it.
//
// After a start, it runs `pnpm db:ports`'s check. Ports that answer beyond
// this computer get a warning, and the stack keeps running.
//
// Before anything else, it runs scripts/stack-guard.mjs's check (USE-247):
// it stops, running nothing, while a setting in the checkout's .env files or
// in the shell could point the CLI at another stack, or at another Docker or
// Podman. It also refuses NOT_TAKEN's flags, and passes the others on
// (USE-298).
//
// Node's standard library only, so that CI can start the stack while the
// dependencies install.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { checkPorts, runCommand, sanitizeProjectId, stackProjectId } from "./db-ports.mjs";
import { checkStack, flagName, leftOutLine, lineShown, orList, refusal } from "./stack-guard.mjs";

/**
 * The flags `pnpm db:start` refuses, in any position and either form,
 * `--flag value` or `--flag=value`. A `--network-id` of the caller's would
 * stand beside this script's own, and could put the stack on a network
 * without the 127.0.0.1 address (threat 276). With `--workdir`, CLI 3.7.0
 * reads another folder's config and .env files, which the check never reads.
 * Its `start` takes `--stack`, which opens another stack, once the config
 * turns on its experimental stacks. Every other flag goes on to `supabase start`.
 */
export const NOT_TAKEN = Object.freeze(["--network-id", "--workdir", "--stack"]);

/**
 * The line refusing NOT_TAKEN's flags, or null when none was given.
 * @param {readonly string[]} argv
 * @returns {string | null}
 */
export function notTakenLine(argv) {
  const given = [...new Set(argv.map(flagName).filter((name) => name !== null && NOT_TAKEN.includes(name)))].sort();
  if (given.length === 0) return null;
  return `\`pnpm db:start\` starts only this checkout's local stack, on the network it makes for it, so it doesn't take ${orList(given)}. Its other flags, such as --exclude, go on to \`supabase start\`.`;
}

/** The network option that sets the default address of the network's published ports. */
export const BINDING_OPTION = "com.docker.network.bridge.host_binding_ipv4";

/**
 * The network Supabase CLI 3.7.0 picks for a project when none is named
 * (`N1("network", id)` in its bundle).
 * @param {string} projectId
 * @returns {string}
 */
export function networkName(projectId) {
  return `supabase_network_${sanitizeProjectId(projectId)}`;
}

/**
 * What went wrong with a Docker command, in one line, with any control
 * character or bidi mark in it escaped and nothing else changed (lineShown,
 * USE-307): the reply is another program's text.
 * @param {import("./db-ports.mjs").Ran} ran
 */
const said = (ran) => lineShown(ran.error?.code === "ENOENT" ? "the docker command wasn't found" : ran.stderr.trim().split("\n")[0] || ran.error?.message || "no reply");

/**
 * Makes sure the network exists, with 127.0.0.1 as its published ports'
 * default address. Returns null when it does, or why it can't.
 * @param {string} name
 * @param {{ run: import("./db-ports.mjs").Run, log: (line: string) => void }} options
 * @returns {string | null}
 */
export function ensureNetwork(name, { run, log }) {
  const inspected = run("docker", ["network", "inspect", name]);
  if (inspected.error || inspected.status !== 0) {
    if (inspected.error || !/\bnetwork\b.*\bnot found\b|no such network/i.test(inspected.stderr)) {
      return `Docker didn't answer, so nothing was started: ${said(inspected)}`;
    }
    return makeNetwork(name, run, log, "");
  }
  let network;
  try {
    [network] = JSON.parse(inspected.stdout);
  } catch {
    return `Docker's description of the network ${name} couldn't be read, so nothing was started.`;
  }
  if (network?.Name !== name) return `Docker described another network than ${name}, so nothing was started.`;
  if (network.Options?.[BINDING_OPTION] === "127.0.0.1") return null;
  // A stack started before USE-219, on the CLI's own network.
  if (Object.keys(network.Containers ?? {}).length > 0) {
    return `The stack's Docker network, ${name}, publishes ports on every network, and a stack is still on it. Run \`pnpm db:stop\`, then \`pnpm db:start\`.`;
  }
  const removed = run("docker", ["network", "rm", name]);
  if (removed.error || removed.status !== 0) {
    return `Docker couldn't remove the network ${name}, which publishes ports on every network, so nothing was started: ${said(removed)}`;
  }
  return makeNetwork(name, run, log, " again");
}

/**
 * @param {string} name
 * @param {import("./db-ports.mjs").Run} run
 * @param {(line: string) => void} log
 * @param {string} again "" or " again"
 * @returns {string | null}
 */
function makeNetwork(name, run, log, again) {
  const made = run("docker", ["network", "create", "--opt", `${BINDING_OPTION}=127.0.0.1`, name]);
  if (made.error || made.status !== 0) return `Docker couldn't make the network ${name}, so nothing was started: ${said(made)}`;
  log(`Made the Docker network ${name}${again}, so that it publishes the stack's ports on 127.0.0.1.`);
  return null;
}

/**
 * @param {string[]} [argv] supabase start's own flags, passed on, other than NOT_TAKEN's
 * @param {{ root?: string, env?: { [name: string]: string | undefined }, run?: import("./db-ports.mjs").Run, log?: (line: string) => void, error?: (line: string) => void }} [options]
 * @returns {number}
 */
export function main(argv = process.argv.slice(2), { root = process.cwd(), env = process.env, run = runCommand, log = console.log, error = console.error } = {}) {
  const checked = checkStack(root, env);
  const refused = refusal(checked.problems, notTakenLine(argv));
  if (refused !== null) {
    error(refused);
    return 1;
  }
  if (checked.removed.length > 0) log(leftOutLine(checked.removed));

  // The repository's own CLI (USE-146), never one installed some other way,
  // such as Homebrew's. CI starts the stack before `pnpm install`, with
  // setup-cli's CLI of the same version on PATH; this looks before the
  // install can have linked one.
  const local = path.join(root, "node_modules", ".bin", "supabase");
  const cli = existsSync(local) ? local : "supabase";

  let projectId;
  try {
    projectId = stackProjectId(root);
  } catch (problem) {
    error(problem instanceof Error ? problem.message : String(problem));
    return 1;
  }
  const network = networkName(projectId);
  const problem = ensureNetwork(network, { run, log });
  if (problem !== null) {
    error(problem);
    return 1;
  }

  // The CLI gets this script's environment without the names cliEnvironment
  // leaves out (USE-247). `pnpm backup:drill start` relies on it keeping
  // PATH, HOME, DO_NOT_TRACK and DOCKER_HOST, the drill's list (USE-260).
  // This script's own Docker commands and port check keep the whole of it.
  const started = spawnSync(cli, ["start", "--network-id", network, ...argv], { cwd: root, stdio: "inherit", env: checked.env });
  if (started.error) {
    error(`The Supabase CLI didn't run (${started.error.message}). Run \`pnpm install\` first.`);
    return 1;
  }
  if (started.status !== 0) return started.status ?? 1;

  const result = checkPorts({ projectId, run });
  log("");
  for (const line of result.lines) log(line);
  if (result.code === 1) error("Warning: the stack is running, and others on your network can reach it (above). `pnpm db:ports` checks again.");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
