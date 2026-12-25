import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// USE-299 (threat 292): the owner puts addresses from request emails into the
// README's statements and commands. "Requests about an account" says which
// addresses may go in before its first statement, and each section a request
// sends the owner to points back to it wherever an address goes in.

const readme = readFileSync(path.join(process.cwd(), "README.md"), "utf8").split("\n");
const FENCE = /^\s*(```|~~~)/;
const RULE = "**Paste only a plain address.** ";
const POINTER = '(a plain address only: see "Requests about an account")';
const PARAGRAPH =
  "**Paste only a plain address.** Before you put an address from an email, or any address someone gave you, into a statement in the SQL Editor or a command on your computer, check that it has only letters a to z, digits, dots, hyphens, underscores and plus signs before a single @, and only letters, digits, dots and hyphens after it. An address with anything else in it, such as an apostrophe or another quote mark, a space, a bracket or a semicolon, can change what the statement or command does. Don't paste it, and don't retype it without the odd character: tell the team that a request came from such an address, without the address. If a statement or a command answers with an error, stop there and tell the team, without the address.";

/** A section's lines, from its heading to the next heading at its level or above, headings in code blocks aside. */
function section(heading: string): string[] {
  const start = readme.indexOf(heading);
  if (start === -1) return [];
  const level = heading.indexOf(" ");
  const lines = [heading];
  let fenced = false;
  for (const line of readme.slice(start + 1)) {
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

// The lookups an address goes into. Step 2 of the check and step 1 of "If you
// lose your authenticator app" use USE-301's check, so an address that isn't
// plain finds no row, and each keeps today's lookup only until that upgrade is
// done (USE-299, B; USE-301, line 5's note). Since USE-222, step 1's lookups
// are in its statements by id, under the function that takes the address,
// until USE-222's upgrade is done too.
describe("the README's lookups of an account by its address", () => {
  const check = blocks(section("### Requests about an account")).map(({ code }) => code.trim());
  const where = (code: string) => code.match(/\bwhere (.+);$/)?.[1];

  it("look the account up in step 2 of the check through private.plain_address, before today's lookup, which waits only for the upgrade", () => {
    const lookups = check.filter((code) => code.startsWith("select u.id, exists (select 1 from auth.mfa_factors f"));
    expect(lookups.map(where)).toEqual(["lower(u.email) = private.plain_address('someone@example.com')", "lower(u.email) = lower('someone@example.com')"]);
    expect(lookups[0].replace("private.plain_address(", "lower(")).toBe(lookups[1]);
    expect(section("### Requests about an account").join("\n")).toContain(
      "For an address that isn't plain, this lookup finds no row, unless the address changes the statement itself, which the rule above is there to prevent. Until USE-301's upgrade is done (its note under \"Upgrade notes\"), the project has no `private.plain_address`, so use this lookup instead, with the same address:",
    );
  });

  it("find the account in step 1 of \"If you lose your authenticator app\", under the function, with the same two lookups as the check's step 2, in the same order", () => {
    const lost = blocks(section("### If you lose your authenticator app")).map(({ code }) => code.trim());
    expect(lost[0]).toBe("select private.remove_authenticator('you@example.com');");
    const step1 = lost.filter((code) => code.startsWith("select id from auth.users"));
    expect(step1).toEqual([
      "select id from auth.users where lower(email) = private.plain_address('you@example.com');",
      "select id from auth.users where lower(email) = lower('you@example.com');",
    ]);
    const lookups = check.filter((code) => code.startsWith("select u.id, exists (select 1 from auth.mfa_factors f"));
    expect(step1.map((code) => where(code)?.replaceAll("you@", "someone@"))).toEqual(lookups.map((code) => where(code)?.replaceAll("u.email", "email")));
    expect(section("### If you lose your authenticator app").join("\n")).toContain(
      "For an address that isn't plain, this lookup finds no row, unless the address changes the statement itself, which the rule in \"Requests about an account\" is there to prevent. Until USE-301's upgrade is done (its note under \"Upgrade notes\"), the project has no `private.plain_address`, so use this lookup instead, with the same address (a plain address only: see \"Requests about an account\"):",
    );
  });

  // The check guards the value a statement passes on, not the statement the
  // address is written into, so no line may say a slip past the rule is safe
  // (QA on #260, finding 1; po111's words of 22:31 UTC).
  it("say, with USE-301's upgrade note, that only the rule keeps out an address that changes the statement itself", () => {
    const note = section("### USE-301: deleting, stopping or restarting an account refuses an address that isn't plain").join("\n");
    expect(note).toContain(
      'The three functions refuse an address that isn\'t plain, and change nothing, and the first lookup in step 2 of "Requests about an account" finds no row for one, so it gets email 1. None of them can stop an address that changes the statement itself: the rule in that section is still what keeps such an address out.',
    );
    const text = readme.join("\n");
    for (const claim of ["finds no row here", "slips past the rule", "can't reach an account"]) expect(text).not.toContain(claim);
  });
});
