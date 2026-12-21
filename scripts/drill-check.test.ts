import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  configAt,
  localTargetProblem,
  main,
  ownStackProblems,
  portSettings,
  projectIdIn,
  runningStacks,
  SHARED_PORTS,
  SHARED_PROJECT_ID,
  tablePort,
} from "./drill-check.mjs";

// No test here starts, stops or reaches a stack: Docker is a stand-in that
// records what it was asked, and every config is made up, except the
// repository's own, which is only read.

const REPOSITORY_CONFIG = readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8");

/** A made-up config naming a stack of its own, shaped like the repository's. */
const ownConfig = ({ id = "restore-drill", api = "58321", db = "58322" } = {}) =>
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

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A checkout whose supabase/config.toml is `config`, or that has none. */
function checkout(config: string | null): string {
  const root = mkdtempSync(path.join(tmpdir(), "tuckaway-drill-check-"));
  folders.push(root);
  if (config !== null) {
    mkdirSync(path.join(root, "supabase"));
    writeFileSync(path.join(root, "supabase", "config.toml"), config);
  }
  return root;
}

type Ran = { status: number | null; stdout: string; stderr: string; error?: Error };

/** Docker, made up: answers `docker ps` with the given project ids, one line per container. */
function docker(answer: Ran | string[]) {
  const calls: string[][] = [];
  const run = (command: string, args: string[]): Ran => {
    calls.push([command, ...args]);
    return Array.isArray(answer) ? { status: 0, stdout: answer.map((id) => `${id}\n`).join(""), stderr: "" } : answer;
  };
  return { calls, run };
}

function drillCheck(config: string | null, answer: Ran | string[] = [], argv: string[] = []) {
  const stand = docker(answer);
  const out: string[] = [];
  const errors: string[] = [];
  const code = main(argv, { root: checkout(config), run: stand.run, log: (line: string) => out.push(line), error: (line: string) => errors.push(line) });
  return { code, out: out.join("\n"), errors: errors.join("\n"), calls: stand.calls };
}

const DOCKER_PS = ["docker", "ps", "--filter", "label=com.supabase.cli.project", "--format", '{{.Label "com.supabase.cli.project"}}'];

describe("the project id, as Supabase CLI 3.7.0 reads it", () => {
  it.each([
    ['project_id = "restore-drill"', "restore-drill"],
    ["project_id = 'restore-drill'", "restore-drill"],
    ['  project_id   =   "restore-drill"  # the drill', "restore-drill"],
    ['project_id = "tuckaway"', "tuckaway"],
    // The CLI drops leading `_`, `.` and `-`, so these are the shared stack's containers too.
    ['project_id = ".tuckaway"', "tuckaway"],
    ['project_id = "-_.tuckaway"', "tuckaway"],
    ['project_id = "tuck away"', "tuck_away"],
    ['project_id = "drill/one"', "drill_one"],
    [`project_id = "${"d".repeat(50)}"`, "d".repeat(40)],
  ])("reads %s as %s", (line, id) => {
    expect(projectIdIn(`${line}\n\n[api]\nport = 1\n`)).toBe(id);
  });

  it.each([
    ["none", "[api]\nport = 1\n"],
    ["an empty one", 'project_id = ""\n'],
    ["one made only of what the CLI drops", 'project_id = "_.-"\n'],
    ["one inside a table, which isn't the project's", '[api]\nproject_id = "restore-drill"\n'],
    ["one commented out", '# project_id = "restore-drill"\n'],
  ])("finds no project id in %s", (_, config) => {
    expect(projectIdIn(config)).toBeNull();
  });
});

describe("the ports", () => {
  it("lists each setting whose key ends in port, with its table, and skips the commented ones", () => {
    expect(portSettings('project_id = "x"\n[api]\nport = 58321 # the API\n[ db ]\nport = 58322\nshadow_port = 58320\n# smtp_port = 54325\n[db.pooler]\nport = 58329\n')).toEqual([
      { table: "api", key: "port", value: "58321" },
      { table: "db", key: "port", value: "58322" },
      { table: "db", key: "shadow_port", value: "58320" },
      { table: "db.pooler", key: "port", value: "58329" },
    ]);
  });

  it("takes a table's own port, never a port of a table inside it", () => {
    const config = "[db.pooler]\nport = 58329\n[db]\nshadow_port = 58320\n[api]\nport = 58321\n";
    expect(tablePort(config, "db")).toBeNull();
    expect(tablePort(config, "api")).toBe(58321);
    expect(tablePort(`${config}[db]\nport = 58322\n`, "db")).toBe(58322);
  });

  it.each([['"58322"'], ["58_322"], ['"env(DB_PORT)"'], ["0x1"], [""]])("reads no port from port = %s", (value) => {
    expect(tablePort(`[db]\nport = ${value}\n`, "db")).toBeNull();
  });
});

describe("a stack of its own", () => {
  it("is what the repository's own file is not: the shared stack's project id and every one of its ports", () => {
    expect(projectIdIn(REPOSITORY_CONFIG)).toBe(SHARED_PROJECT_ID);
    const ports = portSettings(REPOSITORY_CONFIG).map(({ value }) => Number(value));
    expect(ports).toEqual(expect.arrayContaining([54321, 54322]));
    for (const port of ports) expect(SHARED_PORTS).toContain(port);

    const problems = ownStackProblems(REPOSITORY_CONFIG);
    expect(problems[0]).toBe('supabase/config.toml still has the project_id every checkout has, "tuckaway".');
    expect(problems).toContain("supabase/config.toml still has port = 54321 in [api], a port every checkout uses.");
    expect(problems).toContain("supabase/config.toml still has port = 54322 in [db], a port every checkout uses.");
    expect(problems).toHaveLength(1 + ports.length);
  });

  it("finds nothing wrong with a file that names its own project id and ports", () => {
    expect(ownStackProblems(ownConfig())).toEqual([]);
  });

  it.each([
    ["the shared project id", ownConfig({ id: "tuckaway" }), 'supabase/config.toml still has the project_id every checkout has, "tuckaway".'],
    ["the shared project id as the CLI reads it", ownConfig({ id: ".tuckaway" }), 'supabase/config.toml still has the project_id every checkout has, "tuckaway".'],
    ["no project id", ownConfig().replace(/^project_id.*$/m, ""), "supabase/config.toml names no project_id, so the CLI would choose one."],
    ["the shared API port", ownConfig({ api: "54321" }), "supabase/config.toml still has port = 54321 in [api], a port every checkout uses."],
    ["the shared database port", ownConfig({ db: "54322" }), "supabase/config.toml still has port = 54322 in [db], a port every checkout uses."],
    ["another of the shared ports", `${ownConfig()}[analytics]\nport = 54327\n`, "supabase/config.toml still has port = 54327 in [analytics], a port every checkout uses."],
    ["no API port", ownConfig({ api: '"58321"' }), "supabase/config.toml has no port written as a number in [api], so the CLI would use the shared stack's."],
    ["no database port", ownConfig().replace("port = 58322\n", ""), "supabase/config.toml has no port written as a number in [db], so the CLI would use the shared stack's."],
  ])("refuses %s, and says so", (_, config, problem) => {
    expect(ownStackProblems(config)).toEqual([problem]);
  });
});

describe("pnpm drill:check", () => {
  it("passes a checkout with a stack of its own when no other stack runs, and only asks Docker what runs", () => {
    const run = drillCheck(ownConfig());

    expect(run.errors).toBe("");
    expect(run.code).toBe(0);
    expect(run.out).toBe("This checkout's local stack is its own: project_id restore-drill, the API on 58321 and the database on 58322. No other local stack is running.");
    expect(run.calls).toEqual([DOCKER_PS]);
  });

  it("passes when the only stack running is the checkout's own, as after a drill that stopped halfway", () => {
    expect(drillCheck(ownConfig(), ["restore-drill", "restore-drill"]).code).toBe(0);
  });

  it("stops a fresh checkout, naming the project id and the ports, before anything starts", () => {
    const run = drillCheck(REPOSITORY_CONFIG);

    expect(run.code).toBe(1);
    expect(run.out).toBe("");
    expect(run.errors).toContain("This checkout's local stack isn't one of its own, or isn't alone (README, health check 42):");
    expect(run.errors).toContain('  supabase/config.toml still has the project_id every checkout has, "tuckaway".');
    expect(run.errors).toContain("  supabase/config.toml still has port = 54321 in [api], a port every checkout uses.");
    expect(run.errors).toContain("  supabase/config.toml still has port = 54322 in [db], a port every checkout uses.");
    expect(run.errors.endsWith("The drill stops here: nothing was started or wiped.")).toBe(true);
    expect(run.calls).toEqual([DOCKER_PS]);
  });

  it("stops while another stack runs, naming it, even with a stack of its own", () => {
    const run = drillCheck(ownConfig(), ["tuckaway", "tuckaway-qa1", "tuckaway", "restore-drill"]);

    expect(run.code).toBe(1);
    expect(run.errors).toContain("  Other local stacks are running: tuckaway, tuckaway-qa1. The drill runs only when none is.");
    expect(run.errors).not.toContain("supabase/config.toml");
  });

  it("names every problem at once, and never takes the shared stack for the checkout's own", () => {
    const run = drillCheck(REPOSITORY_CONFIG, ["tuckaway"]);
    expect(run.code).toBe(1);
    expect(run.errors).toContain('  supabase/config.toml still has the project_id every checkout has, "tuckaway".');
    expect(run.errors).toContain("  Other local stacks are running: tuckaway. The drill runs only when none is.");
  });

  it.each([
    ["the docker command isn't there", { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawnSync docker ENOENT"), { code: "ENOENT" }) }],
    ["Docker isn't running", { status: 1, stdout: "", stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock.\n" }],
  ])("stops when %s, since it can't tell what runs", (_, answer) => {
    const run = drillCheck(ownConfig(), answer);
    expect(run.code).toBe(1);
    expect(run.errors).toContain("  Docker didn't answer, so this couldn't check that no other local stack is running.");
  });

  it("stops outside a checkout, and takes no arguments", () => {
    const none = drillCheck(null);
    expect(none.code).toBe(1);
    expect(none.errors).toBe("There is no supabase/config.toml here: run this in the drill's checkout. The drill stops here: nothing was started or wiped.");
    expect(none.calls).toEqual([]);

    const argued = drillCheck(ownConfig(), [], ["--force"]);
    expect(argued.code).toBe(1);
    expect(argued.errors).toBe("Usage: pnpm drill:check (it takes no arguments)");
    expect(argued.calls).toEqual([]);
  });

  it("reads the running stacks from the label on their containers", () => {
    expect(runningStacks(docker(["b", "a", "", "b"]).run)).toEqual(["a", "b"]);
    expect(runningStacks(docker([]).run)).toEqual([]);
    expect(runningStacks(docker({ status: 1, stdout: "", stderr: "no" }).run)).toBeNull();
  });
});

describe("a restore target on this computer (the restore tool's check)", () => {
  const OWN_DB = "postgresql://postgres:postgres@127.0.0.1:58322/postgres";
  const OWN_API = "http://127.0.0.1:58321";
  const problem = (db: string, api: string, config: string | null = ownConfig()) => localTargetProblem({ db, api, local: LOOPBACK, config: () => config });

  it("accepts this checkout's own stack, at the ports its file names", () => {
    expect(problem(OWN_DB, OWN_API)).toBeNull();
    expect(problem("postgresql://postgres:postgres@localhost:58322/postgres", "http://[::1]:58321")).toBeNull();
  });

  it("leaves a target elsewhere to the tool's other checks, without reading the file", () => {
    let read = 0;
    const config = () => {
      read += 1;
      return REPOSITORY_CONFIG;
    };
    expect(localTargetProblem({ db: "postgresql://postgres@pooler.example.com:5432/postgres", api: "https://ref.example.com", local: LOOPBACK, config })).toBeNull();
    // Not one of the names the tool reaches without TLS, so it is treated as elsewhere.
    expect(localTargetProblem({ db: "postgresql://postgres:postgres@0.0.0.0:54322/postgres", api: "https://0.0.0.0:54321", local: LOOPBACK, config })).toBeNull();
    expect(read).toBe(0);
  });

  it.each([
    ["the shared stack itself", "postgresql://postgres:postgres@127.0.0.1:54322/postgres", "http://127.0.0.1:54321", REPOSITORY_CONFIG],
    ["the shared project id, at its own ports", OWN_DB, OWN_API, ownConfig({ id: "tuckaway" })],
    ["the shared API port", OWN_DB, "http://127.0.0.1:54321", ownConfig({ api: "54321" })],
    ["the shared database port", "postgresql://postgres:postgres@127.0.0.1:54322/postgres", OWN_API, ownConfig({ db: "54322" })],
  ])("refuses %s, saying why", (_, db, api, config) => {
    const said = problem(db, api, config);
    expect(said).toMatch(/^--db or --api is on this computer, and this checkout's local stack isn't one of its own: supabase\/config\.toml still has /);
  });

  it.each([
    ["--db at the shared database port", "postgresql://postgres:postgres@127.0.0.1:54322/postgres", OWN_API],
    ["--api at the shared API port", OWN_DB, "http://localhost:54321"],
    ["--db at the pooler's port", "postgresql://postgres:postgres@127.0.0.1:58329/postgres", OWN_API],
    ["--db with no port", "postgresql://postgres:postgres@127.0.0.1/postgres", OWN_API],
    ["--api with no port", OWN_DB, "http://127.0.0.1"],
    ["--db here and --api elsewhere", OWN_DB, "https://ref.example.com"],
    ["--db elsewhere and --api here", "postgresql://postgres@pooler.example.com:5432/postgres", OWN_API],
    ["--db that isn't an address, with --api here", "not an address", OWN_API],
  ])("refuses %s, naming the file's own ports", (_, db, api) => {
    expect(problem(db, api)).toBe("--db and --api must both be this checkout's own local stack, at the ports its supabase/config.toml names: the database on 58322 and the API on 58321.");
  });

  it("refuses a target on this computer from a folder with no supabase/config.toml", () => {
    expect(problem(OWN_DB, OWN_API, null)).toBe("--db or --api is on this computer, and this checkout has no supabase/config.toml to say which local stack is its own.");
    expect(configAt(checkout(null))).toBeNull();
    expect(configAt(checkout("x = 1\n"))).toBe("x = 1\n");
  });
});
