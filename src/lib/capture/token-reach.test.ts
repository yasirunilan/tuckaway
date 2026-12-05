import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Added by QA for USE-17. `token-boundary.test.ts` looks for the names of the
// two modules that accept a capture token. That misses a file that reaches
// them through another module (`deps.ts`, or a relay of its own), and a path
// written with a `./` in the middle, which lint does not match either. This
// test follows the imports instead: it resolves every module name in `src/`
// to a file and asks which files can reach the token modules at all.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const src = path.join(root, "src");
const ALLOWED = ["src/lib/capture/", "src/app/api/capture/"];
const TOKEN_MODULES = ["src/lib/capture/authenticate.ts", "src/lib/capture/token-context.ts"];
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".js", ".mjs", "/index.ts", "/index.tsx"];
// Static imports and re-exports, side-effect imports, `import()` and `require()`.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(["'`])([^"'`\n]+)\1/g;

const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");

function sources(): string[] {
  return readdirSync(src, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx|mts|js|mjs)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** The file a module name means, or null for a package or something that is not there. */
function resolve(specifier: string, from: string): string | null {
  const clean = specifier.replace(/[?#].*$/, "");
  const base = clean.startsWith("@/") ? path.join(src, clean.slice(2)) : clean.startsWith(".") ? path.resolve(path.dirname(from), clean) : null;
  if (!base) return null;
  for (const extension of EXTENSIONS) {
    const candidate = base + extension;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function importsOf(file: string): string[] {
  const found: string[] = [];
  for (const match of readFileSync(file, "utf8").matchAll(SPECIFIER)) {
    const target = resolve(match[2], file);
    if (target) found.push(target);
  }
  return found;
}

/** Every file that can load one of the token modules, directly or through other files. */
function filesThatReachAToken(extra: Record<string, string> = {}): string[] {
  const graph = new Map<string, string[]>();
  for (const file of sources()) graph.set(relative(file), importsOf(file).map(relative));
  // Files a test imagines, given as path -> the paths they import.
  for (const [file, imports] of Object.entries(extra)) graph.set(file, [imports]);

  const reaches = new Set<string>(TOKEN_MODULES);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [file, imports] of graph) {
      if (!reaches.has(file) && imports.some((target) => reaches.has(target))) {
        reaches.add(file);
        grew = true;
      }
    }
  }
  return [...reaches].filter((file) => !TOKEN_MODULES.includes(file)).sort();
}

describe("what can reach the modules that accept a capture token", () => {
  it("finds the wiring, so the walk below is looking at something", () => {
    expect(filesThatReachAToken()).toEqual(expect.arrayContaining(["src/lib/capture/deps.ts", "src/app/api/capture/route.ts"]));
  });

  it("is nothing outside src/lib/capture/ and src/app/api/capture/, however indirectly", () => {
    const outside = filesThatReachAToken().filter((file) => !ALLOWED.some((directory) => file.startsWith(directory)));
    expect(outside).toEqual([]);
  });

  it("is exactly two route handlers", () => {
    const routes = filesThatReachAToken().filter((file) => file.startsWith("src/app/"));
    expect(routes).toEqual(["src/app/api/capture/route.ts", "src/app/api/capture/upload/route.ts"]);
  });

  it("would notice a relay module and a route behind it", () => {
    // The walk itself, on two files that do not exist: a module outside the
    // capture code that hands `deps.ts` on, and a route that loads that module.
    const reached = filesThatReachAToken({
      "src/lib/relay.ts": "src/lib/capture/deps.ts",
      "src/app/api/other/route.ts": "src/lib/relay.ts",
    });
    expect(reached).toEqual(expect.arrayContaining(["src/lib/relay.ts", "src/app/api/other/route.ts"]));
  });

  it.each([
    ["the alias", `import { authenticate } from "@/lib/capture/authenticate";`],
    ["a path with a dot segment", `export { authenticate } from "../capture/./authenticate";`],
    ["import()", `const m = await import("../capture/token-context");`],
    ["require()", `const m = require("@/lib/capture/token-context.ts");`],
    ["a template string", "const m = await import(`@/lib/capture/authenticate`);"],
  ])("resolves a token module named through %s", (_name, source) => {
    const from = path.join(src, "lib/tokens/imagined.ts");
    const targets = [...source.matchAll(SPECIFIER)].map((match) => resolve(match[2], from)).filter((target) => target !== null);
    expect(targets.map((target) => relative(target))).toEqual([expect.stringMatching(/^src\/lib\/capture\/(authenticate|token-context)\.ts$/)]);
  });
});
