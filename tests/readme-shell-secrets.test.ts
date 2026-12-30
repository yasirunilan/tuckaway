import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { QUESTIONS } from "../scripts/restore-values.mjs";

// USE-302 and USE-305 (decision 233, threat 293): the shell saves each command
// line as it was typed, and macOS lists every running program's arguments to
// every user of the computer. So a README step that gives the hosted secret
// key, the cron secret or the Turnstile secret to a command on the owner's
// computer reads it with `read -rs X`, gives it to the command only in its
// environment (`NAME="$X" command`) or on its standard input (`printf … "$X" |
// command`, where printf is built into the shell and starts no process), and
// unsets X, all on one line: a pasted block can't then hand its next line to
// `read`. This reads every code block, of every kind, and every inline code
// span, refuses a code block it can't read, and fails on any other form.
//
// USE-306 (decision 235): a restore's database password reaches the restore
// tool and psql only at their own hidden questions. So no database address a
// command is given holds a password, but a local stack's own; the tool and
// psql are given an address written out; and no line follows, in its block,
// one that reads from the terminal, which a block pasted at once would answer.
//
// USE-337: one line, held word for word, puts the age key's paper copy in a
// file for a restore by hand: printf inside `(set -C; umask 077; …)`, so the file is
// new and its owner's alone, and neither setting outlives the line.

const README = readFileSync(path.join(process.cwd(), "README.md"), "utf8");
// Its commands are pasted as the README's are, so they keep the same rules (USE-415 moved it out of the README).
const UPGRADE_NOTES = readFileSync(path.join(process.cwd(), "docs/UPGRADE_NOTES.md"), "utf8");

const SECRETS = ["SUPABASE_SECRET_KEY", "CRON_SECRET"];
// The restore drill's two lines, run on a private local stack with made-up
// data: the stack's own key, not the hosted one, and the local backup route.
// Held word for word, so a command added to either line is checked.
const DRILL_KEY =
  "SUPABASE_SECRET_KEY=<the stack's service role key> pnpm backup:restore --from-dir <the folder>  --age-key <drill-age-key.txt> --main-key .env.local  --db postgresql://postgres:postgres@127.0.0.1:<database port>/postgres --api http://127.0.0.1:<API port>  --at <the first snapshot> --check";
const DRILL_ROUTE = 'curl -s -X POST -H "authorization: Bearer <the CRON_SECRET>" http://localhost:3000/api/backup/run';
// A session's token, which lasts an hour and is neither secret (out of scope).
const SESSION_TOKEN = "<access token>";
// The one key a command may be given typed into an apikey header.
const PUBLISHABLE_KEY = "<publishable key>";
const CLEANUP_HEADING = "**If an earlier run left a secret in your history.**";
const CLEANUP_LINE =
  "find ~/.zsh_history ~/.zsh_sessions ~/.bash_history ~/.bash_sessions -type f 2>/dev/null | while IFS= read -r f; do n=$(LC_ALL=C grep -a -c -E 'SUPABASE_SECRET_KEY|CRON_SECRET|[Aa]uthorization: *Bearer.*api.(worker|backup).run' \"$f\"); [ \"$n\" -gt 0 ] && LC_ALL=C sed -i '' -E '/SUPABASE_SECRET_KEY|CRON_SECRET|[Aa]uthorization: *Bearer.*api.(worker|backup).run/d' \"$f\" && echo \"$n lines removed from $f\"; done";
// A window left open writes its own unsaved lines back when it closes.
const CLEANUP_WINDOWS = "close every other terminal window, open one new window";
const DRILL_SECRET = "a made-up `CRON_SECRET`, never the live one";
// The check of the age key's paper copy (USE-335), word for word.
const AGE_KEY_CHECK = `read -rs L; printf '%s\\n' "$L" | age-keygen -y; unset L`;
// The line that puts the paper copy in a file before a restore by hand (USE-337), word for word.
const AGE_KEY_FILE = `read -rs L; (set -C; umask 077; printf '%s\\n' "$L" > tuckaway-backup-age-key.txt); unset L`;
// Prose that names a secret or a header without giving one to a command.
const PROSE = ["Authorization: Bearer <token>", "Authorization: Bearer <CRON_SECRET>", 'CRON_SECRET="…"'];
// Settings' values the README shows, each with its address's password in it,
// which are pasted into a settings page or a file, never typed into a shell.
const SETTING_VALUES = [
  "postgresql://tuckaway_backup.<project ref>:<password>@<pooler host>:5432/postgres",
  "postgresql://tuckaway_backup.<project ref>:<the password>@<pooler host>:5432/postgres",
  "BACKUP_DATABASE_URL=postgresql://tuckaway_backup:<a made-up password>@127.0.0.1:<the stack's database port>/postgres",
];
// The one password a database address a command is given may hold: a local stack's own, the same on every one.
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const LOCAL_PASSWORD = "postgres";

type Command = { line: number; text: string; inline: boolean };
type Refusal = { line: number; why: string };

const FENCE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const CLOSING_FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/;
// A fence after a quote's `>` or a list item's marker, on the same line.
const CONTAINED_FENCE = /^[ \t]*(?:(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)])[ \t]+))+(?:`{3,}|~{3,})/;
const QUOTE = /^(?:[ \t]*>[ \t]?)+/;
const HEADING = /^[ \t]*#{1,6}([ \t]|$)/;
const THEMATIC_BREAK = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
// A line that holds list markers and nothing else, such as `-`, `2.` or `- *`; `- - -` is a thematic break.
const MARKERS_ALONE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$))+$/;
const SETEXT_UNDERLINE = /^[ \t]*(?:=+|-+)[ \t]*$/;
const TABLE_DELIMITER = /^[ \t]*\|?(?:[ \t]*:?-+:?[ \t]*\|)+(?:[ \t]*:?-+:?[ \t]*)?$/;

/** How many columns a line's leading spaces and tabs take, a tab reaching the next multiple of four. */
function columns(lead: string): number {
  let column = 0;
  for (const c of lead) column = c === "\t" ? column + 4 - (column % 4) : column + 1;
  return column;
}

/** Whether a line is an empty list item, or could be read as one: this test refuses it, with or without a block under it (USE-355). */
const emptyItem = (raw: string) => MARKERS_ALONE.test(raw) && !THEMATIC_BREAK.test(raw);

/**
 * Follows the list items a run of Markdown lines is in, to tell an indented
 * code block (four columns past its list item's text, where no paragraph
 * goes on) from a list item's own indented lines.
 */
function indentation() {
  const items: number[] = []; // each open list item's text column
  let paragraph = false; // an indented code block can't interrupt a paragraph
  let table = false; // a table's rows, which no paragraph goes on from
  return {
    /** Reads one line of text, a fence's opening line or a quote's line; whether it is in an indented code block. */
    code(raw: string, kind: "text" | "fence" | "quote", quoteGoesOn = false): boolean {
      if (!raw.trim()) {
        paragraph = false;
        table = false;
        return false;
      }
      const indent = columns(/^[ \t]*/.exec(raw)?.[0] ?? "");
      // `* * *` and `- - -` are thematic breaks, not list items.
      const rule = kind === "text" && THEMATIC_BREAK.test(raw);
      const marker = kind === "text" && !rule ? LIST_ITEM.exec(raw) : null;
      // An empty list item can't interrupt a paragraph of the list item it is in, so there `-` alone is a setext heading's underline (USE-331).
      const item = marker && !(paragraph && indent >= (items.at(-1) ?? 0) && !raw.slice(marker[0].length).trim()) ? marker : null;
      // A line that goes on with no paragraph is outside the list items it isn't indented into.
      if (!paragraph || kind !== "text" || item) while (items.length && indent < (items.at(-1) ?? 0)) items.pop();
      if (!paragraph && indent >= (items.at(-1) ?? 0) + 4) return true;
      const empty = kind === "text" && emptyItem(raw);
      if (item) {
        const gap = empty ? 1 : columns(item[3]);
        items.push(indent + item[2].length + (gap === 0 || gap > 4 ? 1 : gap));
      }
      // A heading, a thematic break, a setext heading's underline and a table's rows end a paragraph.
      if (kind !== "text") table = false;
      else if (paragraph && TABLE_DELIMITER.test(raw)) table = true;
      // Nothing of an empty list item goes on either: a block straight under it is code (USE-355).
      const ends = empty || HEADING.test(raw) || rule || (paragraph && SETEXT_UNDERLINE.test(raw)) || table;
      paragraph = kind === "quote" ? quoteGoesOn : kind === "text" && !ends;
      return false;
    },
    fenceEnded() {
      paragraph = false;
    },
    get paragraph() {
      return paragraph;
    },
  };
}

/**
 * A README's commands: each logical line of a code block of any kind (a line
 * ending in `\` joined to the next), and each inline code span outside the
 * blocks. Also the lines of any code block this can't read: a fence of four or
 * more backticks or tildes, a fence on a quote's or a list item's line, an
 * indented code block, and a list marker alone on its line, under which such a
 * block is easy to miss. Lines are 1-based. Each fenced block it reads is also
 * given as its logical lines, in order.
 */
function scan(readme: string): { found: Command[]; refused: Refusal[]; blocks: Command[][] } {
  const found: Command[] = [];
  const refused: Refusal[] = [];
  const blocks: Command[][] = [];
  const outer = indentation();
  let quoted = indentation();
  let fence: string | null = null;
  let pending: Command | null = null;
  const lines = readme.split("\n");
  const add = (command: Command) => {
    found.push(command);
    blocks.at(-1)?.push(command);
  };
  lines.forEach((raw, index) => {
    const line = index + 1;
    if (fence !== null) {
      const close = CLOSING_FENCE.exec(raw);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
        if (pending) add(pending);
        pending = null;
        fence = null;
        outer.fenceEnded();
      } else if (fence.length === 3) {
        const text = raw.trim();
        pending = pending ? { ...pending, text: `${pending.text.slice(0, -1)} ${text}` } : { line, text, inline: false };
        if (!text.endsWith("\\")) {
          add(pending);
          pending = null;
        }
      }
      return;
    }
    if (CONTAINED_FENCE.test(raw)) refused.push({ line, why: "a fence on a quote's or a list item's line" });
    const quote = QUOTE.exec(raw);
    if (quote) {
      const text = raw.slice(quote[0].length);
      if (quoted.code(text, "text")) refused.push({ line, why: "an indented code block in a quote" });
      else if (emptyItem(text)) refused.push({ line, why: "a list marker alone on its line in a quote" });
      outer.code(raw, "quote", quoted.paragraph);
    } else {
      quoted = indentation();
      const open = FENCE.exec(raw);
      const opens = open !== null && !(open[2][0] === "`" && open[3].includes("`"));
      if (outer.code(raw, opens ? "fence" : "text")) {
        refused.push({ line, why: "an indented code block" });
        return;
      }
      if (emptyItem(raw)) refused.push({ line, why: "a list marker alone on its line" });
      if (open && opens) {
        if (open[2].length > 3) refused.push({ line, why: "a fence of four or more backticks or tildes" });
        else blocks.push([]);
        fence = open[2];
        return;
      }
    }
    // A backtick left open at the line's end, with the paragraph going on, starts a span the next line ends.
    if (!CONTAINED_FENCE.test(raw) && raw.replace(/`[^`]+`/g, "").includes("`") && lines[index + 1]?.trim()) refused.push({ line, why: "an inline code span split over two lines" });
    for (const span of raw.matchAll(/`([^`]+)`/g)) found.push({ line, text: span[1], inline: true });
  });
  return { found, refused, blocks };
}

const commands = (readme: string): Command[] => scan(readme).found;

type Word = { text: string; at: number };
type Part = { words: Word[]; op: string };

/**
 * A line split as the shell splits it at the top level: its simple commands,
 * each with its words and the operator after it. Quotes and `$( … )` keep
 * their spaces and operators inside one word.
 */
function shellParts(line: string): Part[] {
  const parts: Part[] = [];
  let words: Word[] = [];
  let word: Word | null = null;
  const stack: string[] = [];
  const add = (text: string, at: number) => {
    if (word) word.text += text;
    else word = { text, at };
  };
  const end = () => {
    if (word) words.push(word);
    word = null;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const top = stack.at(-1);
    if (top === "'") {
      add(c, i);
      if (c === "'") stack.pop();
      continue;
    }
    if (c === "\\" && i + 1 < line.length) {
      add(c + line[i + 1], i);
      i++;
      continue;
    }
    if (top === '"') {
      add(c, i);
      if (c === '"') stack.pop();
      else if (c === "$" && line[i + 1] === "(") {
        add("(", i + 1);
        i++;
        stack.push("$(");
      }
      continue;
    }
    if (c === "'" || c === '"') {
      add(c, i);
      stack.push(c);
      continue;
    }
    if (c === "$" && line[i + 1] === "(") {
      add("$(", i);
      i++;
      stack.push("$(");
      continue;
    }
    if (top === "$(") {
      add(c, i);
      if (c === ")") stack.pop();
      continue;
    }
    if (/\s/.test(c)) {
      end();
      continue;
    }
    if (c === ";" || c === "|" || (c === "&" && line[i + 1] === "&")) {
      end();
      let op = c;
      if (c !== ";" && line[i + 1] === c) {
        op += c;
        i++;
      }
      parts.push({ words, op });
      words = [];
      continue;
    }
    add(c, i);
  }
  end();
  if (words.length) parts.push({ words, op: "" });
  return parts;
}

const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{", "(", "time"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A simple command's leading assignments, the program it runs and that program's arguments. */
function shape(part: Part): { assignments: Word[]; program: Word | null; args: Word[] } {
  let i = 0;
  while (i < part.words.length && KEYWORDS.has(part.words[i].text)) i++;
  const start = i;
  while (i < part.words.length && ASSIGNMENT.test(part.words[i].text)) i++;
  return { assignments: part.words.slice(start, i), program: part.words[i] ?? null, args: part.words.slice(i + 1) };
}

/**
 * The names a simple command reads with a silent `read`, with `-s` in any of
 * its places: `read -rs K C`, `read -r -s K`, `read -p 'Key: ' -s K`, and
 * zsh's `read -rs 'K?Key: '`.
 */
function silentReads(part: Part): Word[] {
  const { program, args } = shape(part);
  if (program?.text !== "read" || !args.some((arg) => /^-[A-Za-z]*s[A-Za-z]*$/.test(arg.text))) return [];
  return args
    .filter((arg) => !arg.text.startsWith("-"))
    .map((arg) => ({ text: arg.text.replace(/['"\\]/g, "").split("?")[0], at: arg.at }))
    .filter((word) => NAME.test(word.text));
}

/** The names any README command reads with a silent `read`: the secret variables. */
function secretNames(texts: string[]): Set<string> {
  return new Set(texts.flatMap((text) => shellParts(text).flatMap((part) => silentReads(part).map((word) => word.text))));
}

/** The variables a word expands: $X, and every ${…} that names X, as ${X}, ${X:?}, ${X:0:16}, ${#X} or zsh's ${(U)X}. */
const namesUsed = (text: string): string[] =>
  [...text.matchAll(/\$(?:\{(?:\([^)]*\))*[#!^=~+]*([A-Za-z_][A-Za-z0-9_]*)|([A-Za-z_][A-Za-z0-9_]*))/g)].map((use) => use[1] ?? use[2]);

/**
 * What a simple command prints by name, and how: printenv's names, given by
 * its path or after `command` too, and those of typeset or declare with -p
 * (USE-331). printenv with no name, env and export -p print every variable,
 * accepted as they are (USE-305).
 */
function printsByName(part: Part): { how: string; names: Word[] } {
  const { program, args } = shape(part);
  let words = program ? [program, ...args] : [];
  while (words[0]?.text === "command") {
    words = words.slice(1);
    while (words[0]?.text === "-p") words = words.slice(1);
  }
  const how = words[0]?.text.split("/").at(-1);
  const rest = words.slice(1);
  if (how === "printenv") return { how, names: rest };
  if ((how === "typeset" || how === "declare") && rest.some((word) => /^-[A-Za-z0-9]*p[A-Za-z0-9]*$/.test(word.text))) return { how: `${how} -p`, names: rest.filter((word) => !/^[-+]/.test(word.text)) };
  return { how: "", names: [] };
}

/** Whether a simple command is a bare printf whose output goes straight into the next program. */
const pipedPrintf = (part: Part) => {
  const { assignments, program } = shape(part);
  return program?.text === "printf" && assignments.length === 0 && part.op === "|";
};

const PIPE_READERS = new Set(["-H", "--header", "-d", "--data", "--data-ascii", "--data-binary", "--data-urlencode", "--json"]);

/** Whether a simple command is age-keygen working out a key's public half from its standard input, with nothing else to it (USE-335). */
function checksKey(part: Part | undefined): boolean {
  if (!part) return false;
  const { assignments, program, args } = shape(part);
  return assignments.length === 0 && program?.text === "age-keygen" && args.length === 1 && args[0].text === "-y";
}

/** Whether a simple command is curl reading its standard input as a header or a body, pnpm hosted:auth, or age-keygen -y. */
function readsPipe(part: Part | undefined): boolean {
  if (!part) return false;
  const { assignments, program, args } = shape(part);
  if (assignments.length) return false;
  if (program?.text === "pnpm") return args[0]?.text === "hosted:auth";
  if (program?.text === "age-keygen") return checksKey(part);
  return program?.text === "curl" && args.some((arg, index) => /^-[Hd]@-$/.test(arg.text) || (PIPE_READERS.has(arg.text) && args[index + 1]?.text === "@-"));
}

/** Whether a command sends the cron secret to an app's worker route: any bearer value but the wrong one, to any address but a preview's. */
const workerCheck = (text: string) => /\/api\/worker\/run\b/.test(text) && /Bearer/i.test(text) && !/Bearer wrong\b/.test(text) && !text.includes("https://<preview address>/");

/** What is wrong with one command: a way of giving a secret that the shell would save, or that other programs could list. */
function problems(command: Pick<Command, "text">, names: Set<string> = README_NAMES): string[] {
  const { text } = command;
  const found: string[] = [];
  const parts = shellParts(text);
  const secret = new Set([...names, ...secretNames([text])]);

  // Rule 1: a secret variable reaches a program only in its environment or
  // from a piped printf, between its read -rs and its unset on the same line.
  // The one line that puts a secret in a file is AGE_KEY_FILE, as it is.
  type Mark = { name: string; at: number };
  const readsOf: Mark[] = [];
  const unsetsOf: Mark[] = [];
  // A bare `export NAME` passes on only a value the variable holds, and a read
  // with no unset on its own line already fails; `export NAME="$X"` is a use.
  const needs: Mark[] = [];
  // A name given a secret variable's value on its own or with export, not just
  // for one command, holds the secret too: it is a secret variable itself.
  const copies: Mark[] = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const part of parts) {
      const { assignments, program, args } = shape(part);
      const given = program === null ? assignments : program.text === "export" ? args : [];
      for (const word of given) {
        const name = ASSIGNMENT.test(word.text) ? word.text.slice(0, word.text.indexOf("=")) : null;
        if (!name || copies.some((copy) => copy.at === word.at) || !namesUsed(word.text).some((used) => secret.has(used))) continue;
        secret.add(name);
        copies.push({ name, at: word.at });
        grew = true;
      }
    }
  }
  for (const part of parts) {
    const { assignments, program, args } = shape(part);
    for (const word of silentReads(part)) readsOf.push({ name: word.text, at: word.at });
    if (program?.text === "unset") for (const arg of args) unsetsOf.push({ name: arg.text, at: arg.at });
    // printenv, typeset -p or declare -p naming a secret variable prints it, so it is a use like any other.
    const printed = printsByName(part);
    for (const name of printed.names) if (secret.has(name.text)) found.push(`${printed.how} ${name.text} prints a secret variable`);
    for (const word of part.words) {
      for (const name of namesUsed(word.text)) {
        if (!secret.has(name)) continue;
        const inEnvironment = (assignments.includes(word) || (program?.text === "export" && args.includes(word))) && new RegExp(`^[A-Za-z_][A-Za-z0-9_]*="\\$${name}"$`).test(word.text);
        const onStandardInput = pipedPrintf(part) && args.includes(word) && word.text === `"$${name}"`;
        const inKeyFile = text === AGE_KEY_FILE && program?.text === "printf";
        if (!inEnvironment && !onStandardInput && !inKeyFile) found.push(`$${name} reaches ${program ? program.text : "the line"} other than in its environment or from a piped printf: ${word.text}`);
        needs.push({ name, at: word.at });
      }
    }
  }
  for (const read of readsOf) {
    if (!unsetsOf.some((unset) => unset.name === read.name && unset.at > read.at)) found.push(`${read.name} is read with read -rs but not unset later on the line`);
  }
  for (const copy of copies) {
    if (!unsetsOf.some((unset) => unset.name === copy.name && unset.at > copy.at)) found.push(`${copy.name} is given a secret variable's value but not unset later on the line`);
  }
  for (const need of needs) {
    const source = [...readsOf, ...copies].some((mark) => mark.name === need.name && mark.at < need.at);
    if (!source) found.push(`$${need.name} has no read -rs ${need.name} before it on the line`);
    if (!unsetsOf.some((unset) => unset.name === need.name && unset.at > need.at)) found.push(`$${need.name} has no unset ${need.name} after it on the line`);
  }
  // A piped printf that holds a secret feeds only curl reading it as a header
  // or a body, pnpm hosted:auth, or age-keygen -y checking the age key's paper
  // copy: another program, such as xargs, can put what it reads in a command's
  // arguments.
  parts.forEach((part, index) => {
    const holdsSecret = part.words.some((word) => namesUsed(word.text).some((name) => secret.has(name)));
    if (pipedPrintf(part) && holdsSecret && !readsPipe(parts[index + 1])) {
      const next = parts[index + 1] ? shape(parts[index + 1]).program?.text : undefined;
      found.push(`a piped printf feeds ${next ?? "nothing"}, not curl reading it with -H @- or -d @-, pnpm hosted:auth or age-keygen -y`);
    }
  });
  // What the paper copy's check sends age-keygen -y is a private key (USE-335):
  // a variable read with read -rs on the line, so it never shows on the screen.
  parts.forEach((part, index) => {
    if (!pipedPrintf(part) || !checksKey(parts[index + 1])) return;
    const sent = shape(part).args.slice(1);
    const silent = (word: Word) => /^"\$[A-Za-z_][A-Za-z0-9_]*"$/.test(word.text) && readsOf.some((read) => read.name === word.text.slice(2, -1) && read.at < word.at);
    if (sent.length === 0 || !sent.every(silent)) found.push("age-keygen -y is sent something other than a variable read with read -rs before it on the line");
  });

  // Either setting given a value: only a variable, read and unset on the line.
  for (const name of SECRETS) {
    for (const match of text.matchAll(new RegExp(`(?<![A-Za-z0-9_])${name}=("[^"]*"|'[^']*'|<[^>]*>|[^\\s;|&]*)`, "g"))) {
      const value = match[1];
      const variable = /^"\$([A-Za-z_][A-Za-z0-9_]*)"$/.exec(value)?.[1];
      if (!variable) {
        found.push(`${name} is given a value typed into the line: ${name}=${value}`);
        continue;
      }
      const at = match.index ?? 0;
      if (!new RegExp(`(^|[;&|]\\s*)read -rs ([A-Za-z_][A-Za-z0-9_]* )*${variable}\\s*;`).test(text.slice(0, at))) found.push(`${name}="$${variable}" has no read -rs ${variable} before it on the line`);
      if (!new RegExp(`;\\s*unset ([A-Za-z_][A-Za-z0-9_]* )*${variable}\\b`).test(text.slice(at + match[0].length))) found.push(`${name}="$${variable}" has no unset ${variable} after it on the line`);
    }
  }

  // Rule 2: the only key typed into an apikey header is the publishable one;
  // a secret one comes from a piped printf as `%s`.
  for (const part of parts) {
    const { args } = shape(part);
    for (const word of part.words) {
      for (const match of word.text.matchAll(/apikey:\s*([^"'\\]*)/gi)) {
        const value = match[1].trim();
        if (value === PUBLISHABLE_KEY) continue;
        if (value === "%s" && pipedPrintf(part) && args[0] === word) continue;
        found.push(`an apikey header holds ${value || "a value from elsewhere"}, not ${PUBLISHABLE_KEY}`);
      }
    }
  }

  // Rule 3: no placeholder for a secret, however worded, and no secret key itself.
  for (const match of text.matchAll(/<([A-Za-z][^<>]*)>/g)) {
    if (/secret|service[ _-]?(role|key)|cron/i.test(match[1])) found.push(`a placeholder for a secret is typed into the line: ${match[0]}`);
  }
  if (/sb_secret_/.test(text)) found.push("a secret key is typed into the line");
  // The README names the age key's line by how it starts; what follows that start is the key.
  if (/AGE-SECRET-KEY-[A-Z0-9]/i.test(text)) found.push("the age key's private line is typed into the line");

  // An authorization header holds no placeholder or command output, and the
  // cron secret reaches its routes only from a piped printf.
  for (const match of text.matchAll(/authorization:\s*Bearer\s+([^"']*)/gi)) {
    const value = match[1].trim();
    if (value.startsWith(SESSION_TOKEN)) continue;
    if (/[<]|\$\(/.test(value)) found.push(`an authorization header holds ${value.includes("$(") ? "a $(…)" : "a placeholder"}: ${value}`);
  }
  if (/\/api\/(worker|backup)\/run\b/.test(text) && /Bearer/i.test(text) && !/Bearer wrong\b/.test(text)) {
    const piped = /(^|;\s*)read -rs ([A-Za-z_][A-Za-z0-9_]*);\s*printf 'authorization: Bearer %(\.16)?s\\n' "\$\2" \| curl [^|;]*-H @- [^;]*;\s*unset \2$/.exec(text);
    if (!piped) found.push("the cron secret reaches the route other than as read -rs, then printf … | curl … -H @-, then unset");
  }

  // Rule 5: the worker check, found by its route, sends the first 16 characters, never more.
  if (workerCheck(text) && !/printf 'authorization: Bearer %\.16s\\n'/.test(text)) {
    found.push("the worker route's check sends more than the first 16 characters of the cron secret");
  }

  // Rule 7: a program reads its standard input once, so the piped secret is all it reads there.
  for (const part of parts) {
    const words = part.words.map((word) => word.text);
    const atStdin = words.filter((word) => /^(["']?)@-\1$/.test(word) || /^-[A-Za-z]@-$/.test(word) || /^--[a-z-]+=@-$/.test(word));
    const uploads = words.filter((word, index) => word === "-T-" || ((word === "-T" || word === "--upload-file") && words[index + 1] === "-"));
    if (atStdin.length + uploads.length > 1) found.push(`${shape(part).program?.text ?? "a command"} reads its standard input more than once`);
  }

  // Rule 8 (USE-306): a database address holds no password but a local
  // stack's own, and the restore tool's --db and psql's address are written
  // out, never a variable or a placeholder for one with a password in it.
  for (const password of addressPasswords(text)) found.push(`a database address holds a password: ${password}`);
  for (const part of parts) {
    const { program, args } = shape(part);
    const given =
      program?.text === "pnpm" && args[0]?.text === "backup:restore"
        ? args.flatMap((arg, index) => (arg.text === "--db" ? [{ flag: "--db", word: args[index + 1] }] : []))
        : program?.text === "psql" && args.length > 0
          ? [{ flag: "psql", word: args[0] }]
          : [];
    for (const { flag, word } of given) {
      const address = word?.text.replace(/^(['"])(.*)\1$/, "$2") ?? "";
      if (!/^postgres(?:ql)?:\/\/[^$`]*$/.test(address)) found.push(`${flag} is given ${word?.text ?? "nothing"}, not a database address written out`);
    }
  }
  return found;
}

// A Postgres address and its user part, up to the @, where a placeholder may hold spaces.
const POSTGRES_ADDRESS = /postgres(?:ql)?:\/\/((?:<[^<>]*>|[^\s@/<>'"`?#])*)@((?:<[^<>]*>|[^\s/:?#'"`<>])*)/g;

/** The passwords the database addresses in a command hold, but a local stack's own. */
function addressPasswords(text: string): string[] {
  return [...text.matchAll(POSTGRES_ADDRESS)].flatMap((match) => {
    // The first colon outside a placeholder ends the user's name.
    const colon = match[1].replace(/<[^<>]*>/g, (placeholder) => "x".repeat(placeholder.length)).indexOf(":");
    const password = colon === -1 ? "" : match[1].slice(colon + 1);
    if (password === "" || (LOCAL_HOSTS.has(match[2]) && password === LOCAL_PASSWORD)) return [];
    return [password];
  });
}

/** Whether a command reads from the terminal: a silent read, the restore tool's question or psql's. */
const readsTerminal = (text: string) =>
  shellParts(text).some((part) => {
    const { program, args } = shape(part);
    return silentReads(part).length > 0 || (program?.text === "pnpm" && args[0]?.text === "backup:restore") || program?.text === "psql";
  });

/** Each line of a block that follows one reading from the terminal: a block pasted at once hands that line to the question, and the answer pasted next to the shell. */
function blockProblems(blocks: Command[][]): string[] {
  return blocks.flatMap((block) =>
    block.slice(1).flatMap((command, at) => (readsTerminal(block[at].text) ? [`README line ${command.line}: follows, in its block, line ${block[at].line}, which reads from the terminal`] : [])),
  );
}

const ALL = commands(README);
const README_NAMES = secretNames(ALL.map((command) => command.text));

/** Why a command is left as it is, or null: prose, a setting's value, or one of the restore drill's two lines. Each by its exact text. */
function exemption(command: Command): string | null {
  if (command.inline && PROSE.includes(command.text)) return "prose";
  if (command.inline && SETTING_VALUES.includes(command.text)) return "setting's value";
  if (!command.inline && command.text === DRILL_KEY) return "local key";
  if (command.inline && command.text === DRILL_ROUTE) return "local route";
  return null;
}

/** Everything wrong with a README: the code blocks it can't read, each command's problems and each block's. */
function readmeProblems(readme: string): string[] {
  const { found, refused, blocks } = scan(readme);
  const names = secretNames(found.map((command) => command.text));
  return [
    ...refused.map((refusal) => `README line ${refusal.line}: ${refusal.why}`),
    ...found.filter((command) => exemption(command) === null).flatMap((command) => problems(command, names).map((problem) => `README line ${command.line}: ${problem}`)),
    ...blockProblems(blocks),
  ];
}

/** The piped forms: what each printf sends, and where the program after it sends it. */
function pipedForms(texts: string[]): string[] {
  return texts.flatMap((text) => {
    const parts = shellParts(text);
    return parts.flatMap((part, index) => {
      const next = parts[index + 1];
      if (!pipedPrintf(part) || shape(next).program?.text !== "curl") return [];
      const sends = /^'(authorization: Bearer|apikey:|secret=)/.exec(shape(part).args[0]?.text ?? "")?.[1] ?? "something else";
      const to = /turnstile\/v0\/siteverify|storage\/v1\/object\/(sign\/)?items|api\/(worker|backup)\/run/.exec(text)?.[0] ?? "elsewhere";
      return [`${sends} to ${to}`];
    });
  });
}

describe("the README's steps that give a secret to a command", () => {
  it("are found: the code blocks and inline spans that give a secret, and the piped forms", () => {
    // Positive cases, so the test can't pass on a README it read nothing of.
    const owner = ALL.filter((command) => command.text.includes("pnpm owner:create") && command.text.includes("SUPABASE_SECRET_KEY="));
    const checkLive = ALL.filter((command) => command.text.includes("pnpm check:live") && command.text.includes("CRON_SECRET="));
    expect(owner.map((command) => command.inline)).toEqual([false, false]);
    expect(checkLive.map((command) => command.text.includes("--local"))).toEqual([false, true]);
    expect(pipedForms(ALL.map((command) => command.text))).toEqual([
      "secret= to turnstile/v0/siteverify",
      "apikey: to storage/v1/object/items",
      "authorization: Bearer to api/worker/run",
      "authorization: Bearer to api/worker/run",
      "apikey: to storage/v1/object/sign/items",
      "authorization: Bearer to api/backup/run",
    ]);
    expect([...README_NAMES].sort()).toEqual(["C", "K", "L", "S", "TOKEN"]);
    // USE-335: the age key's paper copy is checked by one line in a block of its own.
    expect(scan(README).blocks.filter((block) => block.some((command) => command.text.includes("age-keygen -y;")))).toEqual([[{ line: expect.any(Number), text: AGE_KEY_CHECK, inline: false }]]);
    // USE-337: and one line, in a block of its own, puts it in a file for a restore by hand.
    expect(scan(README).blocks.filter((block) => block.some((command) => /tuckaway-backup-age-key\.txt/.test(command.text) && !command.text.startsWith("age-keygen ")))).toEqual([[{ line: expect.any(Number), text: AGE_KEY_FILE, inline: false }]]);
    // The worker check, found by its route: one line, and it sends only the first 16 characters.
    expect(ALL.filter((command) => workerCheck(command.text)).map((command) => /printf 'authorization: Bearer %\.16s\\n'/.test(command.text))).toEqual([true]);
    // USE-306: restoring by hand gives psql the new project's address with no password and the certificate check.
    const byHand = ALL.filter((command) => command.text.startsWith("psql ") && command.text.includes("--single-transaction"));
    expect(byHand.map((command) => command.text.split(" --single-transaction")[0])).toEqual([
      'psql "postgresql://postgres.<new project ref>@<pooler host>:5432/postgres?sslmode=verify-full&sslrootcert=<new project certificate file>"',
    ]);
  });

  it("are all in code blocks this test can read", () => {
    expect(scan(README).refused).toEqual([]);
  });

  it("each read the secret with read -rs, give it in the environment or from a piped printf, and unset it on the same line", () => {
    const wrong = ALL.filter((command) => exemption(command) === null).flatMap((command) => problems(command).map((problem) => `README line ${command.line}: ${problem}`));
    expect(wrong).toEqual([]);
  });

  it("hold no line after one that reads from the terminal, in each block (USE-306)", () => {
    const { blocks } = scan(README);
    // Positive cases: the blocks this reads include the restore tool's two steps and a psql block.
    expect(blocks.filter((block) => block.some((command) => readsTerminal(command.text))).length).toBeGreaterThanOrEqual(3);
    expect(blockProblems(blocks)).toEqual([]);
  });

  it("leave as they are only three lines of prose, three settings' values and the restore drill's two lines, each word for word", () => {
    const exempt = ALL.filter((command) => exemption(command) !== null);
    expect(exempt.map((command) => [exemption(command), command.text])).toEqual([
      ["prose", PROSE[0]],
      ["setting's value", SETTING_VALUES[0]],
      ["prose", PROSE[1]],
      ["setting's value", SETTING_VALUES[1]],
      ["setting's value", SETTING_VALUES[2]],
      ["local route", DRILL_ROUTE],
      ["local key", DRILL_KEY],
      ["prose", PROSE[2]],
    ]);
    // Each would fail without its exemption, and a command added to a drill line loses it.
    expect(exempt.filter((command) => problems(command).length === 0)).toEqual([]);
    const added = '; curl -s https://<project ref>.supabase.co/rest/v1/ -H "apikey: <publishable key>"';
    expect(exemption({ line: 0, text: DRILL_KEY + added, inline: false })).toBeNull();
    expect(exemption({ line: 0, text: DRILL_ROUTE + added, inline: true })).toBeNull();
  });
});

// USE-410: a restore and the restore drill ask for each value, so their steps
// hold no key, address or file name, and no line long enough to break in two
// when it is pasted. "Restoring by hand" is for when the tool can't run, and
// keeps its longer lines.
describe("the README's steps for a restore and for the restore drill (USE-410)", () => {
  const LONGEST = 80;
  /** A part of the README, from the line that starts it to the line that starts the next. */
  const part = (readme: string, from: string, to: string) => {
    const start = readme.indexOf(from);
    const end = readme.indexOf(to, start);
    return start === -1 || end === -1 ? "" : readme.slice(start, end);
  };
  const restoring = (readme: string) => part(readme, "#### Restoring from a backup\n", "\n#### Restoring by hand\n");
  const drilling = (readme: string) => part(readme, "\n42. **The restore drill, with the real backup**", "\n43. **");
  /** Everything to paste there: each line of a code block, and each inline span with a blank in it that isn't an answer of the tool's. */
  const toPaste = (text: string) => scan(text).found.filter((command) => !command.inline || /^(?:[A-Z_]+=\S* )*(?:pnpm|docker|read|psql|b2|age|age-keygen|curl|openssl|node|supabase)\b/.test(command.text));
  const tooLong = (readme: string) => [restoring(readme), drilling(readme)].flatMap((text) => toPaste(text).filter((command) => command.text.length > LONGEST).map((command) => command.text));

  it("start each with one short command, and give none a flag that names a key, an address or a file", () => {
    const restores = (text: string) => toPaste(text).filter((command) => command.text.includes("backup:restore")).map((command) => [command.inline, command.text]);

    expect(restores(restoring(README))).toEqual([
      [false, "pnpm backup:restore"],
      [true, "pnpm backup:restore --help"],
    ]);
    expect(restores(drilling(README))).toEqual([[true, "pnpm backup:restore --drill"]]);
    for (const text of [restoring(README), drilling(README)]) expect(text).not.toMatch(/--(?:age-key|main-key|db|db-ca|api|at|deletions-from)\b|read -rs|SUPABASE_SECRET_KEY=|BACKUP_B2_KEY=/);
  });

  it(`hold nothing to paste longer than ${LONGEST} characters`, () => {
    // Positive cases, so the test can't pass on parts it didn't find.
    expect(toPaste(restoring(README)).length).toBeGreaterThanOrEqual(2);
    expect(toPaste(drilling(README)).length).toBeGreaterThanOrEqual(8);
    expect(tooLong(README)).toEqual([]);
  });

  it("would fail with a longer one, in a block or in a sentence", () => {
    const long = `pnpm backup:restore --from-dir ${"x".repeat(60)}`;
    expect(tooLong(README.replace("   pnpm backup:restore\n", () => `   ${long}\n`))).toEqual([long]);
    expect(tooLong(README.replace("`pnpm backup:restore --drill`", () => `\`${long}\``))).toEqual([long]);
  });

  it("names each value as the tool's questions do, with how it starts", () => {
    const rows = restoring(README).split("\n").filter((line) => line.startsWith("| ")).slice(1).map((line) => line.split(" | "));
    const asks = (question: { asks: string[] | ((id: string) => string[]) }) => (question.asks as string[]).join(" ");
    const { address, certificate, password, secretKey, ageKey, mainKey, restoreKeyId, restoreKey } = QUESTIONS;

    expect(rows.map(([name]) => name.replace(/^\| /, "").split(",")[0])).toEqual([address, certificate, password, secretKey, ageKey, mainKey, restoreKeyId, restoreKey].map((question) => (question.asks as string[])[0]));
    const starts: [{ asks: string[] | ((id: string) => string[]) }, string][] = [[address, "postgresql://"], [certificate, "-----BEGIN CERTIFICATE-----"], [password, "anything"], [secretKey, "sb_secret_"], [ageKey, "AGE-SECRET-KEY-"], [mainKey, "CONTENT_KEY=k"], [restoreKeyId, "00"], [restoreKey, "K00"]];
    starts.forEach(([question, start], at) => {
      expect([start, asks(question).includes(start), rows[at][2].includes(start)]).toEqual([start, true, true]);
    });
  });
});

describe("the README's words around those steps", () => {
  it("say once how to remove lines an earlier run left, with the clean-up line word for word", () => {
    expect(README.split(CLEANUP_HEADING)).toHaveLength(2);
    expect(README.split(CLEANUP_LINE)).toHaveLength(2);
    const fenced = ALL.filter((command) => command.text === CLEANUP_LINE);
    expect(fenced).toEqual([expect.objectContaining({ inline: false })]);
  });

  it("tell the owner to close every other terminal window first", () => {
    const paragraph = README.slice(README.indexOf(CLEANUP_HEADING)).split("\n\n")[0];
    expect(paragraph).toContain(CLEANUP_WINDOWS);
  });

  it("promise nothing about a disk the history file is on", () => {
    expect(README).not.toMatch(/not left on disk/i);
  });

  it("say the restore drill's cron secret is made up, never the live one", () => {
    expect(README.split(DRILL_SECRET)).toHaveLength(2);
  });
});

describe("the check itself", () => {
  const forms: [string, string][] = [
    ["the secret key typed in", "NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co SUPABASE_SECRET_KEY=<secret key> pnpm owner:create you@example.com"],
    ["a made-up key typed in", "SUPABASE_SECRET_KEY=sb_secret_made_up pnpm owner:create you@example.com"],
    ["the cron secret in quotes", "CRON_SECRET='made-up' pnpm check:live https://<app>"],
    ["a variable with no read", 'SUPABASE_SECRET_KEY="$K" pnpm owner:create you@example.com; unset K'],
    ["a variable read but not unset", 'read -rs K; SUPABASE_SECRET_KEY="$K" pnpm owner:create you@example.com'],
    ["a variable read under another name", 'read -rs J; SUPABASE_SECRET_KEY="$K" pnpm owner:create you@example.com; unset K'],
    ["a variable from a command", 'SUPABASE_SECRET_KEY="$(pbpaste)" pnpm owner:create you@example.com'],
    ["the old route check", `curl -s -o /dev/null -w '%{http_code}\\n' -X POST -H "authorization: Bearer $(printf '%.16s' <cron secret>)" https://<app>/api/worker/run`],
    ["the old preview check", 'curl -si -X POST -H "authorization: Bearer <cron secret>" https://<preview address>/api/worker/run | head -20'],
    ["the old first backup", 'curl -s -X POST -H "authorization: Bearer <cron secret>" https://<app>/api/backup/run'],
    ["the drill's local route moved to the live app", 'curl -s -X POST -H "authorization: Bearer <the CRON_SECRET>" https://<app>/api/backup/run'],
    ["a header from a variable on curl's own line", 'read -rs C; curl -s -X POST -H "authorization: Bearer $C" https://<app>/api/backup/run; unset C'],
    ["the piped form without unset", "read -rs C; printf 'authorization: Bearer %s\\n' \"$C\" | curl -s -X POST -H @- https://<app>/api/backup/run"],
    ["the old Turnstile check", 'read -rs S; curl -s https://challenges.cloudflare.com/turnstile/v0/siteverify -d secret="$S" -d response=XXXX.DUMMY.TOKEN.XXXX; unset S'],
    ["the old upload's read on its own line", "read -rs SUPABASE_SECRET_KEY"],
    ["the old upload", 'curl -X POST "https://<new project ref>.supabase.co/storage/v1/object/items/<file_path>"  -H "apikey: $SUPABASE_SECRET_KEY" -H "content-type: application/octet-stream" --data-binary @<name>.bin'],
    ["the old signing", 'curl -s -X POST "https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH"  -H "apikey: $SECRET_KEY" -H "content-type: application/json" -d \'{"expiresIn": 60}\''],
    ["an apikey header from a variable", 'read -rs K; curl --header "apikey: $K" https://<project ref>.supabase.co/rest/v1/; unset K'],
    ["wget with an apikey header", 'read -rs K; wget --header="apikey: $K" https://<project ref>.supabase.co/rest/v1/; unset K'],
    ["node given the key", "read -rs K; node -e \"fetch(process.argv[1], { headers: { apikey: '$K' } })\" https://<project ref>.supabase.co/rest/v1/; unset K"],
    ["an apikey placeholder worded otherwise", 'curl -s https://<project ref>.supabase.co/rest/v1/ -H "apikey: <the secret key>"'],
    ["an apikey from the clipboard", 'curl -s https://<project ref>.supabase.co/rest/v1/ -H "apikey: $(pbpaste)"'],
    ["a placeholder for the secret key in prose", "<your secret key>"],
    ["a secret key in a text block", "SUPABASE_SECRET_KEY=sb_secret_x"],
    ["the piped apikey without unset", "read -rs K; printf 'apikey: %s\\n' \"$K\" | curl -s -X POST \"https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH\" -H @-"],
    ["the piped apikey with no read on its line", "printf 'apikey: %s\\n' \"$K\" | curl -s -X POST \"https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH\" -H @-; unset K"],
    ["the worker check sending the whole secret", "read -rs C; printf 'authorization: Bearer %s\\n' \"$C\" | curl -s -o /dev/null -w '%{http_code}\\n' -X POST -H @- https://<app>/api/worker/run; unset C"],
    ["a body from standard input beside the header", "read -rs K; printf 'apikey: %s\\n' \"$K\" | curl -s -X POST \"https://<new project ref>.supabase.co/storage/v1/object/items/$p\" -H @- --data-binary @-; unset K"],
    ["an upload from standard input beside the header", "read -rs K; printf 'apikey: %s\\n' \"$K\" | curl -s \"https://<new project ref>.supabase.co/storage/v1/object/items/$p\" -H @- -T -; unset K"],
    ["printf run as a program", "read -rs K; /usr/bin/printf 'apikey: %s\\n' \"$K\" | curl -s -X POST \"https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH\" -H @-; unset K"],
    ["printf into a file", "read -rs K; printf 'apikey: %s\\n' \"$K\" > header.txt; curl -s -H @header.txt https://<project ref>.supabase.co/rest/v1/; unset K"],
    ["the key exported for later lines", "read -rs K; export K; pnpm backup:restore --list"],
    ["the key exported in an assignment, with no unset", 'read -rs K; export SUPABASE_SECRET_KEY="$K"; pnpm backup:restore --list'],
    ["the key in a URL", 'read -rs K; curl -s "https://<project ref>.supabase.co/rest/v1/?apikey=$K"; unset K'],
    ["the key as ${K:?} in a second header", "read -rs K; printf 'apikey: %s\\n' \"$K\" | curl -s -X POST \"https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH\" -H @- -H \"authorization: Bearer ${K:?}\"; unset K"],
    ["the Turnstile secret as ${S:?} in a second form field", "read -rs S; printf 'secret=%s' \"$S\" | curl -s https://challenges.cloudflare.com/turnstile/v0/siteverify -d @- -d \"secret=${S:?}\" -d response=XXXX.DUMMY.TOKEN.XXXX; unset S"],
    ["the key as ${K:-} in the upload's headers", "read -rs K; while read -r f p || [ -n \"$f\" ]; do printf 'apikey: %s\\n' \"$K\" | curl -s -X POST \"https://<new project ref>.supabase.co/storage/v1/object/items/$p\" -H @- -H \"x-key: ${K:-}\" --data-binary @\"$f\"; done < uploads.txt; unset K"],
    ["the key's first characters as ${K:0:16}", 'read -rs K; curl -s -H "x-key: ${K:0:16}" https://<project ref>.supabase.co/rest/v1/; unset K'],
    ["the key through a zsh flag, ${(U)K}", 'read -rs K; curl -s -H "x-key: ${(U)K}" https://<project ref>.supabase.co/rest/v1/; unset K'],
    ["the worker check to a reworded address, sending the whole secret", "read -rs C; printf 'authorization: Bearer %s\\n' \"$C\" | curl -s -o /dev/null -w '%{http_code}\\n' -X POST -H @- https://<your app>/api/worker/run; unset C"],
    ["the worker check without -w, sending the whole secret", "read -rs C; printf 'authorization: Bearer %s\\n' \"$C\" | curl -s -o /dev/null -X POST -H @- https://<app>/api/worker/run; unset C"],
    ["a placeholder that says service key", "node scripts/x.mjs https://<project ref>.supabase.co <service key>"],
    ["a piped printf into xargs", "read -rs K; printf 'apikey: %s' \"$K\" | xargs -I{} curl -s -H {} https://<project ref>.supabase.co/rest/v1/; unset K"],
    ["a piped printf into curl's config", "read -rs K; printf 'header = \"apikey: %s\"\\n' \"$K\" | curl -s -K - https://<project ref>.supabase.co/rest/v1/; unset K"],
    ["a zsh read with a prompt, its name in a header", "read -rs 'X?Key: '; curl -s -H \"authorization: Bearer $X\" https://<project ref>.supabase.co/rest/v1/; unset X"],
    ["read -p before -s, its name in a header", "read -p 'Key: ' -s X; curl -s -H \"authorization: Bearer $X\" https://<project ref>.supabase.co/rest/v1/; unset X"],
    ["the drill's local key on a line of its own", "SUPABASE_SECRET_KEY=<the stack's service role key> pnpm backup:restore --from-dir <the folder>"],
    ["the drill's local route away from its step", DRILL_ROUTE],
    ["a copy of the key exported, the copy not unset", 'read -rs K; export SUPABASE_SECRET_KEY="$K"; pnpm backup:restore --list; unset K'],
    ["a copy of the key in the shell, not unset", 'read -rs K; X="$K"; unset K'],
    ["a copy of a copy, not unset", 'read -rs K; A="$K"; B="$A"; unset K A'],
    ["a copy of the key in a header", 'read -rs K; X="$K"; curl -s -H "x-key: $X" https://<project ref>.supabase.co/rest/v1/; unset K X'],
    ["the age key's paper copy given in age-keygen's arguments", 'read -rs L; age-keygen -y "$L"; unset L'],
    ["the paper copy's check without unset", "read -rs L; printf '%s\\n' \"$L\" | age-keygen -y"],
    ["the paper copy read where it shows", "read -r L; printf '%s\\n' \"$L\" | age-keygen -y; unset L"],
    ["the paper copy typed into the printf", "printf '%s\\n' 'AGE-SECRET-KEY-PQ-1' | age-keygen -y"],
    ["the paper copy fed to tee", "read -rs L; printf '%s\\n' \"$L\" | tee key.txt; unset L"],
    ["the paper copy fed to age-keygen writing a file", "read -rs L; printf '%s\\n' \"$L\" | age-keygen -y -o public.txt; unset L"],
    ["the paper copy put in a file others may read", `read -rs L; printf '%s\\n' "$L" > tuckaway-backup-age-key.txt; unset L`],
    ["the paper copy's file with a program in its line", AGE_KEY_FILE.replace("printf", "/usr/bin/printf")],
    ["the paper copy's file under another key's name", AGE_KEY_FILE.replaceAll("L", "K")],
    ["the paper copy's file with a command after it", `${AGE_KEY_FILE}; cat tuckaway-backup-age-key.txt`],
    ["the paper copy typed into a line that makes the file", "(set -C; umask 077; printf '%s\\n' AGE-SECRET-KEY-PQ-1MADEUP > tuckaway-backup-age-key.txt)"],
    ["printenv into xargs after a bare export", 'read -rs K; export K; printenv K | xargs -I{} curl -s -H "authorization: Bearer {}" https://<project ref>.supabase.co/rest/v1/; unset K'],
    ["printenv given by its path, into xargs", 'read -rs K; export K; /usr/bin/printenv K | xargs -I{} curl -s -H "x-key: {}" https://<app>/; unset K'],
    ["printenv after command, into xargs", 'read -rs K; export K; command printenv K | xargs -I{} curl -s -H "x-key: {}" https://<app>/; unset K'],
    ["typeset -p into xargs", 'read -rs K; typeset -p K | xargs -I{} curl -s -H "x-key: {}" https://<app>/; unset K'],
    ["declare -p into xargs", 'read -rs K; declare -p K | xargs -I{} curl -s -H "x-key: {}" https://<app>/; unset K'],
  ];

  it.each(forms)("finds %s", (_name, text) => {
    expect(problems({ text })).not.toEqual([]);
  });

  it.each([
    ['read -rs K; NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co SUPABASE_SECRET_KEY="$K" pnpm owner:create you@example.com; unset K'],
    ['read -rs K; read -rs C; SUPABASE_SECRET_KEY="$K" CRON_SECRET="$C" pnpm check:live --local; unset K C'],
    ["read -rs C; printf 'authorization: Bearer %.16s\\n' \"$C\" | curl -s -o /dev/null -w '%{http_code}\\n' -X POST -H @- https://<app>/api/worker/run; unset C"],
    ["curl -s -o /dev/null -w '%{http_code}\\n' -X POST -H 'authorization: Bearer wrong' https://<app>/api/worker/run"],
    ["read -rs C; printf 'authorization: Bearer %s\\n' \"$C\" | curl -si -X POST -H @- https://<preview address>/api/worker/run | head -20; unset C"],
    ['curl -s "https://<project ref>.supabase.co/storage/v1/object/list/items" -H "apikey: <publishable key>" -H "authorization: Bearer <access token>"'],
    ["openssl rand -hex 32 | tr -d '\\n' | vercel env add CRON_SECRET production --sensitive"],
    ["pbpaste | tr -d '[:space:]' | vercel env add SUPABASE_SECRET_KEY production --sensitive && printf '' | pbcopy"],
    ["read -rs S; printf 'secret=%s' \"$S\" | curl -s https://challenges.cloudflare.com/turnstile/v0/siteverify -d @- -d response=XXXX.DUMMY.TOKEN.XXXX; unset S"],
    ["read -rs K; while read -r f p || [ -n \"$f\" ]; do printf '%s: ' \"$f\"; printf 'apikey: %s\\n' \"$K\" | curl -sS -X POST \"https://<new project ref>.supabase.co/storage/v1/object/items/$p\" -H @- -H \"content-type: application/octet-stream\" --data-binary @\"$f\"; echo; done < uploads.txt; unset K"],
    ["read -rs K; printf 'apikey: %s\\n' \"$K\" | curl -s -X POST \"https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH\" -H @- -H \"content-type: application/json\" -d '{\"expiresIn\": 60}'; unset K"],
    ['read -rs TOKEN; printf %s "$TOKEN" | pnpm hosted:auth <project ref>; unset TOKEN'],
    [AGE_KEY_CHECK],
    [AGE_KEY_FILE],
    ["while read -r f p; do echo \"$f\"; done < uploads.txt"],
    ["read -rs 'K?Key: '; printf 'apikey: %s\\n' \"$K\" | curl -s -X POST \"https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH\" -H @-; unset K"],
    ["read -r -s S; printf 'secret=%s' \"$S\" | curl -s https://challenges.cloudflare.com/turnstile/v0/siteverify --data-binary @- -d response=XXXX.DUMMY.TOKEN.XXXX; unset S"],
    ['read -rs K; export SUPABASE_SECRET_KEY="$K"; pnpm backup:restore --list; unset K SUPABASE_SECRET_KEY'],
    ["read -rs K; X=\"$K\"; printf 'apikey: %s\\n' \"$X\" | curl -s -X POST \"https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH\" -H @-; unset K X"],
  ])("lets through %s", (text) => {
    expect(problems({ text })).toEqual([]);
  });

  it("splits a line as the shell does: at its operators, not inside quotes or $( … )", () => {
    const parts = shellParts("read -rs K; printf 'a; b | c' \"$K\" | curl -H @- \"x $(printf '%s' \"$P\" | base64)\" && echo ok; unset K");
    expect(parts.map((part) => [part.words.map((word) => word.text), part.op])).toEqual([
      [["read", "-rs", "K"], ";"],
      [["printf", "'a; b | c'", '"$K"'], "|"],
      [["curl", "-H", "@-", "\"x $(printf '%s' \"$P\" | base64)\""], "&&"],
      [["echo", "ok"], ";"],
      [["unset", "K"], ""],
    ]);
  });

  it("reads a command split over lines as one, every block of every kind, and every inline span", () => {
    const found = commands(["```sh", "SUPABASE_SECRET_KEY=x pnpm a \\", "  --b", "```", "Run `CRON_SECRET=y pnpm c` and `CRON_SECRET=z`.", "```text", "SUPABASE_SECRET_KEY=w", "```", '```sh title="Upload"', "SUPABASE_SECRET_KEY=v", "```"].join("\n"));
    expect(found).toEqual([
      { line: 2, text: "SUPABASE_SECRET_KEY=x pnpm a  --b", inline: false },
      { line: 5, text: "CRON_SECRET=y pnpm c", inline: true },
      { line: 5, text: "CRON_SECRET=z", inline: true },
      { line: 7, text: "SUPABASE_SECRET_KEY=w", inline: false },
      { line: 10, text: "SUPABASE_SECRET_KEY=v", inline: false },
    ]);
  });

  it.each([
    ["a fence of four backticks", ["````sh", "SUPABASE_SECRET_KEY=x pnpm a", "````"], [1]],
    ["a fence of four tildes", ["~~~~", "SUPABASE_SECRET_KEY=x pnpm a", "~~~~"], [1]],
    ["an indented block", ["Text.", "", "    SUPABASE_SECRET_KEY=x pnpm a"], [3]],
    ["an indented block after a heading", ["## Heading", "    SUPABASE_SECRET_KEY=x pnpm a"], [2]],
    ["an indented block after a thematic break", ["Text.", "", "* * *", "    SUPABASE_SECRET_KEY=x pnpm a"], [4]],
    ["an indented block after a setext heading", ["Heading", "=======", "    SUPABASE_SECRET_KEY=x pnpm a"], [3]],
    ["an indented block after a setext heading of dashes", ["Heading", "---", "    SUPABASE_SECRET_KEY=x pnpm a"], [3]],
    ["an indented block after a setext heading of one dash", ["Heading", "-", "    SUPABASE_SECRET_KEY=x pnpm a"], [2, 3]],
    ["an indented block in an empty bullet after a list step", ["1. Step", "-", "      SUPABASE_SECRET_KEY=x pnpm a"], [2, 3]],
    ...["-", "*", "+", "1.", "2."].map((marker): [string, string[], number[]] => [`an indented block under \`${marker}\` alone`, ["Text.", "", marker, "       SUPABASE_SECRET_KEY=x pnpm a"], [3, 4]]),
    ["an indented block under a marker and spaces", ["Text.", "", "-   ", "      SUPABASE_SECRET_KEY=x pnpm a"], [3, 4]],
    ["an indented block under a marker and a tab", ["Text.", "", "-\t", "      SUPABASE_SECRET_KEY=x pnpm a"], [3, 4]],
    ["an indented block in an empty bullet that starts the text", ["-", "      SUPABASE_SECRET_KEY=x pnpm a"], [1, 2]],
    ["an indented block in an empty bullet after a heading", ["## Heading", "-", "      SUPABASE_SECRET_KEY=x pnpm a"], [2, 3]],
    ["an indented block in an empty bullet after a thematic break", ["* * *", "-", "      SUPABASE_SECRET_KEY=x pnpm a"], [2, 3]],
    ["an indented block in an empty bullet inside a bullet", ["- -", "        SUPABASE_SECRET_KEY=x pnpm a"], [1, 2]],
    ["an indented block in an empty bullet in a quote", ["> -", ">       SUPABASE_SECRET_KEY=x pnpm a"], [1, 2]],
    ["an indented block in the last of three empty bullets", [" -", "   -", "        1. - a", " -", "              SUPABASE_SECRET_KEY=x pnpm a"], [1, 2, 4, 5]],
    ["a list marker alone, with nothing of code under it", ["Text.", "", "-", "    `pnpm a`"], [3]],
    ["an indented block after a table's last row", ["| a | b |", "| --- | --- |", "| 1 | 2 |", "    SUPABASE_SECRET_KEY=x pnpm a"], [4]],
    ["an indented block in a list item", ["1. Step.", "", "       SUPABASE_SECRET_KEY=x pnpm a"], [3]],
    ["an indented block in a quote", [">", ">     SUPABASE_SECRET_KEY=x pnpm a"], [2]],
    ["a fence in a quote", ["> ```sh", "> SUPABASE_SECRET_KEY=x pnpm a", "> ```"], [1, 3]],
    ["a fence on a list item's line", ["- ```sh", "  SUPABASE_SECRET_KEY=x pnpm a", "  ```"], [1]],
    ["an inline span split over two lines", ["Run `SUPABASE_SECRET_KEY=x", "pnpm a` now."], [1]],
  ])("refuses a code block it can't read: %s", (_name, lines, at) => {
    expect(scan(lines.join("\n")).refused.map((refusal) => refusal.line)).toEqual(at);
  });

  it("refuses none of a list item's own indented lines, its fences, a table, a quoted list or a paragraph's next line", () => {
    const { found, refused } = scan(
      [
        "1. Step one.",
        "",
        "   More of step one.",
        "",
        "   ```sh",
        "   pnpm a",
        "   ```",
        "10. Step ten.",
        "",
        "    More of step ten, and `pnpm b`.",
        "    - A point.",
        "",
        "      More of the point.",
        "",
        "      ```sh",
        "      pnpm c",
        "      ```",
        "",
        "    | Setting | Value |",
        "    | --- | --- |",
        "    | `pnpm d` | 1 |",
        "",
        "    After the table.",
        "",
        "> Quoted, with a list:",
        "> 1. One.",
        "",
        "A paragraph",
        "    goes on.",
      ].join("\n"),
    );
    expect(refused).toEqual([]);
    expect(found.map((command) => command.text)).toEqual(["pnpm a", "pnpm b", "pnpm c", "pnpm d"]);
  });
});

describe("the check on a database address and on a block (USE-306)", () => {
  const STEP_3 =
    "read -rs I; read -rs B; read -rs K; BACKUP_B2_KEY_ID=\"$I\" BACKUP_B2_KEY=\"$B\" BACKUP_B2_BUCKET=<your-backup-bucket> SUPABASE_SECRET_KEY=\"$K\" pnpm backup:restore --age-key <age key file> --main-key <main key file>  --db 'postgresql://postgres.<new project ref>@<pooler host>:5432/postgres' --db-ca <new project certificate file> --api https://<new project ref>.supabase.co; unset I B K";
  const LIST = 'read -rs I; read -rs B; BACKUP_B2_KEY_ID="$I" BACKUP_B2_KEY="$B" BACKUP_B2_BUCKET=<your-backup-bucket> pnpm backup:restore --list; unset I B';
  const BY_HAND = 'psql "postgresql://postgres.<new project ref>@<pooler host>:5432/postgres?sslmode=verify-full&sslrootcert=<new project certificate file>" --single-transaction -v ON_ERROR_STOP=1 -f <account>.sql';

  it.each([
    ["the restore's --db from a variable", "pnpm backup:restore --age-key <age key file> --main-key <main key file> --db \"$TARGET_DB\" --api https://<new project ref>.supabase.co", /--db is given "\$TARGET_DB"/],
    ["the restore's --db as a placeholder", "pnpm backup:restore --age-key <age key file> --main-key <main key file> --db <new project address> --api https://<new project ref>.supabase.co", /--db is given <new/],
    ["the restore's --db with nothing after it", "pnpm backup:restore --age-key <age key file> --main-key <main key file> --db", /--db is given nothing/],
    ["psql given a placeholder", "psql '<new project address>' --single-transaction -f <account>.sql", /psql is given '<new project address>'/],
    ["psql given a variable", 'psql "$DB" -c "select 1"', /psql is given "\$DB"/],
    ["psql given its address after -d", 'psql -d "postgresql://postgres.<new project ref>@<pooler host>:5432/postgres"', /psql is given -d/],
    ["a password in the restore's address", STEP_3.replace("postgres.<new project ref>@", "postgres.<new project ref>:<database password>@"), /holds a password: <database password>/],
    ["a password in psql's address", BY_HAND.replace("postgres.<new project ref>@", "postgres.<new project ref>:<database password>@"), /holds a password: <database password>/],
    ["a percent-encoded password", "psql 'postgresql://postgres.ref:made%40up@db.example.com:5432/postgres'", /holds a password: made%40up/],
    ["a made-up password for a local stack", "pnpm backup:restore --db postgresql://postgres:made-up@127.0.0.1:56722/postgres --api http://127.0.0.1:56721", /holds a password: made-up/],
    ["the local password on another host", "pnpm backup:restore --db postgresql://postgres:postgres@db.example.com:5432/postgres --api https://<new project ref>.supabase.co", /holds a password: postgres$/],
    ["a password in a span of prose", "postgresql://postgres.<new project ref>:<database password>@<pooler host>:5432/postgres", /holds a password: <database password>/],
  ])("finds %s", (_name, text, why) => {
    const found = problems({ text });
    expect(found.some((problem) => why.test(problem))).toBe(true);
  });

  it.each([
    [STEP_3],
    [LIST],
    [BY_HAND],
    ["--db postgresql://postgres:postgres@127.0.0.1:58322/postgres --api http://127.0.0.1:58321"],
    ['psql "postgresql://tuckaway_backup.<project ref>@<pooler host>:5432/postgres?sslmode=verify-full&sslrootcert=<certificate file>"  -c "select count(*) from backup.accounts();"'],
    ["postgresql://postgres.ref:@db.example.com:5432/postgres"],
    ["psql"],
  ])("lets through %s", (text) => {
    expect(problems({ text })).toEqual([]);
  });

  it("finds a line after one that reads from the terminal, in the same block, and only there", () => {
    const readme = ["```sh", "read -rs K; X=\"$K\" pnpm a; unset K", "pnpm b", "```", "```sh", "psql \"postgresql://postgres.<ref>@<host>:5432/postgres\"", "  \\password x", "```", "```sh", "pnpm c", "pnpm d", "read -rs K; X=\"$K\" pnpm e; unset K", "```"].join("\n");
    expect(blockProblems(scan(readme).blocks)).toEqual([
      "README line 3: follows, in its block, line 2, which reads from the terminal",
      "README line 7: follows, in its block, line 6, which reads from the terminal",
    ]);
  });

  // A restore's own step, whose one line holds no value (USE-410): several changes below put back what stood there.
  const RESTORE = "   pnpm backup:restore\n   ```";
  // Each change to the README the check must catch, applied to the README itself.
  const mutations: [string, string, string, RegExp][] = [
    [
      "the restore step's block before USE-306",
      RESTORE,
      [
        "   read -rs BACKUP_B2_KEY_ID; read -rs BACKUP_B2_KEY; read -rs SUPABASE_SECRET_KEY; read -rs TARGET_DB",
        "   export BACKUP_B2_KEY_ID BACKUP_B2_KEY SUPABASE_SECRET_KEY BACKUP_B2_BUCKET=<your-backup-bucket>",
        "   pnpm backup:restore --age-key <age key file> --main-key <main key file> \\",
        '     --db "$TARGET_DB" --db-ca <new project certificate file> --api https://<new project ref>.supabase.co',
        "   ```",
      ].join("\n"),
      /--db is given "\$TARGET_DB"/,
    ],
    ["the restore's --db as a variable", RESTORE, `   ${STEP_3.replace("'postgresql://postgres.<new project ref>@<pooler host>:5432/postgres'", '"$TARGET_DB"')}\n   \`\`\``, /--db is given "\$TARGET_DB", not a database address written out/],
    ["restoring by hand's psql given a placeholder", BY_HAND.split(" --single-transaction")[0], "psql '<new project address>'", /psql is given '<new project address>'/],
    ["a password put back into the restore step's address", RESTORE, `   ${STEP_3.replace("<new project ref>@", "<new project ref>:<database password>@")}\n   \`\`\``, /holds a password: <database password>/],
    ["a password put into restoring by hand's address", 'psql "postgresql://postgres.<new project ref>@', 'psql "postgresql://postgres.<new project ref>:<database password>@', /holds a password: <database password>/],
    ["a second line under the restore step's line", RESTORE, "   pnpm backup:restore\n   echo done\n   ```", /follows, in its block, line \d+, which reads from the terminal/],
    ["the age key's check given the key in its arguments", AGE_KEY_CHECK, 'read -rs L; age-keygen -y "$L"; unset L', /\$L reaches age-keygen other than in its environment or from a piped printf/],
    ["the age key's check without unset", AGE_KEY_CHECK, AGE_KEY_CHECK.replace("; unset L", ""), /L is read with read -rs but not unset later on the line/],
    ["the age key's check reading the key where it shows", AGE_KEY_CHECK, AGE_KEY_CHECK.replace("read -rs L", "read -r L"), /age-keygen -y is sent something other than a variable read with read -rs/],
    ["a second line under the age key's check", `${AGE_KEY_CHECK}\n   \`\`\``, `${AGE_KEY_CHECK}\n   echo done\n   \`\`\``, /follows, in its block, line \d+, which reads from the terminal/],
    ["the age key's check feeding another program", AGE_KEY_CHECK, AGE_KEY_CHECK.replace("age-keygen -y", "tee key.txt"), /a piped printf feeds tee/],
    ["the age key file's line reading the key where it shows", AGE_KEY_FILE, AGE_KEY_FILE.replace("read -rs L", "read -r L"), /\$L has no read -rs L before it on the line/],
    ["the age key file's line without unset", AGE_KEY_FILE, AGE_KEY_FILE.replace("; unset L", ""), /L is read with read -rs but not unset later on the line/],
    ["the age key file's line unsetting the key inside the brackets alone", AGE_KEY_FILE, AGE_KEY_FILE.replace("); unset L", "; unset L)"), /L is read with read -rs but not unset later on the line/],
    ["the age key file's line giving the key in a command's arguments", AGE_KEY_FILE, AGE_KEY_FILE.replace("printf '%s\\n'", "/bin/echo"), /\$L reaches \/bin\/echo other than in its environment or from a piped printf/],
    ["the age key file's line without umask", AGE_KEY_FILE, AGE_KEY_FILE.replace("umask 077; ", ""), /\$L reaches printf other than in its environment or from a piped printf/],
    ["the age key file's line writing over a file that is there", AGE_KEY_FILE, AGE_KEY_FILE.replace("set -C; ", ""), /\$L reaches printf other than in its environment or from a piped printf/],
    ["the age key file's line with the key typed into it", AGE_KEY_FILE, "(set -C; umask 077; printf '%s\\n' 'AGE-SECRET-KEY-PQ-1MADEUP' > tuckaway-backup-age-key.txt)", /the age key's private line is typed into the line/],
    ["a second line under the age key file's line", `${AGE_KEY_FILE}\n\`\`\``, `${AGE_KEY_FILE}\necho done\n\`\`\``, /follows, in its block, line \d+, which reads from the terminal/],
    ["a --list step, split over two lines", RESTORE, `   ${LIST.replace("read -rs B; ", "read -rs B\n   ")}\n   \`\`\``, /follows, in its block, line \d+, which reads from the terminal/],
  ];

  it("passes on the README as it is", () => {
    expect(readmeProblems(README)).toEqual([]);
  });

  it("passes on the upgrade notes as they are, and fails on them with a secret typed into a command", () => {
    const push = "pnpm exec supabase db push";
    // Positive case, so the test can't pass on notes it read nothing of.
    expect(commands(UPGRADE_NOTES).filter((command) => command.text.includes(push)).length).toBeGreaterThan(20);
    expect(readmeProblems(UPGRADE_NOTES)).toEqual([]);
    const typed = UPGRADE_NOTES.replace(push, () => `SUPABASE_SECRET_KEY=sb_secret_made_up ${push}`);
    expect(readmeProblems(typed).some((problem) => /SUPABASE_SECRET_KEY/.test(problem))).toBe(true);
  });

  it.each(mutations)("fails on the README with %s", (_name, from, to, why) => {
    expect(README.split(from)).toHaveLength(2);
    const found = readmeProblems(README.replace(from, () => to));
    expect(found.some((problem) => why.test(problem))).toBe(true);
  });
});
