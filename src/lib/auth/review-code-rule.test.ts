import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// Runs the project's real ESLint configuration over small pieces of source,
// as if they were saved at the given path. This is the rule that keeps the
// review code's setting inside src/lib/auth/review-settings.ts, and that
// module's loaders to the code check and next.config.ts (USE-110, threat
// 260). The setting's name is built here at run time, so this file does not
// trip the rule it tests.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RULE = "tuckaway/review-code-read";
const NAME = ["REVIEW", "ACCOUNT", "CODE"].join("_");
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

describe("the review code's setting", () => {
  // The first case starts ESLint, which a busy machine stretched past the
  // five seconds a test then had (USE-158).
  it.each([
    ["a property of process.env", `export const code = process.env.${NAME};`],
    ["a string in brackets", `export const code = process.env["${NAME}"];`],
    ["a template in brackets", `export const code = (env: Record<string, string>) => env[\`${NAME}\`];`],
    ["a destructured name", `export const { ${NAME} } = process.env;`],
    ["a destructured name, renamed", `const { ${NAME}: code } = process.env;\nexport { code };`],
    ["a destructured string key", `const { "${NAME}": code } = process.env;\nexport { code };`],
    ["a type that names it", `export type Settings = { ${NAME}?: string };`],
    ["a string handed to a reader", `export const read = (get: (name: string) => string) => get("${NAME}");`],
  ])("cannot be read in the app's code through %s", async (_name, source) => {
    expect(await violations("src/lib/auth/actions.ts", source)).toEqual(["name"]);
  }, 60_000);

  it.each([
    ["the code check, which asks the settings module", "src/lib/auth/review-code.ts"],
    ["the review sign-in module, which holds the service key", "src/lib/auth/review-sign-in.ts"],
    ["the module that reads the mark", "src/lib/auth/review-account.ts"],
    ["a page", "src/app/sign-in/page.tsx"],
    ["a look-alike of the settings module", "src/lib/auth/review-settings.tsx"],
    ["a test elsewhere under src", "src/lib/auth/actions.test.ts"],
    ["the Next.js settings, whose env reaches the browser", "next.config.ts"],
    ["a new file at the top", "instrumentation.ts"],
    ["a script", "scripts/review-code-new.mjs"],
    ["a lint rule", "eslint-rules/some-rule.mjs"],
  ])("cannot be named in %s", async (_name, file) => {
    expect(await violations(file, `export const code = process.env["${NAME}"];`)).toEqual(["name"]);
  });

  it.each([
    ["the settings module", "src/lib/auth/review-settings.ts"],
    ["its own test", "src/lib/auth/review-settings.test.ts"],
    ["the code check's test", "src/lib/auth/review-code.test.ts"],
    // tests/ is not covered: the built app's tests give the server made-up values.
    ["a built app test", "tests/built/review-sign-in.test.ts"],
  ])("can be named in %s", async (_name, file) => {
    expect(await violations(file, `export const code = process.env.${NAME};`)).toEqual([]);
  });

  it.each([
    ["a message that mentions the setting", `export const help = "Set ${NAME} on Vercel.";`],
    ["the setting's name in another case", `export const name = "${NAME.toLowerCase()}";`],
    ["the address's setting", `export const email = process.env.REVIEW_ACCOUNT_EMAIL;`],
    ["a name that only ends with it", `export const MY_${NAME} = 1;`],
  ])("leaves %s alone", async (_name, source) => {
    expect(await violations("src/lib/auth/actions.ts", source)).toEqual([]);
  });

  // Stated so nobody reads the rule as more than it is.
  it("does not catch a name built at run time", async () => {
    expect(await violations("src/lib/auth/actions.ts", `export const code = process.env["REVIEW_ACCOUNT" + "_CODE"];`)).toEqual([]);
  });
});

describe("the settings module, src/lib/auth/review-settings", () => {
  it.each([
    ["the alias", "src/lib/auth/actions.ts", `import { reviewSettings } from "@/lib/auth/review-settings";\nexport const read = () => reviewSettings(process.env);`],
    ["a relative path", "src/lib/auth/actions.ts", `import { reviewSettings } from "./review-settings";\nexport const read = () => reviewSettings(process.env);`],
    ["a path with an extension", "src/lib/auth/actions.ts", `import { reviewSettings } from "./review-settings.ts";\nexport const read = () => reviewSettings(process.env);`],
    ["a path in another case", "src/lib/auth/actions.ts", `import { reviewSettings } from "./Review-Settings";\nexport const read = () => reviewSettings(process.env);`],
    ["a type-only import", "src/lib/auth/review-sign-in.ts", `import type { ReviewSettings } from "./review-settings";\nexport type Settings = ReviewSettings;`],
    ["an import type expression", "src/lib/auth/review-account.ts", `export type Settings = import("./review-settings").ReviewSettings;`],
    ["import()", "src/app/sign-in/page.tsx", `export const load = () => import("@/lib/auth/review-settings");`],
    ["require()", "scripts/review-code-new.mjs", `const { reviewSettings } = require("../src/lib/auth/review-settings");\nmodule.exports = reviewSettings;`],
    ["a test outside its own", "tests/built/some.test.ts", `import { reviewSettings } from "@/lib/auth/review-settings";\nexport const read = () => reviewSettings({});`],
  ])("cannot be loaded but by the code check and next.config.ts, through %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual(["import"]);
  });

  it.each([
    ["from the code check", "src/lib/auth/review-code.ts", `export { reviewSettings } from "./review-settings";`],
    ["as a star", "src/lib/auth/index.ts", `export * from "./review-settings";`],
  ])("cannot be re-exported %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual(["reexport"]);
  });

  it.each([
    ["the code check", "src/lib/auth/review-code.ts", `import { reviewSettings } from "./review-settings";\nexport const on = () => reviewSettings(process.env) !== null;`],
    ["next.config.ts", "next.config.ts", `import { reviewSettings } from "./src/lib/auth/review-settings";\nreviewSettings(process.env);\nexport default {};`],
    ["its own test", "src/lib/auth/review-settings.test.ts", `import { reviewSettings } from "./review-settings";\nexport const read = () => reviewSettings({});`],
  ])("can be loaded by %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual([]);
  });

  it("is loaded by both of them", () => {
    expect(readFileSync(path.join(root, "src/lib/auth/review-code.ts"), "utf8")).toContain('from "./review-settings"');
    expect(readFileSync(path.join(root, "next.config.ts"), "utf8")).toContain('from "./src/lib/auth/review-settings"');
  });
});
