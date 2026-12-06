import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The sign-in library's signOut() with no argument ends every session of the
// account ("global"). Every call in the app names its scope, so a slip
// cannot sign the owner out everywhere when they meant this browser.

const SRC = path.join(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name) ? [full] : [];
  });
}

describe("every signOut call in the app", () => {
  const calls = sourceFiles(SRC).flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/\.auth\.signOut\(([^)]*)\)/g)].map((match) => ({ file: path.relative(SRC, file), argument: match[1].trim() })),
  );

  it("exists, so this test is not passing on nothing", () => {
    expect(calls.length).toBeGreaterThanOrEqual(3);
  });

  it("names its scope as local; the global logout is made only by signOutEverywhere, through the admin call", () => {
    for (const call of calls) expect(call.argument, call.file).toBe('{ scope: "local" }');
  });

  it("makes the global logout in one place only", () => {
    const global = sourceFiles(SRC).filter((file) => /"global"/.test(readFileSync(file, "utf8")) && /signOut/.test(readFileSync(file, "utf8")));
    expect(global.map((file) => path.relative(SRC, file))).toEqual([path.join("lib", "auth", "actions.ts")]);
  });
});
