import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// Runs the project's real ESLint configuration over small pieces of source,
// as if they were saved at the given path. This is the rule that keeps the
// content main key's settings, and its reader, inside src/lib/crypto/
// (USE-134, threat 209). The setting's name is built here at run time, so
// this file does not trip the rule it tests.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RULE = "tuckaway/content-key-read";
const KEY = ["CONTENT", "KEY"].join("_");
const CHECK = `${KEY}_CHECK`;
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

const READS: [name: string, source: string][] = [
  ["a property of process.env", `export const key = process.env.${KEY};`],
  ["the check value's property", `export const check = process.env.${CHECK};`],
  ["a string in brackets", `export const key = process.env["${KEY}"];`],
  ["a template in brackets", `export const key = (env: Record<string, string>) => env[\`${KEY}\`];`],
  ["a destructured name", `export const { ${KEY} } = process.env;`],
  ["a destructured name, renamed", `const { ${KEY}: key } = process.env;\nexport { key };`],
  ["a destructured string key", `const { "${KEY}": key } = process.env;\nexport { key };`],
  ["a name that starts with it", `export const next = process.env.${KEY}_NEXT;`],
  // USE-142: the next main key's check value, as a string.
  ["the next key's check value, in brackets", `export const next = process.env["${KEY}_NEXT_CHECK"];`],
  ["a type that names it", `export type Settings = { ${KEY}?: string };`],
  ["a string handed to a reader", `export const read = (get: (name: string) => string) => get("${KEY}");`],
];

describe("the content main key's settings", () => {
  // The first case starts ESLint, which a busy machine stretched past the
  // five seconds a test then had (USE-158).
  it.each(READS)("cannot be read in the app's code through %s", async (_name, source) => {
    expect(await violations("src/lib/capture/handlers.ts", source)).toEqual(["name"]);
  }, 60_000);

  it.each([
    ["the rest of src/lib/crypto", "src/lib/crypto/account-key.ts"],
    ["the crypto module's public surface", "src/lib/crypto/index.ts"],
    ["a look-alike of the reader", "src/lib/crypto/main-key.tsx"],
    ["a look-alike of the reader's test", "src/lib/crypto/main-key.test.tsx"],
    ["a test elsewhere under src", "src/lib/capture/handlers.test.ts"],
    ["the session's door to its key", "src/lib/keys/session.ts"],
    ["the token module", "src/lib/capture/token-context.ts"],
    ["the worker", "src/lib/worker/queue.ts"],
    ["a page", "src/app/(app)/settings/page.tsx"],
    ["the share worker, a browser script", "src/lib/share/worker/index.ts"],
    ["another script", "scripts/worker-run.mjs"],
    ["a look-alike of the owner's script", "scripts/content-key.ts"],
  ])("cannot be named in %s", async (_name, file) => {
    expect(await violations(file, `export const key = process.env["${KEY}"];`)).toEqual(["name"]);
  });

  it.each([
    // What QA found: a value in next.config.ts's env goes into every browser script that reads it.
    ["the Next.js settings, whose env reaches the browser", "next.config.ts", `const config = { env: { LEAK: process.env.${KEY} } };\nexport default config;`],
    ["another settings file at the top", "vitest.config.mts", `export const key = process.env["${KEY}"];`],
    ["a new file at the top", "instrumentation.ts", `export const { ${KEY} } = process.env;`],
    ["a lint rule", "eslint-rules/some-rule.mjs", `export const key = process.env.${KEY};`],
    ["a test outside tests/", "android/twa-manifest.test.ts", `export const key = process.env.${CHECK};`],
    ["a browser script in public/", "public/helper.js", `self.key = self["${KEY}"];`],
  ])("cannot be named outside src/ and scripts/ either: %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual(["name"]);
  });

  it.each([
    ["the reader itself", "src/lib/crypto/main-key.ts"],
    ["the reader's own test", "src/lib/crypto/main-key.test.ts"],
    ["the owner's script that makes the key", "scripts/content-key.mjs"],
    ["that script's test", "scripts/content-key.test.ts"],
    ["the check for secrets in public files", "scripts/check-live.mjs"],
    ["the restore tool, which reads the owner's key file (USE-47)", "scripts/backup-restore.mjs"],
    ["the restore tool's test", "scripts/backup-restore.test.ts"],
    // tests/ is not covered: the test set-up gives every test a made-up key.
    ["the test set-up", "tests/content-key-env.ts"],
    ["a database test", "tests/db/account-keys.test.ts"],
  ])("can be named in %s", async (_name, file) => {
    expect(await violations(file, `export const key = process.env.${KEY};\nexport const check = process.env["${CHECK}"];`)).toEqual([]);
  });

  it.each([
    ["a message that mentions the setting", `export const help = "Set ${KEY} first, then deploy.";`],
    ["the setting's name in another case", `export const name = "${KEY.toLowerCase()}";`],
    ["a name that only ends with it", `export const MY_${KEY} = 1;`],
    ["the words in another order", `export const KEY_CONTENT = 1;`],
    ["a name in camel case", `export const contentKey = 1;`],
  ])("leaves %s alone", async (_name, source) => {
    expect(await violations("src/lib/capture/handlers.ts", source)).toEqual([]);
  });

  // Stated so nobody reads the rule as more than it is.
  it("does not catch a name built at run time", async () => {
    for (const source of [
      `export const key = process.env["CONTENT" + "_KEY"];`,
      `const part = "KEY";\nexport const key = process.env[\`CONTENT_\${part}\`];`,
      `export const key = Object.entries(process.env).find(([name]) => name.startsWith("CONTENT"));`,
    ]) {
      expect(await violations("src/lib/capture/handlers.ts", source)).toEqual([]);
    }
  });
});

describe("the main key's reader, src/lib/crypto/main-key", () => {
  // Each source calls what it loads, so the load is the one thing refused.
  it.each([
    ["the alias", "src/lib/keys/session.ts", `import { readMainKey } from "@/lib/crypto/main-key";\nexport const read = () => readMainKey();`],
    ["the alias with an extension", "src/lib/keys/session.ts", `import { readMainKey } from "@/lib/crypto/main-key.ts";\nexport const read = () => readMainKey();`],
    ["the alias in another case", "src/lib/keys/session.ts", `import { readMainKey } from "@/lib/crypto/Main-Key";\nexport const read = () => readMainKey();`],
    ["a relative path", "src/lib/keys/session.ts", `import { readMainKey } from "../crypto/main-key";\nexport const read = () => readMainKey();`],
    ["a type-only import", "src/lib/keys/session.ts", `import type { MainKey } from "@/lib/crypto/main-key";\nexport type Key = MainKey;`],
    ["an import type expression", "src/lib/keys/session.ts", `export type Key = import("@/lib/crypto/main-key").MainKey;`],
    ["import()", "src/app/api/capture/route.ts", `export const load = () => import("@/lib/crypto/main-key");`],
    ["require()", "scripts/some-tool.mjs", `const { readMainKey } = require("../src/lib/crypto/main-key");\nmodule.exports = readMainKey;`],
    ["a test outside src/lib/crypto", "tests/db/some.test.ts", `import { readMainKey } from "@/lib/crypto/main-key";\nexport const read = () => readMainKey();`],
    ["a test under src elsewhere", "src/lib/capture/handlers.test.ts", `import { readMainKey } from "../crypto/main-key";\nexport const read = () => readMainKey();`],
  ])("cannot be loaded outside src/lib/crypto/ through %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual(["import"]);
  });

  it("is followed in every file it is loaded in, so a load outside src/lib/crypto/ that hands it on is refused twice", async () => {
    expect(await violations("src/lib/keys/session.ts", `import { readMainKey } from "@/lib/crypto/main-key";\nexport const read = readMainKey;`)).toEqual(["import", "passed"]);
  });

  it.each([
    ["inside src/lib/crypto/", "src/lib/crypto/index.ts", `export { readMainKey } from "./main-key";`],
    ["as a star", "src/lib/crypto/index.ts", `export * from "./main-key";`],
    ["from outside", "src/lib/keys/session.ts", `export { readMainKey as read } from "@/lib/crypto/main-key";`],
  ])("cannot be re-exported %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual(["reexport"]);
  });

  // Inside src/lib/crypto/ too (USE-160): src/lib/crypto/index.ts could
  // otherwise hand out a loader that gives the reader to whoever names it.
  it.each([
    ["the worker, where the service-key rule allows it", "src/lib/worker/queue.ts"],
    ["the token module", "src/lib/capture/token-context.ts"],
    ["a page", "src/app/(app)/settings/page.tsx"],
    ["the crypto folder's public surface", "src/lib/crypto/index.ts"],
    ["another module in the crypto folder", "src/lib/crypto/other.ts"],
  ])("cannot be reached by an import() or require() this rule cannot read, in %s", async (_name, file) => {
    expect(await violations(file, `export const load = (name: string) => import(name);`)).toEqual(["computed"]);
    expect(await violations(file, `export const load = (name: string) => require(name);`)).toEqual(["computed"]);
    expect(await violations(file, `export const load = (name: string) => import(\`./\${name}\`);`)).toEqual(["computed"]);
  });

  // Without these, a rule that refused everything would pass every test above.
  it.each([
    ["the account-key module", "src/lib/crypto/account-key.ts", `import { readMainKey } from "./main-key";\nexport const read = () => readMainKey().kekId;`],
    ["the reader's own test", "src/lib/crypto/main-key.test.ts", `import { readMainKey } from "./main-key";\nexport const read = () => readMainKey().kekId;`],
    ["an import() it can read, of another module, inside src/lib/crypto/", "src/lib/crypto/other.ts", `export const load = () => import("./fields");`],
    ["the public surface, from the session's door", "src/lib/keys/session.ts", `import { openAccountKey } from "@/lib/crypto";\nexport const open = openAccountKey;`],
    ["the public surface, from a test", "tests/db/some.test.ts", `import { newWrappedCandidate } from "@/lib/crypto";\nexport const make = newWrappedCandidate;`],
    ["a module with a similar name", "src/lib/keys/session.ts", `import { thing } from "@/lib/crypto/main-key-format";\nimport { other } from "@/lib/keys/main-key";\nexport const both = [thing, other];`],
  ])("can be used as intended: %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual([]);
  });
});

// What a static import of the reader gives may only be called where it is
// loaded (USE-153): never exported, stored or passed on. Checked in the two
// files of src/lib/crypto/ where handing it on would matter most.
describe("what the reader gives, inside src/lib/crypto/", () => {
  const FILES = ["src/lib/crypto/account-key.ts", "src/lib/crypto/index.ts"];
  const named = `import { readMainKey } from "./main-key";\n`;
  const namespace = `import * as m from "./main-key";\n`;

  const REFUSED: [name: string, source: string, messages: string[]][] = [
    ["exported by name", `${named}export { readMainKey };`, ["reexport"]],
    ["exported under another name", `${named}export { readMainKey as read };`, ["reexport"]],
    ["exported as the default", `${named}export default readMainKey;`, ["reexport"]],
    ["exported with export =", `import m = require("./main-key");\nexport = m;`, ["reexport"]],
    ["exported with export import", `export import m = require("./main-key");`, ["reexport"]],
    ["stored in an exported name", `${named}export const alias = readMainKey;`, ["passed"]],
    ["stored in an exported object", `${named}export const api = { readMainKey };`, ["passed"]],
    ["stored, then exported", `${named}const r = readMainKey;\nexport { r };`, ["passed"]],
    ["returned by an exported function", `${named}export const get = () => readMainKey;`, ["passed"]],
    ["handed to a function", `${named}declare function register(read: unknown): void;\nregister(readMainKey);`, ["passed"]],
    ["called through call()", `${named}export const main = () => readMainKey.call(null);`, ["passed"]],
    ["as a namespace, exported", `${namespace}export { m };`, ["reexport"]],
    ["as a namespace's member, stored", `${namespace}export const r = m.readMainKey;`, ["passed"]],
    ["as a namespace, handed to a function", `${namespace}declare function register(read: unknown): void;\nregister(m);`, ["passed"]],
    ["as a type, exported", `import type { MainKey } from "./main-key";\nexport type { MainKey };`, ["reexport"]],
  ];

  for (const file of FILES) {
    it.each(REFUSED)(`cannot be handed on in ${file}: %s`, async (_name, source, messages) => {
      expect(await violations(file, source)).toEqual(messages);
    });

    it.each([
      ["called inside an exported function", `${named}export function kekId(): string {\n  return readMainKey().kekId;\n}`],
      ["called through a namespace", `${namespace}export const kekId = () => m.readMainKey().kekId;`],
      ["called through a namespace with a written-out key", `${namespace}export const kekId = () => m["readMainKey"]().kekId;`],
      ["called through import x = require()", `import m = require("./main-key");\nexport const kekId = () => m.readMainKey().kekId;`],
      ["a type for a parameter", `import type { MainKey } from "./main-key";\nexport const idOf = (main: MainKey) => main.kekId;`],
      ["typeof in a type", `${named}export type Read = ReturnType<typeof readMainKey>;`],
      ["typeof a namespace's member in a type", `${namespace}export type Read = ReturnType<typeof m.readMainKey>;`],
      ["a namespace's type", `${namespace}export const idOf = (main: m.MainKey) => main.kekId;`],
    ])(`can be %s in ${file}`, async (_name, source) => {
      expect(await violations(file, source)).toEqual([]);
    });
  }

  it.each([
    ["import()", `export const load = () => import("./main-key");`],
    ["require()", `export const load = () => require("./main-key");`],
    ["import() with another spelling", `export const load = () => import("@/lib/crypto/main-key.ts");`],
  ])("cannot be loaded with %s, which this rule could not follow, elsewhere in src/lib/crypto/", async (_name, source) => {
    expect(await violations("src/lib/crypto/other.ts", source)).toEqual(["dynamic"]);
  });

  it("can be loaded with import() by the reader's own test, which needs a fresh module for each test, and by no look-alike of it", async () => {
    const source = `export const fresh = async () => (await import("./main-key")).readMainKey;`;
    expect(await violations("src/lib/crypto/main-key.test.ts", source)).toEqual([]);
    expect(await violations("src/lib/crypto/main-key.test.tsx", source)).toEqual(["dynamic"]);
    expect(await violations("src/lib/crypto/account-key.test.ts", source)).toEqual(["dynamic"]);
  });
});

describe("the real source tree", () => {
  it("reads the main key in the allowed files only, and loads its reader only inside src/lib/crypto/", async () => {
    // Every folder that holds code, and the files at the top such as
    // next.config.ts. Named one by one: in the main checkout, "." would also
    // reach the agents' worktrees under .claude/. With this rule alone: the
    // project's other rules are what made it slow (USE-200). public/ has no
    // code of its own: the one script there is the share worker, built from
    // src/lib/share/worker/ (USE-388), and it isn't in the repository.
    expect(readdirSync(path.join(root, "public"), { recursive: true, encoding: "utf8" }).filter((file) => /\.[cm]?[jt]sx?$/.test(file) && file !== "sw.js")).toEqual([]);
    const results = await new ESLint({ cwd: root, ruleFilter: ({ ruleId }) => ruleId === RULE }).lintFiles(["src", "tests", "scripts", "eslint-rules", "android", "*.{ts,mts,cts,js,mjs,cjs}"]);
    const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");
    expect(results.map((result) => relative(result.filePath))).toEqual(expect.arrayContaining(["next.config.ts", "eslint.config.mjs", "src/lib/share/worker/index.ts"]));
    const found = results.flatMap((result) => result.messages.filter((message) => message.ruleId === RULE).map(() => result.filePath));
    expect(found).toEqual([]);
    const sourceOf = (result: ESLint.LintResult) => result.source ?? readFileSync(result.filePath, "utf8");
    // Outside tests, the setting's name is written in exactly these files. The
    // rule itself names it in its notes and messages, which only mention it.
    const naming = results
      .filter((result) => /^(?!tests\/).*(?<!\.test\.ts)$/.test(relative(result.filePath)) && new RegExp(`\\b${KEY}`).test(sourceOf(result)))
      .map((result) => relative(result.filePath))
      .sort();
    expect(naming).toEqual(["eslint-rules/content-key-read.mjs", "scripts/backup-restore.mjs", "scripts/check-live.mjs", "scripts/content-key.mjs", "scripts/restore-values.mjs", "src/lib/crypto/errors.ts", "src/lib/crypto/main-key.ts"]);
    // errors.ts names them only inside its fixed log lines, which the rule
    // allows: the main key's two settings, and the next key's (USE-142).
    expect(sourceOf(results.find((result) => relative(result.filePath) === "src/lib/crypto/errors.ts")!).match(new RegExp(`${KEY}\\w*`, "g"))).toEqual([
      `${KEY}_NEXT`,
      `${KEY}_NEXT_CHECK`,
      KEY,
      CHECK,
    ]);
    // Only src/lib/crypto/ loads the reader, and it does, so the check above
    // looked at something. This file and the rule are left out: they name the
    // module without loading it.
    const loaders = results
      .filter((result) => /crypto\/main-key["'`]|\.\/main-key["'`]/.test(sourceOf(result)))
      .map((result) => relative(result.filePath))
      .filter((file) => file !== "src/lib/crypto/content-key-rule.test.ts" && file !== "eslint-rules/content-key-read.mjs")
      .sort();
    expect(loaders).toEqual(["src/lib/crypto/account-key.ts", "src/lib/crypto/backup-proof.ts", "src/lib/crypto/main-key.test.ts"]);
    // Lints the whole tree. With every rule it took 11 s at a load of 16 and
    // went past 60 s at a load of about 57 (USE-200); with this rule alone it
    // takes 4 s at a load of 25. At the lowest priority, within the whole test
    // run, it took up to 90 s (USE-234). The tree keeps growing, and the limit
    // guards no speed, so it is set far beyond that.
  }, 240_000);
});
