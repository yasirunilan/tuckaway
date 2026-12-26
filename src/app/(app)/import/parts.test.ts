import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { FailureRow } from "@/lib/import/state";

import { Counts, FailureList, ProgressBar } from "./parts";

// File names are chosen by whoever made the file (docs/DESIGN.md, "File names
// are untrusted"; threat 17). The failure list is rendered the way the
// server would, and the output is searched for anything that is markup, an
// attribute or a direction change instead of text.

const HOSTILE = [
  "<img src=x onerror=alert(1)>.png",
  '"><script>alert(1)</script>.png',
  "photo‮gnp.exe",
  "a".repeat(255),
  "لقطة شاشة ٢٠٢٦.png",
  "👩‍👩‍👧 family‍.webp",
  '" class="fixed inset-0" style="background:url(//evil.example)" x=".png',
];

const TAGS = new Set(["section", "h2", "ul", "li", "p", "span", "bdi", "svg", "path", "circle", "button", "div", "dl", "dt", "dd"]);
// data-fade-in marks a message that fades in as it is put in (look A's moment 14). Always "true".
const ATTRIBUTES = new Set(["class", "id", "data-fade-in", "aria-labelledby", "aria-hidden", "focusable", "type", "width", "height", "viewBox", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "d", "cx", "cy", "r"]);

function expectOnlyOwnMarkup(html: string) {
  const tags = [...html.matchAll(/<\/?([^\s>/]+)([^>]*)>/g)];
  expect(tags.length).toBeGreaterThan(0);
  for (const [, name, attributes] of tags) {
    expect(TAGS.has(name), `tag <${name}>`).toBe(true);
    for (const [, attribute, value] of attributes.matchAll(/([^\s="/]+)(?:="([^"]*)")?/g)) {
      expect(ATTRIBUTES.has(attribute), `attribute ${attribute} on <${name}>`).toBe(true);
      // No name ever reaches an attribute's value.
      for (const name of HOSTILE) expect(value ?? "").not.toContain(name.slice(0, 8));
    }
  }
}

const rows = (names: string[]): FailureRow[] => names.map((name, index) => ({ index, name, reason: index % 2 ? "server" : "unsupported_type" }));
const list = (names: string[]) => renderToStaticMarkup(createElement(FailureList, { id: "t", label: "Couldn't upload", rows: rows(names), showAllName: "that couldn't be uploaded" }));

describe("the failure list, rendered", () => {
  it.each(HOSTILE)("shows a hostile file name as text inside bdi: %s", (name) => {
    const html = list([name]);
    expectOnlyOwnMarkup(html);
    // Exactly one bdi, holding the name and nothing else.
    expect(html.match(/<bdi>/g)).toHaveLength(1);
    expect(html).not.toMatch(/<(img|script|a)\b/);
  });

  it("shows a direction override as U+FFFD, so the name cannot reorder itself", () => {
    const html = list(["photo‮gnp.exe"]);
    expect(html).toContain("<bdi>photo�gnp.exe</bdi>");
    expect(html).not.toContain("‮");
  });

  it("gives the reason in the app's own words", () => {
    const html = list(["a.png", "b.png"]);
    expect(html).toContain("Not a JPEG, PNG or WebP image");
    expect(html).toContain("Something went wrong on our side");
    expect(html).toContain("Couldn&#x27;t upload · 2");
  });

  it("shows the first 50 rows, then a button whose name says which list", () => {
    const html = list(Array.from({ length: 60 }, (_, index) => `f${index}.png`));
    expect(html.match(/<bdi>/g)).toHaveLength(50);
    expect(html).toContain("Show all 60<span class=\"sr-only\"> that couldn&#x27;t be uploaded</span>");
  });

  it("draws nothing for an empty list", () => {
    expect(list([])).toBe("");
  });
});

describe("the progress bar and the counts", () => {
  it("is hidden from screen readers, with no progressbar role, and is not a live region", () => {
    const html = renderToStaticMarkup(createElement(ProgressBar, { done: 1, total: 4, paused: false }));
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toMatch(/role=|aria-valuenow|aria-live/);
  });

  it("are plain text, never a live region", () => {
    const html = renderToStaticMarkup(createElement(Counts, { counts: [{ label: "Saved", value: 1200 }] }));
    expect(html).toContain("<dt");
    expect(html).toContain("1,200");
    expect(html).not.toMatch(/role=|aria-live/);
  });
});
