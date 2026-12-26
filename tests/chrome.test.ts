import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { platformOf } from "@/lib/share/install";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  afterLoad,
  ANDROID_USER_AGENT,
  APP_WINDOW,
  chromeArguments,
  chromeEnvironment,
  findChrome,
  hostAllowed,
  launchChrome,
  MOUSE,
  NO_CHROME,
  PROFILE_PREFERENCES,
  reaperCommand,
  usualPlaces,
  writeProfilePreferences,
} from "./built/chrome";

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

// A run that hangs is ended at RUN_MS, and fails. Upper bounds, not
// measurements: a run takes well under a second, and on a busy machine, about
// a load of 57 on 10 cores, the first one went past the old 3 seconds
// (USE-200).
const RUN_MS = 15_000;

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
