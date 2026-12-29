import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { BUSY_PAGE_POLICY, BUSY_PAGE_STYLE, busyPage, busyPageResponse, isShareAddress } from "./busy-page";

// A share's id: the inbox's shape, a version 4 UUID in lower case.
const SHARE_ID = "00000000-0000-4000-8000-000000000000";

/** The busy page for an address, as the proxy asks for it. */
function respond(address: string, method = "GET") {
  const url = new URL(address, "https://tuckaway.example");
  return busyPageResponse(url.pathname, url.searchParams, method);
}

// The busy page (USE-162): fixed words from docs/DESIGN.md, its own policy,
// and nothing that runs, loads or comes from the request.

describe("the busy page", () => {
  it("allows its one style block by that block's hash, and nothing else", () => {
    const hash = createHash("sha256").update(BUSY_PAGE_STYLE).digest("base64");
    expect(BUSY_PAGE_POLICY).toBe(`default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
    for (const atShare of [false, true]) {
      const styles = [...busyPage(atShare).matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]);
      expect(styles).toEqual([BUSY_PAGE_STYLE]);
    }
  });

  // Absolute, with no exception for any address: USE-208's service worker
  // shows its own page for a share it keeps, so the share page needs no
  // script either (the plan, 1e).
  it("has no script at any address, the share address included, and no image, font, link to load or style attribute", async () => {
    for (const atShare of [false, true]) {
      const html = busyPage(atShare);
      expect(html).not.toMatch(/<script|<img|<link|<iframe|@font-face|url\(|\sstyle=|\son[a-z]+=/i);
    }
    for (const address of ["/", "/share", `/share?id=${SHARE_ID}`, "/sign-in", "/settings", "/items/00000000-0000-4000-8000-000000000000"]) {
      expect(await respond(address).text(), address).not.toMatch(/<script/i);
    }
  });

  it("says Tuckaway is busy, offers Try again as a reload of the same address, and Sign out as a form post", () => {
    const html = busyPage(false);
    expect(html).toContain("<title>Busy · Tuckaway</title>");
    // The app icon, then the word, not a link (src/components/app-icon.test.ts checks the icon).
    expect(html).toMatch(/<header><p class="bar"><svg [^>]*aria-hidden="true"[^>]*>(?:(?!<svg).)*<\/svg>Tuckaway<\/p><\/header>/);
    expect(html).toContain("<h1>Tuckaway is busy</h1>");
    expect(html).toContain('<p class="body">Wait a minute, then try again.</p>');
    expect(html).toContain('<a class="button" href="">Try again</a>');
    expect(html).toContain('<form method="post" action="/api/sign-out"><button class="quiet" type="submit">Sign out</button></form>');
    // Try again first, then Sign out.
    expect(html.indexOf("Try again")).toBeLessThan(html.indexOf("Sign out"));
    expect(html).not.toContain("Not saved yet");
  });

  it("at the share page, adds the status with its hidden clock and says what was shared is kept", () => {
    const html = busyPage(true);
    expect(html).toMatch(/<p class="status"><svg [^>]*aria-hidden="true"[^>]*>.*<\/svg>Not saved yet<\/p><h1>Tuckaway is busy<\/h1>/);
    expect(html).toContain('<p class="body">What was shared is kept on this device for up to 10 minutes. Wait a minute, then try again.</p>');
    expect(html).not.toContain("<p class=\"body\">Wait a minute, then try again.</p>");
  });

  // The app's shared styles don't reach this page (USE-341). In Chrome: tests/built/static-pages.test.ts.
  it("gives both buttons the app's corners, size and press", () => {
    const rule = (selector: string) => BUSY_PAGE_STYLE.split("}").find((one) => one.startsWith(`${selector}{`)) ?? "";
    for (const [selector, height, fill] of [
      [".button", "3.25rem", "accent-hover"],
      [".quiet", "3rem", "sunken"],
    ]) {
      expect(rule(selector)).toContain(`;min-height:${height};`);
      expect(rule(selector)).toContain(";border-radius:10px;");
      expect(rule(`${selector}:active`)).toBe(`${selector}:active{background:var(--${fill})`);
    }
    expect(BUSY_PAGE_STYLE).toContain("@media (prefers-reduced-motion:no-preference){.button:active,.quiet:active{scale:0.98}}");
  });

  // W1, the recommended choice: nothing says whether the person is signed in or out.
  it("never says signed in or signed out, and never asks for a code", () => {
    for (const atShare of [false, true]) expect(busyPage(atShare)).not.toMatch(/signed in|signed out|sign in|code|email/i);
  });

  it("is sent with 503, its own policy, a minute's Retry-After and no-store; the share lines only at a share's address", async () => {
    const response = respond(`/share?id=${SHARE_ID}`);
    expect(response.status).toBe(503);
    expect(response.headers.get("content-security-policy")).toBe(BUSY_PAGE_POLICY);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-tuckaway-busy")).toBe("1");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).toBe(busyPage(true));
    expect(await respond("/settings", "POST").text()).toBe(busyPage(false));
    expect(await respond("/share").text()).toBe(busyPage(false));
    expect(await respond("/share?missed=1").text()).toBe(busyPage(false));
  });

  // The plan's addendum, 2: the worker opens `/share?id=<id>` for a share it
  // kept, and the share target's fallback opens `/share?missed=1` when no
  // worker caught one. The share lines are true only at the first.
  it("counts as a share's address only the share page with one id of the inbox's shape and no missed", () => {
    const at = (address: string) => {
      const url = new URL(address, "https://tuckaway.example");
      return isShareAddress(url.pathname, url.searchParams);
    };
    expect(at(`/share?id=${SHARE_ID}`)).toBe(true);
    for (const address of [
      "/share",
      "/share?missed=1",
      "/share?id=x",
      // Capitals: the worker only makes ids in lower case.
      "/share?id=ABCDEF00-0000-4000-8000-000000000000",
      `/share?id=${SHARE_ID}&missed=1`,
      `/share?missed=&id=${SHARE_ID}`,
      `/share?id=${SHARE_ID}&id=${SHARE_ID}`,
      `/share/x?id=${SHARE_ID}`,
      `/shared?id=${SHARE_ID}`,
    ]) {
      expect(at(address), address).toBe(false);
    }
  });

  it("answers HEAD with the same headers and no body", async () => {
    const response = respond("/", "HEAD");
    expect(response.status).toBe(503);
    expect(response.headers.get("content-security-policy")).toBe(BUSY_PAGE_POLICY);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("x-tuckaway-busy")).toBe("1");
    expect(await response.text()).toBe("");
  });
});
