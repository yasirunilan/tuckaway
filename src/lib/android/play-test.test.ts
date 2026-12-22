import { beforeEach, describe, expect, it, vi } from "vitest";

// The two settings of the invitation to the Play test (USE-174, threat 254):
// what turns it on, what turns it off, and that each setting at fault is
// reported once per process, by name and never by value.

let playTestLinks: typeof import("./play-test").playTestLinks;
let isAndroidUserAgent: typeof import("./play-test").isAndroidUserAgent;
let resetPlayTestReports: typeof import("./play-test").resetPlayTestReports;

beforeEach(async () => {
  // Each test starts with a fresh copy of the module and nothing reported yet.
  vi.resetModules();
  ({ playTestLinks, isAndroidUserAgent, resetPlayTestReports } = await import("./play-test"));
  resetPlayTestReports();
});

const PACKAGE = "com.example.tuckaway";
// Made up: 32 upper-case hex pairs, the form Play Console shows.
const FINGERPRINT = Array.from({ length: 32 }, (_, n) => (n * 7).toString(16).padStart(2, "0").toUpperCase()).join(":");
const OPT_IN = `https://play.google.com/apps/testing/${PACKAGE}`;
const GROUP = "https://groups.google.com/g/tuckaway-testers";
const ANDROID = { ANDROID_APP_PACKAGE: PACKAGE, ANDROID_APP_SHA256: FINGERPRINT };

const PACKAGE_LINE = "PLAY_TEST_OPT_IN_URL is set but ANDROID_APP_PACKAGE is blank; the Play test invitation is off.";
const OPT_IN_LINE = "PLAY_TEST_OPT_IN_URL is not this app's closed-test link; the Play test invitation is off. See .env.example.";
const GROUP_LINE = "PLAY_TEST_GROUP_URL is blank or not a Google Group address; the Play test invitation is off. See .env.example.";

/** Asks twice, as two requests would, and returns the answers and every line logged. */
function askTwice(env: Record<string, string | undefined>) {
  const log = vi.fn();
  const answers = [playTestLinks(env, log), playTestLinks(env, log)];
  return { answers, lines: log.mock.calls.map(([line]) => line as string) };
}

describe("playTestLinks", () => {
  it.each([undefined, "", "   ", "\n"])("is off, saying nothing, while PLAY_TEST_OPT_IN_URL is %j, whatever the group holds", (optIn) => {
    for (const group of [undefined, "", GROUP, "https://example.org/not-a-group"]) {
      const { answers, lines } = askTwice({ ...ANDROID, PLAY_TEST_OPT_IN_URL: optIn, PLAY_TEST_GROUP_URL: group });
      expect(answers).toEqual([null, null]);
      expect(lines).toEqual([]);
    }
    // With no Android app either.
    expect(askTwice({ PLAY_TEST_OPT_IN_URL: optIn }).lines).toEqual([]);
  });

  it.each([
    [OPT_IN, GROUP],
    [`${OPT_IN}/`, `${GROUP}/`],
    [`  ${OPT_IN}\n`, ` ${GROUP} `],
    [OPT_IN, "https://groups.google.com/g/Tuckaway.Testers_2026"],
    [OPT_IN, `https://groups.google.com/g/a${"b".repeat(63)}`],
  ])("is on for %j and %j, saying nothing", (optIn, group) => {
    const { answers, lines } = askTwice({ ...ANDROID, PLAY_TEST_OPT_IN_URL: optIn, PLAY_TEST_GROUP_URL: group });
    expect(answers).toEqual([
      { optIn: optIn.trim(), group: group.trim() },
      { optIn: optIn.trim(), group: group.trim() },
    ]);
    expect(lines).toEqual([]);
  });

  it.each([
    `http://play.google.com/apps/testing/${PACKAGE}`,
    `https://play.google.com.example.org/apps/testing/${PACKAGE}`,
    `https://example.org/play.google.com/apps/testing/${PACKAGE}`,
    `https://someone@play.google.com/apps/testing/${PACKAGE}`,
    `https://play.google.com:443/apps/testing/${PACKAGE}`,
    `${OPT_IN}?id=${PACKAGE}`,
    `${OPT_IN}?utm_source=tuckaway`,
    `${OPT_IN}#join`,
    `${OPT_IN}//`,
    `${OPT_IN}/more`,
    "https://play.google.com/apps/internaltest/4700000000000000000",
    `https://play.google.com/store/apps/details?id=${PACKAGE}`,
    "https://play.google.com/apps/testing/com.example.other",
    `${OPT_IN}.other`,
    "https://play.google.com/apps/testing/com.example. tuckaway",
    `https://play.google.com/apps/testing%2F${PACKAGE}`,
    `HTTPS://PLAY.GOOGLE.COM/apps/testing/${PACKAGE}`,
    `javascript:alert(1)//${OPT_IN}`,
  ])("is off for the opt-in link %j, and says so once, without the value", (optIn) => {
    const { answers, lines } = askTwice({ ...ANDROID, PLAY_TEST_OPT_IN_URL: optIn, PLAY_TEST_GROUP_URL: GROUP });
    expect(answers).toEqual([null, null]);
    expect(lines).toEqual([OPT_IN_LINE]);
  });

  it("is off with no Android app, and names the package setting once", () => {
    const { answers, lines } = askTwice({ PLAY_TEST_OPT_IN_URL: OPT_IN, PLAY_TEST_GROUP_URL: GROUP, ANDROID_APP_PACKAGE: " ", ANDROID_APP_SHA256: "" });
    expect(answers).toEqual([null, null]);
    expect(lines).toEqual([PACKAGE_LINE]);
  });

  it("does not throw on Android settings the build would refuse: there is no package the link could be for", () => {
    const { answers, lines } = askTwice({ PLAY_TEST_OPT_IN_URL: OPT_IN, PLAY_TEST_GROUP_URL: GROUP, ANDROID_APP_PACKAGE: PACKAGE });
    expect(answers).toEqual([null, null]);
    expect(lines).toEqual([PACKAGE_LINE]);
  });

  it.each([undefined, "", "  "])("is off while the opt-in link is set and the group is %j, and names the group once", (group) => {
    const { answers, lines } = askTwice({ ...ANDROID, PLAY_TEST_OPT_IN_URL: OPT_IN, PLAY_TEST_GROUP_URL: group });
    expect(answers).toEqual([null, null]);
    expect(lines).toEqual([GROUP_LINE]);
  });

  it.each([
    "http://groups.google.com/g/tuckaway-testers",
    "https://groups.google.com.example.org/g/tuckaway-testers",
    "https://example.org/g/tuckaway-testers",
    "https://groups.google.com/a/example.org/g/tuckaway-testers",
    "https://groups.google.com/g/tuckaway-testers/about",
    "https://groups.google.com/g/tuckaway-testers?hl=en",
    "https://groups.google.com/g/tuckaway-testers#join",
    "https://groups.google.com:443/g/tuckaway-testers",
    "https://someone@groups.google.com/g/tuckaway-testers",
    "https://groups.google.com/g/tuckaway testers",
    "https://groups.google.com/g/tuckaway\ttesters",
    "https://groups.google.com/g/tuckaway%2Ftesters",
    "https://groups.google.com/g/-tuckaway",
    "https://groups.google.com/g/",
    `https://groups.google.com/g/a${"b".repeat(64)}`,
    "groups.google.com/g/tuckaway-testers",
    "javascript:alert(1)",
  ])("is off for the group %j, and names the group once, without the value", (group) => {
    const { answers, lines } = askTwice({ ...ANDROID, PLAY_TEST_OPT_IN_URL: OPT_IN, PLAY_TEST_GROUP_URL: group });
    expect(answers).toEqual([null, null]);
    expect(lines).toEqual([GROUP_LINE]);
  });

  it("names both settings when both are at fault, each once", () => {
    const { answers, lines } = askTwice({ ...ANDROID, PLAY_TEST_OPT_IN_URL: "https://play.google.com/apps/testing/com.example.other", PLAY_TEST_GROUP_URL: "https://example.org/g/x" });
    expect(answers).toEqual([null, null]);
    expect(lines).toEqual([OPT_IN_LINE, GROUP_LINE]);

    // No Android app and no group, as in a new process.
    resetPlayTestReports();
    const blank = askTwice({ PLAY_TEST_OPT_IN_URL: OPT_IN, PLAY_TEST_GROUP_URL: "" });
    expect(blank.answers).toEqual([null, null]);
    expect(blank.lines).toEqual([PACKAGE_LINE, GROUP_LINE]);
  });

  it("reports each fault once per process, however often it is asked, and a fault found later still once", () => {
    const log = vi.fn();
    playTestLinks({ ...ANDROID, PLAY_TEST_OPT_IN_URL: OPT_IN, PLAY_TEST_GROUP_URL: "" }, log);
    playTestLinks({ ...ANDROID, PLAY_TEST_OPT_IN_URL: "https://play.google.com/apps/testing/x.y", PLAY_TEST_GROUP_URL: "" }, log);
    playTestLinks({ ...ANDROID, PLAY_TEST_OPT_IN_URL: "https://play.google.com/apps/testing/x.y", PLAY_TEST_GROUP_URL: "" }, log);
    expect(log.mock.calls).toEqual([[GROUP_LINE], [OPT_IN_LINE]]);
  });

  it("reports a fault once for the whole server, though Next.js bundles a copy of this module for each route that uses it", async () => {
    const home = playTestLinks;
    vi.resetModules();
    const { playTestLinks: endpoint } = await import("./play-test");
    expect(endpoint).not.toBe(home);
    const log = vi.fn();
    const env = { ...ANDROID, PLAY_TEST_OPT_IN_URL: OPT_IN, PLAY_TEST_GROUP_URL: "" };
    expect([home(env, log), endpoint(env, log), home(env, log)]).toEqual([null, null, null]);
    expect(log.mock.calls).toEqual([[GROUP_LINE]]);
  });

  it("writes to the server's error log by default", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(playTestLinks({ ...ANDROID, PLAY_TEST_OPT_IN_URL: OPT_IN, PLAY_TEST_GROUP_URL: "x" })).toBeNull();
      expect(error.mock.calls).toEqual([[GROUP_LINE]]);
    } finally {
      error.mockRestore();
    }
  });

  it("reads the deployment's settings when given none", () => {
    vi.stubEnv("ANDROID_APP_PACKAGE", PACKAGE);
    vi.stubEnv("ANDROID_APP_SHA256", FINGERPRINT);
    vi.stubEnv("PLAY_TEST_OPT_IN_URL", OPT_IN);
    vi.stubEnv("PLAY_TEST_GROUP_URL", GROUP);
    try {
      expect(playTestLinks()).toEqual({ optIn: OPT_IN, group: GROUP });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("isAndroidUserAgent", () => {
  it.each([
    ["a phone's Chrome", "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", true],
    ["a tablet's Chrome", "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", true],
    ["Samsung Internet", "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", true],
    ["Firefox on Android", "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0", true],
    ["an iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", false],
    ["an iPad, which asks for the desktop site", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", false],
    ["an older iPad", "Mozilla/5.0 (iPad; CPU OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1", false],
    ["a computer's Chrome", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", false],
    ["Android Chrome's desktop site", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", false],
    ["no user agent", null, false],
    ["an empty one", "", false],
  ])("%s: %s", (_what, userAgent, android) => {
    expect(isAndroidUserAgent(userAgent)).toBe(android);
  });
});
