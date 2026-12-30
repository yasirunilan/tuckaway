import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import * as checkAnswers from "@/lib/auth/check-answers";
import * as secondStep from "@/lib/auth/second-step-state";
import * as signIn from "@/lib/auth/sign-in-state";

import { classesOf, sideInset, TEXT_FIELD_INSET } from "../../tests/side-inset";

import { BesideLine } from "./beside-line";
import { InfoIcon } from "./icons";
import { TextArea, TextField } from "./text-field";

// The field's three messages (docs/DESIGN.md, Text field). A notice, such as
// the sign-in service being busy (USE-31), sits where an error goes but is no
// verdict on what was typed: never red, never marked invalid.

const draw = (props: { helper?: string; error?: string; notice?: string; refusal?: string; info?: string; inputClassName?: string }) =>
  renderToStaticMarkup(createElement(TextField, { id: "code", label: "10-digit code", value: "1234567890", onChange: () => {}, ...props, error: props.error, answer: null }));

const BUSY = "Sign-in is busy right now, so your code wasn't checked. Wait a few minutes, then try the same code again.";

describe("TextField", () => {
  it("shows a notice with a clock in the pending colour, and leaves the field valid with its usual border", () => {
    const html = draw({ notice: BUSY, helper: "A helper" });
    expect(html).toContain('<div id="code-note" role="alert" class="mt-2 empty:hidden"><p data-fade-in="true" class="flex items-start gap-2 text-label text-pending">');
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
    expect(html).toContain('<div id="code-note" role="alert" class="mt-2 empty:hidden"><p data-fade-in="true" class="flex items-start gap-2 text-label text-danger">');
    expect(html).toContain("This account can&#x27;t sign in.");
    expect(html).not.toContain("aria-invalid");
    expect(html).not.toContain("border-danger");
    expect(html).toContain("border border-border-strong");
  });

  // USE-103: "…allow challenges.cloudflare.com." at 320px with 200% text
  // widened the page by about 100px before the words could wrap mid-word.
  // Since USE-164 the name is kept whole, and breaks before its dots first.
  it.each(["error", "refusal", "notice", "info"] as const)("lets a long word in its %s wrap instead of widening the page", (kind) => {
    const html = draw({ [kind]: "If a content blocker is on, allow challenges.cloudflare.com." });
    expect(html).toContain('<span class="min-w-0 wrap-break-word">If a content blocker is on, allow <span class="inline-block max-w-full">challenges<wbr/>.cloudflare<wbr/>.com.</span></span>');
  });

  // USE-106: no room for a new account is no error, but it is the answer to
  // "Continue", so it is drawn as a notice is: an icon and `label` text, here
  // the info icon in the text colour (the designer, 16 December 2026).
  it("shows info with the info icon in the text colour, and leaves the field valid with its usual border", () => {
    const html = draw({ info: "Tuckaway couldn't sign you in just now.", helper: "A helper" });
    expect(html).toContain(
      `<div id="code-note" role="alert" class="mt-2 empty:hidden"><p data-fade-in="true" class="flex items-start gap-2 text-label text-foreground">${renderToStaticMarkup(createElement(BesideLine, null, createElement(InfoIcon)))}<span class="min-w-0 wrap-break-word">Tuckaway couldn&#x27;t sign you in just now.</span></p></div>`,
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
    expect(html).toContain('<p data-fade-in="true" class="flex items-start gap-2 text-label text-danger">');
    expect(html).not.toContain("busy");
    expect(html).not.toContain("text-pending");
  });

  // USE-362: with TalkBack the move to the field drops an alert that comes
  // with it, so the error is the field's description only, and a second
  // region, empty at first, says it later (late-alert.page.test.ts).
  const LATER = '<div role="alert" class="sr-only"></div>';
  it("describes the field by its error, which is no alert itself, and has an empty hidden alert after it", () => {
    const html = draw({ error: "That code is wrong or has expired.", helper: "A helper" });
    expect(html).toMatch(/<input [^>]*aria-describedby="code-note"/);
    expect(html).toMatch(/<div id="code-note" class="mt-2 empty:hidden">.*That code is wrong or has expired\..*<\/div>/);
    expect(html.endsWith(`</p></div>${LATER}</div>`)).toBe(true);
    expect(html).not.toContain("aria-errormessage");
  });

  it("has no hidden alert for a notice, a refusal, info, a helper or nothing", () => {
    for (const props of [{ notice: BUSY }, { refusal: "This account can't sign in." }, { info: "No room." }, { helper: "A helper" }, { error: "" }, {}]) {
      expect(draw(props), JSON.stringify(props)).not.toContain("sr-only");
    }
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

// USE-164 (docs/DESIGN.md, Text field): an email or web address in a message
// is kept whole with the punctuation that ends it, and breaks only after its
// "@" or before a "." inside it, never inside a word, when it is wider than a
// line, as at 320px with 200% text. The words don't change.
describe("an address in the field's message", () => {
  // The message's own span: the last thing in its line, after the icon.
  const span = (html: string) => html.match(/<span class="min-w-0 wrap-break-word">([\s\S]*?)<\/span><\/p>/)?.[1] ?? "";
  const ADDRESS = '<span class="inline-block max-w-full">';
  const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

  it("the email error: the words exactly, the address kept whole with its closing dot, and a break point after the @ and before .com, and no other", () => {
    const message = span(draw({ error: signIn.INVALID_EMAIL_MESSAGE }));
    expect(text(message)).toBe(signIn.INVALID_EMAIL_MESSAGE);
    expect(message).toBe(`Enter a valid email address, like ${ADDRESS}name@<wbr/>example<wbr/>.com.</span>`);
    expect(message.match(/<wbr\/>/g)).toHaveLength(2);
  });

  it.each(["error", "refusal", "notice", "info"] as const)("the security check's refusal as %s: breaks before each dot of challenges.cloudflare.com", (kind) => {
    const message = span(draw({ [kind]: checkAnswers.CHECK_UNAVAILABLE_MESSAGE }));
    expect(text(message)).toBe(checkAnswers.CHECK_UNAVAILABLE_MESSAGE);
    expect(message).toContain(`allow ${ADDRESS}challenges<wbr/>.cloudflare<wbr/>.com.</span>`);
    expect(message.match(/<wbr\/>/g)).toHaveLength(2);
  });

  it.each([
    ["a dot at the end of a sentence", "Try again.", "Try again."],
    ["a dot before a space", "Wait. Then try again.", "Wait. Then try again."],
    ["a dot with no letter before it", "Version .5 is out.", "Version .5 is out."],
    ["an @ on its own", "Write to @ the address", "Write to @ the address"],
    ["a subdomain and a digit", "Open b2.example.com now.", `Open ${ADDRESS}b2<wbr/>.example<wbr/>.com</span> now.`],
    ["an address with the comma that ends it", "Write to name@example.com, then wait.", `Write to ${ADDRESS}name@<wbr/>example<wbr/>.com,</span> then wait.`],
    ["an address in brackets", "Ask (help@example.com) first.", `Ask ${ADDRESS}(help@<wbr/>example<wbr/>.com)</span> first.`],
    ["two addresses", "From a@b.co to c@d.co.", `From ${ADDRESS}a@<wbr/>b<wbr/>.co</span> to ${ADDRESS}c@<wbr/>d<wbr/>.co.</span>`],
    ["a number with a dot, kept whole the same way", "Wait 1.5 seconds.", `Wait ${ADDRESS}1<wbr/>.5</span> seconds.`],
    ["the spaces as they are", "Two  spaces\tand a tab: name@example.com", `Two  spaces\tand a tab: ${ADDRESS}name@<wbr/>example<wbr/>.com</span>`],
  ])("%s", (_name, message, drawn) => {
    const html = span(draw({ error: message }));
    expect(html).toBe(drawn);
    expect(text(html)).toBe(message);
  });

  // Every message the app's fields show today: break points only inside the two addresses they hold.
  const MESSAGES = Object.entries({ ...signIn, ...checkAnswers, ...secondStep }).flatMap(([name, value]): [string, string][] =>
    name.endsWith("_MESSAGE") && typeof value === "string" ? [[name, value]] : [],
  );

  it("covers the app's field messages", () => {
    expect(MESSAGES.length).toBeGreaterThan(15);
  });

  it.each(MESSAGES)("%s: the words exactly, and break points only inside an address, which is kept whole", (_name, message) => {
    const drawn = span(draw({ error: message }));
    expect(text(drawn)).toBe(message);
    const addresses = (message.match(/name@example\.com/g)?.length ?? 0) + (message.match(/challenges\.cloudflare\.com/g)?.length ?? 0);
    expect(drawn.match(/<wbr\/>/g)?.length ?? 0).toBe(addresses * 2);
    expect(drawn.split(ADDRESS).length - 1).toBe(addresses);
  });
});

describe("TextArea", () => {
  // USE-75: the add sheet's text area moved its text 16px sideways on focus at 200% text.
  const classes = classesOf(renderToStaticMarkup(createElement(TextArea, { id: "add", label: "Link or note", value: "", onChange: () => {} })), "textarea");
  it.each([false, true])("has a side inset of 17px in px, focused: %s", (focused) => {
    expect(sideInset(classes, focused)).toEqual(TEXT_FIELD_INSET);
  });
});
