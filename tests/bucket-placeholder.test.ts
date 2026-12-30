import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { BUCKET_PLACEHOLDER, describeFinding, scanBucketNames } from "./bucket-placeholder";

// USE-284: the docs write the backup bucket as `<your-backup-bucket>`, and this
// check keeps any other name from coming back. Every name below is made up.

const MADE_UP = "made-up-bucket-0451";
const fence = (...lines: string[]) => ["```sh", ...lines, "```"].join("\n");

describe("scanBucketNames", () => {
  it("passes the placeholder wherever a command, an address or a setting names the bucket", () => {
    const text = [
      fence(
        "b2 account authorize    # paste the master key's id and key when asked",
        `b2 bucket update --default-retention-mode governance --default-retention-period "30 days" ${BUCKET_PLACEHOLDER}`,
        `b2 key create --bucket ${BUCKET_PLACEHOLDER} tuckaway-backup-writer listFiles,writeFiles`,
        `b2 key create --bucket=${BUCKET_PLACEHOLDER} tuckaway-backup-restore listBuckets,listFiles,readFiles`,
        "b2 key list --long",
        `export BACKUP_B2_KEY_ID BACKUP_B2_KEY BACKUP_B2_BUCKET=${BUCKET_PLACEHOLDER}`,
      ),
      `Then \`b2 ls --long --versions b2://${BUCKET_PLACEHOLDER}/runs/\`, \`b2 file download b2id://<file id> snapshot.age\` and \`b2 bucket get ${BUCKET_PLACEHOLDER}\`.`,
      "Each `key create` prints the new key once; `b2 key create … tuckaway-backup-writer …` makes a new writer.",
    ].join("\n");
    const scan = scanBucketNames(text);
    expect(scan.findings).toEqual([]);
    expect(scan.commands).toBe(9);
    expect(scan.placeholders).toBe(6);
  });

  it.each([
    ["an address in a command", fence(`b2 ls --long b2://${MADE_UP}/runs/`), "address"],
    ["an address in prose", `The snapshots are under b2://${MADE_UP}/runs/ in the bucket.`, "address"],
    ["an address in a code span that isn't a command", `Its address is \`b2://${MADE_UP}\`.`, "address"],
    ["--bucket with a space", fence(`b2 key create --bucket ${MADE_UP} tuckaway-backup-writer listFiles,writeFiles`), "option"],
    ["--bucket with an equals sign", fence(`b2 key create --bucket=${MADE_UP} tuckaway-backup-writer listFiles,writeFiles`), "option"],
    ["--bucket in quotes", fence(`b2 key create --bucket "${MADE_UP}" tuckaway-backup-writer listFiles,writeFiles`), "option"],
    ["--bucket with a short made-up name", fence("b2 key create --bucket abc tuckaway-backup-writer listFiles,writeFiles"), "option"],
    ["a bucket as a command's own word", fence(`b2 bucket update --default-retention-mode governance ${MADE_UP}`), "word"],
    ["a bucket in a code span", `Run \`b2 bucket get ${MADE_UP}\` now.`, "word"],
    ["a bucket after a prompt", fence(`$ b2 bucket get '${MADE_UP}'`), "word"],
    ["a bucket on a continued line", fence("b2 bucket update \\", `  --default-retention-mode governance ${MADE_UP}`), "word"],
    ["a bucket in a ~~~ block", ["~~~", `b2 bucket get ${MADE_UP}`, "~~~"].join("\n"), "word"],
    ["a setting in a command block", fence(`export BACKUP_B2_BUCKET=${MADE_UP}`), "setting"],
    ["a quoted setting in prose", `Set \`BACKUP_B2_BUCKET="${MADE_UP}"\` on Vercel.`, "setting"],
    ["a setting with spaces round its equals sign", `BACKUP_B2_BUCKET = ${MADE_UP}`, "setting"],
  ])("finds %s, and says where without saying what", (_, text, kind) => {
    const scan = scanBucketNames(text);
    expect(scan.findings.map((finding) => finding.kind)).toEqual([kind]);
    const message = describeFinding("README.md", scan.findings[0]);
    expect(message).toMatch(/^README\.md:\d+( \(word \d+\))?: /);
    expect(message).toContain(BUCKET_PLACEHOLDER);
    expect(message).not.toContain(MADE_UP);
    expect(message).not.toContain("abc ");
  });

  // A command needn't start its line or code span (qa47f, USE-284).
  const STARTS: [string, (name: string) => string][] = [
    ["after &&", (name) => `brew upgrade b2-tools && b2 bucket get ${name}`],
    ["after ||", (name) => `true || b2 bucket get ${name}`],
    ["after ;", (name) => `cd backups; b2 bucket get ${name}`],
    ["after |", (name) => `yes | b2 bucket get ${name}`],
    ["after &", (name) => `sleep 1 & b2 bucket get ${name}`],
    ["after settings", (name) => `B2_APPLICATION_KEY_ID=x B2_APPLICATION_KEY=y b2 bucket get ${name}`],
    ["after env", (name) => `env B2_APPLICATION_KEY_ID=x b2 bucket get ${name}`],
    ["after sudo and its options", (name) => `sudo -u someone b2 bucket get ${name}`],
    ["after uvx", (name) => `uvx b2 bucket get ${name}`],
    ["after pipx run", (name) => `pipx run b2 bucket get ${name}`],
    ["after python -m", (name) => `python3 -m b2 bucket get ${name}`],
    ["in $( )", (name) => `echo "$(b2 bucket get ${name})"`],
    ["in quotes after sh -c", (name) => `sh -c "b2 bucket get ${name}"`],
    ["by a path to the tool", (name) => `~/.local/bin/b2 bucket get ${name}`],
    ["after a prompt", (name) => `$ b2 bucket get ${name}`],
  ];

  it.each(STARTS)("finds a bucket in a command %s, in a code block and in a code span", (_, command) => {
    for (const text of [fence(command(MADE_UP)), `Run \`${command(MADE_UP)}\` now.`]) {
      expect(scanBucketNames(text).findings.map((finding) => finding.kind)).toEqual(["word"]);
    }
  });

  it.each(STARTS)("passes the placeholder in a command %s", (_, command) => {
    for (const text of [fence(command(BUCKET_PLACEHOLDER)), `Run \`${command(BUCKET_PLACEHOLDER)}\` now.`]) {
      expect(scanBucketNames(text)).toEqual({ findings: [], commands: 1, placeholders: 1 });
    }
  });

  it("ends a command where the next one starts", () => {
    expect(scanBucketNames(fence("b2 account authorize && cat backup-notes.txt | grep governance-rules"))).toEqual({
      findings: [],
      commands: 1,
      placeholders: 0,
    });
    expect(scanBucketNames(fence(`b2 account authorize && b2 bucket get ${MADE_UP}`)).findings).toEqual([{ line: 2, kind: "word", word: 7 }]);
  });

  it("gives the line the name is on, and the command's word for a word", () => {
    const text = ["# Backups", "", fence("b2 account authorize", `b2 bucket get ${MADE_UP}`)].join("\n");
    const [finding] = scanBucketNames(text).findings;
    expect(finding).toEqual({ line: 5, kind: "word", word: 3 });
    expect(describeFinding("docs/X.md", finding)).toBe(
      "docs/X.md:5 (word 4): a b2 command has a word shaped like a bucket name that is neither <your-backup-bucket> nor one of COMMAND_WORDS in tests/bucket-placeholder.ts; if it isn't a bucket, add it there.",
    );
  });

  it("leaves prose about B2, other code blocks and bare b2:// alone", () => {
    const text = [
      "B2's tool, age and psql. A `b2://` address names the bucket first.",
      "```sql",
      "select 'governance-and-more-words';",
      "```",
      fence("brew install b2-tools", "age-keygen -o tuckaway-backup-age-key.txt"),
      "The b2 tool's `account clear` forgets the key.",
    ].join("\n");
    expect(scanBucketNames(text)).toEqual({ findings: [], commands: 0, placeholders: 0 });
  });

  it("doesn't take a command's comment for its words", () => {
    expect(scanBucketNames(fence("b2 account clear   # forgets the master key straightaway")).findings).toEqual([]);
  });
});

describe("README.md and docs/", () => {
  const root = process.cwd();
  const docs = (dir: string): string[] =>
    readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? docs(path.join(dir, entry.name)) : entry.name.endsWith(".md") ? [path.join(dir, entry.name)] : [],
    );
  const files = ["README.md", ...docs("docs")];

  it("name no backup bucket but the placeholder", () => {
    const findings = files.flatMap((file) =>
      scanBucketNames(readFileSync(path.join(root, file), "utf8")).findings.map((finding) => describeFinding(file, finding)),
    );
    expect(findings).toEqual([]);
  });

  it("are read: the README's own b2 commands and the placeholder in its setup, restore and health-check steps are found", () => {
    expect(files.length).toBeGreaterThan(3);
    const scan = scanBucketNames(readFileSync(path.join(root, "README.md"), "utf8"));
    expect(scan.commands).toBeGreaterThanOrEqual(10);
    // Five since USE-410: a restore with the tool finds the bucket by its key, so its steps name none.
    expect(scan.placeholders).toBeGreaterThanOrEqual(5);
  });
});
