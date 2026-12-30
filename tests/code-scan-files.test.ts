import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

// GitHub's code scanning leaves out the tests and the helpers in tests/ that
// only tests use (USE-408, threat 23), by the list in
// .github/codeql/codeql-config.yml. A helper outside tests/ counts as real and
// is scanned.
// A list can't be right for ever by itself: a script can start to use a test
// helper, and a new line can cover more than it was meant to. So this works
// out which files something real runs, from the code, and compares.

const ROOT = process.cwd();
const LIST = ".github/codeql/codeql-config.yml";
const WORKFLOW = ".github/workflows/codeql.yml";

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST = /\.test\.ts$/;

type Repository = {
  /** Every file git tracks. */
  files: readonly string[];
  read: (file: string) => string;
  /** The lines of `paths-ignore`. */
  list: readonly string[];
};

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

/** The list's lines, and every other line that is not a comment. */
function readList(text: string) {
  const list: string[] = [];
  const others: string[] = [];
  for (const line of text.split("\n")) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const entry = line.match(/^ {2}- "([^"\\]+)"$/)?.[1];
    if (entry === undefined) others.push(line);
    else list.push(entry);
  }
  return { list, others };
}

/**
 * The files a line leaves out, or null for a line in a form this test doesn't
 * know. The forms: names joined by `/`, with at most one `*`, which stands for
 * any characters inside one name; `**` and `/` in front, for any folders
 * before it; `/` and `**` behind. GitHub takes `?`, `+`, `[`, `]` and `!` as
 * the characters themselves, so a line with one of them would leave out
 * something else than it seems to.
 */
function ruleOf(line: string): RegExp | null {
  const names = line
    .replace(/^\*\*\//, "")
    .replace(/\/\*\*$/, "")
    .split("/");
  if (!names.every((name) => /^[\w.*-]*\w[\w.*-]*$/.test(name))) return null;
  if (names.join("/").split("*").length > 2) return null;
  const inside = names.map((name) => name.replaceAll(".", "\\.").replaceAll("*", "[^/]*")).join("/");
  // The name of a folder leaves out everything below it, `/**` or not.
  return new RegExp(`^${line.startsWith("**/") ? "(?:.*/)?" : ""}${inside}(?:/.*)?$`);
}

const isImportMetaUrl = (node: ts.Node | undefined) =>
  node !== undefined && ts.isPropertyAccessExpression(node) && node.name.text === "url" && ts.isMetaProperty(node.expression);

type Loads = { imports: string[]; addresses: string[] };

const parsed = new Map<string, Loads>();

/** What a code file loads by a fixed name: by `import`, `import()`, `export … from` or `require()`, and by `new URL("…", import.meta.url)`. */
function loadsOf(file: string, code: string): Loads {
  const key = `${file}\n${code}`;
  const known = parsed.get(key);
  if (known) return known;
  const loads: Loads = { imports: [], addresses: [] };
  const take = (into: string[], node: ts.Node | undefined) => {
    if (node && ts.isStringLiteralLike(node)) into.push(node.text);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) take(loads.imports, node.moduleSpecifier);
    else if (ts.isExternalModuleReference(node)) take(loads.imports, node.expression);
    else if (ts.isCallExpression(node)) {
      const { expression } = node;
      if (expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(expression) && expression.text === "require")) take(loads.imports, node.arguments[0]);
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" && isImportMetaUrl(node.arguments?.[1])) {
      take(loads.addresses, node.arguments?.[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest));
  parsed.set(key, loads);
  return loads;
}

const ENDINGS = [".ts", ".tsx", ".mts", ".cts", ".mjs", ".js", ".jsx", ".cjs"];

/** The tracked file that a name in `from` stands for. */
function fileFor(from: string, name: string, tracked: ReadonlySet<string>): string | undefined {
  const base = name.startsWith("@/") ? path.posix.join("src", name.slice(2)) : path.posix.join(path.posix.dirname(from), name);
  return [
    base,
    ...ENDINGS.map((ending) => base + ending),
    // TypeScript lets an import name the file that would be built.
    base.replace(/\.([cm]?)js(x?)$/, ".$1ts$2"),
    ...ENDINGS.map((ending) => `${base}/index${ending}`),
  ].find((file) => tracked.has(file));
}

/** The code files that package.json's commands and the workflows name. */
function namedByCommands({ files, read }: Repository): string[] {
  const tracked = new Set(files);
  const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  const workflows = files.filter((file) => /^\.github\/(?:workflows|actions)\/.*\.ya?ml$/.test(file)).map((file) => read(file).replace(/^\s*#.*$/gm, ""));
  const words = [...Object.values(scripts), ...workflows].join("\n").match(/[\w@./-]+/g) ?? [];
  return [...new Set(words.map((word) => word.replace(/^\.\//, "")))].filter((word) => CODE.test(word) && tracked.has(word));
}

/**
 * The code files that the app, a script or a workflow runs, each with why, and
 * the imports that lead to no tracked file. It starts from every code file
 * that isn't a test and is outside tests/, and from what the commands name.
 */
function realFiles(repository: Repository) {
  const { files, read } = repository;
  const tracked = new Set(files);
  const why = new Map<string, string>();
  for (const file of files) if (CODE.test(file) && !TEST.test(file) && !file.startsWith("tests/")) why.set(file, "isn't a test");
  for (const file of namedByCommands(repository)) if (!why.has(file)) why.set(file, "package.json or a workflow names");
  const lost: string[] = [];
  // A Map hands out what is added to it on the way, so this goes on until
  // nothing new is reached.
  for (const file of why.keys()) {
    const { imports, addresses } = loadsOf(file, read(file));
    const local = imports.filter((name) => /^(?:\.{1,2}(?:\/|$)|@\/)/.test(name));
    for (const name of local) if (fileFor(file, name, tracked) === undefined) lost.push(`${file}: ${name}`);
    for (const name of [...local, ...addresses]) {
      const next = fileFor(file, name, tracked);
      if (next !== undefined && CODE.test(next) && !why.has(next)) why.set(next, `${file} loads`);
    }
  }
  return { why, lost };
}

/** What to change in the list, one sentence for each line. Empty when it leaves out exactly the files that nothing real runs. */
function changesNeeded(repository: Repository): string[] {
  const { why } = realFiles(repository);
  const rules = repository.list.map((line) => ({ line, rule: ruleOf(line) }));
  const wrong = rules.flatMap(({ line, rule }) => {
    const [first, ...more] = [...why.keys()].filter((file) => rule?.test(file));
    if (first === undefined) return [];
    const reason = why.get(first) === "isn't a test" ? `${first}, which isn't a test` : `${first}, which ${why.get(first)}`;
    return [`Remove or narrow "${line}": it leaves out ${reason}${more.length > 0 ? `, and ${more.length} more` : ""}.`];
  });
  const missing = repository.files.filter((file) => CODE.test(file) && !why.has(file) && !rules.some(({ rule }) => rule?.test(file)));
  return [...wrong, ...missing.map((file) => `Add "${file}": only tests use it.`)];
}

/** Whether a code file holds nothing but `export { … } from "@/…"`. */
function onlyPassesOn(file: string, code: string): boolean {
  const { statements } = ts.createSourceFile(file, code, ts.ScriptTarget.Latest);
  return (
    statements.length > 0 &&
    statements.every(
      (statement) =>
        ts.isExportDeclaration(statement) &&
        statement.exportClause !== undefined &&
        ts.isNamedExports(statement.exportClause) &&
        statement.moduleSpecifier !== undefined &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text.startsWith("@/"),
    )
  );
}

const { list, others } = readList(read(LIST));
const repository: Repository = {
  // A file deleted but not yet committed is still tracked.
  files: execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((file) => file !== "" && existsSync(path.join(ROOT, file))),
  read,
  list,
};

describe("the list of files that the code scan leaves out", () => {
  it("names every helper in tests/ that only tests use, and nothing that the app, a script or a workflow runs", () => {
    expect(changesNeeded(repository)).toEqual([]);
  });

  it("is checked against every file that an import in the app or a script leads to", () => {
    const { why, lost } = realFiles(repository);
    expect(lost).toEqual([]);
    // Reached only by a script's import, by the test configuration's, and
    // from src/app through the `@/` name.
    expect(why.get("tests/built/chrome.ts")).toMatch(/^scripts\/.* loads$/);
    expect(why.get("tests/far-zones.mjs")).toBe("vitest.config.mts loads");
    expect(fileFor("src/app/page.tsx", "@/lib/android/asset-links", new Set(repository.files))).toBe("src/lib/android/asset-links.ts");
  });

  it("holds a name and lines in a form that this test and GitHub read alike, and nothing else", () => {
    expect(others).toEqual([expect.stringMatching(/^name: \S/), "paths-ignore:"]);
    expect(list).not.toEqual([]);
    expect(list.filter((line) => ruleOf(line) === null)).toEqual([]);
  });
});

describe("a change that the list would have to follow", () => {
  it("is found when a line covers scripts", () => {
    const [change, ...more] = changesNeeded({ ...repository, list: [...list, "scripts/**"] });
    expect(change).toMatch(/^Remove or narrow "scripts\/\*\*": it leaves out scripts\/\S+, which isn't a test, and \d+ more\.$/);
    expect(more).toEqual([]);
  });

  it("is found when an app file loads a test helper", () => {
    const loading = (line: string) => changesNeeded({ ...repository, read: (file) => (file === "src/proxy.ts" ? `${read(file)}\n${line}\n` : read(file)) });
    const change = expect.stringContaining(`Remove or narrow "tests/db/**": it leaves out tests/db/totp.ts, which src/proxy.ts loads`);
    for (const line of [
      `import "../tests/db/totp";`,
      `import "@/../tests/db/totp.ts";`,
      `export { totp } from "../tests/db/totp";`,
      `void import("../tests/db/totp");`,
      `new URL("../tests/db/totp.ts", import.meta.url);`,
    ]) {
      expect(loading(line), line).toContainEqual(change);
    }
  });

  it("is found when a command in package.json names a test helper", () => {
    const commands = JSON.stringify({ scripts: { odd: "node ./tests/db/totp.ts" } });
    expect(changesNeeded({ ...repository, read: (file) => (file === "package.json" ? commands : read(file)) })).toContainEqual(
      expect.stringContaining(`Remove or narrow "tests/db/**": it leaves out tests/db/totp.ts, which package.json or a workflow names`),
    );
  });

  it("is found when a helper in tests/ that only tests use has no line", () => {
    expect(changesNeeded({ ...repository, list: list.filter((line) => line !== "tests/built/png.ts") })).toEqual([`Add "tests/built/png.ts": only tests use it.`]);
  });
});

describe("a line of the list", () => {
  it.each([
    ["tests/built/png.ts", "tests/built/png.ts", "tests/built/png.tsx"],
    ["tests/live", "tests/live/guards.ts", "tests/live-guards.ts"],
    ["tests/*.ts", "tests/sealed.ts", "tests/db/mail.ts"],
    ["tests/db/**", "tests/db/a/b.ts", "tests/dbx/a.ts"],
    ["**/*.test.ts", "src/a/b.test.ts", "src/a/b-test.ts"],
    ["**/*.test.ts", "b.test.ts", "b.test.tsx"],
  ])("%s covers %s and not %s", (line, covered, not) => {
    expect(ruleOf(line)?.test(covered)).toBe(true);
    expect(ruleOf(line)?.test(not)).toBe(false);
  });

  it.each(["src/app/[id]/page.tsx", "!tests/built/chrome.ts", "tests/?.ts", "tests/a+b.ts", "tests/**/x.ts", "tests/*/*.ts", "**", "*", "./tests", "/tests", "tests/", "../x", "tests\\db", ""])(
    "in the form %j is refused",
    (line) => {
      expect(ruleOf(line)).toBeNull();
    },
  );
});

describe("a folder whose name starts with a dot", () => {
  // The scanner reads no code there but .github's, whatever the list says.
  it("holds no code of its own, only lines that pass on what a scanned file exports", () => {
    const hidden = repository.files.filter((file) => CODE.test(file) && /(?:^|\/)\.[^/]+\//.test(file) && !file.startsWith(".github/"));
    expect(hidden).toContain("src/app/.well-known/assetlinks.json/route.ts");
    expect(hidden.filter((file) => !onlyPassesOn(file, read(file)))).toEqual([]);
  });

  it.each([
    [true, `// Why.\nexport { a as GET } from "@/lib/a";\n`],
    [false, `export { a as GET } from "@/lib/a";\nexport const dynamic = "force-static";\n`],
    [false, `export * from "@/lib/a";\n`],
    [false, `export { a } from "./a";\n`],
    [false, `export { a };\n`],
    [false, ``],
  ])("is right (%s) with %j", (right, code) => {
    expect(onlyPassesOn("route.ts", code)).toBe(right);
  });
});

/** What the scan's workflow says without its comments, with a stand-in for each action's commit. */
const SCAN = `
name: CodeQL
on:
  push:
    branches: [main]
  pull_request:
    branches: [main]
  schedule:
    - cron: "40 5 * * 3"
permissions:
  contents: read
concurrency:
  group: codeql-\${{ github.event_name }}-\${{ github.event_name == 'pull_request' && github.ref || github.sha }}
  cancel-in-progress: \${{ github.event_name == 'pull_request' }}
jobs:
  analyze:
    name: Analyze (\${{ matrix.language }})
    if: github.event.repository.private != true
    runs-on: ubuntu-latest
    timeout-minutes: 20
    permissions:
      contents: read
      security-events: write
    strategy:
      fail-fast: false
      matrix:
        language: [actions, javascript-typescript]
    steps:
      - uses: actions/checkout@<full commit>
        with:
          persist-credentials: false
      - uses: github/codeql-action/init@<full commit>
        with:
          languages: \${{ matrix.language }}
          build-mode: none
          config-file: ./${LIST}
      - uses: github/codeql-action/analyze@<full commit>
        with:
          category: /language:\${{ matrix.language }}
`;

describe("the scan's workflow", () => {
  const workflow = read(WORKFLOW);

  it("runs on every change to main, on every pull request into main and once a week", () => {
    expect(workflow.match(/^on:\n((?: .*\n)+)/m)?.[1]).toMatch(/^ {2}push:\n {4}branches: \[main\]\n {2}pull_request:\n {4}branches: \[main\]\n {2}schedule:\n {4}- cron: "\d+ \d+ \* \* [0-6]"\n$/);
  });

  it("is never cancelled but by a newer push to the same pull request", () => {
    // By its commit, so that merges close together each get their scan.
    expect(workflow.match(/^concurrency:\n((?: .*\n)+)/m)?.[1]).toBe(
      "  group: codeql-${{ github.event_name }}-${{ github.event_name == 'pull_request' && github.ref || github.sha }}\n  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\n",
    );
    expect(workflow.match(/concurrency:/g)).toHaveLength(1);
  });

  it("takes the list from this one file, and leaves nothing out by itself", () => {
    expect(workflow.match(/^ *config-file: .*$/gm)?.map((line) => line.trim())).toEqual([`config-file: ./${LIST}`]);
    expect(workflow).not.toMatch(/^\s*(?:- )?paths(?:-ignore)?:/m);
  });

  // Line for line, because a change that stops the scan, leaves out a language
  // or keeps the results from GitHub shows nowhere else: every check stays
  // green. Only the comments and the actions' commits may change, so that an
  // update of an action passes.
  it("scans both languages, sends what it finds to GitHub, and has no right it doesn't need", () => {
    const commits = new Map<string, string>();
    const lines = workflow
      .split("\n")
      .map((line) =>
        line.replace(/(?:^|\s+)#.*$/, "").replace(/^( +- uses: ([\w./-]+))@([0-9a-f]{40})$/, (_, uses: string, action: string, commit: string) => {
          commits.set(action, commit);
          return `${uses}@<full commit>`;
        }),
      )
      .filter((line) => line.trim() !== "");
    expect(
      lines,
      `${WORKFLOW} has changed in more than its comments and its actions' commits. If that is meant, change threat 23 in docs/THREAT_MODEL.md, which says what is scanned and when, the scan's lines in CONTRIBUTING.md, and then SCAN in this test.`,
    ).toEqual(SCAN.trim().split("\n"));
    expect(commits.get("github/codeql-action/analyze"), "both steps of the scan (threat 23) run the same commit of github/codeql-action").toBe(commits.get("github/codeql-action/init"));
  });
});
