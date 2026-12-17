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
// push that worked. These hold the note to QA's fix. USE-136's migration goes
// the same way, and its note was found with the same faults, so it is held to
// the same rules, and so are both parts of USE-137's and USE-140's.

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

const NOTES = [
  {
    issue: "USE-104",
    heading: "### USE-104: new sign-ups can't use up the day's sign-in emails, so existing users always get their code",
    migration: "20261216180000_sign_in_emails.sql",
  },
  {
    issue: "USE-106",
    heading: "### USE-106: a new person can create an account with an email code, and sign-ups stay closed until you open them",
    migration: "20261216100000_sign_ups.sql",
  },
  {
    issue: "USE-140",
    heading: "### USE-140: saved images are stored encrypted, and still show, export and get described as today",
    migration: "20261216090000_sealed_images.sql",
  },
  {
    issue: "USE-137, part 2",
    heading: "### USE-137, part 2: links and notes are stored encrypted, whichever way they are saved",
    migration: "20261212090000_sealed_notes_and_links.sql",
  },
  {
    issue: "USE-137, part 1",
    heading: "### USE-137, part 1: descriptions, final links and corrections are stored encrypted, and search uses fingerprints",
    migration: "20261211120000_sealed_descriptions.sql",
  },
  { issue: "USE-157", heading: "### USE-157: the slowest known text's search words take a quarter of the time", migration: "20261211100000_search_words_stand_ins.sql" },
  {
    issue: "USE-136",
    heading: "### USE-136: every screen reads encrypted items, and shows \"This item can't be shown\" when one won't decrypt",
    migration: "20261211105000_sealed_content_columns.sql",
  },
];

describe.each(NOTES)("the README's upgrade note for $issue, the push before the merge", ({ heading, migration }) => {
  const note = section(heading);
  const text = note.join("\n");

  it("names only migrations this checkout holds, its own among them", () => {
    // A migration the note says goes first is on the hosted project when the
    // owner pushes, so the branch must hold it, or db push refuses.
    const migrations = new Set(readdirSync(path.join(root, "supabase", "migrations")));
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toContain(migration);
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

// Only USE-136's: its push from the branch is still the owner's to do.
// USE-157's is done, and its note now says how to push from main.
describe("the README's upgrade note for USE-136, the owner's push still to come", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-136")!;
  const text = section(heading).join("\n");

  it("has the push list exactly its own migration, with the ones before it applied already", () => {
    expect(text).toContain(`should list exactly one migration to apply, \`${migration}\``);
    expect(text).toContain("If it lists any other migration, answer no and tell the team.");
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])].sort();
    // db push refuses a migration that sorts before the last one applied.
    expect(named.at(-1)).toBe(migration);
    for (const before of named.slice(0, -1)) expect(text.slice(0, text.indexOf("were applied there on 11 Dec 2026"))).toContain(before);
    // Every migration between those and its own would be listed by the push
    // too, or refused, so there is none.
    const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
    expect(migrations.slice(migrations.indexOf(named[0]), migrations.indexOf(migration) + 1)).toEqual(named);
  });

  it("pushes from its own branch, only once that is up to date with main, and nothing from main until the merge", () => {
    expect(shellBlocks(section(heading)).flat()[0]).toContain("git switch --detach origin/use-136-sealed-reads &&");
    expect(text).toContain("Push only when the pull request says its branch is up to date with `main`.");
    expect(text).toContain("Until this pull request merges, push nothing from `main`.");
  });
});

// Part 1's push is done (12 Dec 2026); its migration's own stop is still named in its words.
describe("the README's upgrade note for USE-137, part 1", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-137, part 1")!;
  const text = section(heading).join("\n");

  it("names the migration's own stop in its own words", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(text).toContain("`item_content is not empty`");
    expect(sql).toContain("raise exception 'item_content is not empty: ");
  });
});

describe("the README's upgrade note for USE-137, part 2, the owner's push still to come", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-137, part 2")!;
  const text = section(heading).join("\n");

  it("has the push list exactly its own migration, the one the hosted project lacks", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration]);
    expect(text).toContain(`should list exactly one migration to apply, \`${migration}\``);
    expect(text).toContain("If it lists any other migration, answer no and tell the team.");
    // Part 1's is the last one applied there. Every migration after it up to
    // this one would be listed by the push too; a later issue's comes after.
    const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
    expect(migrations.slice(migrations.indexOf("20261211120000_sealed_descriptions.sql") + 1, migrations.indexOf(migration) + 1)).toEqual(named);
  });

  it("pushes from its own branch, only once that is up to date with main, and nothing from main until the merge", () => {
    expect(shellBlocks(section(heading)).flat()[0]).toContain("git switch --detach origin/use-137-sealed-notes-and-links &&");
    expect(text).toContain("Push only when the pull request says its branch is up to date with `main`,");
    expect(text).toContain("Until this pull request merges, push nothing from `main`.");
  });
});

describe("the README's upgrade note for USE-140, the owner's push still to come", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-140")!;
  const text = section(heading).join("\n");

  it("has the push list exactly its own migration, the one the hosted project lacks", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration]);
    expect(text).toContain(`should list exactly one migration to apply, \`${migration}\``);
    expect(text).toContain("If it lists any other migration, answer no and tell the team.");
    // USE-137, part 2's is the last one applied there.
    const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
    expect(migrations.slice(migrations.indexOf("20261212090000_sealed_notes_and_links.sql") + 1, migrations.indexOf(migration) + 1)).toEqual(named);
  });

  it("pushes from its own branch, only once that is up to date with main, and nothing from main until the merge", () => {
    expect(shellBlocks(section(heading)).flat()[0]).toContain("git switch --detach origin/use-140-sealed-images &&");
    expect(text).toContain("Push only when the pull request says its branch is up to date with `main`,");
    expect(text).toContain("Until this pull request merges, push nothing from `main`.");
  });

  it("names the migration's own stop in its own words", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(text).toContain("`the items bucket keeps earlier versions of files`");
    expect(sql).toContain("raise exception 'the items bucket keeps earlier versions of files; see USE-140'");
  });
});

// USE-104's push follows USE-105's and USE-108's, which are on the hosted
// project first, so it lists its own migration alone.
describe("the README's upgrade note for USE-104, the owner's push still to come", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-104")!;
  const text = section(heading).join("\n");

  it("has the push list exactly its own migration, with USE-105's and USE-108's applied first", () => {
    expect(text).toContain(`should list exactly one migration to apply, \`${migration}\``);
    expect(text).toContain("If it lists any other migration, answer no and tell the team.");
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])].sort();
    expect(named).toEqual(["20261216160000_delete_account.sql", "20261216170000_capacity.sql", migration]);
    // Every migration after USE-108's up to this one would be listed by the push too.
    const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
    expect(migrations.slice(migrations.indexOf("20261216170000_capacity.sql") + 1, migrations.indexOf(migration) + 1)).toEqual([migration]);
  });

  it("pushes from its own branch, only once that is up to date with main, and nothing from main until the merge", () => {
    expect(shellBlocks(section(heading)).flat()[0]).toContain("git switch --detach origin/use-104-sign-up-email-limits &&");
    expect(text).toContain("Push only when the pull request says its branch is up to date with `main`,");
    expect(text).toContain("Until this pull request merges, push nothing from `main`.");
  });
});
