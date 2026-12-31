import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { TABLES_IT_REACHES } from "./remove-authenticator";

// Some migrations went to the hosted project from their pull request's branch
// before the merge, first USE-157's (upgrade note "USE-157"). QA's
// first round found that push failing once USE-153's migration, merged to main
// meanwhile, was on the hosted project: the branch lacked it, so the Supabase
// CLI stopped with "Remote migration versions not found in local migrations
// directory" and suggested a repair that would mark that migration reverted
// there, and the command that put the owner's checkout back on main ran only
// after a push that worked. Others were merged first and pushed from main, and
// told the owner the push would list exactly one migration. Once the owner has
// applied one, its note says so, and says how to push from main for someone
// running their own copy, who reads it from main today: NOTES holds each such
// note to QA's fix, with the date the owner applied it. Since USE-160 that is
// every note whose migration the owner has applied, and none of them may still
// say what the owner was told before (OWNER_ERA). A note whose change still
// waits for the owner keeps its own steps.

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8").split("\n");
const readme = read("README.md");
const upgradeNotes = read("docs/UPGRADE_NOTES.md");
const fence = (line: string) => /^\s*```(\S*)\s*$/.exec(line);

/** A section's lines, from its heading in the upgrade notes or the README to the next heading of its level or above, outside code blocks. */
function section(heading: string): string[] {
  const file = [upgradeNotes, readme].find((lines) => lines.includes(heading));
  if (!file) throw new Error(`Neither docs/UPGRADE_NOTES.md nor the README has a heading ${heading}.`);
  const level = heading.indexOf(" ");
  const found: string[] = [];
  let fenced = false;
  for (const line of file.slice(file.indexOf(heading) + 1)) {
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

/** Every upgrade note: its heading, and its text outside the next note. */
const UPGRADE_NOTES = (() => {
  const headings: string[] = [];
  let fenced = false;
  for (const line of upgradeNotes) {
    if (fence(line)) fenced = !fenced;
    if (!fenced && line.startsWith("## ")) headings.push(line);
  }
  return headings.map((heading) => ({ heading, text: section(heading).join("\n") }));
})();

/** A note that says its change is applied, or opens as if it did: each such note is held to the applied form. */
const SAYS_APPLIED = /\bnothing is left to do there\b|^\*\*The owner (?:applied|pushed|ran|set|had|turned)\b/m;
/** How a note says it, as the USE-104 and USE-166 notes do: on the day, or by a day where the day itself is not recorded. */
const APPLIED_FORM = /^\*\*The owner [^\n*]+ (?:on|by) \d{1,2} [A-Z][a-z]{2} \d{4}, so nothing is left to do there\.\*\* If you run your own copy, the steps below are for you\./m;

/** "on 21 Dec 2026", or the `applied` value itself where it says "by" a day. */
function when(applied: string): string {
  return applied.startsWith("by ") ? applied : `on ${applied}`;
}

// What a note said while its change waited for the owner, each false for
// someone applying it from main once the owner has: there is nothing left to
// merge, a push from main lists every migration their project lacks, and
// another one in the list is no reason to stop. "answer no" is allowed only
// as the applied form says it, sending the reader to that migration's own note
// before answering yes (USE-160).
const OWNER_ERA: { says: string; pattern: RegExp }[] = [
  { says: "a merge", pattern: /\bmerg(?:e|es|ed|ing)\b/gi },
  { says: "exactly one migration", pattern: /\bexactly one migration\b|\bshould list (?:exactly )?one\b|\band only it\b|\blists the migrations to apply\b/gi },
  {
    says: "answer no",
    pattern:
      /\banswer no\b(?!, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes\.)|\blists (?:others|an earlier one|earlier ones)\b/gi,
  },
  { says: "tell the team it is applied", pattern: /\btell the team it is applied\b/gi },
];

/** Each place in `text` that says what a note said before the owner applied it, with the words around it. */
function ownerEra(text: string): string[] {
  return OWNER_ERA.flatMap(({ says, pattern }) =>
    [...text.matchAll(pattern)].map((match) => `${says}: …${text.slice(Math.max(0, match.index - 40), match.index + match[0].length + 40)}…`),
  );
}

const NOTES: { issue: string; heading: string; migration: string; applied: string; appliedWhat?: string; alsoListed?: string }[] = [
  // In UTC the records place this push on 23 Dec 2026. The hosted list of
  // migrations ended with USE-178's at 03:04 (USE-178, comment f15f7694), and
  // with this one, pushed after it, at 03:05 (USE-115, comment 2fa82b50;
  // USE-264).
  {
    issue: "USE-115",
    heading: "## USE-115: the home list shows small copies of pictures",
    migration: "20261223000000_small_images.sql",
    applied: "23 Dec 2026",
  },
  {
    issue: "USE-207",
    heading: "## USE-207: a link whose page can't be read shows as saved, and Try again shows only when it could work",
    migration: "20261220130000_read_failure.sql",
    applied: "21 Dec 2026",
    // Its push from its branch applied USE-47's and USE-110's migrations with its own.
    appliedWhat: "`20261220100000_backups.sql` (USE-47), `20261220120000_review_account.sql` (USE-110) and `20261220130000_read_failure.sql`",
  },
  {
    issue: "USE-110",
    heading: "## USE-110: Google Play's reviewers can sign in to one review account, once you set its code",
    migration: "20261220120000_review_account.sql",
    applied: "21 Dec 2026",
  },
  {
    issue: "USE-47",
    heading: "## USE-47: daily encrypted backups to Backblaze B2",
    migration: "20261220100000_backups.sql",
    applied: "21 Dec 2026",
  },
  {
    issue: "USE-189",
    heading: "## USE-189: an import leaves the day's last 10 new items for other saves",
    migration: "20261219130000_import_cap.sql",
    applied: "20 Dec 2026",
  },
  {
    issue: "USE-183",
    heading: "## USE-183: a picture is counted before storage is asked for it",
    migration: "20261219140000_count_images_before_reading.sql",
    applied: "20 Dec 2026",
    // Its push from its branch applied USE-189's migration with its own.
    appliedWhat: "`20261219130000_import_cap.sql` (USE-189) and `20261219140000_count_images_before_reading.sql`",
  },
  {
    issue: "USE-174",
    heading: "## USE-174: Android users can be invited to the Play closed test, once you set its links",
    migration: "20261219110000_play_test_notice.sql",
    applied: "19 Dec 2026",
  },
  {
    issue: "USE-168",
    heading: "## USE-168: deleting an account no longer meets a picture request in a deadlock",
    migration: "20261219100000_delete_account_counts_first.sql",
    applied: "19 Dec 2026",
  },
  {
    issue: "USE-142",
    heading: "## USE-142: the main key can be replaced without encrypting anything again",
    migration: "20261218120000_rewrap_account_keys.sql",
    applied: "18 Dec 2026",
  },
  {
    issue: "USE-99",
    heading: "## USE-99: sign-in email records go 40 days after the email, on every scheduled run",
    migration: "20261218100000_sign_in_emails_sweep.sql",
    applied: "18 Dec 2026",
  },
  // No record gives the day of this push. It came from the branch before the
  // merge, at 02:19 UTC on 18 Dec 2026, and after the pull request was ready,
  // at 18:14 UTC on 17 Dec 2026 (USE-166, comments 3f96be21 and ca836b1b;
  // USE-264).
  {
    issue: "USE-166",
    heading: "## USE-166: one account can't use up everyone's free data transfer in a billing month",
    migration: "20261217110000_data_budget.sql",
    applied: "by 18 Dec 2026",
    // USE-99's needs nothing first, so a push from main may take it too.
    alsoListed: "USE-99's `20261218100000_sign_in_emails_sweep.sql`",
  },
  {
    issue: "USE-133",
    heading: "## USE-133: pictures are read only through the app, so one account can't use up the storage egress",
    migration: "20261217100000_image_reads_through_the_app.sql",
    applied: "17 Dec 2026",
  },
  {
    issue: "USE-104",
    heading: "## USE-104: new sign-ups can't use up the day's sign-in emails, so existing users always get their code",
    migration: "20261216180000_sign_in_emails.sql",
    applied: "17 Dec 2026",
  },
  {
    issue: "USE-108",
    heading: "## USE-108: sign-ups close by themselves, and you are warned, before any free plan runs out",
    migration: "20261216170000_capacity.sql",
    applied: "17 Dec 2026",
  },
  {
    issue: "USE-105",
    heading: "## USE-105: a person can delete their own account from Settings",
    migration: "20261216160000_delete_account.sql",
    applied: "17 Dec 2026",
  },
  {
    issue: "USE-143",
    heading: "## USE-143: no readable copy of saved content is left in the database or storage",
    migration: "20261216150000_no_readable_content.sql",
    applied: "16 Dec 2026",
  },
  {
    issue: "USE-106",
    heading: "## USE-106: a new person can create an account with an email code, and sign-ups stay closed until you open them",
    migration: "20261216100000_sign_ups.sql",
    applied: "16 Dec 2026",
  },
  {
    issue: "USE-140",
    heading: "## USE-140: saved images are stored encrypted, and still show, export and get described as today",
    migration: "20261216090000_sealed_images.sql",
    applied: "16 Dec 2026",
  },
  // In UTC the records place this push on 11 Dec 2026. The migration first
  // appears in #134's first commit, at 18:46 UTC on 11 Dec 2026, and the
  // coordinator's check of the hosted project at 19:26 UTC on 11 Dec, also in
  // the coordinator's handoff notes, shows it applied (USE-264).
  {
    issue: "USE-137, part 2",
    heading: "## USE-137, part 2: links and notes are stored encrypted, whichever way they are saved",
    migration: "20261212090000_sealed_notes_and_links.sql",
    applied: "11 Dec 2026",
  },
  // In UTC the records place this push on 11 Dec 2026. USE-138's migration
  // is in #131's commits from 15:41, this one first in #133's only commit at
  // 18:05, the push came before #133's merge at 18:32, and the record of both
  // applied (USE-137, comment 02f2a475) is from 18:33 (USE-264).
  {
    issue: "USE-137, part 1",
    heading: "## USE-137, part 1: descriptions, final links and corrections are stored encrypted, and search uses fingerprints",
    migration: "20261211120000_sealed_descriptions.sql",
    applied: "11 Dec 2026",
    // Part 1's push applied USE-138's migration with its own.
    appliedWhat: "`20261211110000_search_fingerprints.sql` (USE-138) and `20261211120000_sealed_descriptions.sql`",
  },
  {
    issue: "USE-157",
    heading: "## USE-157: the slowest known text's search words take a quarter of the time",
    migration: "20261211100000_search_words_stand_ins.sql",
    applied: "11 Dec 2026",
  },
  {
    issue: "USE-136",
    heading: "## USE-136: every screen reads encrypted items, and shows \"This item can't be shown\" when one won't decrypt",
    migration: "20261211105000_sealed_content_columns.sql",
    applied: "11 Dec 2026",
  },
  {
    issue: "USE-153",
    heading: "## USE-153: content-key follow-ups, before anything is encrypted",
    migration: "20261211090000_canonical_key_ids.sql",
    applied: "11 Dec 2026",
  },
  {
    issue: "USE-145",
    heading: "## USE-145: hostile text can't make the database spend minutes on search words",
    migration: "20261210110000_bounded_search_words.sql",
    applied: "11 Dec 2026",
  },
  // Recorded on 11 Dec 2026 as applied before the merge, so it may have been on 10 Dec.
  {
    issue: "USE-134",
    heading: "## USE-134: each account gets its own content key",
    migration: "20261210100000_account_keys.sql",
    applied: "by 11 Dec 2026",
  },
  // No record dates these two pushes. Each note asked for its push just before
  // its merge on 10 Dec 2026, but only the day after is recorded: by 11 Dec
  // 2026 the hosted project held every migration through 20261210110000.
  {
    issue: "USE-130",
    heading: "## USE-130: images are shown through the app",
    migration: "20261210090000_images_through_the_app.sql",
    applied: "by 11 Dec 2026",
  },
  {
    issue: "USE-116",
    heading: "## USE-116: request limits for each account",
    migration: "20261209080000_request_limits.sql",
    applied: "by 11 Dec 2026",
  },
  // No record of these six pushes is left. A push applies every earlier
  // migration a project lacks with its own, and USE-134's was applied by
  // 11 Dec 2026, so these were too.
  {
    issue: "USE-101",
    heading: "## USE-101: each account has 25 MB for images",
    migration: "20261209070000_file_limit.sql",
    applied: "by 11 Dec 2026",
  },
  {
    issue: "USE-100",
    heading: "## USE-100: a daily AI ceiling for the whole app",
    migration: "20261209060000_app_ai_ceiling.sql",
    applied: "by 11 Dec 2026",
  },
  {
    issue: "USE-119, Continue with Google",
    heading: "## USE-119: Continue with Google",
    migration: "20261209050000_google_identities.sql",
    applied: "by 11 Dec 2026",
  },
  {
    issue: "USE-102",
    heading: "## USE-102: each account has item limits",
    migration: "20261209040000_item_limits.sql",
    applied: "by 11 Dec 2026",
  },
  {
    issue: "USE-119, codes",
    heading: "## USE-119: codes last 10 minutes, and a new one can be sent after a minute",
    migration: "20261209020000_drop_reopen_code_window.sql",
    applied: "by 11 Dec 2026",
  },
  {
    issue: "USE-89",
    heading: "## USE-89: the images of deleted accounts are removed",
    migration: "20261209010000_deleted_account_files.sql",
    applied: "by 11 Dec 2026",
  },
];

// Notes whose change is a setting the owner set, or a run of `pnpm hosted:auth`, with no migration.
const SETTINGS: { issue: string; heading: string; did: string; applied: string }[] = [
  {
    issue: "USE-169",
    heading: "## USE-169: the app links to the privacy policy and the terms",
    // The coordinator set them, with the owner's agreement.
    did: "had `PRIVACY_URL`, `TERMS_URL` and `TERMS_VERSION` set for the hosted app",
    applied: "18 Dec 2026",
  },
  {
    issue: "USE-170 and USE-165",
    heading: "## USE-170 and USE-165: the code in the email copies as the code, and the email warns not to give it to anyone",
    did: "ran `pnpm hosted:auth` for the hosted project",
    applied: "18 Dec 2026",
  },
  {
    issue: "USE-103",
    heading: "## USE-103: bots can't create accounts or ask for codes in bulk",
    did: "turned the security check on for the hosted app, and ran `pnpm hosted:auth` for it,",
    applied: "18 Dec 2026",
  },
];

describe.each(NOTES)("the upgrade note for $issue, the owner's push", ({ heading, migration }) => {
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
describe.each(NOTES)("the upgrade note for $issue, applied and merged", ({ heading, migration, applied, appliedWhat, alsoListed }) => {
  const text = section(heading).join("\n");

  it("says the owner applied it, and pushes from main, never from the deleted branch", () => {
    expect(text).toContain(`**The owner applied ${appliedWhat ?? `\`${migration}\``} to the hosted project ${when(applied)}, so nothing is left to do there.**`);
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

describe.each(SETTINGS)("the upgrade note for $issue, applied", ({ heading, did, applied }) => {
  const note = section(heading);

  it("says what the owner did, and that the steps are for your own copy", () => {
    expect(note.join("\n")).toContain(`**The owner ${did} ${when(applied)}, so nothing is left to do there.** If you run your own copy, the steps below are for you.`);
  });

  it("switches to nothing but main", () => {
    const switches = shellBlocks(note).flatMap((block) => block.flatMap((line) => line.split(/&&|\|\||;/).map((part) => part.trim()).filter((part) => /^git (?:switch|checkout)\b/.test(part))));
    expect(switches.filter((part) => part !== "git switch main")).toEqual([]);
  });
});

describe("the words a note said before the owner applied it", () => {
  it.each([
    ["**Merge first, then push from `main`.**", "a merge"],
    ["1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.", "a merge"],
    ["**After the merge, run `pnpm hosted:auth <project ref>` from `main`**", "a merge"],
    ["**Push first, from the pull request's branch, then merge** (as USE-183 was)", "a merge"],
    ["It asks for the database password and should list exactly one migration to apply, `x.sql`. Then answer yes.", "exactly one migration"],
    ["asks for the database password and should list one migration, `x.sql`, or none if it was applied already.", "exactly one migration"],
    ["It should list `x.sql`, and only it unless the team told you another one goes with it.", "exactly one migration"],
    ["It asks for the database password and lists the migrations to apply: `x.sql`, with USE-168's `y.sql` before it", "exactly one migration"],
    ["- If it lists any other migration, answer no and tell the team.", "answer no"],
    ["- If it lists a migration you weren't told about, answer no and tell the team.", "answer no"],
    ["If it lists others, stop and tell the team.", "answer no"],
    ["If it lists an earlier one, stop and tell the team.", "answer no"],
    ["(if it lists earlier ones too, they were never applied: stop and tell the team); answer yes", "answer no"],
    ["Answer yes, then tell the team it is applied.", "tell the team it is applied"],
  ])("finds %j", (words, says) => {
    expect(ownerEra(words).map((found) => found.slice(0, found.indexOf(":")))).toContain(says);
  });

  it("finds nothing in the applied form's own words", () => {
    const send = "answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes.";
    expect(ownerEra(`lists the migrations your project lacks, \`x.sql\` among them. If it lists any other, ${send} From \`main\` today it lists every later migration too.`)).toEqual([]);
    expect(ownerEra(`If it lists any other than USE-99's \`y.sql\`, ${send}`)).toEqual([]);
    // The exception is that sentence alone, not any "answer no" before something else.
    expect(ownerEra("If it lists any other, answer no, then run both lines again.")).toHaveLength(1);
  });
});

// Every note that says its change is applied is read by someone catching up
// from main: it is in the applied form, and says nothing the owner was told
// before the change was applied (USE-160). NOTES and SETTINGS are among them.
describe("every upgrade note that says its change is applied", () => {
  const applied = UPGRADE_NOTES.filter(({ text }) => SAYS_APPLIED.test(text));

  it("are found, each note NOTES and SETTINGS hold among them, and only once each", () => {
    const headings = applied.map(({ heading }) => heading);
    expect([...NOTES, ...SETTINGS].map(({ heading }) => heading).filter((heading) => !headings.includes(heading))).toEqual([]);
    expect(UPGRADE_NOTES.filter(({ heading }) => upgradeNotes.filter((line) => line === heading).length !== 1)).toEqual([]);
  });

  it.each(applied.map(({ heading, text }) => [heading.slice("## ".length), text]))("%s: says so in the applied form, and nothing of what came before", (_heading, text) => {
    expect(text).toMatch(APPLIED_FORM);
    expect(ownerEra(text)).toEqual([]);
  });
});

// The notes' dates are UTC days, as the records' times are (USE-264).
describe("the upgrade notes' dates", () => {
  it("are said once, in the opening, to be UTC", () => {
    const intro = section("# Upgrade notes").join("\n").split("\n## ")[0];
    expect(intro).toContain("Dates in these notes are UTC.");
    expect(upgradeNotes.join("\n").split("Dates in these notes are UTC.").length - 1).toBe(1);
  });
});

// Part 1's push is done (11 Dec 2026); its migration's own stop is still named in its words.
describe("the upgrade note for USE-137, part 1", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-137, part 1")!;
  const text = section(heading).join("\n");

  it("names the migration's own stop in its own words", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(text).toContain("`item_content is not empty`");
    expect(sql).toContain("raise exception 'item_content is not empty: ");
  });
});

// Part 2's push is done (11 Dec 2026); the note still names its own migration alone.
describe("the upgrade note for USE-137, part 2", () => {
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
describe("the upgrade note for USE-140", () => {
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
describe("the upgrade note for USE-104", () => {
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

// USE-166's push is done (by 18 Dec 2026). Its migration goes after USE-133's,
// and USE-99's comes after it; the note names both.
describe("the upgrade note for USE-166", () => {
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

// The trigger check that the USE-104, USE-106 and USE-119 notes send the reader
// to names each trigger on the seven sign-in tables it reads (USE-242 added
// auth.flow_state). USE-110 added one, and the check still said 7 rows until
// USE-160.
describe("the README's trigger check under step A3", () => {
  it("names every trigger the migrations leave on the sign-in tables, and counts them right", () => {
    const dir = path.join(root, "supabase", "migrations");
    const left = new Set<string>();
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".sql")).sort()) {
      const sql = readFileSync(path.join(dir, file), "utf8");
      const statements = /\bcreate (?:or replace )?(?:constraint )?trigger (\w+)\s+(?:before|after|instead of)\b[^;]*?\bon auth\.(?:users|refresh_tokens|sessions|mfa_factors|mfa_challenges|identities|flow_state)\b|\bdrop trigger (?:if exists )?(\w+) on auth\.(?:users|refresh_tokens|sessions|mfa_factors|mfa_challenges|identities|flow_state)\b/gi;
      for (const [, created, dropped] of sql.matchAll(statements)) {
        if (created) left.add(created);
        else left.delete(dropped);
      }
    }
    expect(left.size).toBeGreaterThan(0);
    const check = readme.filter((line) => line.startsWith("select tgname, tgrelid::regclass from pg_trigger "));
    expect(check).toHaveLength(1);
    const [, count, names] = /-- expect (\d+) rows, sorted by name: ([\w, ]+)$/.exec(check[0]) ?? [];
    expect(names?.split(", ")).toHaveLength(Number(count));
    expect(names?.split(", ").sort()).toEqual([...left].sort());
  });
});

// USE-143's last check lists every column of its three tables that could hold
// text. USE-207 added one later, a column of six fixed words, so a push from
// main today gives it too (USE-160).
describe("the upgrade note for USE-143", () => {
  const { heading } = NOTES.find((note) => note.issue === "USE-143")!;
  const text = section(heading).join("\n");

  it("expects USE-207's items.read_failure among query B's text columns, and says it holds no content", () => {
    expect(text).toContain(
      "`text_columns`: exactly `item_content.model, item_embeddings.model, items.file_path, items.kind, items.read_failure, items.status`, where `items.read_failure` (USE-207) holds one of six fixed words, never content;",
    );
    const sql = readFileSync(path.join(root, "supabase", "migrations", "20261220130000_read_failure.sql"), "utf8");
    expect(sql).toMatch(/alter table public\.items\s+add column read_failure text,\s+add constraint items_read_failure_known\s+check \(read_failure in \('refused', 'gone', 'unsupported', 'not_allowed', 'missing', 'unreachable'\)\)/);
  });

  it("no longer waits for home to load before the push, which main's version can't do on the old database", () => {
    expect(text).toContain("the new production deployment must show Ready and be the current production deployment. Only then go on to step 4.");
    expect(text).not.toContain("home must load");
  });
});

// USE-99's migration changes nothing the app calls, so it was merged first and
// pushed from main. Since USE-160 its note says how to push from main for
// someone running their own copy, as NOTES checks.
describe("the upgrade note for USE-99", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-99")!;
  const text = section(heading).join("\n");

  it("names only its own migration, which this checkout holds", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration]);
    expect(readdirSync(path.join(root, "supabase", "migrations"))).toContain(named[0]);
  });

  it("says both orders of deploy and push work", () => {
    expect(text).toContain("so both orders work: deploy this version before or after the push.");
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

// USE-115's push is done (23 Dec 2026), from its branch before the merge, as
// USE-166's was. Its migration goes after USE-178's, and the note names it.
describe("the upgrade note for USE-115", () => {
  const { heading, migration } = NOTES.find((note) => note.issue === "USE-115")!;
  const text = section(heading).join("\n");

  it("names its own migration with USE-178's, which goes first, and nothing lies between them", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])].sort();
    expect(named).toEqual([BACKUP_DUE, migration]);
    const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
    expect(migrations.slice(migrations.indexOf(BACKUP_DUE) + 1, migrations.indexOf(migration) + 1)).toEqual([migration]);
  });

  it("says to push before deploying, because the new app needs the migration", () => {
    expect(text).toContain("**push it before you deploy this version.**");
    expect(text).toContain("so it does not work against the old database: never deploy it first.");
  });

  it("checks the four new functions by name, the image route's count among them", () => {
    expect(text).toContain("('attach_small_image', 'capacity_served', 'image_sent_room', 'take_small_image_file')");
    expect(text).toContain("gives the four names.");
    expect(text).not.toContain("count_small_image_sent");
  });

  it("names the functions the app before it uses that it changes, check_capacity as USE-203 left it and the backup's wait among them", () => {
    expect(text).toContain("adds four functions, and changes nine the app before it uses");
    expect(text).toContain("- `check_capacity` (as USE-203 left it), `count_backup_read`, `private.data_budget_used` and `private.capacity_keep_departed`,");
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

// USE-203's migration changes nothing the app calls either, so it is merged
// first and pushed from main, as USE-99's is: never from a branch. USE-237's
// sorts just after it, and neither needs the other first: until both notes
// are done, a push from main lists the two together, and both notes say that
// both can go, as USE-168's and USE-174's do.
const SIGN_IN_EMAILS_BOUNDED = "20261221200000_sign_in_emails_bounded.sql";
const FORGETS_LAST = "20261222140000_delete_account_forgets_last.sql";

describe("the upgrade note for USE-203", () => {
  const heading = "## USE-203: old sign-in email records go at most 1,000 a run and 100 with each email, whatever plan the database picks";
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

// USE-168's, USE-174's and USE-189's migrations sort next to each other, and
// none needs another first. While their pushes waited, each note named the
// next one's migration and said both could go in one push. Since USE-160 each
// note is in the applied form: a push from main lists them all, an older one
// in the list sends the reader to its own note first, and a later one is
// taken as its own note says, oldest first.
const COUNTS_FIRST = "20261219100000_delete_account_counts_first.sql";
const PLAY_TEST_NOTICE = "20261219110000_play_test_notice.sql";
const IMPORT_CAP = "20261219130000_import_cap.sql";

/** This checkout's migrations from `first` to `second`, in a push's order: only those two when nothing sorts between them. */
function nextToEachOther(first: string, second: string): string[] {
  const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();
  return migrations.includes(first) ? migrations.slice(migrations.indexOf(first), migrations.indexOf(second) + 1) : [];
}

// USE-168's migration changes nothing the app calls either, so it was merged
// first and pushed from main, as USE-99's was.
describe("the upgrade note for USE-168", () => {
  const heading = "## USE-168: deleting an account no longer meets a picture request in a deadlock";
  const migration = COUNTS_FIRST;
  const text = section(heading).join("\n");

  it("names only its own migration, and leaves USE-174's, the next, to the notes after it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration]);
    expect(nextToEachOther(migration, PLAY_TEST_NOTICE)).toEqual([migration, PLAY_TEST_NOTICE]);
    expect(text).toContain("From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.");
  });

  it("checks for the marker the migration puts in delete_account_now", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    const body = sql.slice(sql.indexOf("as $$"), sql.lastIndexOf("$$;"));
    expect(body).toContain("USE-168");
    expect(text).toContain("prosrc like '%USE-168%'");
  });
});

// USE-174's migration adds a column the app before it never names, so it was
// merged first and pushed from main as well.
describe("the upgrade note for USE-174", () => {
  const heading = "## USE-174: Android users can be invited to the Play closed test, once you set its links";
  const migration = PLAY_TEST_NOTICE;
  const text = section(heading).join("\n");

  it("names its own migration and USE-168's, the one before, which this checkout holds too", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, COUNTS_FIRST]);
    expect(nextToEachOther(COUNTS_FIRST, migration)).toEqual([COUNTS_FIRST, migration]);
  });

  it("sends the owner to USE-168's note first when its migration is listed", () => {
    expect(text).toContain(`USE-168's \`${COUNTS_FIRST}\` in the list means its note below goes first.`);
  });

  it("says both orders of deploy and push work, and to set the links only after the push", () => {
    expect(text).toContain("so both orders work: deploy this version before or after the push.");
    expect(text).toContain("Set the links only after the push,");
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
describe("the upgrade note for USE-189", () => {
  const heading = "## USE-189: an import leaves the day's last 10 new items for other saves";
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

  it("deploys first, then pushes, then checks", () => {
    expect(text).toContain("**Deploy this version first, then push.**");
    const steps = note.filter((line) => /^\d+\. \*\*/.test(line)).map((line) => /^\d+\. \*\*[^*]+\*\*/.exec(line)?.[0]);
    expect(steps).toEqual(["1. **Deploy this version.**", "2. **Apply it**", "3. **Check it took:**"]);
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
describe("the upgrade note for USE-47", () => {
  const heading = "## USE-47: daily encrypted backups to Backblaze B2";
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

// USE-237's migration changes nothing the app calls either, so it is merged
// first and pushed from main, as USE-168's is: never from a branch. It sorts
// just after USE-203's (see USE-203's note above), and just before USE-181's
// and USE-195's, which builds on it: until those notes are done, a push from
// main lists them together, and each note says which of the others may come
// with it. A migration sorted between them would be listed too: the test
// fails then. The check names USE-168's marker as well as its own, since the
// function keeps both.
const ROWS_FIRST = "20261222150000_deletion_rows_first.sql";

describe("the upgrade note for USE-237", () => {
  const heading = "## USE-237: an account's deletion clears the sign-in log after the account, not before";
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
describe("the upgrade note for USE-181 and USE-195", () => {
  const heading = "## USE-181 and USE-195: deleting an account no longer meets a token capture, a first setting change or stopping the account in a deadlock";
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

// USE-217's migration is merged first and pushed from main, never from a
// branch: the app it ships with looks for an id's file under all three names
// before the database starts refusing a second one.
describe("the upgrade note for USE-217", () => {
  const heading = "## USE-217: one upload id holds one file, whatever image type is sent";
  const migration = "20261223040000_one_file_per_upload_id.sql";
  const note = section(heading);
  const text = note.join("\n");

  // USE-178's and USE-115's migrations sort before this one, and USE-115's is
  // pushed from its own branch before it merges. Pushed after this one, it
  // would be older than the newest applied, and refused.
  const pushedBefore = ["20261222170000_backup_due_after_deletion.sql", "20261223000000_small_images.sql"];

  it("names its own migration, which this checkout holds, and USE-178's and USE-115's, which sort before it and are pushed first", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, ...pushedBefore]);
    expect(readdirSync(path.join(root, "supabase", "migrations"))).toContain(migration);
    for (const earlier of pushedBefore) expect(earlier < migration).toBe(true);
    expect(text).toContain("**Push it after USE-178's and USE-115's migrations.**");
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
    expect(text).toContain("never add `--include-all`");
  });

  it("checks for the marker the migration puts in file_limit_check", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    const body = sql.slice(sql.indexOf("as $$"), sql.lastIndexOf("$$;"));
    expect(body).toContain("USE-217");
    expect(text).toContain("select prosrc like '%USE-217%' from pg_proc where oid = 'private.file_limit_check()'::regprocedure;");
  });
});

// USE-178's migration changes what backup.accounts() answers, and the run
// reads it with select *, so the app on main works with either version. It is
// merged first and pushed from main, as USE-99's is: never from a branch. It
// sorts just after USE-181's and USE-195's, and neither needs the other
// first: until that note is done, a push from main lists the two together.
const BACKUP_DUE = "20261222170000_backup_due_after_deletion.sql";

describe("the upgrade note for USE-178", () => {
  const heading = "## USE-178: a restore keeps what was deleted before the last backup run";
  const migration = BACKUP_DUE;
  const note = section(heading);
  const text = note.join("\n");

  it("names its own migration, and USE-181's and USE-195's, the one before, which this checkout holds just before it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, ROWS_FIRST]);
    expect(nextToEachOther(ROWS_FIRST, migration)).toEqual([ROWS_FIRST, migration]);
  });

  it("says USE-181's and USE-195's migration may be listed before its own, that both can go in one push, and to answer no to any other", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-181 and USE-195 note's \`${ROWS_FIRST}\` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 3 of that note too.`,
    );
    expect(text).not.toContain("should list exactly one migration");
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
    expect(text).toContain("never add `--include-all`");
  });

  it("checks it took by the column the migration adds to backup.accounts()", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql).toContain("returns table (user_id uuid, departed boolean, checked_at timestamptz, deleted_at timestamptz)");
    expect(text).toContain("select 'deleted_at' = any (proargnames) as applied from pg_proc where oid = 'backup.accounts()'::regprocedure;");
    expect(text).toContain("gives `true`.");
  });
});

// USE-228's migration adds a trigger on the sign-in service's own table and
// changes nothing the app calls, so it is merged first and pushed from main,
// as USE-178's is. It sorts just after USE-217's, and neither needs the other
// first: until that note is done, a push from main lists the two together. The
// check reads the trigger itself, enabled as a migration makes it.
const ONE_FILE_PER_ID = "20261223040000_one_file_per_upload_id.sql";
const TAKES_ACCOUNT_FIRST = "20261223050000_confirm_takes_account_first.sql";

describe("the upgrade note for USE-228", () => {
  const heading = "## USE-228: deleting an account and confirming an authenticator app at the same moment no longer deadlock";
  const migration = TAKES_ACCOUNT_FIRST;
  const note = section(heading);
  const text = note.join("\n");

  it("names its own migration, and USE-217's, the one before, which this checkout holds just before it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, ONE_FILE_PER_ID]);
    expect(nextToEachOther(ONE_FILE_PER_ID, migration)).toEqual([ONE_FILE_PER_ID, migration]);
  });

  it("says the migration before may be listed with its own, that both can go in one push, and to answer no to any other", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-217 note's \`${ONE_FILE_PER_ID}\` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 3 of that note too.`,
    );
    expect(text).toContain("If it lists any other migration, answer no.");
  });

  it("merges first, then pushes once from an up-to-date main, never from a branch, and stops if the trigger is refused", () => {
    expect(text).toContain("**Merge first, then push from `main`.**");
    const lines = shellBlocks(note).flat();
    expect(lines).toEqual(["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]);
    expect(text).not.toMatch(/origin\/use-\d+/);
    expect(text).toContain("If the hosted project refuses the trigger, tell the team.");
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("run none of the commands it suggests");
    expect(text).toContain("supabase migration repair");
    expect(text).toContain("never add `--include-all`");
  });

  it("checks for the trigger the migration makes, on the table it names, enabled", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql).toContain("create trigger confirm_takes_account_first\n  before update of verified_at on auth.mfa_challenges\n");
    expect(text).toContain(
      "select count(*) from pg_trigger where tgrelid = 'auth.mfa_challenges'::regclass and tgname = 'confirm_takes_account_first' and tgenabled = 'O';",
    );
    expect(text).toContain("gives `1`.");
  });
});

// USE-265's migration is merged first and pushed from main too. It sorts just
// after USE-228's, and neither needs the other first: until that note is done,
// a push from main lists the two together.
const STOPPED_ACCOUNT_CHECKS = "20261223060000_stopped_account_checks.sql";

describe("the upgrade note for USE-265", () => {
  const heading = "## USE-265: a stopped account is refused at every request and every capture";
  const migration = STOPPED_ACCOUNT_CHECKS;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just above USE-228's note", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    const at = notes.indexOf(heading);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(notes.slice(at, at + 2)).toEqual([heading, "## USE-228: deleting an account and confirming an authenticator app at the same moment no longer deadlock"]);
  });

  it("names its own migration, and USE-228's, the one before, which this checkout holds just before it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, TAKES_ACCOUNT_FIRST]);
    expect(nextToEachOther(TAKES_ACCOUNT_FIRST, migration)).toEqual([TAKES_ACCOUNT_FIRST, migration]);
  });

  it("says the migration before may be listed with its own, that both can go in one push, and to answer no to any other", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-228 note's \`${TAKES_ACCOUNT_FIRST}\` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 3 of that note too.`,
    );
    expect(text).toContain("If it lists any other migration, answer no.");
  });

  it("merges first, then pushes once from an up-to-date main, never from a branch", () => {
    expect(text).toContain("**Merge first, then push from `main`.**");
    const lines = shellBlocks(note).flat();
    expect(lines).toEqual(["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]);
    expect(text).not.toMatch(/origin\/use-\d+/);
  });
});

// USE-236's migration adds a trigger on the sign-in service's own table and
// changes nothing the app calls, so it is merged first and pushed from main,
// as USE-228's is. It sorts just after USE-265's, and neither needs the other
// first: until that note is done, a push from main lists the two together. The
// check reads the trigger itself, enabled as a migration makes it.
const REMOVAL_TAKES_FIRST = "20261223080000_removal_takes_account_first.sql";
const IDENTITIES_FIRST = "20261223100000_delete_account_identities_first.sql";
const SWEEP_IDENTITIES = "20261223110000_sign_up_sweep_identities.sql";
const FLOW_STATE_GUARD = "20261223120000_flow_state_account_exists.sql";
const PLAIN_ADDRESS = "20261223130000_plain_address.sql";
const REMOVE_AUTHENTICATOR = "20261223140000_remove_authenticator.sql";
const STOP_IN_ORDER = "20261223150000_stop_in_deletion_order.sql";
const STATUS_REQUESTS = "20261223170000_status_requests.sql";
const SHARED_TITLE = "20261223180000_shared_title.sql";
const SHARED_TITLE_HEADING = "## USE-209: a shared link whose page can't be read keeps the title the sharing app sent";

describe("the upgrade note for USE-236", () => {
  const heading = "## USE-236: removing an authenticator app at the moment its account is deleted no longer deadlocks";
  const migration = REMOVAL_TAKES_FIRST;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just above USE-265's note", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    const at = notes.indexOf(heading);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(notes.slice(at, at + 2)).toEqual([heading, "## USE-265: a stopped account is refused at every request and every capture"]);
  });

  it("names its own migration, USE-265's, the one before, and USE-243's, the next, which this checkout holds in that order", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, STOPPED_ACCOUNT_CHECKS, IDENTITIES_FIRST]);
    expect(nextToEachOther(STOPPED_ACCOUNT_CHECKS, migration)).toEqual([STOPPED_ACCOUNT_CHECKS, migration]);
    expect(nextToEachOther(migration, IDENTITIES_FIRST)).toEqual([migration, IDENTITIES_FIRST]);
  });

  it("says the migration before may be listed with its own, that both can go in one push, to answer no to any other, and to push USE-243's from its note, after its check", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-265 note's \`${STOPPED_ACCOUNT_CHECKS}\` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 3 of that note too. If the USE-243 note above isn't done yet, its \`${IDENTITIES_FIRST}\` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.`,
    );
    expect(text).toContain("If it lists any other migration, answer no.");
  });

  it("merges first, then pushes once from an up-to-date main, never from a branch, and stops if the trigger is refused", () => {
    expect(text).toContain("**Merge first, then push from `main`.**");
    const lines = shellBlocks(note).flat();
    expect(lines).toEqual(["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]);
    expect(text).not.toMatch(/origin\/use-\d+/);
    expect(text).toContain("If the hosted project refuses the trigger, tell the team.");
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("run none of the commands it suggests");
    expect(text).toContain("supabase migration repair");
    expect(text).toContain("never add `--include-all`");
  });

  it("checks for the trigger the migration makes, on the table it names, enabled", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql).toContain("create trigger removal_takes_account_first\n  before delete on auth.mfa_factors\n");
    expect(text).toContain(
      "select count(*) from pg_trigger where tgrelid = 'auth.mfa_factors'::regclass and tgname = 'removal_takes_account_first' and tgenabled = 'O';",
    );
    expect(text).toContain("gives `1`.");
  });

  // The lost-app SQL now fails at once during that account's deletion, where
  // it could deadlock before, and the README says what to do then. Since
  // USE-300 that is the function's own step 1, the one way left.
  it("points the owner to the lost-app section, which quotes the lock error and says what to do", () => {
    expect(text).toContain('If step 1 of "If you lose your authenticator app" fails with a lock error, the account is being deleted at that moment: that section says what to do.');
    const lost = section("### If you lose your authenticator app").join("\n");
    expect(lost).toContain(
      'If it stops with `could not obtain lock on row in relation "users"`, the account is being deleted at that moment: run it again, and it answers `not_found` once the deletion is done.',
    );
  });
});

// USE-242's migration adds a trigger on the sign-in service's own table and
// changes nothing the app calls, so it is merged first and pushed from main,
// as USE-236's is. It sorts just after USE-245's. Making the trigger needs a
// grant on the service's table that the hosted project has, but a new
// project might not, so the note checks it before the push, and USE-245's
// note sends the owner here rather than taking this one along. A trigger
// that broke Google sign-in would show only on the live app, so the note has
// the owner sign in with Google once and says how to take the trigger away.
describe("the upgrade note for USE-242", () => {
  const heading = "## USE-242: a Google sign-in that comes back as its account is deleted leaves nothing of the account behind";
  const migration = FLOW_STATE_GUARD;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just above USE-245's note", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    const at = notes.indexOf(heading);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(notes.slice(at, at + 2)).toEqual([heading, "## USE-245: removing a sign-up nobody claimed no longer deadlocks with a Google sign-in coming back for it"]);
  });

  it("names its own migration, USE-245's, the one before, and USE-301's, the next, which this checkout holds in that order", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, SWEEP_IDENTITIES, PLAIN_ADDRESS]);
    expect(nextToEachOther(SWEEP_IDENTITIES, migration)).toEqual([SWEEP_IDENTITIES, migration]);
    expect(nextToEachOther(migration, PLAIN_ADDRESS)).toEqual([migration, PLAIN_ADDRESS]);
  });

  it("checks the grant the trigger needs before the push, and stops if it is missing", () => {
    const steps = text.split("\n");
    const check = steps.findIndex((line) => line.startsWith("2. **Check the database may add the trigger,**"));
    const push = steps.findIndex((line) => line.startsWith("3. **Push, from `main`,**"));
    expect(check).toBeGreaterThan(-1);
    expect(push).toBeGreaterThan(check);
    expect(text).toContain("select has_table_privilege('postgres', 'auth.flow_state', 'TRIGGER') as can_add;");
    expect(text).toContain("gives `true`. If it gives `false`, don't push: the push would stop at this migration. Tell the team. If the USE-245 note below isn't done yet, run its step 2 check now too.");
  });

  it("says the migration before may be listed with its own, that both can go in one push, to answer no to any other, and to push USE-301's from its note", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-245 note's \`${SWEEP_IDENTITIES}\` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 4 of that note too. If the USE-301 note above isn't done yet, its \`${PLAIN_ADDRESS}\` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.`,
    );
    expect(text).toContain("If it lists any other migration, answer no.");
  });

  it("merges first, then pushes once from an up-to-date main, never from a branch, and stops if the trigger is refused", () => {
    expect(text).toContain("**Merge first, then push from `main`.**");
    const lines = shellBlocks(note).flat();
    expect(lines).toEqual(["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]);
    expect(text).not.toMatch(/origin\/use-\d+/);
    expect(text).toContain("If the hosted project refuses the trigger, tell the team.");
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("run none of the commands it suggests");
    expect(text).toContain("supabase migration repair");
    expect(text).toContain("never add `--include-all`");
  });

  it("checks for the trigger the migration makes, on the table it names, enabled", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql).toContain("create trigger flow_state_account_exists\n  before insert or update on auth.flow_state\n");
    expect(text).toContain(
      "select count(*) from pg_trigger where tgrelid = 'auth.flow_state'::regclass and tgname = 'flow_state_account_exists' and tgenabled = 'O';",
    );
    expect(text).toContain("gives `1`.");
  });

  it("has the owner sign in with Google once, and says how to take the trigger away, with the migration's own rollback, if the trigger stops it", () => {
    expect(text).toContain("5. **Check Google sign-in still works,** if you have set up \"Continue with Google\": do step 1 of health check 19 once, with your own account.");
    expect(text).toContain("look for `flow_state_account_missing` at that time");
    const rollback = "drop trigger flow_state_account_exists on auth.flow_state;\ndrop function private.flow_state_account_exists();";
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql).toContain(`-- Rollback:\n--   ${rollback.replace("\n", "\n--   ")}\n`);
    expect(text).toContain(`     \`\`\`sql\n     ${rollback.replace("\n", "\n     ")}\n     \`\`\``);
    expect(sql).toContain("raise exception 'flow_state_account_missing'");
    // If the project ever stops letting postgres drop the trigger, the owner empties the function instead (tests/db/flow-state-guard.test.ts runs this line).
    expect(text).toContain("through its `supautils.drop_trigger_grants` setting");
    expect(text).toContain(
      "     ```sql\n     create or replace function private.flow_state_account_exists() returns trigger language plpgsql set search_path = '' as $$ begin return new; end $$;\n     ```",
    );
  });

  it("says, dated, that Google sign-in was off on the live app, and that while it is the Google check waits for health check 19, which names the sign to take the trigger away", () => {
    expect(text).toContain(
      "   - **If Google sign-in is still off when you push,** as it was on the live app on 24 December 2026 (USE-119), there is nothing to sign in with yet: tell the team it is applied. The Google check comes when you turn Google on. \"Continue with Google (optional)\" step 10 runs health check 19, and its step 1 names `flow_state_account_missing` in the project's Auth logs as the sign to take the trigger away with the statements below.\n",
    );
    const steps = text.split("\n");
    const off = steps.findIndex((line) => line.startsWith("   - **If Google sign-in is still off when you push,**"));
    const removal = steps.indexOf("     drop trigger flow_state_account_exists on auth.flow_state;");
    expect(off).toBeGreaterThan(steps.findIndex((line) => line.startsWith("5. **Check Google sign-in still works,**")));
    expect(removal).toBeGreaterThan(off);
    expect(section("### Continue with Google (optional)")).toContain("10. **Check it,** as health check 19 below.");
    const checks = section("### After deploying: health checks");
    const start = checks.findIndex((line) => line.startsWith("19. **Continue with Google**"));
    const end = checks.findIndex((line) => line.startsWith("20. "));
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const first = checks.slice(start, end).filter((line) => line.startsWith("    1. "));
    expect(first).toHaveLength(1);
    expect(first[0]).toContain(
      "show `flow_state_account_missing` at that time, the USE-242 trigger stopped it: take the trigger away with the statements in step 5 of the USE-242 [upgrade note](docs/UPGRADE_NOTES.md), as that step says, and tell the team.",
    );
  });
});

// USE-222's migration adds one function, which only the owner runs, from the
// SQL Editor, and changes nothing the app calls, so it is merged first and
// pushed from main, as USE-301's is. It sorts just after USE-301's, and until
// that note is done a push from main lists the two together, with USE-242's
// before them if that note isn't done either. Its check changes nothing, and
// gives the tables the function's deletes reach as one line, which the local
// stack's catalog gives too (tests/db/delete-account.test.ts, P2).
describe("the upgrade note for USE-222", () => {
  const heading = "## USE-222: you remove a lost authenticator app by typing the account's address";
  const migration = REMOVE_AUTHENTICATOR;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just below USE-262's note, and just above USE-301's", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    const at = notes.indexOf(heading);
    expect(notes.slice(at - 1, at + 2)).toEqual([
      "## USE-262: stopping an account completes on its first run",
      heading,
      "## USE-301: deleting, stopping or restarting an account refuses an address that isn't plain",
    ]);
  });

  it("names its own migration, USE-301's and USE-242's, the two before, and USE-262's, the next, which this checkout holds in that order", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, PLAIN_ADDRESS, FLOW_STATE_GUARD, STOP_IN_ORDER]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([FLOW_STATE_GUARD, PLAIN_ADDRESS, migration]);
    expect(nextToEachOther(migration, STOP_IN_ORDER)).toEqual([migration, STOP_IN_ORDER]);
  });

  it("runs USE-242's grant check before the push when that note isn't done, says the two migrations before may be listed with its own, each note's later steps done after, and to push USE-262's from its note", () => {
    expect(text).toContain("2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. If the USE-242 note below isn't done yet, run its step 2 check first.");
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-301 note's \`${PLAIN_ADDRESS}\` before it if that note below isn't done yet, and the USE-242 note's \`${FLOW_STATE_GUARD}\` before both if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: step 3 of USE-301's, and steps 4 and 5 of USE-242's. If the USE-262 note above isn't done yet, its \`${STOP_IN_ORDER}\` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.`,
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
    expect(text).toContain("never add `--include-all`");
  });

  it("checks, changing nothing, the function's answer, the rights it needs, that no API role may run it, and the tables its deletes reach, exactly as the local stack has them", () => {
    const [check] = sqlBlocks(note);
    const statement = check.join(" ");
    expect(statement).toContain("select private.remove_authenticator('nobody@example.invalid') as answer,");
    for (const table of ["auth.users", "auth.mfa_factors", "auth.mfa_challenges", "auth.sessions", "auth.refresh_tokens", "auth.mfa_amr_claims"]) expect(statement).toContain(`'${table}'`);
    expect(statement).toContain("has_table_privilege('auth.mfa_factors', 'delete') and has_table_privilege('auth.sessions', 'delete') as can_remove,");
    expect(statement).toContain("from unnest(array['anon', 'authenticated', 'service_role', 'supabase_auth_admin']) r) as api_can_run,");
    expect(statement).toMatch(/ as tables_it_reaches;$/);
    // No statement in it changes anything: one query, and the function's not_found.
    expect(statement).not.toMatch(/\b(insert|update|delete)\s+(into|from|auth|public|private)\b/i);
    expect(text).toContain("gives `not_found`, `true` and `false`, and for `tables_it_reaches` exactly:");
    expect(note).toContain(`   \`${TABLES_IT_REACHES}\``);
    expect(text).toContain("If any of the four differs, tell the team, and remove no authenticator app until the team says. Otherwise tell the team it is applied.");
  });

  it("names the function the migration makes, with no grant, and how to take it away", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql).toMatch(/^create function private\.remove_authenticator\(p_email text\)$/m);
    expect(sql.split("\n").filter((line) => /^(?:grant|revoke)\b/.test(line))).toEqual([
      "revoke all on function private.remove_authenticator(text) from public, anon, authenticated, service_role;",
    ]);
    expect(sql).toContain("--   drop function private.remove_authenticator(text);");
    expect(text).toContain("- **Rolling it back:** `drop function private.remove_authenticator(text);` in the SQL Editor. After it, remove no authenticator app until the team says.");
  });

  // USE-300: the owner has done this note, so the statements by id are gone,
  // and nothing in it sends the owner to them.
  it("says to remove no authenticator app until the push, and the function is the one way it names", () => {
    expect(text).toContain("Until the push, the project has no `private.remove_authenticator`: remove no authenticator app until the push is done.");
    expect(text).toContain(
      '- **What changes now.** Nothing anyone sees. A lost authenticator app is removed by the account\'s address, with the function in step 1 of "If you lose your authenticator app". It never waits for a lock:',
    );
    expect(text).not.toMatch(/two statements|statements by id|statements under step 1/);
  });
});

// USE-301's migration adds the one check of an address and has the owner's
// three functions that take one call it. Nothing the app calls changes, so it
// is merged first and pushed from main, as USE-242's is. It sorts just after
// USE-242's, whose grant check comes before any push that takes it, so this
// note sends the owner to that check first. Its own check reads each
// function's USE-301 marker, so it gives four true only once all four are in.
describe("the upgrade note for USE-301", () => {
  const heading = "## USE-301: deleting, stopping or restarting an account refuses an address that isn't plain";
  const migration = PLAIN_ADDRESS;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just below USE-222's note, and above USE-242's but for notes with none", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    const at = notes.indexOf(heading);
    expect(at).toBeGreaterThan(0);
    expect(notes[at - 1]).toBe("## USE-222: you remove a lost authenticator app by typing the account's address");
    const next = notes.indexOf("## USE-242: a Google sign-in that comes back as its account is deleted leaves nothing of the account behind");
    expect(next).toBeGreaterThan(at);
    for (const between of notes.slice(at + 1, next)) expect(section(between).join("\n"), between).not.toMatch(/\b\d{14}_[a-z0-9_]+\.sql\b/);
  });

  it("names its own migration, USE-242's, the one before, and USE-222's, the next, which this checkout holds in that order", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, FLOW_STATE_GUARD, REMOVE_AUTHENTICATOR]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([FLOW_STATE_GUARD, migration]);
    expect(nextToEachOther(migration, REMOVE_AUTHENTICATOR)).toEqual([migration, REMOVE_AUTHENTICATOR]);
  });

  it("runs USE-242's grant check before the push when that note isn't done, says the migration before may be listed with its own, and to push USE-222's from its note", () => {
    expect(text).toContain("2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. If the USE-242 note below isn't done yet, run its step 2 check first.");
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-242 note's \`${FLOW_STATE_GUARD}\` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do steps 4 and 5 of that note too. If the USE-222 note above isn't done yet, its \`${REMOVE_AUTHENTICATOR}\` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.`,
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
    expect(text).toContain("never add `--include-all`");
  });

  it("checks that each of the three functions has the check and that the check exists, from the markers the migration puts in their bodies", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    const [check] = sqlBlocks(note);
    expect(check).toEqual([
      "select d.prosrc like '%USE-301%' as delete_checks, s.prosrc like '%USE-301%' as stop_checks, r.prosrc like '%USE-301%' as restart_checks, to_regprocedure('private.plain_address(text)') is not null as check_exists from pg_proc d, pg_proc s, pg_proc r where d.oid = 'private.delete_account(text)'::regprocedure and s.oid = 'private.stop_account(text)'::regprocedure and r.oid = 'private.restart_account(text)'::regprocedure;",
    ]);
    expect(text).toContain("gives `true` four times. Tell the team it is applied.");
    for (const name of ["private.delete_account", "private.stop_account", "private.restart_account"]) {
      const start = sql.search(new RegExp(`^create or replace function ${name.replace(".", "\\.")}\\(`, "m"));
      expect(start, name).toBeGreaterThan(-1);
      const body = sql.slice(sql.indexOf("as $$", start), sql.indexOf("\n$$;", start));
      expect(body, name).toContain("-- USE-301: an address that isn't plain is refused before any lookup.");
    }
    expect(sql).toMatch(/^create function private\.plain_address\(p_email text\)$/m);
  });

  // USE-300: the owner has done this note, so step 2 has one lookup, and the
  // note points at no other.
  it("says to act on no request about an account until the push, names the one lookup of step 2, and that the older app calls nothing it changed", () => {
    expect(text).toContain("Until the push, the three functions work as before, and the project has no `private.plain_address`: act on no request about an account until the push is done.");
    expect(text).toContain('the lookup in step 2 of "Requests about an account" finds no row for one, so it gets email 1.');
    expect(text).not.toMatch(/first lookup|second lookup|first one in step 1/);
    expect(text).toContain("- **Rolling the app back** in Vercel after the push: keep the migration. The older app calls nothing it changed.");
  });
});

// USE-398's migration limits how fast one account can write. Either half works
// without the other, so it is merged first and pushed from main, the same day,
// in one push with USE-395's when that one isn't done yet. The note names what
// changes for people.
const RECORD_BOUNDS_HEADING = "## USE-395: every kind of record an account can add has an upper bound";
const RECORD_BOUNDS = "20261223210000_account_record_bounds.sql";

const WRITE_PACE_HEADING = "## USE-398: every account's large writes have a pace limit";
const WRITE_PACE = "20261223220000_write_pace.sql";
const NOT_ANALYZED_TITLE_HEADING = '## USE-261: a link marked "don\'t analyze" shows the title the sharing app sent, and search finds it';
const NOT_ANALYZED_TITLE = "20261223230000_shared_title_not_analyzed.sql";
const OWN_FOLDER_HEADING = "## USE-416: an upload's check reads only the account's own folder";
const OWN_FOLDER = "20261223240000_own_folder_only.sql";
const LOOSE_MEANING_HEADING = "## USE-92: an item found by meaning, and only just, says so";
const LOOSE_MEANING = "20261223250000_search_loose_meaning.sql";

describe("the upgrade note for USE-398", () => {
  const heading = WRITE_PACE_HEADING;
  const migration = WRITE_PACE;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just below USE-261's note, and just above USE-395's", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    expect(notes.slice(4, 6)).toEqual([heading, RECORD_BOUNDS_HEADING]);
  });

  it("names its own migration, and the seven before whose notes may not be done, which this checkout holds just before it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, RECORD_BOUNDS, SHARED_TITLE, STATUS_REQUESTS, STOP_IN_ORDER, REMOVE_AUTHENTICATOR, PLAIN_ADDRESS, FLOW_STATE_GUARD]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([FLOW_STATE_GUARD, PLAIN_ADDRESS, REMOVE_AUTHENTICATOR, STOP_IN_ORDER, STATUS_REQUESTS, SHARED_TITLE, RECORD_BOUNDS, migration]);
  });

  it("merges first, then pushes once from an up-to-date main the same day, never from a branch, and needs no Vercel setting", () => {
    expect(text).toContain("**Merge first, then push from `main` the same day.**");
    expect(text).toContain("If you run your own copy, push on the day you take this version, and before you open sign-ups: it adds a limit for each account.");
    expect(text).toContain("No Vercel setting is needed.");
    expect(shellBlocks(note)).toEqual([["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]]);
  });

  it("runs USE-242's grant check, holds the push as USE-262's does while that note isn't done, and says which steps of each listed note come after the push", () => {
    expect(text).toContain("If the USE-242 note below isn't done yet, run its step 2 check first.");
    expect(text).toContain(
      'If the USE-262 note below isn\'t done yet and the backup\'s check sent its `signInVersion` emails within the last day, as "The sign-in service\'s version" describes, don\'t push: tell the team, which reads the new release first.',
    );
    expect(text).toContain(
      "steps 3 and 4 of USE-395's, steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.",
    );
    expect(text).toContain("If it lists any other migration, answer no.");
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("**run none of the commands it suggests**");
    expect(text).toContain("never add `--include-all`");
  });

  it("checks the counters, the triggers and the right that is gone in one query, and says what the migration makes", () => {
    // The query is run in tests/db/write-pace.test.ts.
    expect(sqlBlocks(note)).toHaveLength(1);
    expect(text).toContain("This gives one row with `128`, `7` and `false`.");
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql.match(/^create trigger a_write_pace$/gm)).toHaveLength(7);
    expect(sql.match(/^create function /gm)).toHaveLength(4);
    expect(text).toContain("It adds 128 small counters, four functions, and one trigger on each of the six tables a signed-in person writes to, and one on the sign-in service's table of authenticator apps.");
    expect(text).toContain("it gives fourteen rows, `a_write_pace` first.");
    expect(text).toContain("a backup run says in its `\"triggers\"` field that `a_write_pace` is missing.");
  });

  it("tells someone who runs their own copy that the GraphQL extension goes", () => {
    expect(text).toContain("the migration removes the `pg_graphql` extension if your project has it, because Tuckaway doesn't use it.");
    expect(readFileSync(path.join(root, "supabase", "migrations", migration), "utf8")).toContain("drop extension if exists pg_graphql;");
  });
});

// USE-409's migration adds one function that the sign-in service runs only once
// a setting is on, which the owner turns on by hand. On without the function,
// nobody can sign in. So the order matters more here than in any other note.
describe("the upgrade note for USE-409", () => {
  const heading = "## USE-409: a session holds only what the app reads from it";
  const migration = "20261224000000_short_session.sql";
  const note = section(heading);
  const text = note.join("\n");
  /** The note's numbered steps, each with its number and its text to the next step or the bullets after the last. */
  const steps = [...text.matchAll(/^(\d+)\. (.*?)(?=^\d+\. |^- |(?![\s\S]))/gms)].map((match) => ({ number: Number(match[1]), text: match[2] }));

  it("is the newest note, just above USE-92's", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    expect(notes.slice(0, 2)).toEqual([heading, LOOSE_MEANING_HEADING]);
  });

  it("names its own migration, and the eleven before whose notes may not be done, which this checkout holds just before it", () => {
    const before = [LOOSE_MEANING, OWN_FOLDER, NOT_ANALYZED_TITLE, WRITE_PACE, RECORD_BOUNDS, SHARED_TITLE, STATUS_REQUESTS, STOP_IN_ORDER, REMOVE_AUTHENTICATOR, PLAIN_ADDRESS, FLOW_STATE_GUARD];
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, ...before]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([...before.toReversed(), migration]);
  });

  it("merges, pushes once from an up-to-date main, checks the function, turns the setting on, and signs in once, in that order", () => {
    expect(steps.map(({ number }) => number)).toEqual([1, 2, 3, 4, 5]);
    expect(steps.map(({ text: step }) => /^\*\*(.*?)\*\*/.exec(step)?.[1])).toEqual(["Merge.", "Push, from `main`,", "Check that the function is ready,", "Turn the setting on.", "Sign in once."]);
    expect(text).toContain("**Merge first, then push from `main`, then turn the setting on: never the setting before the push.** While the setting is on and the function is missing or fails, nobody can sign in.");
    expect(text).toContain("There is no hurry for this one: until the setting is on, everything works as before. A note below that isn't done yet keeps its own day.");
    expect(text).toContain("No Vercel setting is needed.");
    expect(shellBlocks(note)).toEqual([["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]]);
    // Nothing before step 4 tells anyone to turn it on.
    const beforeIt = text.slice(0, text.indexOf("4. **Turn the setting on.**"));
    expect(beforeIt).not.toContain("Authentication > Hooks");
    expect(beforeIt).toContain("On anything else, or an error that the function does not exist, stop here: leave the setting off and tell the team.");
  });

  it("runs USE-242's grant check, holds the push as USE-262's does while that note isn't done, and says which steps of each listed note come after the push", () => {
    expect(text).toContain("If the USE-242 note below isn't done yet, run its step 2 check first.");
    expect(text).toContain(
      'If the USE-262 note below isn\'t done yet and the backup\'s check sent its `signInVersion` emails within the last day, as "The sign-in service\'s version" describes, don\'t push: tell the team, which reads the new release first.',
    );
    expect(text).toContain(
      "do its note's steps after the push too, but for USE-416's, which has none: step 3 of USE-92's, steps 3 and 4 of USE-261's, step 3 of USE-398's, steps 3 and 4 of USE-395's, steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.",
    );
    expect(text).toContain("If it lists any other migration, answer no.");
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("**run none of the commands it suggests**");
    expect(text).toContain("never add `--include-all`");
  });

  it("checks that the function is ready with the README's own line, before the setting", () => {
    // The line is run in tests/db/short-session.test.ts, also with the function missing, failing or out of the service's reach.
    expect(sqlBlocks(note)).toHaveLength(1);
    expect(sqlBlocks(note)[0]).toHaveLength(1);
    expect(sqlBlocks(note)[0][0]).toMatch(/^select has_schema_privilege\('supabase_auth_admin', .* as ready;$/);
    expect(readme.filter((line) => line === sqlBlocks(note)[0][0])).toHaveLength(1);
    expect(steps[2].text).toContain("gives `true`.");
  });

  it("ends with a sign-in in a private window while the other browser stays signed in, and the way back at once if it fails", () => {
    const last = steps.at(-1)!.text;
    expect(last).toContain("Leave the browser you are signed in with open. In a private window, sign in with an email code.");
    expect(last).toContain("If it fails, turn the setting off again at once, as the next point says, and tell the team.");
    expect(text.slice(text.indexOf(last) + last.length)).toMatch(/^\s*- \*\*To turn it off again:\*\* under Authentication > Hooks, .*"Edit hook", turn its switch off and press "Update hook"\. .*\*\*Don't choose "Delete hook":\*\*/);
  });

  it("says where the lines are that undo \"Delete hook\"", () => {
    expect(text).toContain('If it was pressed, "The session hook" in the README has the three lines that give it back.');
    expect(readme.some((line) => line.startsWith("**The session hook** (USE-409)."))).toBe(true);
  });

  it("says what a local stack needs, and that a restored project starts with the setting off", () => {
    expect(text).toContain("After you update your checkout, run `pnpm db:reset` before you sign in there");
    expect(text).toContain("The setting isn't in a backup, and a new project starts with it off.");
  });
});

// USE-92's migration adds a mark to what search says of a row. The app before
// it leaves the mark out, and the app with it shows every row as before until
// the mark is there, so it is merged first and can wait for the next push.
describe("the upgrade note for USE-92", () => {
  const heading = LOOSE_MEANING_HEADING;
  const migration = LOOSE_MEANING;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just below USE-409's note, the newest, and just above USE-416's", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    expect(notes.slice(1, 3)).toEqual([heading, OWN_FOLDER_HEADING]);
  });

  it("names its own migration, and the ten before whose notes may not be done, which this checkout holds just before it", () => {
    const before = [OWN_FOLDER, NOT_ANALYZED_TITLE, WRITE_PACE, RECORD_BOUNDS, SHARED_TITLE, STATUS_REQUESTS, STOP_IN_ORDER, REMOVE_AUTHENTICATOR, PLAIN_ADDRESS, FLOW_STATE_GUARD];
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, ...before]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([...before.toReversed(), migration]);
  });

  it("merges first, then pushes once from an up-to-date main, never from a branch, in no hurry, and needs no Vercel setting", () => {
    expect(text).toContain("**Merge first, then push from `main`.** There is no hurry for this one: until the push, search works and reads as before, so it can wait for your next push. A note below that isn't done yet keeps its own day.");
    expect(text).toContain("No Vercel setting is needed.");
    expect(shellBlocks(note)).toEqual([["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]]);
  });

  it("runs USE-242's grant check, holds the push as USE-262's does while that note isn't done, and says which steps of each listed note come after the push", () => {
    expect(text).toContain("If the USE-242 note below isn't done yet, run its step 2 check first.");
    expect(text).toContain(
      'If the USE-262 note below isn\'t done yet and the backup\'s check sent its `signInVersion` emails within the last day, as "The sign-in service\'s version" describes, don\'t push: tell the team, which reads the new release first.',
    );
    expect(text).toContain(
      "do its note's steps after the push too, but for USE-416's, which has none: steps 3 and 4 of USE-261's, step 3 of USE-398's, steps 3 and 4 of USE-395's, steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.",
    );
    expect(text).toContain("If it lists any other migration, answer no.");
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("**run none of the commands it suggests**");
    expect(text).toContain("never add `--include-all`");
  });

  it("checks for the mark that only this migration's body adds", () => {
    // The query is run in tests/db/search-ranking.test.ts.
    expect(sqlBlocks(note)).toEqual([["select count(*) from pg_proc where proname = 'search_sealed_items' and prosrc like '%then ''loose'' end%';"]]);
    const body = (file: string) => functionBody(readFileSync(path.join(root, "supabase", "migrations", file), "utf8"), "public.search_sealed_items");
    expect(body(migration)).toContain("then 'loose' end");
    // Before the push it isn't there, so the check can't pass early.
    expect(body(NOT_ANALYZED_TITLE)).not.toContain("loose");
  });

  it("gives the app's own words for what changes, and the settings it goes by", () => {
    for (const words of ['"Might be similar in meaning"', '"Similar in meaning"', '"No close matches"']) expect(text).toContain(words);
    expect(text).toContain("halfway between `SEARCH_MIN_SIMILARITY` and `SEARCH_STRONG_SIMILARITY`, 0.375 at the defaults, and has no setting of its own");
  });
});

// USE-416's migration changes only how two functions read, so it is merged
// first and can wait for the next push from main. Nothing is left to check
// after it.
describe("the upgrade note for USE-416", () => {
  const heading = OWN_FOLDER_HEADING;
  const migration = OWN_FOLDER;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just below USE-92's note and just above USE-261's", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    expect(notes.slice(2, 4)).toEqual([heading, NOT_ANALYZED_TITLE_HEADING]);
  });

  it("names its own migration, and the nine before whose notes may not be done, which this checkout holds just before it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, NOT_ANALYZED_TITLE, WRITE_PACE, RECORD_BOUNDS, SHARED_TITLE, STATUS_REQUESTS, STOP_IN_ORDER, REMOVE_AUTHENTICATOR, PLAIN_ADDRESS, FLOW_STATE_GUARD]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([FLOW_STATE_GUARD, PLAIN_ADDRESS, REMOVE_AUTHENTICATOR, STOP_IN_ORDER, STATUS_REQUESTS, SHARED_TITLE, RECORD_BOUNDS, WRITE_PACE, NOT_ANALYZED_TITLE, migration]);
  });

  it("merges first, then pushes once from an up-to-date main, never from a branch, in no hurry, and needs no Vercel setting", () => {
    expect(text).toContain("**Merge first, then push from `main`.** There is no hurry for this one: until the push, the app works as before, so it can wait for your next push. A note below that isn't done yet keeps its own day.");
    expect(text).toContain("No Vercel setting is needed.");
    expect(shellBlocks(note)).toEqual([["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]]);
  });

  it("runs USE-242's grant check, holds the push as USE-262's does while that note isn't done, and says which steps of each listed note come after the push", () => {
    expect(text).toContain("If the USE-242 note below isn't done yet, run its step 2 check first.");
    expect(text).toContain(
      'If the USE-262 note below isn\'t done yet and the backup\'s check sent its `signInVersion` emails within the last day, as "The sign-in service\'s version" describes, don\'t push: tell the team, which reads the new release first.',
    );
    expect(text).toContain(
      "steps 3 and 4 of USE-261's, step 3 of USE-398's, steps 3 and 4 of USE-395's, steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.",
    );
    expect(text).toContain("If it lists any other migration, answer no.");
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("**run none of the commands it suggests**");
    expect(text).toContain("never add `--include-all`");
  });

  it("names the two functions the migration replaces, and has no check of its own", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(sql.match(/^create or replace function \S+(?=\()/gm)).toEqual(["create or replace function private.folder_bytes", "create or replace function private.folder_files"]);
    expect(text).toContain("It replaces two functions, `private.folder_bytes` and `private.folder_files`,");
    expect(text).toContain("3. **Nothing to check** after it: the health checks stay as they are.");
    expect(sqlBlocks(note)).toEqual([]);
  });
});

// USE-261's migration changes one condition of the search. The app shows such
// a link's title from the deploy on, so it is merged first and pushed from
// main straight after: nobody then finds a link by words it doesn't show.
describe("the upgrade note for USE-261", () => {
  const heading = NOT_ANALYZED_TITLE_HEADING;
  const migration = NOT_ANALYZED_TITLE;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just below USE-416's note, and just above USE-398's", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    expect(notes.slice(3, 5)).toEqual([heading, WRITE_PACE_HEADING]);
  });

  it("names its own migration, and the eight before whose notes may not be done, which this checkout holds just before it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, WRITE_PACE, RECORD_BOUNDS, SHARED_TITLE, STATUS_REQUESTS, STOP_IN_ORDER, REMOVE_AUTHENTICATOR, PLAIN_ADDRESS, FLOW_STATE_GUARD]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([FLOW_STATE_GUARD, PLAIN_ADDRESS, REMOVE_AUTHENTICATOR, STOP_IN_ORDER, STATUS_REQUESTS, SHARED_TITLE, RECORD_BOUNDS, WRITE_PACE, migration]);
  });

  it("has someone who runs their own copy change their privacy policy before the deploy", () => {
    const first = note.filter((line) => line !== "")[0];
    expect(first).toMatch(/^\*\*Before the deploy: the privacy policy\.\*\* /);
    expect(first).toContain("For the project's own app, the policy has said so since 30 December 2026.");
    expect(first).toMatch(/say there first that such a link is shown and found by that title too\. Then set `TERMS_VERSION` to the later of your two pages' dates, and deploy this version\.$/);
  });

  it("merges first, then pushes once from an up-to-date main straight after the deploy, never from a branch", () => {
    expect(text).toContain("**Merge first, then push from `main` straight after the deploy.**");
    expect(shellBlocks(note)).toEqual([["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]]);
  });

  it("runs USE-242's grant check, holds the push as USE-262's does while that note isn't done, and says which steps of each listed note come after the push", () => {
    expect(text).toContain("If the USE-242 note below isn't done yet, run its step 2 check first.");
    expect(text).toContain(
      'If the USE-262 note below isn\'t done yet and the backup\'s check sent its `signInVersion` emails within the last day, as "The sign-in service\'s version" describes, don\'t push: tell the team, which reads the new release first.',
    );
    expect(text).toContain(
      "step 3 of USE-398's, steps 3 and 4 of USE-395's, steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.",
    );
    expect(text).toContain("If it lists any other migration, answer no.");
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("**run none of the commands it suggests**");
    expect(text).toContain("never add `--include-all`");
  });

  it("checks for the one condition that only this migration's body holds, then runs the health check that has its new steps", () => {
    // The query is run in tests/db/shared-title.test.ts.
    expect(sqlBlocks(note)).toEqual([["select count(*) from pg_proc where proname = 'search_sealed_items' and prosrc like '%i.skip_ai and i.status = ''ready''%';"]]);
    const body = (file: string) => functionBody(readFileSync(path.join(root, "supabase", "migrations", file), "utf8"), "public.search_sealed_items");
    expect(body(migration)).toContain("i.skip_ai and i.status = 'ready'");
    // Before the push it isn't there, so the check can't pass early.
    expect(body(SHARED_TITLE)).not.toContain("i.skip_ai and i.status = 'ready'");
    expect(text).toContain("**Then run health check 51,** whose steps 5 and 6 are new.");
    const check = readme.slice(readme.findIndex((line) => line.startsWith("51. "))).slice(0, 9).join("\n");
    expect(check).toContain('5. Turn "Don\'t analyze new items" on');
    expect(check).toContain('6. Turn the setting off and press "Analyze this"');
  });
});

// USE-395's migration bounds what one account can keep. The app before it
// works on the new database and the new app on the old one, so it is merged
// first and pushed from main, the same day: until the push the trigger check
// of a backup run says that two triggers differ. It sorts after USE-209's, so
// a push from main lists every migration before it whose note isn't done. The
// note names what changes for people.
describe("the upgrade note for USE-395", () => {
  const heading = RECORD_BOUNDS_HEADING;
  const migration = RECORD_BOUNDS;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just below USE-398's note, and just above USE-209's", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    expect(notes.slice(5, 7)).toEqual([heading, SHARED_TITLE_HEADING]);
  });

  it("names its own migration, and the six before whose notes may not be done, which this checkout holds just before it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, SHARED_TITLE, STATUS_REQUESTS, STOP_IN_ORDER, REMOVE_AUTHENTICATOR, PLAIN_ADDRESS, FLOW_STATE_GUARD]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([FLOW_STATE_GUARD, PLAIN_ADDRESS, REMOVE_AUTHENTICATOR, STOP_IN_ORDER, STATUS_REQUESTS, SHARED_TITLE, migration]);
  });

  it("merges first, then pushes once from an up-to-date main the same day, never from a branch, and needs no Vercel setting", () => {
    expect(text).toContain("**Merge first, then push from `main` the same day.**");
    expect(text).toContain("If you run your own copy, push on the day you take this version, and before you open sign-ups.");
    expect(text).toContain("No Vercel setting is needed.");
    expect(shellBlocks(note)).toEqual([["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]]);
  });

  it("runs USE-242's grant check, holds the push as USE-262's does while that note isn't done, and says which steps of each listed note come after the push", () => {
    expect(text).toContain("If the USE-242 note below isn't done yet, run its step 2 check first.");
    expect(text).toContain(
      'If the USE-262 note below isn\'t done yet and the backup\'s check sent its `signInVersion` emails within the last day, as "The sign-in service\'s version" describes, don\'t push: tell the team, which reads the new release first.',
    );
    expect(text).toContain("steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.");
    expect(text).toContain("If it lists any other migration, answer no.");
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("**run none of the commands it suggests**");
    expect(text).toContain("never add `--include-all`");
  });

  it("checks the rights the clean-up needs on its four tables, then its effect, since it fails in silence, and sends the owner to the trigger check", () => {
    // Both queries are run in tests/db/account-bounds.test.ts.
    expect(sqlBlocks(note)).toHaveLength(2);
    expect(sqlBlocks(note)[1][0]).toMatch(/^select \(select count\(\*\) from auth\.refresh_tokens t .* as renewals, \(select count\(\*\) from auth\.mfa_challenges c .* as checks, \(select count\(\*\) from auth\.flow_state f .* as sign_ins;$/);
    expect(sqlBlocks(note).slice(0, 1)).toEqual([["select bool_and(has_table_privilege('postgres', t, 'DELETE') and has_table_privilege('postgres', t, 'UPDATE')) as clean_up from unnest(array['auth.refresh_tokens', 'auth.mfa_challenges', 'auth.flow_state', 'auth.sessions']) t;"]]);
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    for (const table of ["auth.refresh_tokens", "auth.mfa_challenges", "auth.flow_state"]) expect(sql).toContain(`delete from ${table}`);
    expect(sql).toContain("update auth.sessions");
    expect(text).toContain("it gives exactly the rows that step names, `account_details_bounded` among them.");
  });
});

// USE-209's migration adds the column the new app reads, so it is pushed
// first, from the pull request's branch, then merged, as USE-207's was. Its
// number is the newest, just after USE-336's, so until the notes below are
// done its push lists their migrations before its own, as USE-336's note has
// them, with USE-242's grant check before the push and USE-262's hold while
// the backup tells of a sign-in service release the team hasn't read.
describe("the upgrade note for USE-209", () => {
  const heading = SHARED_TITLE_HEADING;
  const migration = SHARED_TITLE;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just below USE-395's note and just above USE-336's", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    expect(notes.slice(6, 8)).toEqual([heading, "## USE-336: home shows a saved item as ready by itself"]);
  });

  it("names its own migration, and USE-336's, USE-262's, USE-222's, USE-301's and USE-242's, the five before, which this checkout holds just before it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, STATUS_REQUESTS, STOP_IN_ORDER, REMOVE_AUTHENTICATOR, PLAIN_ADDRESS, FLOW_STATE_GUARD]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([FLOW_STATE_GUARD, PLAIN_ADDRESS, REMOVE_AUTHENTICATOR, STOP_IN_ORDER, STATUS_REQUESTS, migration]);
  });

  it("pushes first, from its branch, lists the five migrations before its own while their notes aren't done, each note's later steps after, and never merges first", () => {
    expect(text).toContain("**Push first, from the pull request's branch, then merge**");
    expect(shellBlocks(note)[0]).toEqual(["git fetch origin && git switch --detach origin/use-209-shared-title && pnpm install && pnpm exec supabase db push --remote", "git switch main && pnpm install"]);
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-336 note's \`${STATUS_REQUESTS}\` before it if that note below isn't done yet, the USE-262 note's \`${STOP_IN_ORDER}\` before both if that note isn't done yet either, the USE-222 note's \`${REMOVE_AUTHENTICATOR}\` before all three if that note isn't done yet either, the USE-301 note's \`${PLAIN_ADDRESS}\` before all four if that note isn't done yet either, and the USE-242 note's \`${FLOW_STATE_GUARD}\` before all five if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.`,
    );
    expect(text).toContain("If it lists any other migration, answer no.");
    expect(text).toContain("never merge first.");
    expect(text).toContain("**Until this pull request merges, push nothing from `main`.**");
  });

  it("runs USE-242's grant check first, and holds the push while the backup tells of a sign-in service release the team hasn't read, as USE-262's note does", () => {
    expect(text).toContain("from the repository's folder on your computer. If the USE-242 note below isn't done yet, run its step 2 check first.");
    expect(text).toContain(
      'If the USE-262 note below isn\'t done yet and the backup\'s check sent its `signInVersion` emails within the last day, as "The sign-in service\'s version" describes, don\'t push: tell the team, which reads the new release first. Otherwise run the first line, then the second',
    );
  });

  it("tells the owner to run nothing the CLI suggests when the branch lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("Run none of the commands it suggests");
    expect(text).toContain("supabase migration repair");
    expect(text).toContain("never add `--include-all`");
  });
});

// USE-336's migration lets the request counts take the `status` kind and
// replaces the counter, the deletion and the stop with their kind lists
// grown by it. The app's asks are refused with 503 until the push, so it is
// merged first and pushed from main, as USE-262's is. It sorts just after
// USE-262's, so until that note is done, a push from main lists the two
// together, with USE-222's, USE-301's and USE-242's before them if those
// aren't done either. USE-262's push rests on the sign-in service's order,
// so while USE-262's note isn't done this one holds the push the same way.
// The functions are copied word for word but for their lists (the plan), so
// its check reads the quoted kind, which no earlier body holds. USE-209's
// note went above it.
describe("the upgrade note for USE-336", () => {
  const heading = "## USE-336: home shows a saved item as ready by itself";
  const migration = STATUS_REQUESTS;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just below USE-209's note and just above USE-262's", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    expect(notes.slice(6, 9)).toEqual([SHARED_TITLE_HEADING, heading, "## USE-262: stopping an account completes on its first run"]);
  });

  it("names its own migration, and USE-262's, USE-222's, USE-301's and USE-242's, the four before, which this checkout holds just before it", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, STOP_IN_ORDER, REMOVE_AUTHENTICATOR, PLAIN_ADDRESS, FLOW_STATE_GUARD]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([FLOW_STATE_GUARD, PLAIN_ADDRESS, REMOVE_AUTHENTICATOR, STOP_IN_ORDER, migration]);
  });

  it("runs USE-242's grant check, and holds the push as USE-262's does while that note isn't done, says the four migrations before may be listed with its own, each note's later steps done after, and to answer no to any other", () => {
    expect(text).toContain(
      '2. **Push, from `main`,** in the repository\'s folder on your computer, in your own Terminal. If the USE-242 note below isn\'t done yet, run its step 2 check first. If the USE-262 note below isn\'t done yet and the backup\'s check sent its `signInVersion` emails within the last day, as "The sign-in service\'s version" describes, don\'t push: tell the team, which reads the new release first. Otherwise run the first line, then the second:',
    );
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-262 note's \`${STOP_IN_ORDER}\` before it if that note below isn't done yet, the USE-222 note's \`${REMOVE_AUTHENTICATOR}\` before both if that note isn't done yet either, the USE-301 note's \`${PLAIN_ADDRESS}\` before all three if that note isn't done yet either, and the USE-242 note's \`${FLOW_STATE_GUARD}\` before all four if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.`,
    );
    expect(text).toContain("If it lists any other migration, answer no.");
    expect(readme.filter((line) => line.startsWith("**The sign-in service's version.**"))).toHaveLength(1);
  });

  it("merges first, then pushes once from an up-to-date main, never from a branch, and needs no Vercel setting", () => {
    expect(text).toContain("**Merge first, then push from `main`.**");
    const lines = shellBlocks(note).flat();
    expect(lines).toEqual(["git fetch origin && git switch main && git pull --ff-only && pnpm install", "pnpm exec supabase db push --remote"]);
    expect(text).not.toMatch(/origin\/use-\d+/);
    expect(text).toContain("No Vercel setting is needed: leave `REQUEST_LIMIT_STATUS` blank for the default of 6 asks a minute and 600 a day");
  });

  it("tells the owner to run nothing the CLI suggests when the checkout lacks a migration the hosted project has", () => {
    expect(text).toContain("Remote migration versions not found in local migrations directory");
    expect(text).toContain("run none of the commands it suggests");
    expect(text).toContain("supabase migration repair");
    expect(text).toContain("never add `--include-all`");
  });

  it("checks the kind check and the three functions for the new kind, which only this migration's bodies hold", () => {
    const [check] = sqlBlocks(note);
    expect(check).toEqual([
      "select pg_get_constraintdef(c.oid) like '%''status''%' as kind_allowed, u.prosrc like '%''status''%' as counted, d.prosrc like '%''status''%' as deletion_takes_it, s.prosrc like '%''status''%' as stop_takes_it from pg_constraint c, pg_proc u, pg_proc d, pg_proc s where c.conrelid = 'private.request_counts'::regclass and c.conname = 'request_counts_kind_check' and u.oid = 'private.count_request_units(uuid, text, integer, integer, integer)'::regprocedure and d.oid = 'private.delete_account_now(uuid)'::regprocedure and s.oid = 'private.stop_account(text)'::regprocedure;",
    ]);
    expect(text).toContain("gives `true` four times. Tell the team it is applied.");
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    for (const fn of ["private.count_request_units", "private.delete_account_now", "private.stop_account"]) expect(functionBody(sql, fn), fn).toContain("'status'");
    // Before the push, none of them held it, so the check can't pass early.
    for (const [file, fn] of [
      ["20261220120000_review_account.sql", "private.count_request_units"],
      ["20261223100000_delete_account_identities_first.sql", "private.delete_account_now"],
      [STOP_IN_ORDER, "private.stop_account"],
    ]) {
      const before = readFileSync(path.join(root, "supabase", "migrations", file), "utf8");
      expect(functionBody(before, fn), `${fn} in ${file}`).not.toContain("'status'");
    }
  });

  it("says what changes, and that rolling the app back keeps the migration", () => {
    expect(text).toContain("- **What changes now.** While home is on screen and a row waits to be read, home asks about it");
    expect(text).toContain("- **Rolling the app back** in Vercel after the push: keep the migration. The older app never counts the `status` kind.");
  });
});

// USE-262's migration replaces the stop and the function of the renewal's
// trigger, which the app calls nothing new of, so it is merged first and
// pushed from main, as USE-222's is. It sorts just after USE-222's, so until
// that note is done, a push from main lists the two together, with USE-301's
// and USE-242's before them if those aren't done either, and USE-242's grant
// check before the push, as the notes below have it. It rests on the
// sign-in service's order, so the owner pushes only while the backup has told
// of no release the team hasn't read. Its check reads each function's USE-262
// marker.
describe("the upgrade note for USE-262", () => {
  const heading = "## USE-262: stopping an account completes on its first run";
  const migration = STOP_IN_ORDER;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just below USE-336's note, and just above USE-222's but for notes with none", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    const at = notes.indexOf(heading);
    expect(at).toBeGreaterThan(0);
    expect(notes[at - 1]).toBe("## USE-336: home shows a saved item as ready by itself");
    const next = notes.indexOf("## USE-222: you remove a lost authenticator app by typing the account's address");
    expect(next).toBeGreaterThan(at);
    for (const between of notes.slice(at + 1, next)) expect(section(between).join("\n"), between).not.toMatch(/\b\d{14}_[a-z0-9_]+\.sql\b/);
  });

  it("names its own migration, USE-222's, USE-301's and USE-242's, the three before, which this checkout holds just before it, and USE-336's, the next", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, REMOVE_AUTHENTICATOR, PLAIN_ADDRESS, FLOW_STATE_GUARD, STATUS_REQUESTS]);
    expect(nextToEachOther(FLOW_STATE_GUARD, migration)).toEqual([FLOW_STATE_GUARD, PLAIN_ADDRESS, REMOVE_AUTHENTICATOR, migration]);
    expect(nextToEachOther(migration, STATUS_REQUESTS)).toEqual([migration, STATUS_REQUESTS]);
  });

  it("runs USE-242's grant check before the push when that note isn't done, says the three migrations before may be listed with its own, each note's later steps done after, to push USE-336's from its note, and to answer no to any other", () => {
    expect(text).toContain("2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. If the USE-242 note below isn't done yet, run its step 2 check first.");
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-222 note's \`${REMOVE_AUTHENTICATOR}\` before it if that note below isn't done yet, the USE-301 note's \`${PLAIN_ADDRESS}\` before both if that note isn't done yet either, and the USE-242 note's \`${FLOW_STATE_GUARD}\` before all three if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's. If the USE-336 note above isn't done yet, its \`${STATUS_REQUESTS}\` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.`,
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
    expect(text).toContain("never add `--include-all`");
  });

  it("holds the push while the backup tells of a sign-in service release the team hasn't read, from the section that says how it tells", () => {
    expect(text).toContain(
      'If the backup\'s check sent its `signInVersion` emails within the last day, as "The sign-in service\'s version" describes, don\'t push: tell the team, which reads the new release first. Otherwise run the first line, then the second:',
    );
    expect(readme.filter((line) => line.startsWith("**The sign-in service's version.**"))).toHaveLength(1);
  });

  it("checks that both functions are the new ones, from the markers the migration puts in their bodies, and keeps the stop's older markers", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    const [check] = sqlBlocks(note);
    expect(check).toEqual([
      "select s.prosrc like '%USE-262%' as stop_in_order, r.prosrc like '%USE-262%' as trigger_in_order from pg_proc s, pg_proc r where s.oid = 'private.stop_account(text)'::regprocedure and r.oid = 'private.refresh_takes_account_first()'::regprocedure;",
    ]);
    expect(text).toContain("gives `true` twice. Tell the team it is applied.");
    const stop = functionBody(sql, "private.stop_account");
    const trigger = functionBody(sql, "private.refresh_takes_account_first");
    expect(stop).toContain("-- USE-262");
    expect(trigger).toContain("-- USE-262");
    // USE-195's and USE-301's notes check for their own markers in the stop.
    expect(stop).toContain("-- USE-195");
    expect(stop).toContain("-- USE-301");
  });

  it("says what changes in general terms, and that rolling the app back keeps the migration", () => {
    expect(text).toContain("- **What changes now.** Nothing anyone sees, except that a stop completes on its first run.");
    expect(text).toContain("- **Rolling the app back** in Vercel after the push: keep the migration. The older app calls nothing it changed.");
  });
});

// USE-245's migration replaces the removal of sign-ups nobody claimed, which
// the app calls nothing new of, so it is merged first and pushed from main,
// as USE-243's is. It sorts just after USE-243's, and needs the same grants,
// which its note checks again before the push. Until USE-243's note is done,
// a push from main lists the two together. USE-242's, the next, checks a
// grant of its own first, so this note sends the owner there rather than
// taking it along.
describe("the upgrade note for USE-245", () => {
  const heading = "## USE-245: removing a sign-up nobody claimed no longer deadlocks with a Google sign-in coming back for it";
  const migration = SWEEP_IDENTITIES;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just above USE-243's note", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    const at = notes.indexOf(heading);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(notes.slice(at, at + 2)).toEqual([heading, "## USE-243: a Google sign-in coming back at the moment its account is deleted no longer deadlocks"]);
  });

  it("names its own migration, USE-243's, the one before, and USE-242's, the next, which this checkout holds in that order", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, IDENTITIES_FIRST, FLOW_STATE_GUARD]);
    expect(nextToEachOther(IDENTITIES_FIRST, migration)).toEqual([IDENTITIES_FIRST, migration]);
    expect(nextToEachOther(migration, FLOW_STATE_GUARD)).toEqual([migration, FLOW_STATE_GUARD]);
  });

  it("checks the grants the removal's new lock needs before the push, and stops if either is missing", () => {
    const steps = text.split("\n");
    const check = steps.findIndex((line) => line.startsWith("2. **Check the removal may lock the identities,**"));
    const push = steps.findIndex((line) => line.startsWith("3. **Push, from `main`,**"));
    expect(check).toBeGreaterThan(-1);
    expect(push).toBeGreaterThan(check);
    expect(text).toContain(
      "select has_table_privilege('postgres', 'auth.identities', 'SELECT') as can_read, has_table_privilege('postgres', 'auth.identities', 'UPDATE') as can_lock;",
    );
    expect(text).toContain("gives `true` and `true`. If either is `false`, don't push: every removal of a sign-up nobody claimed would fail after it. Tell the team.");
  });

  it("says the migration before may be listed with its own, that both can go in one push, to answer no to any other, and to push USE-242's from its note, after its check", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-243 note's \`${IDENTITIES_FIRST}\` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 4 of that note too. If the USE-242 note above isn't done yet, its \`${FLOW_STATE_GUARD}\` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.`,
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
    expect(text).toContain("never add `--include-all`");
  });

  it("checks for the marker the migration puts in the removal, with the owner's rights it keeps", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    expect(functionBody(sql, "public.remove_unclaimed_sign_up")).toContain("-- USE-245");
    expect(sql).toContain("security definer");
    expect(text).toContain(
      "select prosrc like '%USE-245%' as skips_held_identities, prosecdef as owners_rights from pg_proc where oid = 'public.remove_unclaimed_sign_up(uuid)'::regprocedure;",
    );
    expect(text).toContain("gives `true` twice.");
  });
});

// USE-243's migration replaces a function the app calls nothing new of, so
// it is merged first and pushed from main, as USE-181's is. It sorts just
// after USE-236's. Its new lock needs a grant on the sign-in service's table
// that the hosted project has, but a new project might not: the note checks
// it before the push, since without it every deletion would fail. So
// USE-236's note sends the owner here rather than taking it along. The check
// names the markers the deletion keeps as well as the new one.
describe("the upgrade note for USE-243", () => {
  const heading = "## USE-243: a Google sign-in coming back at the moment its account is deleted no longer deadlocks";
  const migration = IDENTITIES_FIRST;
  const note = section(heading);
  const text = note.join("\n");

  it("sits just above USE-236's note", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    const at = notes.indexOf(heading);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(notes.slice(at, at + 2)).toEqual([heading, "## USE-236: removing an authenticator app at the moment its account is deleted no longer deadlocks"]);
  });

  it("names its own migration, USE-236's, the one before, and USE-245's, the next, which this checkout holds in that order", () => {
    const named = [...new Set(text.match(/\b\d{14}_[a-z0-9_]+\.sql\b/g) ?? [])];
    expect(named).toEqual([migration, REMOVAL_TAKES_FIRST, SWEEP_IDENTITIES]);
    expect(nextToEachOther(REMOVAL_TAKES_FIRST, migration)).toEqual([REMOVAL_TAKES_FIRST, migration]);
    expect(nextToEachOther(migration, SWEEP_IDENTITIES)).toEqual([migration, SWEEP_IDENTITIES]);
  });

  it("checks the grants the deletion's new lock needs before the push, and stops if either is missing", () => {
    const steps = text.split("\n");
    const check = steps.findIndex((line) => line.startsWith("2. **Check the deletion may lock the identities,**"));
    const push = steps.findIndex((line) => line.startsWith("3. **Push, from `main`,**"));
    expect(check).toBeGreaterThan(-1);
    expect(push).toBeGreaterThan(check);
    expect(text).toContain(
      "select has_table_privilege('postgres', 'auth.identities', 'SELECT') as can_read, has_table_privilege('postgres', 'auth.identities', 'UPDATE') as can_lock;",
    );
    expect(text).toContain("gives `true` and `true`. If either is `false`, don't push: every account deletion would fail after it. Tell the team.");
  });

  it("says USE-236's migration may be listed before its own, that both can go in one push, to answer no to any other, and to push USE-245's from its note, after its check", () => {
    expect(text).toContain(
      `lists the migrations to apply: \`${migration}\`, with the USE-236 note's \`${REMOVAL_TAKES_FIRST}\` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 3 of that note too. If the USE-245 note above isn't done yet, its \`${SWEEP_IDENTITIES}\` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.`,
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
    expect(text).toContain("never add `--include-all`");
  });

  it("checks for the marker the migration puts in the deletion, and for those the deletion keeps, with the owner's rights it keeps", () => {
    const sql = readFileSync(path.join(root, "supabase", "migrations", migration), "utf8");
    const deletion = functionBody(sql, "private.delete_account_now");
    for (const marker of ["-- USE-243", "-- USE-181", "-- USE-237"]) expect(deletion).toContain(marker);
    expect(sql).toContain("security definer");
    expect(text).toContain(
      "select prosrc like '%USE-243%' as identities_first, prosrc like '%USE-181%' as rows_first, prosrc like '%USE-237%' as log_cleared_last, prosecdef as owners_rights from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure;",
    );
    expect(text).toContain("gives `true` four times.");
  });
});

// USE-221 has no migration: its note asks for a setting after the merge, and
// it went on top when it merged. USE-301's went above it, USE-222's above
// that, and USE-262's above both.
describe("the upgrade note for USE-221", () => {
  const heading = '## USE-221: "Lost your authenticator app?" says whom to email, once you set the contact address';

  it("sits between USE-301's note and USE-242's", () => {
    const notes = section("# Upgrade notes").filter((line) => line.startsWith("## "));
    const at = notes.indexOf(heading);
    expect(notes.slice(at - 1, at + 2)).toEqual([
      "## USE-301: deleting, stopping or restarting an account refuses an address that isn't plain",
      heading,
      "## USE-242: a Google sign-in that comes back as its account is deleted leaves nothing of the account behind",
    ]);
  });

  it("names no migration", () => {
    expect(section(heading).join("\n")).not.toMatch(/\b\d{14}_[a-z0-9_]+\.sql\b/);
  });
});

// A push-first pull request's note names its own branch, which the owner
// pushes from before the merge, and every merged branch is deleted on GitHub.
// Such a pull request lists its branch here. Once the owner has pushed from
// it, its note takes the form above, in NOTES with the date and pushing from
// main, and its branch leaves this list, before the merge. USE-207's,
// USE-183's, USE-145's, USE-130's and USE-116's notes went on naming their
// branches after the merge (USE-160).
const OPEN_PUSH_FIRST: string[] = ["use-209-shared-title"];

/** A branch named for an issue, as `use-145-bounded-search-words` or `origin/use-145-…`, and never a link to a heading. */
const BRANCH = /(?<![\w#-])use-\d+-[a-z0-9][a-z0-9-]*/g;

describe("the upgrade notes, for an older copy", () => {
  // From main, one push brings every migration a copy lacks, and main's deploy
  // needs them all, so a note's own order of deploy and push holds only for a
  // copy one version behind (USE-160).
  it("open with how to catch up: oldest first, reading each note before pushing, then one push and main's deploy straight after", () => {
    const intro = section("# Upgrade notes").join("\n").split("\n## ")[0];
    expect(intro).toContain("**Catching up an older copy.**");
    expect(intro).toContain("apply the notes oldest first");
    expect(intro).toContain("read each note before you push");
    expect(intro).toContain("Then push, then deploy `main` straight after, whatever order a note gives for its own version: a note's order is for a copy one version behind.");
  });

  it("find a branch in each form a note has named one, and a heading's link in none", () => {
    expect("git switch --detach origin/use-145-bounded-search-words && pnpm install".match(BRANCH)).toEqual(["use-145-bounded-search-words"]);
    expect("from the branch `use-134-content-keys`.".match(BRANCH)).toEqual(["use-134-content-keys"]);
    expect("see [USE-207](#use-207-a-link-whose-page) to reuse-12-times".match(BRANCH)).toBeNull();
  });

  it("name no branch, there or anywhere in the README, but an open push-first pull request's own", () => {
    const named = [...upgradeNotes, ...readme].flatMap((line) => line.match(BRANCH) ?? []);
    expect(named.filter((branch) => !OPEN_PUSH_FIRST.includes(branch))).toEqual([]);
    // A branch whose note no longer names it is off the list too.
    expect(OPEN_PUSH_FIRST.filter((branch) => !named.includes(branch))).toEqual([]);
  });
});
