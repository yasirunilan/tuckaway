import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// USE-157's migration goes to the hosted project from its pull request's
// branch before the merge (README, upgrade note "USE-157"). QA's first round
// found that push failing once USE-153's migration, merged to main meanwhile,
// was on the hosted project: the branch lacked it, so the Supabase CLI stopped
// with "Remote migration versions not found in local migrations directory"
// and suggested a repair that would mark that migration reverted there, and
// the command that put the owner's checkout back on main ran only after a
// push that worked. These hold the note to QA's fix.

const root = process.cwd();
const readme = readFileSync(path.join(root, "README.md"), "utf8").split("\n");
const fence = (line: string) => /^\s*```(\S*)\s*$/.exec(line);

/** A section's lines, from its heading to the next heading of its level or above, outside code blocks. */
function section(heading: string): string[] {
  const start = readme.indexOf(heading);
  if (start < 0) throw new Error(`The README has no heading ${heading}.`);
  const level = heading.indexOf(" ");
  const found: string[] = [];
  let fenced = false;
  for (const line of readme.slice(start + 1)) {
    if (!fenced && /^#+ /.test(line) && line.indexOf(" ") <= level) break;
    if (fence(line)) fenced = !fenced;
    found.push(line);
  }
  return found;
}

/** The lines of each shell block in `lines`, trimmed. */
function shellBlocks(lines: string[]): string[][] {
  const blocks: string[][] = [];
  let block: string[] | null = null;
  let fenced = false;
  for (const line of lines) {
    const marker = fence(line);
    if (marker && !fenced) {
      fenced = true;
      block = /^(sh|bash|shell|zsh)$/.test(marker[1]) ? [] : null;
      if (block) blocks.push(block);
    } else if (marker) {
      fenced = false;
      block = null;
    } else if (block) {
      block.push(line.trim());
    }
  }
  return blocks;
}

describe("the README's upgrade note for USE-157, the push before the merge", () => {
  const note = section("### USE-157: the slowest known text's search words take a quarter of the time");
  const text = note.join("\n");

  it("names only migrations this checkout holds, its own among them", () => {
    // A migration the note says goes first is on the hosted project when the
    // owner pushes, so the branch must hold it, or db push refuses.
    const migrations = new Set(readdirSync(path.join(root, "supabase", "migrations")));
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toContain("20261211100000_search_words_stand_ins.sql");
    expect(named.filter((file) => !migrations.has(file))).toEqual([]);
  });

  it("pushes once, runs nothing after the push on its line, and puts the checkout back on main on a line of its own", () => {
    const blocks = shellBlocks(note);
    const pushes = blocks.flatMap((block) => block.filter((line) => /\bsupabase db push\b/.test(line)));
    expect(pushes).toHaveLength(1);
    expect(pushes[0].split(/&&|\|\||;/).at(-1)?.trim()).toBe("pnpm exec supabase db push --remote");
    const block = blocks.find((lines) => lines.includes(pushes[0]))!;
    expect(block.slice(block.indexOf(pushes[0]) + 1).filter((line) => /^git switch main\b/.test(line))).toHaveLength(1);
  });

  it("tells the owner to run nothing the CLI suggests when the branch lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("Run none of the commands it suggests");
    expect(text).toContain("supabase migration repair");
  });
});
