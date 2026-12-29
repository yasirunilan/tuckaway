import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { AppCodeForm } from "./app-code-form";
import { LostAuthenticatorApp } from "./lost-app";

// The app-code step of sign-in (USE-49), as the browser is first sent it.

// Server functions: never called while drawing.
vi.mock("@/lib/auth/actions", () => ({ verifyAppCode: vi.fn(), signInAgain: vi.fn() }));

const render = (props: { next?: string; email?: string | null; timedOut?: boolean; contactEmail?: string | null } = {}) =>
  renderToStaticMarkup(
    createElement(AppCodeForm, { next: props.next ?? "", email: props.email === undefined ? "owner@example.com" : props.email, timedOut: props.timedOut ?? false, contactEmail: props.contactEmail ?? null }),
  ).replace(
    /<script>addEventListener\("submit",[^<]*<\/script>/g,
    "",
  );
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

describe("the app-code step", () => {
  it("asks for the code from the authenticator app, with the time limit said before it starts", () => {
    const html = render();
    expect(html).toContain('<h1 class="font-serif text-heading font-medium wrap-break-word hyphens-auto [hyphenate-limit-chars:8_4_4]">Check your authenticator app</h1>');
    expect(text(html)).toContain("Open the authenticator app on your phone and enter the 6-digit code it shows for Tuckaway. Do it within 15 minutes of using the code from your email.");
    expect(text(html)).toContain("Sign in");
    expect(text(html)).not.toMatch(/2FA|MFA|TOTP|factor|second step/i);
  });

  it("has the app code field: one field, numeric, one-time-code, focused, and no length limit", () => {
    const html = render();
    const field = html.match(/<input[^>]*id="app-code"[^>]*>/)?.[0] ?? "";
    for (const attribute of ['name="code"', 'type="text"', 'inputMode="numeric"', 'autoComplete="one-time-code"', 'autoCapitalize="none"', 'spellCheck="false"']) expect(field).toContain(attribute);
    expect(field).not.toMatch(/maxLength/i);
    expect(html).toContain('<label for="app-code" class="text-label font-medium">6-digit code</label>');
  });

  it("shows the address that was just confirmed, and 'Use a different account' as a form post keeping next", () => {
    const html = render({ next: "/settings" });
    expect(text(html)).toContain("owner@example.com");
    expect(html).toMatch(/<form[^>]*><input type="hidden" name="next" value="\/settings"\/><button type="submit"[^>]*>Use a different account<\/button><\/form>/);
    // When large text wraps its words, they stay left aligned, as the address is.
    expect(html.match(/<button type="submit"[^>]*>Use a different account/)?.[0]).toMatch(/class="[^"]*\btext-left\b/);
    // Nothing about the account but the address.
    expect(text(render({ email: null }))).not.toContain("@");
  });

  it("says why on the way to a share, and only then", () => {
    const share = "/share?id=0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
    expect(text(render({ next: share }))).toContain("Sign in to see what was shared. Nothing is saved until you choose Save.");
    // Another website can send someone here with its own content (threat 271, USE-213).
    expect(text(render({ next: share }))).not.toMatch(/you shared/i);
    expect(text(render({ next: "/settings" }))).not.toContain("Sign in to see what was shared.");
  });

  it("has 'Lost your authenticator app?', closed, with this Tuckaway's contact address or, with none, no link (USE-221)", () => {
    // The panel's words are checked in lost-app.test.ts; here, that it is that panel, drawn with the address the page was given.
    for (const contactEmail of ["help@example.com", null]) {
      const html = render({ contactEmail });
      const panel = html.match(/<details class="group mt-3">[\s\S]*?<\/details>/)?.[0];
      expect(panel).toBe(renderToStaticMarkup(createElement(LostAuthenticatorApp, { contactEmail, className: "mt-3" })));
      expect(html).not.toMatch(/<details[^>]*\sopen/);
      expect(text(html)).not.toContain("README");
    }
    expect(render({ contactEmail: null })).not.toMatch(/<a\s/);
    // Nothing about the account in the panel: the contact address is this Tuckaway's, never the account's.
    expect(text(render({ contactEmail: null, email: null }))).not.toContain("@");
  });

  it("loads as 'Sign-in timed out' when the email code was used more than 15 minutes ago, with Start again as a form post", () => {
    const html = render({ timedOut: true, next: "/settings" });
    expect(html).toMatch(/<h1 tabindex="-1" class="[^"]*">Sign-in timed out<\/h1>/);
    expect(text(html)).toContain("The code from your authenticator app has to be entered within 15 minutes of using the code from your email. Start again with a new code from your email.");
    expect(html).toMatch(/<form[^>]*><input type="hidden" name="next" value="\/settings"\/><button type="submit"[^>]*>Start again<\/button><\/form>/);
    expect(html).not.toContain('id="app-code"');
  });
});
