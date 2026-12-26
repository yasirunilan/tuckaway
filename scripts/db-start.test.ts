import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ODD_CHARACTERS, type OddCharacter, oddName, onlyPrintable, type PrintedName } from "../tests/odd-names";
import { PROJECT_LABEL } from "./db-ports.mjs";
import { BINDING_OPTION, ensureNetwork, networkName, notTakenLine } from "./db-start.mjs";
import { REFUSED } from "./stack-guard.mjs";

// `pnpm db:start` (USE-219), run as a developer runs it, in a process of its
// own, in a made-up checkout whose PATH holds only stand-ins for docker,
// supabase, lsof and ss. Each stand-in records its arguments and answers
// only the exact calls a test lists, so a call nobody expected fails the
// test. No test needs Docker or starts a stack.

const SCRIPT = path.join(import.meta.dirname, "db-start.mjs");
const PROJECT = "tuckaway-qa9";
const NETWORK = "supabase_network_tuckaway-qa9";
// Each test starts Node.js and a few shell scripts, which can take more than
// vitest's 5 seconds on a busy computer.
const SLOW = 30_000;
// In made-up values, which no output may show (USE-247).
const MARKER = "made-up-marker";

// The stand-in, a shell script. It records its arguments, each followed by
// \037, and its environment, then answers from the first of its tool's
// numbered answers whose arguments are the same. Its own PATH is the
// system's, for cat and env.
const FAKE = String.raw`
PATH=/usr/bin:/bin
printf '%s\037' "$tool" "$@" >>"$state/calls"
printf '\n' >>"$state/calls"
env >"$state/env.$tool"
key=
if [ $# -gt 0 ]; then key=$(printf '%s\037' "$@"); fi
n=0
while [ -f "$state/answers/$tool.$n.args" ]; do
  answer="$state/answers/$tool.$n"
  if [ "$(cat "$answer.args")" = "$key" ]; then
    cat "$answer.out"
    cat "$answer.err" >&2
    exit "$(cat "$answer.status")"
  fi
  n=$((n + 1))
done
printf 'fake %s: no answer for %s\n' "$tool" "$*" >&2
exit 97
`;

type Answer = { tool: string; args: string[]; status?: number; stdout?: string; stderr?: string };

// The stand-ins are written once for the file: macOS checks each new
// executable the first time it runs, which takes a moment.
let shared: string;
// The made-up checkout, new for each test.
let folder: string;

/** A stand-in for a command, which records itself under the given name. */
function fakeTool(file: string, name: string) {
  writeFileSync(file, `#!/bin/sh\nstate='${path.join(shared, "state")}' tool='${name}'\n${FAKE}`);
  chmodSync(file, 0o755);
}

beforeAll(() => {
  shared = mkdtempSync(path.join(tmpdir(), "tuckaway-db-start-"));
  mkdirSync(path.join(shared, "bin"));
  for (const tool of ["docker", "supabase", "lsof", "ss"]) fakeTool(path.join(shared, "bin", tool), tool);
});

afterAll(() => rmSync(shared, { recursive: true, force: true }));

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tuckaway-db-start-checkout-"));
  mkdirSync(path.join(folder, "supabase"));
  writeFileSync(path.join(folder, "supabase", "config.toml"), `project_id = "${PROJECT}"\n\n[api]\nport = 54321\n`);
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

/**
 * Runs the script in the made-up checkout, with only the stand-ins on PATH
 * and the given variables.
 */
function dbStart(answers: Answer[], args: string[] = [], variables: Record<string, string> = {}) {
  const state = path.join(shared, "state");
  rmSync(state, { recursive: true, force: true });
  mkdirSync(path.join(state, "answers"), { recursive: true });
  const counts = new Map<string, number>();
  for (const { tool, args: expected, status = 0, stdout = "", stderr = "" } of answers) {
    const n = counts.get(tool) ?? 0;
    counts.set(tool, n + 1);
    const file = path.join(state, "answers", `${tool}.${n}`);
    writeFileSync(`${file}.args`, expected.map((arg) => `${arg}\x1f`).join(""));
    writeFileSync(`${file}.out`, stdout);
    writeFileSync(`${file}.err`, stderr);
    writeFileSync(`${file}.status`, String(status));
  }
  // NODE_ENV only because the app's types require it; the script reads none of it.
  const env = { ...variables, PATH: path.join(shared, "bin"), NODE_ENV: "test" as const };
  const ran = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: folder, env, encoding: "utf8", timeout: SLOW });
  const log = path.join(state, "calls");
  const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => line.split("\x1f").slice(0, -1)) : [];
  /** The environment a stand-in last ran with, one `name=value` a line. */
  const seen = (tool: string) => readFileSync(path.join(state, `env.${tool}`), "utf8").split("\n");
  return { status: ran.status, out: ran.stdout, err: ran.stderr, calls, seen };
}

const INSPECT = ["docker", "network", "inspect", NETWORK];
const CREATE = ["docker", "network", "create", "--opt", `${BINDING_OPTION}=127.0.0.1`, NETWORK];
const REMOVE = ["docker", "network", "rm", NETWORK];
const START = ["supabase", "start", "--network-id", NETWORK];
const PS = ["docker", "ps", "--quiet", "--filter", `label=${PROJECT_LABEL}=${PROJECT}`];

const answer = ([tool, ...args]: string[], rest: Omit<Answer, "tool" | "args"> = {}): Answer => ({ tool, args, ...rest });
const missing = answer(INSPECT, { status: 1, stdout: "[]\n", stderr: `Error response from daemon: network ${NETWORK} not found\n` });
/** The network as `docker network inspect` describes it, with the given options and containers. */
const existing = (options: Record<string, string>, containers: Record<string, object> = {}) =>
  answer(INSPECT, { stdout: JSON.stringify([{ Name: NETWORK, Id: "f00d", Driver: "bridge", Options: options, Containers: containers, Labels: {} }]) });
const STACK_ON_IT = { c0ffee: { Name: `supabase_db_${PROJECT}`, IPv4Address: "172.18.0.2/16" } };
const created = answer(CREATE, { stdout: "f00d\n" });
const removed = answer(REMOVE, { stdout: `${NETWORK}\n` });
const started = (args: string[] = [], status = 0, tool = "supabase") => answer([tool, ...START.slice(1), ...args], { status });

/** The check after a start: the stack's database, answering on the given address. */
const portsOn = (address: string): Answer[] => [
  answer(PS, { stdout: "c0ffee\n" }),
  answer(["docker", "container", "inspect", "c0ffee"], {
    stdout: JSON.stringify([{ Name: `/supabase_db_${PROJECT}`, Config: { Labels: { [PROJECT_LABEL]: PROJECT } }, NetworkSettings: { Ports: { "5432/tcp": [{ HostIp: "0.0.0.0", HostPort: "54322" }] } } }]),
  }),
  // The check reads lsof on macOS and ss on Linux.
  answer(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN"], { stdout: `COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\ncom.docke 4242 dev 209u IPv4 0x1 0t0 TCP ${address}:54322 (LISTEN)\n` }),
  answer(["ss", "-Hltn"], { stdout: `LISTEN 0 4096 ${address}:54322 0.0.0.0:*\n` }),
];

describe("the stack's network", () => {
  it(
    "is made when it is missing, with 127.0.0.1 as its ports' default address and none of the CLI's labels",
    () => {
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")]);
      expect(run.status).toBe(0);
      expect(run.calls.slice(0, 3)).toEqual([INSPECT, CREATE, START]);
      expect(run.calls.flat()).not.toContain("--label");
      expect(run.out).toContain(`Made the Docker network ${NETWORK}, so that it publishes the stack's ports on 127.0.0.1.`);
    },
    SLOW,
  );

  it(
    "is kept when it has the address, with a stack on it or not",
    () => {
      for (const containers of [{}, STACK_ON_IT]) {
        const run = dbStart([existing({ [BINDING_OPTION]: "127.0.0.1" }, containers), started(), ...portsOn("127.0.0.1")]);
        expect(run.status).toBe(0);
        expect(run.calls.slice(0, 2)).toEqual([INSPECT, START]);
      }
    },
    SLOW,
  );

  it(
    "is removed and made again when it lacks the address and no container is on it",
    () => {
      const run = dbStart([existing({ "com.docker.network.driver.mtu": "1500" }), removed, created, started(), ...portsOn("127.0.0.1")]);
      expect(run.status).toBe(0);
      expect(run.calls.slice(0, 4)).toEqual([INSPECT, REMOVE, CREATE, START]);
      expect(run.out).toContain(`Made the Docker network ${NETWORK} again, so that it publishes the stack's ports on 127.0.0.1.`);
    },
    SLOW,
  );

  // A stack started before USE-219, on the network the CLI made.
  it(
    "is left alone, and nothing starts, when it lacks the address and a stack is on it",
    () => {
      const run = dbStart([existing({}, STACK_ON_IT)]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([INSPECT]);
      expect(run.err).toContain(`The stack's Docker network, ${NETWORK}, publishes ports on every network, and a stack is still on it. Run \`pnpm db:stop\`, then \`pnpm db:start\`.`);
    },
    SLOW,
  );

  it(
    "is named after the project id in supabase/config.toml",
    () => {
      writeFileSync(path.join(folder, "supabase", "config.toml"), `project_id = "My App"\n`);
      const run = dbStart([]);
      expect(run.calls[0]).toEqual(["docker", "network", "inspect", "supabase_network_My_App"]);
    },
    SLOW,
  );

  it(
    "isn't touched, and nothing starts, when Docker doesn't answer",
    () => {
      const run = dbStart([answer(INSPECT, { status: 1, stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n" })]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([INSPECT]);
      expect(run.err).toContain("Docker didn't answer, so nothing was started: Cannot connect to the Docker daemon");
    },
    SLOW,
  );

  // QA (qa74, #193): the script decides what to remove from Docker's
  // description, so a description of any other network stops it.
  it(
    "isn't touched, and nothing starts, when Docker describes another network",
    () => {
      const other = JSON.stringify([{ Name: "supabase_network_tuckaway", Id: "beef", Driver: "bridge", Options: {}, Containers: {}, Labels: {} }]);
      const run = dbStart([answer(INSPECT, { stdout: other })]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([INSPECT]);
      expect(run.err).toContain(`Docker described another network than ${NETWORK}, so nothing was started.`);
    },
    SLOW,
  );

  it(
    "isn't touched, and nothing starts, when Docker's description can't be read",
    () => {
      const run = dbStart([answer(INSPECT, { stdout: "Name: not JSON\n" })]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([INSPECT]);
      expect(run.err).toContain(`Docker's description of the network ${NETWORK} couldn't be read, so nothing was started.`);
    },
    SLOW,
  );

  it(
    "isn't made again, and nothing starts, when Docker can't remove it",
    () => {
      const refused = "Error response from daemon: error while removing network: network supabase_network_tuckaway-qa9 has active endpoints\n";
      const run = dbStart([existing({}), answer(REMOVE, { status: 1, stderr: refused })]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([INSPECT, REMOVE]);
      expect(run.err).toContain(
        `Docker couldn't remove the network ${NETWORK}, which publishes ports on every network, so nothing was started: Error response from daemon: error while removing network`,
      );
    },
    SLOW,
  );

  it(
    "stops everything when Docker can't make it",
    () => {
      const full = "Error response from daemon: all predefined address pools have been fully subnetted\n";
      const run = dbStart([missing, answer(CREATE, { status: 1, stderr: full })]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([INSPECT, CREATE]);
      expect(run.err).toContain(`Docker couldn't make the network ${NETWORK}, so nothing was started: ${full.trim()}`);
    },
    SLOW,
  );
});

// USE-307: a line Docker wrote is repeated with any control character or
// bidi mark escaped and nothing else changed, never in quotes. These call
// ensureNetwork with a stand-in for Docker; the last one runs the script.
describe("Docker's own words, when it refuses", () => {
  type Ran = { status: number | null; stdout: string; stderr: string; error?: NodeJS.ErrnoException };
  const c = (point: number) => String.fromCodePoint(point);
  const failed = (stderr: string): Ran => ({ status: 1, stdout: "", stderr });
  const described = { status: 0, stdout: JSON.stringify([{ Name: NETWORK, Options: {}, Containers: {} }]), stderr: "" };
  const notFound = failed(`Error response from daemon: network ${NETWORK} not found\n`);

  /** Each refusal that repeats Docker's line: Docker's replies in turn, and the message before the line. */
  const PATHS: [string, (reply: Ran) => Ran[], string][] = [
    ["describing the network", (reply) => [reply], "Docker didn't answer, so nothing was started: "],
    ["removing it", (reply) => [described, reply], `Docker couldn't remove the network ${NETWORK}, which publishes ports on every network, so nothing was started: `],
    ["making it", (reply) => [notFound, reply], `Docker couldn't make the network ${NETWORK}, so nothing was started: `],
  ];

  /** ensureNetwork's message, with Docker answering `replies` in turn. */
  function refused(replies: Ran[]) {
    const asked: string[][] = [];
    const message = ensureNetwork(NETWORK, {
      run: (command, args) => {
        asked.push([command, ...args]);
        const reply = replies.shift();
        if (reply === undefined) throw new Error(`unexpected ${command} ${args.join(" ")}`);
        return reply;
      },
      log: () => expect.fail("nothing is made"),
    });
    expect(replies).toEqual([]);
    return { message, asked };
  }

  const USUAL = [
    "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
    `Error response from daemon: error while removing network: network "${NETWORK}" has active endpoints (id: f00d)`,
    "Error response from daemon: all predefined address pools have been fully subnetted",
    `Error: r${c(0xe9)}seau \\ "introuvable" ${c(0x65e5)}${c(0x672c)}`,
  ];

  it.each(PATHS.flatMap(([what, replies, before]) => USUAL.map((line): [string, string, Ran[], string] => [what, line, replies(failed(`${line}\n`)), before])))(
    "repeats Docker's usual line exactly, %s: %j",
    (_, line, replies, before) => {
      expect(refused(replies).message).toBe(`${before}${line}`);
    },
  );

  it.each(PATHS.flatMap(([what, replies, before]) => ODD_CHARACTERS.map((kind): [string, string, OddCharacter, Ran[], string] => [what, kind[0], kind, replies(failed(`Error response from daemon: x${c(kind[1])}[2J\n`)), before])))(
    "escapes a line's character, %s, when it holds %s, and changes nothing else",
    (_, _kind, [, point, hex], replies, before) => {
      const { message } = refused(replies);
      // A newline ends Docker's line, and only its first line is repeated.
      expect(message).toBe(point === 0x0a ? `${before}Error response from daemon: x` : `${before}Error response from daemon: x\\u${hex}[2J`);
      expect(onlyPrintable(String(message))).toBe(true);
    },
  );

  // With no line from Docker, the message repeats Node's error instead.
  it.each(ODD_CHARACTERS)("escapes %s in the error repeated when Docker wrote nothing", (...[, point, hex]) => {
    const error = Object.assign(new Error(`spawnSync docker x${c(point)}[2J`), { code: "EACCES" });
    const { message } = refused([{ status: null, stdout: "", stderr: "", error }]);
    expect(message).toBe(`Docker didn't answer, so nothing was started: spawnSync docker x\\u${hex}[2J`);
    expect(onlyPrintable(String(message))).toBe(true);
  });

  it("repeats Node's usual error, and says when the docker command wasn't found", () => {
    const error = Object.assign(new Error("spawnSync docker EACCES"), { code: "EACCES" });
    expect(refused([{ status: null, stdout: "", stderr: "", error }]).message).toBe("Docker didn't answer, so nothing was started: spawnSync docker EACCES");
    const gone = Object.assign(new Error(`spawnSync docker ENOENT${c(0x1b)}`), { code: "ENOENT" });
    expect(refused([{ status: null, stdout: "", stderr: "", error: gone }]).message).toBe("Docker didn't answer, so nothing was started: the docker command wasn't found");
  });

  it(
    "is what the script prints, and it still exits 1 with nothing started",
    () => {
      const run = dbStart([answer(INSPECT, { status: 1, stderr: `Cannot connect to the Docker daemon at unix:///var/run/docker.sock.${c(0x1b)}[2J${c(0x202e)}\n` })]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([INSPECT]);
      expect(run.err).toBe("Docker didn't answer, so nothing was started: Cannot connect to the Docker daemon at unix:///var/run/docker.sock.\\u001b[2J\\u202e\n");
      expect(onlyPrintable(run.err)).toBe(true);
    },
    SLOW,
  );
});

describe("the start", () => {
  it(
    "names the network to supabase start, and passes the script's own flags on after it",
    () => {
      const flags = ["--exclude", "imgproxy,realtime,studio"];
      const run = dbStart([missing, created, started(flags), ...portsOn("127.0.0.1")], flags);
      expect(run.status).toBe(0);
      expect(run.calls[2]).toEqual([...START, ...flags]);
    },
    SLOW,
  );

  it(
    "uses the repository's CLI in node_modules/.bin when there is one, not the one on PATH",
    () => {
      mkdirSync(path.join(folder, "node_modules", ".bin"), { recursive: true });
      fakeTool(path.join(folder, "node_modules", ".bin", "supabase"), "repository-supabase");
      const run = dbStart([missing, created, started([], 0, "repository-supabase"), ...portsOn("127.0.0.1")]);
      expect(run.status).toBe(0);
      expect(run.calls[2]).toEqual(["repository-supabase", ...START.slice(1)]);
      expect(run.calls.map(([tool]) => tool)).not.toContain("supabase");
    },
    SLOW,
  );

  it(
    "checks the ports afterwards, and says nothing more when they answer only on this computer",
    () => {
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")]);
      expect(run.status).toBe(0);
      expect(run.calls[3]).toEqual(PS);
      expect(run.out).toContain("  Database  54322  this computer only: 127.0.0.1");
      expect(run.out).toContain("Every port answers only on this computer.");
      expect(run.err).toBe("");
    },
    SLOW,
  );

  // The coordinator's decision of 21 December 2026: warn, don't refuse.
  it(
    "warns, and leaves the stack running, when a port answers beyond this computer",
    () => {
      const run = dbStart([missing, created, started(), ...portsOn("*")]);
      expect(run.status).toBe(0);
      expect(run.out).toContain("  Database  54322  beyond this computer: *");
      expect(run.err).toContain("Warning: the stack is running, and others on your network can reach it");
      expect(run.calls.filter(([tool]) => tool === "supabase")).toEqual([START]);
    },
    SLOW,
  );

  // `pnpm backup:drill start` gives this script only its listed variables,
  // and relies on the CLI and Docker getting all four (USE-260). The CLI runs
  // without the app's key, the hosted token and the names that steer Bun and
  // Node (USE-247); this script's own Docker commands get everything.
  it(
    "gives the CLI the script's environment less the names it leaves out, and its own Docker commands the whole of it",
    () => {
      writeFileSync(path.join(folder, ".env.local"), `SUPABASE_SECRET_KEY=${MARKER}\nCONTENT_KEY=${MARKER}\n`);
      writeFileSync(path.join(folder, "supabase", ".env"), `LOCAL_GOOGLE_CLIENT_ID=${MARKER}\nLOCAL_GOOGLE_SECRET=${MARKER}\n`);
      const kept = { DO_NOT_TRACK: "1", DOCKER_HOST: "unix:///made-up/docker.sock", TUCKAWAY_MADE_UP_SETTING: "made-up-value" };
      const left = { SUPABASE_SECRET_KEY: MARKER, SUPABASE_ACCESS_TOKEN: MARKER, bun_env: "production", NODE_OPTIONS: "--no-deprecation" };
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")], [], { ...kept, ...left });
      expect(run.status).toBe(0);

      const cli = run.seen("supabase");
      for (const [name, value] of Object.entries(kept)) expect(cli).toContain(`${name}=${value}`);
      expect(cli.filter((line) => /^(supabase_|node_env=|bun_env=|node_options=)/i.test(line))).toEqual([]);
      const docker = run.seen("docker");
      for (const [name, value] of Object.entries({ ...kept, ...left, NODE_ENV: "test" })) expect(docker).toContain(`${name}=${value}`);
    },
    SLOW,
  );

  it(
    "names the variables it leaves out, and never their values",
    () => {
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")], [], { SUPABASE_SECRET_KEY: MARKER, NODE_OPTIONS: "--no-deprecation" });
      expect(run.status).toBe(0);
      // The harness gives every run NODE_ENV.
      expect(run.out.split("\n")[0]).toBe("Left out of the Supabase CLI's environment, which doesn't need them: NODE_ENV, NODE_OPTIONS, SUPABASE_SECRET_KEY.");
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );

  it(
    "returns a failed start's exit code, and checks nothing",
    () => {
      const run = dbStart([missing, created, started([], 3)]);
      expect(run.status).toBe(3);
      expect(run.calls).toEqual([INSPECT, CREATE, START]);
    },
    SLOW,
  );
});

// USE-247: the check comes first, so a refusal runs no command at all.
describe("a setting that could point the CLI elsewhere", () => {
  it(
    "in an .env file stops the start before any command, naming the file and the variable",
    () => {
      writeFileSync(path.join(folder, "supabase", ".env"), `SUPABASE_PROJECT_ID=${MARKER}\n`);
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([]);
      expect(run.err).toContain(REFUSED);
      expect(run.err).toContain("supabase/.env sets SUPABASE_PROJECT_ID.");
      expect(run.err.trimEnd().split("\n").at(-1)).toBe("Nothing was run.");
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );

  it(
    "in the shell stops the start before any command, and isn't dropped",
    () => {
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")], [], { SUPABASE_PROJECT_ID: MARKER });
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([]);
      expect(run.err).toContain("Your shell sets SUPABASE_PROJECT_ID. Unset it, then run this again.");
      expect(run.err.trimEnd().split("\n").at(-1)).toBe("Nothing was run.");
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );

  it(
    "in Docker's names stops the start, though the script's own Docker commands would use the shell's",
    () => {
      writeFileSync(path.join(folder, ".env"), `export DOCKER_HOST=${MARKER}\n`);
      writeFileSync(path.join(folder, "bunfig.toml"), "");
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([]);
      expect(run.err).toContain(".env sets DOCKER_HOST.");
      expect(run.err).toContain("bunfig.toml is in this checkout's folder");
    },
    SLOW,
  );

  // USE-304: a name that holds a control character or a direction mark is
  // printed in quotes, escaped, and a plain one as it was.
  it.each<[string, PrintedName]>([
    ["only plain characters", { name: "supabase/.env", printed: "supabase/.env" }],
    ...ODD_CHARACTERS.map((kind, index): [string, PrintedName] => [kind[0], oddName(index % 2 === 0 ? ".env.local" : "supabase/.env", kind)]),
  ])(
    "for an .env file whose name holds %s stops the start before any command, and prints the name so that nothing in it acts on the terminal",
    (_, { name, printed }) => {
      writeFileSync(path.join(folder, name), `CONTAINER_HOST=${MARKER}\n`);
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([]);
      expect(run.out).toBe("");
      expect(run.err).toBe(
        `${REFUSED}\n  ${printed} sets CONTAINER_HOST. The Supabase CLI takes every name in this file, so this could point it at another stack, or at another Docker or Podman. Remove it from the file.\nNothing was run.\n`,
      );
      expect(onlyPrintable(run.err)).toBe(true);
    },
    SLOW,
  );

  it.each(ODD_CHARACTERS.filter(([, point]) => [0x1b, 0x07, 0x202e].includes(point)))(
    "for a variable in the shell whose name holds %s stops the start before any command, and prints the name escaped",
    (...kind) => {
      const { name, printed } = oddName("SUPABASE_", kind);
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")], [], { [name]: MARKER });
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([]);
      expect(run.err).toBe(
        `${REFUSED}\n  Your shell sets ${printed}. Unset it, then run this again. The Supabase CLI would take it in place of supabase/config.toml's settings, and this never drops it and carries on: a command meant for another stack would then run on the one this checkout names.\nNothing was run.\n`,
      );
      expect(onlyPrintable(run.err)).toBe(true);
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );
});

// USE-298: --workdir makes the CLI read another folder's config and .env
// files, --stack opens another stack, and a --network-id of the caller's
// could put the stack on a network without the 127.0.0.1 address (po111,
// cc565544). Each is refused before Docker is asked anything; every other
// flag goes on to `supabase start`.
describe("a flag that could point the CLI elsewhere", () => {
  const line = (flags: string) =>
    `\`pnpm db:start\` starts only this checkout's local stack, on the network it makes for it, so it doesn't take ${flags}. Its other flags, such as --exclude, go on to \`supabase start\`.`;

  it.each([
    [["--workdir", MARKER], "--workdir"],
    [[`--workdir=${MARKER}`], "--workdir"],
    [["--stack", MARKER], "--stack"],
    [[`--stack=${MARKER}`], "--stack"],
    [["--network-id", MARKER], "--network-id"],
    [[`--network-id=${MARKER}`], "--network-id"],
    [["--exclude", "studio", "--workdir", MARKER, "--stack", MARKER, "--workdir=x"], "--stack or --workdir"],
    [["--network-id=x", "--exclude", "studio", "--workdir", MARKER, "--network-id", MARKER], "--network-id or --workdir"],
    [["--stack", MARKER, "--workdir", MARKER, "--network-id", MARKER], "--network-id, --stack or --workdir"],
    [["--", "--workdir", MARKER], "--workdir"],
  ])(
    "stops the start for %j before any command, naming only the flag",
    (args, flags) => {
      const run = dbStart([missing, created, started(args), ...portsOn("127.0.0.1")], args);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([]);
      expect(run.out).toBe("");
      expect(run.err).toBe(`${line(flags)}\nNothing was run.\n`);
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );

  it(
    "names the settings first, then the flag, in one refusal",
    () => {
      writeFileSync(path.join(folder, "supabase", ".env"), `SUPABASE_PROJECT_ID=${MARKER}\n`);
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")], ["--workdir", MARKER]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([]);
      const lines = run.err.trimEnd().split("\n");
      expect(lines[0]).toBe(REFUSED);
      expect(lines.slice(-2)).toEqual([line("--workdir"), "Nothing was run."]);
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );

  // USE-304: only NOT_TAKEN's own names are ever printed.
  it.each(ODD_CHARACTERS)("names only NOT_TAKEN's flags when a word holds %s", (...kind) => {
    const odd = String.fromCodePoint(kind[1]);
    const line = notTakenLine([`--workdir${odd}`, `--stack=${odd}`, `--network-id`, odd, `--${odd}stack`]);
    expect(line).toBe(
      "`pnpm db:start` starts only this checkout's local stack, on the network it makes for it, so it doesn't take --network-id or --stack. Its other flags, such as --exclude, go on to `supabase start`.",
    );
  });

  it(
    "passes on a flag that only looks like one of them",
    () => {
      const flags = ["--exclude=--workdir", "--workdirs", "--stacks", "--network-ids", "--exclude=--network-id"];
      const run = dbStart([missing, created, started(flags), ...portsOn("127.0.0.1")], flags);
      expect(run.status).toBe(0);
      expect(run.calls[2]).toEqual([...START, ...flags]);
    },
    SLOW,
  );
});

// Podman's two names, which CLI 3.7.0 uses when Docker doesn't answer
// (USE-247, 6f5e8e9e).
describe("Podman's names in an .env file", () => {
  it.each([
    ["CONTAINER_HOST", ".env.local"],
    ["CONTAINER_CONNECTION", "supabase/.env"],
  ])(
    "stop the start before any command when %s is in %s, naming no value",
    (name, file) => {
      writeFileSync(path.join(folder, file), `${name}=${MARKER}\n`);
      const run = dbStart([missing, created, started(), ...portsOn("127.0.0.1")]);
      expect(run.status).toBe(1);
      expect(run.calls).toEqual([]);
      expect(run.err).toContain(`${file} sets ${name}.`);
      expect(run.err.trimEnd().split("\n").at(-1)).toBe("Nothing was run.");
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );
});

describe("the network's name", () => {
  // N1("network", M_(project_id)) in Supabase CLI 3.7.0's bundle.
  it("is the CLI's own for a project id", () => {
    expect(networkName("tuckaway")).toBe("supabase_network_tuckaway");
    expect(networkName(PROJECT)).toBe(NETWORK);
    expect(networkName("v1.2_beta")).toBe("supabase_network_v1.2_beta");
  });

  it("has one underscore for each run of other characters", () => {
    expect(networkName("My App")).toBe("supabase_network_My_App");
    expect(networkName("a / b:c")).toBe("supabase_network_a_b_c");
    expect(networkName("café ü")).toBe("supabase_network_caf_");
  });

  it("drops leading underscores, dots and hyphens, after replacing", () => {
    expect(networkName("-._app")).toBe("supabase_network_app");
    expect(networkName(" @app")).toBe("supabase_network_app");
  });

  it("cuts the project id at 40 characters, after the rest", () => {
    expect(networkName("x".repeat(45))).toBe(`supabase_network_${"x".repeat(40)}`);
    expect(networkName(`--${"y".repeat(39)} z`)).toBe(`supabase_network_${"y".repeat(39)}_`);
  });
});
