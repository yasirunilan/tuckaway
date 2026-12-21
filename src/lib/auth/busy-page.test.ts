import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { BUSY_PAGE_POLICY, BUSY_PAGE_STYLE, busyPage, busyPageResponse } from "./busy-page";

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
    for (const path of ["/", "/share", "/sign-in", "/settings", "/items/00000000-0000-4000-8000-000000000000"]) {
      expect(await busyPageResponse(path, "GET").text(), path).not.toMatch(/<script/i);
    }
  });

  it("says Tuckaway is busy, offers Try again as a reload of the same address, and Sign out as a form post", () => {
    const html = busyPage(false);
    expect(html).toContain("<title>Busy · Tuckaway</title>");
    expect(html).toContain('<p class="bar">Tuckaway</p>');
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

  // W1, the recommended choice: nothing says whether the person is signed in or out.
  it("never says signed in or signed out, and never asks for a code", () => {
    for (const atShare of [false, true]) expect(busyPage(atShare)).not.toMatch(/signed in|signed out|sign in|code|email/i);
  });

  it("is sent with 503, its own policy, a minute's Retry-After and no-store; the share lines go by the path alone", async () => {
    const response = busyPageResponse("/share", "GET");
    expect(response.status).toBe(503);
    expect(response.headers.get("content-security-policy")).toBe(BUSY_PAGE_POLICY);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-tuckaway-busy")).toBe("1");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).toBe(busyPage(true));
    expect(await busyPageResponse("/settings", "POST").text()).toBe(busyPage(false));
    expect(await busyPageResponse("/share/x", "GET").text()).toBe(busyPage(false));
  });

  it("answers HEAD with the same headers and no body", async () => {
    const response = busyPageResponse("/", "HEAD");
    expect(response.status).toBe(503);
    expect(response.headers.get("content-security-policy")).toBe(BUSY_PAGE_POLICY);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("x-tuckaway-busy")).toBe("1");
    expect(await response.text()).toBe("");
  });
});
