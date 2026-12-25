import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// USE-302 (decision 233, threat 293): the shell saves each command line as it
// was typed, so a README step that gives the hosted secret key or the cron
// secret to a command on the owner's computer must never have the value typed
// into the line. Each such step reads it with `read -rs X`, gives it to the
// one command as "$X" and unsets X on the same line; the cron secret reaches
// curl's header only through standard input (`printf … | curl -H @-`). This
// reads every code block and every inline code span that runs curl or pnpm,
// and fails on any other form, and on a README without the clean-up of lines
// an earlier run left.

const README = readFileSync(path.join(process.cwd(), "README.md"), "utf8");

const SECRETS = ["SUPABASE_SECRET_KEY", "CRON_SECRET"];
// The local stack's own key, in the restore drill: not the hosted one.
const LOCAL_KEY = "<the stack's service role key>";
// A session's token, which lasts an hour and is neither secret (out of scope).
const SESSION_TOKEN = "<access token>";
const CLEANUP_HEADING = "**If an earlier run left a secret in your history.**";
const CLEANUP_LINE =
  "find ~/.zsh_history ~/.zsh_sessions ~/.bash_history ~/.bash_sessions -type f 2>/dev/null | while IFS= read -r f; do n=$(LC_ALL=C grep -a -c -E 'SUPABASE_SECRET_KEY|CRON_SECRET|[Aa]uthorization: *Bearer.*api.(worker|backup).run' \"$f\"); [ \"$n\" -gt 0 ] && LC_ALL=C sed -i '' -E '/SUPABASE_SECRET_KEY|CRON_SECRET|[Aa]uthorization: *Bearer.*api.(worker|backup).run/d' \"$f\" && echo \"$n lines removed from $f\"; done";
const DRILL_SECRET = "a made-up `CRON_SECRET`, never the live one";

type Command = { line: number; text: string; inline: boolean };

const FENCE = /^\s*(```|~~~)\s*([A-Za-z0-9-]*)\s*$/;
// Blocks of these kinds hold no shell commands.
const NOT_SHELL = new Set(["sql", "json", "js", "ts", "toml", "text", "html", "css", "yaml"]);

/**
 * The commands in a README: each logical line of a code block that isn't of
 * another language (a line ending in `\` joined to the next), and each inline
 * code span outside the blocks that runs curl or pnpm. Lines are 1-based.
 */
function commands(readme: string): Command[] {
  const found: Command[] = [];
  let kind: string | null = null;
  let pending: Command | null = null;
  readme.split("\n").forEach((raw, index) => {
    const fence = FENCE.exec(raw);
    if (fence) {
      if (kind === null) kind = fence[2].toLowerCase();
      else {
        if (pending) found.push(pending);
        pending = null;
        kind = null;
      }
      return;
    }
    if (kind !== null) {
      if (NOT_SHELL.has(kind)) return;
      const text = raw.trim();
      pending = pending ? { ...pending, text: `${pending.text.slice(0, -1)} ${text}` } : { line: index + 1, text, inline: false };
      if (!text.endsWith("\\")) {
        found.push(pending);
        pending = null;
      }
      return;
    }
    for (const span of raw.matchAll(/`([^`]+)`/g)) {
      if (/\b(curl|pnpm)\b/.test(span[1])) found.push({ line: index + 1, text: span[1], inline: true });
    }
  });
  return found;
}

const isLocal = (text: string) => /\bcurl\b[^|;]*\shttps?:\/\/(localhost|127\.0\.0\.1):/.test(text) && !/https:\/\/</.test(text);

/** What is wrong with one command: a way of giving a secret that the shell would save with its value. */
function problems(command: Pick<Command, "text">): string[] {
  const { text } = command;
  const found: string[] = [];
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
      const before = text.slice(0, at);
      const after = text.slice(at + match[0].length);
      if (!new RegExp(`(^|[;&|]\\s*)read -rs ([A-Za-z_][A-Za-z0-9_]* )*${variable}\\s*;`).test(before)) found.push(`${name}="$${variable}" has no read -rs ${variable} before it on the line`);
      if (!new RegExp(`;\\s*unset ([A-Za-z_][A-Za-z0-9_]* )*${variable}\\b`).test(after)) found.push(`${name}="$${variable}" has no unset ${variable} after it on the line`);
    }
  }
  if (/<secret key>|<cron secret>/i.test(text)) found.push("a placeholder for the secret key or the cron secret is typed into the line");
  if (/\bcurl\b/.test(text) && !isLocal(text)) {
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
  return found;
}

describe("the README's steps that give a secret to a command", () => {
  const all = commands(README);
  const giving = all.filter((command) => SECRETS.some((name) => command.text.includes(`${name}=`)) || /authorization:\s*Bearer/i.test(command.text));

  it("are found: the code blocks and inline spans that give either secret, and the curl lines that send a header", () => {
    // Positive cases, so the test can't pass on a README it read nothing of.
    const owner = giving.filter((command) => command.text.includes("pnpm owner:create"));
    const checkLive = giving.filter((command) => command.text.includes("pnpm check:live"));
    const piped = giving.filter((command) => command.text.includes("-H @-"));
    expect(owner.map((command) => command.inline)).toEqual([false, false]);
    expect(checkLive.map((command) => command.text.includes("--local"))).toEqual([false, true]);
    expect(piped.map((command) => command.inline)).toEqual([false, true, true]);
    expect(piped.map((command) => /api\/(worker|backup)\/run/.exec(command.text)?.[0])).toEqual(["api/worker/run", "api/worker/run", "api/backup/run"]);
  });

  it("each read the secret with read -rs, give it as a variable and unset it, or send a header the shell saves without it", () => {
    const wrong = giving.flatMap((command) => problems(command).map((problem) => `README line ${command.line}: ${problem}`));
    expect(wrong).toEqual([]);
  });

  it("keep the local stack's own key and the drill's local route as they are, and nothing else", () => {
    const exempt = giving.filter((command) => command.text.includes(LOCAL_KEY) || isLocal(command.text));
    expect(exempt.map((command) => (command.text.includes(LOCAL_KEY) ? "local key" : "local route"))).toEqual(["local route", "local key"]);
  });

  it("type no placeholder for either secret anywhere in a command", () => {
    expect(all.filter((command) => /<secret key>|<cron secret>/i.test(command.text))).toEqual([]);
  });
});

describe("the README's words around those steps", () => {
  it("say once how to remove lines an earlier run left, with the clean-up line word for word", () => {
    expect(README.split(CLEANUP_HEADING)).toHaveLength(2);
    expect(README.split(CLEANUP_LINE)).toHaveLength(2);
    const fenced = commands(README).filter((command) => command.text === CLEANUP_LINE);
    expect(fenced).toEqual([expect.objectContaining({ inline: false })]);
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
  ])("lets through %s", (text) => {
    expect(problems({ text })).toEqual([]);
  });

  it("reads a command split over lines as one, and inline spans only when they run curl or pnpm", () => {
    const found = commands(["```sh", "SUPABASE_SECRET_KEY=x pnpm a \\", "  --b", "```", "Run `CRON_SECRET=y pnpm c` and `CRON_SECRET=z`.", "```sql", "select 'CRON_SECRET=w';", "```"].join("\n"));
    expect(found).toEqual([
      { line: 2, text: "SUPABASE_SECRET_KEY=x pnpm a  --b", inline: false },
      { line: 5, text: "CRON_SECRET=y pnpm c", inline: true },
    ]);
  });
});
