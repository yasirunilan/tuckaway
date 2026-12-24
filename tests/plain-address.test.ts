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
    expect(commands[0]).toMatch(/ pnpm owner:create '[a-z0-9._+-]+@example\.com'$/);
  });
});
