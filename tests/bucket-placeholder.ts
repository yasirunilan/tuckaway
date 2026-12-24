// The README and docs/ write the backup bucket's name as `<your-backup-bucket>`
// (USE-284). The repository is public: a step that named the project's own
// bucket would hand everyone who copies it someone else's bucket, and the docs
// name nothing from the live setup. This finds every place in a Markdown text
// where a `b2` command, a `b2://` address or a `BACKUP_B2_BUCKET=` setting
// names a bucket other than the placeholder.
//
// A finding says where, by line and kind, and never what it found: a CI log is
// public too, so a check that printed the name would publish it again.
//
// A `b2` command is a line in a fenced code block, or a code span, that starts
// with `b2 `. Inside one, a bucket is named by `--bucket`, by a `b2://`
// address, or by any word with a bucket name's shape (B2 allows 6 to 63
// letters, digits and hyphens) that isn't one of the tool's own words below.
// Addresses and settings count anywhere in the text, prose included.

export const BUCKET_PLACEHOLDER = "<your-backup-bucket>";

/**
 * Words that the docs' `b2` commands use and that have a bucket name's shape
 * without being one: the tool's own words, an option's value, and the README's
 * two key names. A new command that needs another adds it here.
 */
export const COMMAND_WORDS: ReadonlySet<string> = new Set([
  "account",
  "authorize",
  "bucket",
  "create",
  "download",
  "governance",
  "update",
  "tuckaway-backup-restore",
  "tuckaway-backup-writer",
]);

const BUCKET_SHAPE = /^[A-Za-z0-9-]{6,63}$/;
const FENCE = /^\s*(```|~~~)/;
const ADDRESS = /b2:\/\/([^/\s`'")\]]*)/g;
const SETTING = /BACKUP_B2_BUCKET\s*=\s*([^\s`]*)/g;

export type FindingKind = "address" | "setting" | "option" | "word";

export type Finding = { line: number; kind: FindingKind; word?: number };

export type Scan = {
  findings: Finding[];
  /** How many `b2` commands the text holds. */
  commands: number;
  /** How many times a command, address or setting names the placeholder. */
  placeholders: number;
};

function unquoted(token: string): string {
  return token.replace(/^["']+|["',;:.]+$/g, "");
}

/** A command's words, without a trailing comment, with continued lines joined. */
function words(command: string): string[] {
  return command.replace(/\s#.*$/, "").trim().split(/\s+/);
}

function checkCommand(command: string, line: number, scan: Scan): void {
  const tokens = words(command);
  for (let i = 1; i < tokens.length; i++) {
    const token = unquoted(tokens[i]);
    if (token === "--bucket" || token.startsWith("--bucket=")) {
      const named = token === "--bucket" ? unquoted(tokens[i + 1] ?? "") : token.slice("--bucket=".length);
      if (named === BUCKET_PLACEHOLDER) scan.placeholders++;
      else scan.findings.push({ line, kind: "option", word: i });
      if (token === "--bucket") i++;
      continue;
    }
    // Options, addresses (checked on their own below) and other placeholders.
    if (token.startsWith("-") || token.includes("://") || token === BUCKET_PLACEHOLDER) {
      if (token === BUCKET_PLACEHOLDER) scan.placeholders++;
      continue;
    }
    if (BUCKET_SHAPE.test(token) && !COMMAND_WORDS.has(token)) scan.findings.push({ line, kind: "word", word: i });
  }
}

/** Every place in `markdown` that names a backup bucket other than the placeholder. */
export function scanBucketNames(markdown: string): Scan {
  const scan: Scan = { findings: [], commands: 0, placeholders: 0 };
  const lines = markdown.split("\n");
  let fenced = false;
  for (let index = 0; index < lines.length; index++) {
    const line = index + 1;
    let text = lines[index];
    if (FENCE.test(text)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      // A command continued on the next lines with a backslash is one command.
      while (/\\\s*$/.test(text) && index + 1 < lines.length && !FENCE.test(lines[index + 1])) {
        text = text.replace(/\\\s*$/, " ") + lines[++index];
      }
      const command = text.trim().replace(/^\$\s+/, "");
      if (/^b2\s/.test(command)) {
        scan.commands++;
        checkCommand(command, line, scan);
      }
    } else {
      for (const span of text.matchAll(/`([^`]+)`/g)) {
        if (/^b2\s/.test(span[1])) {
          scan.commands++;
          checkCommand(span[1], line, scan);
        }
      }
    }
    for (const address of text.matchAll(ADDRESS)) {
      if (address[1] === "") continue;
      if (address[1] === BUCKET_PLACEHOLDER) scan.placeholders++;
      else scan.findings.push({ line, kind: "address" });
    }
    for (const setting of text.matchAll(SETTING)) {
      const value = unquoted(setting[1]);
      if (value === BUCKET_PLACEHOLDER) scan.placeholders++;
      else scan.findings.push({ line, kind: "setting" });
    }
  }
  return scan;
}

const WHAT: Record<FindingKind, string> = {
  address: "a b2:// address names a bucket other than",
  setting: "BACKUP_B2_BUCKET= is set to something other than",
  option: "a b2 command's --bucket names something other than",
  word: "a b2 command has a word shaped like a bucket name that is neither",
};

/** Where a finding is and what kind it is, without the name it found. */
export function describeFinding(file: string, finding: Finding): string {
  const word = finding.word === undefined ? "" : ` (word ${finding.word + 1})`;
  const tail =
    finding.kind === "word"
      ? `${BUCKET_PLACEHOLDER} nor one of COMMAND_WORDS in tests/bucket-placeholder.ts; if it isn't a bucket, add it there`
      : BUCKET_PLACEHOLDER;
  return `${file}:${finding.line}${word}: ${WHAT[finding.kind]} ${tail}.`;
}
