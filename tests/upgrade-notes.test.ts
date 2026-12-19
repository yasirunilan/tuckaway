import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// Some migrations go to the hosted project from their pull request's branch
// before the merge, first USE-157's (README, upgrade note "USE-157"). QA's
// first round found that push failing once USE-153's migration, merged to main
// meanwhile, was on the hosted project: the branch lacked it, so the Supabase
// CLI stopped with "Remote migration versions not found in local migrations
// directory" and suggested a repair that would mark that migration reverted
// there, and the command that put the owner's checkout back on main ran only
// after a push that worked. These hold every such note to QA's fix, USE-136's,
// both parts of USE-137's, USE-140's, USE-106's, USE-104's and USE-166's too. Once the
// owner has applied one and it is merged, its note says how to push from main
// instead, for someone running their own copy, and the same rules still hold.
// Every note here is applied and merged now, so each pushes from main.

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

const NOTES: { issue: string; heading: string; migration: string; applied: string; appliedWhat?: string; alsoListed?: string }[] = [
  {
    issue: "USE-166",
    heading: "### USE-166: one account can't use up everyone's free data transfer in a billing month",
    migration: "20261217110000_data_budget.sql",
    applied: "18 Dec 2026",
    // USE-99's needs nothing first, so a push from main may take it too.
    alsoListed: "USE-99's `20261218100000_sign_in_emails_sweep.sql`",
  },
  {
    issue: "USE-104",
    heading: "### USE-104: new sign-ups can't use up the day's sign-in emails, so existing users always get their code",
    migration: "20261216180000_sign_in_emails.sql",
    applied: "17 Dec 2026",
  },
  {
    issue: "USE-106",
    heading: "### USE-106: a new person can create an account with an email code, and sign-ups stay closed until you open them",
    migration: "20261216100000_sign_ups.sql",
    applied: "16 Dec 2026",
  },
  {
    issue: "USE-140",
    heading: "### USE-140: saved images are stored encrypted, and still show, export and get described as today",
    migration: "20261216090000_sealed_images.sql",
    applied: "16 Dec 2026",
  },
  {
    issue: "USE-137, part 2",
    heading: "### USE-137, part 2: links and notes are stored encrypted, whichever way they are saved",
    migration: "20261212090000_sealed_notes_and_links.sql",
    applied: "12 Dec 2026",
  },
  {
    issue: "USE-137, part 1",
    heading: "### USE-137, part 1: descriptions, final links and corrections are stored encrypted, and search uses fingerprints",
    migration: "20261211120000_sealed_descriptions.sql",
    applied: "12 Dec 2026",
    // Part 1's push applied USE-138's migration with its own.
    appliedWhat: "`20261211110000_search_fingerprints.sql` (USE-138) and `20261211120000_sealed_descriptions.sql`",
  },
  {
    issue: "USE-157",
    heading: "### USE-157: the slowest known text's search words take a quarter of the time",
    migration: "20261211100000_search_words_stand_ins.sql",
    applied: "11 Dec 2026",
  },
  {
    issue: "USE-136",
    heading: "### USE-136: every screen reads encrypted items, and shows \"This item can't be shown\" when one won't decrypt",
    migration: "20261211105000_sealed_content_columns.sql",
    applied: "11 Dec 2026",
  },
];

describe.each(NOTES)("the README's upgrade note for $issue, the owner's push", ({ heading, migration }) => {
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

// Every push here is done, each on its own date, and each note now says how
// to push from main, for someone running their own copy.
describe.each(NOTES)("the README's upgrade note for $issue, applied and merged", ({ heading, migration, applied, appliedWhat, alsoListed }) => {
  const text = section(heading).join("\n");

  it("says the owner applied it, and pushes from main, never from the deleted branch", () => {
    expect(text).toContain(`**The owner applied ${appliedWhat ?? `\`${migration}\``} to the hosted project on ${applied}, so nothing is left to do there.**`);
    expect(shellBlocks(section(heading)).flat()[0]).toContain("git switch --detach origin/main &&");
    expect(text).not.toMatch(/origin\/use-\d+/);
    expect(text).not.toContain("Until this pull request merges");
    expect(text).not.toContain("Push only when the pull request says");
  });

  it("lists the migrations the project lacks, its own among them, and sends any other to its own note first", () => {
    const other = alsoListed ? `any other than ${alsoListed}` : "any other";
    expect(text).toContain(`lists the migrations your project lacks, \`${migration}\` among them. If it lists ${other}, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes.`);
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

// Part 2's push is done (12 Dec 2026); the note still names its own migration alone.
describe("the README's upgrade note for USE-137, part 2", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-137, part 2")!;
  const text = section(heading).join("\n");

  it("names only its own migration, the next after part 1's", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration]);
    // Part 1's is the one before it; a later issue's comes after.
    const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
    expect(migrations.slice(migrations.indexOf("20261211120000_sealed_descriptions.sql") + 1, migrations.indexOf(migration) + 1)).toEqual(named);
  });
});

// USE-140's push is done (16 Dec 2026); its migration's own stop is still named in its words.
describe("the README's upgrade note for USE-140", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-140")!;
  const text = section(heading).join("\n");

  it("names only its own migration, the next after USE-137, part 2's", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration]);
    const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
    expect(migrations.slice(migrations.indexOf("20261212090000_sealed_notes_and_links.sql") + 1, migrations.indexOf(migration) + 1)).toEqual(named);
  });

  it("names the migration's own stop in its own words", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(text).toContain("`the items bucket keeps earlier versions of files`");
    expect(sql).toContain("raise exception 'the items bucket keeps earlier versions of files; see USE-140'");
  });
});

// USE-104's push is done (17 Dec 2026). Its migration goes after USE-105's and
// USE-108's, and the note still names them.
describe("the README's upgrade note for USE-104", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-104")!;
  const text = section(heading).join("\n");

  it("names its own migration with USE-105's and USE-108's, which go first", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])].sort();
    expect(named).toEqual(["20261216160000_delete_account.sql", "20261216170000_capacity.sql", migration]);
    // Nothing lies between USE-108's and this one.
    const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
    expect(migrations.slice(migrations.indexOf("20261216170000_capacity.sql") + 1, migrations.indexOf(migration) + 1)).toEqual([migration]);
  });
});

// USE-166's push is done (18 Dec 2026). Its migration goes after USE-133's,
// and USE-99's comes after it; the note names both.
describe("the README's upgrade note for USE-166", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-166")!;
  const text = section(heading).join("\n");

  it("names its own migration with USE-133's, which goes first, and USE-99's, which comes next", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])].sort();
    expect(named).toEqual(["20261217100000_image_reads_through_the_app.sql", migration, "20261218100000_sign_in_emails_sweep.sql"]);
    const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
    expect(migrations.slice(migrations.indexOf("20261217100000_image_reads_through_the_app.sql") + 1, migrations.indexOf("20261218100000_sign_in_emails_sweep.sql") + 1)).toEqual([
      migration,
      "20261218100000_sign_in_emails_sweep.sql",
    ]);
  });

  it("says to push before deploying, because the new app needs the migration", () => {
    expect(text).toContain("**push it before you deploy this version.**");
  });
});

// USE-99's migration changes nothing the app calls, so it is merged first and
// pushed from main, as USE-133's is: never from a branch.
describe("the README's upgrade note for USE-99", () => {
  const heading = "### USE-99: sign-in email records go 40 days after the email, on every scheduled run";
  const note = section(heading);
  const text = note.join("\n");

  it("names only its own migration, which this checkout holds", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual(["20261218100000_sign_in_emails_sweep.sql"]);
    expect(readdirSync(path.join(root, "supabase", "migrations"))).toContain(named[0]);
  });

  it("merges first, then pushes once from an up-to-date main, never from a branch", () => {
    expect(text).toContain("**Merge first, then push from `main`.**");
    const lines = shellBlocks(note).flat();
    expect(lines).toEqual(["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]);
    expect(text).not.toMatch(/origin\/use-\d+/);
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("run none of the commands it suggests");
    expect(text).toContain("supabase migration repair");
  });

  it("checks for the marker the migration puts in check_capacity", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", "20261218100000_sign_in_emails_sweep.sql"), "utf8");
    const body = sql.slice(sql.indexOf("as $$"), sql.lastIndexOf("$$;"));
    expect(body).toContain("USE-99");
    expect(text).toContain("prosrc like '%USE-99%'");
  });

  // A failing removal is swallowed by the capacity check, so the count of old
  // rows is the only sign of it, and it stays a standing health check.
  it("points to health check 34, which counts the records older than 40 days", () => {
    const query = "select count(*) from private.sign_in_emails where sent_at < now() - interval '40 days';";
    expect(text).toContain("health check 34");
    const checks = readme.slice(readme.indexOf("### After deploying: health checks"), readme.indexOf("## Upgrade notes"));
    const start = checks.findIndex((line) => line.startsWith("34. **"));
    expect(start).toBeGreaterThan(0);
    expect(checks.slice(start, start + 4).map((line) => line.trim())).toContain(query);
  });
});

// USE-115's push is still the owner's to do, from its branch before the merge,
// as USE-166's was: the rules every such note keeps, and the branch's own.
describe("the README's upgrade note for USE-115, the push before the merge", () => {
  const heading = "### USE-115: the home list shows small copies of pictures";
  const migration = "20261219120000_small_images.sql";
  const note = section(heading);
  const text = note.join("\n");

  it("names only its own migration, which this checkout holds, and has the push list it alone", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration]);
    expect(readdirSync(path.join(root, "supabase", "migrations"))).toContain(migration);
    expect(text).toContain(`should list exactly one migration to apply, \`${migration}\``);
    expect(text).toContain("If it lists any other migration, answer no and tell the team.");
  });

  it("pushes once, runs nothing after the push on its line, and puts the checkout back on main on a line of its own", () => {
    const blocks = shellBlocks(note);
    const pushes = blocks.flatMap((block) => block.filter((line) => /\bsupabase db push\b/.test(line)));
    expect(pushes).toHaveLength(1);
    expect(pushes[0].split(/&&|\|\||;/).at(-1)?.trim()).toBe("pnpm exec supabase db push --remote");
    const block = blocks.find((lines) => lines.includes(pushes[0]))!;
    expect(block.slice(block.indexOf(pushes[0]) + 1).filter((line) => /^git switch main\b/.test(line))).toHaveLength(1);
  });

  it("pushes from its own branch, only once that is up to date with main, and nothing from main until the merge", () => {
    expect(shellBlocks(note).flat()[0]).toContain("git switch --detach origin/use-115-small-images &&");
    expect(text).toContain("Push only when the pull request says its branch is up to date with `main`,");
    expect(text).toContain("Until this pull request merges, push nothing from `main`.");
  });

  it("tells the owner to run nothing the CLI suggests when the branch lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("Run none of the commands it suggests");
    expect(text).toContain("supabase migration repair");
  });

  it("says to push before deploying, because the new app needs the migration", () => {
    expect(text).toContain("**push it before you deploy this version.**");
    expect(text).toContain("never merge first");
  });

  it("checks the four new functions by name", () => {
    expect(text).toContain("('attach_small_image', 'capacity_served', 'count_small_image_sent', 'image_sent_room')");
    expect(text).toContain("gives the four names.");
  });

  it("says what rolling the app back does to deleting a picture with a small copy (QA on PR #161)", () => {
    expect(text).toContain("**If you roll the app back**");
    expect(text).toContain("Deploy this version again and delete it once more.");
  });

  it("points to health check 43, which counts the small copies and any missing", () => {
    expect(text).toContain("health check 43");
    const checks = readme.slice(readme.indexOf("### After deploying: health checks"), readme.indexOf("## Upgrade notes"));
    expect(checks.some((line) => line.startsWith("43. **Small copies of pictures are in place**"))).toBe(true);
  });
});

// USE-168's migration changes nothing the app calls either, so it is merged
// first and pushed from main, as USE-99's is: never from a branch.
describe("the README's upgrade note for USE-168", () => {
  const heading = "### USE-168: deleting an account no longer meets a picture request or a token capture in a deadlock";
  const migration = "20261219100000_delete_account_counts_first.sql";
  const note = section(heading);
  const text = note.join("\n");

  it("names only its own migration, which this checkout holds", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration]);
    expect(readdirSync(path.join(root, "supabase", "migrations"))).toContain(migration);
  });

  it("merges first, then pushes once from an up-to-date main, never from a branch", () => {
    expect(text).toContain("**Merge first, then push from `main`.**");
    const lines = shellBlocks(note).flat();
    expect(lines).toEqual(["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]);
    expect(text).not.toMatch(/origin\/use-\d+/);
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("run none of the commands it suggests");
    expect(text).toContain("supabase migration repair");
  });

  it("checks for the marker the migration puts in delete_account_now", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    const body = sql.slice(sql.indexOf("as $$"), sql.lastIndexOf("$$;"));
    expect(body).toContain("USE-168");
    expect(text).toContain("prosrc like '%USE-168%'");
  });
});

describe("the README's upgrade notes, for an older copy", () => {
  it("open with how to catch up: oldest first, reading each note before pushing", () => {
    const intro = section("## Upgrade notes").join("\n").split("\n### ")[0];
    expect(intro).toContain("**Catching up an older copy.**");
    expect(intro).toContain("apply the notes oldest first");
    expect(intro).toContain("read each note before you push");
  });
});
