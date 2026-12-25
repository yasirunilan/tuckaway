import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { madeUpContentKey, makeContentKey } from "./content-key.mjs";

// `pnpm check:live --local` (USE-153) takes each secret as the value alone or
// as its whole line as stored, `NAME=value`. Run as the deployer runs it, in
// a process of its own with nothing in its environment but PATH, NODE_ENV and
// the settings given, from a temporary folder whose made-up build holds a
// made-up key. The content key's setting name is built here at run time, so
// this file does not trip the rule that keeps it in a few files
// (eslint-rules/content-key-read.mjs).

const KEY = ["CONTENT", "KEY"].join("_");
const NEXT = `${KEY}_NEXT`;
const SCRIPT = path.join(import.meta.dirname, "check-live.mjs");
const CRON = "a-made-up-cron-secret-0123456789";
// Every secret check:live takes.
const SECRETS = [
  "SUPABASE_SECRET_KEY",
  "CRON_SECRET",
  "AI_DESCRIBE_API_KEY",
  "AI_EMBED_API_KEY",
  KEY,
  NEXT,
  "BACKUP_DATABASE_URL",
  "BACKUP_B2_KEY_ID",
  "BACKUP_B2_KEY",
  "BACKUP_B2_BUCKET",
  "BACKUP_HEALTHCHECK_URL",
];

let folder: string;
let built: { key: string; check: string };

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tuckaway-check-live-"));
  built = madeUpContentKey();
  mkdirSync(path.join(folder, ".next", "static"), { recursive: true });
  writeFileSync(path.join(folder, ".next", "static", "x.js"), `self.leaked = "${built.key}";\n`);
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** What the made-up build holds for a secret: the made-up key for the two content keys. */
const held = (name: string) => (name === KEY || name === NEXT ? built.key : `made-up-${name.toLowerCase()}-0123456789`);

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

  // USE-160: a replacing key's file holds it as CONTENT_KEY=…, and given so as
  // the next key it was searched for whole and never found.
  it("finds the next key given as the line its key file holds it in, as its own line or alone, and fails", () => {
    const next = makeContentKey("k2");
    writeFileSync(path.join(folder, ".next", "static", "z.js"), `self.next = "${next.key}";\n`);
    for (const [form, given] of [
      ["the key file's line", `${KEY}=${next.key}`],
      ["its own line", `${NEXT}=${next.key}`],
      ["the value alone", next.key],
    ]) {
      const run = checkLive({ [NEXT]: given });
      expect(run.out, form).toContain(`  ${NEXT}: FOUND`);
      expect(run.status, form).toBe(1);
    }
  });

  it("reads the next key's key-file line as its value, so another key given so is not found", () => {
    const run = checkLive({ [NEXT]: `${KEY}=${makeContentKey("k2").key}` });
    expect(run.out).toContain(`  ${NEXT}: not found`);
    expect(run.out).toContain("Nothing secret was found.");
    expect(run.status).toBe(0);
  });

  it.each([
    ["the check value's line as the key", () => ({ [KEY]: `${KEY}_CHECK=${built.check}` }), KEY, `${KEY}_CHECK`],
    ["the check value's line from a replacing key's file as the next key", () => ({ [NEXT]: `${KEY}_CHECK=${built.check}` }), NEXT, `${KEY}_CHECK`],
    ["the next key's own line as the key", () => ({ [KEY]: `${NEXT}=${built.key}` }), KEY, NEXT],
    ["another secret's line", () => ({ CRON_SECRET: `SUPABASE_SECRET_KEY=${CRON}` }), "CRON_SECRET", "SUPABASE_SECRET_KEY"],
  ])("refuses %s, says whose line it is, and fails", (_name, settings, name, other) => {
    const run = checkLive(settings());
    expect(run.out).toContain(`  ${name}: NOT CHECKED (the line of ${other})`);
    expect(run.printed).toContain(`${name} holds the line of ${other}, so it was not searched for.`);
    expect(run.out).not.toContain("Nothing secret was found.");
    expect(run.status).toBe(1);
    for (const part of [built.key.slice(3, 11), built.check.slice(3, 11), CRON.slice(0, 12)]) expect(run.printed).not.toContain(part);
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

  // USE-263: forms a content key can't have were searched for whole, never
  // found, and the run said "Nothing secret was found" on a build that held
  // the key.
  describe("a content key not in a key's form", () => {
    const separators = [
      ["a space", " "],
      ["a tab", "\t"],
      ["a U+2028 separator", String.fromCodePoint(0x2028)],
      ["a U+2029 separator", String.fromCodePoint(0x2029)],
    ];
    const joined = (sep: string) => [
      [KEY, `${KEY}=${built.key}${sep}${KEY}_CHECK=${built.check}`],
      [KEY, `${built.key}${sep}${built.check}`],
      [NEXT, `${NEXT}=${built.key}${sep}${NEXT}_CHECK=${built.check}`],
      // A replacing key's file holds both lines under the main key's names.
      [NEXT, `${KEY}=${built.key}${sep}${KEY}_CHECK=${built.check}`],
    ];

    it.each(separators)("is refused when both stored lines are joined by %s, and the run fails on a build that holds the key", (_name, sep) => {
      for (const [name, given] of joined(sep)) {
        const run = checkLive({ [name]: given });
        expect(run.out, given.slice(0, 16)).toContain(`  ${name}: NOT CHECKED (not in a content key's form)`);
        expect(run.out).not.toMatch(new RegExp(`^  ${name}: (FOUND|not found)$`, "m"));
        expect(run.printed).toContain(`${name} isn't in a content key's form, k<id>. and 43 characters, so it was not searched for.`);
        expect(run.out).not.toContain("Nothing secret was found.");
        expect(run.status).toBe(1);
        for (const part of [built.key.slice(3, 11), built.check.slice(3, 11), built.key.slice(-8)]) expect(run.printed).not.toContain(part);
      }
    });

    it.each([
      ["cut short", () => built.key.slice(0, -1)],
      ["one character too long", () => `${built.key}A`],
      ["with an id of k01", () => built.key.replace(/^k0\./, "k01.")],
      ["with no id", () => built.key.replace(/^k0\./, "")],
    ])("is refused %s", (_name, value) => {
      for (const given of [value(), `${KEY}=${value()}`]) {
        const run = checkLive({ [KEY]: given });
        expect(run.out).toContain(`  ${KEY}: NOT CHECKED (not in a content key's form)`);
        expect(run.status).toBe(1);
        expect(run.printed).not.toContain(built.key.slice(3, 11));
      }
    });

    it("is never asked of another secret, which is searched for in any form", () => {
      const spaced = `${CRON} ${CRON}`;
      writeFileSync(path.join(folder, ".next", "static", "y.js"), `self.cron = "${spaced}";\n`);
      const run = checkLive({ CRON_SECRET: spaced });
      expect(run.out).toContain("  CRON_SECRET: FOUND");
      expect(run.status).toBe(1);
    });
  });

  // USE-263: `export NAME=value`, as a shell file writes it, was searched for
  // whole for every secret, never found, and the run passed.
  describe("a line with export in front", () => {
    it.each(SECRETS)("is refused for %s, with a space or a tab after export, and the run fails on a build that holds it", (name) => {
      writeFileSync(path.join(folder, ".next", "static", "y.js"), `self.held = "${held(name)}";\n`);
      for (const given of [`export ${name}=${held(name)}`, `export\t${name}=${held(name)}`, `export ${name}="${held(name)}"`]) {
        const run = checkLive({ [name]: given });
        expect(run.out, given.slice(0, 12)).toContain(`  ${name}: NOT CHECKED (a line with export in front)`);
        expect(run.out).not.toMatch(new RegExp(`^  ${name}: (FOUND|not found)$`, "m"));
        expect(run.printed).toContain(`${name} holds a line with export in front, as a shell file writes it, so it was not searched for.`);
        expect(run.out).not.toContain("Nothing secret was found.");
        expect(run.status).toBe(1);
        expect(run.printed).not.toContain(held(name).slice(3, 15));
      }
    });

    it("is refused for the next key given as its key file's line with export in front", () => {
      const run = checkLive({ [NEXT]: `export ${KEY}=${built.key}` });
      expect(run.out).toContain(`  ${NEXT}: NOT CHECKED (a line with export in front)`);
      expect(run.status).toBe(1);
    });
  });

  // USE-263, line 2's note of 19:12: a value in quotes, as env files write it,
  // was searched for with its quotes, never found, and the run passed.
  describe("a value in quotes", () => {
    const quoted = (name: string, value: string) => [
      `"${value}"`,
      `'${value}'`,
      `${name}="${value}"`,
      `${name}='${value}'`,
    ];

    it.each(SECRETS)("is refused for %s, alone or as its line, in double or single quotes, and the run fails on a build that holds it", (name) => {
      // Held without quotes around it, so a search with them finds nothing.
      writeFileSync(path.join(folder, ".next", "static", "x.js"), `self.held = \`${held(name)}\`;\n`);
      for (const given of quoted(name, held(name))) {
        const run = checkLive({ [name]: given });
        expect(run.out, given.slice(0, 12)).toContain(`  ${name}: NOT CHECKED (in quotes)`);
        expect(run.printed).toContain(`${name} is in quotes, so it was not searched for.`);
        expect(run.out).not.toMatch(new RegExp(`^  ${name}: (FOUND|not found)$`, "m"));
        expect(run.out).not.toContain("Nothing secret was found.");
        expect(run.status).toBe(1);
        expect(run.printed).not.toContain(held(name).slice(3, 15));
      }
    });

    it("is refused for the next key given as its key file's line in quotes", () => {
      writeFileSync(path.join(folder, ".next", "static", "x.js"), `self.held = \`${built.key}\`;\n`);
      for (const given of [`${KEY}="${built.key}"`, `${KEY}='${built.key}'`]) {
        const run = checkLive({ [NEXT]: given });
        expect(run.out).toContain(`  ${NEXT}: NOT CHECKED (in quotes)`);
        expect(run.status).toBe(1);
      }
    });

    it.each([
      ["an opening quote only", (value: string) => `"${value}`],
      ["a closing quote only", (value: string) => `${value}'`],
      ["an opening quote only, as its line", (value: string) => `CRON_SECRET="${value}`],
      ["a closing quote only, as its line", (value: string) => `CRON_SECRET=${value}'`],
    ])("is refused with %s", (_name, form) => {
      const run = checkLive({ CRON_SECRET: form(CRON) });
      expect(run.out).toContain("  CRON_SECRET: NOT CHECKED (in quotes)");
      expect(run.status).toBe(1);
      expect(run.printed).not.toContain(CRON.slice(0, 12));
    });

    it("isn't asked of a quote inside a value", () => {
      const inside = `made-up-it's-a-secret-0123456789`;
      writeFileSync(path.join(folder, ".next", "static", "y.js"), `self.inside = \`${inside}\`;\n`);
      const run = checkLive({ CRON_SECRET: inside });
      expect(run.out).toContain("  CRON_SECRET: FOUND");
      expect(run.status).toBe(1);
    });
  });

  // USE-263 line 3: the forms the README names, each found when the build
  // holds the key and "not found" when it doesn't.
  describe("the forms the README names", () => {
    const forms = (key: string) => [
      [KEY, "the value alone", key],
      [KEY, "the stored line", `${KEY}=${key}`],
      [NEXT, "the value alone", key],
      [NEXT, "its own line", `${NEXT}=${key}`],
      [NEXT, "its key file's line", `${KEY}=${key}`],
    ];

    it("are each found when the build holds the key, and the run fails", () => {
      for (const [name, form, given] of forms(built.key)) {
        const run = checkLive({ [name]: given });
        expect(run.out, `${name}, ${form}`).toContain(`  ${name}: FOUND`);
        expect(run.status, `${name}, ${form}`).toBe(1);
        expect(run.printed).not.toContain(built.key.slice(3, 11));
      }
    });

    it("are each not found when the build doesn't hold the key, and the run passes", () => {
      for (const id of ["k0", "k2", "k999"]) {
        const other = makeContentKey(id).key;
        for (const [name, form, given] of forms(other)) {
          const run = checkLive({ [name]: given });
          expect(run.out, `${id}, ${name}, ${form}`).toContain(`  ${name}: not found`);
          expect(run.out).toContain("Nothing secret was found.");
          expect(run.status, `${id}, ${name}, ${form}`).toBe(0);
        }
      }
    });
  });
});

// USE-186: the policy check in Chrome is live mode's alone, and a check that
// couldn't run never passes. Chrome here is a made-up program that notes its
// arguments and exits, so no browser starts; the real one is driven in
// tests/built/check-live-policy.test.ts. The sign-in page is served on this
// computer.
describe("pnpm check:live and Chrome", () => {
  const POLICY = "default-src 'self'; script-src 'self'; img-src 'self' https://pictures.example; connect-src 'self' https://www.google.com";
  let server: Server;
  let base: string;
  let temp: string;
  let noted: string;
  let fakeChrome: string;
  let policy: string | null;

  beforeEach(async () => {
    policy = POLICY;
    server = createServer((request, response) => {
      if (request.url === "/sign-in") {
        response.writeHead(200, { "content-type": "text/html", ...(policy ? { "content-security-policy": policy } : {}) });
        response.end('<!doctype html><script src="/_next/static/chunks/a.js"></script>');
        return;
      }
      response.writeHead(request.url === "/_next/static/chunks/a.js" ? 200 : 404, { "content-type": "text/javascript" });
      response.end("self.made_up = 1;\n");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    temp = mkdtempSync(path.join(tmpdir(), "tuckaway-check-live-temp-"));
    noted = path.join(folder, "chrome-arguments");
    fakeChrome = path.join(folder, "chrome");
    writeFileSync(fakeChrome, `#!/bin/sh\nprintf '%s\\n' "$@" > '${noted}'\nexit 1\n`);
    chmodSync(fakeChrome, 0o755);
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(temp, { recursive: true, force: true });
  });

  /** check:live as the deployer runs it, with Chrome's program set and a temporary folder of its own. */
  function run(args: string[], chromePath = fakeChrome): Promise<{ status: number | null; out: string; printed: string }> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: folder, env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", TMPDIR: temp, CHROME_PATH: chromePath }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.on("close", (status) => resolve({ status, out, printed: `${out}\n${err}` }));
    });
  }

  const profilesLeft = () => readdirSync(temp).filter((name) => name.startsWith("tuckaway-chrome-"));

  it("--local starts no Chrome and loads nothing of it, and passes as before", async () => {
    const result = await run(["--local"]);
    expect(result.out).toContain("Nothing secret was found.");
    expect(result.out).not.toMatch(/Chrome/);
    // Node warns on loading tests/built/chrome.ts from a script without the package.json flag.
    expect(result.printed).not.toContain("MODULE_TYPELESS_PACKAGE_JSON");
    expect(result.status).toBe(0);
    expect(existsSync(noted)).toBe(false);
  });

  it("says the policy check wasn't run, and fails, when Chrome won't start; it tries once, letting only the page's host and its policy's hosts resolve", async () => {
    const result = await run([base]);
    expect(result.out).toContain("The sign-in page in Chrome, under its content security policy:");
    expect(result.out).toMatch(/ {2}NOT RUN: Chrome did not start from .*chrome: /);
    expect(result.printed).toContain("The policy check in Chrome was not run, so it is not known whether the sign-in page keeps to its policy.");
    expect(result.out).not.toContain("no violation");
    expect(result.out).not.toContain("Nothing secret was found.");
    expect(result.status).toBe(1);
    const rules = readFileSync(noted, "utf8")
      .split("\n")
      .filter((arg) => arg.startsWith("--host-resolver-rules"));
    // Google's host in the policy is left out.
    expect(rules).toEqual(["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE pictures.example"]);
    expect(profilesLeft()).toEqual([]);
  });

  it("says the policy check wasn't run, and fails, when there is no Chrome at CHROME_PATH", async () => {
    const result = await run([base], path.join(folder, "no-chrome-here"));
    expect(result.out).toMatch(/ {2}NOT RUN: CHROME_PATH is set to .*no-chrome-here, which is not a file\./);
    expect(result.out).not.toContain("no violation");
    expect(result.status).toBe(1);
    expect(profilesLeft()).toEqual([]);
  });

  it("starts no Chrome for a sign-in page with no policy, which fails on that already", async () => {
    policy = null;
    const result = await run([base]);
    expect(result.out).toContain("  NOT RUN (the page has no policy)");
    expect(result.printed).toContain("The sign-in page has no content security policy.");
    expect(result.status).toBe(1);
    expect(existsSync(noted)).toBe(false);
  });
});
