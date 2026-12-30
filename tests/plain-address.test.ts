import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// USE-299 (threat 292): the owner puts addresses from request emails into the
// README's statements and commands. "Requests about an account" says which
// addresses may go in before its first statement, and each section a request
// sends the owner to points back to it wherever an address goes in.

const [readme, upgradeNotes] = ["README.md", "docs/UPGRADE_NOTES.md"].map((file) => readFileSync(path.join(process.cwd(), file), "utf8").split("\n"));
const FENCE = /^\s*(```|~~~)/;
const RULE = "**Paste only a plain address.** ";
const POINTER = '(a plain address only: see "Requests about an account")';
const PARAGRAPH =
  "**Paste only a plain address.** Before you put an address from an email, or any address someone gave you, into a statement in the SQL Editor or a command on your computer, check that it has only letters a to z, digits, dots, hyphens, underscores and plus signs before a single @, and only letters, digits, dots and hyphens after it. An address with anything else in it, such as an apostrophe or another quote mark, a space, a bracket or a semicolon, can change what the statement or command does. Don't paste it, and don't retype it without the odd character: tell the team that a request came from such an address, without the address. If a statement or a command answers with an error, stop there and tell the team, without the address.";

/** A section's lines, from its heading to the next heading at its level or above, headings in code blocks aside. */
function section(heading: string, file = readme): string[] {
  const start = file.indexOf(heading);
  if (start === -1) return [];
  const level = heading.indexOf(" ");
  const lines = [heading];
  let fenced = false;
  for (const line of file.slice(start + 1)) {
    if (FENCE.test(line)) fenced = !fenced;
    else if (!fenced && /^#{1,6} /.test(line) && line.indexOf(" ") <= level) break;
    lines.push(line);
  }
  return lines;
}

/** Each code block in `lines`: its text, and the text between it and the block before it (or the heading). */
function blocks(lines: string[]): { code: string; before: string }[] {
  const found: { code: string; before: string }[] = [];
  let open = -1;
  let since = 0;
  lines.forEach((line, index) => {
    if (!FENCE.test(line)) return;
    if (open === -1) {
      open = index;
      return;
    }
    found.push({ code: lines.slice(open + 1, index).join("\n"), before: lines.slice(since, open).join("\n") });
    since = index + 1;
    open = -1;
  });
  return found;
}

describe('the README\'s "Requests about an account"', () => {
  const lines = section("### Requests about an account");
  const rule = lines.findIndex((line) => line.startsWith(RULE));
  const firstStatement = lines.findIndex((line) => FENCE.test(line));

  it("is found, with statements in it", () => {
    expect(lines.length).toBeGreaterThan(20);
    expect(firstStatement).toBeGreaterThan(0);
  });

  it("states the plain-address rule once, before its first statement", () => {
    expect(lines.filter((line) => line.startsWith(RULE))).toHaveLength(1);
    expect(rule).toBeGreaterThan(0);
    expect(rule).toBeLessThan(firstStatement);
  });

  // Every word of the rule, so none can go unnoticed (USE-301, line 5's note).
  it("states the rule in exactly its words", () => {
    expect(lines[rule]).toBe(PARAGRAPH);
  });

  it("says what a plain address has, and what to do with any other address or an error", () => {
    const text = lines[rule] ?? "";
    expect(text).toContain(
      "only letters a to z, digits, dots, hyphens, underscores and plus signs before a single @, and only letters, digits, dots and hyphens after it.",
    );
    expect(text).toContain("Don't paste it, and don't retype it without the odd character: tell the team that a request came from such an address, without the address.");
    expect(text).toContain("If a statement or a command answers with an error, stop there and tell the team, without the address.");
  });
});

describe.each(["### If you lose your authenticator app", "### Making an account for someone else", "### Stopping an account", "### Deleting an account"])(
  "the README's %s",
  (heading) => {
    it("points to the rule before each statement or command that takes an address", () => {
      const taking = blocks(section(heading)).filter(({ code }) => /@example\.com\b/.test(code));
      expect(taking.length).toBeGreaterThan(0);
      expect(taking.filter(({ before }) => !before.includes(POINTER)).map(({ code }) => code)).toEqual([]);
    });
  },
);

describe('the command in "Making an account for someone else"', () => {
  it("writes the address in quotes, straight after the command", () => {
    const commands = blocks(section("### Making an account for someone else"))
      .flatMap(({ code }) => code.split("\n"))
      .filter((line) => line.includes("pnpm owner:create"));
    expect(commands).toHaveLength(1);
    // USE-302: the secret key's variable is unset straight after the address.
    expect(commands[0]).toMatch(/ pnpm owner:create '[a-z0-9._+-]+@example\.com'; unset K$/);
  });
});

// The lookups an address goes into. Step 2 of the check uses USE-301's check,
// so an address that isn't plain finds no row (USE-299, B; USE-301, line 5's
// note). Since USE-300, the owner having done both upgrades, it is the only
// lookup there, and step 1 of "If you lose your authenticator app" looks
// nothing up itself: it gives the address to private.remove_authenticator.
describe("the README's lookups of an account by its address", () => {
  const check = blocks(section("### Requests about an account")).map(({ code }) => code.trim());
  const where = (code: string) => code.match(/\bwhere (.+);$/)?.[1];

  it("look the account up in step 2 of the check through private.plain_address alone", () => {
    const lookups = check.filter((code) => code.startsWith("select u.id, exists (select 1 from auth.mfa_factors f"));
    expect(lookups.map(where)).toEqual(["lower(u.email) = private.plain_address('someone@example.com')"]);
    const text = section("### Requests about an account").join("\n");
    expect(text).toContain("For an address that isn't plain, this lookup finds no row, unless the address changes the statement itself, which the rule above is there to prevent.");
    expect(text).not.toContain("Until USE-301's upgrade is done");
  });

  it("look nothing up in step 1 of \"If you lose your authenticator app\", which runs the function with the address", () => {
    const lost = section("### If you lose your authenticator app").join("\n");
    expect(blocks(section("### If you lose your authenticator app")).map(({ code }) => code.trim())).toEqual(["select private.remove_authenticator('you@example.com');"]);
    for (const gone of ["select id from auth.users", "Until USE-222's upgrade is done", "Until USE-301's upgrade is done", "user_id = '<id>'"]) expect(lost).not.toContain(gone);
  });

  // The check guards the value a statement passes on, not the statement the
  // address is written into, so no line may say a slip past the rule is safe
  // (QA on #260, finding 1; po111's words of 22:31 UTC).
  it("say, with USE-301's upgrade note, that only the rule keeps out an address that changes the statement itself", () => {
    const note = section("## USE-301: deleting, stopping or restarting an account refuses an address that isn't plain", upgradeNotes).join("\n");
    expect(note).toContain(
      'The three functions refuse an address that isn\'t plain, and change nothing, and the lookup in step 2 of "Requests about an account" finds no row for one, so it gets email 1. None of them can stop an address that changes the statement itself: the rule in that section is still what keeps such an address out.',
    );
    const text = [...readme, ...upgradeNotes].join("\n");
    for (const claim of ["finds no row here", "slips past the rule", "can't reach an account"]) expect(text).not.toContain(claim);
  });
});

// USE-300 (line 6): the function is the one way to remove a lost authenticator
// app, so step 1's statement and each answer it lists are pinned, against the
// answers the function gives, and so is the request's statement that runs it
// (QA on #266, finding 1).
describe('step 1 of the README\'s "If you lose your authenticator app"', () => {
  const lost = section("### If you lose your authenticator app");
  const start = lost.findIndex((line) => line.startsWith("1. "));
  const end = lost.findIndex((line, index) => index > start && line.startsWith("2. "));
  const step1 = lost.slice(start, end);
  const ANSWERS = [
    "   It removes the account's authenticator app and ends every session the account has, on every device, in one go, and answers `removed`. No other account changes. It changes nothing when it answers:",
    "   - `not_found`: no account has that address;",
    "   - `ambiguous`: more than one account has it. Stop, and tell the team;",
    "   - `no_authenticator`: the account has no authenticator app, so a code from its email is already enough. A setup that was started and never finished doesn't count, and stays;",
    "   - `not_plain`: the address isn't plain. Stop, and tell the team, without the address.",
  ];

  it("is found, before step 2", () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
  });

  it("runs private.remove_authenticator with the account's address, its one statement", () => {
    expect(blocks(step1).map(({ code }) => code.trim())).toEqual(["select private.remove_authenticator('you@example.com');"]);
  });

  it("lists every answer the function gives, each with what it means", () => {
    for (const line of ANSWERS) expect(step1).toContain(line);
    const dir = path.join(process.cwd(), "supabase", "migrations");
    const [latest] = readdirSync(dir)
      .filter((name) => /^create (?:or replace )?function private\.remove_authenticator\(/m.test(readFileSync(path.join(dir, name), "utf8")))
      .sort()
      .reverse();
    const given = new Set(readFileSync(path.join(dir, latest), "utf8").match(/\breturn '[a-z_]+'/g)?.map((found) => found.slice("return '".length, -1)));
    const listed = new Set(ANSWERS.flatMap((line) => line.match(/`[a-z_]+`/g) ?? []).map((found) => found.slice(1, -1)));
    expect([...listed].sort()).toEqual([...given].sort());
    expect(listed.size).toBe(5);
  });
});

describe('the lost-app request in the README\'s "Requests about an account"', () => {
  it("runs private.remove_authenticator with the account's address", () => {
    expect(section("### Requests about an account")).toContain(
      "- **A lost authenticator app.** Run `select private.remove_authenticator('someone@example.com');` with the account's address (step 1 of \"If you lose your authenticator app\"). Then, by its answer:",
    );
  });
});
