import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Checkbox } from "./checkbox";

// The checkbox of docs/DESIGN.md (USE-106, "Create an account", section 3).

const draw = (props: { error?: string; checked?: boolean } = {}) =>
  renderToStaticMarkup(createElement(Checkbox, { id: "agree", name: "agree", value: "yes", label: "I agree.", onChange: () => {}, ...props, error: props.error, answer: null }));

describe("Checkbox", () => {
  it("is a real checkbox inside the label that holds its words, never ticked by itself", () => {
    const html = draw();
    expect(html).toMatch(/^<div class="flex flex-col "><label for="agree" class="flex min-h-12 cursor-pointer items-start gap-\[12px\] py-\[12px\]">/);
    expect(html).toContain('type="checkbox"');
    expect(html).not.toMatch(/ checked=|defaultChecked/);
    expect(html).not.toContain("aria-invalid");
    expect(html).not.toContain("aria-describedby");
    expect(html).not.toContain('role="alert"');
    expect(html).toContain("appearance-none");
    expect(html).toContain("size-[24px]");
    expect(html).toContain("border-2");
    expect(html).toContain("border-border-strong checked:border-accent");
    expect(html).toContain("checked:bg-accent");
    expect(html).toContain("focus-visible:outline-2 focus-visible:outline-offset-2");
    expect(html).toContain('<span class="text-body-sm text-foreground">I agree.</span>');
  });

  it("draws the check mark with a 2px stroke, hidden until ticked and from screen readers", () => {
    const html = draw();
    expect(html).toContain("hidden items-center justify-center text-on-accent peer-checked:flex");
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"[^>]*class="shrink-0 stroke-2"/);
  });

  it("in error: a danger border on or off, marked invalid, described by the error under the row, with an empty hidden alert after it", () => {
    const html = draw({ error: "To create an account, select this box." });
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="agree-error"');
    expect(html).toContain("border-danger checked:border-danger");
    expect(html).toContain('<div id="agree-error" class="empty:hidden"><p data-fade-in="true" class="mt-2 flex items-start gap-2 text-label text-danger">');
    expect(html).toContain("To create an account, select this box.");
    // The error is no alert itself: the second region says it later, as the Text field's does (USE-362).
    expect(html.endsWith('</p></div><div role="alert" class="sr-only"></div></div>')).toBe(true);
    expect(html).not.toContain("aria-errormessage");
  });
});
