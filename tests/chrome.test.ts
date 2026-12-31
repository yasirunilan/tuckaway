import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { platformOf } from "@/lib/share/install";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import {
  afterLoad,
  ANDROID_USER_AGENT,
  askedFrom,
  APP_WINDOW,
  chromeArguments,
  chromeEnvironment,
  describeOpen,
  describeState,
  findChrome,
  hostAllowed,
  launchChrome,
  MOUSE,
  NO_CHROME,
  openRequests,
  PROFILE_PREFERENCES,
  reaperCommand,
  usualPlaces,
  writeProfilePreferences,
} from "./built/chrome";
import { launchFromHelper } from "./chrome-from-helper";

// Which Chrome the page check runs, and how (USE-167). It never runs one
// with the person's own profile or with a debugging port, and it fails rather
// than skips when there is none. Needs no Chrome: the lookup is given what
// exists, and nothing is started. The reaper's shell script is run, with
// stand-ins for the commands it would use.

const MAC = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Users/someone/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"];
const LINUX = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];

/** A lookup that records each place it was asked about, and finds only `present`. */
function lookup(present: string[]) {
  const asked: string[] = [];
  const exists = (file: string) => {
    asked.push(file);
    return present.includes(file);
  };
  return { asked, exists };
}

describe("finding Chrome", () => {
  it("takes CHROME_PATH first, before any usual place", () => {
    const { asked, exists } = lookup(["/opt/chrome/chrome", ...MAC]);
    expect(findChrome({ CHROME_PATH: "/opt/chrome/chrome" }, exists, "darwin", "/Users/someone")).toBe("/opt/chrome/chrome");
    expect(asked).toEqual(["/opt/chrome/chrome"]);
  });

  it("fails, naming CHROME_PATH, when it is set to something that is not a file, and does not look elsewhere", () => {
    const { asked, exists } = lookup(MAC);
    expect(() => findChrome({ CHROME_PATH: "/nowhere/chrome" }, exists, "darwin", "/Users/someone")).toThrow(/^CHROME_PATH is set to \/nowhere\/chrome, which is not a file\./);
    expect(asked).toEqual(["/nowhere/chrome"]);
  });

  it("treats a blank CHROME_PATH as unset", () => {
    const { exists } = lookup(MAC);
    expect(findChrome({ CHROME_PATH: " " }, exists, "darwin", "/Users/someone")).toBe(MAC[0]);
  });

  it.each([
    ["darwin", MAC],
    ["linux", LINUX],
  ] as const)("tries the usual places on %s in order, and takes the first that holds one", (platform, places) => {
    expect(usualPlaces(platform, "/Users/someone")).toEqual(places);
    const last = lookup([places[places.length - 1]]);
    expect(findChrome({}, last.exists, platform, "/Users/someone")).toBe(places[places.length - 1]);
    expect(last.asked).toEqual(places);
    const second = lookup([places[1], places[2]]);
    expect(findChrome({}, second.exists, platform, "/Users/someone")).toBe(places[1]);
    expect(second.asked).toEqual(places.slice(0, 2));
  });

  it.each(["darwin", "linux", "win32"] as const)("fails with the message that says what to do when %s has none", (platform) => {
    const { exists } = lookup([]);
    expect(() => findChrome({}, exists, platform, "/Users/someone")).toThrow(NO_CHROME);
    expect(NO_CHROME).toBe('No Chrome for the page check. Install Google Chrome, or set CHROME_PATH to a Chrome or Chromium program (README, "Checks").');
  });
});

describe("Chrome's arguments", () => {
  const args = chromeArguments("/tmp/tuckaway-chrome-abc123");

  it("run it headless, over the pipe, with no extensions and the new profile folder given", () => {
    expect(args).toEqual(expect.arrayContaining(["--headless", "--remote-debugging-pipe", "--disable-extensions", "--user-data-dir=/tmp/tuckaway-chrome-abc123"]));
  });

  it("never open a debugging port, turn the sandbox off, or name any other profile folder", () => {
    expect(args.filter((arg) => arg.startsWith("--remote-debugging-port"))).toEqual([]);
    expect(args).not.toContain("--no-sandbox");
    expect(args.filter((arg) => arg.startsWith("--user-data-dir") || arg.startsWith("--profile-directory"))).toEqual(["--user-data-dir=/tmp/tuckaway-chrome-abc123"]);
  });

  it("refuse a profile folder that is not an absolute path, which would not be the new one", () => {
    expect(() => chromeArguments("")).toThrow("Chrome needs a new profile folder of its own, as an absolute path.");
    expect(() => chromeArguments("profile")).toThrow("Chrome needs a new profile folder of its own, as an absolute path.");
  });

  it("let no host name but this computer's own resolve (the app's, and the share check's other site), and turn autofill's queries off", () => {
    expect(args.filter((arg) => arg.startsWith("--host-resolver-rules"))).toEqual(["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"]);
    expect(args).toContain("--disable-features=AutofillServerCommunication");
  });

  // USE-186: check:live's load of the deployed sign-in page.
  it("let the host names given resolve too, each once, and no other", () => {
    const rules = chromeArguments("/tmp/tuckaway-chrome-abc123", ["app.example", "challenges.cloudflare.com", "app.example", "127.0.0.1", "localhost"]).filter((arg) => arg.startsWith("--host-resolver-rules"));
    expect(rules).toEqual(["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE app.example, EXCLUDE challenges.cloudflare.com"]);
  });

  // USE-309: CI's computer has no mouse, so its Chrome has no hover unless told.
  it("leave hover and the pointer to the computer, and say there is a mouse only when asked, with the page still last", () => {
    expect(args.filter((arg) => arg.startsWith("--blink-settings"))).toEqual([]);
    expect(MOUSE).toBe("--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4");
    const mouse = chromeArguments("/tmp/tuckaway-chrome-abc123", [], true);
    expect(mouse.filter((arg) => arg.startsWith("--blink-settings"))).toEqual([MOUSE]);
    expect(mouse.at(-1)).toBe("about:blank");
    expect(mouse.filter((arg) => arg !== MOUSE)).toEqual(args);
  });

  it.each([
    ["a wildcard", "*.example.com"],
    ["every host", "*"],
    ["a comma, which would start another rule", "app.example, MAP * 127.0.0.1"],
    ["a space", "app.example EXCLUDE"],
    ["a port", "app.example:443"],
    ["a scheme", "https://app.example"],
    ["upper case, which a host name in the rules never has", "App.example"],
    ["nothing", ""],
    ["google.com", "google.com"],
    ["a name under google.com", "accounts.google.com"],
    ["Google in another country", "www.google.co.uk"],
    ["a name under .google", "dns.google"],
    ["Google's fonts", "fonts.gstatic.com"],
    ["Google's APIs", "www.googleapis.com"],
    // QA's list (USE-186 round 1): Google runs these too.
    ["Google's videos", "r1.googlevideo.com"],
    ["Google's own sites", "made-up.withgoogle.com"],
    ["Google's short links", "goo.gl"],
    ["Google's databases", "made-up.firebaseio.com"],
    ["Google's hosted apps", "made-up.appspot.com"],
  ])("refuse a host given as %s, before anything starts", (_name, host) => {
    expect(() => chromeArguments("/tmp/tuckaway-chrome-abc123", ["app.example", host])).toThrow("Chrome may be let reach only plain host names that aren't Google's.");
    expect(hostAllowed(host)).toBe(false);
  });

  it.each(["app.example", "challenges.cloudflare.com", "abcdefghijklmnop.supabase.co", "127.0.0.1", "localhost", "googlefans.example", "notgoo.gl.example"])("let a plain host name through: %s", (host) => {
    expect(hostAllowed(host)).toBe(true);
  });
});

describe("the new profile", () => {
  let folder = "";
  afterEach(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  // QA's finding (USE-186 round 1): when a load failed to resolve, Chrome's
  // error page looked google.com up and asked Google's public DNS directly,
  // outside the host rules. The preference that allows it is off.
  it("has the error page's own lookups off, in the preferences Chrome reads as it starts", () => {
    folder = mkdtempSync(path.join(tmpdir(), "tuckaway-profile-test-"));
    writeProfilePreferences(folder);
    expect(JSON.parse(readFileSync(path.join(folder, "Default", "Preferences"), "utf8"))).toEqual({ alternate_error_pages: { enabled: false } });
    expect(PROFILE_PREFERENCES).toEqual({ alternate_error_pages: { enabled: false } });
  });

  // QA's mutation (round 1): without its own check, launchChrome made the
  // profile folder before the hosts were refused, and left it behind.
  it("is never made, nor Chrome started, when a host can't be let through", async () => {
    folder = mkdtempSync(path.join(tmpdir(), "tuckaway-launch-test-"));
    const ran = path.join(folder, "ran");
    const program = path.join(folder, "made-up-chrome");
    writeFileSync(program, `#!/bin/sh
echo ran > '${ran}'
`, { mode: 0o755 });
    const temp = path.join(folder, "temp");
    mkdirSync(temp);
    const saved = { CHROME_PATH: process.env.CHROME_PATH, TMPDIR: process.env.TMPDIR };
    process.env.CHROME_PATH = program;
    process.env.TMPDIR = temp;
    try {
      await expect(launchChrome({ hosts: ["app.example", "www.google.com"] })).rejects.toThrow("Chrome may be let reach only plain host names that aren't Google's.");
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    expect(readdirSync(temp)).toEqual([]);
    expect(existsSync(ran)).toBe(false);
  });
});

// A run that hangs is ended at RUN_MS, and fails. Upper bounds, not
// measurements: a run takes well under a second, and on a busy machine, about
// a load of 57 on 10 cores, the first one went past the old 3 seconds
// (USE-200).
const RUN_MS = 15_000;

// CI's Chrome has hung as it started, answering nothing, so launchChrome
// kills a start that gives no answer and starts Chrome once more (USE-340).
// A made-up Chrome, which CHROME_PATH names, does at each start what the
// case's plan says: hangs (never reads the pipe, and leaves a helper process
// running with its profile folder on its command line, as Chrome's own
// helpers have), answers, answers once and then exits, or exits at once. It
// writes a line to stderr, and writes down its process, its helper's and its
// profile folder.
describe("a Chrome that does not answer as it starts", { timeout: 40_000 }, () => {
  // Short, so the cases are quick; still long enough for the made-up Chrome
  // to answer on a busy machine.
  const START_MS = 4_000;
  let folder = "";
  let launcher = "";
  let temp = "";
  const saved = { CHROME_PATH: process.env.CHROME_PATH, TMPDIR: process.env.TMPDIR };

  beforeAll(() => {
    folder = mkdtempSync(path.join(tmpdir(), "tuckaway-start-test-"));
    const fake = path.join(folder, "made-up-chrome.mjs");
    writeFileSync(
      fake,
      `import { spawn } from "node:child_process";
import { appendFileSync, createReadStream, createWriteStream, readFileSync } from "node:fs";
if (process.argv.includes("--warm")) process.exit(0);
const folder = ${JSON.stringify(folder)};
const done = readFileSync(folder + "/starts", { encoding: "utf8", flag: "a+" }).split("\\n").filter(Boolean).length;
const how = readFileSync(folder + "/plan", "utf8").trim().split("\\n")[done] ?? "hang";
const profile = process.argv.find((one) => one.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
let helper = null;
if (how === "hang") {
  const one = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "--", "--user-data-dir=" + profile], { detached: true, stdio: "ignore" });
  one.unref();
  helper = one.pid;
}
appendFileSync(folder + "/starts", JSON.stringify({ pid: process.pid, helper, profile }) + "\\n");
process.stderr.write("made-up Chrome, start " + (done + 1) + "\\n");
// A made-up Chrome that is never killed still ends.
setTimeout(() => process.exit(0), 60_000);
if (how === "exit") process.exit(1);
if (how === "answer" || how === "answer-then-exit") {
  const from = createReadStream("", { fd: 3 });
  const to = createWriteStream("", { fd: 4 });
  let held = Buffer.alloc(0);
  from.on("data", (chunk) => {
    held = Buffer.concat([held, chunk]);
    for (let end = held.indexOf(0); end !== -1; end = held.indexOf(0)) {
      const { id, method } = JSON.parse(held.subarray(0, end).toString("utf8"));
      held = held.subarray(end + 1);
      if (method === "Browser.close") process.exit(0);
      if (method !== "Browser.getVersion" && how === "answer-then-exit") process.exit(1);
      to.write(JSON.stringify({ id, result: method === "Browser.getVersion" ? { product: "Made-up/1" } : {} }) + "\\0");
    }
  });
  from.on("end", () => process.exit(0));
}
`,
    );
    launcher = path.join(folder, "made-up-chrome");
    writeFileSync(launcher, `#!/bin/sh\nexec '${process.execPath}' '${fake}' "$@"\n`, { mode: 0o755 });
    // Run once here, not first inside a case's time: macOS checks a newly written program the first time it runs (USE-200).
    spawnSync(launcher, ["--warm"], { timeout: RUN_MS });
  }, RUN_MS + 5_000);

  let warned: MockInstance<typeof console.warn>;
  beforeEach(() => {
    temp = path.join(folder, "temp");
    mkdirSync(temp);
    rmSync(path.join(folder, "starts"), { force: true });
    process.env.CHROME_PATH = launcher;
    process.env.TMPDIR = temp;
    warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warned.mockRestore();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const { pid, helper } of starts()) for (const one of [pid, helper]) if (one !== null && alive(one)) process.kill(one, "SIGKILL");
    rmSync(temp, { recursive: true, force: true });
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  type Start = { pid: number; helper: number | null; profile: string };
  const plan = (...steps: ("hang" | "answer" | "answer-then-exit" | "exit")[]) => writeFileSync(path.join(folder, "plan"), steps.join("\n"));
  const starts = (): Start[] => {
    const file = path.join(folder, "starts");
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Start) : [];
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const warnings = () => warned.mock.calls.map((args) => args.join(" "));
  /**
   * Nothing of `start` runs, and its profile folder is gone. A killed helper is
   * no child of this process, so its id lasts until the system collects it, a
   * moment after launchChrome's own look for it by command line finds nothing.
   * One left running lasts far longer than this waits.
   */
  const goneEntirely = async ({ pid, helper, profile }: Start) => {
    expect(alive(pid)).toBe(false);
    if (helper !== null) await vi.waitFor(() => expect(alive(helper)).toBe(false), { timeout: 5_000 });
    expect(existsSync(profile)).toBe(false);
  };

  it("starts Chrome once, and says nothing, when it answers", async () => {
    plan("answer");
    const chrome = await launchChrome({ startMs: START_MS });
    expect(chrome.version).toBe("Made-up/1");
    await chrome.close();
    expect(starts()).toHaveLength(1);
    expect(warnings()).toEqual([]);
    expect(readdirSync(temp)).toEqual([]);
  });

  it("kills a start that gives no answer with every process of its profile, says so in one line, and starts Chrome once more with a new profile", async () => {
    plan("hang", "answer");
    const began = Date.now();
    const chrome = await launchChrome({ startMs: START_MS });
    // About one wait: the hung Chrome is killed, not asked to close and waited for.
    expect(Date.now() - began).toBeLessThan(2 * START_MS);
    expect(starts()).toHaveLength(2);
    const [first, second] = starts();
    expect(first.helper).not.toBeNull();
    await goneEntirely(first);
    expect(second.profile).not.toBe(first.profile);
    expect(existsSync(second.profile)).toBe(true);
    expect(chrome.version).toBe("Made-up/1");
    expect(warnings()).toEqual([`tests/chrome.test.ts: Chrome gave no answer within ${START_MS / 1000} seconds of its start, so it was stopped; starting it once more, with a new profile.`]);
    await chrome.close();
    expect(alive(second.pid)).toBe(false);
    expect(readdirSync(temp)).toEqual([]);
  });

  it("names the test file in its line when a helper in another file asked for Chrome", async () => {
    plan("hang", "answer");
    const chrome = await launchFromHelper({ startMs: START_MS });
    expect(starts()).toHaveLength(2);
    expect(warnings()).toEqual([`tests/chrome.test.ts: Chrome gave no answer within ${START_MS / 1000} seconds of its start, so it was stopped; starting it once more, with a new profile.`]);
    await chrome.close();
  });

  it("fails when the second start gives no answer either, with what each start wrote to stderr, and starts no third", async () => {
    plan("hang", "hang", "answer");
    await expect(launchChrome({ startMs: START_MS })).rejects.toMatchObject({
      message: `Chrome did not start from ${launcher}: neither of two starts gave an answer within ${START_MS / 1000} seconds.
The end of what Chrome wrote to stderr at the first start:
made-up Chrome, start 1

The end of what Chrome wrote to stderr at the second start:
made-up Chrome, start 2
`,
    });
    expect(starts()).toHaveLength(2);
    for (const start of starts()) await goneEntirely(start);
    expect(warnings()).toHaveLength(1);
    expect(readdirSync(temp)).toEqual([]);
  });

  it("does not start a Chrome that exits again", async () => {
    plan("exit", "answer");
    // Its pipe closes as it exits, and either may be heard first.
    await expect(launchChrome({ startMs: START_MS })).rejects.toThrow(
      /^Chrome did not start from .*: Chrome (closed its pipe|exited \(code 1\))\.\nThe end of what Chrome wrote to stderr:\nmade-up Chrome, start 1\n$/,
    );
    expect(starts()).toHaveLength(1);
    expect(warnings()).toEqual([]);
    expect(readdirSync(temp)).toEqual([]);
  });

  it("does not start again a program that can't be started", async () => {
    const notAProgram = path.join(folder, "not-a-program");
    writeFileSync(notAProgram, "", { mode: 0o644 });
    process.env.CHROME_PATH = notAProgram;
    await expect(launchChrome({ startMs: START_MS })).rejects.toThrow(`Chrome did not start from ${notAProgram}: Chrome could not be started from ${notAProgram}:`);
    expect(warnings()).toEqual([]);
    expect(readdirSync(temp)).toEqual([]);
  });

  it("does not start Chrome again for a failure after it has answered", async () => {
    plan("answer-then-exit", "answer");
    const chrome = await launchChrome({ startMs: START_MS });
    await expect(chrome.newTab()).rejects.toThrow(/^Chrome (closed its pipe|exited \(code 1\))\.$/);
    await chrome.close();
    expect(starts()).toHaveLength(1);
    expect(warnings()).toEqual([]);
    expect(readdirSync(temp)).toEqual([]);
  });
});

describe("the file that asked for Chrome", () => {
  const here = "/repo/tests/built/chrome.ts";
  it("is the first file on the stack that is neither chrome.ts nor a package's, as a path from the working folder", () => {
    const stack = `Error
    at askedFrom (/repo/tests/built/chrome.ts:500:10)
    at launchChrome (file:///repo/tests/built/chrome.ts:526:18)
    at freshChrome (/repo/tests/built/page-change.test.ts:90:18)
    at /repo/tests/built/page-change.test.ts:337:11
    at file:///repo/node_modules/@vitest/runner/dist/index.js:1:1`;
    expect(askedFrom(stack, undefined, here, "/repo")).toBe("tests/built/page-change.test.ts");
  });

  it("is read from a file URL, from a frame with no function name, past a package's frames", () => {
    const stack = `Error
    at launchChrome (/repo/tests/built/chrome.ts:526:18)
    at new Promise (<anonymous>)
    at file:///repo/node_modules/@vitest/runner/dist/index.js:1:1
    at node:internal/process/task_queues:105:5
    at file:///repo/scripts/live-policy.mjs:190:19`;
    expect(askedFrom(stack, undefined, here, "/repo")).toBe("scripts/live-policy.mjs");
  });

  it("is the test file vitest is running, when there is one, even with a helper's frames first and none of the test file's", () => {
    const stack = `Error
    at launchChrome (/repo/tests/built/chrome.ts:526:18)
    at /repo/tests/built/added-above-clear-page.ts:212:20
    at file:///repo/node_modules/@vitest/runner/dist/index.js:1:1`;
    expect(askedFrom(stack, "/repo/tests/built/added-above-holds.test.ts", here, "/repo")).toBe("tests/built/added-above-holds.test.ts");
  });

  it("says so when no file on the stack asked", () => {
    expect(askedFrom("Error\n    at launchChrome (/repo/tests/built/chrome.ts:526:18)", undefined, here, "/repo")).toBe("(a file not on the stack)");
  });
});

describe("Chrome's environment", () => {
  const secretish = (name: string) => /KEY|SECRET|TOKEN/i.test(name);
  const shell: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: "/Users/someone",
    TMPDIR: "/var/folders/xy/T",
    LANG: "en_GB.UTF-8",
    LC_ALL: "en_GB.UTF-8",
    CONTENT_KEY: "made-up",
    CONTENT_KEY_CHECK: "made-up",
    SUPABASE_SECRET_KEY: "made-up",
    GH_TOKEN: "made-up",
    AGENT_SESSION_ACCESS_TOKEN: "made-up",
    SSH_AUTH_SOCK: "/private/tmp/agent.sock",
    CHROME_PATH: "/opt/chrome/chrome",
  };

  it("passes on PATH, TMPDIR and the locale alone, with a HOME of its own", () => {
    expect(chromeEnvironment("/tmp/tuckaway-chrome-abc123/home", shell)).toEqual({
      NODE_ENV: "test",
      PATH: "/usr/local/bin:/usr/bin:/bin",
      TMPDIR: "/var/folders/xy/T",
      LANG: "en_GB.UTF-8",
      LC_ALL: "en_GB.UTF-8",
      HOME: "/tmp/tuckaway-chrome-abc123/home",
    });
  });

  it("holds no name with KEY, SECRET or TOKEN in it, from this run's own environment either", () => {
    // This run's environment holds the made-up content key (tests/content-key-setup.ts), so the check cannot pass on one that had none.
    expect(Object.keys(process.env).filter(secretish)).toEqual(expect.arrayContaining(["CONTENT_KEY", "CONTENT_KEY_CHECK"]));
    expect(Object.keys(chromeEnvironment("/tmp/tuckaway-chrome-abc123/home")).filter(secretish)).toEqual([]);
    expect(Object.keys(chromeEnvironment("/tmp/tuckaway-chrome-abc123/home", shell)).filter(secretish)).toEqual([]);
  });

  it("refuses a home folder that is not an absolute path", () => {
    expect(() => chromeEnvironment("", shell)).toThrow("Chrome needs a home folder of its own, as an absolute path.");
    expect(() => chromeEnvironment("home", shell)).toThrow("Chrome needs a home folder of its own, as an absolute path.");
  });
});

describe("the reaper", { timeout: RUN_MS + 15_000 }, () => {
  // Stand-ins named pgrep, pkill, rm and sleep, alone on the reaper's PATH,
  // that only write down how they were called: nothing is killed or removed.
  let bin = "";
  let calls = "";
  beforeAll(() => {
    bin = mkdtempSync(path.join(tmpdir(), "tuckaway-reaper-test-"));
    calls = path.join(bin, "calls");
    for (const name of ["pgrep", "pkill", "rm", "sleep"]) {
      // pgrep finds nothing, as when Chrome has gone.
      writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\nexit ${name === "pgrep" ? 1 : 0}\n`, { mode: 0o755 });
    }
    // Each is run once here, not first inside a case's time: macOS checks a
    // newly written program the first time it runs (USE-200).
    for (const name of ["pgrep", "pkill", "rm", "sleep"]) spawnSync(path.join(bin, name), { timeout: RUN_MS });
  }, RUN_MS * 4 + 15_000);
  afterAll(() => rmSync(bin, { recursive: true, force: true }));

  function run(profile: string, watched: number, temp: string) {
    rmSync(calls, { force: true });
    const { file, args, env } = reaperCommand(profile, watched, temp, { NODE_ENV: "test", PATH: bin });
    const ran = spawnSync(file, args, { env, timeout: RUN_MS });
    return { status: ran.status, calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
  }

  const TEMP = "/nowhere/temp";
  // No process has this number, so the reaper goes straight on.
  const GONE = 2_147_483_647;

  it("kills what is left of Chrome and removes the folder once the test process has gone", () => {
    const folder = `${TEMP}/tuckaway-chrome-Ab3dE9`;
    expect(run(folder, GONE, TEMP)).toEqual({ status: 0, calls: [`pgrep -f ${folder}`, `pkill -KILL -f ${folder}`, "sleep 1", `rm -rf ${folder}`] });
  });

  it("takes a folder that mkdtemp makes in this computer's temporary folder", () => {
    const temp = path.resolve(tmpdir());
    const folder = mkdtempSync(path.join(temp, "tuckaway-chrome-"));
    try {
      expect(run(folder, GONE, temp)).toEqual({ status: 0, calls: expect.arrayContaining([`pkill -KILL -f ${folder}`, `rm -rf ${folder}`]) });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  // Watched here is the test process, which is running: should the check
  // ever let one of these through, the reaper waits, and still acts on none.
  it.each([
    ["an empty folder", ""],
    ["the root", "/"],
    ["the temporary folder itself", TEMP],
    ["the prefix without mkdtemp's six characters", `${TEMP}/tuckaway-chrome-`],
    ["five characters", `${TEMP}/tuckaway-chrome-abc12`],
    ["seven characters", `${TEMP}/tuckaway-chrome-abc1234`],
    ["six characters that climb out of the folder", `${TEMP}/tuckaway-chrome-a/../x`],
    ["a pattern", `${TEMP}/tuckaway-chrome-abc12*`],
    ["another name", `${TEMP}/tuckaway-cache-abc123`],
    ["a folder further down", `${TEMP}/x/tuckaway-chrome-abc123`],
    ["a folder beside the temporary one", `${TEMP}x/tuckaway-chrome-abc123`],
    ["a folder elsewhere", "/elsewhere/tuckaway-chrome-abc123"],
  ])("refuses %s, with status 2, and calls nothing", (_, folder) => {
    expect(run(folder, process.pid, TEMP)).toEqual({ status: 2, calls: [] });
  });

  it.each([
    ["empty", ""],
    ["relative", "temp"],
  ])("refuses a temporary folder that is %s", (_, temp) => {
    expect(run(`${temp}/tuckaway-chrome-abc123`, process.pid, temp)).toEqual({ status: 2, calls: [] });
  });

  it("has a command line that `pgrep -f tuckaway-chrome-` does not find, so that it finds Chrome alone", () => {
    const { file, args } = reaperCommand("/nowhere/temp/tuckaway-chrome-Ab3dE9", process.pid, "/nowhere/temp");
    expect([file, ...args].join(" ")).not.toContain("tuckaway-chrome-");
  });
});

// The share check (USE-212, ./built/share-gate.test.ts) plays the installed
// app's window on an Android phone: Chrome 159 ignores `display-mode` in
// Emulation.setEmulatedMedia, so the window's script answers that one query.
describe("the installed app's window on Android", () => {
  /** Runs the window's script on a stand-in window, whose own matchMedia matches only "all". */
  function appWindow() {
    const asked: string[] = [];
    const window: { matchMedia: (query: string) => { matches: boolean; media: string } } = {
      matchMedia: (query) => {
        asked.push(query);
        return { matches: query === "all", media: query };
      },
    };
    new Function("window", APP_WINDOW)(window);
    return { window, asked };
  }

  it("matches the installed window's display mode", () => {
    const { window } = appWindow();
    expect(window.matchMedia("(display-mode: standalone)").matches).toBe(true);
  });

  it("leaves every other query to the browser", () => {
    const { window, asked } = appWindow();
    expect(window.matchMedia("(prefers-reduced-motion: reduce)")).toEqual({ matches: false, media: "(prefers-reduced-motion: reduce)" });
    expect(window.matchMedia("(display-mode: browser)").matches).toBe(false);
    expect(asked).toEqual(["(prefers-reduced-motion: reduce)", "(display-mode: browser)"]);
  });

  it("has a user agent the app reads as Android", () => {
    expect(platformOf(ANDROID_USER_AGENT, 5)).toBe("android");
  });
});

// USE-200, Done when 3: only the page check waits for late reports. Every
// other built test opens its pages as it did before, with the half second's
// settle, so a slow machine doesn't push them toward their limits.
describe("what a page open waits for once the page has loaded", () => {
  it("is the half second's settle by default, and the watch for a late violation only when asked", () => {
    expect(afterLoad({})).toEqual({ watch: false, ms: 500 });
    expect(afterLoad({ watchLate: false })).toEqual({ watch: false, ms: 500 });
    expect(afterLoad({ watchLate: true })).toEqual({ watch: true, ms: 5_000 });
  });

  it("is asked for the watch by the page check alone", () => {
    const built = path.join(import.meta.dirname, "built");
    const asking = readdirSync(built)
      .filter((file) => file.endsWith(".ts") && file !== "chrome.ts")
      .filter((file) => readFileSync(path.join(built, file), "utf8").includes("watchLate"));
    expect(asking).toEqual(["page-policy.test.ts"]);
  });
});

// So that a load that hangs once, on this computer or in CI, says what it
// waited for: it can't be made to hang again to find out (USE-421). What a
// real Chrome reports is in ./built/chrome-load.test.ts.
describe("a page load that never ends", () => {
  const TAB = "tab-1";
  const sent = (requestId: string, url: string, { type = "Script", frameId = "page", loaderId = "load-1", sessionId = TAB } = {}) => ({
    method: "Network.requestWillBeSent",
    sessionId,
    params: { requestId, frameId, loaderId, type, request: { url, headers: { cookie: "MADE-UP-COOKIE" } } },
  });
  const then = (what: "responseReceived" | "loadingFinished" | "loadingFailed" | "dataReceived", requestId: string, sessionId = TAB) => ({ method: `Network.${what}`, sessionId, params: { requestId } });
  const shows = (loaderId: string, { id = "page", parentId = undefined as string | undefined, sessionId = TAB } = {}) => ({ method: "Page.frameNavigated", sessionId, params: { frame: { id, parentId, loaderId } } });
  const paths = (open: { url: string }[]) => open.map(({ url }) => new URL(url).pathname);
  const headers = (requestId: string, statusCode: number) => ({ method: "Network.responseReceivedExtraInfo", sessionId: TAB, params: { requestId, statusCode, headers: { "set-cookie": "MADE-UP-COOKIE" }, headersText: "MADE-UP-HEADERS" } });

  it("names what hasn't ended by its path and type alone, with how long it has been open and whether its answer had begun", () => {
    const requests = openRequests();
    requests.take(sent("1", "http://127.0.0.1:3000/settings?note=MADE-UP-QUERY#MADE-UP-HASH", { type: "Document" }), 1_000);
    requests.take(then("responseReceived", "1"), 1_050);
    requests.take(sent("2", "http://127.0.0.1:3000/_next/static/a.js"), 1_100);
    requests.take(sent("3", "data:text/css,MADE-UP-DATA", { type: "Stylesheet" }), 1_100);
    const said = describeOpen(requests.of(TAB, 0), 21_000);
    expect(said.split("\n")).toEqual([
      "Requests that hadn't ended:",
      "  /settings (Document), open for 20.0 s, its answer had begun",
      "  /_next/static/a.js (Script), open for 19.9 s, no answer seen",
      "  data: (Stylesheet), open for 19.9 s, no answer seen",
    ]);
    expect(said).not.toContain("MADE-UP");
  });

  it("says of a script that its answer had begun, once its headers were there: Chrome holds its own answer event back until more has come", () => {
    const requests = openRequests();
    requests.take(sent("1", "http://127.0.0.1:3000/a.js"), 0);
    requests.take(headers("1", 200), 10);
    expect(describeOpen(requests.of(TAB, 0), 20_000)).toBe("Requests that hadn't ended:\n  /a.js (Script), open for 20.0 s, its answer had begun");
  });

  it("says so too when Chrome tells of the headers before the request itself, and of no other request", () => {
    const requests = openRequests();
    requests.take(headers("1", 200), 0);
    requests.take(sent("1", "http://127.0.0.1:3000/a.js"), 0);
    requests.take(sent("1", "http://127.0.0.1:3000/b.js", { sessionId: "tab-2" }), 0);
    expect(describeOpen(requests.of(TAB, 0), 20_000)).toBe("Requests that hadn't ended:\n  /a.js (Script), open for 20.0 s, its answer had begun");
    expect(describeOpen(requests.of("tab-2", 0), 20_000)).toBe("Requests that hadn't ended:\n  /b.js (Script), open for 20.0 s, no answer seen");
    // A redirect's headers say nothing of the address it leads to, however early they come.
    requests.take(headers("2", 307), 0);
    requests.take(sent("2", "http://127.0.0.1:3000/", { type: "Document" }), 0);
    requests.take(sent("2", "http://127.0.0.1:3000/sign-in", { type: "Document" }), 0);
    expect(describeOpen(requests.of(TAB, 0), 20_000)).toContain("  /sign-in (Document), open for 20.0 s, no answer seen");
  });

  it("leaves out what ended, well or badly, and another tab's", () => {
    const requests = openRequests();
    for (const id of ["1", "2", "3"]) requests.take(sent(id, `http://127.0.0.1:3000/${id}.js`), 0);
    // Another tab's own request may have the same number, and its end ends only that one.
    requests.take(sent("3", "http://127.0.0.1:3000/3.js", { sessionId: "tab-2" }), 0);
    requests.take(then("loadingFinished", "1"), 5);
    requests.take(then("loadingFailed", "2"), 5);
    requests.take(then("loadingFinished", "3", "tab-2"), 5);
    requests.take(then("dataReceived", "3"), 6);
    expect(paths(requests.of(TAB, 0))).toEqual(["/3.js"]);
  });

  it("leaves out what the page before had sent, and what it leaves behind when the new one takes its place", () => {
    const requests = openRequests();
    requests.take(sent("1", "http://127.0.0.1:3000/before.js"), 0);
    requests.take(sent("2", "http://127.0.0.1:3000/new", { type: "Document", loaderId: "load-2" }), 1_000);
    requests.take(sent("3", "http://127.0.0.1:3000/late.js"), 1_001);
    requests.take(sent("4", "http://127.0.0.1:3000/framed.js", { frameId: "frame", loaderId: "load-1f" }), 1_002);
    // Never answered: the page before is still there, and goes on sending.
    expect(paths(requests.of(TAB, 1_000))).toEqual(["/new", "/late.js", "/framed.js"]);
    // Another tab's page takes nothing of this one's with it.
    requests.take(shows("load-9", { sessionId: "tab-2" }), 1_003);
    expect(paths(requests.of(TAB, 0))).toHaveLength(4);
    // Its answer has begun, so the new page is shown.
    requests.take(shows("load-2"), 1_004);
    expect(paths(requests.of(TAB, 0))).toEqual(["/new"]);
  });

  it("names what the frames in the page wait for, until a frame moves on", () => {
    const requests = openRequests();
    requests.take(sent("1", "http://127.0.0.1:3000/a.js"), 0);
    requests.take(sent("2", "http://127.0.0.1:3000/frame.js", { frameId: "frame", loaderId: "load-1f" }), 0);
    requests.take(sent("3", "http://127.0.0.1:3000/other.js", { frameId: "other", loaderId: "load-1o" }), 0);
    expect(paths(requests.of(TAB, 0))).toEqual(["/a.js", "/frame.js", "/other.js"]);
    requests.take(shows("load-2f", { id: "frame", parentId: "page" }), 10);
    expect(paths(requests.of(TAB, 0))).toEqual(["/a.js", "/other.js"]);
  });

  it("follows a redirect to its next address, which hasn't been answered", () => {
    const requests = openRequests();
    requests.take(sent("1", "http://127.0.0.1:3000/", { type: "Document" }), 0);
    requests.take(then("responseReceived", "1"), 10);
    requests.take(sent("1", "http://127.0.0.1:3000/sign-in", { type: "Document" }), 1_000);
    // The redirect's own headers can be told after the next request.
    requests.take(headers("1", 307), 1_001);
    expect(describeOpen(requests.of(TAB, 0), 21_000)).toContain("  /sign-in (Document), open for 20.0 s, no answer seen");
  });

  it("says when nothing was open, and how many more there were than it names", () => {
    expect(describeOpen([], 0)).toBe("No request was open.");
    const many = Array.from({ length: 23 }, (_, at) => ({ url: `http://127.0.0.1:3000/${at}.js`, type: "Script", sentAt: 0, answered: false }));
    const lines = describeOpen(many, 1_000).split("\n");
    expect(lines).toHaveLength(1 + 20 + 1);
    expect(lines.at(-1)).toBe("  and 3 more");
  });

  it("says whether the page still answered, and never in the page's own words", () => {
    expect(describeState("interactive")).toBe('The page still answered: its document.readyState was "interactive".');
    expect(describeState(null)).toBe("The page gave no answer within 2 seconds when asked how far it had loaded.");
    expect(describeState("MADE-UP-WORDS")).toBe("The page still answered, but not with a document.readyState.");
  });
});
