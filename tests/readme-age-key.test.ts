import { readFileSync } from "node:fs";
import path from "node:path";

import { generateHybridIdentity, generateX25519Identity, identityToRecipient } from "age-encryption";
import { describe, expect, it } from "vitest";

import { readBackupConfig } from "@/lib/worker/backup/config";
import { isAgeRecipient } from "@/lib/worker/backup/crypt";

// The README's steps that make the backup's age key (USE-335): each makes a
// key the daily backup takes, and its paper copy is the one line that holds
// the private key, never the whole file. Keys are made here at run time, as
// age-keygen would make them: no key is ever written into the repository.

const README = readFileSync(path.join(process.cwd(), "README.md"), "utf8");

/** The check of the paper copy, word for word. */
const CHECK = `read -rs L; printf '%s\\n' "$L" | age-keygen -y; unset L`;

/** Every age-keygen in the README: each line of a code block, and each inline span outside them. */
function ageKeygenUses(readme: string): { line: number; text: string; inline: boolean }[] {
  const uses: { line: number; text: string; inline: boolean }[] = [];
  let inBlock = false;
  readme.split("\n").forEach((raw, index) => {
    if (/^\s*```/.test(raw)) {
      inBlock = !inBlock;
      return;
    }
    if (inBlock) {
      if (raw.includes("age-keygen")) uses.push({ line: index + 1, text: raw.trim(), inline: false });
      return;
    }
    for (const span of raw.matchAll(/`([^`]+)`/g)) if (span[1].includes("age-keygen")) uses.push({ line: index + 1, text: span[1], inline: true });
  });
  return uses;
}

/**
 * What a use does. A placeholder such as `<a folder outside the repository>`
 * counts as one word. "makes" is the one way the README may make a key: a
 * bare -o, so the key is whatever kind the owner's age makes by default.
 */
function kindOf(use: { text: string; inline: boolean }): "makes" | "prints" | "checks" | "names" | "other" {
  const text = use.text.replace(/<[^<>]*>/g, "PLACEHOLDER");
  if (/^age-keygen -o \S+$/.test(text)) return "makes";
  if (/^age-keygen -y \S+( \| pbcopy)?$/.test(text)) return "prints";
  if (!use.inline && use.text === CHECK) return "checks";
  // Named in prose, as "as `age-keygen` prints it": an inline span makes nothing.
  if (use.inline && (text === "age-keygen" || text === "age-keygen -y")) return "names";
  return "other";
}

/** Setup's step 1, "The age key". */
function stepOne(readme: string): string {
  const start = readme.indexOf("1. **The age key.**");
  const end = readme.indexOf("2. **The bucket.**", start);
  return start === -1 || end === -1 ? "" : readme.slice(start, end);
}

/** What is wrong with what the README puts on paper for the age key. */
function paperProblems(readme: string): string[] {
  const found: string[] = [];
  // A sentence, or a table cell, that puts the whole file on paper.
  for (const sentence of readme.split(/(?<=\.)\s+|\s\|\s|\n/)) {
    if (/\bwhole (?:key )?file\b[^.|]*\b(?:on|onto) paper\b|\b(?:on|onto) paper\b[^.|]*\bwhole (?:key )?file\b/i.test(sentence)) found.push(`puts the whole file on paper: ${sentence.trim()}`);
  }
  if (!stepOne(readme).includes("write down only the file's last line, the one that starts `AGE-SECRET-KEY-`")) found.push("step 1 doesn't say to write down only the AGE-SECRET-KEY- line");
  const rows = readme.split("\n").filter((line) => line.startsWith("| The age key, from `age-keygen` |"));
  if (rows.length !== 1) found.push(`the keys table has ${rows.length} rows for the age key`);
  for (const row of rows) {
    const kept = row.split(" | ")[2] ?? "";
    if (!kept.includes("paper (its `AGE-SECRET-KEY-` line)")) found.push("the keys table doesn't put only the AGE-SECRET-KEY- line on paper");
    if (/\bpaper\b(?! \(its `AGE-SECRET-KEY-` line\))/.test(kept)) found.push(`the keys table puts something else on paper: ${kept}`);
  }
  return found;
}

/** Everything wrong with the README's age-keygen uses. */
function useProblems(readme: string): string[] {
  return ageKeygenUses(readme)
    .filter((use) => kindOf(use) === "other")
    .map((use) => `README line ${use.line}: age-keygen used other than as -o <file>, -y <file>, -y <file> | pbcopy or the paper copy's check: ${use.text}`);
}

/** A full B2 set-up but for the age key, every value made up. */
const PASSWORD = "made-up-password-0123456789";
const settings = (recipient: string) => ({
  BACKUP_DATABASE_URL: `postgresql://tuckaway_backup.madeupref:${PASSWORD}@aws-0-us-east-1.pooler.example.com:5432/postgres`,
  BACKUP_B2_KEY_ID: "005madeupkeyid0000000001",
  BACKUP_B2_KEY: "K005MadeUpApplicationKeyValue0",
  BACKUP_B2_BUCKET: "tuckaway-backups-test01",
  BACKUP_AGE_RECIPIENT: recipient,
  BACKUP_HEALTHCHECK_URL: "https://hc-ping.example.com/made-up-check",
});

describe("the README's steps that make the backup's age key", () => {
  it("use age-keygen only to make a key with a bare -o, print its public half, or check the paper copy", () => {
    const uses = ageKeygenUses(README);
    // Positive cases: setup's step and the drill's make a key, and step 1 checks the paper copy once.
    expect(uses.filter((use) => kindOf(use) === "makes").map((use) => use.inline)).toEqual([false, true]);
    expect(uses.filter((use) => kindOf(use) === "checks")).toHaveLength(1);
    expect(uses.filter((use) => kindOf(use) === "prints").length).toBeGreaterThanOrEqual(2);
    expect(useProblems(README)).toEqual([]);
  });

  // A bare -o makes the post-quantum kind with today's age and the classic kind with an older one.
  it.each<[string, () => Promise<string>, number]>([
    ["post-quantum, as today's age makes it", generateHybridIdentity, 1959],
    ["classic, as an older age makes it", generateX25519Identity, 62],
  ])("make a key the backup takes: %s", async (_kind, make, length) => {
    const recipient = await identityToRecipient(await make());

    expect(recipient.length).toBe(length);
    expect(isAgeRecipient(recipient)).toBe(true);
    expect(readBackupConfig(settings(recipient))).toMatchObject({ status: "ok", config: { recipient } });
  });

  it("give each kind's public half the length age-keygen prints", async () => {
    const hybrid = await identityToRecipient(await generateHybridIdentity());
    const classic = await identityToRecipient(await generateX25519Identity());
    const row = README.split("\n").find((line) => line.startsWith("| `BACKUP_AGE_RECIPIENT` |")) ?? "";

    expect(Math.abs(hybrid.length - 1960)).toBeLessThanOrEqual(5);
    expect(row).toContain("`age1pq1…` and about 1,960 characters for a post-quantum key, `age1…` and 62 for a classic one");
    expect(classic.length).toBe(62);
    expect(stepOne(README)).toContain("whose public half starts `age1pq1` and is about 1,960 characters long; an older age makes a classic key, whose public half is 62 characters");
  });

  it("put only the AGE-SECRET-KEY- line on paper, in step 1 and in the keys table, and never the whole file", () => {
    expect(stepOne(README)).not.toBe("");
    expect(paperProblems(README)).toEqual([]);
  });

  // Each change to the README the checks must catch, applied to the README itself.
  const mutations: [string, string, string, RegExp][] = [
    ["-pq=false added to setup's key", "age-keygen -o tuckaway-backup-age-key.txt\n", "age-keygen -pq=false -o tuckaway-backup-age-key.txt\n", /age-keygen used other than/],
    ["a flag added to the drill's key", "`age-keygen -o <a folder outside the repository>/drill-age-key.txt`", "`age-keygen -pq -o <a folder outside the repository>/drill-age-key.txt`", /age-keygen used other than/],
    ["the key made to the screen", "age-keygen -o tuckaway-backup-age-key.txt\n", "age-keygen\n", /age-keygen used other than/],
    ["the paper copy's check given the key in its arguments", CHECK, 'read -rs L; age-keygen -y "$L"; unset L', /age-keygen used other than/],
    [
      "the whole file on paper again",
      "Copy the whole file into your password manager, and check that copy against the file.",
      "Copy the whole file into your password manager and onto paper next to the main key's copies, and check both against the file.",
      /puts the whole file on paper/,
    ],
    ["step 1's paper line gone", "write down only the file's last line, the one that starts `AGE-SECRET-KEY-`", "write down the file", /step 1 doesn't say/],
    ["the keys table's paper copy as before", "Your password manager (the whole file) and paper (its `AGE-SECRET-KEY-` line)", "Your password manager and paper", /the keys table doesn't put only/],
    ["the keys table's paper copy holding more", "and paper (its `AGE-SECRET-KEY-` line), next to", "and paper (its `AGE-SECRET-KEY-` line), and paper (the whole file), next to", /the keys table puts something else on paper/],
  ];

  it.each(mutations)("would fail with %s", (_name, from, to, why) => {
    expect(README.split(from)).toHaveLength(2);
    const changed = README.replace(from, () => to);
    expect([...useProblems(changed), ...paperProblems(changed)].some((problem) => why.test(problem))).toBe(true);
  });
});
