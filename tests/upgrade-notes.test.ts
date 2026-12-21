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
// both parts of USE-137's, USE-140's, USE-106's, USE-104's and USE-166's too,
// USE-183's and USE-207's, and the older USE-145's, USE-130's and USE-116's,
// which named their deleted branches until USE-160. Once the owner has
// applied one and it is merged, its note says how to push from main instead,
// for someone running their own copy, and the same rules still hold. So do
// USE-47's, USE-110's and USE-189's, which were merged first and pushed from
// main, and since USE-160 read the same way. Every note here is applied and
// merged now, so each pushes from main.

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

/** What a note said for the owner's push before it was applied, each false from main once it is. */
const OWNER_ERA = [
  "Merge first, then push",
  "The team merges the pull request",
  "should list exactly one migration",
  "lists the migrations to apply:",
  "answer no and tell the team",
  "Tell the team it is applied",
];

const NOTES: { issue: string; heading: string; migration: string; applied: string; appliedWhat?: string; alsoListed?: string }[] = [
  {
    issue: "USE-207",
    heading: "### USE-207: a link whose page can't be read shows as saved, and Try again shows only when it could work",
    migration: "20261220130000_read_failure.sql",
    applied: "21 Dec 2026",
    // Its push from its branch applied USE-47's and USE-110's migrations with its own.
    appliedWhat: "`20261220100000_backups.sql` (USE-47), `20261220120000_review_account.sql` (USE-110) and `20261220130000_read_failure.sql`",
  },
  {
    issue: "USE-110",
    heading: "### USE-110: Google Play's reviewers can sign in to one review account, once you set its code",
    migration: "20261220120000_review_account.sql",
    applied: "21 Dec 2026",
  },
  {
    issue: "USE-47",
    heading: "### USE-47: daily encrypted backups to Backblaze B2",
    migration: "20261220100000_backups.sql",
    applied: "21 Dec 2026",
  },
  {
    issue: "USE-189",
    heading: "### USE-189: an import leaves the day's last 10 new items for other saves",
    migration: "20261219130000_import_cap.sql",
    applied: "20 Dec 2026",
  },
  {
    issue: "USE-183",
    heading: "### USE-183: a picture is counted before storage is asked for it",
    migration: "20261219140000_count_images_before_reading.sql",
    applied: "20 Dec 2026",
    // Its push from its branch applied USE-189's migration with its own.
    appliedWhat: "`20261219130000_import_cap.sql` (USE-189) and `20261219140000_count_images_before_reading.sql`",
  },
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
  {
    issue: "USE-145",
    heading: "### USE-145: hostile text can't make the database spend minutes on search words",
    migration: "20261210110000_bounded_search_words.sql",
    applied: "11 Dec 2026",
  },
  // No record of these two pushes is left: each note asked for its push just
  // before the merge, and both merged on 10 Dec 2026.
  {
    issue: "USE-130",
    heading: "### USE-130: images are shown through the app",
    migration: "20261210090000_images_through_the_app.sql",
    applied: "10 Dec 2026",
  },
  {
    issue: "USE-116",
    heading: "### USE-116: request limits for each account",
    migration: "20261209080000_request_limits.sql",
    applied: "10 Dec 2026",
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

  // What the owner was told before the push is false for anyone applying it
  // from main today: a push from main lists every migration a project lacks,
  // and there is nothing left to merge (USE-160).
  it.each(OWNER_ERA)("no longer says %j", (phrase) => {
    expect(text).not.toContain(phrase);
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
  const heading = "### USE-168: deleting an account no longer meets a picture request or a token capture in a deadlock";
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
// would answer the new refusal as a server error, so the app goes first and
// the push after. It was merged first and pushed from main; the owner applied
// it on 20 Dec 2026, with USE-183's push, and since USE-160 its note says how
// to push from main for someone running their own copy, as NOTES checks.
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

  it("sends the owner to USE-174's note first when its migration is listed", () => {
    expect(text).toContain(`USE-174's \`${PLAY_TEST_NOTICE}\` in the list means its note below goes first.`);
  });

  // USE-174's note sends the owner to step 3 of this one after a push that took both.
  it("deploys first, then pushes, and keeps its check as step 3, which USE-174's note names", () => {
    expect(text).toContain("**Deploy this version first, then push.**");
    const steps = note.filter((line) => /^\d+\. \*\*/.test(line)).map((line) => /^\d+\. \*\*[^*]+\*\*/.exec(line)?.[0]);
    expect(steps).toEqual(["1. **Deploy this version.**", "2. **Apply it**", "3. **Check it took:**"]);
    expect(section("### USE-174: Android users can be invited to the Play closed test, once you set its links").join("\n")).toContain("do step 3 of USE-189's note as well");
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

// USE-47's migration changes nothing the app before it calls, so it was
// merged first and pushed from main. Its file was renamed on 19 and again on
// 20 December 2026 to go after the hosted project's newest: the note must name
// the file this checkout holds, or someone looks for one the push never lists.
// USE-183's sorts just before it; a migration sorted between the two would
// change what a push lists, and the test fails then, as it did when USE-189's
// and USE-183's came between USE-174's and this one. The owner applied it on
// 21 Dec 2026, with USE-207's push. Since USE-160 its note says how to push
// from main for someone running their own copy, as NOTES checks: from main a
// push lists every migration a project lacks, so "exactly one" was false.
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

  it("no longer says the push lists its own migration alone, or to answer no to any other", () => {
    expect(text).not.toContain("should list exactly one migration");
    expect(text).not.toContain("If it lists any other migration, answer no and tell the team.");
  });

  it("says both orders of deploy and push work", () => {
    expect(text).toContain("so both orders work: deploy this version before or after the push.");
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

// A push-first pull request's note names its own branch, which the owner
// pushes from before the merge, and every merged branch is deleted on GitHub.
// Such a pull request lists its branch here. Once the owner has pushed from
// it, its note takes the form above, in NOTES with the date and pushing from
// main, and its branch leaves this list, before the merge. USE-207's,
// USE-183's, USE-145's, USE-130's and USE-116's notes went on naming their
// branches after the merge (USE-160).
const OPEN_PUSH_FIRST: string[] = [];

/** A branch named for an issue, as `use-145-bounded-search-words` or `origin/use-145-…`, and never a link to a heading. */
const BRANCH = /(?<![\w#-])use-\d+-[a-z0-9][a-z0-9-]*/g;

describe("the README's upgrade notes, for an older copy", () => {
  it("open with how to catch up: oldest first, reading each note before pushing", () => {
    const intro = section("## Upgrade notes").join("\n").split("\n### ")[0];
    expect(intro).toContain("**Catching up an older copy.**");
    expect(intro).toContain("apply the notes oldest first");
    expect(intro).toContain("read each note before you push");
  });

  it("find a branch in each form a note has named one, and a heading's link in none", () => {
    expect("git switch --detach origin/use-145-bounded-search-words && pnpm install".match(BRANCH)).toEqual(["use-145-bounded-search-words"]);
    expect("from the branch `use-134-content-keys`.".match(BRANCH)).toEqual(["use-134-content-keys"]);
    expect("see [USE-207](#use-207-a-link-whose-page) to reuse-12-times".match(BRANCH)).toBeNull();
  });

  it("name no branch, anywhere in the README, but an open push-first pull request's own", () => {
    const named = readme.flatMap((line) => line.match(BRANCH) ?? []);
    expect(named.filter((branch) => !OPEN_PUSH_FIRST.includes(branch))).toEqual([]);
    // A branch whose note no longer names it is off the list too.
    expect(OPEN_PUSH_FIRST.filter((branch) => !named.includes(branch))).toEqual([]);
  });
});
