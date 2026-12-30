import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The upgrade notes left the README for a document of their own (USE-415).
// Other documents link to them, and comments, tests and merged migrations name
// a note by its issue. Each link has to reach a heading that is there, and each
// name a note that is there. Merged migrations are never edited and still say
// "README, upgrade note …", so the README keeps a heading that leads on.

const root = process.cwd();
const NOTES = "docs/UPGRADE_NOTES.md";
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

/** Every file under `folder` with one of the endings, as a path from the root. */
const under = (folder: string, endings: RegExp) =>
  readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
    .map((file) => `${folder}/${file}`)
    .filter((file) => endings.test(file) && statSync(path.join(root, file)).isFile())
    .sort();

const DOCUMENTS = ["README.md", "CONTRIBUTING.md", "SECURITY.md", ...under("docs", /\.md$/)];
const CODE = [".env.example", ...["src", "scripts", "tests", "supabase"].flatMap((folder) => under(folder, /\.(?:tsx?|mjs|sql|toml|sh)$/))].filter((file) => file !== "tests/upgrade-note-links.test.ts");

/** A document's headings outside code blocks, as GitHub names their links: a repeated one gets -1, -2 and so on. */
function anchors(file: string): Set<string> {
  const found = new Set<string>();
  const seen = new Map<string, number>();
  let fenced = false;
  for (const line of read(file).split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^#{1,6} (.+)$/.exec(line);
    if (!heading) continue;
    const name = heading[1].trim().toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, "").replaceAll(" ", "-");
    const times = seen.get(name) ?? 0;
    found.add(times === 0 ? name : `${name}-${times}`);
    seen.set(name, times + 1);
  }
  return found;
}

/** Each link in `text` to the README or the upgrade notes that leads nowhere, for a document at `file`. */
function brokenLinks(file: string, text: string): string[] {
  return linksIn(file, text)
    .filter(({ target, anchor }) => !existsSync(path.join(root, target)) || (anchor !== "" && !anchors(target).has(anchor)))
    .map(({ link }) => `${file}: ${link}`);
}

/** The links in `text` that point at the README or the upgrade notes, by name or as a heading of their own page. */
function linksIn(file: string, text: string): { link: string; target: string; anchor: string }[] {
  return [...text.matchAll(/\]\((?!https?:|mailto:)([^)\s]+)\)/g)].flatMap(([, link]) => {
    const [name, anchor = ""] = link.split("#");
    const target = name === "" ? file : path.posix.normalize(path.posix.join(path.posix.dirname(file), name));
    return /(?:^|\/)(?:README|UPGRADE_NOTES)\.md$/.test(target) ? [{ link, target, anchor }] : [];
  });
}

/** The text with a comment that runs over several lines as one line, and links as their words. */
const oneLine = (text: string) => text.replace(/\n[ \t]*(?:\/\/|--|#|\*)?[ \t]*/g, " ").replace(/\]\([^)]*\)/g, "]").replace(/[[\]]/g, "");

/** The issues whose upgrade note `text` names. */
const named = (text: string) =>
  [
    ...oneLine(text).matchAll(/\b(USE-\d+)(?:'s)? (?:upgrade )?note\b/g),
    ...oneLine(text).matchAll(/\bupgrade notes? "(USE-\d+)/g),
    ...oneLine(text).matchAll(/"(USE-\d+)[^"\n]{0,40}" (?:in the|under) "?upgrade notes\b/gi),
  ].map(([, issue]) => issue);

const HEADINGS = read(NOTES)
  .split("\n")
  .filter((line) => line.startsWith("## "))
  .join("\n");
const hasNote = (issue: string) => new RegExp(String.raw`\b${issue}\b`).test(HEADINGS);

/** One sentence for each heading in the README's `text`, outside code blocks, that starts with an issue number, as an upgrade note's does. */
function misplacedNotes(text: string): string[] {
  let fenced = false;
  return text.split("\n").flatMap((line) => {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    return !fenced && /^#{1,6}\s+[^\p{L}\p{N}]*USE-\d/iu.test(line) ? [`"${line}" in README.md is an upgrade note: it belongs in ${NOTES}.`] : [];
  });
}

describe("the links to the README and the upgrade notes", () => {
  it("each lead to a document and a heading that are there", () => {
    // Positive case, so the test can't pass on documents it read nothing of.
    expect(linksIn("README.md", read("README.md")).filter(({ target }) => target === NOTES).length).toBeGreaterThan(5);
    expect(DOCUMENTS.flatMap((file) => brokenLinks(file, read(file)))).toEqual([]);
  });

  it("are found when they lead nowhere", () => {
    expect(brokenLinks("docs/THREAT_MODEL.md", "[a](UPGRADE_NOTES.md) [b](../README.md#checks)")).toEqual([]);
    expect(brokenLinks("docs/THREAT_MODEL.md", "[a](docs/UPGRADE_NOTES.md) [b](../README.md#gone) [c](UPGRADE_NOTES.md#gone)")).toEqual([
      "docs/THREAT_MODEL.md: docs/UPGRADE_NOTES.md",
      "docs/THREAT_MODEL.md: ../README.md#gone",
      "docs/THREAT_MODEL.md: UPGRADE_NOTES.md#gone",
    ]);
  });

  it("stand on every line of a document that speaks of an upgrade note", () => {
    const without = DOCUMENTS.filter((file) => file !== NOTES).flatMap((file) =>
      read(file)
        .split("\n")
        .filter((line) => /\bupgrade notes?\b/i.test(line) && !/^#+ /.test(line) && !linksIn(file, line).some(({ target }) => target === NOTES))
        .map((line) => `${file}: ${line.slice(0, 120)}`),
    );
    expect(without).toEqual([]);
  });

  it("start from the README's own heading, which merged migrations send people to", () => {
    const section = read("README.md").split("\n## Upgrade notes\n")[1]?.split("\n## ")[0] ?? "";
    expect(linksIn("README.md", section).map(({ target }) => target)).toEqual([NOTES]);
    expect(under("supabase/migrations", /\.sql$/).filter((file) => /README,? (?:the USE-\d+ )?upgrade note/.test(oneLine(read(file)))).length).toBeGreaterThan(3);
  });
});

describe("the upgrade notes that a document, a comment, a test or a migration names", () => {
  it("are all there", () => {
    const mentions = [...DOCUMENTS, ...CODE].flatMap((file) => named(read(file)).map((issue) => ({ file, issue })));
    expect(mentions.length).toBeGreaterThan(40);
    expect(mentions.filter(({ issue }) => !hasNote(issue))).toEqual([]);
  });

  it("are looked for in the README by nothing but merged migrations", () => {
    const wrong = [...DOCUMENTS, ...CODE].filter((file) => !file.startsWith("supabase/migrations/")).filter((file) => /README(?:'s|,)? (?:the )?"?(?:USE-\d+(?:'s)? )?upgrade note/i.test(oneLine(read(file))));
    expect(wrong).toEqual([]);
  });

  it("are read from each form in use", () => {
    expect(named('(README, the USE-183\n-- upgrade note) and (upgrade\n// note "USE-174")')).toEqual(["USE-183", "USE-174"]);
    expect(named('USE-222\'s [upgrade note](UPGRADE_NOTES.md), step 3; ("USE-170 and USE-165" in the [upgrade notes](UPGRADE_NOTES.md))')).toEqual(["USE-222", "USE-170"]);
    expect(hasNote("USE-222")).toBe(true);
    expect(hasNote("USE-22")).toBe(false);
  });
});

describe("a new upgrade note", () => {
  it("is written into the upgrade notes, not into the README", () => {
    expect(misplacedNotes(read("README.md"))).toEqual([]);
  });

  it("is found in the README by its heading, and nothing else is", () => {
    // Every note there is would be found.
    const headings = HEADINGS.split("\n");
    expect(headings.length).toBeGreaterThan(5);
    expect(misplacedNotes(HEADINGS)).toHaveLength(headings.length);
    expect(misplacedNotes("## Upgrade notes\n\n### USE-123: what changed\n\n1. Push.\n")).toEqual(['"### USE-123: what changed" in README.md is an upgrade note: it belongs in docs/UPGRADE_NOTES.md.']);
    expect(misplacedNotes("### Backups (USE-47)\n\nUSE-123: said in a sentence.\n\n```sh\n# USE-123: a comment\n```\n")).toEqual([]);
  });
});
