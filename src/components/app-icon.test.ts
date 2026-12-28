import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AppIcon } from "./app-icon";

// The app icon tile in the top bar and above the sign-in form (USE-315) is
// the logo's app icon (docs/DESIGN.md, "Logo (USE-73)"), drawn inline.

const SOURCE = readFileSync(fileURLToPath(new URL("../../docs/design/logo/icon.svg", import.meta.url)), "utf8");

/** Each shape of an SVG, as its tag and its attributes in order of name. */
function shapes(svg: string): string[] {
  return [...svg.matchAll(/<(rect|path|circle|ellipse|line|polyline|polygon|text|image|use)\b([^>]*?)\/?>/g)].map(
    ([, tag, attributes]) =>
      `${tag} ${[...attributes.matchAll(/([\w:-]+)="([^"]*)"/g)]
        .map(([, name, value]) => `${name}=${value}`)
        .sort()
        .join(" ")}`,
  );
}

describe("the app icon tile", () => {
  it("is the logo's app icon, shape for shape and colour for colour, at both of its sizes", () => {
    // The tile and the mark on it, and nothing else.
    expect(shapes(SOURCE)).toHaveLength(2);
    for (const size of [32, 48] as const) {
      expect(shapes(renderToStaticMarkup(createElement(AppIcon, { size })))).toEqual(shapes(SOURCE));
    }
  });

  it("is drawn at the size it is given, in px, on the logo's 48-unit grid", () => {
    for (const size of [32, 48] as const) {
      expect(renderToStaticMarkup(createElement(AppIcon, { size }))).toMatch(new RegExp(`^<svg width="${size}" height="${size}" viewBox="0 0 48 48" `));
    }
  });

  it("is decoration: hidden from screen readers, never focused, with no name or text of its own", () => {
    const html = renderToStaticMarkup(createElement(AppIcon, { size: 32 }));
    const svg = html.match(/^<svg[^>]*>/)?.[0] ?? "";
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('focusable="false"');
    expect(svg).not.toMatch(/\brole=|aria-label|aria-labelledby/);
    expect(html).not.toMatch(/<(title|desc|text)\b/);
    expect(html.replace(/<[^>]+>/g, "")).toBe("");
  });

  it("keeps the launcher icon's green and paper in both themes: no colour of the page's theme", () => {
    const html = renderToStaticMarkup(createElement(AppIcon, { size: 48 }));
    expect([...html.matchAll(/fill="([^"]*)"/g)].map(([, colour]) => colour)).toEqual(["#2F5D50", "#FAF7F2"]);
    expect(html).not.toMatch(/currentColor|var\(|\bstroke=/i);
  });

  it("doesn't shrink beside the text it sits with", () => {
    expect(renderToStaticMarkup(createElement(AppIcon, { size: 32 }))).toMatch(/^<svg [^>]*class="shrink-0\b/);
  });
});
