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
  engines: { node: string };
  devEngines: { runtime: { name: string; version: string; onFail: string } };
  devDependencies: Record<string, string>;
};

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

  // pnpm downloads this runtime into node_modules and runs every package.json
  // script and `pnpm exec` with it, so a machine's own Node.js does not matter.
  it("is the runtime pnpm downloads for the repository's scripts", () => {
    expect(pkg.devEngines.runtime).toEqual({ name: "node", version: expect.stringMatching(new RegExp(`^\\^${major}\\.\\d+\\.\\d+$`)), onFail: "download" });
    const locked = read("pnpm-lock.yaml").match(/^ {6}node:\n {8}specifier: runtime:(\S+)\n {8}version: runtime:(\S+)$/m);
    expect(locked?.[1]).toBe(pkg.devEngines.runtime.version);
    expect(locked?.[2]).toMatch(new RegExp(`^${major}\\.\\d+\\.\\d+$`));
  });

  it("is the major the type check knows", () => {
    expect(pkg.devDependencies["@types/node"]).toBe(`^${major}`);
  });
});

describe("the Supabase CLI", () => {
  const version = pkg.devDependencies.supabase;

  // Local runs use the devDependency through pnpm (`pnpm db:start`,
  // `pnpm exec supabase ...`), and CI installs the version it names.
  it("is one exact version, at least 3", () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Number(version.split(".")[0])).toBeGreaterThanOrEqual(3);
  });

  // CI installs the CLI with supabase/setup-cli, before the dependencies, so
  // that the stack starts while they install. The step before it reads the
  // version from package.json. Dependabot's weekly grouped update changes
  // package.json and the lockfile only, so a version written in the workflow
  // would stay behind and fail that update every week.
  describe("in CI", () => {
    // The workflow's steps, each from its `- ` line to the next one. The two
    // code jobs share one list of steps, which starts after its anchor.
    const steps = read(".github/workflows/ci.yml").split(/\n(?= {6}- )/);
    const shared = steps.slice(steps.findIndex((step) => step.includes("\n    steps: &checks\n")) + 1);
    const setup = steps.filter((step) => /^ {6}- uses: supabase\/setup-cli@v\d+\n/.test(step));
    const id = setup[0]?.match(/^ {10}version: \$\{\{ steps\.([\w-]+)\.outputs\.version \}\}$/m)?.[1];
    const reader = steps.find((step) => id !== undefined && step.includes(`\n        id: ${id}\n`));
    // The reader's `run: |` script, as bash gets it.
    const lines = reader?.split("\n") ?? [];
    const start = lines.indexOf("        run: |");
    const body = start === -1 ? [] : lines.slice(start + 1);
    const end = body.findIndex((line) => !line.startsWith("          "));
    const script = body.slice(0, end === -1 ? undefined : end).map((line) => line.slice(10)).join("\n");

    // Runs the script as GitHub does (`bash -e`) in a folder that holds only
    // the given package.json, and returns what it passed to later steps.
    function readVersion(packageJson: object) {
      const dir = mkdtempSync(path.join(tmpdir(), "tuckaway-cli-version-"));
      try {
        writeFileSync(path.join(dir, "package.json"), JSON.stringify(packageJson));
        const output = path.join(dir, "github-output");
        writeFileSync(output, "");
        const run = spawnSync("bash", ["-e", "-c", script], { cwd: dir, env: { ...process.env, GITHUB_OUTPUT: output }, encoding: "utf8" });
        return { status: run.status, passed: readFileSync(output, "utf8"), said: run.stdout + run.stderr };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it("installs the version that a step before it reads", () => {
      expect(setup).toHaveLength(1);
      expect(id).toBeDefined();
      expect(reader).toBeDefined();
      expect(steps.indexOf(reader ?? "")).toBeLessThan(steps.indexOf(setup[0]));
      expect(script).toContain("package.json");
    });

    // setup-cli runs npm in the checkout. npm stops there unless its Node.js
    // is one that devEngines.runtime allows, and setup-cli then installs the
    // CLI from its GitHub release, with a warning on every run (QA, USE-146).
    // The runner's own Node.js is 22, and the 26 its image caches can be older
    // than devEngines allows, so setup-node takes the newest release first.
    it("installs it on a Node.js that package.json allows", () => {
      const node = shared.filter((step) => /^ {6}- uses: actions\/setup-node@v\d+\n/.test(step));
      expect(node).toHaveLength(1);
      expect(shared).toContain(setup[0]);
      expect(shared.indexOf(node[0])).toBeLessThan(shared.indexOf(setup[0]));
      expect(node[0]).toMatch(/^ {10}node-version-file: \.nvmrc$/m);
      expect(node[0]).toMatch(/^ {10}check-latest: true$/m);
    });

    // setup-node's pnpm cache asks pnpm where its store is, and stops the job
    // when pnpm is not set up yet.
    it("sets up pnpm before Node.js", () => {
      const pnpm = shared.filter((step) => /^ {6}- uses: pnpm\/action-setup@v\d+\n/.test(step));
      const node = shared.filter((step) => /^ {6}- uses: actions\/setup-node@v\d+\n/.test(step));
      expect(pnpm).toHaveLength(1);
      expect(node[0]).toMatch(/^ {10}cache: pnpm$/m);
      expect(shared.indexOf(pnpm[0])).toBeLessThan(shared.indexOf(node[0]));
    });

    it("reads the devDependency's version", () => {
      const result = readVersion(pkg);
      expect(result, result.said).toEqual({ status: 0, passed: `version=${version}\n`, said: "" });
    });

    // Dependabot's update, with nothing else changed.
    it("follows an update of the devDependency", () => {
      const updated = { ...pkg, devDependencies: { ...pkg.devDependencies, supabase: "3.99.1" } };
      const result = readVersion(updated);
      expect(result, result.said).toEqual({ status: 0, passed: "version=3.99.1\n", said: "" });
    });

    // setup-cli would take a range or a tag too, and install a version other
    // than the one pnpm runs locally. Without the devDependency it would take
    // the latest.
    it.each([["a range", "^3.5.0"], ["a tag", "latest"], ["a partial version", "3.5"], ["no devDependency", undefined]])("stops the job on %s", (_, wanted) => {
      const others = Object.fromEntries(Object.entries(pkg.devDependencies).filter(([name]) => name !== "supabase"));
      const result = readVersion({ ...pkg, devDependencies: wanted === undefined ? others : { ...others, supabase: wanted } });
      expect(result.status).not.toBe(0);
      expect(result.passed).toBe("");
      expect(result.said).toContain("::error title=No exact Supabase CLI version::");
    });
  });
});
