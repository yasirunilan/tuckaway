import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { kindOf } from "../scripts/ci-plan.mjs";

// Which documents tests read (USE-292). For a change to the README,
// CONTRIBUTING.md, SECURITY.md or docs/, CI's plan (scripts/ci-plan.mjs) runs
// the unit and database tests but not the built-app tests, and a change to any
// other Markdown runs no test at all. That is right only while no test that
// stays out reads such a file. So this looks through the code for a file that
// names one.
//
// It reads the strings in the code, not its comments: one that holds no space
// and is the document's path, its name or the folder it is in, also at the
// end of a template. It doesn't see:
// - a listing of the repository's root, or a file pattern such as docs/*.md;
// - an import that ends in ?raw;
// - a name put together from pieces, such as a template that starts with the
//   folder, or a name inside a longer command;
// - what a helper outside tests/built/ reads for a built-app test, or what a
//   program that a test starts reads by itself.

const ROOT = process.cwd();
const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
// Names documents only as made-up changes, for the plan's own tests.
const PLAN_TEST = "scripts/ci-plan.test.ts";

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
const code = files.filter((file) => CODE.test(file) && file !== PLAN_TEST);
const documents = files.filter((file) => /\.md$|^docs\//.test(file));

/** The strings in a file's code, and the end of each template, when the file has one that could name a document. */
function strings(file: string, text: string): string[] {
  const found: string[] = [];
  if (!/\.md|docs|\.claude/.test(text)) return found;
  const walk = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateTail(node)) found.push(node.text);
    ts.forEachChild(node, walk);
  };
  walk(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  return found;
}

/** The documents a string names: the one with that path, or else each whose path ends in it or that is in that folder. */
function named(text: string): string[] {
  if (/\s/.test(text)) return [];
  const words = text.split("/").filter((name) => !["", ".", ".."].includes(name)).join("/");
  if (words === "") return [];
  if (documents.includes(words)) return [words];
  // `.claude` by itself is where other checkouts are.
  return documents.filter((document) => document.endsWith(`/${words}`) || (words !== ".claude" && document.startsWith(`${words}/`)));
}

/** One sentence for each file whose code names a document that the plan doesn't run its tests for. */
function wrong(sources: { file: string; text: string }[], kind = kindOf): string[] {
  return sources.flatMap(({ file, text }) => {
    const built = file.startsWith("tests/built/");
    const found = [...new Set(strings(file, text).flatMap(named))].filter((document) => (built ? kind(document) !== "tested" : kind(document) === "docs"));
    if (found.length === 0) return [];
    const which = `${found[0]}${found.length > 1 ? ` and ${found.length - 1} more` : ""}`;
    return built
      ? [`${file} names ${which}, but a change to it alone runs no built-app test. Add it to TESTED in scripts/ci-plan.mjs.`]
      : [`${file} names ${which}, but a change to it alone runs no test. Add it to READ in scripts/ci-plan.mjs.`];
  });
}

describe("the documents that tests read", () => {
  it("are all ones that CI's plan runs those tests for", () => {
    expect(wrong(code.map((file) => ({ file, text: read(file) })))).toEqual([]);
  });

  it("finds a test that reads other Markdown, and says what to change", () => {
    const [other] = documents.filter((document) => kindOf(document) === "docs" && !document.includes("/"));
    const says = `src/a.test.ts names ${other}, but a change to it alone runs no test. Add it to READ in scripts/ci-plan.mjs.`;
    for (const text of [`read("${other}")`, `read('../${other}')`, `read(\`\${root}/${other}\`)`, `path.join(root, "${other}")`]) {
      expect(wrong([{ file: "src/a.test.ts", text }]), text).toEqual([says]);
    }
    // A comment and a sentence only mention it, and another file of that name isn't it.
    for (const text of [`// ${other}`, `expect(page).toContain("See ${other}")`, `read("made-up/${other}")`]) {
      expect(wrong([{ file: "src/a.test.ts", text }]), text).toEqual([]);
    }
  });

  it("finds a test that lists a folder of other Markdown", () => {
    expect(wrong([{ file: "tests/a.test.ts", text: 'readdirSync(".claude/agents")' }])).toEqual([expect.stringMatching(/^tests\/a\.test\.ts names \.claude\/agents\/[\w-]+\.md and \d+ more, /)]);
  });

  it("finds a built-app test that reads any document, and takes those the plan counts from other tests", () => {
    for (const text of ['read("README.md")', 'read("CONTRIBUTING.md")', 'read("SECURITY.md")', 'read("docs/DESIGN.md")', 'readdirSync("docs")', 'readdirSync("../../docs/design")']) {
      expect(wrong([{ file: "tests/db/a.test.ts", text }]), text).toEqual([]);
      expect(wrong([{ file: "tests/built/a.test.ts", text }]), text).toEqual([expect.stringMatching(/^tests\/built\/a\.test\.ts names (?:(?:README|CONTRIBUTING|SECURITY)\.md|docs\/).*runs no built-app test\. Add it to TESTED in scripts\/ci-plan\.mjs\.$/)]);
    }
    // Once the plan runs the built-app tests for it, it is right.
    const withReadme = (file: string) => (file === "README.md" ? "tested" : kindOf(file));
    expect(wrong([{ file: "tests/built/a.test.ts", text: 'read("README.md")' }], withReadme)).toEqual([]);
  });
});
