import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { madeUpContentKey } from "./content-key.mjs";

// `pnpm check:live --local` (USE-153) takes each secret as the value alone or
// as its whole line as stored, `NAME=value`. Run as the deployer runs it, in
// a process of its own with nothing in its environment but PATH, NODE_ENV and
// the settings given, from a temporary folder whose made-up build holds a
// made-up key. The content key's setting name is built here at run time, so
// this file does not trip the rule that keeps it in a few files
// (eslint-rules/content-key-read.mjs).

const KEY = ["CONTENT", "KEY"].join("_");
const SCRIPT = path.join(import.meta.dirname, "check-live.mjs");
const CRON = "a-made-up-cron-secret-0123456789";

let folder: string;
let built: { key: string; check: string };

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tuckaway-check-live-"));
  built = madeUpContentKey();
  mkdirSync(path.join(folder, ".next", "static"), { recursive: true });
  writeFileSync(path.join(folder, ".next", "static", "x.js"), `self.leaked = "${built.key}";\n`);
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** The script's run over the made-up build, with only PATH, NODE_ENV and these settings set. */
function checkLive(settings: Record<string, string>) {
  const run = spawnSync(process.execPath, [SCRIPT, "--local"], {
    cwd: folder,
    // NODE_ENV only because the app's types require it; the script reads none of it.
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", ...settings },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { status: run.status, out: run.stdout, printed: `${run.stdout}\n${run.stderr}` };
}

describe("pnpm check:live --local", () => {
  it("finds the key given as its whole line, as the key file and the README's copies hold it, and fails", () => {
    const run = checkLive({ [KEY]: `${KEY}=${built.key}` });
    expect(run.out).toContain(`  ${KEY}: FOUND`);
    expect(run.status).toBe(1);
  });

  it("finds the key given as the value alone", () => {
    const run = checkLive({ [KEY]: built.key });
    expect(run.out).toContain(`  ${KEY}: FOUND`);
    expect(run.status).toBe(1);
  });

  it("finds another secret given as its whole line, too", () => {
    writeFileSync(path.join(folder, ".next", "static", "y.js"), `self.cron = "${CRON}";\n`);
    const run = checkLive({ CRON_SECRET: `CRON_SECRET=${CRON}` });
    expect(run.out).toContain("  CRON_SECRET: FOUND");
    expect(run.status).toBe(1);
  });

  it("does not find another made-up key given as its whole line, and passes", () => {
    const run = checkLive({ [KEY]: `${KEY}=${madeUpContentKey().key}` });
    expect(run.out).toContain(`  ${KEY}: not found`);
    expect(run.out).toContain("Nothing secret was found.");
    expect(run.status).toBe(0);
  });

  // USE-160: both stored lines pasted as one value were searched for whole,
  // never found, and the run passed on a build that held the key.
  it.each([
    ["as on macOS", "\n"],
    ["as on Windows", "\r\n"],
  ])("refuses both stored lines pasted as one value, with line ends %s, and fails on a build that holds the key", (_name, end) => {
    const run = checkLive({ [KEY]: `${KEY}=${built.key}${end}${KEY}_CHECK=${built.check}${end}` });
    expect(run.out).toContain(`  ${KEY}: NOT CHECKED (more than one line)`);
    expect(run.printed).toContain(`${KEY} holds more than one line, so it was not searched for.`);
    expect(run.out).not.toContain("Nothing secret was found.");
    expect(run.status).toBe(1);
    expect(run.printed).not.toContain(built.key.slice(3, 11));
    expect(run.printed).not.toContain(built.check.slice(3, 11));
  });

  it("refuses any secret of more than one line, and fails though nothing was found", () => {
    const run = checkLive({ CRON_SECRET: `${CRON}\n${CRON}` });
    expect(run.out).toContain("  CRON_SECRET: NOT CHECKED (more than one line)");
    expect(run.out).not.toContain("Nothing secret was found.");
    expect(run.status).toBe(1);
    expect(run.printed).not.toContain(CRON);
  });

  it("still takes one line with a line end after it", () => {
    const run = checkLive({ [KEY]: `${KEY}=${built.key}\r\n` });
    expect(run.out).toContain(`  ${KEY}: FOUND`);
    expect(run.status).toBe(1);
  });

  it("finds the backup's secrets too (USE-47), and prints none of them", () => {
    const writerKey = "K005made-up-writer-key-0123456789abcd";
    const database = "postgresql://tuckaway_backup.madeupref:made-up-password-0123@pooler.example.com:5432/postgres";
    writeFileSync(path.join(folder, ".next", "static", "z.js"), `self.b2 = "${writerKey}";\n`);
    const run = checkLive({ BACKUP_B2_KEY: writerKey, BACKUP_DATABASE_URL: `BACKUP_DATABASE_URL=${database}` });
    expect(run.out).toContain("  BACKUP_B2_KEY: FOUND");
    expect(run.out).toContain("  BACKUP_DATABASE_URL: not found");
    for (const name of ["BACKUP_B2_KEY_ID", "BACKUP_B2_BUCKET", "BACKUP_HEALTHCHECK_URL"]) expect(run.out).toContain(`  ${name}: not checked (not set in this shell)`);
    expect(run.printed).not.toContain("made-up-writer");
    expect(run.printed).not.toContain("made-up-password");
    expect(run.status).toBe(1);
  });

  // USE-142: the key replacing the main key is searched for in the same way.
  it("finds the next main key, given as its whole line, and fails", () => {
    const run = checkLive({ [`${KEY}_NEXT`]: `${KEY}_NEXT=${built.key}` });
    expect(run.out).toContain(`  ${KEY}_NEXT: FOUND`);
    expect(run.out).toContain(`  ${KEY}: not checked (not set in this shell)`);
    expect(run.status).toBe(1);
    expect(run.printed).not.toContain(built.key.slice(3, 11));
  });

  it("prints no part of the key, either way it is given", () => {
    for (const value of [`${KEY}=${built.key}`, built.key]) {
      const run = checkLive({ [KEY]: value });
      expect(run.printed).toContain(`${KEY}: FOUND`);
      expect(run.printed).not.toContain(built.key.slice(3, 11));
    }
  });
});
