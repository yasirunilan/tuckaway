import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { checkPorts, isLoopback, main, parseLsof, parseSs, projectIdIn, PROJECT_LABEL, publishedPorts, type Ran } from "./db-ports.mjs";

// `pnpm db:ports` (USE-219): where the local stack's ports answer. Docker and
// the socket tools are stand-ins that record what they were asked, so no test
// needs Docker or a running stack.

const PROJECT = "tuckaway-qa9";
const PS = ["docker", "ps", "--quiet", "--filter", `label=${PROJECT_LABEL}=${PROJECT}`];
const LSOF = ["lsof", "-nP", "-iTCP", "-sTCP:LISTEN"];
const SS = ["ss", "-Hltn"];
const INFO = ["docker", "info", "--format", "{{.OperatingSystem}}"];

/** A container as `docker container inspect` describes it, publishing one port on the given addresses. */
function container(service: string, inside: string, port: number, hostIps = ["0.0.0.0", "::"], project = PROJECT) {
  return {
    Name: `/supabase_${service}_${project}`,
    Config: { Labels: { [PROJECT_LABEL]: project, "com.docker.compose.project": `supabase_${project}` } },
    NetworkSettings: { Ports: { [`${inside}/tcp`]: hostIps.map((HostIp) => ({ HostIp, HostPort: String(port) })) } },
  };
}

/** The four ports `pnpm db:start` opens, at main's supabase/config.toml, with the addresses Docker reports for them. */
const stackOn = (hostIps: string[]) => [container("kong", "8000", 54321, hostIps), container("db", "5432", 54322, hostIps), container("studio", "3000", 54323, hostIps), container("inbucket", "8025", 54324, hostIps)];
// What the CLI asks for, no address, which Docker reports as both of these.
const STACK = stackOn(["0.0.0.0", "::"]);
const IDS = ["1a1a", "2b2b", "3c3c", "4d4d"];

/** lsof's lines for the given sockets, as this Mac prints them under Docker Desktop. */
const lsofOut = (sockets: [string, number][]) =>
  ["COMMAND     PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME", ...sockets.map(([address, port], n) => `com.docke 4242 dev   ${200 + n}u  IPv${address.includes(":") ? 6 : 4} 0x${(n + 1).toString(16).padStart(16, "0")}      0t0  TCP ${address}:${port} (LISTEN)`)].join("\n") + "\n";

/** ss's lines for the given sockets, as `ss -Hltn` prints them on Linux. */
const ssOut = (sockets: [string, number][]) => sockets.map(([address, port]) => `LISTEN 0      4096    ${address}:${port}      0.0.0.0:*`).join("\n") + "\n";

type Answer = Partial<Ran>;

/** A stand-in for every command the check runs: it records each call and answers it from the table, by its whole command line. */
function commands(table: Record<string, Answer>) {
  const calls: string[][] = [];
  const run = (command: string, args: string[]): Ran => {
    calls.push([command, ...args]);
    const answer = table[[command, ...args].join(" ")];
    if (!answer) throw new Error(`Nothing answers ${[command, ...args].join(" ")}`);
    return { status: 0, stdout: "", stderr: "", ...answer };
  };
  return { run, calls };
}

/** The answers for this stack, with the given listening sockets. */
function stack(tool: "lsof" | "ss", sockets: [string, number][], { containers = STACK, ids = IDS, info }: { containers?: unknown[]; ids?: string[]; info?: string } = {}) {
  return {
    [PS.join(" ")]: { stdout: `${ids.join("\n")}\n` },
    [["docker", "container", "inspect", ...ids].join(" ")]: { stdout: JSON.stringify(containers) },
    [(tool === "lsof" ? LSOF : SS).join(" ")]: { stdout: tool === "lsof" ? lsofOut(sockets) : ssOut(sockets) },
    ...(info === undefined ? {} : { [INFO.join(" ")]: { stdout: `${info}\n` } }),
  };
}

const onMac = (table: Record<string, Answer>) => {
  const fake = commands(table);
  return { ...checkPorts({ projectId: PROJECT, platform: "darwin", kernel: "25.2.0", env: {}, run: fake.run }), calls: fake.calls };
};
const onLinux = (table: Record<string, Answer>, env: Record<string, string> = {}, kernel = "6.11.0-1018-azure") => {
  const fake = commands(table);
  return { ...checkPorts({ projectId: PROJECT, platform: "linux", kernel, env, run: fake.run }), calls: fake.calls };
};

const all = (address: string): [string, number][] => [54321, 54322, 54323, 54324].map((port) => [address, port]);
const lineFor = (lines: string[], port: number) => lines.find((line) => new RegExp(`\\s${port}\\s`).test(line));

describe("reading the listening sockets", () => {
  // As this Mac printed them on 21 December 2026: Docker Desktop 4.49.0's
  // listener for the architect's stack, and a throwaway container published
  // on 127.0.0.1 only. The user is made up.
  it("reads this Mac's lsof lines: every address, 127.0.0.1 and [::1]", () => {
    const text = [
      "COMMAND     PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME",
      "com.docke 41503 dev   209u  IPv6 0x5d1b2c3a4e5f6071      0t0  TCP *:55711 (LISTEN)",
      "com.docke 41503 dev   210u  IPv4 0x6e2c3d4b5f607182      0t0  TCP *:55712 (LISTEN)",
      "com.docke 41503 dev   215u  IPv4 0x1a2b3c4d5e6f7081      0t0  TCP 127.0.0.1:55719 (LISTEN)",
      "com.docke 41503 dev   216u  IPv6 0x2a2b3c4d5e6f7082      0t0  TCP [::1]:55719 (LISTEN)",
      "rapportd    636 dev    11u  IPv4 0x7791907e2eea7ed8      0t0  TCP 192.168.1.20:62567 (LISTEN)",
      "",
    ].join("\n");
    expect(parseLsof(text)).toEqual([
      { address: "*", port: 55711 },
      { address: "*", port: 55712 },
      { address: "127.0.0.1", port: 55719 },
      { address: "[::1]", port: 55719 },
      { address: "192.168.1.20", port: 62567 },
    ]);
  });

  it("reads Linux's ss lines: 0.0.0.0, [::], *, 127.0.0.1 and [::1]", () => {
    const text = [
      "LISTEN 0      4096         0.0.0.0:54321      0.0.0.0:*",
      "LISTEN 0      4096            [::]:54321         [::]:*",
      "LISTEN 0      4096               *:54322            *:*",
      "LISTEN 0      4096       127.0.0.1:54323      0.0.0.0:*",
      "LISTEN 0      4096           [::1]:54324         [::]:*",
      "LISTEN 0      4096   127.0.0.53%lo:53         0.0.0.0:*",
      "",
    ].join("\n");
    expect(parseSs(text)).toEqual([
      { address: "0.0.0.0", port: 54321 },
      { address: "[::]", port: 54321 },
      { address: "*", port: 54322 },
      { address: "127.0.0.1", port: 54323 },
      { address: "[::1]", port: 54324 },
      { address: "127.0.0.53%lo", port: 53 },
    ]);
  });

  it("counts 127.0.0.0/8 and ::1 as this computer, in any of their forms", () => {
    for (const address of ["127.0.0.1", "127.0.0.2", "127.255.255.254", "::1", "[::1]", "[::ffff:127.0.0.1]", "127.0.0.53%lo"]) expect(isLoopback(address), address).toBe(true);
  });

  it("counts every other address as beyond this computer", () => {
    for (const address of ["*", "0.0.0.0", "::", "[::]", "192.168.1.20", "10.0.0.5", "[fe80::1%en0]", "128.0.0.1", "localhost", ""]) expect(isLoopback(address), address).toBe(false);
  });
});

describe("the verdict", () => {
  it("passes when every port answers on 127.0.0.1 only", () => {
    const { code, lines } = onMac(stack("lsof", all("127.0.0.1")));
    expect(code).toBe(0);
    expect(lineFor(lines, 54322)).toMatch(/^ {2}Database +54322 {2}this computer only: 127\.0\.0\.1$/);
    expect(lines.at(-1)).toBe("Every port answers only on this computer.");
  });

  // This Mac today: Docker Desktop 4.49.0 listens on every interface, IPv4 and IPv6.
  it("fails, naming each service, port and address, when every port answers on every network", () => {
    const { code, lines } = onMac(stack("lsof", [...all("*"), ...all("*")]));
    expect(code).toBe(1);
    expect(lines.slice(1, 5)).toEqual([
      "  API          54321  beyond this computer: *",
      "  Database     54322  beyond this computer: *",
      "  Studio       54323  beyond this computer: *",
      "  Mail viewer  54324  beyond this computer: *",
    ]);
    expect(lines[5]).toBe("4 of the stack's 4 ports answer beyond this computer, so anyone on the same network can reach them.");
    expect(lines[6]).toContain('set its port binding behavior to "Localhost only"');
  });

  it("fails on one open port among ports on 127.0.0.1, and names it", () => {
    const sockets = all("127.0.0.1").map(([address, port]): [string, number] => [port === 54323 ? "*" : address, port]);
    const { code, lines } = onMac(stack("lsof", sockets));
    expect(code).toBe(1);
    expect(lineFor(lines, 54323)).toBe("  Studio       54323  beyond this computer: *");
    expect(lineFor(lines, 54321)).toBe("  API          54321  this computer only: 127.0.0.1");
    expect(lines).toContain("1 of the stack's 4 ports answers beyond this computer, so anyone on the same network can reach it.");
  });

  it("counts 127.0.0.2 as this computer, and a network's address as beyond it", () => {
    const { code, lines } = onMac(stack("lsof", [["127.0.0.2", 54321], ["192.168.1.20", 54322], ["127.0.0.1", 54323], ["[::1]", 54324]]));
    expect(code).toBe(1);
    expect(lineFor(lines, 54321)).toContain("this computer only: 127.0.0.2");
    expect(lineFor(lines, 54322)).toContain("beyond this computer: 192.168.1.20");
    expect(lineFor(lines, 54324)).toContain("this computer only: [::1]");
  });

  it("counts a port with a socket on 127.0.0.1 and another on every address as open", () => {
    const { code, lines } = onMac(stack("lsof", [...all("127.0.0.1"), ["*", 54322]]));
    expect(code).toBe(1);
    expect(lineFor(lines, 54322)).toBe("  Database     54322  beyond this computer: 127.0.0.1, *");
  });

  it("reads ss on Linux, where Docker Engine's proxy listens on 127.0.0.1", () => {
    const passed = onLinux(stack("ss", all("127.0.0.1")));
    expect(passed.code).toBe(0);
    expect(passed.calls).toEqual([PS, ["docker", "container", "inspect", ...IDS], SS]);
    const failed = onLinux(stack("ss", [...all("0.0.0.0"), ...all("[::]")]));
    expect(failed.code).toBe(1);
    expect(lineFor(failed.lines, 54321)).toContain("beyond this computer: 0.0.0.0, [::]");
  });

  it("takes Docker's report on Docker Engine, where a port can have no socket because no proxy listens", () => {
    const closed = onLinux(stack("ss", [], { containers: stackOn(["127.0.0.1"]), info: "Ubuntu 24.04.3 LTS" }));
    expect(closed.code).toBe(0);
    expect(lineFor(closed.lines, 54322)).toBe("  Database     54322  this computer only: 127.0.0.1 (Docker's report)");
    expect(closed.calls.at(-1)).toEqual(INFO);
    const open = onLinux(stack("ss", [], { info: "Ubuntu 24.04.3 LTS" }));
    expect(open.code).toBe(1);
    expect(lineFor(open.lines, 54322)).toBe("  Database     54322  beyond this computer: 0.0.0.0, :: (Docker's report)");
  });

  it("prints no address with a password, and no key", () => {
    for (const table of [stack("lsof", all("*")), stack("lsof", all("127.0.0.1"))]) {
      const printed = onMac(table).lines.join("\n");
      expect(printed).not.toContain("://");
      expect(printed).not.toMatch(/postgres:|sb_secret_|sb_publishable_|eyJ/);
    }
  });
});

describe("what it reads", () => {
  it("asks Docker only for the containers with this project id's label", () => {
    const { calls } = onMac(stack("lsof", all("127.0.0.1")));
    expect(calls).toEqual([PS, ["docker", "container", "inspect", ...IDS], LSOF]);
  });

  it("leaves out any container Docker sends without this project id's label", () => {
    const other = container("db", "5432", 55712, ["0.0.0.0"], "tuckaway-dev1");
    const { code, lines } = onMac(stack("lsof", [...all("127.0.0.1"), ["*", 55712]], { containers: [...STACK, other], ids: [...IDS, "5e5e"] }));
    expect(code).toBe(0);
    expect(lines.join("\n")).not.toContain("55712");
  });

  it("finds the stack's published TCP ports, once each, and names each service", () => {
    const withUdp = { ...container("db", "5432", 54322), NetworkSettings: { Ports: { "5432/tcp": [{ HostIp: "", HostPort: "54322" }, { HostIp: "::", HostPort: "54322" }], "5432/udp": [{ HostIp: "", HostPort: "54399" }], "8080/tcp": null } } };
    expect(publishedPorts([withUdp, container("pooler", "6543", 54329)], PROJECT)).toEqual([
      { service: "Database", port: 54322, reported: ["0.0.0.0", "::"] },
      { service: "Pooler", port: 54329, reported: ["0.0.0.0", "::"] },
    ]);
  });
});

describe("when it can't tell", () => {
  it.each([
    ["no stack is running for this project id", { [PS.join(" ")]: { stdout: "" } }, "no local stack is running for project id tuckaway-qa9"],
    ["Docker isn't answering", { [PS.join(" ")]: { status: 1, stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n" } }, "Docker isn't answering."],
    ["the docker command is missing", { [PS.join(" ")]: { status: null, error: Object.assign(new Error("spawnSync docker ENOENT"), { code: "ENOENT" }) } }, "Docker isn't answering."],
    ["lsof is missing", { ...stack("lsof", all("127.0.0.1")), [LSOF.join(" ")]: { status: null, error: Object.assign(new Error("spawnSync lsof ENOENT"), { code: "ENOENT" }) } }, "`lsof` didn't run."],
  ])("says so, and exits with 2, on macOS when %s", (_, table, why) => {
    const { code, lines } = onMac(table);
    expect(code).toBe(2);
    expect(lines.at(-1)).toContain(why);
  });

  it("exits with 2 on Linux with neither ss nor lsof", () => {
    const missing = (name: string) => ({ status: null, error: Object.assign(new Error(`spawnSync ${name} ENOENT`), { code: "ENOENT" }) });
    const { code, lines, calls } = onLinux({ ...stack("ss", all("127.0.0.1")), [SS.join(" ")]: missing("ss"), [LSOF.join(" ")]: missing("lsof") });
    expect(code).toBe(2);
    expect(lines.at(-1)).toContain("neither `ss` nor `lsof` ran.");
    expect(calls.slice(-2)).toEqual([SS, LSOF]);
  });

  it("exits with 2 on Windows and in WSL, where Docker Desktop's listener is on Windows, and asks Docker nothing", () => {
    const windows = commands({});
    const onWindows = checkPorts({ projectId: PROJECT, platform: "win32", kernel: "10.0.26100", env: {}, run: windows.run });
    expect(onWindows.code).toBe(2);
    expect(windows.calls).toEqual([]);
    for (const wsl of [onLinux({}, { WSL_DISTRO_NAME: "Ubuntu" }), onLinux({}, {}, "6.6.87.2-microsoft-standard-WSL2")]) {
      expect(wsl.code).toBe(2);
      expect(wsl.lines.at(-1)).toContain("on Windows and in WSL");
      expect(wsl.calls).toEqual([]);
    }
  });

  it("exits with 2 when Docker Desktop publishes a port that no socket answers for", () => {
    const onDesktop = onLinux(stack("ss", all("127.0.0.1").slice(1), { info: "Docker Desktop" }));
    expect(onDesktop.code).toBe(2);
    expect(lineFor(onDesktop.lines, 54321)).toBe("  API          54321  no listening socket found");
    expect(onDesktop.lines.at(-1)).toBe("Can't tell where port 54321 answers: Docker publishes it, but no listening socket was found for it.");
    // On a Mac, Docker's report is never taken, so Docker isn't asked what it is.
    const mac = onMac(stack("lsof", []));
    expect(mac.code).toBe(2);
    expect(mac.lines.at(-1)).toBe("Can't tell where ports 54321, 54322, 54323, 54324 answer: Docker publishes them, but no listening socket was found for them.");
    expect(mac.calls).not.toContainEqual(INFO);
  });

  it("still fails when one port is open and another has no socket", () => {
    const { code } = onMac(stack("lsof", [["*", 54321]]));
    expect(code).toBe(1);
  });
});

describe("pnpm db:ports", () => {
  /** Runs main in a checkout whose supabase/config.toml holds the given text. */
  function inCheckout(config: string | null, argv: string[] = []) {
    const root = mkdtempSync(path.join(tmpdir(), "tuckaway-db-ports-"));
    try {
      if (config !== null) {
        mkdirSync(path.join(root, "supabase"));
        writeFileSync(path.join(root, "supabase", "config.toml"), config);
      }
      const printed: string[] = [];
      const fake = commands(stack("lsof", all("127.0.0.1")));
      const code = main(argv, { root, log: (line) => printed.push(line), platform: "darwin", kernel: "25.2.0", env: {}, run: fake.run });
      return { code, printed, calls: fake.calls };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("checks the stack whose project id supabase/config.toml names", () => {
    const { code, printed, calls } = inCheckout(`project_id = "${PROJECT}"\n\n[api]\nport = 54321\n`);
    expect(code).toBe(0);
    expect(calls[0]).toEqual(PS);
    expect(printed[0]).toBe(`Where the local stack's ports answer (project id ${PROJECT}):`);
  });

  it("exits with 2, and runs nothing, without a supabase/config.toml or with arguments", () => {
    for (const [config, argv] of [[null, []], [`project_id = "${PROJECT}"\n`, ["--fix"]]] as const) {
      const { code, calls } = inCheckout(config, [...argv]);
      expect(code).toBe(2);
      expect(calls).toEqual([]);
    }
  });

  it("reads the project id the way Supabase CLI 3.7.0 uses it", () => {
    expect(projectIdIn(`project_id = "${PROJECT}"\n`)).toBe(PROJECT);
    expect(projectIdIn(`# The stack's name\nproject_id = 'my app'\n`)).toBe("my_app");
    // Only the top of the file names the project: a key in a table is another setting.
    expect(projectIdIn(`[analytics]\nproject_id = "elsewhere"\n`)).toBeNull();
    expect(projectIdIn(`project_id = "---"\n`)).toBeNull();
  });
});

describe("in CI", () => {
  // The Linux result: CI's runners have Docker Engine, so the check passes
  // there once `pnpm db:start`'s network keeps the ports on 127.0.0.1.
  it("runs the check once the stack is up, in the job that starts it", () => {
    const steps = readFileSync(path.join(process.cwd(), ".github", "workflows", "ci.yml"), "utf8").split(/\n(?= {6}- )/);
    const wait = steps.findIndex((step) => /^ {6}- name: Wait for local Supabase$/m.test(step));
    const check = steps.findIndex((step) => /^ {8}run: node scripts\/db-ports\.mjs$/m.test(step));
    expect(wait).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(wait);
    expect(steps[check]).toMatch(/^ {8}if: needs\.secrets\.outputs\.built != 'false'$/m);
  });

  // USE-294, USE-345 and USE-418: the database tests' jobs and the built-app
  // tests' jobs each start a stack of their own on their own runner, so each
  // runs the check too. The other jobs of each kind run the first one's steps.
  it("runs the check in every job that starts a stack", () => {
    const workflow = readFileSync(path.join(process.cwd(), ".github", "workflows", "ci.yml"), "utf8");
    const jobs = workflow.slice(workflow.indexOf("\njobs:\n")).split(/\n(?= {2}[\w-]+:\n)/).slice(1);
    const starting = jobs.filter((job) => /^ {8}run: node scripts\/db-start\.mjs /m.test(job));
    const nameOf = (job: string) => job.slice(2, job.indexOf(":"));
    expect(starting.map(nameOf)).toEqual(["built-app-tests-1", "database-tests-1"]);
    for (const [first, steps, others] of [
      [starting[0], "built-app-tests", ["built-app-tests-2", "built-app-tests-3", "built-app-tests-4"]],
      [starting[1], "database-tests", ["database-tests-2"]],
    ] as const) {
      expect(first).toMatch(new RegExp(`^ {4}steps: &${steps}$`, "m"));
      const sharing = jobs.filter((job) => new RegExp(`^ {2}${steps}-(?!1:)\\d+:\n`).test(job));
      expect(sharing.map(nameOf)).toEqual(others);
      for (const job of sharing) expect(job).toMatch(new RegExp(`^ {4}steps: \\*${steps}$`, "m"));
    }
    for (const job of starting) {
      const steps = job.split(/\n(?= {6}- )/);
      const start = steps.findIndex((step) => /^ {8}run: node scripts\/db-start\.mjs /m.test(step));
      const wait = steps.findIndex((step) => /^ {6}- name: Wait for local Supabase$/m.test(step));
      const check = steps.findIndex((step) => /^ {8}run: node scripts\/db-ports\.mjs$/m.test(step));
      expect(wait).toBeGreaterThan(start);
      expect(check).toBeGreaterThan(wait);
    }
  });
});
