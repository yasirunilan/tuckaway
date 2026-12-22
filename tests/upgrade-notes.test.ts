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

/** The lines of each block in `lines` whose language matches, trimmed. */
function fencedBlocks(lines: string[], language: RegExp): string[][] {
  const blocks: string[][] = [];
  let block: string[] | null = null;
  let fenced = false;
  for (const line of lines) {
    const marker = fence(line);
    if (marker && !fenced) {
      fenced = true;
      block = language.test(marker[1]) ? [] : null;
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

/** The lines of each shell block in `lines`, trimmed. */
const shellBlocks = (lines: string[]) => fencedBlocks(lines, /^(sh|bash|shell|zsh)$/);

/** The lines of each SQL block in `lines`, trimmed. */
const sqlBlocks = (lines: string[]) => fencedBlocks(lines, /^sql$/);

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

// USE-203's migration changes nothing the app calls either, so it is merged
// first and pushed from main, as USE-99's is: never from a branch. USE-237's
// sorts just after it, and neither needs the other first: until both notes
// are done, a push from main lists the two together, and both notes say that
// both can go, as USE-168's and USE-174's do.
const SIGN_IN_EMAILS_BOUNDED = "20261221200000_sign_in_emails_bounded.sql";
const FORGETS_LAST = "20261222140000_delete_account_forgets_last.sql";

describe("the README's upgrade note for USE-203", () => {
  const heading = "### USE-203: old sign-in email records go at most 1,000 a run and 100 with each email, whatever plan the database picks";
  const migration = SIGN_IN_EMAILS_BOUNDED;
  const note = section(heading);
  const text = note.join("\n");

  it("names its own migration, and USE-237's, the next, which this checkout holds too", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, FORGETS_LAST]);
    expect(nextToEachOther(migration, FORGETS_LAST)).toEqual([migration, FORGETS_LAST]);
  });

  it("says USE-237's migration may be listed after its own, that both can go in one push, and to answer no to any other", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with USE-237's \`${FORGETS_LAST}\` after it if USE-237's note above isn't done yet. Both can go in this one push. Then answer yes, and if USE-237's was in the list, do step 3 of its note too.`,
    );
    expect(text).not.toContain("should list exactly one migration");
    expect(text).toContain("If it lists any other migration, answer no and tell the team.");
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
    expect(text).toContain("never add `--include-all`");
  });

  it("checks for the marker the migration puts in both functions it replaces", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    const bodies = sql.split("as $$").slice(1).map((rest) => rest.slice(0, rest.indexOf("$$;")));
    expect(bodies).toHaveLength(2);
    for (const body of bodies) expect(body).toContain("USE-203");
    expect(sql).toContain("create or replace function public.check_capacity(");
    expect(sql).toContain("create or replace function private.count_sign_in_email()");
    expect(text).toContain("prosrc like '%USE-203%'");
    expect(text).toContain("gives `2`.");
  });
});

// USE-168's and USE-174's migrations sort next to each other, and neither
// needs the other first. Until both notes are done, a push from main lists
// the two together, and whichever note the owner reads first, the oldest
// as the section asks or the newest, must say that both can go. USE-174's
// and USE-189's are the same: USE-189's merged while USE-174's push could
// still be waiting.
const COUNTS_FIRST = "20261219100000_delete_account_counts_first.sql";
const PLAY_TEST_NOTICE = "20261219110000_play_test_notice.sql";
const IMPORT_CAP = "20261219130000_import_cap.sql";

/** This checkout's migrations from `first` to `second`, in a push's order: only those two when nothing sorts between them. */
function nextToEachOther(first: string, second: string): string[] {
  const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
  return migrations.includes(first) ? migrations.slice(migrations.indexOf(first), migrations.indexOf(second) + 1) : [];
}

// USE-168's migration changes nothing the app calls either, so it is merged
// first and pushed from main, as USE-99's is: never from a branch.
describe("the README's upgrade note for USE-168", () => {
  const heading = "### USE-168: deleting an account no longer meets a picture request in a deadlock";
  const migration = COUNTS_FIRST;
  const note = section(heading);
  const text = note.join("\n");

  it("names its own migration, and USE-174's, the next, which this checkout holds too", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, PLAY_TEST_NOTICE]);
    expect(nextToEachOther(migration, PLAY_TEST_NOTICE)).toEqual([migration, PLAY_TEST_NOTICE]);
  });

  it("says USE-174's migration may be listed after its own, that both can go in one push, and sends the owner to USE-174's check", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with USE-174's \`${PLAY_TEST_NOTICE}\` after it if USE-174's note above isn't done yet. Both can go in this one push. Then answer yes, and if USE-174's was in the list, do step 3 of its note too.`,
    );
    expect(text).not.toContain("should list exactly one migration");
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

// USE-174's migration adds a column the app before it never names, so it
// is merged first and pushed from main as well, never from a branch.
describe("the README's upgrade note for USE-174", () => {
  const heading = "### USE-174: Android users can be invited to the Play closed test, once you set its links";
  const migration = PLAY_TEST_NOTICE;
  const note = section(heading);
  const text = note.join("\n");

  it("names its own migration, USE-168's, the one before, and USE-189's, the next, which this checkout holds too", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, COUNTS_FIRST, IMPORT_CAP]);
    expect(nextToEachOther(COUNTS_FIRST, migration)).toEqual([COUNTS_FIRST, migration]);
    expect(nextToEachOther(migration, IMPORT_CAP)).toEqual([migration, IMPORT_CAP]);
  });

  it("says USE-168's migration may be listed before its own, that both can go in one push, and sends the owner to USE-168's check", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with USE-168's \`${COUNTS_FIRST}\` before it if USE-168's note below isn't done yet. Both can go in this one push. Then answer yes, and if USE-168's was in the list, do step 3 of its note too.`,
    );
    expect(text).not.toContain("should list exactly one migration");
  });

  it("says USE-189's migration may be listed after its own, in the same push, and sends the owner to USE-189's check", () => {
    expect(text).toContain(
      `If USE-189's note above isn't done yet, its \`${IMPORT_CAP}\` is listed after this one: it can go in the same push too, and then do step 3 of USE-189's note as well.`,
    );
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

  it("checks the three grants the migration gives on its one column", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql).toMatch(/grant select \(play_test_notice_closed\), insert \(play_test_notice_closed\), update \(play_test_notice_closed\)\s+on public\.user_settings to authenticated;/);
    expect(text).toContain("column_name = 'play_test_notice_closed' and grantee = 'authenticated'");
    expect(text).toContain("gives `INSERT`, `SELECT` and `UPDATE`");
  });
});

// USE-189's migration changes what an import may save, and the app before it
// would answer the new refusal as a server error, so it is merged first and
// pushed from main, never from a branch.
describe("the README's upgrade note for USE-189", () => {
  const heading = "### USE-189: an import leaves the day's last 10 new items for other saves";
  const migration = IMPORT_CAP;
  const note = section(heading);
  const text = note.join("\n");

  it("names its own migration, and USE-174's, the one before, which this checkout holds too", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, PLAY_TEST_NOTICE]);
    expect(nextToEachOther(PLAY_TEST_NOTICE, migration)).toEqual([PLAY_TEST_NOTICE, migration]);
  });

  it("says USE-174's migration may be listed before its own, that both can go in one push, and sends the owner to USE-174's check", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with USE-174's \`${PLAY_TEST_NOTICE}\` before it if USE-174's note below isn't done yet. Both can go in this one push. Then answer yes, and if USE-174's was in the list, do step 3 of its note too.`,
    );
    expect(text).not.toContain("should list exactly one migration");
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

  it("checks it took with health check 46, whose queries read what the migration adds", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql).toContain("create function private.import_cap(p_items_per_day integer)");
    expect(sql).toContain("using errcode = 'TI005'");
    expect(text).toContain("run the two queries of health check 46");
    const checks = readme.slice(readme.indexOf("### After deploying: health checks"), readme.indexOf("## Upgrade notes")).join("\n");
    const check = checks.slice(checks.indexOf("\n46. "));
    expect(check).toMatch(/^\n46\. \*\*An import leaves the day's last 10 for other saves\*\* \(USE-189/);
    expect(check).toContain("select private.import_cap(l.items_per_day) as import_cap, l.items_per_day from private.account_limits() l;");
    expect(check).toContain("select prosrc like '%TI005%' as cap_checked from pg_proc where oid = 'private.items_after_insert()'::regprocedure;");
  });
});

// USE-47's migration changes nothing the app before it calls, so it is merged
// first and pushed from main, as USE-168's is. Its file was renamed on 19 and
// again on 20 December 2026 to go after the hosted project's newest: the note
// must name the file this checkout holds, or the owner looks for one the push
// never lists. USE-183's sorts just before it, and USE-183's note pushes that
// one, with USE-189's, before USE-183 merges, so a push from main lists this
// one alone, as USE-99's did after USE-166's. A migration sorted between the
// two would be listed too: the test fails then, as it did when USE-189's and
// USE-183's came between USE-174's and this one.
describe("the README's upgrade note for USE-47", () => {
  const heading = "### USE-47: daily encrypted backups to Backblaze B2";
  const migration = "20261220100000_backups.sql";
  const before = "20261219140000_count_images_before_reading.sql";
  const note = section(heading);
  const text = note.join("\n");

  it("names only its own migration, which this checkout holds just after USE-183's", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration]);
    expect(nextToEachOther(before, migration)).toEqual([before, migration]);
  });

  it("says the push lists its own migration alone, and to answer no to any other", () => {
    expect(text).toContain(`should list exactly one migration to apply, \`${migration}\`. Then answer yes.`);
    expect(text).toContain("If it lists any other migration, answer no and tell the team.");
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

  it("tells the owner to stop when the CLI would put the migration before the last one applied", () => {
    expect(text).toContain("says a migration would be inserted before the last one applied");
    expect(text).toContain("never add `--include-all`");
  });

  it("names the migration's own stop in its own words, and counts the functions it makes", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(text).toContain("`tuckaway_backup is a superuser or a replication role`");
    expect(sql).toContain("raise exception 'tuckaway_backup is a superuser or a replication role: ");
    const made = sql.match(/^create function backup\.\w+\(/gm) ?? [];
    expect(made.length).toBeGreaterThan(0);
    expect(text).toContain(`gives \`false\` and \`${made.length}\`.`);
  });
});

// USE-237's migration changes nothing the app calls either, so it is merged
// first and pushed from main, as USE-168's is: never from a branch. It sorts
// just after USE-203's (see USE-203's note above), and just before USE-181's
// and USE-195's, which builds on it: until those notes are done, a push from
// main lists them together, and each note says which of the others may come
// with it. A migration sorted between them would be listed too: the test
// fails then. The check names USE-168's marker as well as its own, since the
// function keeps both.
const ROWS_FIRST = "20261222150000_deletion_rows_first.sql";

describe("the README's upgrade note for USE-237", () => {
  const heading = "### USE-237: an account's deletion clears the sign-in log after the account, not before";
  const migration = FORGETS_LAST;
  const before = SIGN_IN_EMAILS_BOUNDED;
  const note = section(heading);
  const text = note.join("\n");

  it("names its own migration, USE-203's, the one before, and USE-181's and USE-195's, the next, which this checkout holds in that order", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, before, ROWS_FIRST]);
    expect(nextToEachOther(before, ROWS_FIRST)).toEqual([before, migration, ROWS_FIRST]);
  });

  it("says USE-203's migration may be listed before its own and the next one after it, that they can go in one push, and to answer no to any other", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with USE-203's \`${before}\` before it if USE-203's note below isn't done yet. Both can go in this one push. Then answer yes, and if USE-203's was in the list, do step 3 of its note too. If the USE-181 and USE-195 note above isn't done yet, its \`${ROWS_FIRST}\` is listed after this one: it can go in the same push too, and then do step 3 of that note as well.`,
    );
    expect(text).toContain("If it lists any other migration, answer no.");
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

  it("checks for the marker the migration puts in delete_account_now, and for USE-168's, which it keeps", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    // delete_account_now's body only: the trigger's function comes after it.
    const start = sql.indexOf("as $$");
    const body = sql.slice(start, sql.indexOf("$$;", start));
    expect(body).toContain("-- USE-237");
    expect(body).toContain("-- USE-168");
    expect(text).toContain("prosrc like '%USE-237%'");
    expect(text).toContain("prosrc like '%USE-168%'");
  });

  it("names the trigger the migration adds, checks that it took, and says to tell the team, not work round it, if the hosted project refuses it", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql).toContain("create trigger refresh_takes_account_first\n  before update of revoked on auth.refresh_tokens\n");
    expect(text).toContain("`refresh_takes_account_first`");
    expect(text).toContain("select count(*) from pg_trigger where tgrelid = 'auth.refresh_tokens'::regclass and tgname = 'refresh_takes_account_first' and tgenabled = 'O';");
    expect(text).toContain("If the hosted project refuses the trigger, tell the team. Don't work round it.");
  });

  // The trigger runs on every renewal, so the owner checks after the push
  // that a session on the live app still renews (Done when, line 4). The way
  // back is the exact opposite of the pass, and is the migration's own
  // rollback for the trigger. Each statement is a block of its own.
  it("says how the owner sees after the push that sessions still renew, and to drop the trigger and its function at once if not", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    const removal = ["drop trigger refresh_takes_account_first on auth.refresh_tokens;", "drop function private.refresh_takes_account_first();"];
    for (const line of removal) expect(sql).toContain(`--   ${line}`);
    expect(text).toContain("4. **Check that sessions still renew.**");
    expect(text).toContain("More than an hour after you last used it, open it again. It opens signed in, without asking for a code.");
    const blocks = sqlBlocks(note);
    expect(blocks).toContainEqual(["select count(*) from auth.sessions where refreshed_at > (now() at time zone 'utc') - interval '10 minutes';"]);
    expect(text).toContain("It gives at least `1`: your phone's renewal.");
    expect(text).toContain(
      "If the app doesn't open signed in (it asks you to sign in, or shows an error), or the count is `0`, remove the trigger at once with",
    );
    expect(blocks.slice(-2)).toEqual(removal.map((line) => [line]));
    expect(text).toContain("every backup run pings `/fail` with `triggers=missing:refresh_takes_account_first` until the team's fix.");
  });
});

/** The body of `fn` as a migration's text writes it, between its `as $$` and the `$$;` that ends it. */
function functionBody(sql: string, fn: string): string {
  const start = sql.indexOf(`function ${fn}(`);
  expect(start).toBeGreaterThan(-1);
  const open = sql.indexOf("as $$", start);
  return sql.slice(open, sql.indexOf("$$;", open));
}

// USE-181's and USE-195's migration replaces two functions the app calls
// nothing new of, so it is merged first and pushed from main, as USE-237's
// is. The check names USE-237's marker as well as its own two, since the
// deletion keeps it.
describe("the README's upgrade note for USE-181 and USE-195", () => {
  const heading = "### USE-181 and USE-195: deleting an account no longer meets a token capture, a first setting change or stopping the account in a deadlock";
  const migration = ROWS_FIRST;
  const note = section(heading);
  const text = note.join("\n");

  it("names its own migration, and USE-237's, the one before, which this checkout holds just before it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, FORGETS_LAST]);
    expect(nextToEachOther(FORGETS_LAST, migration)).toEqual([FORGETS_LAST, migration]);
  });

  it("says USE-237's migration may be listed before its own, that both can go in one push, and sends the owner to USE-237's check", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with USE-237's \`${FORGETS_LAST}\` before it if USE-237's note below isn't done yet. Both can go in this one push. Then answer yes, and if USE-237's was in the list, do step 3 of its note too.`,
    );
    expect(text).toContain("If it lists any other migration, answer no.");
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

  it("checks for the markers the migration puts in both functions, and for USE-237's, which the deletion keeps", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    const deletion = functionBody(sql, "private.delete_account_now");
    const stop = functionBody(sql, "private.stop_account");
    expect(deletion).toContain("-- USE-181");
    expect(deletion).toContain("-- USE-237");
    expect(deletion).toContain("-- USE-168");
    expect(stop).toContain("-- USE-195");
    expect(text).toContain("d.prosrc like '%USE-181%'");
    expect(text).toContain("d.prosrc like '%USE-237%'");
    expect(text).toContain("s.prosrc like '%USE-195%'");
    expect(text).toContain("d.oid = 'private.delete_account_now(uuid)'::regprocedure and s.oid = 'private.stop_account(text)'::regprocedure");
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
