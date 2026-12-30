import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// Runs the project's real ESLint configuration over small pieces of source,
// as if they were saved at the given path. This is the rule that keeps the
// service key (CLAUDE.md, rule 2) inside the worker, the two capture-token
// modules, the sign-up module and the image-read module.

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
  // macOS and Windows open these as the same file.
  ["the alias in another case", "src/app/page.tsx", `import { createServiceClient } from "@/lib/supabase/Service";\nexport default createServiceClient;`],
  ["a sibling file in upper case, with an extension", "src/lib/supabase/sibling.ts", `import { createServiceClient } from "./SERVICE.ts";\nexport const client = createServiceClient();`],
  ["a directory in another case", "src/lib/auth/session.ts", `import { createServiceClient } from "../Supabase/service";\nexport const client = createServiceClient();`],
  // require() reached as a method loads a module just the same.
  ["module.require()", "src/lib/supabase/sibling.js", `module.exports = module.require("./service");`],
  ["module.require() in brackets", "src/lib/supabase/sibling.js", `module.exports = module["require"]("./service");`],
];

describe("the service-key client", () => {
  // The first case starts ESLint, which a busy machine stretched past the
  // five seconds a test then had (USE-158).
  it.each(SPELLINGS)("cannot be loaded outside the worker through %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual(["restricted"]);
  }, 60_000);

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
    ["module.require() of a variable", "src/lib/auth/session.js", `const name = "../supabase/service";\nmodule.exports = module.require(name);`],
    // require used as a value: the call it leads to cannot be followed.
    ["require under another name", "src/lib/auth/session.js", `const r = require;\nmodule.exports = r("../supabase/service");`],
    ["require.call()", "src/lib/auth/session.js", `module.exports = require.call(null, "../supabase/service");`],
    ["require.apply()", "src/lib/auth/session.js", `module.exports = require.apply(null, ["../supabase/service"]);`],
    ["require in an array", "src/lib/auth/session.js", `const [load] = [require];\nmodule.exports = load("../supabase/service");`],
    ["require passed to a function", "src/lib/auth/session.ts", `const use = (load: (name: string) => unknown) => load("../supabase/service");\nexport const client = use(require);`],
    // module.require used as a value, found by QA on the first version of this rule.
    ["module.require taken as a value", "src/lib/auth/session.js", `const r = module.require;\nmodule.exports = r.call(module, "../supabase/service");`],
    ["module.require destructured", "src/lib/auth/session.js", `const { require: r } = module;\nmodule.exports = r.call(module, "../supabase/service");`],
    ["module.require destructured with a string key", "src/lib/auth/session.js", `const { "require": r } = module;\nmodule.exports = r("../supabase/service");`],
    ["module.require bound", "src/lib/auth/session.js", `const r = module.require.bind(module);\nmodule.exports = r("../supabase/service");`],
    ["module.require.call()", "src/lib/auth/session.js", `module.exports = module.require.call(module, "../supabase/service");`],
    ["Reflect.apply on module.require", "src/lib/auth/session.js", `module.exports = Reflect.apply(module.require, module, ["../supabase/service"]);`],
    ["module.require in brackets, taken as a value", "src/lib/auth/session.js", `const r = module["require"];\nmodule.exports = r.call(module, "../supabase/service");`],
    ["module.require in a template, taken as a value", "src/lib/auth/session.js", "const r = module[`require`];\nmodule.exports = r.call(module, \"../supabase/service\");"],
  ])("cannot be reached through %s, which the rule could not resolve", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual(["computed"]);
  });

  it("cannot be reached through module.require destructured by its own name", async () => {
    // The destructuring is refused, and the call that follows names the module, so it is refused as well.
    const source = `const { require } = module;\nmodule.exports = require("../supabase/service");`;
    expect(await violations("src/lib/auth/session.js", source)).toEqual(["computed", "restricted"]);
  });

  it("is still loaded with module.require() called by its plain name", async () => {
    // The call itself is resolved like require(), so the static name is judged.
    expect(await violations("src/lib/auth/session.js", "module.exports = module[`require`](\"../supabase/service\");")).toEqual(["restricted"]);
    expect(await violations("src/lib/worker/x.js", `module.exports = module.require("../supabase/service");`)).toEqual([]);
  });

  // Stated so nobody reads the rule as more than it is: these get through and
  // are caught by review, as docs/THREAT_MODEL.md says.
  it("does not catch a key or a name built at run time, or code run from a string", async () => {
    for (const source of [
      `const k = "req" + "uire";\nmodule.exports = module[k]("../supabase/service");`,
      `module.exports = globalThis["req" + "uire"]("../supabase/service");`,
      `module.exports = eval("require")("../supabase/service");`,
      `module.exports = new Function("return require")()("../supabase/service");`,
    ]) {
      expect(await violations("src/lib/auth/session.js", source)).toEqual([]);
    }
  });

  it("leaves a local function named require alone", async () => {
    // Someone else's function, not Node's: it loads nothing.
    const source = `function require(name: string) { return name; }\nconst r = require;\nexport const value = r("x");`;
    expect(await violations("src/lib/auth/session.ts", source)).toEqual([]);
  });

  // Without these, a rule that rejected everything would pass every test above.
  it.each([
    ["the worker's queue module", "src/lib/worker/queue.ts", `import { createServiceClient } from "@/lib/supabase/service";\nexport const client = createServiceClient();`],
    ["a nested worker module, relatively", "src/lib/worker/enrichers/image.ts", `import { createServiceClient } from "../../supabase/service";\nexport const client = createServiceClient();`],
    ["a worker test", "src/lib/worker/queue.test.ts", `import { createServiceClient } from "@/lib/supabase/service";\nexport const client = createServiceClient();`],
    ["the module's own test", "src/lib/supabase/service.test.ts", `import { createServiceClient } from "./service";\nexport const client = createServiceClient();`],
    // The two capture-token modules (USE-17), each named as a file.
    ["the token management module", "src/lib/tokens/manage.ts", `import { createServiceClient } from "@/lib/supabase/service";\nexport const client = createServiceClient();`],
    ["the capture token context", "src/lib/capture/token-context.ts", `import { createServiceClient } from "../supabase/service";\nexport const client = createServiceClient();`],
    // The sign-up module (USE-106), named as a file by CLAUDE.md rule 2.
    ["the sign-up module", "src/lib/auth/sign-up.ts", `import { createServiceClient } from "../supabase/service";\nexport const client = createServiceClient();`],
    // The image-read module (USE-133), named as a file by CLAUDE.md rule 2.
    ["the image-read module", "src/lib/storage/read-own-image.ts", `import { serviceStorageHeaders } from "@/lib/supabase/service";\nexport const headers = serviceStorageHeaders;`],
    // The review sign-in module (USE-110), named as a file by CLAUDE.md rule 2.
    ["the review sign-in module", "src/lib/auth/review-sign-in.ts", `import { createServiceClient } from "@/lib/supabase/service";\nexport const client = createServiceClient();`],
  ])("can be loaded from %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual([]);
  });

  // The two token modules are allowed as files. Nothing beside them is.
  it.each([
    ["the token format module", "src/lib/tokens/format.ts"],
    ["another file in the tokens directory", "src/lib/tokens/other.ts"],
    ["a file below the tokens directory", "src/lib/tokens/manage/index.ts"],
    ["a look-alike of the management module", "src/lib/tokens/manage.tsx"],
    ["a test beside the management module", "src/lib/tokens/manage.test.ts"],
    ["the capture core", "src/lib/capture/capture.ts"],
    ["the session capture context", "src/lib/capture/context.ts"],
    ["the capture wiring", "src/lib/capture/deps.ts"],
    ["the capture authentication", "src/lib/capture/authenticate.ts"],
    ["the capture handlers", "src/lib/capture/handlers.ts"],
    ["a look-alike of the token context", "src/lib/capture/token-context-extra.ts"],
    ["a token context somewhere else", "src/lib/auth/token-context.ts"],
    // The sign-up module is allowed as a file. Its neighbours are not.
    ["the sign-up flow", "src/lib/auth/sign-up-flow.ts"],
    ["the sign-up server function", "src/lib/auth/sign-up-actions.ts"],
    ["the sign-up settings", "src/lib/auth/sign-up-settings.ts"],
    ["the sign-up words", "src/lib/auth/sign-up-state.ts"],
    ["a test beside the sign-up module", "src/lib/auth/sign-up.test.ts"],
    ["a look-alike of the sign-up module", "src/lib/auth/sign-up.tsx"],
    ["the sign-up module in another case", "src/lib/auth/Sign-up.ts"],
    ["the sign-in server functions", "src/lib/auth/actions.ts"],
    ["the create-account page", "src/app/sign-in/create/page.tsx"],
    // The image-read module is allowed as a file. Its neighbours are not.
    ["another file in the storage directory", "src/lib/storage/other.ts"],
    ["a look-alike of the image-read module", "src/lib/storage/read-own-image.evil.ts"],
    ["a test beside the image-read module", "src/lib/storage/read-own-image.test.ts"],
    ["the image-read module in a directory of another case", "src/lib/Storage/read-own-image.ts"],
    // The review sign-in module is allowed as a file. Its neighbours are not:
    // the code check holds no key, and the sign-in server functions reach the
    // key only through the module.
    ["the review code check", "src/lib/auth/review-code.ts"],
    ["the review settings", "src/lib/auth/review-settings.ts"],
    ["the review account's flag", "src/lib/auth/review-account.ts"],
    ["a test beside the review sign-in module", "src/lib/auth/review-sign-in.test.ts"],
    ["a look-alike of the review sign-in module", "src/lib/auth/review-sign-in.tsx"],
    ["the review sign-in module in another case", "src/lib/auth/Review-sign-in.ts"],
    ["the image route's handler", "src/lib/items/image-handler.ts"],
    ["the image route's wiring", "src/lib/items/deps.ts"],
    ["the image route", "src/app/api/items/[id]/image/route.ts"],
    ["a capture route", "src/app/api/capture/route.ts"],
    ["the settings page", "src/app/(app)/settings/page.tsx"],
    // The module's own test is one file. Look-alikes of it are not.
    ["a look-alike of the module's test", "src/lib/supabase/service.evil.ts"],
    ["the module's stories", "src/lib/supabase/service.stories.ts"],
    ["a test of the module in another language", "src/lib/supabase/service.test.tsx"],
    ["a test of the module in JavaScript", "src/lib/supabase/service.test.js"],
    ["a test of the module in upper case", "src/lib/supabase/Service.test.ts"],
    // The allowed files and directory are matched exactly, case included.
    ["a worker directory in another case", "src/lib/Worker/queue.ts"],
    ["a token module in another case", "src/lib/tokens/Manage.ts"],
  ])("cannot be loaded from %s", async (_name, file) => {
    const source = `import { createServiceClient } from "@/lib/supabase/service";\nexport const client = createServiceClient();`;
    expect(await violations(file, source)).toEqual(["restricted"]);
  });

  it.each([
    ["the token management module", "src/lib/tokens/manage.ts"],
    ["the capture token context", "src/lib/capture/token-context.ts"],
    ["the sign-up module", "src/lib/auth/sign-up.ts"],
    ["the image-read module", "src/lib/storage/read-own-image.ts"],
    ["the review sign-in module", "src/lib/auth/review-sign-in.ts"],
  ])("cannot be re-exported from %s", async (_name, file) => {
    expect(await violations(file, `export { createServiceClient } from "@/lib/supabase/service";`)).toEqual(["reexport"]);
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

  it("is not loaded anywhere in the real source tree outside the allowed files", async () => {
    // With this rule alone: the project's other rules are what made it slow (USE-200).
    const results = await new ESLint({ cwd: root, ruleFilter: ({ ruleId }) => ruleId === RULE }).lintFiles(["src", "tests", "scripts"]);
    const found = results.flatMap((result) => result.messages.filter((message) => message.ruleId === RULE).map(() => result.filePath));
    expect(found).toEqual([]);
    // Outside the worker, exactly the two token modules, the sign-up module,
    // the image-read module and the review sign-in module load it. Another
    // file would have to be added to the rule and to this list.
    const users = results
      .filter((result) => /supabase\/service["'`]/.test(result.source ?? readFileSync(result.filePath, "utf8")))
      .map((result) => path.relative(root, result.filePath).split(path.sep).join("/"))
      .filter((file) => !file.startsWith("src/lib/worker/") && !file.endsWith(".test.ts"));
    expect(users.sort()).toEqual(["src/lib/auth/review-sign-in.ts", "src/lib/auth/sign-up.ts", "src/lib/capture/token-context.ts", "src/lib/storage/read-own-image.ts", "src/lib/tokens/manage.ts"]);
    // And the tree does include a legitimate use, so the check above looked at something.
    expect(results.some((result) => result.filePath.endsWith(path.join("src", "lib", "worker", "queue.ts")))).toBe(true);
    // Lints the whole tree. With every rule it took 11 s at a load of 16 and
    // went past 60 s at a load of about 57 (USE-200); with this rule alone it
    // takes 4 s at a load of 25. At the lowest priority, within the whole test
    // run, it took up to 90 s (USE-234). The tree keeps growing, and the limit
    // guards no speed, so it is set far beyond that.
  }, 240_000);
});
