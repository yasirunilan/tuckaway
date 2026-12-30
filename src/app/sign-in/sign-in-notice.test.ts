import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BesideLine } from "@/components/beside-line";
import { ErrorIcon } from "@/components/icons";
import type { SignInNotice } from "@/lib/auth/ended-marker";

import { SignInNoticeLine } from "./sign-in-notice";

// The line above "Sign in" (USE-48). Text only, so a link that fakes the
// done line shows a harmless sentence.

const draw = (notice: SignInNotice) => renderToStaticMarkup(createElement(SignInNoticeLine, { notice }));

describe("the sign-in page's line", () => {
  it("after sign out everywhere on this device: a check icon and the done line", () => {
    const html = draw("everywhere");
    expect(html).toContain('<div data-fade-in="true" class="mt-6 flex items-start gap-2">');
    expect(html).toContain('<p class="text-label font-medium">Signed out on every device.</p>');
    expect(html).toContain('<p class="text-meta text-muted">Each one needs a new code to get back in.</p>');
    expect(html).toContain("<circle");
    expect(html).not.toContain("danger");
  });

  it("on a device whose session was ended elsewhere: an info icon and the ended line, not in danger", () => {
    const html = draw("ended");
    expect(html).toContain("You were signed out on this device.");
    expect(html).toContain("Sign in again to continue. If you didn&#x27;t expect this, sign in and check your capture tokens in Settings.");
    expect(html).not.toContain("danger");
    expect(html).not.toContain("Signed out on every device");
  });

  // USE-105, docs/DESIGN.md "Delete your account", section 3.
  it("after deleting the account: a check icon and the done line, not in danger", () => {
    const html = draw("deleted");
    expect(html).toContain('<p class="text-label font-medium">Your account is deleted.</p>');
    expect(html).toContain('<p class="text-meta text-muted">Its images are removed from storage within about a day. Every device is signed out.</p>');
    expect(html).toContain("<circle");
    expect(html).not.toContain("danger");
  });

  it("when the reply to Delete account was lost: an info icon and the unconfirmed line, not in danger", () => {
    const html = draw("maybe_deleted");
    expect(html).toContain('<p class="text-label font-medium">You&#x27;re signed out.</p>');
    expect(html).toContain("Your account may have been deleted just before the connection was lost. If you sign in and it wasn&#x27;t, Delete account is still in Settings.");
    expect(html).not.toContain("danger");
    expect(html).not.toContain("Your account is deleted.");
  });

  it("otherwise draws nothing", () => {
    expect(draw(null)).toBe("");
  });

  it("has no link and no button: it is text only", () => {
    for (const notice of ["everywhere", "ended", "deleted", "maybe_deleted", "no_account", "cancelled", "failed", "stopped"] as const) expect(draw(notice)).not.toMatch(/<(a|button|form)\b/);
  });
});

// USE-119, docs/DESIGN.md "Notices after Google". Only "failed" is in
// danger, icon and line 1, with the error icon; the other two are not errors.
describe("the sign-in page's line after Google", () => {
  it("no account: an info icon, both lines, not in danger", () => {
    const html = draw("no_account");
    expect(html).toContain('<div data-fade-in="true" class="mt-6 flex items-start gap-2">');
    expect(html).toContain('<p class="text-label font-medium">No Tuckaway account uses this Google address.</p>');
    expect(html).toContain('<p class="text-meta text-muted">Try a different Google account, or sign in with an email code to the address your account uses.</p>');
    expect(html).not.toContain("danger");
  });

  // USE-106: while sign-ups are open, line 2 points to the create-account step too.
  it("no account while sign-ups are open: line 2 adds the way to create an account, as text only", () => {
    const html = renderToStaticMarkup(createElement(SignInNoticeLine, { notice: "no_account", signUps: true }));
    expect(html).toContain('<p class="text-label font-medium">No Tuckaway account uses this Google address.</p>');
    expect(html).toContain('<p class="text-meta text-muted">Try a different Google account, or sign in with an email code. New to Tuckaway? Create an account with your email first.</p>');
    expect(html).not.toMatch(/<(a|button|form)\b/);
    // The other notices do not change.
    expect(renderToStaticMarkup(createElement(SignInNoticeLine, { notice: "failed", signUps: true }))).toBe(draw("failed"));
  });

  it("cancelled: an info icon and one line only, not in danger", () => {
    const html = draw("cancelled");
    expect(html).toContain('<p class="text-label font-medium">Google sign-in was cancelled.</p>');
    expect(html).not.toContain("text-meta");
    expect(html).not.toContain("danger");
  });

  it("failed: the error icon and line 1 in danger, line 2 muted", () => {
    const html = draw("failed");
    expect(html).toContain('<div data-fade-in="true" class="mt-6 flex items-start gap-2 text-danger">');
    expect(html).toContain('<p class="text-label font-medium">Google sign-in didn&#x27;t work.</p>');
    expect(html).toContain(
      '<p class="text-meta text-muted">It works only with a Gmail or Google Workspace address that already has a Tuckaway account. Try again, or sign in with an email code.</p>',
    );
    expect(html).toBe(renderToStaticMarkup(createElement(SignInNoticeLine, { notice: "failed" })));
    expect(html).toContain(renderToStaticMarkup(createElement(BesideLine, { text: "label" }, createElement(ErrorIcon))));
  });

  // USE-116, docs/DESIGN.md "Limits", section 8. Since USE-265 also the line
  // when the app signs out a session of a stopped account (the ended marker's
  // stopped value).
  it("stopped: the error icon and line 1 in danger, line 2 muted", () => {
    const html = draw("stopped");
    expect(html).toContain('<div data-fade-in="true" class="mt-6 flex items-start gap-2 text-danger">');
    expect(html).toContain('<p class="text-label font-medium">This account can&#x27;t sign in.</p>');
    expect(html).toContain('<p class="text-meta text-muted">If you think this is a mistake, ask whoever runs this Tuckaway.</p>');
    expect(html).toContain(renderToStaticMarkup(createElement(BesideLine, { text: "label" }, createElement(ErrorIcon))));
  });

  // USE-106: as the email code step says it, and no error.
  it("no room: an info icon, both lines, not in danger, text only", () => {
    const html = draw("no_room");
    expect(html).toContain('<div data-fade-in="true" class="mt-6 flex items-start gap-2">');
    expect(html).toContain('<p class="text-label font-medium">Tuckaway couldn&#x27;t sign you in just now.</p>');
    expect(html).toContain(
      '<p class="text-meta text-muted">If you already have an account, try again. If you&#x27;re new, Tuckaway isn&#x27;t taking new accounts right now.</p>',
    );
    expect(html).not.toContain("danger");
    expect(html).not.toMatch(/<(a|button|form)\b/);
  });

  it("hides every icon from screen readers", () => {
    for (const notice of ["no_account", "cancelled", "failed", "no_room", "stopped"] as const) {
      for (const svg of draw(notice).match(/<svg[^>]*>/g) ?? []) expect(svg).toContain('aria-hidden="true"');
    }
  });
});
