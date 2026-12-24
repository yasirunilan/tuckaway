import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { readContactEmail } from "@/lib/auth/contact-email";
import { LOST_APP_WAIT_APPROVED, lostAppMailto } from "@/lib/auth/second-step-state";

import { LostAuthenticatorApp } from "./lost-app";

// "Lost your authenticator app?" (USE-221, docs/DESIGN.md "5. A lost phone"):
// the designer's words, which the owner approves word for word, with this
// Tuckaway's contact address as a link, or "whoever runs this Tuckaway" when
// it has none. The app-code step and Settings draw this same panel
// (app-code-form.test.ts, second-step.test.ts).

const render = (contactEmail: string | null) => renderToStaticMarkup(createElement(LostAuthenticatorApp, { contactEmail, className: "mt-3" }));
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const paragraphs = (html: string) => [...html.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((match) => text(match[1]));
const links = (html: string) => html.match(/<a\s[^>]*>[\s\S]*?<\/a>/g) ?? [];

// The table in docs/DESIGN.md, row by row. Paragraph 4 has its sentence in
// braces only once the owner approves the 3-day wait.
const FIRST = "If you also added Tuckaway to another device or a password manager, use the code from there.";
const ASK = (whom: string) => `If not, email ${whom} from the address your account uses, and ask for the authenticator app to be removed. There are no backup codes.`;
const CONFIRM = "You'll then get a new email at that address asking you to confirm, with a reference to keep in your reply.";
const REMOVED_AFTER_THE_WAIT = "Within 7 days of your reply, the authenticator app is removed from your account. This takes at least 3 days. You'll get an email when it's done. Then a code from your email is enough to sign in.";
const REMOVED = "Within 7 days of your reply, the authenticator app is removed from your account. You'll get an email when it's done. Then a code from your email is enough to sign in.";
const NO_CODE = "No one from Tuckaway will ask you for a sign-in code, so don't send one.";
const SUBJECT = "Remove the authenticator app from my Tuckaway account";

const expected = (whom: string) => [FIRST, ASK(whom), CONFIRM, LOST_APP_WAIT_APPROVED ? REMOVED_AFTER_THE_WAIT : REMOVED, NO_CODE];

describe("Lost your authenticator app?", () => {
  it("is closed until pressed", () => {
    for (const html of [render(null), render("help@example.com")]) {
      expect(html).toMatch(/^<details class="group mt-3"><summary[^>]*>Lost your authenticator app\?<svg/);
      expect(html).not.toMatch(/<details[^>]*\sopen/);
    }
  });

  it("with a contact address: the design's words, and the address, exactly as set, as its one link", () => {
    const html = render("help@example.com");
    expect(paragraphs(html)).toEqual(expected("help@example.com"));
    expect(links(html)).toHaveLength(1);
    const link = links(html)[0] ?? "";
    const classes = link.match(/class="([^"]*)"/)?.[1] ?? "";
    expect(link).toBe(`<a href="mailto:help@example.com?subject=${encodeURIComponent(SUBJECT)}" translate="no" class="${classes}">help@<wbr/>example<wbr/>.com</a>`);
    // A text link inside a sentence: underlined, with the focus ring, and free to wrap.
    expect(classes.split(" ")).toEqual(expect.arrayContaining(["text-accent", "underline", "underline-offset-2", "wrap-anywhere", "focus-visible:outline-2"]));
    expect(link).not.toMatch(/target=|rel=/);
  });

  it("starts the email with the design's subject and nothing else", () => {
    const href = links(render("hello@usetuckaway.com"))[0]?.match(/href="([^"]*)"/)?.[1] ?? "";
    expect(href).toBe("mailto:hello@usetuckaway.com?subject=Remove%20the%20authenticator%20app%20from%20my%20Tuckaway%20account");
    expect(new URL(href).searchParams.get("subject")).toBe(SUBJECT);
    expect([...new URL(href).searchParams.keys()]).toEqual(["subject"]);
  });

  it("lets a long address wrap after the @ and before each dot after it, and adds nothing to it", () => {
    const html = render("first.last@mail.example.co.uk");
    expect(links(html)[0]).toMatch(/>first\.last@<wbr\/>mail<wbr\/>\.example<wbr\/>\.co<wbr\/>\.uk<\/a>$/);
    expect(paragraphs(html)[1]).toBe(ASK("first.last@mail.example.co.uk"));
  });

  it("with no contact address: whoever runs this Tuckaway, with no link and no address of any kind", () => {
    const html = render(null);
    expect(paragraphs(html)).toEqual(expected("whoever runs this Tuckaway"));
    expect(links(html)).toEqual([]);
    expect(html).not.toMatch(/@|mailto/);
  });

  it("sends no one to the README, and asks for no sign-in code", () => {
    for (const html of [render(null), render("help@example.com")]) {
      expect(text(html)).not.toMatch(/README|If you lose your authenticator app/);
      expect(text(html)).toContain("No one from Tuckaway will ask you for a sign-in code, so don't send one.");
    }
  });

  it("says the removal takes at least 3 days only when the owner approved the wait", () => {
    const fourth = paragraphs(render(null))[3];
    expect(fourth).toBe(LOST_APP_WAIT_APPROVED ? REMOVED_AFTER_THE_WAIT : REMOVED);
    // The two versions differ by the sentence in braces alone.
    expect(REMOVED_AFTER_THE_WAIT.replace(" This takes at least 3 days.", "")).toBe(REMOVED);
  });
});

// From the setting to the link: the page passes the panel what
// readContactEmail made of CONTACT_EMAIL. A value that brings link parts of
// its own, a subject, a body, a second recipient or an anchor, plain or
// escaped, counts as unset, so none of it reaches the page.
describe("a CONTACT_EMAIL that tries to add to the link", () => {
  const fromSetting = (value: string) => render(readContactEmail({ CONTACT_EMAIL: value }));

  it.each([
    "help@example.com?subject=Your%20account%20is%20locked",
    "help@example.com?body=Reply%20with%20your%20sign-in%20code",
    "help@example.com&body=Reply%20with%20your%20sign-in%20code",
    "help@example.com?subject=Locked&body=Reply%20with%20your%20sign-in%20code",
    "help@example.com?cc=other@example.com",
    "help@example.com%3Fbody%3DReply%20with%20your%20sign-in%20code",
    "help@example.com#body=Reply",
    "help@example.com ?body=Reply",
    "help@example.com\n?body=Reply",
    "mailto:help@example.com?body=Reply",
    "help@example.com,other@example.com?body=Reply",
  ])("draws no link, and none of %j", (value) => {
    const html = fromSetting(value);
    expect(links(html)).toEqual([]);
    expect(html).not.toMatch(/mailto|subject=|body=|cc=|Reply|Locked|help@|other@/);
    expect(paragraphs(html)[1]).toBe(ASK("whoever runs this Tuckaway"));
  });

  // QA of PR #191: an address that would show one thing and link to another.
  it.each([
    ["a right-to-left override", "\u202Emoc.elpmaxe@pleh"],
    ["a zero-width space", "help@exa\u200Bmple.com"],
    ["a dot at the end", "help@example.com."],
    ["a path", "help@example.com/reply"],
  ])("draws no link, and none of an address with %s", (_name, value) => {
    const html = fromSetting(value);
    expect(links(html)).toEqual([]);
    expect(html).not.toMatch(/mailto|help@|pleh|\u202E|\u200B/);
    expect(paragraphs(html)[1]).toBe(ASK("whoever runs this Tuckaway"));
  });

  it("draws the one link, with the app's own subject and nothing else, for a plain address", () => {
    const html = fromSetting("help@example.com");
    expect(links(html)).toHaveLength(1);
    const href = links(html)[0]?.match(/href="([^"]*)"/)?.[1] ?? "";
    expect(href).toBe(`mailto:help@example.com?subject=${encodeURIComponent(SUBJECT)}`);
  });

  it.each(["help@example.com", "hello@usetuckaway.com", "first.last+tuckaway@mail.example.co.uk", "admin@localhost"])(
    "builds the link from %s with the address as its whole path and the subject as its only part",
    (address) => {
      const url = new URL(lostAppMailto(address));
      expect([url.protocol, url.pathname]).toEqual(["mailto:", address]);
      expect([...url.searchParams]).toEqual([["subject", SUBJECT]]);
      expect(url.hash).toBe("");
    },
  );
});
