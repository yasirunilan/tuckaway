import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PolicyLink, PolicyLinksLine } from "./policy-link";

// The policy link of docs/DESIGN.md, "Policy links (USE-169)": one part for
// the create step (`accent`) and for sign-in and Settings (`muted`).

const PRIVACY = "https://example.com/privacy";
const TERMS = "https://example.com/terms";

const links = (html: string) => [...html.matchAll(/<a [^>]*>[\s\S]*?<\/a>/g)].map((match) => match[0]);
/** A link's name as a screen reader reads it: its text, with the hidden icon left out. */
const nameOf = (link: string) => link.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "");

describe("PolicyLink", () => {
  it.each([
    ["accent", "text-accent"],
    ["muted", "text-muted"],
  ] as const)("opens in a new tab, without the opener or the referrer, in %s", (tone, colour) => {
    // Called as a function: it holds no state, and its words are a prop of type string.
    const html = renderToStaticMarkup(PolicyLink({ href: PRIVACY, tone, children: "Privacy policy" }));
    expect(html).toMatch(new RegExp(`^<a href="${PRIVACY}" target="_blank" rel="noopener noreferrer" class="[^"]*">`));
    const classes = html.match(/class="([^"]*)"/)![1].split(" ");
    expect(classes).toEqual(expect.arrayContaining(["inline-flex", "min-h-11", "items-center", "text-label", "font-medium", colour, "underline", "underline-offset-2"]));
    expect(classes).toEqual(expect.arrayContaining(["focus-visible:outline-2", "focus-visible:outline-offset-2", "focus-visible:outline-accent"]));
    expect(classes).not.toContain(tone === "accent" ? "text-muted" : "text-accent");
    expect(nameOf(html)).toBe("Privacy policy (opens in a new tab)");
    expect(html).toContain('<span class="sr-only"> (opens in a new tab)</span>');
    // The icon follows the last word, in the text's colour, hidden from screen readers.
    expect(html).toMatch(/<\/span><svg width="16" height="16"[^>]*stroke="currentColor"[^>]*aria-hidden="true"[^>]*class="shrink-0 ml-1 inline-block align-\[-3px\]"/);
  });
});

describe("PolicyLinksLine", () => {
  const draw = (privacyUrl: string | null, termsUrl: string | null) => renderToStaticMarkup(createElement(PolicyLinksLine, { links: { privacyUrl, termsUrl }, className: "mt-2" }));

  it("draws nothing, not even the line, with neither address", () => {
    expect(draw(null, null)).toBe("");
  });

  it("draws only the privacy policy when only its address is set", () => {
    const html = draw(PRIVACY, null);
    expect(html).toMatch(/^<p class="flex flex-wrap gap-x-4 mt-2">/);
    expect(links(html).map(nameOf)).toEqual(["Privacy policy (opens in a new tab)"]);
    expect(html).toContain(`href="${PRIVACY}"`);
    expect(html).not.toContain(TERMS);
  });

  it("draws only the terms when only their address is set", () => {
    const html = draw(null, TERMS);
    expect(links(html).map(nameOf)).toEqual(["Terms of use (opens in a new tab)"]);
    expect(html).toContain(`href="${TERMS}"`);
    expect(html).not.toContain(PRIVACY);
  });

  it("draws the privacy policy, then the terms, both muted, when both are set", () => {
    const html = draw(PRIVACY, TERMS);
    const drawn = links(html);
    expect(drawn.map(nameOf)).toEqual(["Privacy policy (opens in a new tab)", "Terms of use (opens in a new tab)"]);
    expect(drawn[0]).toContain(`href="${PRIVACY}"`);
    expect(drawn[1]).toContain(`href="${TERMS}"`);
    for (const link of drawn) expect(link).toContain("text-muted");
    // No separator is drawn: the 16px gap is the separator.
    expect(html.replace(/<[^>]+>/g, "")).not.toContain("·");
  });
});
