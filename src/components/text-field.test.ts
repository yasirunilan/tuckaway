import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TextField } from "./text-field";

// The field's three messages (docs/DESIGN.md, Text field). A notice, such as
// the sign-in service being busy (USE-31), sits where an error goes but is no
// verdict on what was typed: never red, never marked invalid.

const draw = (props: { helper?: string; error?: string; notice?: string; inputClassName?: string }) =>
  renderToStaticMarkup(createElement(TextField, { id: "code", label: "10-digit code", value: "1234567890", onChange: () => {}, ...props }));

/**
 * The field's left and right border width and padding from its Tailwind
 * classes, as at rest or with `focus:` applied. Padding from Tailwind's spacing
 * scale (`px-4`) is in rem; only an arbitrary `px-[16px]` is in px.
 */
function sideInset(classes: string[], focused: boolean) {
  const inset = { border: 0, padding: 0, unit: "none" };
  const apply = (name: string) => {
    const width = /^border(?:-(\d+))?$/.exec(name);
    if (width) inset.border = Number(width[1] ?? 1);
    const fixed = /^px-\[(\d+)px\]$/.exec(name);
    if (fixed) Object.assign(inset, { padding: Number(fixed[1]), unit: "px" });
    // At the default text size, where 1rem is 16px.
    else if (/^px-[\d.]+$/.test(name)) Object.assign(inset, { padding: Number(name.slice(3)) * 4, unit: "rem" });
  };
  classes.filter((name) => !name.includes(":")).forEach(apply);
  if (focused) classes.filter((name) => name.startsWith("focus:")).forEach((name) => apply(name.slice("focus:".length)));
  return { ...inset, total: inset.border + inset.padding };
}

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

  // USE-75. With rem padding, 200% text doubled the resting padding to 32px a
  // side, and on a 320px screen the app code's sixth digit was hidden until
  // the field took focus. The text's distance from the field's edge (border
  // plus padding) is 17px in every state, counted in px, so it neither grows
  // with the text size nor jumps sideways when the field takes focus.
  describe.each([
    ["a plain field", {}],
    ["a field with a notice", { notice: BUSY }],
    ["a field in error", { error: "That code is wrong or has expired." }],
  ])("the side inset of %s", (_name, props) => {
    const classes = (draw({ ...props, inputClassName: "font-mono text-code tracking-[0.12em]" }).match(/<input[^>]* class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
    for (const focused of [false, true]) {
      it(focused ? "is 17px when focused" : "is 17px at rest", () => {
        expect(sideInset(classes, focused)).toEqual({ border: expect.any(Number), padding: expect.any(Number), unit: "px", total: 17 });
      });
    }
  });

  it("shows the helper, not as an alert, when there is neither", () => {
    const html = draw({ helper: "A helper" });
    expect(html).toContain('<div id="code-note" class="mt-2 empty:hidden"><p class="text-meta text-muted">A helper</p></div>');
    expect(html).not.toContain('role="alert"');
  });
});
