import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import nextConfig from "../../next.config";

// Signing out and signing in load a new document because the sign-in page and
// the signed-in area have separate root layouts, and Next.js does a full page
// load when a navigation crosses root layouts (threat 53). A layout placed
// above the two would make them one tree again, and one account's rows would
// stay in the page for the next. Nothing else would fail, so this does.

const APP = path.join(process.cwd(), "src", "app");

describe("the app's root layouts", () => {
  it("has no layout or template above the sign-in page and the signed-in area", () => {
    const above = readdirSync(APP).filter((name) => /^(layout|template)\.[cm]?[jt]sx?$/.test(name));
    expect(above).toEqual([]);
  });

  // With two root layouts and none above them, the page for an address no
  // route has can only come from global-not-found.tsx. The webpack build uses
  // that file only with this setting (USE-43); Turbopack uses it either way,
  // so the test against the built app would not notice the setting going.
  it("answers an address no route has from global-not-found.tsx, whichever bundler builds", () => {
    expect(existsSync(path.join(APP, "global-not-found.tsx"))).toBe(true);
    expect(nextConfig.experimental?.globalNotFound).toBe(true);
  });

  it.each([
    ["the signed-in area", path.join(APP, "(app)", "layout.tsx")],
    ["the sign-in page", path.join(APP, "sign-in", "layout.tsx")],
  ])("gives %s a root layout of its own, built on the shared shell", (_what, file) => {
    expect(existsSync(file)).toBe(true);
    const source = readFileSync(file, "utf8");
    expect(source).toContain('from "../document"');
    expect(source).toMatch(/<Document>/);
  });

  it.each([
    ["the signed-in area", path.join(APP, "(app)", "layout.tsx")],
    ["the sign-in page", path.join(APP, "sign-in", "layout.tsx")],
  ])("renders %s for each request, so no page is sent from a shell that carries no nonce", (_what, file) => {
    // A prerendered shell is built before any request, so its scripts carry no
    // nonce and the content security policy refuses them (src/lib/security/).
    const source = readFileSync(file, "utf8");
    expect(source).toMatch(/^export const instant = false;$/m);
    expect(source).toMatch(/await connection\(\);/);
  });

  it("puts every page under one of the two", () => {
    // A page straight under src/app would belong to neither root layout.
    expect(readdirSync(APP).filter((name) => /^page\.[cm]?[jt]sx?$/.test(name))).toEqual([]);
    // api/ and .well-known/ (USE-74) hold route handlers only.
    const elsewhere = readdirSync(APP, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !["(app)", "sign-in", "api", ".well-known"].includes(entry.name))
      .map((entry) => entry.name);
    expect(elsewhere).toEqual([]);
    const pages = readdirSync(path.join(APP, ".well-known"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && /^(page|layout|template)\.[cm]?[jt]sx?$/.test(entry.name));
    expect(pages).toEqual([]);
  });
});
