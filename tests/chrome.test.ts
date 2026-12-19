import { describe, expect, it } from "vitest";

import { chromeArguments, findChrome, NO_CHROME, usualPlaces } from "./built/chrome";

// Which Chrome the page check runs, and how (USE-167). It never runs one
// with the person's own profile or with a debugging port, and it fails rather
// than skips when there is none. Needs no Chrome: the lookup is given what
// exists, and nothing is started.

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
});
