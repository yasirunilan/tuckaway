import path from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// Runs the project's real ESLint configuration over small pieces of source,
// as if they were saved at the given path. This is the rule that keeps the
// service key (CLAUDE.md, rule 2) inside the worker.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RULE = "tuckaway/service-client-import";
let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({ cwd: root });
});

async function violations(file: string, source: string): Promise<string[]> {
  const [result] = await eslint.lintText(source, { filePath: path.join(root, file) });
  // A parse error would make "no violations" meaningless.
  expect(result.messages.filter((message) => message.fatal)).toEqual([]);
  return result.messages.filter((message) => message.ruleId === RULE).map((message) => message.messageId ?? "");
}

// Every way of naming the module, each from a place where that spelling works.
const SPELLINGS: [name: string, file: string, source: string][] = [
  ["the alias", "src/app/page.tsx", `import { createServiceClient } from "@/lib/supabase/service";\nexport default createServiceClient;`],
  ["the alias with an extension", "src/app/page.tsx", `import { createServiceClient } from "@/lib/supabase/service.ts";\nexport default createServiceClient;`],
  ["a sibling file in the same directory", "src/lib/supabase/sibling.ts", `import { createServiceClient } from "./service";\nexport const client = createServiceClient();`],
  ["a sibling file, with an extension", "src/lib/supabase/sibling.ts", `import { createServiceClient } from "./service.ts";\nexport const client = createServiceClient();`],
  ["a sibling file, the long way round", "src/lib/supabase/sibling.ts", `import { createServiceClient } from "../supabase/./service";\nexport const client = createServiceClient();`],
  ["a parent-relative path", "src/lib/auth/session.ts", `import { createServiceClient } from "../supabase/service";\nexport const client = createServiceClient();`],
  ["a deep relative path", "src/app/api/items/route.ts", `import { createServiceClient } from "../../../lib/supabase/service";\nexport const client = createServiceClient();`],
  ["a path from outside src", "tests/db/some.test.ts", `import { createServiceClient } from "../../src/lib/supabase/service";\nexport const client = createServiceClient();`],
  ["a namespace import", "src/lib/supabase/sibling.ts", `import * as service from "./service";\nexport const client = service.createServiceClient();`],
  ["a side-effect import", "src/lib/supabase/sibling.ts", `import "./service";`],
  ["a type-only import", "src/lib/supabase/sibling.ts", `import type { createServiceClient } from "./service";\nexport type Make = typeof createServiceClient;`],
  ["a dynamic import()", "src/lib/supabase/sibling.ts", `export const load = () => import("./service");`],
  ["a dynamic import() of the alias", "src/app/page.tsx", `export default async function Page() { await import("@/lib/supabase/service"); return null; }`],
  ["a dynamic import() with a template string", "src/lib/supabase/sibling.ts", "export const load = () => import(`./service`);"],
  ["require()", "src/lib/supabase/sibling.js", `const { createServiceClient } = require("./service");\nmodule.exports = createServiceClient;`],
  ["require() of the alias", "src/lib/auth/session.js", `const service = require("@/lib/supabase/service");\nmodule.exports = service;`],
  ["an import type expression", "src/lib/supabase/sibling.ts", `export type Make = typeof import("./service").createServiceClient;`],
];

describe("the service-key client", () => {
  it.each(SPELLINGS)("cannot be loaded outside the worker through %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual(["restricted"]);
  });

  it.each([
    ["a named re-export", "src/lib/supabase/index.ts", `export { createServiceClient } from "./service";`],
    ["a star re-export", "src/lib/supabase/index.ts", `export * from "./service";`],
    ["a renamed re-export through the alias", "src/lib/db.ts", `export { createServiceClient as db } from "@/lib/supabase/service";`],
    // The worker may use the client but not pass the module on.
    ["a re-export from inside the worker", "src/lib/worker/index.ts", `export { createServiceClient } from "@/lib/supabase/service";`],
  ])("cannot be re-exported through %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual(["reexport"]);
  });

  it.each([
    ["import() of a variable", "src/lib/supabase/sibling.ts", `export const load = (name: string) => import(name);`],
    ["import() of a joined string", "src/app/page.tsx", `export const load = () => import("@/lib/supabase/" + "service");`],
    ["import() of a template with a hole", "src/lib/auth/session.ts", "const name = 'service';\nexport const load = () => import(`../supabase/${name}`);"],
    ["require() of a variable", "src/lib/auth/session.js", `const name = "../supabase/service";\nmodule.exports = require(name);`],
  ])("cannot be reached through %s, which the rule could not resolve", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual(["computed"]);
  });

  // Without these, a rule that rejected everything would pass every test above.
  it.each([
    ["the worker's queue module", "src/lib/worker/queue.ts", `import { createServiceClient } from "@/lib/supabase/service";\nexport const client = createServiceClient();`],
    ["a nested worker module, relatively", "src/lib/worker/enrichers/image.ts", `import { createServiceClient } from "../../supabase/service";\nexport const client = createServiceClient();`],
    ["a worker test", "src/lib/worker/queue.test.ts", `import { createServiceClient } from "@/lib/supabase/service";\nexport const client = createServiceClient();`],
    ["the module's own test", "src/lib/supabase/service.test.ts", `import { createServiceClient } from "./service";\nexport const client = createServiceClient();`],
  ])("can be loaded from %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual([]);
  });

  it.each([
    ["another module in the same directory", "src/lib/supabase/sibling.ts", `import { createBrowserClient } from "./browser";\nexport const client = createBrowserClient;`],
    ["a module with a similar name", "src/lib/supabase/sibling.ts", `import { thing } from "./service-status";\nimport { other } from "./services";\nexport const both = [thing, other];`],
    ["a service module somewhere else", "src/lib/auth/session.ts", `import { thing } from "./service";\nexport const same = thing;`],
    ["a package", "src/lib/supabase/sibling.ts", `import { createClient } from "@supabase/supabase-js";\nexport const make = createClient;`],
    ["a plain dynamic import of something else", "src/app/page.tsx", `export const load = () => import("@/lib/ai/adapter");`],
    ["the worker's public modules", "src/app/api/worker/run/route.ts", `import { createQueue } from "@/lib/worker/queue";\nexport const queue = createQueue;`],
  ])("does not get in the way of %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual([]);
  });

  it("is not loaded anywhere in the real source tree outside the worker", async () => {
    const results = await eslint.lintFiles(["src", "tests", "scripts"]);
    const found = results.flatMap((result) => result.messages.filter((message) => message.ruleId === RULE).map(() => result.filePath));
    expect(found).toEqual([]);
    // And the tree does include a legitimate use, so the check above looked at something.
    expect(results.some((result) => result.filePath.endsWith(path.join("src", "lib", "worker", "queue.ts")))).toBe(true);
    // Lints the whole tree, which takes longer than the default 5 seconds on
    // a slow machine. The same allowance as the fetcher's lint tests.
  }, 60_000);
});
