import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fillIn, insideRepository, keyMatchesCheck, main, makeContentKey, paperBlocks } from "./content-key.mjs";

// The owner's tool that makes the content main key (USE-134). Every key here
// is made up, in a temporary folder, and removed afterwards. The app's own
// reader opens what it makes: src/lib/crypto/main-key.test.ts.

const repository = path.resolve(import.meta.dirname, "..");
let folder: string;
let fakeRepository: string;
let out: string[];
let errors: string[];

const run = (argv: string[], options: { root?: string; env?: Record<string, string | undefined> } = {}) =>
  main(argv, { log: (line: string) => out.push(line), error: (line: string) => errors.push(line), now: () => new Date("2026-12-10T08:00:00Z"), ...options });

/**
 * The path with the capitals of its last name swapped: `repository` becomes
 * `REPOSITORY`. A disk that ignores case, such as macOS's default, finds the
 * same folder under it.
 */
const otherCase = (file: string) =>
  path.join(path.dirname(file), [...path.basename(file)].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(""));

const TELLS_CAPITALS_APART = "this disk tells capitals apart, so no other spelling of the path reaches the folder";

/** The settings a key file holds, as `{ CONTENT_KEY, CONTENT_KEY_CHECK }`. */
function settingsIn(file: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^(CONTENT_KEY|CONTENT_KEY_CHECK)=(.*)$/.exec(line);
    if (match) found[match[1]] = match[2];
  }
  return found;
}

beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tuckaway-content-key-")));
  fakeRepository = path.join(folder, "repository");
  mkdirSync(fakeRepository);
  out = [];
  errors = [];
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("pnpm content-key:new", () => {
  it("writes a new key and its check value to a new file that only its owner can read", () => {
    const file = path.join(folder, "tuckaway-content-key.txt");
    expect(run(["new", "--out", file])).toBe(0);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const settings = settingsIn(file);
    expect(settings.CONTENT_KEY).toMatch(/^k1\.[A-Za-z0-9_-]{43}$/);
    expect(settings.CONTENT_KEY_CHECK).toMatch(/^k1\.[A-Za-z0-9_-]+$/);
    expect(keyMatchesCheck(settings.CONTENT_KEY, settings.CONTENT_KEY_CHECK)).toBe(true);
    const text = readFileSync(file, "utf8");
    // The paper copy is the same key in blocks of four, and the warning is in the file.
    expect(text).toContain(`# ${paperBlocks(settings.CONTENT_KEY)}`);
    expect(paperBlocks(settings.CONTENT_KEY).replace("k1. ", "k1.").replaceAll(" ", "")).toBe(settings.CONTENT_KEY);
    expect(text).toContain("Losing every copy of CONTENT_KEY loses every saved item");
  });

  it("prints the file's path and the check value, and never the key", () => {
    const file = path.join(folder, "key.txt");
    run(["new", "--out", file]);
    const { CONTENT_KEY: key, CONTENT_KEY_CHECK: check } = settingsIn(file);
    const printed = [...out, ...errors].join("\n");
    expect(printed).toContain(file);
    expect(printed).toContain(`CONTENT_KEY_CHECK=${check}`);
    expect(printed).not.toContain(key);
    expect(printed).not.toContain(key.slice(3));
    expect(printed).not.toContain(Buffer.from(key.slice(3), "base64url").toString("hex"));
  });

  it("makes a key with another id when asked, and never k0", () => {
    const file = path.join(folder, "k2.txt");
    expect(run(["new", "--out", file, "--id", "k2"])).toBe(0);
    expect(settingsIn(file).CONTENT_KEY).toMatch(/^k2\./);
    for (const id of ["k0", "x1", "k1000", "K1"]) {
      expect(run(["new", "--out", path.join(folder, `${id}.txt`), "--id", id])).toBe(1);
      expect(existsSync(path.join(folder, `${id}.txt`))).toBe(false);
    }
  });

  it("never writes over a file that is there", () => {
    const file = path.join(folder, "there.txt");
    writeFileSync(file, "the owner's own notes\n");
    expect(run(["new", "--out", file])).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("the owner's own notes\n");
    expect(errors.join("\n")).toContain("never writes over a file");
  });

  it.each([
    ["the repository's own folder", () => path.join(repository, "content-key.txt")],
    ["a folder inside it", () => path.join(repository, "scripts", "content-key.txt")],
    ["its .env.local", () => path.join(repository, ".env.local")],
    ["a link that leads into it", () => {
      const link = path.join(folder, "looks-outside");
      symlinkSync(repository, link);
      return path.join(link, "content-key.txt");
    }],
  ])("refuses a real key in %s, where it could be committed", (_name, target) => {
    const file = target();
    const before = existsSync(file) ? readFileSync(file, "utf8") : null;
    expect(run(["new", "--out", file])).toBe(1);
    expect(errors.join("\n")).toContain("must not be written inside the repository");
    expect(existsSync(file) ? readFileSync(file, "utf8") : null).toBe(before);
  });

  // The repository here is a made-up one in the temporary folder, so a
  // failure writes nothing into the real one.
  it("refuses the repository spelt with other capitals, which the disk reads as the same folder", ({ skip }) => {
    const spelt = otherCase(fakeRepository);
    skip(!existsSync(spelt), TELLS_CAPITALS_APART);
    expect(run(["new", "--out", path.join(spelt, "content-key.txt")], { root: fakeRepository })).toBe(1);
    expect(errors.join("\n")).toContain("must not be written inside the repository");
    // A folder inside it, and the name of the made-up key's one allowed file spelt otherwise too.
    mkdirSync(path.join(fakeRepository, "scripts"));
    expect(run(["new", "--out", path.join(spelt, "SCRIPTS", "content-key.txt")], { root: fakeRepository })).toBe(1);
    expect(run(["new", "--made-up", "--out", path.join(spelt, "key.env")], { root: fakeRepository })).toBe(1);
    expect(run(["new", "--made-up", "--out", path.join(spelt, ".ENV.LOCAL")], { root: fakeRepository })).toBe(1);
    expect(readdirSync(fakeRepository, { recursive: true })).toEqual(["scripts"]);
    expect(out).toEqual([]);
  });

  it("knows the real repository however its folder's name is spelt", ({ skip }) => {
    const spelt = otherCase(repository);
    skip(spelt === repository || !existsSync(spelt), TELLS_CAPITALS_APART);
    expect(insideRepository(spelt)).toBe(true);
    expect(insideRepository(path.join(spelt, "content-key.txt"))).toBe(true);
    expect(insideRepository(path.join(spelt, "scripts", "content-key.txt"))).toBe(true);
    expect(insideRepository(`${spelt}-copy/content-key.txt`)).toBe(false);
  });

  it("refuses a folder that does not exist, and a command it does not know", () => {
    expect(run(["new", "--out", path.join(folder, "no-such-folder", "key.txt")])).toBe(1);
    expect(run(["new"])).toBe(1);
    expect(run(["new", "--out"])).toBe(1);
    expect(run(["new", "--out", path.join(folder, "a.txt"), "--print"])).toBe(1);
    expect(run(["make"])).toBe(1);
    expect(run([])).toBe(1);
    expect(out).toEqual([]);
  });

  it("knows a path inside the repository from one beside it with a similar name", () => {
    expect(insideRepository(path.join(realpathSync(repository), "x"))).toBe(true);
    expect(insideRepository(realpathSync(repository))).toBe(true);
    expect(insideRepository(`${realpathSync(repository)}-copy/x`)).toBe(false);
    expect(insideRepository(path.join(realpathSync(repository), "..", "x"))).toBe(false);
  });
});

describe("pnpm content-key:new --made-up", () => {
  const envLocal = () => path.join(fakeRepository, ".env.local");

  it("fills in the two empty lines of .env.local with a k0 key, and leaves the rest", () => {
    writeFileSync(envLocal(), "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\nCONTENT_KEY=\nCONTENT_KEY_CHECK=\nCRON_SECRET=\n");
    expect(run(["new", "--made-up", "--out", envLocal()], { root: fakeRepository })).toBe(0);
    const settings = settingsIn(envLocal());
    expect(settings.CONTENT_KEY).toMatch(/^k0\./);
    expect(keyMatchesCheck(settings.CONTENT_KEY, settings.CONTENT_KEY_CHECK)).toBe(true);
    const lines = readFileSync(envLocal(), "utf8").split("\n");
    expect(lines[0]).toBe("NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321");
    expect(lines[3]).toBe("CRON_SECRET=");
    expect(lines).toHaveLength(5);
    expect(statSync(envLocal()).mode & 0o777).toBe(0o600);
    expect(out.join("\n")).not.toContain(settings.CONTENT_KEY);
  });

  it("adds the lines when .env.local has none, and makes the file when there is none", () => {
    writeFileSync(envLocal(), "CRON_SECRET=x\n");
    expect(run(["new", "--made-up", "--out", envLocal()], { root: fakeRepository })).toBe(0);
    expect(readFileSync(envLocal(), "utf8")).toMatch(/^CRON_SECRET=x\nCONTENT_KEY=k0\.[^\n]+\nCONTENT_KEY_CHECK=k0\.[^\n]+\n$/);
    rmSync(envLocal());
    expect(run(["new", "--made-up", "--out", envLocal()], { root: fakeRepository })).toBe(0);
    expect(keyMatchesCheck(settingsIn(envLocal()).CONTENT_KEY, settingsIn(envLocal()).CONTENT_KEY_CHECK)).toBe(true);
  });

  it("never replaces a key that is there", () => {
    const kept = "CONTENT_KEY=k0.kept\nCONTENT_KEY_CHECK=\n";
    writeFileSync(envLocal(), kept);
    expect(run(["new", "--made-up", "--out", envLocal()], { root: fakeRepository })).toBe(1);
    expect(readFileSync(envLocal(), "utf8")).toBe(kept);
    expect(() => fillIn("CONTENT_KEY=\nCONTENT_KEY=\n", { CONTENT_KEY: "k0.x" })).toThrow("more than once");
  });

  it("fills in .env.local however the repository's folder is spelt", ({ skip }) => {
    const spelt = otherCase(fakeRepository);
    skip(!existsSync(spelt), TELLS_CAPITALS_APART);
    writeFileSync(envLocal(), "CONTENT_KEY=\nCONTENT_KEY_CHECK=\n");
    expect(run(["new", "--made-up", "--out", path.join(spelt, ".env.local")], { root: fakeRepository })).toBe(0);
    const settings = settingsIn(envLocal());
    expect(keyMatchesCheck(settings.CONTENT_KEY, settings.CONTENT_KEY_CHECK)).toBe(true);
    expect(readdirSync(fakeRepository)).toEqual([".env.local"]);
  });

  it("writes nowhere else inside the repository, and refuses an id", () => {
    expect(run(["new", "--made-up", "--out", path.join(fakeRepository, "key.env")], { root: fakeRepository })).toBe(1);
    expect(existsSync(path.join(fakeRepository, "key.env"))).toBe(false);
    expect(run(["new", "--made-up", "--id", "k1", "--out", path.join(folder, "made-up.env")], { root: fakeRepository })).toBe(1);
    // Outside the repository it makes a new file.
    expect(run(["new", "--made-up", "--out", path.join(folder, "made-up.env")], { root: fakeRepository })).toBe(0);
    expect(settingsIn(path.join(folder, "made-up.env")).CONTENT_KEY).toMatch(/^k0\./);
  });
});

describe("pnpm content-key:check", () => {
  const made = makeContentKey("k1");

  it("prints only match for a key and its own check value", () => {
    expect(run(["check"], { env: { CONTENT_KEY: ` ${made.key}\n`, CONTENT_KEY_CHECK: made.check } })).toBe(0);
    expect(out).toEqual(["match"]);
  });

  it.each([
    ["another key", { CONTENT_KEY: makeContentKey("k1").key, CONTENT_KEY_CHECK: made.check }],
    ["another id", { CONTENT_KEY: made.key, CONTENT_KEY_CHECK: makeContentKey("k2").check }],
    ["no check value", { CONTENT_KEY: made.key }],
    ["no key", { CONTENT_KEY_CHECK: made.check }],
    ["a key cut short", { CONTENT_KEY: made.key.slice(0, -1), CONTENT_KEY_CHECK: made.check }],
  ])("prints only no match for %s", (_name, env) => {
    expect(run(["check"], { env })).toBe(1);
    expect(out).toEqual(["no match"]);
    expect(errors).toEqual([]);
  });
});
