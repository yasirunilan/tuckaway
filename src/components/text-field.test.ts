import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TextField } from "./text-field";

// The field's three messages (docs/DESIGN.md, Text field). A notice, such as
// the sign-in service being busy (USE-31), sits where an error goes but is no
// verdict on what was typed: never red, never marked invalid.

const draw = (props: { helper?: string; error?: string; notice?: string }) =>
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
    const html = draw({ error: "That code is wrong or has expired." });
    const classes = /<input [^>]*class="([^"]*)"/.exec(html)?.[1].split(" ") ?? [];
    expect(classes).toEqual(expect.arrayContaining(["border-danger", "outline-accent", "focus:outline-2", "focus:outline-offset-2"]));
    expect(classes).not.toContain("outline-none");
  });

  it("shows the helper, not as an alert, when there is neither", () => {
    const html = draw({ helper: "A helper" });
    expect(html).toContain('<div id="code-note" class="mt-2 empty:hidden"><p class="text-meta text-muted">A helper</p></div>');
    expect(html).not.toContain('role="alert"');
  });
});
