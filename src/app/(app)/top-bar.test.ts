import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { INITIAL_SAVE_STATE } from "@/lib/save/state";
import { initialTokenScreen } from "@/lib/tokens/screen";

import NotFound from "./not-found";
import { SaveProvider } from "./save-provider";
import { SettingsLoading, SettingsScreen } from "./settings/settings-screen";
import { HomeTopBar, ItemTopBar, SettingsTopBar, TopBar } from "./top-bar";

// The top bar on every page of the signed-in area. A control that does
// nothing on a page is not shown on it, and there is always a way to sign
// out: home leads to settings, every other page leads home, and settings has
// "Sign out". See "Top bar per page" in docs/DESIGN.md.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {} }) }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: vi.fn(), revokeToken: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn() }));

function render(element: ReactElement, stale = false): string {
  return renderToStaticMarkup(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, stale } }, element));
}

/** The header's markup, and what can be pressed in it: each link's address and text, each button's text. */
function bar(html: string) {
  const header = html.match(/<header[\s\S]*?<\/header>/)?.[0] ?? "";
  const text = (inner: string) => inner.replace(/<[^>]+>/g, "").trim();
  const links = [...header.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map(([, href, inner]) => `${text(inner)} -> ${href}`);
  const buttons = [...header.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map(([, inner]) => text(inner));
  return { header, controls: [...links, ...buttons.map((label) => `[${label}]`)] };
}

const WORDMARK = "Tuckaway -> /";

describe("the top bar", () => {
  it("on home: the wordmark, Save (desktop only) and Settings, and no Sign out", () => {
    const { header, controls } = bar(render(createElement(HomeTopBar)));
    expect(controls).toEqual([WORDMARK, "Settings -> /settings", "[Save]"]);
    expect(header).toMatch(/<button type="button" class="hidden[^"]* md:inline-flex/);
    expect(header).not.toContain("Sign out");
    expect(header).not.toContain("<form");
  });

  it("keeps at least 12px between the wordmark and the action on every page", () => {
    for (const page of [HomeTopBar, SettingsTopBar, ItemTopBar]) {
      // And the action wraps to a line of its own, on the right, rather than running off the edge.
      expect(bar(render(createElement(page))).header).toMatch(/<div class="[^"]*\bflex-wrap\b[^"]*\bjustify-between gap-x-3\b[^"]*">/);
      expect(bar(render(createElement(page))).header).toContain('<div class="ml-auto flex items-center">');
    }
  });

  it("on settings: the wordmark and Back, a plain link home", () => {
    const { controls } = bar(render(createElement(SettingsTopBar)));
    expect(controls).toEqual([WORDMARK, "Back -> /"]);
  });

  it("on an item: the wordmark and Back", () => {
    expect(bar(render(createElement(ItemTopBar))).controls).toEqual([WORDMARK, "Back -> /"]);
  });

  it("on the not-found page: the wordmark alone", () => {
    const html = render(createElement(NotFound));
    expect(bar(html).controls).toEqual([WORDMARK]);
    // The page's own way home.
    expect(html).toContain('href="/"');
  });

  it("when the tab is out of date: the wordmark alone, on every page", () => {
    for (const page of [HomeTopBar, SettingsTopBar, ItemTopBar]) {
      expect(bar(render(createElement(page), true)).controls).toEqual([WORDMARK]);
    }
    expect(bar(render(createElement(TopBar), true)).controls).toEqual([WORDMARK]);
  });
});

describe("the app icon and the gear (USE-315)", () => {
  const PAGES = [HomeTopBar, SettingsTopBar, ItemTopBar, TopBar];
  const wordmark = (header: string) => header.match(/<a [^>]*aria-label="Tuckaway, home"[^>]*>([\s\S]*?)<\/a>/);

  it("puts the 32px app icon before the word in the home link, which keeps its name, on every page and when the tab is out of date", () => {
    for (const page of PAGES) {
      for (const stale of [false, true]) {
        const link = wordmark(bar(render(createElement(page), stale)).header);
        expect(link?.[1]).toMatch(/^<svg width="32" height="32" viewBox="0 0 48 48" aria-hidden="true" focusable="false"[^>]*>[\s\S]*<\/svg>Tuckaway$/);
        // 10px between the icon and the word, and the focus ring around the link: around both.
        expect(link?.[0]).toMatch(/class="flex min-h-12 items-center gap-2\.5 [^"]*focus-visible:outline-2/);
      }
    }
  });

  it("puts a 20px gear before home's Settings, hidden from screen readers, 8px from the word", () => {
    const settings = bar(render(createElement(HomeTopBar))).header.match(/<a [^>]*href="\/settings"[^>]*>([\s\S]*?)<\/a>/);
    expect(settings?.[1]).toMatch(/^<svg width="20" height="20" viewBox="0 0 20 20" [^>]*aria-hidden="true" focusable="false"[^>]*>[\s\S]*<\/svg>Settings$/);
    expect(settings?.[0]).toMatch(/class="gap-2 inline-flex items-center -mx-2 min-h-12 min-w-12 [^"]*px-2 [^"]*text-muted/);
  });

  it("leaves Back as it was: its 16px arrow, 6px from the word, and no gear", () => {
    for (const page of [SettingsTopBar, ItemTopBar]) {
      const back = [...bar(render(createElement(page))).header.matchAll(/(<a [^>]*>)([\s\S]*?)<\/a>/g)].find(([, tag]) => !tag.includes("aria-label"));
      expect(back?.[1]).toMatch(/class="gap-1\.5 inline-flex items-center -mx-2 min-h-12 min-w-12 [^"]*px-2 /);
      expect(back?.[2]).toMatch(/^<svg width="16" height="16" viewBox="0 0 20 20" [^>]*>[\s\S]*<\/svg>Back$/);
    }
  });

  it("keeps room above and below the bar's line, so that a focus ring there stays on screen when the action wraps (USE-273)", () => {
    for (const page of PAGES) {
      expect(bar(render(createElement(page))).header).toMatch(/<div class="[^"]*\bmin-h-14\b[^"]*\bpy-1\b[^"]*">/);
    }
  });
});

describe("signing out", () => {
  const signOutForm = /<form[^>]*><button type="submit"[^>]*>Sign out<\/button><\/form>/;

  it("is on the settings page, as a form post, whatever the token section shows", () => {
    const states = [initialTokenScreen([]), initialTokenScreen(null), { ...initialTokenScreen(null), load: { error: "signed_out" as const, busy: false } }];
    for (const state of states) {
      const html = render(createElement(SettingsScreen, { owner: "u", email: "owner@example.com", initial: state.tokens, skipAiByDefault: false, searchSendsQueries: false, secondStep: { on: false, since: null }, signedInAt: null, serverNow: 0, state }));
      expect(html).toMatch(signOutForm);
    }
    expect(render(createElement(SettingsLoading))).toMatch(signOutForm);
  });

  it("is reached from every page: home leads to settings, every other page leads home", () => {
    expect(bar(render(createElement(HomeTopBar))).controls).toContain("Settings -> /settings");
    for (const page of [SettingsTopBar, ItemTopBar, NotFound]) {
      expect(bar(render(createElement(page))).controls).toContain(WORDMARK);
    }
  });

  it("is never a link: a link can be prefetched or opened from another site", () => {
    for (const html of [render(createElement(HomeTopBar)), render(createElement(SettingsScreen, { owner: "u", email: null, initial: [], skipAiByDefault: false, searchSendsQueries: false, secondStep: { on: false, since: null }, signedInAt: null, serverNow: 0 }))]) {
      expect(html).not.toMatch(/<a [^>]*>[^<]*Sign out/);
    }
  });
});
