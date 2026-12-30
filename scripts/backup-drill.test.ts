import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ODD_CHARACTERS, oddName, onlyPrintable } from "../tests/odd-names";

import {
  checkDrill,
  childEnvironment,
  CLI,
  DB_START,
  DOCKER_SELECTORS,
  dockerHolds,
  drillTarget,
  envFileProblems,
  FROM_SHELL,
  listBunConfigs,
  listEnvFiles,
  localTargetProblem,
  main,
  readStackConfig,
  ROOT,
  SET_BY_DRILL,
  stackCheck,
  tablePort,
  writtenProjectId,
} from "./backup-drill.mjs";
import { sanitizeProjectId } from "./db-ports.mjs";

// No test here starts, stops or reaches a stack, or runs Docker or the CLI:
// both are a stand-in that records what it was asked. Every config is made
// up, except the repository's own, which is only read.

const REPOSITORY_CONFIG = readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8");

/** A made-up config for the drill's stack, shaped like the repository's. */
const drillConfig = ({ id = "restore-drill", api = "58321", db = "58322" } = {}) =>
  [
    `project_id = "${id}"`,
    "",
    "[api]",
    "enabled = true",
    `port = ${api}`,
    "",
    "[db]",
    `port = ${db}`,
    "shadow_port = 58320",
    "",
    "[db.pooler]",
    "enabled = false",
    "port = 58329",
    "",
    "[studio]",
    "port = 58323",
    "",
  ].join("\n");

const SHARED_ID = 'supabase/config.toml still has the project_id every checkout has, "tuckaway".';
const SHARED_API_PORT = "supabase/config.toml still has port = 54321 in [api], a port of the shared stack (the API on 54321, the database on 54322).";
const SHARED_DB_PORT = "supabase/config.toml still has port = 54322 in [db], a port of the shared stack (the API on 54321, the database on 54322).";
const STOPS = "The drill stops here: nothing was run.";
const LEFT_IN_PLACE =
  "The drill's stack, if one is running, is left as it is, with any accounts restored into it: fix this, then run `pnpm backup:drill stop` again at once.";
/** How a refusal ends: on `stop`, it says the drill's stack is still there. */
const stopsFor = (step: string) => (step === "stop" ? `${STOPS} ${LEFT_IN_PLACE}` : STOPS);
const NOT_OWN = "This checkout's local stack isn't one of its own (README, health check 42):";
const LIST_LINE =
  "The CLI and Docker get only PATH and HOME from this shell, DO_NOT_TRACK=1, and DOCKER_HOST set to the socket checked above (the reasons are in scripts/backup-drill.mjs).";
const STEPS = ["check", "start", "reset", "stop"];

type Ran = { status: number | null; stdout: string; stderr: string; error?: Error & { code?: string } };
type Row = { name: string; project?: string; state?: string };
type Call = { command: string; args: string[]; options?: { cwd?: string; env?: Record<string, string>; stdio?: string; timeout?: number } };

const answered = (lines: string[]): Ran => ({ status: 0, stdout: lines.map((line) => `${line}\n`).join(""), stderr: "" });

/** The socket Docker's current context names, made up. */
const SOCKET = "unix:///made-up/docker.sock";

/**
 * Docker, the CLI and `pnpm db:start`'s script, made up. The CLI's stop
 * removes what carries the stopped project's label, unless `stopLeaves`;
 * `docker network rm` removes a network by name. `docker context inspect`
 * answers `address`: it reads files, so it answers while the daemon is down.
 */
function machine({
  containers = [] as Row[],
  volumes = [] as Row[],
  networks = [] as Row[],
  dockerDown = false,
  cliStatus = 0,
  cliMissing = false,
  stopLeaves = false,
  networkStays = false,
  address = `${SOCKET}\n`,
  contextStatus = 0,
  dockerMissing = false,
} = {}) {
  const calls: Call[] = [];
  const held = { containers: [...containers], volumes: [...volumes], networks: [...networks] };
  const run = (command: string, args: string[], options?: Call["options"]): Ran => {
    calls.push({ command, args, options });
    if (command === CLI) {
      if (cliMissing) return { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawnSync ENOENT"), { code: "ENOENT" }) };
      if (args[0] === "stop" && cliStatus === 0 && !stopLeaves) {
        const id = args[args.indexOf("--project-id") + 1];
        held.containers = held.containers.filter((row) => row.project !== id);
        held.volumes = held.volumes.filter((row) => row.project !== id);
      }
      return { status: cliStatus, stdout: "", stderr: "" };
    }
    if (command === process.execPath && args[0] === DB_START) return { status: cliStatus, stdout: "", stderr: "" };
    if (command !== "docker") throw new Error(`unexpected command ${command}`);
    if (dockerMissing) return { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawnSync docker ENOENT"), { code: "ENOENT" }) };
    if (args[0] === "context") {
      if (args.join(" ") !== "context inspect --format {{ .Endpoints.docker.Host }}") throw new Error(`unexpected docker ${args.join(" ")}`);
      return contextStatus === 0 ? { status: 0, stdout: address, stderr: "" } : { status: contextStatus, stdout: "", stderr: 'context "made-up-marker": context not found\n' };
    }
    if (dockerDown) return { status: 1, stdout: "", stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock.\n" };
    const what = args.slice(0, 2).join(" ");
    if (args[0] === "ps") return answered(held.containers.map((row) => `${row.name}\t${row.project ?? ""}\t${row.state ?? "running"}`));
    if (what === "volume ls") return answered(held.volumes.map((row) => `${row.name}\t${row.project ?? ""}`));
    if (what === "network ls") return answered(held.networks.map((row) => `${row.name}\t${row.project ?? ""}`));
    if (what === "network rm") {
      if (networkStays) return { status: 1, stdout: "", stderr: `Error response from daemon: error while removing network: network ${args[2]} has active endpoints\n` };
      const before = held.networks.length;
      held.networks = held.networks.filter((row) => row.name !== args[2]);
      return before === held.networks.length ? { status: 1, stdout: "", stderr: `Error response from daemon: network ${args[2]} not found\n` } : answered([args[2]]);
    }
    throw new Error(`unexpected docker ${args.join(" ")}`);
  };
  return { calls, run, held };
}

const ENV = { PATH: "/usr/bin:/bin", HOME: "/home/made-up" };
/** What the address check runs with. */
const BARE = { ...ENV, DO_NOT_TRACK: "1" };
/** What every process after it runs with. */
const LISTED = { ...BARE, DOCKER_HOST: SOCKET };

/**
 * A shell with much more in it than the list, other than the Docker
 * variables the drill refuses, each value holding a marker.
 */
const BUSY_SHELL = {
  ...ENV,
  TMPDIR: "/made-up-marker/tmp",
  TERM: "made-up-marker-term",
  NODE_ENV: "made-up-marker",
  BUN_ENV: "made-up-marker",
  BUN_OPTIONS: "--env-file=/made-up-marker.env",
  NODE_OPTIONS: "--require=/made-up-marker.cjs",
  NODE_PATH: "/made-up-marker/node_modules",
  SUPABASE_DB_PORT: "made-up-marker-port",
  supabase_stack: "made-up-marker",
  DOCKER_TLS_VERIFY: "made-up-marker",
  PGHOST: "made-up-marker.example.com",
  OPENAI_API_KEY: "made-up-marker-key",
  S3_HOST: "made-up-marker.example.com",
  HTTPS_PROXY: "http://made-up-marker.example.com:3128",
  path: "/made-up-marker/bin",
  Home: "/made-up-marker/home",
  DO_NOT_TRACK: "0",
  TUCKAWAY_MADE_UP_SETTING: "made-up-marker",
};

function drill(
  argv: string[],
  {
    config = drillConfig() as string | null,
    envFiles = [] as string[],
    bunfigs = [] as string[],
    env = ENV as Record<string, string | undefined>,
    stand = machine(),
    installed = true,
  } = {},
) {
  const out: string[] = [];
  const errors: string[] = [];
  const code = main(argv, {
    config: () => config,
    envFiles: () => envFiles,
    bunConfigs: () => bunfigs,
    env,
    run: stand.run,
    exists: (file: string) => {
      if (file !== CLI) throw new Error(`unexpected file ${file}`);
      return installed;
    },
    log: (line: string) => out.push(line),
    error: (line: string) => errors.push(line),
  });
  return { code, out: out.join("\n"), errors: errors.join("\n"), calls: stand.calls, held: stand.held };
}

const cliCalls = (calls: Call[]) => calls.filter((call) => call.command === CLI);
const startCalls = (calls: Call[]) => calls.filter((call) => call.command === process.execPath);
const dockerCalls = (calls: Call[]) => calls.filter((call) => call.command === "docker").map((call) => call.args.slice(0, 2).join(" "));
const ASK = "context inspect";
const LISTINGS = ["ps --all", "volume ls", "network ls"];

describe("the project id, as Supabase CLI 3.7.0 reads it", () => {
  it.each([
    ["restore-drill", "restore-drill"],
    // The CLI drops leading `_`, `.` and `-`, so these are the shared stack's containers too.
    [".tuckaway", "tuckaway"],
    ["-_.tuckaway", "tuckaway"],
    [" tuckaway", "tuckaway"],
    ["tuck away", "tuck_away"],
    ["drill/one", "drill_one"],
    ["d".repeat(50), "d".repeat(40)],
  ])("takes %j as %j", (written, id) => {
    expect(sanitizeProjectId(written)).toBe(id);
  });

  it.each([
    ['project_id = "restore-drill"', "restore-drill"],
    ["project_id = 'restore-drill'", "restore-drill"],
    ['  project_id   =   "restore-drill"  # the drill', "restore-drill"],
    ['project_id = "-tuckaway"', "-tuckaway"],
  ])("reads %s as written", (line, written) => {
    expect(writtenProjectId(`${line}\n\n[api]\nport = 1\n`)).toBe(written);
  });

  it.each([
    ["none", "[api]\nport = 1\n"],
    ["one inside a table, which isn't the project's", '[api]\nproject_id = "restore-drill"\n'],
    ["one commented out", '# project_id = "restore-drill"\n'],
    ["a quoted key, which the check doesn't read", '"project_id" = "restore-drill"\n'],
  ])("finds no project id in %s", (_, config) => {
    expect(writtenProjectId(config)).toBeNull();
  });
});

describe("the ports", () => {
  it("takes a table's own port, never a port of a table inside it or a commented one", () => {
    const config = "[db.pooler]\nport = 58329\n[db]\nshadow_port = 58320\n# port = 54322\n[ api ]\nport = 58321 # the API\n";
    expect(tablePort(config, "db")).toBeNull();
    expect(tablePort(config, "api")).toBe(58321);
    expect(tablePort(`${config}[db]\nport = 58322\n`, "db")).toBe(58322);
  });

  it.each([['"58322"'], ["58_322"], ['"env(DB_PORT)"'], ["0x1"], [""]])("reads no port from port = %s", (value) => {
    expect(tablePort(`[db]\nport = ${value}\n`, "db")).toBeNull();
  });
});

describe("the check: a stack of its own", () => {
  it("refuses the committed supabase/config.toml, read from the repository: its project id and both ports", () => {
    expect(readStackConfig()).toBe(REPOSITORY_CONFIG);
    expect(stackCheck(REPOSITORY_CONFIG).problems).toEqual([SHARED_ID, SHARED_API_PORT, SHARED_DB_PORT]);
  });

  it("passes the drill's file, with its project id and ports", () => {
    expect(stackCheck(drillConfig())).toEqual({ id: "restore-drill", api: 58321, db: 58322, problems: [] });
  });

  it("refuses a file where only the project id changed, on the ports", () => {
    expect(stackCheck(drillConfig({ api: "54321", db: "54322" })).problems).toEqual([SHARED_API_PORT, SHARED_DB_PORT]);
  });

  it("refuses a file where only the ports changed, on the project id", () => {
    expect(stackCheck(drillConfig({ id: "tuckaway" })).problems).toEqual([SHARED_ID]);
  });

  it.each(["-tuckaway", " tuckaway", ".tuckaway", "Tuckaway", "TUCKAWAY"])("refuses project_id %j, the shared stack to the CLI and Docker", (id) => {
    expect(stackCheck(drillConfig({ id })).problems).toEqual([`supabase/config.toml has project_id ${JSON.stringify(id)}, the same stack as "tuckaway", the project_id every checkout has.`]);
  });

  // USE-307: the id as the checkout writes it follows the rule for a file's
  // name. The CLI drops what it can't use at the start, so each of these is
  // the shared stack. A newline isn't here: it ends the line, and the CLI
  // then reads no id.
  it.each(ODD_CHARACTERS.filter(([, point]) => point !== 0x0a))("refuses a project_id that holds %s, printing it in quotes with the character escaped", (...[, point, hex]) => {
    const id = `${String.fromCodePoint(point)}tuckaway`;
    expect(sanitizeProjectId(id)).toBe("tuckaway");
    const { problems } = stackCheck(drillConfig({ id }));
    expect(problems).toEqual([`supabase/config.toml has project_id "\\u${hex}tuckaway", the same stack as "tuckaway", the project_id every checkout has.`]);
    expect(problems.every(onlyPrintable)).toBe(true);
  });

  it("refuses a project_id with a letter outside ASCII, printing it escaped, as the local stack's check prints a name", () => {
    expect(stackCheck(drillConfig({ id: `${String.fromCodePoint(0xe9)}tuckaway` })).problems).toEqual([
      'supabase/config.toml has project_id "\\u00e9tuckaway", the same stack as "tuckaway", the project_id every checkout has.',
    ]);
  });

  it.each([
    ["an escape", "\\u0074uckaway"],
    ["an env(…)", "env(DRILL_PROJECT_ID)"],
  ])("refuses a project_id written with %s, which the CLI would read as some other id", (_, id) => {
    expect(stackCheck(drillConfig({ id })).problems).toEqual(["supabase/config.toml writes its project_id with an escape or an env(…), so this can't tell which stack it names."]);
  });

  it.each([
    ["no project_id", drillConfig().replace(/^project_id.*$/m, "")],
    ["an empty one", drillConfig({ id: "" })],
    ["one made only of what the CLI drops", drillConfig({ id: "_.-" })],
  ])("refuses %s", (_, config) => {
    const checked = stackCheck(config);
    expect(checked.problems).toEqual(["supabase/config.toml names no project_id, so the CLI would choose one."]);
    expect(checked.id).toBeNull();
  });

  it.each([
    ["no [api] port", drillConfig().replace("port = 58321\n", ""), "api"],
    ["an [api] port written as a string", drillConfig({ api: '"58321"' }), "api"],
    ["no [db] port", drillConfig().replace("port = 58322\n", ""), "db"],
  ])("refuses %s, which can't be told from the shared stack's", (_, config, table) => {
    expect(stackCheck(config).problems).toEqual([`supabase/config.toml has no port written as a number in [${table}], so this can't tell it from the shared stack's.`]);
  });

  it("refuses the shared stack's ports either way round", () => {
    expect(stackCheck(drillConfig({ api: "54322", db: "54321" })).problems).toEqual([
      "supabase/config.toml still has port = 54322 in [api], a port of the shared stack (the API on 54321, the database on 54322).",
      "supabase/config.toml still has port = 54321 in [db], a port of the shared stack (the API on 54321, the database on 54322).",
    ]);
  });
});

describe("the .env files in the checkout", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  /** A made-up checkout holding `files`, with a supabase/ folder, and a folder beside it for what a link leads to. */
  function checkout(files: Record<string, string>) {
    const outside = mkdtempSync(path.join(tmpdir(), "tuckaway-drill-env-"));
    folders.push(outside);
    const root = path.join(outside, "checkout");
    mkdirSync(path.join(root, "supabase", "functions"), { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(path.join(root, file), text);
    return { root, outside, problems: () => envFileProblems(listEnvFiles(root)) };
  }

  const refused = (file: string) => `\`${file}\` is an \`.env\` file. The CLI takes settings from it, whatever the drill passes. Move it out of this checkout.`;

  it("are every file whose name starts with .env, in the checkout's folder and in supabase/, sorted, other than .env.example", () => {
    const made = checkout({
      ".env": "",
      ".env.local": "",
      ".env.test": "",
      ".env.production.local": "",
      ".env.example": "",
      ".envrc": "",
      "env.local": "",
      "supabase/.env.staging": "",
      "supabase/.env": "",
      "supabase/functions/.env": "",
    });
    mkdirSync(path.join(made.root, ".env.d"));

    const listed = [".env", ".env.local", ".env.production.local", ".env.test", ".envrc", "supabase/.env", "supabase/.env.staging"];
    expect(listEnvFiles(made.root)).toEqual(listed);
    // Sorted, whatever order the file system gives.
    expect(listEnvFiles(made.root, (folder) => readdirSync(folder).reverse())).toEqual(listed);
    expect(made.problems()).toEqual(listed.map(refused));
  });

  // On a disk that ignores letter case, as this Mac's does, the CLI opens
  // .ENV.LOCAL as .env.local. On one that doesn't, refusing it costs nothing.
  it("are found in any letter case, other than .env.example in any letter case", () => {
    const made = checkout({ ".ENV.LOCAL": "", ".Env": "", ".ENV.EXAMPLE": "", "supabase/.ENV": "" });

    expect(listEnvFiles(made.root)).toEqual([".ENV.LOCAL", ".Env", "supabase/.ENV"]);
    expect(made.problems()).toEqual([refused(".ENV.LOCAL"), refused(".Env"), refused("supabase/.ENV")]);
  });

  it("are none in a checkout without them", () => {
    expect(listEnvFiles(checkout({}).root)).toEqual([]);
    expect(envFileProblems([])).toEqual([]);
  });

  // USE-307: a name that isn't plain prints as the local stack's check
  // prints it (USE-304), in double quotes, escaped, with no backticks.
  const printed = (name: string) => `${name} is an \`.env\` file. The CLI takes settings from it, whatever the drill passes. Move it out of this checkout.`;

  it.each(ODD_CHARACTERS)("include a file whose name holds %s, which every subcommand names escaped, in both folders, before anything runs", (...kind) => {
    const inRoot = oddName(".env.local", kind);
    const inSupabase = oddName("supabase/.env", kind);
    const made = checkout({ [inRoot.name]: "", [inSupabase.name]: "" });
    expect(listEnvFiles(made.root)).toEqual([inRoot.name, inSupabase.name]);
    for (const step of STEPS) {
      const run = drill([step], { envFiles: listEnvFiles(made.root) });

      expect(run.code).toBe(1);
      expect(run.errors).toBe([NOT_OWN, `  ${printed(inRoot.printed)}`, `  ${printed(inSupabase.printed)}`, stopsFor(step)].join("\n"));
      expect(onlyPrintable(run.errors)).toBe(true);
      expect(run.calls).toEqual([]);
    }
  });

  it("quote a name with a space, a quote, a backslash or a letter outside ASCII, and keep a plain name's backticks", () => {
    expect(envFileProblems([".env copy", '.env"x', ".env\\x", `.env.caf${String.fromCodePoint(0xe9)}`, ".env.qa-1:2$x"])).toEqual([
      printed('".env copy"'),
      printed('".env\\"x"'),
      printed('".env\\\\x"'),
      printed('".env.caf\\u00e9"'),
      refused(".env.qa-1:2$x"),
    ]);
  });

  // The file isn't read: Bun loads every variable in it into the CLI, and the
  // CLI reads it for its file's env(…) values, whatever it sets.
  it.each([
    ["an empty .env", ".env", ""],
    ["a .env.local holding only a comment", ".env.local", "# made-up-marker\n"],
    ["a .env holding only DOCKER_HOST", ".env", "DOCKER_HOST=ssh://made-up-marker-host\n"],
    ["a .env.development setting NODE_OPTIONS", ".env.development", "NODE_OPTIONS=--require=/made-up-marker.cjs\n"],
    ["a .ENV.LOCAL setting OPENAI_API_KEY", ".ENV.LOCAL", "OPENAI_API_KEY=made-up-marker\n"],
    ["a supabase/.env setting S3_HOST", "supabase/.env", "S3_HOST=made-up-marker.example.com\n"],
  ])("include %s, which every subcommand refuses by the file's name, never showing what it holds, before anything runs", (_, file, text) => {
    const made = checkout({ [file]: text });
    for (const step of STEPS) {
      const run = drill([step], { envFiles: listEnvFiles(made.root) });

      expect(run.code).toBe(1);
      expect(run.errors).toBe([NOT_OWN, `  ${refused(file)}`, stopsFor(step)].join("\n"));
      expect(`${run.out}\n${run.errors}`).not.toContain("made-up-marker");
      expect(run.calls).toEqual([]);
    }
  });

  // NODE_ENV is unset while the tests run: these are read only with it, or with BUN_ENV, set.
  it.each([".env.test", ".env.production.local"])("include %s, which the CLI reads only by NODE_ENV or BUN_ENV", (file) => {
    expect(checkout({ [file]: "" }).problems()).toEqual([refused(file)]);
  });

  it("include supabase/.env.staging, a name CLI 3.7.0 doesn't read, in case a later one does", () => {
    expect(checkout({ "supabase/.env.staging": "" }).problems()).toEqual([refused("supabase/.env.staging")]);
  });

  it("include a symbolic link named .env.local, which the CLI reads through the link", () => {
    const made = checkout({});
    writeFileSync(path.join(made.outside, "another-checkout.env"), "");
    symlinkSync(path.join(made.outside, "another-checkout.env"), path.join(made.root, ".env.local"));

    expect(listEnvFiles(made.root)).toEqual([".env.local"]);
    expect(made.problems()).toEqual([refused(".env.local")]);
  });

  it("leave out a link that leads nowhere, which the CLI can't read either", () => {
    const made = checkout({});
    symlinkSync(path.join(made.outside, "gone.env"), path.join(made.root, ".env.local"));
    expect(listEnvFiles(made.root)).toEqual([]);
  });

  it("leave out supabase/functions/.env, which the CLI doesn't read, and a folder named .env.d", () => {
    const made = checkout({ "supabase/functions/.env": "" });
    mkdirSync(path.join(made.root, ".env.d"));
    writeFileSync(path.join(made.root, ".env.d", "local"), "");

    expect(made.problems()).toEqual([]);
  });

  it("leave out the committed .env.example, which names the app's settings and which the CLI never reads", () => {
    expect(readFileSync(new URL("../.env.example", import.meta.url), "utf8")).toMatch(/^SUPABASE_SECRET_KEY=/m);
    expect(listEnvFiles()).not.toContain(".env.example");
  });
});

describe("the checkout's bunfig.toml", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  function checkout() {
    const outside = mkdtempSync(path.join(tmpdir(), "tuckaway-drill-bunfig-"));
    folders.push(outside);
    const root = path.join(outside, "checkout");
    mkdirSync(path.join(root, "supabase"), { recursive: true });
    return { root, outside };
  }

  it("is found in the checkout's folder, in any letter case, and through a link", () => {
    for (const name of ["bunfig.toml", "BUNFIG.TOML"]) {
      const { root } = checkout();
      writeFileSync(path.join(root, name), 'preload = ["./made-up.js"]\n');
      expect(listBunConfigs(root)).toEqual([name]);
    }
    const { root, outside } = checkout();
    writeFileSync(path.join(outside, "made-up-bunfig.toml"), "");
    symlinkSync(path.join(outside, "made-up-bunfig.toml"), path.join(root, "bunfig.toml"));
    expect(listBunConfigs(root)).toEqual(["bunfig.toml"]);
  });

  it("isn't looked for where CLI 3.7.0 reads none: supabase/, a dotted name, a folder, or a link that leads nowhere", () => {
    const { root } = checkout();
    writeFileSync(path.join(root, "supabase", "bunfig.toml"), "");
    writeFileSync(path.join(root, ".bunfig.toml"), "");
    expect(listBunConfigs(root)).toEqual([]);

    const folder = checkout();
    mkdirSync(path.join(folder.root, "bunfig.toml"));
    expect(listBunConfigs(folder.root)).toEqual([]);

    const dangling = checkout();
    symlinkSync(path.join(dangling.outside, "gone.toml"), path.join(dangling.root, "bunfig.toml"));
    expect(listBunConfigs(dangling.root)).toEqual([]);
  });
});

describe("what the drill starts", () => {
  const SHELL_DOCKER = { ...BUSY_SHELL, DOCKER_HOST: "tcp://203.0.113.9:2375" };

  it("gets PATH and HOME from the shell, by their exact names, and DO_NOT_TRACK=1, whatever else the shell sets", () => {
    expect(FROM_SHELL).toEqual(["PATH", "HOME"]);
    expect(SET_BY_DRILL).toEqual({ DO_NOT_TRACK: "1" });
    // Exactly, never the shell's DOCKER_HOST or its DO_NOT_TRACK=0.
    expect(childEnvironment(SHELL_DOCKER)).toEqual(BARE);
  });

  it("gets DOCKER_HOST only as the checked socket, never the shell's", () => {
    expect(childEnvironment(SHELL_DOCKER, SOCKET)).toEqual(LISTED);
  });

  it("goes without PATH or HOME when the shell doesn't set them, rather than get the text undefined", () => {
    expect(childEnvironment({ HOME: "/home/made-up" })).toEqual({ HOME: "/home/made-up", DO_NOT_TRACK: "1" });
    expect(Object.keys(childEnvironment({ PATH: undefined, HOME: undefined }))).toEqual(["DO_NOT_TRACK"]);
  });

  const kinds = (calls: Call[]) => calls.map((call) => (call.command === CLI ? "cli" : call.command === process.execPath ? "db:start" : `docker ${call.args[0]}`));

  it.each([
    ["check", ["docker context", "docker ps", "docker volume", "docker network"]],
    ["start", ["docker context", "docker ps", "docker volume", "docker network", "db:start"]],
    ["reset", ["docker context", "cli"]],
    ["stop", ["docker context", "cli", "docker network", "docker ps", "docker volume", "docker network"]],
  ])("under %s: the address check gets the list without DOCKER_HOST, and every later process the list with the checked socket", (step, expected) => {
    // Docker's answer, trimmed, is what every later process gets.
    const run = drill([step], { env: BUSY_SHELL, stand: machine({ address: `  ${SOCKET}  \n` }) });

    expect(run.code).toBe(0);
    expect(kinds(run.calls)).toEqual(expected);
    const [ask, ...later] = run.calls;
    expect(ask).toEqual({ command: "docker", args: ["context", "inspect", "--format", "{{ .Endpoints.docker.Host }}"], options: { env: BARE } });
    // Exactly: toMatchObject would pass an environment with more in it.
    for (const call of later) expect(call.options?.env).toEqual(LISTED);
  });

  it.each(STEPS)("under %s: says the list once, with no address, and none of the shell's other names or values", (step) => {
    const run = drill([step], { env: BUSY_SHELL });
    const said = `${run.out}\n${run.errors}`;

    expect(run.code).toBe(0);
    expect(run.out.split("\n").filter((line) => line === LIST_LINE)).toHaveLength(1);
    for (const name of ["PATH", "HOME", "DO_NOT_TRACK", "DOCKER_HOST"]) expect(LIST_LINE).toContain(name);
    expect(said).not.toMatch(/made-up|TUCKAWAY_MADE_UP_SETTING|unix:|docker\.sock/);
  });
});

describe("the shell's Docker variables", () => {
  it.each(STEPS.flatMap((step) => DOCKER_SELECTORS.map((name) => [step, name])))("%s refuses while the shell sets %s, before Docker is asked anything", (step, name) => {
    const run = drill([step], { env: { ...ENV, [name]: "ssh://made-up-user:made-up-marker@made-up-host" } });

    expect(run.code).toBe(1);
    expect(run.errors).toBe(
      `This shell sets ${name}. Unset it, then run this again. The drill uses Docker's current context, and checks that it's a socket on this computer.\n${stopsFor(step)}`,
    );
    expect(run.out).toBe("");
    expect(run.calls).toEqual([]);
  });

  it("are named together, after the checkout's own problems", () => {
    const run = drill(["check"], { config: REPOSITORY_CONFIG, env: { ...ENV, DOCKER_HOST: "made-up-marker", DOCKER_CONFIG: "/made-up-marker" } });

    expect(run.errors).toBe(
      [
        NOT_OWN,
        `  ${SHARED_ID}`,
        `  ${SHARED_API_PORT}`,
        `  ${SHARED_DB_PORT}`,
        "This shell sets DOCKER_HOST and DOCKER_CONFIG. Unset them, then run this again. The drill uses Docker's current context, and checks that it's a socket on this computer.",
        STOPS,
      ].join("\n"),
    );
    expect(run.calls).toEqual([]);
  });

  it("pass when set to nothing, which Docker takes as unset", () => {
    const run = drill(["check"], { env: { ...ENV, DOCKER_HOST: "", DOCKER_CONTEXT: "", DOCKER_CONFIG: "" } });

    expect(run.code).toBe(0);
    expect(run.calls[0].options?.env).toEqual(BARE);
    expect(run.calls.at(-1)?.options?.env).toEqual(LISTED);
  });
});

describe("Docker's current context", () => {
  it.each(STEPS.flatMap((step) => [SOCKET, "unix:///made-up/new-place/engine.sock"].map((address) => [step, address])))(
    "%s runs on %s, whatever the context is called and wherever its socket is",
    (step, address) => {
      const run = drill([step], { stand: machine({ address: `${address}\n` }) });

      expect(run.code).toBe(0);
      expect(run.calls[0]).toMatchObject({ command: "docker", args: ["context", "inspect", "--format", "{{ .Endpoints.docker.Host }}"] });
      expect(run.calls.slice(1).map((call) => call.options?.env?.DOCKER_HOST)).toEqual(run.calls.slice(1).map(() => address));
    },
  );

  it("is said to be a socket on this computer by check", () => {
    const run = drill(["check"]);
    expect(run.out).toBe(
      [
        "The drill's stack: project_id restore-drill, the API on 58321 and the database on 58322.",
        "Docker's current context is a socket on this computer.",
        LIST_LINE,
        "No other local stack is running.",
      ].join("\n"),
    );
  });

  const elsewhere = (scheme: string) =>
    `Docker's current context reaches its daemon through ${scheme}, not a socket on this computer. The drill runs only on this computer's Docker (README, health check 42).`;
  const unclear = "Docker's current context gives a `unix` address that isn't one path to a socket on this computer. The drill runs only on this computer's Docker (README, health check 42).";
  const answers = [
    ["an ssh:// address", "ssh://made-up-user:made-up-secret@made-up-host", elsewhere("`ssh`")],
    ["a tcp:// address", "tcp://203.0.113.7:2376", elsewhere("`tcp`")],
    ["a Windows pipe", "npipe:////./pipe/docker_engine", elsewhere("`npipe`")],
    ["fd://", "fd://", elsewhere("`fd`")],
    ["an empty answer", "", elsewhere("an address with no scheme")],
    ["<no value>", "<no value>", elsewhere("an address with no scheme")],
    ["an address with no scheme", "made-up-host:2375", elsewhere("an address with no scheme")],
    ["two lines, the first a socket", "unix:///made-up/one.sock\nunix:///made-up/two.sock", unclear],
    ["a socket with a space in its path", "unix:///made-up/two words.sock", unclear],
    ["a unix:// address without a whole path", "unix://made-up.sock", unclear],
  ];

  it.each(STEPS.flatMap((step) => answers.map(([what, address, said]) => [step, what, address, said])))(
    "%s stops on %s, naming only its scheme, before anything else runs",
    (step, _, address, said) => {
      const run = drill([step], { stand: machine({ address: `${address}\n` }) });

      expect(run.code).toBe(1);
      expect(run.errors).toBe(`${said} ${stopsFor(step)}`);
      expect(run.out).toBe("");
      expect(run.errors).not.toMatch(/made-up|203\.0\.113|docker_engine|no value|2375|2376/);
      expect(run.calls).toHaveLength(1);
    },
  );

  it.each(STEPS)("%s stops, running nothing else, when docker isn't found or fails", (step) => {
    for (const stand of [machine({ dockerMissing: true }), machine({ contextStatus: 1 })]) {
      const run = drill([step], { stand });

      expect(run.code).toBe(1);
      expect(run.errors).toBe(
        "Docker didn't answer, so this can't check that its current context is a socket on this computer. Check that Docker Desktop is running, and that `docker context ls` marks its context with `*`, then run this again. " +
          stopsFor(step),
      );
      expect(run.calls).toHaveLength(1);
    }
  });
});

describe("what Docker holds of the drill's project id", () => {
  it("finds it by the CLI's label and by the names the CLI gives, and names the other stacks running", () => {
    const stand = machine({
      containers: [
        { name: "supabase_db_restore-drill", project: "restore-drill", state: "exited" },
        { name: "renamed", project: "restore-drill" },
        { name: "supabase_db_tuckaway", project: "tuckaway" },
        { name: "supabase_db_tuckaway-qa1", project: "tuckaway-qa1" },
        { name: "supabase_db_stopped", project: "stopped", state: "exited" },
        { name: "unrelated" },
      ],
      volumes: [{ name: "supabase_db_restore-drill" }, { name: "supabase_db_tuckaway", project: "tuckaway" }],
      networks: [{ name: "supabase_network_restore-drill" }, { name: "bridge" }],
    });

    expect(dockerHolds("restore-drill", stand.run)).toEqual({
      containers: ["supabase_db_restore-drill", "renamed"],
      volumes: ["supabase_db_restore-drill"],
      networks: ["supabase_network_restore-drill"],
      others: ["tuckaway", "tuckaway-qa1"],
    });
    expect(dockerCalls(stand.calls)).toEqual(LISTINGS);
  });

  it("is unknown when Docker doesn't answer", () => {
    expect(dockerHolds("restore-drill", machine({ dockerDown: true }).run)).toBeNull();
  });
});

describe("pnpm backup:drill", () => {
  it.each([[[]], [["go"]], [["start", "--db-url", "postgresql://postgres@127.0.0.1:54322/postgres"]], [["stop", "--all"]]])("takes one subcommand and nothing else: %j", (argv) => {
    const run = drill(argv);
    expect(run.code).toBe(1);
    expect(run.errors).toBe("Usage: pnpm backup:drill <check|start|reset|stop> (README, health check 42)");
    expect(run.calls).toEqual([]);
  });

  it.each(STEPS)("%s refuses the committed supabase/config.toml before it runs anything", (step) => {
    const run = drill([step], { config: REPOSITORY_CONFIG });

    expect(run.code).toBe(1);
    expect(run.errors).toBe([NOT_OWN, `  ${SHARED_ID}`, `  ${SHARED_API_PORT}`, `  ${SHARED_DB_PORT}`, stopsFor(step)].join("\n"));
    expect(run.calls).toEqual([]);
  });

  it.each(STEPS)("%s refuses a checkout with a bunfig.toml before it runs anything", (step) => {
    const run = drill([step], { bunfigs: ["BUNFIG.TOML"] });

    expect(run.code).toBe(1);
    expect(run.errors).toBe(
      [
        NOT_OWN,
        "  BUNFIG.TOML is in this checkout's folder: the Bun the CLI is built with reads it, and its preload could set SUPABASE_* variables inside the CLI. Move it out of this checkout.",
        stopsFor(step),
      ].join("\n"),
    );
    expect(run.calls).toEqual([]);
  });

  // USE-307: the name is always bunfig.toml in some letter case, but it is
  // printed by the same rule as any other.
  it.each(ODD_CHARACTERS)("names a bunfig.toml given with %s in its name escaped", (...kind) => {
    const { name, printed } = oddName("bunfig.toml", kind);
    const run = drill(["check"], { bunfigs: [name] });

    expect(run.code).toBe(1);
    expect(run.errors).toBe(
      [
        NOT_OWN,
        `  ${printed} is in this checkout's folder: the Bun the CLI is built with reads it, and its preload could set SUPABASE_* variables inside the CLI. Move it out of this checkout.`,
        stopsFor("check"),
      ].join("\n"),
    );
    expect(onlyPrintable(run.errors)).toBe(true);
  });

  it("refuses a project_id holding ESC on the shared stack, escaped, and runs nothing", () => {
    const run = drill(["check"], { config: drillConfig({ id: `${String.fromCodePoint(0x1b)}tuckaway` }) });

    expect(run.code).toBe(1);
    expect(run.errors).toBe(
      [NOT_OWN, '  supabase/config.toml has project_id "\\u001btuckaway", the same stack as "tuckaway", the project_id every checkout has.', stopsFor("check")].join("\n"),
    );
    expect(run.calls).toEqual([]);
  });

  it.each(STEPS)("%s refuses a checkout with no supabase/config.toml", (step) => {
    const run = drill([step], { config: null });
    expect(run.code).toBe(1);
    expect(run.errors).toBe(`This checkout has no supabase/config.toml. ${stopsFor(step)}`);
    expect(run.calls).toEqual([]);
  });

  describe("check", () => {
    it("prints the drill's project id and ports, and only asks Docker for its address and what it holds", () => {
      const run = drill(["check"]);

      expect(run.code).toBe(0);
      expect(run.out).toContain("The drill's stack: project_id restore-drill, the API on 58321 and the database on 58322.");
      expect(run.errors).toBe("");
      expect(dockerCalls(run.calls)).toEqual([ASK, ...LISTINGS]);
      expect(cliCalls(run.calls)).toEqual([]);
    });

    it("warns about other running stacks, naming them, and passes", () => {
      const run = drill(["check"], { stand: machine({ containers: [{ name: "supabase_db_tuckaway", project: "tuckaway" }, { name: "supabase_kong_tuckaway-qa1", project: "tuckaway-qa1" }] }) });

      expect(run.code).toBe(0);
      expect(run.errors).toBe(
        "Warning: other local stacks are running: tuckaway, tuckaway-qa1. Health check 42 runs the drill only while no coding agent works on this computer: whatever runs here can reach the drill's stack until `pnpm backup:drill stop`.",
      );
    });

    // USE-307: the names come from Docker's labels, and are repeated as a
    // line from Docker is: any control character or bidi mark escaped,
    // nothing else changed, no quotes. A newline in a label splits Docker's
    // row, which then names no running stack.
    it.each(ODD_CHARACTERS.filter(([, point]) => point !== 0x0a))("warns about another running stack whose name holds %s, with the character escaped", (...[, point, hex]) => {
      const project = `tuckaway-qa${String.fromCodePoint(point)}[2J`;
      const run = drill(["check"], { stand: machine({ containers: [{ name: "supabase_db_x", project }, { name: "supabase_db_y", project: `r${String.fromCodePoint(0xe9)}seau "y"` }] }) });

      expect(run.code).toBe(0);
      expect(run.errors).toBe(
        `Warning: other local stacks are running: r${String.fromCodePoint(0xe9)}seau "y", tuckaway-qa\\u${hex}[2J. Health check 42 runs the drill only while no coding agent works on this computer: whatever runs here can reach the drill's stack until \`pnpm backup:drill stop\`.`,
      );
      expect(run.errors).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u);
    });
  });

  describe("start", () => {
    it("starts the stack with `pnpm db:start`'s script from this checkout, with no other argument and only the listed variables", () => {
      const run = drill(["start"], { env: BUSY_SHELL });

      expect(run.code).toBe(0);
      expect(dockerCalls(run.calls)).toEqual([ASK, ...LISTINGS]);
      expect(cliCalls(run.calls)).toEqual([]);
      const [start] = startCalls(run.calls);
      expect(startCalls(run.calls)).toHaveLength(1);
      expect(start.args).toEqual([path.join(ROOT, "scripts", "db-start.mjs")]);
      expect(start.options).toMatchObject({ cwd: ROOT, stdio: "inherit" });
      // Exactly, since toMatchObject would pass an environment with more in it.
      expect(start.options?.env).toEqual(LISTED);
      expect(run.out).toContain(LIST_LINE);
      expect(run.out).not.toContain("made-up");
    });

    it.each([
      ["a container with the drill's label", { containers: [{ name: "renamed", project: "restore-drill", state: "exited" }] }, "1 container"],
      ["a volume with the drill's name", { volumes: [{ name: "supabase_db_restore-drill" }] }, "1 volume"],
      [
        "both",
        { containers: [{ name: "supabase_db_restore-drill", project: "restore-drill" }], volumes: [{ name: "supabase_db_restore-drill", project: "restore-drill" }, { name: "supabase_storage_restore-drill" }] },
        "1 container and 2 volumes",
      ],
    ])("refuses while %s is left, before it starts anything", (_, held, counted) => {
      const run = drill(["start"], { stand: machine(held) });

      expect(run.code).toBe(1);
      expect(run.errors).toBe(
        `Docker still holds ${counted} with project_id restore-drill, left by an earlier drill, which may hold real accounts, or by another stack with that id. Run \`pnpm backup:drill stop\` first. ` +
          "`docker ps -a --filter label=com.supabase.cli.project=restore-drill` and `docker volume ls --filter label=com.supabase.cli.project=restore-drill` list them. " +
          STOPS,
      );
      expect(startCalls(run.calls)).toEqual([]);
    });

    it("refuses when Docker doesn't answer, before it starts anything", () => {
      const run = drill(["start"], { stand: machine({ dockerDown: true }) });
      expect(run.code).toBe(1);
      expect(run.errors).toBe(`Docker didn't answer, so this can't check that nothing of an earlier drill is left. Start Docker, then run this again. ${STOPS}`);
      expect(startCalls(run.calls)).toEqual([]);
    });

    it("only warns about other running stacks, and starts", () => {
      const run = drill(["start"], { stand: machine({ containers: [{ name: "supabase_db_tuckaway", project: "tuckaway" }] }) });
      expect(run.code).toBe(0);
      expect(run.errors).toContain("Warning: other local stacks are running: tuckaway.");
      expect(startCalls(run.calls).map((call) => call.args)).toEqual([[DB_START]]);
    });

    it("says to stop the drill's stack when the start fails", () => {
      const failed = drill(["start"], { stand: machine({ cliStatus: 1 }) });
      expect(failed.code).toBe(1);
      expect(failed.errors).toBe("`pnpm db:start` failed. Run `pnpm backup:drill stop` before anything else.");
    });

    // `pnpm db:start`'s script runs any `supabase` on PATH when the
    // repository's isn't installed, which CI needs and the drill must not use.
    it("starts nothing while the repository's CLI isn't installed", () => {
      const missing = drill(["start"], { installed: false });
      expect(missing.code).toBe(1);
      expect(missing.errors).toBe(`The repository's Supabase CLI isn't installed in this checkout: run \`pnpm install\` first. ${STOPS}`);
      expect(startCalls(missing.calls)).toEqual([]);
    });
  });

  describe("reset", () => {
    it("runs `db reset` only, with the listed variables, and asks Docker only for its address", () => {
      const run = drill(["reset"], { env: { ...ENV, SUPABASE_STACK: "made-up", NODE_OPTIONS: "--require=/made-up.cjs" } });

      expect(run.code).toBe(0);
      expect(run.calls).toHaveLength(2);
      expect(dockerCalls(run.calls)).toEqual([ASK]);
      expect(run.calls[1]).toMatchObject({ command: CLI, args: ["db", "reset"], options: { cwd: ROOT } });
      expect(run.calls[1].options?.env).toEqual(LISTED);
    });

    it("fails when the CLI does, and says to install when it isn't there", () => {
      const run = drill(["reset"], { stand: machine({ cliStatus: 1 }) });
      expect(run.code).toBe(1);
      expect(run.errors).toBe("`supabase db reset` failed.");

      const missing = drill(["reset"], { stand: machine({ cliMissing: true }) });
      expect(missing.code).toBe(1);
      expect(missing.errors).toBe("The repository's Supabase CLI isn't installed in this checkout: run `pnpm install` first.");
    });
  });

  describe("stop", () => {
    const drillStack = () => ({
      containers: [
        { name: "supabase_db_restore-drill", project: "restore-drill" },
        { name: "supabase_kong_restore-drill", project: "restore-drill" },
      ],
      volumes: [{ name: "supabase_db_restore-drill", project: "restore-drill" }],
      networks: [{ name: "supabase_network_restore-drill" }],
    });

    it("stops the checked project id without its data, removes its network, and shows nothing is left", () => {
      const run = drill(["stop"], { env: { ...ENV, SUPABASE_PROJECT_ID: "tuckaway" }, stand: machine(drillStack()) });

      expect(run.code).toBe(0);
      expect(run.calls.map((call) => (call.command === CLI ? `supabase ${call.args.join(" ")}` : `docker ${call.args.slice(0, 3).join(" ")}`))).toEqual([
        "docker context inspect --format",
        "supabase stop --no-backup --project-id restore-drill",
        "docker network rm supabase_network_restore-drill",
        "docker ps --all --format",
        "docker volume ls --format",
        "docker network ls --format",
      ]);
      expect(cliCalls(run.calls)[0].options?.env).toEqual(LISTED);
      expect(run.out).toContain("Nothing of the drill's stack is left: no container, volume or network with project_id restore-drill.");
      expect(run.held).toEqual({ containers: [], volumes: [], networks: [] });
    });

    it("counts a network that is already gone as removed", () => {
      const run = drill(["stop"], { stand: machine({ ...drillStack(), networks: [] }) });
      expect(run.code).toBe(0);
      expect(run.out).toContain("Nothing of the drill's stack is left");
    });

    it("fails, counting what is left, when the stop leaves something", () => {
      const run = drill(["stop"], { stand: machine({ ...drillStack(), stopLeaves: true, cliStatus: 1 }) });

      expect(run.code).toBe(1);
      expect(run.errors).toBe(
        [
          "`supabase stop --no-backup --project-id restore-drill` failed.",
          "Docker still holds 2 containers and 1 volume with project_id restore-drill, which may hold real accounts. Run `pnpm backup:drill stop` again, and if they stay, remove them with Docker. " +
            "`docker ps -a --filter label=com.supabase.cli.project=restore-drill`, `docker volume ls --filter label=com.supabase.cli.project=restore-drill` and `docker network ls --filter name=supabase_network_restore-drill` list them.",
        ].join("\n"),
      );
    });

    it("fails when the network stays, as when something is still on it", () => {
      const run = drill(["stop"], { stand: machine({ ...drillStack(), networkStays: true }) });

      expect(run.code).toBe(1);
      expect(run.held.containers).toEqual([]);
      expect(run.errors).toBe(
        "Docker still holds 1 network with project_id restore-drill. Run `pnpm backup:drill stop` again, and if they stay, remove them with Docker. " +
          "`docker ps -a --filter label=com.supabase.cli.project=restore-drill`, `docker volume ls --filter label=com.supabase.cli.project=restore-drill` and `docker network ls --filter name=supabase_network_restore-drill` list them.",
      );
    });

    it("fails when Docker doesn't answer afterwards, since it can't show that nothing is left", () => {
      const run = drill(["stop"], { stand: machine({ dockerDown: true }) });
      expect(run.code).toBe(1);
      expect(run.errors).toBe("Docker didn't answer, so this can't show that nothing of the drill's stack is left. Run `pnpm backup:drill stop` again.");
    });
  });

  it("never gives the CLI an argument that names another target", () => {
    const calls = ["check", "start", "reset", "stop"].flatMap((step) => drill([step]).calls);
    const args = [...cliCalls(calls), ...startCalls(calls)].flatMap((call) => call.args);

    expect(cliCalls(calls).map((call) => call.args[0])).toEqual(["db", "stop"]);
    expect(startCalls(calls).map((call) => call.args)).toEqual([[DB_START]]);
    for (const flag of ["--db-url", "--linked", "--remote", "--stack", "--workdir", "--all"]) expect(args.some((arg) => arg.startsWith(flag))).toBe(false);
  });
});

describe("a restore target on this computer (the restore tool's check)", () => {
  const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
  const DRILL_DB = "postgresql://postgres:postgres@127.0.0.1:58322/postgres";
  const DRILL_API = "http://127.0.0.1:58321";
  const HOSTED_DB = "postgresql://postgres@db.example.com:5432/postgres";
  const HOSTED_API = "https://new-ref.example.com";
  const problem = (db: string | undefined, api: string | undefined, config: string | null = drillConfig()) =>
    localTargetProblem({ db, api, local: LOOPBACK, config: () => config });
  /** A config reader that fails the test if it is called. */
  const unread = () => {
    throw new Error("supabase/config.toml was read");
  };

  it("accepts the checkout's own stack, at the ports its file names", () => {
    expect(problem(DRILL_DB, DRILL_API)).toBeNull();
    expect(problem("postgresql://postgres:postgres@localhost:58322/postgres", "http://[::1]:58321")).toBeNull();
  });

  it("leaves a hosted target, an address that isn't one, and --list's none to the tool's other checks, without reading the file", () => {
    expect(localTargetProblem({ db: HOSTED_DB, api: HOSTED_API, local: LOOPBACK, config: unread })).toBeNull();
    expect(localTargetProblem({ db: "not an address", api: DRILL_API, local: LOOPBACK, config: unread })).toBeNull();
    expect(localTargetProblem({ db: undefined, api: undefined, local: LOOPBACK, config: unread })).toBeNull();
  });

  it.each([
    ["--db at 54322 here", "postgresql://postgres:postgres@127.0.0.1:54322/postgres", DRILL_API, "--db is at port 54322"],
    ["--db at 54322 on this computer written another way", "postgresql://postgres:postgres@127.1:54322/postgres", HOSTED_API, "--db is at port 54322"],
    ["--db at 54322 on every interface", "postgresql://postgres:postgres@0.0.0.0:54322/postgres", HOSTED_API, "--db is at port 54322"],
    ["--db at 54322 on another host", "postgresql://postgres@db.example.com:54322/postgres", HOSTED_API, "--db is at port 54322"],
    ["--api at 54321 on another host", HOSTED_DB, "https://new-ref.example.com:54321", "--api is at port 54321"],
    ["--db at the API's shared port", "postgresql://postgres@db.example.com:54321/postgres", HOSTED_API, "--db is at port 54321"],
  ])("refuses the shared stack's ports on any host: %s", (_, db, api, start) => {
    const said = problem(db, api, null);
    expect(said).toBe(`${start}, a port of the shared local stack, which a restore never loads into, whatever the host.`);
  });

  it.each([
    ["--db here and --api hosted", DRILL_DB, HOSTED_API, "--db is on this computer and --api isn't."],
    ["--db hosted and --api here", HOSTED_DB, DRILL_API, "--api is on this computer and --db isn't."],
  ])("refuses %s", (_, db, api, start) => {
    expect(problem(db, api)).toBe(`${start} A restore goes either to this checkout's own local stack, with both on this computer, or to a hosted project, with neither.`);
  });

  it("refuses the drill's addresses with the committed file, naming every problem", () => {
    expect(problem(DRILL_DB, DRILL_API, REPOSITORY_CONFIG)).toBe(
      `--db and --api are on this computer, and this checkout's local stack isn't one of its own: ${SHARED_ID} ${SHARED_API_PORT} ${SHARED_DB_PORT}`,
    );
  });

  it.each([
    ["--db at another port", "postgresql://postgres:postgres@127.0.0.1:58399/postgres", DRILL_API],
    ["--db with no port", "postgresql://postgres:postgres@127.0.0.1/postgres", DRILL_API],
    ["--api with no port", DRILL_DB, "http://127.0.0.1"],
    ["the two ports swapped", "postgresql://postgres:postgres@127.0.0.1:58321/postgres", "http://127.0.0.1:58322"],
  ])("refuses %s, naming the file's own ports", (_, db, api) => {
    expect(problem(db, api)).toBe("--db and --api must be this checkout's own local stack, at the ports its supabase/config.toml names: the database on 58322 and the API on 58321.");
  });

  it("refuses a target here when the checkout has no supabase/config.toml", () => {
    expect(problem(DRILL_DB, DRILL_API, null)).toBe("--db and --api are on this computer, and this checkout has no supabase/config.toml to say which local stack is its own.");
  });

  it("never puts an address in what it says", () => {
    const said = [
      problem("postgresql://postgres:made-up-password@db.example.com:54322/postgres", HOSTED_API),
      problem(DRILL_DB, HOSTED_API),
      problem("postgresql://postgres:made-up-password@127.0.0.1:58399/postgres", DRILL_API),
      problem(DRILL_DB, DRILL_API, REPOSITORY_CONFIG),
    ].join("\n");
    expect(said).not.toMatch(/made-up-password|example\.com|127\.0\.0\.1|postgres/);
  });
});

describe("the stack `pnpm backup:restore --drill` loads into", () => {
  const NOTHING_LOADED = "Nothing was loaded.";
  const NOT_RUNNING = `The drill's stack must be running, with every port answering only on this computer: \`pnpm backup:drill start\`, then \`pnpm backup:drill reset\`. ${NOTHING_LOADED}`;
  const KEY = "made-up-marker-secret-key";

  /** The drill's stack running, on a Mac: Docker's list, lsof's, and the CLI's status, whose answer holds the stack's keys. */
  function running({ address = "127.0.0.1", ids = ["c1"], status = { status: 0, stdout: JSON.stringify({ API_URL: "http://127.0.0.1:58321", SERVICE_ROLE_KEY: KEY }), stderr: "" } as Ran, ...held }: { address?: string; ids?: string[]; status?: Ran } & Parameters<typeof machine>[0] = {}) {
    const stand = machine(held);
    const container = { Name: "/supabase_db_restore-drill", Config: { Labels: { "com.supabase.cli.project": "restore-drill" } }, NetworkSettings: { Ports: { "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "58322" }] } } };
    const run = (command: string, args: string[], options?: Call["options"]): Ran => {
      const line = [command, ...args].join(" ");
      const answer: Record<string, Ran> = {
        "docker ps --quiet --filter label=com.supabase.cli.project=restore-drill": answered(ids),
        "docker container inspect c1": answered([JSON.stringify([container])]),
        "lsof -nP -iTCP -sTCP:LISTEN": answered([`com.docke 1 kim 1u IPv4 0x1 0t0 TCP ${address}:58322 (LISTEN)`]),
        [`${CLI} status -o json`]: status,
      };
      if (!(line in answer)) return stand.run(command, args, options);
      stand.calls.push({ command, args, options });
      return answer[line];
    };
    return { calls: stand.calls, run };
  }
  const target = (stand: ReturnType<typeof running>, more: Parameters<typeof drillTarget>[0] = {}) =>
    drillTarget({ platform: "darwin", kernel: "27", config: () => drillConfig(), envFiles: () => [], bunConfigs: () => [], env: ENV, run: stand.run, ...more });

  it("is the checkout's own, by the ports its supabase/config.toml names, with the CLI's secret key", () => {
    const stand = running();

    expect(target(stand, { env: BUSY_SHELL })).toEqual({ id: "restore-drill", db: "postgresql://postgres:postgres@127.0.0.1:58322/postgres", api: "http://127.0.0.1:58321", secretKey: KEY });
    // The address check first, then everything with the listed variables only.
    expect(stand.calls[0].args.slice(0, 2).join(" ")).toBe(ASK);
    expect(stand.calls[0].options?.env).toEqual(BARE);
    for (const call of stand.calls.slice(1)) expect(call.options?.env).toEqual(LISTED);
    // It is read into this process, never printed by the CLI itself.
    expect(cliCalls(stand.calls)).toMatchObject([{ args: ["status", "-o", "json"], options: { cwd: ROOT, stdio: "pipe" } }]);
  });

  it("passes the restore tool's own check of a target on this computer", () => {
    const { db, api } = target(running()) as { db: string; api: string };
    expect(localTargetProblem({ db, api, local: new Set(["127.0.0.1"]), config: () => drillConfig() })).toBeNull();
  });

  it.each([
    ["the committed supabase/config.toml", { config: () => REPOSITORY_CONFIG }, SHARED_ID],
    ["no supabase/config.toml", { config: () => null }, "This checkout has no supabase/config.toml."],
    ["a .env file", { envFiles: () => [".env.local"] }, ".env.local"],
    ["a bunfig.toml", { bunConfigs: () => ["bunfig.toml"] }, "bunfig.toml is in this checkout's folder"],
    ["a shell that sets DOCKER_HOST", { env: { ...ENV, DOCKER_HOST: "tcp://made-up-marker:2375" } }, "This shell sets DOCKER_HOST."],
  ])("refuses %s, before it runs anything", (_, more, said) => {
    const stand = running();
    const { refusal } = target(stand, more) as { refusal: string };

    expect(refusal).toContain(said);
    expect(refusal.endsWith(NOTHING_LOADED)).toBe(true);
    expect(refusal).not.toContain("made-up-marker");
    expect(stand.calls).toEqual([]);
  });

  it("refuses a Docker that isn't on this computer, and asks it nothing", () => {
    const stand = running({ address: "127.0.0.1" });
    const remote = { ...stand, run: (command: string, args: string[], options?: Call["options"]) => (args[0] === "context" ? answered(["ssh://made-up-marker"]) : stand.run(command, args, options)) };
    const { refusal } = target(remote) as { refusal: string };

    expect(refusal.endsWith(NOTHING_LOADED)).toBe(true);
    expect(refusal).not.toContain("made-up-marker");
    expect(stand.calls).toEqual([]);
  });

  it.each([
    ["answers beyond this computer", { address: "*" }, "58322  beyond this computer"],
    ["isn't running", { ids: [] }, "no local stack is running for project id restore-drill"],
  ])("refuses a stack that %s, and doesn't ask the CLI for its key", (_, how, said) => {
    const stand = running(how);
    const { refusal } = target(stand) as { refusal: string };

    expect(refusal).toContain(said);
    expect(refusal.endsWith(NOT_RUNNING)).toBe(true);
    expect(cliCalls(stand.calls)).toEqual([]);
  });

  it.each([
    ["fails", { status: 1, stdout: KEY, stderr: KEY }],
    ["says something else", { status: 0, stdout: `not JSON ${KEY}`, stderr: "" }],
    ["gives no secret key", { status: 0, stdout: JSON.stringify({ ANON_KEY: KEY }), stderr: "" }],
    ["gives an empty one", { status: 0, stdout: JSON.stringify({ SERVICE_ROLE_KEY: "", ANON_KEY: KEY }), stderr: "" }],
  ] as [string, Ran][])("refuses when the CLI %s, showing nothing of its answer", (_, status) => {
    const { refusal } = target(running({ status })) as { refusal: string };
    expect(refusal).toMatch(/^The Supabase CLI didn't give the drill's stack's own secret key\. /);
    expect(refusal.endsWith(NOTHING_LOADED)).toBe(true);
    expect(refusal).not.toContain(KEY);
  });

  it("says when the repository's CLI isn't installed", () => {
    const missing = { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawnSync ENOENT"), { code: "ENOENT" }) };
    expect(target(running({ status: missing }))).toEqual({ refusal: `The repository's Supabase CLI isn't installed in this checkout: run \`pnpm install\` first. ${NOTHING_LOADED}` });
  });

  it("has the same checks as every step of `pnpm backup:drill`, which says its own words after them", () => {
    const options = { config: () => REPOSITORY_CONFIG, envFiles: () => [".env"], bunConfigs: () => ["bunfig.toml"], env: { ...ENV, DOCKER_CONTEXT: "made-up" }, run: () => expect.unreachable() };
    const { refusal } = checkDrill(options) as { refusal: string };
    const here = drillTarget(options) as { refusal: string };

    expect(drill(["check"], { config: REPOSITORY_CONFIG, envFiles: [".env"], bunfigs: ["bunfig.toml"], env: { ...ENV, DOCKER_CONTEXT: "made-up" } }).errors).toBe(refusal);
    expect(here.refusal).toBe(refusal.replace(STOPS, NOTHING_LOADED));
  });
});

// The reasons are written once, beside FROM_SHELL. The docs name the list, so
// that a name added there without them shows here.
describe("the docs name the same list", () => {
  const lines = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").split("\n");
  const fromShell = `only ${FROM_SHELL.map((name) => `\`${name}\``).join(" and ")} from`;

  it.each([
    ["README's health check 42, step 2", "README.md", "    2. Make a fresh checkout of the deployed commit."],
    ["threat 286", "docs/THREAT_MODEL.md", "| 286 |"],
    ["ARCHITECTURE's bullet on the drill", "docs/ARCHITECTURE.md", "- **The drill's own stack"],
  ])("in %s", (_, file, start) => {
    const found = lines(file).filter((line) => line.startsWith(start));
    expect(found).toHaveLength(1);
    const [text] = found;

    expect(text).toContain(fromShell);
    for (const [name, value] of Object.entries(SET_BY_DRILL)) expect(text).toContain(`\`${name}=${value}\``);
    expect(text).toContain("`DOCKER_HOST` set to the socket");
    for (const name of DOCKER_SELECTORS) expect(text).toContain(`\`${name}\``);
  });
});
