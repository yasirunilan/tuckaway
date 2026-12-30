import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { pairUnder } from "../tests/content-key-env";
import { checkouts, fillIn, insideRepository, keyMatchesCheck, main, makeContentKey, paperBlocks } from "./content-key.mjs";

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
    // USE-142: a key other than k1 replaces the main key, and goes on Vercel as the next key first.
    const { CONTENT_KEY: key, CONTENT_KEY_CHECK: check } = settingsIn(file);
    expect(readFileSync(file, "utf8")).toContain("set these two values first as CONTENT_KEY_NEXT\n# and CONTENT_KEY_NEXT_CHECK");
    expect(out).toContain('Next: README, "Replacing the main key", step 2. It goes on Vercel as CONTENT_KEY_NEXT, with this check value, which is not secret:');
    expect(out).toContain(`CONTENT_KEY_NEXT_CHECK=${check}`);
    expect(out.join("\n")).not.toContain(key.slice(3));
    for (const id of ["k0", "x1", "k1000", "K1"]) {
      expect(run(["new", "--out", path.join(folder, `${id}.txt`), "--id", id])).toBe(1);
      expect(existsSync(path.join(folder, `${id}.txt`))).toBe(false);
    }
  });

  // One written form for a key id (USE-153, decision 124).
  it.each(["k01", "k00", "k001"])("refuses the id %s, which has a leading zero, and writes nothing", (id) => {
    const file = path.join(folder, `${id}.txt`);
    expect(run(["new", "--out", file, "--id", id])).toBe(1);
    expect(errors).toEqual(["A key id is k and a number from 1 to 999 with no leading zero, such as k1. k0 is for made-up keys."]);
    expect(existsSync(file)).toBe(false);
    expect(out).toEqual([]);
  });

  it("never writes over a file that is there", () => {
    const file = path.join(folder, "there.txt");
    writeFileSync(file, "the owner's own notes\n");
    expect(run(["new", "--out", file])).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("the owner's own notes\n");
    expect(errors.join("\n")).toContain("never writes over a file");
  });

  // The repository in these is the made-up one in the temporary folder, so a
  // check that fails writes its key there, never into the real checkout,
  // where it would be one `git add -A` away from a commit.
  it.each([
    ["the repository's own folder", () => path.join(fakeRepository, "content-key.txt")],
    ["a folder inside it", () => {
      mkdirSync(path.join(fakeRepository, "scripts"));
      return path.join(fakeRepository, "scripts", "content-key.txt");
    }],
    ["its .env.local", () => path.join(fakeRepository, ".env.local")],
    ["a link that leads into it", () => {
      const link = path.join(folder, "looks-outside");
      symlinkSync(fakeRepository, link);
      return path.join(link, "content-key.txt");
    }],
  ])("refuses a real key in %s, where it could be committed", (_name, target) => {
    const file = target();
    const before = readdirSync(fakeRepository, { recursive: true }).sort();
    expect(run(["new", "--out", file], { root: fakeRepository })).toBe(1);
    expect(errors.join("\n")).toContain("must not be written inside the repository");
    expect(readdirSync(fakeRepository, { recursive: true }).sort()).toEqual(before);
    expect(out).toEqual([]);
  });

  // The real repository, found as the owner's run finds it, from where the
  // script is, and every other checkout of it that git lists and that is
  // there: in CI that is this one alone, on an agent's computer also the
  // main checkout and the other worktrees. Each path is a folder that is
  // there, so nothing can be written even with the check gone: the test then
  // fails on the message alone. Each refusal asks git for the checkouts
  // again, so the test takes longer the more there are: about 2 s for 87 on
  // an agent's computer, and more while the far-zone copies of this file
  // (USE-231) run beside it. Hence 30 s, not the default 5.
  it("refuses the real repository and each of its checkouts, which it finds from where it is", { timeout: 30_000 }, () => {
    const targets = [repository, path.join(repository, "scripts"), ...checkouts().filter((checkout) => existsSync(checkout))];
    for (const file of targets) expect(run(["new", "--out", file]), file).toBe(1);
    expect(errors).toHaveLength(targets.length);
    for (const line of errors) expect(line).toContain("must not be written inside the repository");
    expect(out).toEqual([]);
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
    // A temporary folder is outside every checkout, wherever this one is.
    expect(insideRepository(path.join(otherCase(folder), "content-key.txt"))).toBe(false);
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

  // Beside a worktree under the main checkout's .claude/ is inside the main
  // checkout (USE-153), so the paths beside a repository are judged for the
  // made-up one, which has no other checkout wherever this one is.
  it("knows a path inside the repository from one beside it with a similar name", () => {
    expect(insideRepository(path.join(fakeRepository, "x"), fakeRepository)).toBe(true);
    expect(insideRepository(fakeRepository, fakeRepository)).toBe(true);
    expect(insideRepository(`${fakeRepository}-copy/x`, fakeRepository)).toBe(false);
    expect(insideRepository(path.join(fakeRepository, "..", "x"), fakeRepository)).toBe(false);
    expect(insideRepository(path.join(realpathSync(repository), "x"))).toBe(true);
    expect(insideRepository(realpathSync(repository))).toBe(true);
  });
});

// Every checkout of the repository counts as inside it (USE-153): the main
// checkout and each linked worktree, as `git worktree list` gives them. Each
// test runs in a repository made in a temporary folder, with its own
// worktrees, and git runs without hooks, signing or the developer's own
// settings, so those cannot break the set-up.
describe("pnpm content-key:new, in a repository with other checkouts", () => {
  let place: string;
  let mainCheckout: string;
  let one: string;
  let two: string;
  let elsewhere: string;

  const gitEnv = () => {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    for (const name of Object.keys(env)) if (["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"].includes(name)) delete env[name];
    return env;
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=Tuckaway test", "-c", "user.email=test@example.test", ...args], {
      cwd,
      env: gitEnv(),
      stdio: "pipe",
    });

  /** What each checkout holds, every file and folder, .git included. */
  const listings = () =>
    Object.fromEntries([mainCheckout, one, two, elsewhere].map((checkout) => [checkout, readdirSync(checkout, { recursive: true }).map(String).sort()]));

  beforeAll(() => {
    place = realpathSync(mkdtempSync(path.join(tmpdir(), "tuckaway-checkouts-")));
    mainCheckout = path.join(place, "main");
    mkdirSync(mainCheckout);
    git(mainCheckout, "init", "-q");
    git(mainCheckout, "commit", "-q", "--allow-empty", "-m", "start");
    git(mainCheckout, "worktree", "add", "-q", path.join(".claude", "worktrees", "one"));
    git(mainCheckout, "worktree", "add", "-q", path.join(".claude", "worktrees", "two"));
    git(mainCheckout, "worktree", "add", "-q", path.join("..", "elsewhere"));
    mkdirSync(path.join(mainCheckout, "scripts"));
    one = path.join(mainCheckout, ".claude", "worktrees", "one");
    two = path.join(mainCheckout, ".claude", "worktrees", "two");
    elsewhere = path.join(place, "elsewhere");
  });

  afterAll(() => rmSync(place, { recursive: true, force: true }));

  it("lists the checkout it runs from, the main checkout and every worktree", () => {
    const found = new Set(checkouts(one).map((checkout) => realpathSync(checkout)));
    expect(found).toEqual(new Set([mainCheckout, one, two, elsewhere]));
  });

  it.each([
    ["the main checkout", () => path.join(mainCheckout, "content-key.txt")],
    ["a folder inside the main checkout", () => path.join(mainCheckout, "scripts", "content-key.txt")],
    ["another worktree beside it", () => path.join(two, "content-key.txt")],
    ["a worktree outside the main checkout's folder", () => path.join(elsewhere, "content-key.txt")],
  ])("refuses a real key, from one worktree, in %s", (_name, target) => {
    const before = listings();
    expect(run(["new", "--out", target()], { root: one })).toBe(1);
    expect(errors).toEqual(["The key must not be written inside the repository, or inside any other checkout of it, where it could be committed. Choose a file in your home folder."]);
    expect(existsSync(target())).toBe(false);
    expect(listings()).toEqual(before);
    expect(out).toEqual([]);
  });

  // Each test aims at a file name of its own, so a file one of them wrote
  // cannot make another's refusal look like "already there".
  it("refuses, from the main checkout, a worktree outside its folder, and writes to a folder outside every checkout", () => {
    const before = listings();
    const target = path.join(elsewhere, "from-the-main-checkout.txt");
    expect(run(["new", "--out", target], { root: mainCheckout })).toBe(1);
    expect(existsSync(target)).toBe(false);
    expect(listings()).toEqual(before);
    const outside = path.join(folder, "content-key.txt");
    expect(run(["new", "--out", outside], { root: mainCheckout })).toBe(0);
    const settings = settingsIn(outside);
    expect(keyMatchesCheck(settings.CONTENT_KEY, settings.CONTENT_KEY_CHECK)).toBe(true);
    expect(listings()).toEqual(before);
  });

  it("puts a made-up key into the running checkout's .env.local, never another checkout's", () => {
    const before = listings();
    expect(run(["new", "--made-up", "--out", path.join(mainCheckout, ".env.local")], { root: one })).toBe(1);
    expect(errors.join("\n")).toContain("A made-up key goes into .env.local");
    expect(listings()).toEqual(before);
    const own = path.join(one, ".env.local");
    try {
      expect(run(["new", "--made-up", "--out", own], { root: one })).toBe(0);
      expect(settingsIn(own).CONTENT_KEY).toMatch(/^k0\./);
    } finally {
      rmSync(own, { force: true });
    }
  });

  it("refuses everything, with a fixed message and nothing written, when git cannot list the checkouts", () => {
    const broken = path.join(folder, "broken");
    mkdirSync(broken);
    writeFileSync(path.join(broken, ".git"), "gitdir: /nonexistent/tuckaway-test-repository\n");
    const target = path.join(folder, "content-key.txt");
    expect(run(["new", "--out", target], { root: broken })).toBe(1);
    expect(run(["new", "--made-up", "--out", path.join(folder, "made-up.env")], { root: broken })).toBe(1);
    expect(errors).toEqual(Array(2).fill("git could not list this repository's checkouts, so nothing was written. Run this where `git worktree list` works."));
    expect(existsSync(target)).toBe(false);
    expect(existsSync(path.join(folder, "made-up.env"))).toBe(false);
    expect(out).toEqual([]);
  });

  // USE-160: a .git that cannot be looked for is not the same as none. Taking
  // the folder as the only checkout then would let a key into the others.
  it("refuses everything, with the same message and nothing written, when it cannot look for .git", ({ skip }) => {
    skip(process.getuid?.() === 0, "root can look into any folder, so the refusal cannot be shown this way");
    const blocked = path.join(folder, "blocked");
    mkdirSync(blocked);
    // Its owner may not look inside it: .git gives EACCES, not ENOENT.
    chmodSync(blocked, 0o600);
    try {
      const target = path.join(folder, "content-key.txt");
      expect(run(["new", "--out", target], { root: blocked })).toBe(1);
      expect(run(["new", "--made-up", "--out", path.join(folder, "made-up.env")], { root: blocked })).toBe(1);
      expect(errors).toEqual(Array(2).fill("git could not list this repository's checkouts, so nothing was written. Run this where `git worktree list` works."));
      expect(existsSync(target)).toBe(false);
      expect(existsSync(path.join(folder, "made-up.env"))).toBe(false);
      expect(out).toEqual([]);
    } finally {
      chmodSync(blocked, 0o700);
    }
  });

  it("refuses on any other failure to look for .git, whoever runs it", () => {
    // A folder name longer than any disk allows gives ENAMETOOLONG.
    expect(() => checkouts(path.join(folder, "x".repeat(300)))).toThrow("git could not list this repository's checkouts, so nothing was written.");
  });

  it("takes a folder with no .git as the only checkout", () => {
    expect(checkouts(fakeRepository)).toEqual([fakeRepository]);
    expect(run(["new", "--out", path.join(fakeRepository, "content-key.txt")], { root: fakeRepository })).toBe(1);
    expect(run(["new", "--out", path.join(folder, "content-key.txt")], { root: fakeRepository })).toBe(0);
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

  // The README tells the owner to keep the whole lines (USE-153).
  it.each([
    ["both whole lines, as the key file holds them", { CONTENT_KEY: `CONTENT_KEY=${made.key}\n`, CONTENT_KEY_CHECK: `CONTENT_KEY_CHECK=${made.check}` }],
    ["the key's whole line and the check value alone", { CONTENT_KEY: ` CONTENT_KEY=${made.key}`, CONTENT_KEY_CHECK: made.check }],
    ["the key alone and the check value's whole line", { CONTENT_KEY: made.key, CONTENT_KEY_CHECK: `CONTENT_KEY_CHECK=${made.check}\r\n` }],
  ])("prints match for %s", (_name, env) => {
    expect(run(["check"], { env })).toBe(0);
    expect(out).toEqual(["match"]);
  });

  it("prints no match for each setting's line given under the other's name", () => {
    expect(run(["check"], { env: { CONTENT_KEY: `CONTENT_KEY_CHECK=${made.check}`, CONTENT_KEY_CHECK: `CONTENT_KEY=${made.key}` } })).toBe(1);
    expect(run(["check"], { env: { CONTENT_KEY: `CONTENT_KEY_CHECK=${made.key}`, CONTENT_KEY_CHECK: made.check } })).toBe(1);
    expect(out).toEqual(["no match", "no match"]);
    expect(errors).toEqual([]);
  });

  it("matches a pair sealed by the tests' own helper, so the refusals below that use it are about the id", () => {
    const pair = pairUnder("k1");
    expect(keyMatchesCheck(pair.key, pair.check)).toBe(true);
  });

  // Before USE-153 these matched: k01 was a key id beside k1 (decision 124).
  it.each(["k01", "k00", "k001"])("says no match for a key with the id %s and its own check value", (id) => {
    const pair = pairUnder(id);
    expect(keyMatchesCheck(pair.key, pair.check)).toBe(false);
    expect(run(["check"], { env: { CONTENT_KEY: pair.key, CONTENT_KEY_CHECK: pair.check } })).toBe(1);
    expect(out).toEqual(["no match"]);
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

// The upgrade notes for the content key are followed from a checkout
// of main, now that main has the scripts and the migrations (USE-156, item 1,
// fixed in USE-153). Before, the USE-134 note sent the owner to the pull
// request's branch, which was deleted when it merged.
describe("the upgrade notes for the content key, followed from main", () => {
  type Run = { step: string; command: string; script: string | null };

  const NOTES = {
    "USE-134": "## USE-134: each account gets its own content key",
    "USE-153": "## USE-153: content-key follow-ups, before anything is encrypted",
  };
  // The README's sections the notes send the owner to, by the name they give them.
  const SECTIONS: Record<string, string> = { '"The content key"': "### The content key" };
  const [upgradeNotes, readme] = ["docs/UPGRADE_NOTES.md", "README.md"].map((file) => readFileSync(path.join(repository, file), "utf8").split("\n"));
  const scripts = Object.keys(JSON.parse(readFileSync(path.join(repository, "package.json"), "utf8")).scripts);
  const fence = (line: string) => /^\s*```(\S*)\s*$/.exec(line);

  /** A section's lines, from its heading to the next heading of its level or above. */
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

  /** A section's numbered steps, by number: each step's own line and the lines indented under it. */
  function steps(lines: string[]): Map<string, string[]> {
    const found = new Map<string, string[]>();
    let current: string[] | null = null;
    let fenced = false;
    for (const line of lines) {
      const numbered = fenced ? null : /^(\d+)\. /.exec(line);
      if (numbered) found.set(numbered[1], (current = [line]));
      else if (!fenced && /^\S/.test(line)) current = null;
      else current?.push(line);
      if (fence(line)) fenced = !fenced;
    }
    return found;
  }

  /**
   * Follows a section's steps in order: each command of their shell blocks,
   * and the steps of another section where a step sends the owner there, as
   * in `steps 1 to 4 of "The content key"`. Records every pnpm script run and
   * every switch of branch.
   */
  function follow(heading: string) {
    const runs: Run[] = [];
    const switches: string[] = [];

    const command = (step: string, text: string) => {
      // Settings given before a command, as in `NAME=value pnpm …`, are not part of it.
      const words = text.replace(/^(?:[A-Z_][A-Z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*/, "").split(/\s+/);
      if (words[0] === "git" && ["switch", "checkout"].includes(words[1])) switches.push(`step ${step}: ${words.join(" ")}`);
      else if (words[0] === "pnpm" && words[1] !== "install") runs.push({ step, command: words.join(" "), script: words[1] === "exec" ? null : words[1] });
    };

    const walk = (step: string, lines: string[], depth: number) => {
      if (depth > 2) throw new Error(`Step ${step} sends the owner round in a circle.`);
      let shell: boolean | null = null;
      for (const line of lines) {
        const marker = fence(line);
        if (marker && shell === null) shell = /^(sh|bash|shell|zsh)$/.test(marker[1]);
        else if (marker) shell = null;
        else if (shell) {
          for (const part of line.split(/&&|\|\||[;|]/)) if (part.trim()) command(step, part.trim());
        } else if (shell === null) {
          for (const [, first, last = first, name] of line.matchAll(/\bsteps? (\d+)(?: to (\d+))? of ("[^"]+")/g)) {
            if (!SECTIONS[name]) throw new Error(`Step ${step} sends the owner to ${name}, which this test does not follow.`);
            const theirs = steps(section(SECTIONS[name]));
            for (let n = Number(first); n <= Number(last); n += 1) {
              const sent = theirs.get(String(n));
              if (!sent) throw new Error(`${name} has no step ${n}.`);
              walk(`${step}, then ${name} ${n}`, sent, depth + 1);
            }
          }
        }
      }
    };

    for (const [n, lines] of steps(section(heading))) walk(n, lines, 0);
    return { runs, switches };
  }

  const keyAndPush = (runs: Run[]) => runs.filter(({ script, command }) => script === "content-key:new" || command.startsWith("pnpm exec supabase db push"));

  // Every other branch: tests/upgrade-notes.test.ts (USE-160).
  it("names USE-134's deleted branch nowhere, and never says that main lacks the script that makes the key", () => {
    const lines = [...upgradeNotes, ...readme];
    expect(lines.filter((line) => line.includes("use-134-content-keys"))).toEqual([]);
    expect(lines.filter((line) => /\bmain`? (has no|lacks|does not have|doesn't have)\b[^.]*content-key:new/.test(line))).toEqual([]);
  });

  // Applied, each note pushes from main as tests/upgrade-notes.test.ts holds it
  // to (USE-160): onto origin/main for the push, then back to main, and to no
  // other branch.
  it.each(Object.entries(NOTES))("runs, for %s, only scripts that main's package.json has, and switches only to main and back", (_note, heading) => {
    const followed = follow(heading);
    expect(followed.runs.length).toBeGreaterThan(0);
    expect(followed.runs.filter(({ script }) => script !== null && !scripts.includes(script))).toEqual([]);
    expect(followed.switches).toEqual(["step 2: git switch --detach origin/main", "step 2: git switch main"]);
  });

  it("makes the key once and pushes the migration once, for USE-134", () => {
    expect(keyAndPush(follow(NOTES["USE-134"]).runs)).toEqual([
      { step: '1, then "The content key" 1', command: "pnpm content-key:new --out ~/tuckaway-content-key.txt", script: "content-key:new" },
      { step: "2", command: "pnpm exec supabase db push --remote", script: null },
    ]);
  });

  it("pushes the migration once, and makes no key, for USE-153", () => {
    expect(keyAndPush(follow(NOTES["USE-153"]).runs)).toEqual([{ step: "2", command: "pnpm exec supabase db push --remote", script: null }]);
  });
});
