// `pnpm db:ports` (USE-219, threat 276, decision 193): where each of the local
// stack's ports answers. Anyone on the same network, such as a café's Wi-Fi,
// can reach a port that answers beyond this computer, and every local stack
// has the same password and keys.
//
//   pnpm db:ports
//
// It reads this checkout's stack only: the containers labelled with the
// project id that supabase/config.toml names. Docker says which host ports
// they publish, and this computer's own listening sockets say where each one
// answers: `lsof` on macOS, `ss` on Linux. Docker's report of the address is
// not trusted where a socket is found. Docker Desktop reports 0.0.0.0 for a
// port that its VM publishes on 127.0.0.1, while its own listener on the Mac
// answers on every network (supabase/supabase#51027).
//
// Exit code 0: every port answers only on this computer (127.0.0.0/8 or ::1).
// 1: at least one answers beyond it. 2: it can't tell, as with no running
// stack, or on Windows.
//
// Node's standard library only: scripts/db-start.mjs runs this check, and CI
// runs that before `pnpm install`. It prints no keys, and no addresses with
// passwords.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { release } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The label Supabase CLI puts on each of a stack's containers, with the stack's project id. */
export const PROJECT_LABEL = "com.supabase.cli.project";

// The containers that publish ports, by the middle of their names,
// supabase_<service>_<project id>.
const SERVICES = new Map([
  ["kong", "API"],
  ["db", "Database"],
  ["studio", "Studio"],
  ["inbucket", "Mail viewer"],
  ["pooler", "Pooler"],
  ["analytics", "Analytics"],
  ["edge_runtime", "Edge Functions"],
]);

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string, error?: NodeJS.ErrnoException }} Ran
 * @typedef {(command: string, args: string[]) => Ran} Run
 * @typedef {{ address: string, port: number }} Socket
 */

/**
 * Runs a command and waits for it, with its output as text.
 * @param {string} command
 * @param {string[]} args
 * @returns {Ran}
 */
export function runCommand(command, args) {
  const ran = spawnSync(command, args, { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
  return { status: ran.status, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "", error: ran.error };
}

/**
 * A project id as Supabase CLI 3.7.0 uses it in its container and network
 * names (`M_` in its bundle): each run of other characters becomes `_`,
 * leading `_`, `.` and `-` go, and it is cut at 40 characters.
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
 * The project id this checkout's local stack runs under.
 * @param {string} [root]
 * @returns {string}
 */
export function stackProjectId(root = process.cwd()) {
  let config;
  try {
    config = readFileSync(path.join(root, "supabase", "config.toml"), "utf8");
  } catch {
    throw new Error("There is no supabase/config.toml here. Run this in the repository's folder.");
  }
  const id = projectIdIn(config);
  if (id === null) throw new Error("supabase/config.toml names no project_id.");
  return id;
}

/**
 * The listening TCP sockets in the output of `lsof -nP -iTCP -sTCP:LISTEN`,
 * whose lines end in `TCP *:54321 (LISTEN)`.
 * @param {string} text
 * @returns {Socket[]}
 */
export function parseLsof(text) {
  return text.split("\n").flatMap((line) => {
    const match = /\sTCP\s+(\S+):(\d+)\s+\(LISTEN\)$/.exec(line.trimEnd());
    return match ? [{ address: match[1], port: Number(match[2]) }] : [];
  });
}

/**
 * The listening TCP sockets in the output of `ss -Hltn`, whose fourth column
 * is the local address and port, such as `0.0.0.0:54321` or `[::]:54321`.
 * @param {string} text
 * @returns {Socket[]}
 */
export function parseSs(text) {
  return text.split("\n").flatMap((line) => {
    const match = /^(.+):(\d+)$/.exec(line.trim().split(/\s+/)[3] ?? "");
    return match ? [{ address: match[1], port: Number(match[2]) }] : [];
  });
}

/**
 * Whether an address is this computer's own: 127.0.0.0/8 or ::1, written
 * with or without brackets, a zone or an IPv4-mapped prefix. `*`, `0.0.0.0`,
 * `::` and any network's address are not.
 * @param {string} address
 * @returns {boolean}
 */
export function isLoopback(address) {
  const ip = address.replace(/%[^\]]*/, "").replace(/^\[(.*)\]$/, "$1");
  const family = isIP(ip);
  return family !== 0 && LOOPBACK.check(ip, family === 4 ? "ipv4" : "ipv6");
}

/**
 * The TCP host ports that the project's containers publish, each with the
 * service that publishes it and the addresses Docker reports for it.
 * Containers without the project's label are left out, whatever Docker sent.
 * @param {any[]} containers `docker container inspect`'s answer
 * @param {string} projectId
 * @returns {{ service: string, port: number, reported: string[] }[]}
 */
export function publishedPorts(containers, projectId) {
  /** @type {Map<number, { service: string, port: number, reported: string[] }>} */
  const ports = new Map();
  for (const container of containers) {
    if (container?.Config?.Labels?.[PROJECT_LABEL] !== projectId) continue;
    const name = String(container.Name ?? "").replace(/^\//, "");
    const suffix = `_${projectId}`;
    const middle = name.startsWith("supabase_") && name.endsWith(suffix) ? name.slice("supabase_".length, -suffix.length) : name;
    for (const [key, bindings] of Object.entries(container.NetworkSettings?.Ports ?? {})) {
      if (!key.endsWith("/tcp") || !Array.isArray(bindings)) continue;
      for (const binding of bindings) {
        const port = Number(binding?.HostPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
        const entry = ports.get(port) ?? { service: SERVICES.get(middle) ?? middle, port, reported: [] };
        // Docker writes no address for a port it publishes on every one.
        const reported = binding.HostIp || "0.0.0.0";
        if (!entry.reported.includes(reported)) entry.reported.push(reported);
        ports.set(port, entry);
      }
    }
  }
  return [...ports.values()].sort((a, b) => a.port - b.port);
}

const LSOF = { command: "lsof", args: ["-nP", "-iTCP", "-sTCP:LISTEN"], parse: parseLsof };
const SS = { command: "ss", args: ["-Hltn"], parse: parseSs };

/**
 * This computer's listening TCP sockets, or null when they can't be read.
 * @param {string} platform
 * @param {Run} run
 * @returns {Socket[] | null}
 */
function listeningSockets(platform, run) {
  for (const tool of platform === "darwin" ? [LSOF] : [SS, LSOF]) {
    const ran = run(tool.command, tool.args);
    if (ran.error?.code === "ENOENT") continue;
    // lsof exits with 1, and prints nothing, when nothing at all listens.
    const nothing = tool === LSOF && ran.status === 1 && ran.stdout.trim() === "";
    if (ran.error || (ran.status !== 0 && !nothing)) return null;
    return tool.parse(ran.stdout);
  }
  return null;
}

/**
 * Where each port of the project's running stack answers.
 * @param {{ projectId: string, platform?: string, kernel?: string, env?: Record<string, string | undefined>, run?: Run }} options
 * @returns {{ code: 0 | 1 | 2, lines: string[] }}
 */
export function checkPorts({ projectId, platform = process.platform, kernel = release(), env = process.env, run = runCommand }) {
  /** @param {string} why @returns {{ code: 2, lines: string[] }} */
  const cannot = (why) => ({ code: 2, lines: [`Can't tell where the local stack's ports answer: ${why}`] });
  if (platform === "win32" || (platform === "linux" && (Boolean(env.WSL_DISTRO_NAME) || /microsoft/i.test(kernel)))) {
    return cannot("on Windows and in WSL, Docker Desktop's listener runs on Windows, whose sockets this check doesn't read.");
  }
  if (platform !== "darwin" && platform !== "linux") return cannot(`this check reads the sockets of macOS and Linux only, not ${platform}.`);

  const listed = run("docker", ["ps", "--quiet", "--filter", `label=${PROJECT_LABEL}=${projectId}`]);
  if (listed.error || listed.status !== 0) return cannot("Docker isn't answering.");
  const ids = listed.stdout.split(/\s+/).filter(Boolean);
  if (ids.length === 0) return cannot(`no local stack is running for project id ${projectId}. Start it with \`pnpm db:start\`.`);
  const inspected = run("docker", ["container", "inspect", ...ids]);
  let ports;
  try {
    if (inspected.error || inspected.status !== 0) throw new Error("no answer");
    ports = publishedPorts(JSON.parse(inspected.stdout), projectId);
  } catch {
    return cannot("Docker didn't describe the stack's containers.");
  }
  if (ports.length === 0) return cannot(`the stack for project id ${projectId} publishes no port.`);

  const sockets = listeningSockets(platform, run);
  if (sockets === null) return cannot(platform === "darwin" ? "`lsof` didn't run." : "neither `ss` nor `lsof` ran.");

  // On Docker Engine, a published port with no socket is one that Docker's
  // firewall rules publish with no proxy listening, and Docker's report of its
  // address is true. On Docker Desktop, or a Mac, nothing tells where it goes.
  let engine = false;
  if (platform === "linux" && ports.some(({ port }) => !sockets.some((socket) => socket.port === port))) {
    const info = run("docker", ["info", "--format", "{{.OperatingSystem}}"]);
    engine = !info.error && info.status === 0 && info.stdout.trim() !== "" && !/docker desktop/i.test(info.stdout);
  }

  const judged = ports.map((entry) => {
    const found = [...new Set(sockets.filter((socket) => socket.port === entry.port).map((socket) => socket.address))];
    const addresses = found.length > 0 ? found : engine ? entry.reported : [];
    const open = addresses.length === 0 ? null : addresses.some((address) => !isLoopback(address));
    return { ...entry, addresses, open, fromDocker: found.length === 0 && engine };
  });

  const width = Math.max(...judged.map(({ service }) => service.length));
  const lines = [`Where the local stack's ports answer (project id ${projectId}):`];
  for (const { service, port, addresses, open, fromDocker } of judged) {
    const where = open === null ? "no listening socket found" : `${open ? "beyond this computer" : "this computer only"}: ${addresses.join(", ")}${fromDocker ? " (Docker's report)" : ""}`;
    lines.push(`  ${service.padEnd(width)}  ${String(port).padStart(5)}  ${where}`);
  }

  const opened = judged.filter(({ open }) => open === true);
  const unknown = judged.filter(({ open }) => open === null);
  if (opened.length > 0) {
    const one = opened.length === 1;
    lines.push(
      `${opened.length} of the stack's ${judged.length} ports ${one ? "answers" : "answer"} beyond this computer, so anyone on the same network can reach ${one ? "it" : "them"}.`,
      "`pnpm db:start` publishes the ports on 127.0.0.1, which keeps them on this computer with Docker Engine 28.0.0 or later. Docker Desktop doesn't pass that address on: set its port binding behavior to \"Localhost only\" (Docker Desktop 4.52 or later), or block incoming connections to Docker in your firewall. Until this check passes, use the stack only on a network you trust. README, \"Running locally\".",
    );
    return { code: 1, lines };
  }
  if (unknown.length > 0) {
    const list = unknown.map(({ port }) => port).join(", ");
    lines.push(
      unknown.length === 1
        ? `Can't tell where port ${list} answers: Docker publishes it, but no listening socket was found for it.`
        : `Can't tell where ports ${list} answer: Docker publishes them, but no listening socket was found for them.`,
    );
    return { code: 2, lines };
  }
  lines.push("Every port answers only on this computer.");
  return { code: 0, lines };
}

/**
 * @param {string[]} [argv]
 * @param {{ root?: string, log?: (line: string) => void, platform?: string, kernel?: string, env?: Record<string, string | undefined>, run?: Run }} [options]
 * @returns {0 | 1 | 2}
 */
export function main(argv = process.argv.slice(2), { root = process.cwd(), log = console.log, ...options } = {}) {
  if (argv.length > 0) {
    log("Usage: pnpm db:ports");
    return 2;
  }
  let projectId;
  try {
    projectId = stackProjectId(root);
  } catch (problem) {
    log(`Can't tell where the local stack's ports answer: ${problem instanceof Error ? problem.message : String(problem)}`);
    return 2;
  }
  const result = checkPorts({ projectId, ...options });
  for (const line of result.lines) log(line);
  return result.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
