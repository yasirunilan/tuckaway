import { describe, expect, it, vi } from "vitest";

import { contentSecurityPolicy } from "@/lib/security/headers";

import type { Chrome, ChromeTab, PageReport } from "../tests/built/chrome";
import { checkPagePolicy, describeListed, describeReported, policyHosts, shownAddress, violationLines } from "./live-policy.mjs";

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
    const policy = "script-src https://www.google.com https://www.gstatic.com; style-src https://fonts.googleapis.com; frame-src https://www.youtube.com; connect-src https://dns.google https://www.google.co.uk";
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

/** A Chrome that does what it is told: every call is recorded, and `open` and the control answer as given. */
function fakeChrome({ loaded = { ...NOTHING, pathname: "/sign-in" }, control = REFUSED, openFails }: { loaded?: PageReport & { pathname: string }; control?: PageReport & { ran: boolean }; openFails?: Error } = {}) {
  const calls: string[] = [];
  const tab = {
    open: vi.fn(async (url: string, options: unknown) => {
      calls.push(`open ${url} ${JSON.stringify(options)}`);
      if (openFails) throw openFails;
      return loaded;
    }),
    refuseStringTimer: vi.fn(async () => {
      calls.push("control");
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
    const chrome = fakeChrome({ loaded: { events: [event, event], issues: [issue], exceptions: ["made-up page words"], pathname: "/sign-in" } });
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

  it("is not run when Chrome ends on another page, as after a redirect to a challenge", async () => {
    const chrome = fakeChrome({ loaded: { ...NOTHING, pathname: "/" } });
    expect(await checkPagePolicy(ADDRESS, POLICY, chrome.launch)).toEqual({ ran: false, reason: "Chrome ended on another page than /sign-in." });
    expect(chrome.calls.at(-1)).toBe("close");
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
