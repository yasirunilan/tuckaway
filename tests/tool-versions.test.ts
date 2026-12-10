import { readFileSync } from "node:fs";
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
  // `pnpm exec supabase ...`); CI installs the same version before pnpm.
  it("is one exact version, at least 3", () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Number(version.split(".")[0])).toBeGreaterThanOrEqual(3);
  });

  it("is the version CI starts the local stack with", () => {
    const step = read(".github/workflows/ci.yml").match(/- uses: supabase\/setup-cli@v\d+\n(?: {8}.*\n)*? {10}version: (\S+)\n/);
    expect(step?.[1]).toBe(version);
  });
});
