import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The repository brings its own Node.js and Supabase CLI (USE-146): nothing is
// installed machine-wide. Each version is written in more than one place, read
// by different tools, and these keep them in step.

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const pkg = JSON.parse(read("package.json")) as {
  engines: { node: string; runtime: { name: string; version: string; onFail: string } };
  devEngines?: unknown;
  devDependencies: Record<string, string>;
};
const lockfile = read("pnpm-lock.yaml");
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("Node.js", () => {
  // nvm and actions/setup-node read .nvmrc. Everything else follows its major.
  const major = read(".nvmrc").trim();

  it("is one major version in .nvmrc", () => {
    expect(major).toMatch(/^\d+$/);
    expect(Number(major)).toBeGreaterThanOrEqual(26);
  });

  // Vercel builds and runs with the newest release of the major that
  // engines.node names, whatever the project's dashboard setting says. Only
  // the `N.x` form names one major: an open range moves to the next major
  // when Vercel adds it, and an exact version is refused.
  it("is the major Vercel builds and runs with", () => {
    expect(pkg.engines.node).toBe(`${major}.x`);
  });

  // pnpm downloads this runtime into node_modules, checked against the
  // lockfile's hash, and runs every package.json script and `pnpm exec` with
  // it, so a machine's own Node.js does not matter.
  it("is the runtime pnpm downloads for the repository's scripts", () => {
    expect(pkg.engines.runtime).toEqual({ name: "node", version: expect.stringMatching(new RegExp(`^\\^${major}\\.\\d+\\.\\d+$`)), onFail: "download" });
    const locked = lockfile.match(/^ {6}node:\n {8}specifier: runtime:(\S+)\n {8}version: runtime:(\S+)$/m);
    expect(locked?.[1]).toBe(pkg.engines.runtime.version);
    expect(locked?.[2]).toMatch(new RegExp(`^${major}\\.\\d+\\.\\d+$`));
  });

  // npm checks devEngines but cannot download Node.js, so on any other
  // Node.js it stops every command run in the checkout, npx included
  // (EBADDEVENGINES), and CI's setup-cli then skips its lockfile check (below).
  // Of engines, npm reads only node and npm, and only to warn on an install.
  // pnpm's runtimeOnFail setting cannot keep the runtime in devEngines either:
  // pnpm 11.29 writes the setting's value back into package.json.
  it("leaves npm and npx working in the checkout", () => {
    expect(pkg.devEngines).toBeUndefined();
  });

  it("is the major the type check knows", () => {
    expect(pkg.devDependencies["@types/node"]).toBe(`^${major}`);
  });
});

describe("the Supabase CLI", () => {
  const version = pkg.devDependencies.supabase;

  // Local runs use the devDependency through pnpm (`pnpm db:start`,
  // `pnpm exec supabase ...`), and CI installs the version it locks.
  it("is one exact version, at least 3", () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Number(version.split(".")[0])).toBeGreaterThanOrEqual(3);
  });

  // The two lockfile entries CI's setup-cli reads: the root project's version,
  // and the integrity of that version's `supabase` package, which it checks
  // against the npm registry's. That package is only the launcher: the
  // lockfile's integrity for the `@supabase/cli-<platform>` package that holds
  // the program is not checked in CI.
  it("is locked with the launcher's integrity, the one CI checks", () => {
    expect(lockfile).toMatch(new RegExp(`^ {6}supabase:\\n {8}specifier: ${literal(version)}\\n {8}version: ${literal(version)}$`, "m"));
    expect(lockfile).toMatch(new RegExp(`^ {2}supabase@${literal(version)}:\\n {4}resolution: \\{integrity: sha512-[A-Za-z0-9+/]+={0,2}\\}$`, "m"));
  });

  // CI installs the CLI with supabase/setup-cli, before the dependencies, so
  // that the stack starts while they install. Dependabot's weekly grouped
  // update changes package.json and the lockfile only, so a version written in
  // the workflow would stay behind and fail that update every week.
  //
  // Every job that starts a local stack does this. The built-app tests' jobs
  // share one list of steps, which starts after its anchor (USE-345), and the
  // database tests' jobs another (USE-294, USE-418).
  const workflow = read(".github/workflows/ci.yml");
  describe.each([
    ["the built-app tests' jobs", "\n    steps: &built-app-tests\n"],
    ["the database tests' jobs", "\n    steps: &database-tests\n"],
  ])("in CI, %s", (_, opening) => {
    // The job's steps, each from its `- ` line to the next one, up to the
    // next job.
    const from = workflow.indexOf(opening);
    const rest = from === -1 ? "" : workflow.slice(from);
    const nextJob = rest.slice(opening.length).search(/\n {2}[\w-]+:\n/);
    const shared = rest
      .slice(0, nextJob === -1 ? undefined : opening.length + nextJob)
      .split(/\n(?= {6}- )/)
      .slice(1);
    const setup = shared.filter((step) => /^ {6}- uses: supabase\/setup-cli@v\d+\n/.test(step));
    const id = setup[0]?.match(/^ {8}id: ([\w-]+)$/m)?.[1];
    const check = shared.find((step) => id !== undefined && step.includes(`\${{ steps.${id}.outputs.version }}`));
    // The check's `run: |` script, as bash gets it.
    const lines = check?.split("\n") ?? [];
    const start = lines.indexOf("        run: |");
    const body = start === -1 ? [] : lines.slice(start + 1);
    const end = body.findIndex((line) => !line.startsWith("          "));
    const script = body.slice(0, end === -1 ? undefined : end).map((line) => line.slice(10)).join("\n");

    // Runs the check as GitHub does (`bash -e`) in a folder that holds only the
    // given package.json, with the version setup-cli reported.
    function runCheck(packageJson: object, installed: string) {
      const dir = mkdtempSync(path.join(tmpdir(), "tuckaway-cli-version-"));
      try {
        writeFileSync(path.join(dir, "package.json"), JSON.stringify(packageJson));
        const run = spawnSync("bash", ["-e", "-c", script], { cwd: dir, env: { ...process.env, INSTALLED: installed }, encoding: "utf8" });
        return { status: run.status, said: run.stdout + run.stderr };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    // Given a version, setup-cli installs it without the lockfile's integrity.
    it("lets setup-cli take the version and the launcher's integrity from the lockfile", () => {
      expect(setup).toHaveLength(1);
      expect(setup[0]).not.toMatch(/^ {8}with:$/m);
      expect(id).toBeDefined();
    });

    it("checks what setup-cli installed before the stack starts", () => {
      expect(check).toBeDefined();
      const stack = shared.findIndex((step) => /^ {8}run: node scripts\/db-start\.mjs /m.test(step));
      expect(stack).toBeGreaterThan(-1);
      expect(shared.indexOf(setup[0])).toBeLessThan(shared.indexOf(check ?? ""));
      expect(shared.indexOf(check ?? "")).toBeLessThan(stack);
      expect(script).toContain("package.json");
    });

    it("accepts the locked version", () => {
      expect(runCheck(pkg, version)).toEqual({ status: 0, said: "" });
    });

    // Dependabot's update, with nothing else changed.
    it("follows an update of the devDependency", () => {
      const updated = { ...pkg, devDependencies: { ...pkg.devDependencies, supabase: "3.99.1" } };
      expect(runCheck(updated, "3.99.1")).toEqual({ status: 0, said: "" });
    });

    // setup-cli installs the latest CLI when it finds no locked version.
    it.each([["another version", "3.99.1"], ["nothing", ""]])("stops the job when setup-cli installed %s", (_, installed) => {
      const result = runCheck(pkg, installed);
      expect(result.status).not.toBe(0);
      expect(result.said).toContain("::error title=Not the locked Supabase CLI::");
    });

    // A range or a tag would let local runs and CI drift apart over time.
    it.each([["a range", "^3.5.0"], ["a tag", "latest"], ["a partial version", "3.5"], ["no devDependency", undefined]])("stops the job on %s", (_, wanted) => {
      const others = Object.fromEntries(Object.entries(pkg.devDependencies).filter(([name]) => name !== "supabase"));
      const result = runCheck({ ...pkg, devDependencies: wanted === undefined ? others : { ...others, supabase: wanted } }, version);
      expect(result.status).not.toBe(0);
      expect(result.said).toContain("::error title=No exact Supabase CLI version::");
    });

    // setup-node's pnpm cache asks pnpm where its store is, and stops the job
    // when pnpm is not set up yet.
    it("sets up pnpm, then the Node.js major in .nvmrc", () => {
      const pnpm = shared.filter((step) => /^ {6}- uses: pnpm\/action-setup@v\d+(\n|$)/.test(step));
      const node = shared.filter((step) => /^ {6}- uses: actions\/setup-node@v\d+\n/.test(step));
      expect(pnpm).toHaveLength(1);
      expect(node).toHaveLength(1);
      expect(node[0]).toMatch(/^ {10}node-version-file: \.nvmrc$/m);
      expect(node[0]).toMatch(/^ {10}cache: pnpm$/m);
      expect(shared.indexOf(pnpm[0])).toBeLessThan(shared.indexOf(node[0]));
    });
  });
});
