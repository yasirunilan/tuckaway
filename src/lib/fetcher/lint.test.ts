import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// The fetcher is the only code allowed to use Node's network modules. The
// lint rules are what hold that line, so they are tested against the real
// configuration.
describe("the network module rules", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const eslint = new ESLint({ cwd: root });
  const RULES = ["no-restricted-imports", "no-restricted-syntax"];
  const OUTSIDE = ["src/lib/example.ts", "src/app/api/example/route.ts"];
  const INSIDE = "src/lib/fetcher/example.ts";

  async function refusals(source: string, file: string): Promise<string[]> {
    const [result] = await eslint.lintText(source, { filePath: `${root}${file}` });
    return result.messages.filter((message) => RULES.includes(message.ruleId ?? "")).map((message) => message.message);
  }

  const MODULES = [
    "node:http", "http", "node:https", "https", "node:http2", "http2", "node:net", "net",
    "node:tls", "tls", "node:dns", "dns", "node:dns/promises", "dns/promises", "node:dgram", "dgram", "undici",
  ];

  it.each(MODULES)("refuses a static import of %s outside the fetcher", async (module) => {
    const source = `import * as lib from "${module}";\nexport default lib;\n`;
    for (const file of OUTSIDE) expect(await refusals(source, file)).toHaveLength(1);
  }, 60_000);

  it.each(MODULES)("refuses a dynamic import of %s outside the fetcher", async (module) => {
    const source = `export const load = () => import("${module}");\n`;
    for (const file of OUTSIDE) expect(await refusals(source, file)).toHaveLength(1);
  }, 60_000);

  it.each(MODULES)("refuses require(%s) outside the fetcher", async (module) => {
    const source = `export const lib = require("${module}");\n`;
    for (const file of OUTSIDE) expect(await refusals(source, file)).toHaveLength(1);
  }, 60_000);

  it.each([
    ["a dynamic import written as a template", "export const load = () => import(`node:http`);\n"],
    ["createRequire from node:module", 'import { createRequire } from "node:module";\nexport default createRequire;\n'],
    ["createRequire from module", 'import { createRequire } from "module";\nexport default createRequire;\n'],
    ["the module default export, which carries createRequire", 'import module from "node:module";\nexport default module;\n'],
    ["process.getBuiltinModule", 'export const lib = process.getBuiltinModule("node:http");\n'],
    ["a re-export", 'export { request } from "node:https";\n'],
    ["a type-only import", 'import type { Socket } from "node:net";\nexport type S = Socket;\n'],
  ])("refuses %s outside the fetcher", async (_name, source) => {
    for (const file of OUTSIDE) expect(await refusals(source, file)).toHaveLength(1);
  }, 60_000);

  it("allows all of these inside the fetcher", async () => {
    const source = [
      'import http from "node:http";',
      'import { createRequire } from "node:module";',
      'export const load = () => import("node:dns");',
      'export const lib = require("node:net");',
      "export default [http, createRequire];",
      "",
    ].join("\n");
    expect(await refusals(source, INSIDE)).toEqual([]);
  }, 60_000);

  it("leaves other modules alone", async () => {
    const source = [
      'import { gzipSync } from "node:zlib";',
      'import { builtinModules } from "node:module";',
      'export const load = () => import("node:crypto");',
      'export const lib = require("node:path");',
      // Names that only start like a network module.
      'export const other = () => import("network-utils");',
      'export const more = () => import("https-proxy-agent-not-node");',
      "export default [gzipSync, builtinModules];",
      "",
    ].join("\n");
    expect(await refusals(source, "src/lib/example.ts")).toEqual([]);
  }, 60_000);

  // Stated so nobody reads the rules as more than they are: these get through
  // and are caught by review, as docs/ARCHITECTURE.md says.
  it("does not catch a module name built at run time, or the global fetch", async () => {
    const source = [
      'const name = ["node", "http"].join(":");',
      "export const load = () => import(name);",
      'export const call = () => fetch("https://example.com/");',
      "",
    ].join("\n");
    expect(await refusals(source, "src/lib/example.ts")).toEqual([]);
  }, 60_000);
});
