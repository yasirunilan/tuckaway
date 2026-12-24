import { describe, expect, it, vi } from "vitest";

import { contentSecurityPolicy } from "@/lib/security/headers";

import { type Chrome, type ChromeTab, type DocumentAnswer, type PageReport, PageThrew } from "../tests/built/chrome";
import { checkPagePolicy, describeListed, describeReported, notRun, policyHosts, shownAddress, violationLines } from "./live-policy.mjs";

// check:live's load of the deployed sign-in page in Chrome (USE-186), without
// a browser: which hosts Chrome is let reach, how a violation is named, and
// what counts as a check not run. Chrome itself is driven in
// tests/built/check-live-policy.test.ts, against pages on this computer.

const NONCE = "bWFkZS11cC1ub25jZS0wMTIz";
const STORAGE = "https://abcdefghijklmnop.supabase.co";
const ADDRESS = "https://app.example/sign-in";

describe("the hosts Chrome may reach", () => {
  it("are those the app's own policy names on a page with the security check: Cloudflare's and the sign-in service's", () => {
    const policy = contentSecurityPolicy({ nonce: NONCE, storageOrigin: STORAGE, development: false, turnstile: true });
    expect(policyHosts(policy)).toEqual(["challenges.cloudflare.com", "abcdefghijklmnop.supabase.co"]);
  });

  it("are the sign-in service's alone without the security check", () => {
    expect(policyHosts(contentSecurityPolicy({ nonce: NONCE, storageOrigin: STORAGE, development: false, turnstile: false }))).toEqual(["abcdefghijklmnop.supabase.co"]);
  });

  it("take each host from its source, without scheme, port or path, and each once", () => {
    const policy = "default-src 'self'; img-src https://img.example:8443/pictures/ cdn.example; font-src HTTPS://CDN.EXAMPLE/fonts; connect-src wss://live.example";
    expect(policyHosts(policy)).toEqual(["img.example", "cdn.example", "live.example"]);
  });

  it("leave out keywords, nonces, schemes alone, wildcards and anything that isn't a plain host name", () => {
    const policy = `script-src 'self' 'nonce-${NONCE}' 'strict-dynamic' https: blob: data: * *.example.com https://*.example.org; img-src a.example,MAP b.example' 'unsafe-inline'`;
    expect(policyHosts(policy)).toEqual([]);
  });

  it("leave out every host of Google's, so Chrome calls no Google service", () => {
    const policy =
      "script-src https://www.google.com https://www.gstatic.com https://made-up.appspot.com; style-src https://fonts.googleapis.com; frame-src https://www.youtube.com https://made-up.withgoogle.com; " +
      "connect-src https://dns.google https://www.google.co.uk https://made-up.firebaseio.com https://goo.gl; media-src https://r1.googlevideo.com";
    expect(policyHosts(policy)).toEqual([]);
  });

  it("leave out hosts named only where nothing is loaded from while the page loads", () => {
    expect(policyHosts("form-action https://form.example; frame-ancestors https://frame.example; base-uri https://base.example; report-uri https://report.example/r")).toEqual([]);
  });

  it("are none for no policy", () => {
    expect(policyHosts(null)).toEqual([]);
    expect(policyHosts("")).toEqual([]);
  });
});

describe("a violation's line", () => {
  it("names a web address by its origin and path, never its query, fragment, user name or password", () => {
    expect(shownAddress("https://user:pass@blocked.example:8443/a/b.png?token=made-up-secret#part")).toBe("https://blocked.example:8443/a/b.png");
    expect(describeReported({ effectiveDirective: "img-src", blockedURI: "https://blocked.example/a.png?token=made-up-secret", sourceFile: "https://app.example/x.js?q=1", lineNumber: 1, columnNumber: 2 })).toBe(
      "img-src refused https://blocked.example/a.png",
    );
  });

  it("names any other address by its scheme alone", () => {
    expect(shownAddress("data:text/html,made-up page words")).toBe("data:");
    expect(shownAddress("blob:https://app.example/0b7c6d1e-0000-4000-8000-000000000000")).toBe("blob:");
  });

  it("names what the browser gives in place of an address by that word", () => {
    expect(describeReported({ effectiveDirective: "script-src-elem", blockedURI: "inline", sourceFile: "", lineNumber: 0, columnNumber: 0 })).toBe("script-src-elem refused inline");
    expect(describeReported({ effectiveDirective: "script-src", blockedURI: "eval", sourceFile: "", lineNumber: 0, columnNumber: 0 })).toBe("script-src refused eval");
    expect(describeReported({ effectiveDirective: "style-src-attr", blockedURI: "", sourceFile: "", lineNumber: 0, columnNumber: 0 })).toBe("style-src-attr refused something unnamed");
  });

  it("names Chrome's issue by its directive, address and type", () => {
    expect(describeListed({ type: "kURLViolation", directive: "img-src", blockedURL: "https://blocked.example/a.png?token=made-up-secret", sourceFile: "", lineNumber: 0, columnNumber: 0 })).toBe(
      "img-src refused https://blocked.example/a.png (Chrome's kURLViolation)",
    );
    expect(describeListed({ type: "kInlineViolation", directive: "script-src-elem", blockedURL: "", sourceFile: "", lineNumber: 0, columnNumber: 0 })).toBe("script-src-elem refused (Chrome's kInlineViolation)");
  });

  it("shows nothing of a directive, address or type that isn't in its expected shape, as the page sends them", () => {
    expect(describeReported({ effectiveDirective: "img-src made-up page words", blockedURI: "made-up page words", sourceFile: "", lineNumber: 0, columnNumber: 0 })).toBe(
      "a directive that can't be shown refused an address that can't be shown",
    );
    expect(describeListed({ type: "made-up words", directive: "", blockedURL: "", sourceFile: "", lineNumber: 0, columnNumber: 0 })).toBe("a directive that can't be shown refused (Chrome's issue)");
  });

  it("cuts a very long path", () => {
    expect(shownAddress(`https://blocked.example/${"a".repeat(300)}`)).toBe(`https://blocked.example/${"a".repeat(199)}…`);
  });
});

describe("the lines for what a load refused", () => {
  const event = (effectiveDirective: string, blockedURI: string) => ({ effectiveDirective, blockedURI, sourceFile: "", lineNumber: 0, columnNumber: 0 });
  const issue = (type: string, directive: string, blockedURL: string) => ({ type, directive, blockedURL, sourceFile: "", lineNumber: 0, columnNumber: 0 });

  it("fold Chrome's issue into the page's report of the same thing, an inline script's too", () => {
    expect(
      violationLines({
        events: [event("img-src", "https://blocked.example/a.png"), event("script-src-elem", "inline")],
        issues: [issue("kURLViolation", "img-src", "https://blocked.example/a.png?q=1"), issue("kInlineViolation", "script-src-elem", "")],
      }),
    ).toEqual(["img-src refused https://blocked.example/a.png", "script-src-elem refused inline"]);
  });

  it("keep an issue the page didn't report: another directive or another address", () => {
    expect(
      violationLines({
        events: [event("img-src", "https://blocked.example/a.png")],
        issues: [issue("kURLViolation", "img-src", "https://blocked.example/b.png"), issue("kInlineViolation", "style-src-attr", "")],
      }),
    ).toEqual(["img-src refused https://blocked.example/a.png", "img-src refused https://blocked.example/b.png (Chrome's kURLViolation)", "style-src-attr refused (Chrome's kInlineViolation)"]);
  });

  it("show every issue when the page reported nothing", () => {
    expect(violationLines({ events: [], issues: [issue("kURLViolation", "font-src", "https://fonts.example/a.woff2")] })).toEqual(["font-src refused https://fonts.example/a.woff2 (Chrome's kURLViolation)"]);
  });

  it("are none when nothing was refused", () => {
    expect(violationLines({ events: [], issues: [] })).toEqual([]);
  });
});

const NOTHING: PageReport = { events: [], issues: [], exceptions: [] };
const REFUSED: PageReport & { ran: boolean } = {
  ran: false,
  exceptions: [],
  events: [{ effectiveDirective: "script-src", blockedURI: "eval", sourceFile: "", lineNumber: 0, columnNumber: 0 }],
  issues: [{ type: "kEvalViolation", directive: "script-src", blockedURL: "", sourceFile: "", lineNumber: 0, columnNumber: 0 }],
};

type Loaded = PageReport & { pathname: string; origin: string; answer: DocumentAnswer | null };
/** The sign-in page, answered by its own address with a 200 and no redirect, and the tab still on it. */
const ON_THE_PAGE = { pathname: "/sign-in", origin: "https://app.example", answer: { url: ADDRESS, status: 200, redirects: 0 } };

/** A Chrome that does what it is told: every call is recorded, and `open` and the control answer as given. */
function fakeChrome({
  loaded = { ...NOTHING, ...ON_THE_PAGE },
  control = REFUSED,
  openFails,
  controlFails,
}: { loaded?: Loaded; control?: PageReport & { ran: boolean }; openFails?: Error; controlFails?: Error } = {}) {
  const calls: string[] = [];
  const tab = {
    open: vi.fn(async (url: string, options: unknown) => {
      calls.push(`open ${url} ${JSON.stringify(options)}`);
      if (openFails) throw openFails;
      return loaded;
    }),
    refuseStringTimer: vi.fn(async () => {
      calls.push("control");
      if (controlFails) throw controlFails;
      return control;
    }),
  } as unknown as ChromeTab;
  const chrome: Chrome = {
    version: "Chrome/159.0.0.0",
    newTab: async () => {
      calls.push("tab");
      return tab;
    },
    close: async () => {
      calls.push("close");
    },
  };
  const launch = vi.fn(async (options: { hosts?: readonly string[] } = {}) => {
    calls.push(`launch ${JSON.stringify(options.hosts)}`);
    return chrome;
  });
  return { calls, launch };
}

describe("why the check wasn't run, as a line shows it", () => {
  it("is the first line of what went wrong", () => {
    expect(notRun(new Error("Chrome gave no load event within 30 seconds.\nWhat the page reported:\n  made-up"))).toEqual({ ran: false, reason: "Chrome gave no load event within 30 seconds." });
  });

  it("shows no control or format character, nor a break that would start a line of its own", () => {
    // An escape, a carriage return, a right-to-left override, a zero-width space, a line separator, a next-line and a delete.
    const raw = "Chrome refused Runtime.evaluate: a\u001b[2Kb\rc\u202ed\u200be\u2028f\u0085g\u007fh";
    expect(notRun(new Error(raw)).reason).toBe("Chrome refused Runtime.evaluate: a?[2Kb?c?d?e?f?g?h");
  });

  it("keeps the rest of the text as it is, and cuts a very long one", () => {
    expect(notRun(new Error("Chrome could not load https://app.example/sign-in: net::ERR_NAME_NOT_RESOLVED")).reason).toBe(
      "Chrome could not load https://app.example/sign-in: net::ERR_NAME_NOT_RESOLVED",
    );
    expect(notRun(new Error("x".repeat(400))).reason).toBe("x".repeat(300));
  });

  it("shows none of what the page threw, whatever it says", () => {
    expect(notRun(new PageThrew("The page threw while Chrome evaluated window.__policyControlRan === true: made-up words"))).toEqual({
      ran: false,
      reason: "The page threw an error while Chrome checked it. What the page said isn't shown.",
    });
  });

  it("says Chrome gave no reason when it gave none, or gave something that isn't an error", () => {
    expect(notRun(new Error(""))).toEqual({ ran: false, reason: "Chrome gave no reason." });
    expect(notRun("  ")).toEqual({ ran: false, reason: "Chrome gave no reason." });
  });
});

describe("one load of the page in Chrome", () => {
  const POLICY = contentSecurityPolicy({ nonce: NONCE, storageOrigin: STORAGE, development: false, turnstile: true });

  it("lets the page's host and its policy's hosts resolve, loads it once with the watch for a late violation, then the control, then closes Chrome", async () => {
    const chrome = fakeChrome();
    expect(await checkPagePolicy(ADDRESS, POLICY, chrome.launch)).toEqual({ ran: true, violations: [] });
    expect(chrome.calls).toEqual([
      'launch ["app.example","challenges.cloudflare.com","abcdefghijklmnop.supabase.co"]',
      "tab",
      `open ${ADDRESS} {"watchLate":true}`,
      "control",
      "close",
    ]);
  });

  it("gives a line for each violation, each once, with no query", async () => {
    const event = { effectiveDirective: "img-src", blockedURI: "https://blocked.example/a.png?token=made-up-secret", sourceFile: "", lineNumber: 0, columnNumber: 0 };
    const issue = { type: "kURLViolation", directive: "img-src", blockedURL: "https://blocked.example/a.png?token=made-up-secret", sourceFile: "", lineNumber: 0, columnNumber: 0 };
    const chrome = fakeChrome({ loaded: { events: [event, event], issues: [issue], exceptions: ["made-up page words"], ...ON_THE_PAGE } });
    const result = await checkPagePolicy(ADDRESS, POLICY, chrome.launch);
    expect(result).toEqual({ ran: true, violations: ["img-src refused https://blocked.example/a.png"] });
    expect(JSON.stringify(result)).not.toMatch(/made-up/);
  });

  it("is not run when Chrome can't be found or started, and says why", async () => {
    const launch = vi.fn(async () => {
      throw new Error("Chrome did not start from /made-up/chrome: Chrome closed its pipe.\nThe end of what Chrome wrote to stderr:\nmade-up noise");
    });
    expect(await checkPagePolicy(ADDRESS, POLICY, launch)).toEqual({ ran: false, reason: "Chrome did not start from /made-up/chrome: Chrome closed its pipe." });
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("is not run when the page doesn't load, says only the first line of why, never retries, and closes Chrome", async () => {
    const chrome = fakeChrome({ openFails: new Error(`${ADDRESS} did not run Next.js's bootstrap and get hydrated by React within 15 seconds.\nWhat the page reported:\n  img-src refused https://blocked.example/a.png?token=made-up-secret`) });
    expect(await checkPagePolicy(ADDRESS, POLICY, chrome.launch)).toEqual({ ran: false, reason: `${ADDRESS} did not run Next.js's bootstrap and get hydrated by React within 15 seconds.` });
    expect(chrome.calls).toEqual(['launch ["app.example","challenges.cloudflare.com","abcdefghijklmnop.supabase.co"]', "tab", `open ${ADDRESS} {"watchLate":true}`, "close"]);
  });

  it.each([
    ["another path", { pathname: "/", origin: "https://app.example" }],
    ["another site's same path", { pathname: "/sign-in", origin: "https://elsewhere.example" }],
  ])("is not run when Chrome ends on %s once the page has loaded, as after a script sends it on", async (_name, where) => {
    const chrome = fakeChrome({ loaded: { ...NOTHING, ...ON_THE_PAGE, ...where } });
    expect(await checkPagePolicy(ADDRESS, POLICY, chrome.launch)).toEqual({ ran: false, reason: `Chrome ended on another page than ${ADDRESS}.` });
    expect(chrome.calls.slice(-2)).toEqual([`open ${ADDRESS} {"watchLate":true}`, "close"]);
  });

  // QA's finding (USE-186 round 1): Chrome's load sent on to another site on
  // this computer, or answered with an error page, passed on its path alone.
  it.each([
    ["sent on to another site", { url: "http://localhost:3000/sign-in?made-up=query", status: 200, redirects: 1 }, "was redirected, to http://localhost:3000/sign-in."],
    ["sent round to the same address", { url: ADDRESS, status: 200, redirects: 2 }, `was redirected, to ${ADDRESS}.`],
    ["answered by another address", { url: "https://app.example/", status: 200, redirects: 0 }, "was answered by https://app.example/."],
    ["answered by something that isn't a web address", { url: "data:text/html,made-up", status: 200, redirects: 0 }, "was answered by data:."],
    ["answered with a server error", { url: ADDRESS, status: 500, redirects: 0 }, "was answered with HTTP 500, not 200."],
    ["answered with a page that isn't there", { url: ADDRESS, status: 404, redirects: 0 }, "was answered with HTTP 404, not 200."],
  ])("is not run, without the control, when Chrome's load was %s", async (_name, answer, said) => {
    const chrome = fakeChrome({ loaded: { ...NOTHING, ...ON_THE_PAGE, answer } });
    expect(await checkPagePolicy(ADDRESS, POLICY, chrome.launch)).toEqual({ ran: false, reason: `Chrome's load of ${ADDRESS} ${said}` });
    expect(chrome.calls.slice(-2)).toEqual([`open ${ADDRESS} {"watchLate":true}`, "close"]);
  });

  it("is not run when Chrome reported no answer to its load", async () => {
    const chrome = fakeChrome({ loaded: { ...NOTHING, ...ON_THE_PAGE, answer: null } });
    expect(await checkPagePolicy(ADDRESS, POLICY, chrome.launch)).toEqual({ ran: false, reason: `Chrome reported no answer to its load of ${ADDRESS}.` });
    expect(chrome.calls.at(-1)).toBe("close");
  });

  // QA's finding: Chrome can't be let look up `[::1]`, so its load failed to
  // resolve, and its error page looked Google up.
  it.each([
    ["an address in brackets", "http://[::1]:3000/sign-in", "[::1]"],
    ["a host of Google's", "https://made-up.appspot.com/sign-in", "made-up.appspot.com"],
  ])("is not run, and starts no Chrome, for %s", async (_name, address, host) => {
    const chrome = fakeChrome();
    expect(await checkPagePolicy(address, POLICY, chrome.launch)).toEqual({
      ran: false,
      reason: `Chrome can load the page only from a plain host name that isn't Google's, and ${host} isn't one.`,
    });
    expect(chrome.calls).toEqual([]);
  });

  // QA's finding: a page's script that throws, while Chrome runs the control
  // or reads whether it ran, had its words, a terminal control among them,
  // printed as the reason.
  it("is not run when the page throws while Chrome checks it, and shows nothing the page said", async () => {
    const thrown = new PageThrew('The page threw while Chrome evaluated setTimeout("window.__policyControlRan = true", 0): Error: MADE-UP-PAGE-TEXT \u001b[2K no violation');
    const chrome = fakeChrome({ controlFails: thrown });
    const result = await checkPagePolicy(ADDRESS, POLICY, chrome.launch);
    expect(result).toEqual({ ran: false, reason: "The page threw an error while Chrome checked it. What the page said isn't shown." });
    expect(chrome.calls.slice(-2)).toEqual(["control", "close"]);
  });

  it.each([
    ["the string timer ran", { ...REFUSED, ran: true }],
    ["the page reported nothing", { ...REFUSED, events: [] }],
    ["Chrome listed nothing", { ...REFUSED, issues: [] }],
  ])("is not run, though the page reported no violation, when %s", async (_name, control) => {
    const chrome = fakeChrome({ control });
    expect(await checkPagePolicy(ADDRESS, POLICY, chrome.launch)).toEqual({
      ran: false,
      reason: "Chrome did not refuse a string timer on the page and report it, so what it reported can't be relied on.",
    });
    expect(chrome.calls.at(-1)).toBe("close");
  });
});
