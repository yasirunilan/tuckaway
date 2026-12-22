import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CLI,
  cliEnvironment,
  DB_START,
  dockerHolds,
  envFileProblems,
  listBunConfigs,
  listEnvFiles,
  localTargetProblem,
  main,
  readCheckoutFile,
  readStackConfig,
  ROOT,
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

type Ran = { status: number | null; stdout: string; stderr: string; error?: Error & { code?: string } };
type Row = { name: string; project?: string; state?: string };
type Call = { command: string; args: string[]; options?: { cwd?: string; env?: Record<string, string>; stdio?: string } };

const answered = (lines: string[]): Ran => ({ status: 0, stdout: lines.map((line) => `${line}\n`).join(""), stderr: "" });

/**
 * Docker, the CLI and `pnpm db:start`'s script, made up. The CLI's stop
 * removes what carries the stopped project's label, unless `stopLeaves`;
 * `docker network rm` removes a network by name.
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

function drill(
  argv: string[],
  {
    config = drillConfig() as string | null,
    files = {} as Record<string, string>,
    bunfigs = [] as string[],
    env = ENV as Record<string, string>,
    stand = machine(),
    installed = true,
  } = {},
) {
  const out: string[] = [];
  const errors: string[] = [];
  const code = main(argv, {
    config: () => config,
    envFiles: () => Object.keys(files).sort(),
    envFile: (file: string) => files[file] ?? null,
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

describe("the .env files the CLI could read", () => {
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
    return { root, outside, problems: () => envFileProblems(listEnvFiles(root), (file) => readCheckoutFile(file, root)) };
  }

  const reads = (text: string, file = ".env.local") => envFileProblems([file], () => text);
  const refused = (file: string, names: string) => `${file} sets ${names}, which the CLI would take in place of supabase/config.toml's settings.`;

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
  });

  // On a disk that ignores letter case, as this Mac's does, the CLI opens
  // .ENV.LOCAL as .env.local. On one that doesn't, refusing it costs nothing.
  it("are found in any letter case, other than .env.example in any letter case", () => {
    const made = checkout({
      ".ENV.LOCAL": "SUPABASE_PROJECT_ID=made-up\n",
      ".Env": "SUPABASE_DB_PORT=58322\n",
      ".ENV.EXAMPLE": "SUPABASE_SECRET_KEY=\n",
      "supabase/.ENV": "SUPABASE_API_PORT=58321\n",
    });

    expect(listEnvFiles(made.root)).toEqual([".ENV.LOCAL", ".Env", "supabase/.ENV"]);
    expect(made.problems()).toEqual([refused(".ENV.LOCAL", "SUPABASE_PROJECT_ID"), refused(".Env", "SUPABASE_DB_PORT"), refused("supabase/.ENV", "SUPABASE_API_PORT")]);
  });

  it("are none in a checkout without them", () => {
    expect(listEnvFiles(checkout({}).root)).toEqual([]);
    expect(envFileProblems([], () => null)).toEqual([]);
  });

  it("refuses each that sets a SUPABASE_* variable, naming the variables and never their values", () => {
    const made = checkout({
      ".env.local": "CONTENT_KEY=made-up\nSUPABASE_PROJECT_ID=made-up-value-one\nexport SUPABASE_DB_PORT=made-up-value-two\n",
      "supabase/.env": "supabase_stack=made-up-value-three\n",
      ".env": "# SUPABASE_DB_PORT=54322\nNEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:58321\n",
    });

    const problems = made.problems();

    expect(problems).toEqual([refused(".env.local", "SUPABASE_PROJECT_ID, SUPABASE_DB_PORT"), refused("supabase/.env", "supabase_stack")]);
    expect(problems.join("\n")).not.toContain("made-up-value");
  });

  // NODE_ENV is unset while the tests run: these are read only with it, or with BUN_ENV, set.
  it.each([".env.test", ".env.production.local"])("refuses %s, which the CLI reads only by NODE_ENV or BUN_ENV", (file) => {
    expect(checkout({ [file]: "SUPABASE_PROJECT_ID=made-up\n" }).problems()).toEqual([refused(file, "SUPABASE_PROJECT_ID")]);
  });

  it("refuses supabase/.env.staging, a name CLI 3.7.0 doesn't read, in case a later one does", () => {
    expect(checkout({ "supabase/.env.staging": "SUPABASE_DB_PORT=58322\n" }).problems()).toEqual([refused("supabase/.env.staging", "SUPABASE_DB_PORT")]);
  });

  it("refuses a symbolic link named .env.local, read through the link", () => {
    const made = checkout({});
    writeFileSync(path.join(made.outside, "another-checkout.env"), "SUPABASE_PROJECT_ID=made-up\n");
    symlinkSync(path.join(made.outside, "another-checkout.env"), path.join(made.root, ".env.local"));

    expect(listEnvFiles(made.root)).toEqual([".env.local"]);
    expect(made.problems()).toEqual([refused(".env.local", "SUPABASE_PROJECT_ID")]);
  });

  it("passes over a link that leads nowhere, which the CLI can't read either", () => {
    const made = checkout({});
    symlinkSync(path.join(made.outside, "gone.env"), path.join(made.root, ".env.local"));
    expect(listEnvFiles(made.root)).toEqual([]);
  });

  it("doesn't read supabase/functions/.env, which the CLI doesn't read, or a folder named .env.d", () => {
    const made = checkout({ "supabase/functions/.env": "SUPABASE_PROJECT_ID=made-up\n" });
    mkdirSync(path.join(made.root, ".env.d"));
    writeFileSync(path.join(made.root, ".env.d", "local"), "SUPABASE_PROJECT_ID=made-up\n");

    expect(made.problems()).toEqual([]);
  });

  it("leaves out the committed .env.example, which names the app's SUPABASE_* settings and which the CLI never reads", () => {
    expect(readCheckoutFile(".env.example")).toMatch(/^SUPABASE_SECRET_KEY=/m);
    expect(listEnvFiles()).not.toContain(".env.example");
  });

  it.each([
    ["a byte-order mark before the first line", "\ufeff" + "SUPABASE_PROJECT_ID=made-up\n", "SUPABASE_PROJECT_ID"],
    ["Windows line ends", "CONTENT_KEY=made-up\r\nSUPABASE_PROJECT_ID=made-up\r\n", "SUPABASE_PROJECT_ID"],
    ["old Mac line ends, a lone CR", "CONTENT_KEY=made-up\rSUPABASE_PROJECT_ID=made-up\r", "SUPABASE_PROJECT_ID"],
    ["export and a tab", "export\tSUPABASE_DB_PORT=58322\n", "SUPABASE_DB_PORT"],
    ["export and two spaces", "export  SUPABASE_DB_PORT=58322\n", "SUPABASE_DB_PORT"],
    ["export and a no-break space", "export\u00a0SUPABASE_DB_PORT=58322\n", "SUPABASE_DB_PORT"],
    ["export and a vertical tab", "export\vSUPABASE_DB_PORT=58322\n", "SUPABASE_DB_PORT"],
    ["export and a form feed", "export\fSUPABASE_DB_PORT=58322\n", "SUPABASE_DB_PORT"],
    ["export and an ideographic space", "export\u3000SUPABASE_DB_PORT=58322\n", "SUPABASE_DB_PORT"],
    ["export and a byte-order mark", "export\ufeffSUPABASE_DB_PORT=58322\n", "SUPABASE_DB_PORT"],
    ["a no-break space at the line's start, which CLI 3.7.0 stops on anyway", "\u00a0SUPABASE_DB_PORT=58322\n", "SUPABASE_DB_PORT"],
    ["a colon in place of =", "SUPABASE_DB_PORT: 1\n", "SUPABASE_DB_PORT"],
    ["a quoted name", '"SUPABASE_DB_PORT"=58322\n', "SUPABASE_DB_PORT"],
    ["a lower-case name", "supabase_db_port=58322\n", "supabase_db_port"],
  ])("refuses a name after %s", (_, text, name) => {
    expect(reads(text)).toEqual([refused(".env.local", name)]);
  });

  it.each([
    ["a comment", "# SUPABASE_PROJECT_ID=made-up\n"],
    ["a name that only holds SUPABASE_", "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:58321\n"],
    ["a name that only starts with export", "exportSUPABASE_DB_PORT=58322\n"],
  ])("passes %s", (_, text) => {
    expect(reads(text)).toEqual([]);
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

describe("the CLI's environment", () => {
  it("leaves out every SUPABASE_* variable, NODE_ENV, BUN_ENV, BUN_OPTIONS and NODE_OPTIONS, in any letter case, and keeps the rest", () => {
    const env = {
      ...ENV,
      SUPABASE_DB_PORT: "54322",
      SUPABASE_WORKDIR: "/elsewhere",
      supabase_stack: "tuckaway",
      NODE_ENV: "test",
      BUN_ENV: "production",
      BUN_OPTIONS: "--env-file=/made-up.env",
      NODE_OPTIONS: "--require=/made-up.cjs",
      node_options: "--import=/made-up.mjs",
      DOCKER_HOST: "unix:///made-up.sock",
    };
    expect(cliEnvironment(env)).toEqual({
      env: { ...ENV, DOCKER_HOST: "unix:///made-up.sock" },
      removed: ["BUN_ENV", "BUN_OPTIONS", "NODE_ENV", "NODE_OPTIONS", "SUPABASE_DB_PORT", "SUPABASE_WORKDIR", "node_options", "supabase_stack"],
    });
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

  it.each(["check", "start", "reset", "stop"])("%s refuses the committed supabase/config.toml before it runs anything", (step) => {
    const run = drill([step], { config: REPOSITORY_CONFIG });

    expect(run.code).toBe(1);
    expect(run.errors).toBe(
      ["This checkout's local stack isn't one of its own (README, health check 42):", `  ${SHARED_ID}`, `  ${SHARED_API_PORT}`, `  ${SHARED_DB_PORT}`, STOPS].join("\n"),
    );
    expect(run.calls).toEqual([]);
  });

  it.each(["check", "start", "reset", "stop"])("%s refuses an .env file that sets a SUPABASE_* variable before it runs anything", (step) => {
    const run = drill([step], { files: { "supabase/.env.local": "SUPABASE_PROJECT_ID=tuckaway\n" } });

    expect(run.code).toBe(1);
    expect(run.errors).toContain("  supabase/.env.local sets SUPABASE_PROJECT_ID, which the CLI would take in place of supabase/config.toml's settings.");
    expect(run.calls).toEqual([]);
  });

  it.each(["check", "start", "reset", "stop"])("%s refuses a checkout with a bunfig.toml before it runs anything", (step) => {
    const run = drill([step], { bunfigs: ["BUNFIG.TOML"] });

    expect(run.code).toBe(1);
    expect(run.errors).toContain(
      "  BUNFIG.TOML is in this checkout's folder: the Bun the CLI is built with reads it, and its preload could set SUPABASE_* variables inside the CLI.",
    );
    expect(run.calls).toEqual([]);
  });

  it.each(["check", "start", "reset", "stop"])("%s refuses a checkout with no supabase/config.toml", (step) => {
    const run = drill([step], { config: null });
    expect(run.code).toBe(1);
    expect(run.errors).toBe(`This checkout has no supabase/config.toml. ${STOPS}`);
    expect(run.calls).toEqual([]);
  });

  describe("check", () => {
    it("prints the drill's project id and ports, and only asks Docker what it holds", () => {
      const run = drill(["check"]);

      expect(run.code).toBe(0);
      expect(run.out).toBe("The drill's stack: project_id restore-drill, the API on 58321 and the database on 58322.\nNo other local stack is running.");
      expect(run.errors).toBe("");
      expect(dockerCalls(run.calls)).toEqual(LISTINGS);
      expect(cliCalls(run.calls)).toEqual([]);
    });

    it("warns about other running stacks, naming them, and passes", () => {
      const run = drill(["check"], { stand: machine({ containers: [{ name: "supabase_db_tuckaway", project: "tuckaway" }, { name: "supabase_kong_tuckaway-qa1", project: "tuckaway-qa1" }] }) });

      expect(run.code).toBe(0);
      expect(run.errors).toBe(
        "Warning: other local stacks are running: tuckaway, tuckaway-qa1. Health check 42 runs the drill only while no coding agent works on this computer: whatever runs here can reach the drill's stack until `pnpm backup:drill stop`.",
      );
    });
  });

  describe("start", () => {
    it("starts the stack with `pnpm db:start`'s script from this checkout, with no other argument and no SUPABASE_* variable, NODE_ENV, BUN_ENV, BUN_OPTIONS or NODE_OPTIONS", () => {
      const env = {
        ...ENV,
        SUPABASE_DB_PORT: "made-up-port",
        SUPABASE_PROJECT_ID: "made-up-id",
        SUPABASE_WORKDIR: "/made-up",
        NODE_ENV: "test",
        BUN_ENV: "made-up-bun",
        BUN_OPTIONS: "--env-file=/made-up.env",
        NODE_OPTIONS: "--require=/made-up.cjs",
      };

      const run = drill(["start"], { env });

      expect(run.code).toBe(0);
      expect(dockerCalls(run.calls)).toEqual(LISTINGS);
      expect(cliCalls(run.calls)).toEqual([]);
      const [start] = startCalls(run.calls);
      expect(startCalls(run.calls)).toHaveLength(1);
      expect(start.args).toEqual([path.join(ROOT, "scripts", "db-start.mjs")]);
      expect(start.options).toMatchObject({ cwd: ROOT, stdio: "inherit" });
      // Exactly, since toMatchObject would pass an environment with more in it.
      expect(start.options?.env).toEqual(ENV);
      expect(run.out).toContain("Left out of the CLI's environment: BUN_ENV, BUN_OPTIONS, NODE_ENV, NODE_OPTIONS, SUPABASE_DB_PORT, SUPABASE_PROJECT_ID, SUPABASE_WORKDIR.");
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
    it("runs `db reset` only, with the same environment rules, and asks Docker nothing", () => {
      const run = drill(["reset"], { env: { ...ENV, SUPABASE_STACK: "made-up", NODE_OPTIONS: "--require=/made-up.cjs" } });

      expect(run.code).toBe(0);
      expect(run.calls).toHaveLength(1);
      expect(run.calls[0]).toMatchObject({ command: CLI, args: ["db", "reset"], options: { cwd: ROOT } });
      expect(run.calls[0].options?.env).toEqual(ENV);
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
        "supabase stop --no-backup --project-id restore-drill",
        "docker network rm supabase_network_restore-drill",
        "docker ps --all --format",
        "docker volume ls --format",
        "docker network ls --format",
      ]);
      expect(cliCalls(run.calls)[0].options?.env).toEqual(ENV);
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
