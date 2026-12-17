import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { classesOf, sideInset, TEXT_FIELD_INSET } from "../../tests/side-inset";

import { InfoIcon } from "./icons";
import { TextArea, TextField } from "./text-field";

// The field's three messages (docs/DESIGN.md, Text field). A notice, such as
// the sign-in service being busy (USE-31), sits where an error goes but is no
// verdict on what was typed: never red, never marked invalid.

const draw = (props: { helper?: string; error?: string; notice?: string; refusal?: string; info?: string; inputClassName?: string }) =>
  renderToStaticMarkup(createElement(TextField, { id: "code", label: "10-digit code", value: "1234567890", onChange: () => {}, ...props }));

const BUSY = "Sign-in is busy right now, so your code wasn't checked. Wait a few minutes, then try the same code again.";

describe("TextField", () => {
  it("shows a notice with a clock in the pending colour, and leaves the field valid with its usual border", () => {
    const html = draw({ notice: BUSY, helper: "A helper" });
    expect(html).toContain('<div id="code-note" role="alert" class="mt-2 empty:hidden"><p class="flex items-start gap-2 text-label text-pending">');
    expect(html).toContain("Sign-in is busy right now, so your code wasn&#x27;t checked.");
    // The clock's hands.
    expect(html).toContain('<path d="M10 6v4l2.5 1.5"></path>');
    expect(html).toContain('aria-describedby="code-note"');
    expect(html).not.toContain("aria-invalid");
    expect(html).not.toContain("danger");
    expect(html).toContain("border border-border-strong");
    // It takes the helper's place, as an error does.
    expect(html).not.toContain("A helper");
  });

  it("shows a refusal with the error's icon and colour, but leaves the field valid with its usual border (USE-116)", () => {
    const html = draw({ refusal: "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway." });
    expect(html).toContain('<div id="code-note" role="alert" class="mt-2 empty:hidden"><p class="flex items-start gap-2 text-label text-danger">');
    expect(html).toContain("This account can&#x27;t sign in.");
    expect(html).not.toContain("aria-invalid");
    expect(html).not.toContain("border-danger");
    expect(html).toContain("border border-border-strong");
  });

  // USE-103: "…allow challenges.cloudflare.com." at 320px with 200% text
  // widened the page by about 100px before the words could wrap mid-word.
  it.each(["error", "refusal", "notice", "info"] as const)("lets a long word in its %s wrap instead of widening the page", (kind) => {
    const html = draw({ [kind]: "If a content blocker is on, allow challenges.cloudflare.com." });
    expect(html).toContain('<span class="min-w-0 wrap-break-word">If a content blocker is on, allow challenges.cloudflare.com.</span>');
  });

  // USE-106: no room for a new account is no error, but it is the answer to
  // "Continue", so it is drawn as a notice is: an icon and `label` text, here
  // the info icon in the text colour (the designer, 16 December 2026).
  it("shows info with the info icon in the text colour, and leaves the field valid with its usual border", () => {
    const html = draw({ info: "Tuckaway couldn't sign you in just now.", helper: "A helper" });
    expect(html).toContain(
      `<div id="code-note" role="alert" class="mt-2 empty:hidden"><p class="flex items-start gap-2 text-label text-foreground">${renderToStaticMarkup(createElement(InfoIcon, { className: "mt-0.5" }))}<span class="min-w-0 wrap-break-word">Tuckaway couldn&#x27;t sign you in just now.</span></p></div>`,
    );
    // 16px, and hidden from screen readers: the words carry the meaning.
    expect(html).toMatch(/<svg width="16" height="16" [^>]*aria-hidden="true"/);
    expect(html).toContain('aria-describedby="code-note"');
    expect(html).not.toContain("danger");
    expect(html).not.toContain("text-pending");
    expect(html).not.toContain("aria-invalid");
    expect(html).toContain("border border-border-strong");
    expect(html).not.toContain("A helper");
  });

  it("shows an error in red, marks the field invalid, and puts the error before any notice", () => {
    const html = draw({ error: "That code is wrong or has expired.", notice: BUSY });
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain("border-2 border-danger");
    expect(html).toContain('<p class="flex items-start gap-2 text-label text-danger">');
    expect(html).not.toContain("busy");
    expect(html).not.toContain("text-pending");
  });

  // A field in error keeps its red border when focused, so focus shows as an
  // outline around it. Page tests load no stylesheet, so whether the outline
  // can be seen is checked by hand; these classes are what draws it (USE-35).
  it("shows focus on a field in error as an outline outside its red border", () => {
    const classes = classesOf(draw({ error: "That code is wrong or has expired." }), "input");
    expect(classes).toEqual(expect.arrayContaining(["border-danger", "outline-accent", "focus:outline-2", "focus:outline-offset-2"]));
    expect(classes).not.toContain("outline-none");
  });

  // USE-75. With rem padding, 200% text doubled the resting padding to 32px a
  // side, and on a 320px screen the app code's sixth digit was hidden until
  // the field took focus.
  describe.each([
    ["a plain field", {}],
    ["a field with a notice", { notice: BUSY }],
    ["a field in error", { error: "That code is wrong or has expired." }],
  ])("the side inset of %s", (_name, props) => {
    const classes = classesOf(draw({ ...props, inputClassName: "font-mono text-code tracking-[0.12em]" }), "input");
    it.each([false, true])("is 17px in px, focused: %s", (focused) => {
      expect(sideInset(classes, focused)).toEqual(TEXT_FIELD_INSET);
    });
  });

  it("shows the helper, not as an alert, when there is neither", () => {
    const html = draw({ helper: "A helper" });
    expect(html).toContain('<div id="code-note" class="mt-2 empty:hidden"><p class="text-meta text-muted">A helper</p></div>');
    expect(html).not.toContain('role="alert"');
  });
});

describe("TextArea", () => {
  // USE-75: the add sheet's text area moved its text 16px sideways on focus at 200% text.
  const classes = classesOf(renderToStaticMarkup(createElement(TextArea, { id: "add", label: "Link or note", value: "", onChange: () => {} })), "textarea");
  it.each([false, true])("has a side inset of 17px in px, focused: %s", (focused) => {
    expect(sideInset(classes, focused)).toEqual(TEXT_FIELD_INSET);
  });
});
