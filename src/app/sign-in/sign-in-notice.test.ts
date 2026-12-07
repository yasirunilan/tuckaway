import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SignInNoticeLine } from "./sign-in-notice";

// The line above "Sign in" (USE-48). Text only, so a link that fakes the
// done line shows a harmless sentence.

const draw = (notice: "everywhere" | "ended" | null) => renderToStaticMarkup(createElement(SignInNoticeLine, { notice }));

describe("the sign-in page's line", () => {
  it("after sign out everywhere on this device: a check icon and the done line", () => {
    const html = draw("everywhere");
    expect(html).toContain('<div class="mt-6 flex items-start gap-2">');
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

  it("otherwise draws nothing", () => {
    expect(draw(null)).toBe("");
  });

  it("has no link and no button: it is text only", () => {
    for (const notice of ["everywhere", "ended"] as const) expect(draw(notice)).not.toMatch(/<(a|button|form)\b/);
  });
});
