import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// Only `main` deploys (USE-127). Vercel's Hobby plan allows 100 deployments a
// day for the whole account, production's included. On 21 and 22 December
// 2026 branch previews used them up, and a merge to `main` was refused, so it
// didn't reach the live app (threat 287). `vercel.json` turns off Vercel's
// deployments for every branch but `main`. The rule for the others is `**`,
// not `*`: `*` stops at a `/`, so it would let a branch such as Dependabot's
// `dependabot/npm_and_yarn/…` deploy.

const ROOT = process.cwd();
const config = JSON.parse(readFileSync(path.join(ROOT, "vercel.json"), "utf8")) as Record<string, unknown>;

describe("vercel.json", () => {
  it("deploys main alone: no other branch, a name with a slash included, makes a deployment", () => {
    expect(config.git).toEqual({ deploymentEnabled: { "**": false, main: true } });
  });

  it("has no deprecated `github` entry beside it", () => {
    expect(config).not.toHaveProperty("github");
  });

  it("is the only Vercel config file, so it is the one Vercel reads", () => {
    const others = ["vercel.ts", "vercel.mts", "vercel.js", "vercel.mjs", "vercel.cjs", "now.json"].filter((name) => existsSync(path.join(ROOT, name)));
    expect(others).toEqual([]);
  });
});
