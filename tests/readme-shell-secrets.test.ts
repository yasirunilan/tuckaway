import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// USE-302 and USE-305 (decision 233, threat 293): the shell saves each command
// line as it was typed, and macOS lists every running program's arguments to
// every user of the computer. So a README step that gives the hosted secret
// key, the cron secret or the Turnstile secret to a command on the owner's
// computer reads it with `read -rs X`, gives it to the command only in its
// environment (`NAME="$X" command`) or on its standard input (`printf … "$X" |
// command`, where printf is built into the shell and starts no process), and
// unsets X, all on one line: a pasted block can't then hand its next line to
// `read`. This reads every code block, of every kind, and every inline code
// span, and fails on any other form.

const README = readFileSync(path.join(process.cwd(), "README.md"), "utf8");

const SECRETS = ["SUPABASE_SECRET_KEY", "CRON_SECRET"];
// The local stack's own key, in the restore drill: not the hosted one.
const LOCAL_KEY = "<the stack's service role key>";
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
// Prose that names a secret or a header without giving one to a command.
const PROSE = ["Authorization: Bearer <token>", "Authorization: Bearer <CRON_SECRET>", 'CRON_SECRET="…"'];
// USE-306 keeps the new project's database password out of the restore's
// arguments. Until it is done, these steps stay as they are, word for word.
const USE_306 = [
  "read -rs BACKUP_B2_KEY_ID; read -rs BACKUP_B2_KEY; read -rs SUPABASE_SECRET_KEY; read -rs TARGET_DB",
  "export BACKUP_B2_KEY_ID BACKUP_B2_KEY SUPABASE_SECRET_KEY BACKUP_B2_BUCKET=<your-backup-bucket>",
  "pnpm backup:restore --age-key <age key file> --main-key <main key file>  --db \"$TARGET_DB\" --db-ca <the new project's certificate file> --api https://<new project ref>.supabase.co",
  "psql '<new project address>' --single-transaction -v ON_ERROR_STOP=1 -c 'set session_replication_role = replica' -f <account>.sql -f <item>.sql …",
];

type Command = { line: number; text: string; inline: boolean };

const FENCE = /^\s*(```|~~~)\s*([A-Za-z0-9-]*)\s*$/;

/**
 * The commands in a README: each logical line of a code block of any kind (a
 * line ending in `\` joined to the next), and each inline code span outside
 * the blocks. Lines are 1-based.
 */
function commands(readme: string): Command[] {
  const found: Command[] = [];
  let inBlock = false;
  let pending: Command | null = null;
  readme.split("\n").forEach((raw, index) => {
    if (FENCE.test(raw)) {
      if (inBlock && pending) found.push(pending);
      pending = null;
      inBlock = !inBlock;
      return;
    }
    if (inBlock) {
      const text = raw.trim();
      pending = pending ? { ...pending, text: `${pending.text.slice(0, -1)} ${text}` } : { line: index + 1, text, inline: false };
      if (!text.endsWith("\\")) {
        found.push(pending);
        pending = null;
      }
      return;
    }
    for (const span of raw.matchAll(/`([^`]+)`/g)) found.push({ line: index + 1, text: span[1], inline: true });
  });
  return found;
}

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

/** The names a simple command reads with a silent `read` (`read -rs K C`). */
function silentReads(part: Part): Word[] {
  const { program, args } = shape(part);
  if (program?.text !== "read") return [];
  const options = args.filter((arg, index) => args.slice(0, index + 1).every((a) => a.text.startsWith("-")));
  if (!options.some((option) => /^-[A-Za-z]*s[A-Za-z]*$/.test(option.text))) return [];
  return args.slice(options.length).filter((arg) => NAME.test(arg.text));
}

/** The names any README command reads with a silent `read`: the secret variables. */
function secretNames(texts: string[]): Set<string> {
  return new Set(texts.flatMap((text) => shellParts(text).flatMap((part) => silentReads(part).map((word) => word.text))));
}

const isLocal = (text: string) => /\bcurl\b[^|;]*\shttps?:\/\/(localhost|127\.0\.0\.1):/.test(text) && !/https:\/\/</.test(text);

/** Whether a simple command is a bare printf whose output goes straight into the next program. */
const pipedPrintf = (part: Part) => {
  const { assignments, program } = shape(part);
  return program?.text === "printf" && assignments.length === 0 && part.op === "|";
};

/** What is wrong with one command: a way of giving a secret that the shell would save, or that other programs could list. */
function problems(command: Pick<Command, "text">, names: Set<string> = README_NAMES): string[] {
  const { text } = command;
  const found: string[] = [];
  const parts = shellParts(text);
  const secret = new Set([...names, ...secretNames([text])]);

  // Rule 1: a secret variable reaches a program only in its environment or
  // from a piped printf, between its read -rs and its unset on the same line.
  type Mark = { name: string; at: number };
  const readsOf: Mark[] = [];
  const unsetsOf: Mark[] = [];
  const needs: (Mark & { what: string })[] = [];
  for (const part of parts) {
    const { assignments, program, args } = shape(part);
    for (const word of silentReads(part)) readsOf.push({ name: word.text, at: word.at });
    if (program?.text === "unset") for (const arg of args) unsetsOf.push({ name: arg.text, at: arg.at });
    if (program?.text === "export") for (const arg of args) if (secret.has(arg.text)) needs.push({ name: arg.text, at: arg.at, what: `export ${arg.text}` });
    for (const word of part.words) {
      for (const use of word.text.matchAll(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g)) {
        const name = use[1] ?? use[2];
        if (!secret.has(name)) continue;
        const inEnvironment = (assignments.includes(word) || (program?.text === "export" && args.includes(word))) && new RegExp(`^[A-Za-z_][A-Za-z0-9_]*="\\$${name}"$`).test(word.text);
        const onStandardInput = pipedPrintf(part) && args.includes(word) && word.text === `"$${name}"`;
        if (!inEnvironment && !onStandardInput) found.push(`$${name} reaches ${program ? program.text : "the line"} other than in its environment or from a piped printf: ${word.text}`);
        needs.push({ name, at: word.at, what: `$${name}` });
      }
    }
  }
  for (const read of readsOf) {
    if (!unsetsOf.some((unset) => unset.name === read.name && unset.at > read.at)) found.push(`${read.name} is read with read -rs but not unset later on the line`);
  }
  for (const need of needs) {
    if (!readsOf.some((read) => read.name === need.name && read.at < need.at)) found.push(`${need.what} has no read -rs ${need.name} before it on the line`);
    if (!unsetsOf.some((unset) => unset.name === need.name && unset.at > need.at)) found.push(`${need.what} has no unset ${need.name} after it on the line`);
  }

  // Either setting given a value: only a variable, read and unset on the line.
  for (const name of SECRETS) {
    for (const match of text.matchAll(new RegExp(`(?<![A-Za-z0-9_])${name}=("[^"]*"|'[^']*'|<[^>]*>|[^\\s;|&]*)`, "g"))) {
      const value = match[1];
      if (name === "SUPABASE_SECRET_KEY" && value === LOCAL_KEY) continue;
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
    if (match[0] === LOCAL_KEY || isLocal(text)) continue;
    if (/secret|service[ _-]?role|cron/i.test(match[1])) found.push(`a placeholder for a secret is typed into the line: ${match[0]}`);
  }
  if (/sb_secret_/.test(text)) found.push("a secret key is typed into the line");

  // An authorization header holds no placeholder or command output, and the
  // cron secret reaches its routes only from a piped printf.
  if (!isLocal(text)) {
    for (const match of text.matchAll(/authorization:\s*Bearer\s+([^"']*)/gi)) {
      const value = match[1].trim();
      if (value.startsWith(SESSION_TOKEN)) continue;
      if (/[<]|\$\(/.test(value)) found.push(`an authorization header holds ${value.includes("$(") ? "a $(…)" : "a placeholder"}: ${value}`);
    }
    if (/\/api\/(worker|backup)\/run\b/.test(text) && /Bearer/i.test(text) && !/Bearer wrong\b/.test(text)) {
      const piped = /(^|;\s*)read -rs ([A-Za-z_][A-Za-z0-9_]*);\s*printf 'authorization: Bearer %(\.16)?s\\n' "\$\2" \| curl [^|;]*-H @- [^;]*;\s*unset \2$/.exec(text);
      if (!piped) found.push("the cron secret reaches the route other than as read -rs, then printf … | curl … -H @-, then unset");
    }
  }

  // Rule 5: the worker route's check sends the first 16 characters, never more.
  if (/-w '%\{http_code\}/.test(text) && /https:\/\/<app>\/api\/worker\/run/.test(text) && /-H @-/.test(text) && !/printf 'authorization: Bearer %\.16s\\n'/.test(text)) {
    found.push("the worker route's check sends more than the first 16 characters of the cron secret");
  }

  // Rule 7: a program reads its standard input once, so the piped secret is all it reads there.
  for (const part of parts) {
    const words = part.words.map((word) => word.text);
    const atStdin = words.filter((word) => /^(["']?)@-\1$/.test(word) || /^-[A-Za-z]@-$/.test(word) || /^--[a-z-]+=@-$/.test(word));
    const uploads = words.filter((word, index) => word === "-T-" || ((word === "-T" || word === "--upload-file") && words[index + 1] === "-"));
    if (atStdin.length + uploads.length > 1) found.push(`${shape(part).program?.text ?? "a command"} reads its standard input more than once`);
  }
  return found;
}

const ALL = commands(README);
const README_NAMES = secretNames(ALL.map((command) => command.text));

/** Why a command is left as it is, or null: the local stack's own key, the drill's local route, prose, or a step USE-306 changes. */
function exemption(command: Command): string | null {
  if (command.inline && PROSE.includes(command.text)) return "prose";
  if (!command.inline && USE_306.slice(0, 3).includes(command.text)) return "USE-306";
  if (command.inline && command.text === USE_306[3]) return "USE-306";
  if (command.text.includes(LOCAL_KEY)) return "local key";
  if (isLocal(command.text)) return "local route";
  return null;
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
    expect([...README_NAMES].sort()).toEqual(["BACKUP_B2_KEY", "BACKUP_B2_KEY_ID", "C", "K", "S", "SUPABASE_SECRET_KEY", "TARGET_DB", "TOKEN"]);
  });

  it("each read the secret with read -rs, give it in the environment or from a piped printf, and unset it on the same line", () => {
    const wrong = ALL.filter((command) => exemption(command) === null).flatMap((command) => problems(command).map((problem) => `README line ${command.line}: ${problem}`));
    expect(wrong).toEqual([]);
  });

  it("leave as they are only the local stack's own key, the drill's local route, three lines of prose and USE-306's steps", () => {
    const exempt = ALL.filter((command) => exemption(command) !== null);
    expect(exempt.map((command) => [exemption(command), command.text])).toEqual([
      ["prose", PROSE[0]],
      ["prose", PROSE[1]],
      ["USE-306", USE_306[0]],
      ["USE-306", USE_306[1]],
      ["USE-306", USE_306[2]],
      ["USE-306", USE_306[3]],
      ["local route", expect.stringContaining("http://localhost:3000/api/backup/run")],
      ["local key", expect.stringContaining(`SUPABASE_SECRET_KEY=${LOCAL_KEY} pnpm backup:restore`)],
      ["prose", PROSE[2]],
    ]);
    // The prose and USE-306's restore block would each fail without the
    // exemption. The psql step's address names no secret, so no rule finds it:
    // it is held word for word until USE-306 changes it.
    const needed = exempt.filter((command) => ["prose", "USE-306"].includes(exemption(command) ?? "") && command.text !== USE_306[3]);
    expect(needed).toHaveLength(6);
    expect(needed.filter((command) => problems(command).length === 0)).toEqual([]);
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
    ["the key in a URL", 'read -rs K; curl -s "https://<project ref>.supabase.co/rest/v1/?apikey=$K"; unset K'],
  ];

  it.each(forms)("finds %s", (_name, text) => {
    expect(problems({ text })).not.toEqual([]);
  });

  it.each([
    ['read -rs K; NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co SUPABASE_SECRET_KEY="$K" pnpm owner:create you@example.com; unset K'],
    ['read -rs K; read -rs C; SUPABASE_SECRET_KEY="$K" CRON_SECRET="$C" pnpm check:live --local; unset K C'],
    ["read -rs C; printf 'authorization: Bearer %.16s\\n' \"$C\" | curl -s -o /dev/null -w '%{http_code}\\n' -X POST -H @- https://<app>/api/worker/run; unset C"],
    ["curl -s -o /dev/null -w '%{http_code}\\n' -X POST -H 'authorization: Bearer wrong' https://<app>/api/worker/run"],
    ['curl -s -X POST -H "authorization: Bearer <the CRON_SECRET>" http://localhost:3000/api/backup/run'],
    [`SUPABASE_SECRET_KEY=${LOCAL_KEY} pnpm backup:restore --from-dir <the folder>`],
    ['curl -s "https://<project ref>.supabase.co/storage/v1/object/list/items" -H "apikey: <publishable key>" -H "authorization: Bearer <access token>"'],
    ["openssl rand -hex 32 | tr -d '\\n' | vercel env add CRON_SECRET production --sensitive"],
    ["read -rs S; printf 'secret=%s' \"$S\" | curl -s https://challenges.cloudflare.com/turnstile/v0/siteverify -d @- -d response=XXXX.DUMMY.TOKEN.XXXX; unset S"],
    ["read -rs K; while read -r f p; do printf 'apikey: %s\\n' \"$K\" | curl -s -X POST \"https://<new project ref>.supabase.co/storage/v1/object/items/$p\" -H @- -H \"content-type: application/octet-stream\" --data-binary @\"$f\"; echo; done < uploads.txt; unset K"],
    ["read -rs K; printf 'apikey: %s\\n' \"$K\" | curl -s -X POST \"https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH\" -H @- -H \"content-type: application/json\" -d '{\"expiresIn\": 60}'; unset K"],
    ['read -rs TOKEN; printf %s "$TOKEN" | pnpm hosted:auth <project ref>; unset TOKEN'],
    ["while read -r f p; do echo \"$f\"; done < uploads.txt"],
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
    const found = commands(["```sh", "SUPABASE_SECRET_KEY=x pnpm a \\", "  --b", "```", "Run `CRON_SECRET=y pnpm c` and `CRON_SECRET=z`.", "```text", "SUPABASE_SECRET_KEY=w", "```"].join("\n"));
    expect(found).toEqual([
      { line: 2, text: "SUPABASE_SECRET_KEY=x pnpm a  --b", inline: false },
      { line: 5, text: "CRON_SECRET=y pnpm c", inline: true },
      { line: 5, text: "CRON_SECRET=z", inline: true },
      { line: 7, text: "SUPABASE_SECRET_KEY=w", inline: false },
    ]);
  });
});
