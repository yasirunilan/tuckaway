import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import AppCodePage from "./app-code/page";
import CreateAccountPage from "./create/page";
import SignInPage from "./page";
import { SignInHeader } from "./sign-in-header";

// The head of sign-in's column (USE-315; docs/DESIGN.md, A5's "Sign-in, and
// the steps that share its header"): the 48px app icon, the wordmark 16px
// below it, and the tagline 8px below that, the same on every step.

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("next/font/google", () => ({ Google_Sans: () => ({ variable: "google-sans-variable", className: "google-sans" }) }));

const HEADER = renderToStaticMarkup(createElement(SignInHeader));

describe("sign-in's header", () => {
  it("is the 48px app icon, then the wordmark 16px below it, then the tagline 8px below that, with no new words", () => {
    expect(HEADER).toMatch(
      /^<svg width="48" height="48" viewBox="0 0 48 48" aria-hidden="true" focusable="false" class="shrink-0 block">[\s\S]*<\/svg><p class="mt-4 font-serif text-display font-medium">Tuckaway<\/p><p class="mt-2 text-body-sm text-muted">Save it now, find it later\.<\/p>$/,
    );
  });

  // Each step's form is drawn below it, inside the page's boundary, so the
  // header stays where it is while the form changes. The email step and the
  // code step are one page; "Create an account" and the authenticator app's
  // step are pages of their own with the same column.
  it.each([
    ["the email and code steps", () => SignInPage({ searchParams: new Promise(() => {}) } as PageProps<"/sign-in">)],
    ['"Create an account"', () => CreateAccountPage({ searchParams: new Promise(() => {}) } as PageProps<"/sign-in/create">)],
    ["the authenticator app's step", () => AppCodePage({ searchParams: new Promise(() => {}) } as PageProps<"/sign-in/app-code">)],
  ])("opens %s, in the same column, with nothing above it", (_step, page: () => ReactElement) => {
    const html = renderToStaticMarkup(page());
    expect(html).toMatch(/^<main class="mx-auto w-full px-6 pt-24 pb-10 md:w-\[400px\] md:px-0 md:pt-\[20vh\]">/);
    expect(html.replace(/^<main[^>]*>/, "").startsWith(HEADER)).toBe(true);
  });
});
