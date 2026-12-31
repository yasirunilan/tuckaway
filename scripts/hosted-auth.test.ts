import { spawn } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ALLOWED_TAGS,
  apiError,
  buildPayload,
  CODE_LENGTH,
  CODE_MARKUP,
  CODE_STYLE,
  expectedRedirect,
  main,
  OTP_PER_5_MINUTES, parseRef, parseToml, payloadProblems, readBack, readToken, SESSION_HOOK, subjectProblems, TOKEN_REFRESH_PER_5_MINUTES, VERIFY_PER_5_MINUTES } from "./hosted-auth.mjs";

// USE-93: the script that applies the sign-in emails and code settings to a
// hosted project. USE-95: its main routine too, with fetch replaced and fake
// pbpaste and pbcopy on PATH, so no test reaches api.supabase.com or the
// real clipboard.

const root = path.join(import.meta.dirname, "..");
const config = parseToml(readFileSync(path.join(root, "supabase", "config.toml"), "utf8"));
// Made up at run time, so nothing that looks like a token is in the repository.
const sampleToken = ["sbp", "f00d".repeat(10)].join("_");
// The kind of key that may still be on the clipboard from README step A4.
const otherKey = ["re", "x".repeat(30)].join("_");

describe("the payload", () => {
  const payload = buildPayload(root);

  it("sets the code settings and the email allowance the owner decided on 9 December 2026 (USE-119)", () => {
    expect(payload).toMatchObject({ smtp_max_frequency: 60, mailer_otp_exp: 600, mailer_otp_length: 10, rate_limit_email_sent: 20 });
  });

  // USE-119, threat 200: off on every project, Google or not. The provider,
  // its client ID and secret, and the redirect URL are not sent.
  it("keeps Supabase's nonce check and turns manual linking off, and sends nothing else of Google's", () => {
    expect(payload).toMatchObject({ external_google_skip_nonce_check: false, security_manual_linking_enabled: false });
    expect(Object.keys(payload).filter((key) => /google|uri_allow_list|site_url|linking/.test(key)).sort()).toEqual(["external_google_skip_nonce_check", "security_manual_linking_enabled"]);
  });

  it("takes the code settings and the email allowance from supabase/config.toml", () => {
    expect(payload.mailer_otp_exp).toBe(config["auth.email"].otp_expiry);
    expect(payload.mailer_otp_length).toBe(config["auth.email"].otp_length);
    expect(`${payload.smtp_max_frequency}s`).toBe(config["auth.email"].max_frequency);
    expect(payload.rate_limit_email_sent).toBe(config["auth.rate_limit"].email_sent);
  });

  // USE-117, the owner's decision of 9 December 2026 (threat 146).
  // Lowered from USE-117's 150 by the owner on 9 December 2026 (USE-100).
  it("raises the code checks per network address to 60 in 5 minutes, not to the local stack's test value", () => {
    expect(VERIFY_PER_5_MINUTES).toBe(60);
    expect(payload.rate_limit_verify).toBe(60);
    expect(config["auth.rate_limit"].token_verifications).toBe(1000);
  });

  // USE-103, the owner's decision of 16 December 2026 (threat 230).
  it("lowers the code requests per network address to 10 in 5 minutes, not to the local stack's value", () => {
    expect(OTP_PER_5_MINUTES).toBe(10);
    expect(payload.rate_limit_otp).toBe(10);
    expect(config["auth.rate_limit"].sign_in_sign_ups).toBe(30);
  });

  // USE-123, threat 253 and decision 167: sent so that a change made in the
  // dashboard shows. The local value is separate, and held at the same 150
  // for now (src/lib/auth/config.test.ts).
  it("sends the service's own limit on session refreshes, 150", () => {
    expect(TOKEN_REFRESH_PER_5_MINUTES).toBe(150);
    expect(payload.rate_limit_token_refresh).toBe(150);
    expect(config["auth.rate_limit"].token_refresh).toBe(150);
  });

  // USE-103: the CAPTCHA is turned on in the dashboard, after the app sends tokens.
  it("sends nothing of the CAPTCHA", () => {
    expect(Object.keys(payload).filter((key) => /captcha/.test(key))).toEqual([]);
  });

  it("takes every subject from supabase/config.toml and every body from supabase/templates/", () => {
    expect(payload.mailer_subjects_magic_link).toBe("Your Tuckaway sign-in code");
    expect(payload.mailer_subjects_recovery).toBe("Your Tuckaway sign-in code");
    expect(payload.mailer_subjects_mfa_factor_enrolled_notification).toBe(config["auth.email.notification.mfa_factor_enrolled"].subject);
    expect(payload.mailer_templates_reauthentication_content).toBe(
      readFileSync(path.join(root, "supabase", "templates", "reauthentication.html"), "utf8"),
    );
    expect(payload.mailer_templates_email_changed_notification_content).toBe(
      readFileSync(path.join(root, "supabase", "templates", "email_changed.html"), "utf8"),
    );
    const contents = Object.keys(payload).filter((key) => key.endsWith("_content"));
    expect(contents).toHaveLength(10);
  });

  it("turns all four notices on, the authenticator-app ones too, though the local stack keeps those off (decision 79)", () => {
    expect(config["auth.email.notification.mfa_factor_enrolled"].enabled).toBe(false);
    for (const name of ["password_changed", "email_changed", "mfa_factor_enrolled", "mfa_factor_unenrolled"]) {
      expect(payload[`mailer_notifications_${name}_enabled`]).toBe(true);
    }
  });

  it("passes its own checks", () => {
    expect(payloadProblems(payload)).toEqual([]);
  });
});

describe("the checks on a payload", () => {
  const good = buildPayload(root);

  it("refuses a sign-in email without the code", () => {
    const problems = payloadProblems({ ...good, mailer_templates_magic_link_content: "<p>Hello</p>" });
    expect(problems).toEqual(["mailer_templates_magic_link_content does not hold the code's markup exactly once."]);
  });

  it("refuses a reset email without the code", () => {
    expect(payloadProblems({ ...good, mailer_templates_recovery_content: "<p>Hello</p>" })).toHaveLength(1);
  });

  it.each(["<p>{{ .Token }}</p>", "<p>{{ slice .Token 0 1 }}</p>", `<p>${CODE_MARKUP}</p>`])("refuses a code in any other email: %s", (body) => {
    const problems = payloadProblems({ ...good, mailer_templates_invite_content: body });
    expect(problems).toEqual([expect.stringContaining("mailer_templates_invite_content carries a code")]);
  });

  it.each([
    '<a href="x">x</a>',
    '<a HREF="x">x</a>',
    "HTTPS://example.com/",
    "{{ .ConfirmationURL }}",
    "{{ .TokenHash }}",
    "{{ .SiteURL }}",
    "https://example.com/",
  ])("refuses a link in any email, in any case: %s", (body) => {
    const problems = payloadProblems({ ...good, mailer_templates_magic_link_content: `<p>${CODE_MARKUP}</p>${body}` });
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((problem) => problem.startsWith("mailer_templates_magic_link_content"))).toBe(true);
  });

  // Since USE-171 the link is also a tag outside the allowed set.
  it('refuses a link in a notice, in any case: <a HREF="x">', () => {
    const problems = payloadProblems({ ...good, mailer_templates_invite_content: '<p><a HREF="x">x</a></p>' });
    expect(problems).toEqual([
      'mailer_templates_invite_content contains "href": no email may carry a link.',
      "mailer_templates_invite_content holds a tag outside the allowed set: <p>, <strong> and the code's paragraph, each written as in today's templates.",
    ]);
  });

  // The sign-in service's own names for a link are markers in any case, as
  // "http" is. The action check refuses `{{ .confirmationurl }}` anyway, so
  // these name each one as text, where only the marker check can find it.
  const NAMES_IN_ANY_CASE: [marker: string, written: string][] = [
    ["ConfirmationURL", "confirmationurl"],
    ["ConfirmationURL", "CONFIRMATIONURL"],
    ["TokenHash", "tokenhash"],
    ["TokenHash", "TOKENHASH"],
    ["RedirectTo", "redirectto"],
    ["RedirectTo", "REDIRECTTO"],
    ["SiteURL", "siteurl"],
    ["SiteURL", "SITEURL"],
  ];

  // USE-171: what an email may be made of, so that a template that skipped
  // `pnpm check` can't load anything from another site, hold an address a
  // mail app makes a link, or fail to render, which sends no email at all.
  // Each case fails if its check is taken out. Every message names the
  // template, never its body.
  describe("on the markup (USE-171)", () => {
    const key = "mailer_templates_invite_content";
    const inNotice = (html: string) => payloadProblems({ ...good, [key]: html });
    const tag = `${key} holds a tag outside the allowed set: <p>, <strong> and the code's paragraph, each written as in today's templates.`;
    const attribute = `${key} holds an attribute outside the allowed set: the code paragraph's style, exactly as designed, is the only one.`;
    const open = `${key} leaves a tag or an attribute's quote open, so the sign-in service could not render it and would send no email.`;
    const reference = `${key} holds a character reference other than the code's &zwnj;, which could spell out what the other checks look for.`;
    const address = `${key} holds text that looks like a web address or domain name, which a mail app may make a link.`;
    const contains = (marker: string) => `${key} contains "${marker}": no email may carry a link.`;
    const shows = (marker: string) => `${key} holds "${marker}" in the text a mail app shows: no email may carry a link.`;

    it("allows exactly the tags today's templates use", () => {
      const contents = Object.entries(good).filter(([name]) => name.endsWith("_content"));
      expect(contents).toHaveLength(10);
      const used = new Set(contents.flatMap(([, html]) => String(html).match(/<[^>]*>/g) ?? []));
      expect([...used].sort()).toEqual([...ALLOWED_TAGS].sort());
    });

    it.each([
      ["an image from another site", '<p>Hello</p>\n<img src="//tracker.example/p.png">\n'],
      ["a form that sends to another site", '<form action="//forms.example/collect">\n<p>Hello</p>\n</form>\n'],
      ["a link with no marker in it", "<p><a>Hello</a></p>\n"],
      ["a tag in capitals", "<P>Hello</P>\n"],
      ["a comment", "<p>Hello<!-- x --></p>\n"],
      ["a lone angle bracket", "<p>1 < 2</p>\n"],
    ])("refuses %s", (_, html) => {
      expect(inNotice(html)).toEqual([tag]);
    });

    it.each([
      ["an image as a paragraph's background", '<p background="//tracker.example/p.png">Hello</p>\n'],
      ["a style that loads an image", '<p style="background: url(//tracker.example/p.png)">Hello</p>\n'],
      ["the code's style on bold", `<p><strong style="${CODE_STYLE}">Hello</strong></p>\n`],
      ["a title", '<p title="Hello">Hello</p>\n'],
    ])("refuses %s", (_, html) => {
      expect(inNotice(html)).toEqual([attribute]);
    });

    it.each([
      ["an attribute's quote", '<p>Hello</p>\n<p title="'],
      ["a tag", "<p>Hello</p>\n<p"],
      ["a quote that runs to the end", '<p title="Hello>Hello</p>\n'],
    ])("refuses %s left open", (_, html) => {
      expect(inNotice(html)).toEqual([open]);
    });

    it.each([
      ["a dot by its number", "evil&#46;example"],
      ["a dot by its name", "evil&period;example"],
      ["a letter by its number in hex", "&#x68;ttps"],
      ["an ampersand by its name", "Q&amp;A"],
      ["the separator in capitals", "&ZWNJ;"],
    ])("refuses %s", (_, text) => {
      expect(inNotice(`<p>${text}</p>\n`)).toEqual([reference]);
    });

    it.each([
      ["a domain name", "evil.example.com"],
      ["a host in capitals", "WWW.example.org"],
      ["an email address", "Write to help@evil.example"],
      ["a name that ends in a digit", "tracker9.example"],
      ["a name that ends in an accent no letter takes in", "q\u0301.example"],
      ["a name split by the code's separator", "evil&zwnj;.example"],
      ["a name split by an invisible space", "evil\u200b.example"],
      ["a name split by bold", "evil<strong>.</strong>example"],
      ["a name with a full-width dot", "evil\uff0eexample"],
      ["a name with the ideographic full stop as its dot", "evil\u3002example"],
      ["a name with the half-width ideographic full stop as its dot", "evil\uff61example"],
      ["a name with a variation selector after the dot", "evil.\ufe0fexample"],
      ["a name with the combining grapheme joiner after the dot", "evil.\u034fexample"],
      ["a name whose last part is invisible letters", "evil.\u3164\u3164 now"],
      ["an address of numbers", "Write to 203.0.113.7/help for help."],
      ["an address of numbers in full-width digits", "\uff12\uff10\uff13.0.113.7"],
      ["an address of numbers with ideographic full stops", "203\u30020\uff61113\u30027"],
    ])("refuses %s as text", (_, text) => {
      expect(inNotice(`<p>${text}</p>\n`)).toEqual([address]);
    });

    // QA (PR #187): an address behind a scheme that markup splits. The
    // template never holds "http", but the text a mail app shows does.
    it.each([
      ["a scheme split by the code's separator", "Go to ht&zwnj;tps://203.0.113.7/login to finish.", [shows("http"), contains("://"), address]],
      ["a scheme split by bold", "Go to ht<strong></strong>tps://203.0.113.7/login to finish.", [shows("http"), contains("://"), address]],
      ["a one-label host behind a split scheme", "Go to ht<strong></strong>tps://intranet/login now", [shows("http"), contains("://")]],
      ["another scheme", "Fetch ftp://intranet/files now", [contains("://")]],
      ["a scheme in full-width letters", "\uff48\uff54\uff54\uff50\uff53\uff1a\uff0f\uff0fintranet now", [shows("http"), shows("://")]],
    ])("refuses %s", (_, text, expected) => {
      expect(inNotice(`<p>${text}</p>\n`)).toEqual(expected);
    });

    it.each(NAMES_IN_ANY_CASE)("refuses %s written %s, as text", (marker, written) => {
      expect(inNotice(`<p>Open ${written} now.</p>\n`)).toEqual([contains(marker)]);
    });

    it.each([
      ["a sentence's end", "It was sent. A new code replaces it."],
      ["a number", "Wait 1.5 minutes."],
      ["a version", "Version 2.0 is out."],
      ["a version in three numbers", "Version 2.0.1 is out."],
      ["two paragraphs side by side", "Done.</p><p>Next"],
      ["bold after a sentence", "Done.<strong> Next</strong>"],
      ["an ampersand that starts no reference, and the code's separator", "Questions & answers&zwnj;"],
    ])("accepts %s", (_, text) => {
      expect(inNotice(`<p>${text}</p>\n`)).toEqual([]);
    });

    it.each([
      '<p>Hello</p>\n<img src="//do-not-print-me.example/p.png">\n',
      '<p background="do-not-print-me">Hello</p>\n',
      '<p title="do-not-print-me',
      "<p>&do-not-print-me;</p>\n",
      "<p>do-not-print-me.example</p>\n",
      "<p>ht&zwnj;tps://do-not-print-me</p>\n",
    ])("never quotes the template in what it reports: %s", (html) => {
      const problems = inNotice(html);
      expect(problems).not.toEqual([]);
      expect(problems.join("\n")).not.toContain("do-not-print-me");
    });
  });

  // USE-170, threat 243: the code emails hold the code's markup exactly, once,
  // and no other template action, so the code cannot be dropped, cut short or
  // reordered, and no action can print a link the other checks can't see.
  describe("on the code's markup", () => {
    const slices = Array.from({ length: CODE_LENGTH }, (_, digit) => `{{ slice .Token ${digit} ${digit + 1} }}`);
    const once = "mailer_templates_recovery_content does not hold the code's markup exactly once.";
    const besides = "mailer_templates_recovery_content holds a template action besides the code's markup.";
    const withCode = (code: string) => String(good.mailer_templates_recovery_content).replace(CODE_MARKUP, code);

    it("is ten one-digit slices of the code, joined by the zero-width non-joiner's entity, in order", () => {
      expect(CODE_LENGTH).toBe(10);
      expect(CODE_MARKUP).toBe(slices.join("&zwnj;"));
      expect(CODE_MARKUP).not.toMatch(/\p{Cf}/u);
    });

    it("is in both code emails exactly once", () => {
      for (const key of ["mailer_templates_magic_link_content", "mailer_templates_recovery_content"]) {
        expect(String(good[key]).split(CODE_MARKUP), key).toHaveLength(2);
      }
    });

    it.each([
      ["the whole code in one action", "{{ .Token }}", [once]],
      ["one slice missing", slices.slice(1).join("&zwnj;"), [once]],
      ["two slices out of order", [slices[1], slices[0], ...slices.slice(2)].join("&zwnj;"), [once]],
      ["nine digits in one slice", "{{ slice .Token 0 9 }}", [once]],
      ["the code twice", `${CODE_MARKUP}</p><p>${CODE_MARKUP}`, [once]],
      ["a plain space between digits", slices.join(" "), [once]],
      ["the whole code beside the markup", `${CODE_MARKUP}{{ .Token }}`, [besides]],
      ["another action beside the markup", `${CODE_MARKUP}{{ printf "%s" "x" }}`, [besides]],
      ["an action that builds a link marker", `${CODE_MARKUP}{{ printf "h%s" "ref" }}`, [besides]],
    ])("refuses %s", (_, code, problems) => {
      expect(payloadProblems({ ...good, mailer_templates_recovery_content: withCode(code) })).toEqual(problems);
    });

    it("refuses any template action in a notice", () => {
      const problems = payloadProblems({ ...good, mailer_templates_password_changed_notification_content: '<p>{{ printf "%s" "x" }}</p>' });
      expect(problems).toEqual(["mailer_templates_password_changed_notification_content holds a template action, and only the code emails may, for the code alone."]);
    });
  });

  it("refuses an empty body", () => {
    expect(payloadProblems({ ...good, mailer_templates_confirmation_content: " " })).toEqual(["mailer_templates_confirmation_content is empty."]);
  });

  it.each([6, 8, 11, Number.NaN])("refuses a code length of %s", (length) => {
    expect(payloadProblems({ ...good, mailer_otp_length: length })).toEqual([
      "mailer_otp_length must be 10, the length the sign-in screen asks for (threat 147).",
    ]);
  });

  it("accepts a code lifetime of 600 seconds", () => {
    expect(payloadProblems({ ...good, mailer_otp_exp: 600 })).toEqual([]);
  });

  // 3600 was the lifetime of decision 74, which USE-119 replaced. 300 and
  // 900 were within USE-119's bounds, until USE-106's sweep of unclaimed
  // sign-ups and its code step's words counted on exactly 10 minutes.
  it.each([0, 299, 300, 599, 601, 900, 901, 3600, 600.5, "600", Number.NaN])("refuses a code lifetime of %s seconds", (lifetime) => {
    expect(payloadProblems({ ...good, mailer_otp_exp: lifetime })).toContain(
      "mailer_otp_exp must be 600 seconds, the lifetime the sign-up sweep and the code step count on (threat 35).",
    );
  });

  it.each([60, 300, 600])("accepts an interval of %i seconds for a code that lives 600", (interval) => {
    expect(payloadProblems({ ...good, smtp_max_frequency: interval })).toEqual([]);
  });

  // Under a minute, a stranger could replace a code faster; over the code's
  // lifetime, a person would wait for a code after theirs had expired.
  it.each([0, 1, 59, 601, 3600, Number.NaN])("refuses an interval of %s seconds for a code that lives 600", (interval) => {
    expect(payloadProblems({ ...good, smtp_max_frequency: interval })).toEqual([
      "smtp_max_frequency must be at least 60 seconds and no more than mailer_otp_exp (threat 36).",
    ]);
  });

  it.each([1, 20, 100])("accepts %i emails an hour", (hourly) => {
    expect(payloadProblems({ ...good, rate_limit_email_sent: hourly })).toEqual([]);
  });

  it.each([0, -1, 101, 2.5, Number.NaN])("refuses %s emails an hour", (hourly) => {
    expect(payloadProblems({ ...good, rate_limit_email_sent: hourly })).toEqual(["rate_limit_email_sent must be 1 to 100 (threat 149)."]);
  });

  it.each([1, 10, 30])("accepts %i code requests per network address in 5 minutes", (otp) => {
    expect(payloadProblems({ ...good, rate_limit_otp: otp })).toEqual([]);
  });

  it.each([0, -1, 31, 2.5, "10", Number.NaN, undefined])("refuses %s code requests per network address in 5 minutes, sending nothing", (otp) => {
    expect(payloadProblems({ ...good, rate_limit_otp: otp })).toEqual([
      "rate_limit_otp must be 1 to 30 code requests per network address in 5 minutes (threat 230).",
    ]);
  });

  // USE-123, threat 253: any value but 150 is refused, higher as well as lower.
  it("accepts 150 session refreshes per network address in 5 minutes", () => {
    expect(payloadProblems({ ...good, rate_limit_token_refresh: 150 })).toEqual([]);
  });

  it.each([151, 300, 1800, 0, -1, 149, 2.5, 150.5, "150", Number.NaN, null, undefined])("refuses %o session refreshes per network address in 5 minutes, sending nothing", (refresh) => {
    expect(payloadProblems({ ...good, rate_limit_token_refresh: refresh })).toEqual([
      "rate_limit_token_refresh must be exactly 150 session refreshes per network address in 5 minutes, because other limits are worked out with that number (threats 253, 294 and 295).",
    ]);
  });

  it("never quotes a body in what it reports", () => {
    const secretish = "<p>do-not-print-me</p>";
    const problems = payloadProblems({ ...good, mailer_templates_magic_link_content: secretish });
    expect(problems.join("\n")).not.toContain("do-not-print-me");
  });

  // USE-223: the sign-in service runs a subject as a template too, and inbox
  // lists and lock screens show it, so no subject may hold a template action,
  // a link or an address, however it is written. Each case fails if its check
  // is taken out. Every message names the subject's setting, never its text.
  describe("on the subjects (USE-223)", () => {
    const subjects = Object.keys(good).filter((name) => name.startsWith("mailer_subjects_"));
    const key = "mailer_subjects_invite";
    const inSubject = (subject: string) => payloadProblems({ ...good, [key]: subject });
    const action = `${key} holds "{{", the start of a template action, and no subject may: it could put the code or a sign-in link where inbox lists and lock screens show it.`;
    const encoded = `${key} holds "=?", the start of an encoded word, which a mail app decodes, so it could spell out what the other checks look for.`;
    const address = `${key} holds text that looks like a web address or domain name, which a mail app may make a link.`;
    const contains = (marker: string) => `${key} contains "${marker}": no email may carry a link.`;
    const shows = (marker: string) => `${key} holds "${marker}" in the text a mail app shows: no email may carry a link.`;

    it("passes today's ten subjects, the six templates' and the four notices'", () => {
      expect(subjects).toHaveLength(10);
      expect(subjects.filter((name) => name.endsWith("_notification"))).toHaveLength(4);
      for (const name of subjects) expect(subjectProblems(String(good[name])), name).toEqual([]);
    });

    it.each(subjects)("checks %s", (name) => {
      expect(payloadProblems({ ...good, [name]: "Visit evil.example.com" })).toEqual([
        `${name} holds text that looks like a web address or domain name, which a mail app may make a link.`,
      ]);
    });

    // The first two here, and "a link" and "a domain name" below, passed both
    // layers on PR #187 (QA's review, USE-171).
    it.each([
      ["the sign-in link", "Sign in: {{ .ConfirmationURL }}", [action, contains("ConfirmationURL")]],
      ["the code", "Your code is {{ .Token }}", [action]],
      ["the code with the spaces around it trimmed", "Your code is {{- .Token -}}", [action]],
      ["a comment", "Hello{{/* x */}}", [action]],
      ["an action left open", "Your code {{", [action]],
    ])("refuses a template action: %s", (_, subject, expected) => {
      expect(inSubject(subject)).toEqual(expected);
    });

    // Every way the template checks find a link marker, a subject's too.
    it.each([
      ["a link", "Go to https://evil.example/login", [contains("http"), contains("://"), address]],
      ["a link in capitals", "Go to HTTPS://EVIL.EXAMPLE/LOGIN", [contains("http"), contains("://"), address]],
      ["another scheme", "Fetch ftp://intranet now", [contains("://")]],
      ["a scheme split by an invisible space", "Go to ht\u200btps://intranet now", [shows("http"), contains("://")]],
      ["a scheme in capitals split by an invisible space", "Go to HT\u200bTPS://intranet now", [shows("http"), contains("://")]],
      ["a scheme and its slashes split by invisible characters", "Go to ht\u200btps:\u2060//intranet now", [shows("http"), shows("://")]],
      ["a scheme in full-width letters", "\uff48\uff54\uff54\uff50\uff53\uff1a\uff0f\uff0fintranet now", [shows("http"), shows("://")]],
      ["a scheme split by bold, as the template checks read it", "Go to ht<strong></strong>tps://intranet now", [shows("http"), contains("://")]],
      ["a scheme split by the code's separator, as the template checks read it", "Go to ht&zwnj;tps://intranet now", [shows("http"), contains("://")]],
    ])("refuses %s", (_, subject, expected) => {
      expect(inSubject(subject)).toEqual(expected);
    });

    it.each(NAMES_IN_ANY_CASE)("refuses %s written %s", (marker, written) => {
      expect(inSubject(`Open ${written} now`)).toEqual([contains(marker)]);
    });

    it.each([
      ["a domain name", "Visit evil.example.com"],
      ["a host in capitals", "Visit WWW.EXAMPLE.ORG"],
      ["an email address", "Write to help@evil.example"],
      ["a name that ends in a digit", "Visit tracker9.example"],
      ["a name split by an invisible space", "Visit evil\u200b.example"],
      ["a name with a full-width dot", "Visit evil\uff0eexample"],
      ["a name with the ideographic full stop as its dot", "Visit evil\u3002example"],
      ["a name with the half-width ideographic full stop as its dot", "Visit evil\uff61example"],
      ["an address of numbers", "Visit 203.0.113.7 now"],
      ["an address of numbers in full-width digits", "Visit \uff12\uff10\uff13.0.113.7 now"],
      ["an address of numbers with ideographic full stops", "Visit 203\u30020\uff61113\u30027 now"],
      // A mail app shows a subject's angle brackets and what is between them;
      // the template checks' reading takes them out as a tag.
      ["a name between angle brackets", "Visit <evil.example> now"],
      ["a name split by bold, as the template checks read it", "Visit evil<strong>.</strong>example"],
      ["a name split by the code's separator, as the template checks read it", "Visit evil&zwnj;.example"],
    ])("refuses %s as text", (_, subject) => {
      expect(inSubject(subject)).toEqual([address]);
    });

    // A mail app decodes an encoded word (RFC 2047) in a subject, in any
    // charset and any case: the first three would show as "Visit
    // https://evil.example now", the last as "Visit evil.example now". A check
    // narrowed to lower-case "=?utf-8?" would let the last two through, and
    // one narrowed to UTF-8 in any case, the last.
    it.each([
      ["an encoded word", "Visit =?utf-8?q?=68ttps=3A=2F=2Fevil=2Eexample?= now"],
      ["an encoded word in base64", `Visit =?utf-8?b?${Buffer.from("https://evil.example").toString("base64")}?= now`],
      ["an encoded word in capitals", "Visit =?UTF-8?Q?=68ttps=3A=2F=2Fevil=2Eexample?= now"],
      ["an encoded word in another charset", "Visit =?iso-8859-1?q?evil=2Eexample?= now"],
    ])("refuses %s", (_, subject) => {
      expect(inSubject(subject)).toEqual([encoded]);
    });

    it.each([
      ["a sentence's end", "Sent. Check your inbox"],
      ["a number", "Wait 1.5 minutes"],
      ["a version", "Version 2.0.1 is out"],
      ["a colon", "Tuckaway: your account"],
      ["an ampersand", "Questions & answers"],
      ["a brace", "Your {code}"],
      ["an equals sign and a question mark", "Is 2 + 2 = 4? Yes"],
    ])("accepts %s", (_, subject) => {
      expect(inSubject(subject)).toEqual([]);
    });

    it("refuses an empty subject", () => {
      expect(inSubject(" ")).toEqual([`${key} is empty.`]);
    });

    it.each([
      "Sign in, do-not-print-me: {{ .ConfirmationURL }}",
      "Visit do-not-print-me.example",
      "Visit =?utf-8?q?do-not-print-me?=",
      "Go to ht\u200btps://do-not-print-me",
    ])("never quotes the subject in what it reports: %s", (subject) => {
      const problems = inSubject(subject);
      expect(problems).not.toEqual([]);
      expect(problems.join("\n")).not.toContain("do-not-print-me");
    });
  });
});

describe("the read-back", () => {
  const payload = buildPayload(root);
  const smtpPassword = ["pass", "word", "y".repeat(20)].join("-");
  const held = {
    ...payload,
    // A body can come back with its final newline trimmed.
    mailer_templates_magic_link_content: String(payload.mailer_templates_magic_link_content).trimEnd(),
    smtp_pass: smtpPassword,
    smtp_host: "smtp.example.com",
    disable_signup: true,
    password_min_length: 73,
  };

  it("finds nothing amiss when the project holds what was sent", () => {
    expect(readBack(held, payload).mismatches).toEqual([]);
  });

  it("names a setting that did not come back as sent", () => {
    const { lines, mismatches } = readBack({ ...held, mailer_otp_length: 6, mailer_templates_recovery_content: "<p>other</p>" }, payload);
    expect(mismatches).toEqual(["mailer_otp_length", "mailer_templates_recovery_content"]);
    expect(lines).toContain("  mailer_otp_length: 6  DIFFERS, sent 10");
    expect(lines).toContain("  mailer_templates_recovery_content: DIFFERS from the repository");
  });

  // A project still on the settings of decision 74, as the hosted one was
  // before the owner ran the script for USE-119.
  it("names each code setting and the email allowance when the project still holds the old ones", () => {
    const old = { ...held, smtp_max_frequency: 3600, mailer_otp_exp: 3600, rate_limit_email_sent: 30 };
    const { lines, mismatches } = readBack(old, payload);
    expect(mismatches).toEqual(["smtp_max_frequency", "mailer_otp_exp", "rate_limit_email_sent"]);
    expect(lines).toContain("  smtp_max_frequency: 3600  DIFFERS, sent 60");
    expect(lines).toContain("  mailer_otp_exp: 3600  DIFFERS, sent 600");
    expect(lines).toContain("  rate_limit_email_sent: 30  DIFFERS, sent 20");
    // Compared with what was sent, so shown once, not again among the values shown as they are.
    expect(lines.filter((line) => line.startsWith("  rate_limit_email_sent"))).toHaveLength(1);
  });

  it("shows the code-check limit, and fails when the project still holds the service's default", () => {
    expect(readBack(held, payload).lines).toContain("  rate_limit_verify: 60");
    const { lines, mismatches } = readBack({ ...held, rate_limit_verify: 30 }, payload);
    expect(mismatches).toEqual(["rate_limit_verify"]);
    expect(lines).toContain("  rate_limit_verify: 30  DIFFERS, sent 60");
    // A project that took USE-117's 150 before the owner lowered it.
    const before = readBack({ ...held, rate_limit_verify: 150 }, payload);
    expect(before.mismatches).toEqual(["rate_limit_verify"]);
    expect(before.lines).toContain("  rate_limit_verify: 150  DIFFERS, sent 60");
  });

  it("marks a dashboard setting the README asks for differently, without failing", () => {
    const { lines, mismatches } = readBack({ ...held, disable_signup: false }, payload);
    expect(mismatches).toEqual([]);
    expect(lines).toContain("  disable_signup: false  <- the README asks for true");
  });

  it("reports a dashboard setting missing from the reply as unknown, not as one to change", () => {
    const { lines, mismatches } = readBack(held, payload);
    expect(mismatches).toEqual([]);
    expect(lines).toContain("  external_phone_enabled: unknown");
    expect(lines.filter((line) => line.startsWith("  external_phone_enabled"))).toHaveLength(1);
  });

  it("reports a dashboard setting the reply holds as null as unknown too", () => {
    const { lines, mismatches } = readBack({ ...held, external_phone_enabled: null, mfa_phone_enroll_enabled: null }, payload);
    expect(mismatches).toEqual([]);
    expect(lines).toContain("  external_phone_enabled: unknown");
    expect(lines).toContain("  mfa_phone_enroll_enabled: unknown");
    expect(lines.filter((line) => line.includes("phone_enroll_enabled") || line.startsWith("  external_phone_enabled"))).toEqual([
      "  external_phone_enabled: unknown",
      "  mfa_phone_enroll_enabled: unknown",
    ]);
  });

  it("never prints the SMTP password or a template body", () => {
    const printed = readBack(held, payload).lines.join("\n");
    expect(printed).not.toContain(smtpPassword);
    expect(printed).not.toContain("{{ .Token }}");
    expect(printed).not.toContain("slice .Token");
    expect(printed).not.toContain("<p");
    expect(printed).toContain("  smtp_host: \"smtp.example.com\"");
  });

  it("shows the code-request limit, and fails when the project still holds the service's default", () => {
    expect(readBack(held, payload).lines).toContain("  rate_limit_otp: 10");
    const { lines, mismatches } = readBack({ ...held, rate_limit_otp: 30 }, payload);
    expect(mismatches).toEqual(["rate_limit_otp"]);
    expect(lines).toContain("  rate_limit_otp: 30  DIFFERS, sent 10");
  });

  // USE-123, threat 253 and decision 167. Any value but the one sent fails,
  // a higher one too, so that the dashboard and the repository agree.
  describe("for the limit on session refreshes", () => {
    const refreshLines = (project: Record<string, unknown>) => readBack(project, payload).lines.filter((line) => line.startsWith("  rate_limit_token_refresh:"));

    it("shows 150 when the project holds it", () => {
      expect(readBack(held, payload).mismatches).toEqual([]);
      expect(refreshLines(held)).toEqual(["  rate_limit_token_refresh: 150"]);
    });

    it("fails when the project holds a lower limit", () => {
      const lower = { ...held, rate_limit_token_refresh: 30 };
      expect(readBack(lower, payload).mismatches).toEqual(["rate_limit_token_refresh"]);
      expect(refreshLines(lower)).toEqual(["  rate_limit_token_refresh: 30  DIFFERS, sent 150"]);
    });

    it("fails when the project holds a higher limit", () => {
      const higher = { ...held, rate_limit_token_refresh: 1800 };
      expect(readBack(higher, payload).mismatches).toEqual(["rate_limit_token_refresh"]);
      expect(refreshLines(higher)).toEqual(["  rate_limit_token_refresh: 1800  DIFFERS, sent 150"]);
    });

    it("fails when the reply leaves it out", () => {
      const missing = Object.fromEntries(Object.entries(held).filter(([key]) => key !== "rate_limit_token_refresh"));
      expect(readBack(missing, payload).mismatches).toEqual(["rate_limit_token_refresh"]);
      expect(refreshLines(missing)).toEqual(["  rate_limit_token_refresh: not in the reply  DIFFERS, sent 150"]);
    });
  });

  // USE-103: the CAPTCHA, read back only.
  describe("for the CAPTCHA", () => {
    const captchaSecret = ["0x4AAAAAAA", "captcha", "w".repeat(24)].join("_");

    it("shows it off with a reminder, without failing", () => {
      const { lines, mismatches } = readBack({ ...held, security_captcha_enabled: false, security_captcha_provider: "hcaptcha", security_captcha_secret: "" }, payload);
      expect(mismatches).toEqual([]);
      expect(lines).toContain("  security_captcha_enabled: false  <- turn on before sign-ups open (USE-113)");
      expect(lines).toContain('  security_captcha_provider: "hcaptcha"');
      expect(lines).toContain("  security_captcha_secret: not set");
    });

    it("shows it on with Turnstile and the secret only as set", () => {
      const { lines, mismatches } = readBack({ ...held, security_captcha_enabled: true, security_captcha_provider: "turnstile", security_captcha_secret: captchaSecret }, payload);
      expect(mismatches).toEqual([]);
      expect(lines).toContain("  security_captcha_enabled: true");
      expect(lines).toContain('  security_captcha_provider: "turnstile"');
      expect(lines).toContain("  security_captcha_secret: set");
      expect(lines.join("\n")).not.toContain(captchaSecret);
    });

    it.each(["hcaptcha", "", undefined, null])("fails when it is on with another provider (%j)", (provider) => {
      const { lines, mismatches } = readBack({ ...held, security_captcha_enabled: true, security_captcha_provider: provider, security_captcha_secret: captchaSecret }, payload);
      expect(mismatches).toEqual(["security_captcha_provider"]);
      expect(lines.find((line) => line.startsWith("  security_captcha_provider"))).toContain('<- the README asks for "turnstile"');
      expect(lines.join("\n")).not.toContain(captchaSecret);
    });

    it("says what it can't see when the reply leaves it out", () => {
      const { lines, mismatches } = readBack(held, payload);
      expect(mismatches).toEqual([]);
      expect(lines).toContain("  security_captcha_enabled: not in the reply");
      expect(lines).toContain("  security_captcha_secret: not in the reply");
    });
  });

  // USE-409: the hook that keeps a session short, read back only.
  describe("for the Custom Access Token hook", () => {
    const lineOf = (lines: string[], key: string) => lines.filter((line) => line.startsWith(`  ${key}:`));

    it("sends nothing of it: it may be on only once its function is there", () => {
      expect(Object.keys(payload).filter((key) => /hook/.test(key))).toEqual([]);
    });

    it("shows it on with its function, and marks nothing", () => {
      const { lines, mismatches } = readBack({ ...held, hook_custom_access_token_enabled: true, hook_custom_access_token_uri: SESSION_HOOK }, payload);
      expect(mismatches).toEqual([]);
      expect(lineOf(lines, "hook_custom_access_token_enabled")).toEqual(["  hook_custom_access_token_enabled: true"]);
      expect(lineOf(lines, "hook_custom_access_token_uri")).toEqual(['  hook_custom_access_token_uri: "pg-functions://postgres/private/short_session"']);
    });

    // A project where it was never turned on holds null in both.
    it.each([
      [false, SESSION_HOOK],
      [false, null],
      [null, null],
    ])("marks it when it is not on (%j, %j), without failing", (enabled, uri) => {
      const { lines, mismatches } = readBack({ ...held, hook_custom_access_token_enabled: enabled, hook_custom_access_token_uri: uri }, payload);
      expect(mismatches).toEqual([]);
      expect(lineOf(lines, "hook_custom_access_token_enabled")).toEqual([`  hook_custom_access_token_enabled: ${enabled}  <- the README asks for true`]);
      expect(lineOf(lines, "hook_custom_access_token_uri")).toEqual([`  hook_custom_access_token_uri: ${JSON.stringify(uri)}`]);
    });

    it.each([
      "pg-functions://postgres/private/refuse_sms",
      "pg-functions://postgres/public/short_session",
      "pg-functions://postgres/private/short_session_2",
      "https://example.com/hook",
      "",
      null,
      undefined,
    ])("fails when it is on and names %j", (uri) => {
      const { lines, mismatches } = readBack({ ...held, hook_custom_access_token_enabled: true, hook_custom_access_token_uri: uri }, payload);
      expect(mismatches).toEqual(["hook_custom_access_token_uri"]);
      expect(lineOf(lines, "hook_custom_access_token_uri")[0]).toContain('  <- the README asks for "pg-functions://postgres/private/short_session"');
    });

    it("says what it can't see when the reply leaves it out", () => {
      const { lines, mismatches } = readBack(held, payload);
      expect(mismatches).toEqual([]);
      expect(lineOf(lines, "hook_custom_access_token_enabled")).toEqual(["  hook_custom_access_token_enabled: not in the reply"]);
    });
  });

  // USE-119, threat 200: "Continue with Google".
  describe("for Google", () => {
    const googleSecret = ["GOCSPX", "z".repeat(28)].join("-");
    const google = {
      ...held,
      site_url: "https://app.example.com",
      uri_allow_list: "https://app.example.com/sign-in/google/callback",
      external_google_enabled: true,
      external_google_client_id: "1234-abc.apps.googleusercontent.example",
      external_google_secret: googleSecret,
    };

    it("compares the two switches it sends", () => {
      expect(readBack(google, payload).mismatches).toEqual([]);
      const { lines, mismatches } = readBack({ ...google, external_google_skip_nonce_check: true, security_manual_linking_enabled: true }, payload);
      expect(mismatches).toEqual(["external_google_skip_nonce_check", "security_manual_linking_enabled"]);
      expect(lines).toContain("  external_google_skip_nonce_check: true  DIFFERS, sent false");
      expect(lines).toContain("  security_manual_linking_enabled: true  DIFFERS, sent false");
    });

    it("shows whether the provider is on, and only whether the client ID and secret are set, never their values", () => {
      const { lines } = readBack(google, payload);
      expect(lines).toContain("  external_google_enabled: true");
      expect(lines).toContain("  external_google_client_id: set");
      expect(lines).toContain("  external_google_secret: set");
      const printed = lines.join("\n");
      expect(printed).not.toContain(googleSecret);
      expect(printed).not.toContain("googleusercontent");
      const off = readBack({ ...held, external_google_enabled: false, external_google_client_id: "", external_google_secret: null }, payload).lines;
      expect(off).toContain("  external_google_client_id: not set");
      expect(off).toContain("  external_google_secret: not set");
      expect(readBack(held, payload).lines).toContain("  external_google_secret: not in the reply");
    });

    it("accepts exactly the callback on the Site URL's address as the redirect URL", () => {
      expect(readBack(google, payload).lines).toContain('  uri_allow_list: "https://app.example.com/sign-in/google/callback"');
    });

    it.each([
      "",
      "https://app.example.com",
      "https://app.example.com/**",
      "https://*.example.com/sign-in/google/callback",
      "https://app.example.com/sign-in/google/callback,https://evil.example/sign-in/google/callback",
      "http://app.example.com/sign-in/google/callback",
    ])("marks the redirect URL %j and fails on it", (list) => {
      const { lines, mismatches } = readBack({ ...google, uri_allow_list: list }, payload);
      expect(mismatches).toEqual(["uri_allow_list"]);
      const line = lines.find((each) => each.startsWith("  uri_allow_list:")) ?? "";
      expect(line).toContain('<- the README asks for "https://app.example.com/sign-in/google/callback"');
      if (list.includes("*")) expect(line).toContain("<- never a wildcard (threat 38)");
    });

    it("asks for no redirect URL before the Site URL is the app's https address", () => {
      expect(expectedRedirect("http://localhost:3000")).toBeNull();
      expect(expectedRedirect("")).toBeNull();
      expect(expectedRedirect(undefined)).toBeNull();
      expect(expectedRedirect("https://user:x@app.example.com")).toBeNull();
      expect(expectedRedirect("https://app.example.com/")).toBe("https://app.example.com/sign-in/google/callback");
      const before = readBack({ ...held, site_url: "http://localhost:3000", uri_allow_list: "" }, payload);
      expect(before.lines.find((each) => each.startsWith("  uri_allow_list:"))).toBe('  uri_allow_list: ""');
      expect(before.mismatches).toEqual([]);
    });

    it("fails on a wildcard even before the Site URL is the app's address", () => {
      const { lines, mismatches } = readBack({ ...held, site_url: "http://localhost:3000", uri_allow_list: "https://*.example.com/**" }, payload);
      expect(mismatches).toEqual(["uri_allow_list"]);
      expect(lines).toContain('  uri_allow_list: "https://*.example.com/**"  <- never a wildcard (threat 38)');
    });
  });
});

describe("the token", () => {
  const noClipboard = () => {
    throw new Error("the clipboard is not read when the token was piped in");
  };

  it("is read from standard input, without spaces or newlines", () => {
    expect(readToken({ stdin: ` ${sampleToken}\n`, platform: "linux", paste: noClipboard })).toEqual({ token: sampleToken, source: "stdin" });
  });

  it("is read from the clipboard on macOS when standard input is empty or a terminal", () => {
    for (const stdin of ["", null]) {
      expect(readToken({ stdin, platform: "darwin", paste: () => `${sampleToken}\n` })).toEqual({ token: sampleToken, source: "clipboard" });
    }
  });

  it("is refused when there is none, and the message holds no value", () => {
    expect(readToken({ stdin: "", platform: "linux", paste: noClipboard }).error).toMatch(/standard input/);
    const short = readToken({ stdin: null, platform: "darwin", paste: () => "abc" });
    expect(short).toMatchObject({ source: "clipboard" });
    expect(short.error).not.toContain("abc");
  });

  it("is refused, unquoted, when it is not a personal access token, wherever it came from", () => {
    const fromClipboard = readToken({ stdin: null, platform: "darwin", paste: () => otherKey });
    expect(fromClipboard).toEqual({ error: expect.stringContaining("clipboard"), source: "clipboard" });
    expect(fromClipboard.error).toContain("sbp_");
    expect(fromClipboard.error).not.toContain(otherKey);
    const fromStdin = readToken({ stdin: otherKey, platform: "linux", paste: noClipboard });
    expect(fromStdin).toEqual({ error: expect.stringContaining("standard input"), source: "stdin" });
    expect(fromStdin.error).not.toContain(otherKey);
    // The prefix must start the token, not just appear in it.
    expect(readToken({ stdin: `x${sampleToken}`, platform: "linux", paste: noClipboard }).error).toBeDefined();
  });

  it("is refused when it holds a character that could break the header", () => {
    expect(readToken({ stdin: `${sampleToken}é`, platform: "linux", paste: noClipboard }).error).toBeDefined();
  });
});

describe("the project ref and error replies", () => {
  it("takes only the 20 letters of a ref", () => {
    expect(parseRef("abcdefghijklmnopqrst")).toBe("abcdefghijklmnopqrst");
    for (const bad of [undefined, "", "abc", "ABCDEFGHIJKLMNOPQRST", "abcdefghijklmnopqrs/", "https://abcdefghijklmnopqrst.supabase.co"]) {
      expect(parseRef(bad)).toBeNull();
    }
  });

  it("shows only the message fields of a JSON error reply", () => {
    expect(apiError(JSON.stringify({ message: "Feature not available", code: "entitlement_required", other: "x" }))).toBe(
      "message: Feature not available, code: entitlement_required",
    );
  });

  it("shows the start of any other reply", () => {
    expect(apiError("Bad gateway")).toBe("Bad gateway");
    expect(apiError("z".repeat(1000))).toHaveLength(300);
  });
});

describe("the script", () => {
  const ref = "abcdefghijklmnopqrst";
  const url = `https://api.supabase.com/v1/projects/${ref}/config/auth`;
  const payload = buildPayload(root);
  // Each reply carries the SMTP password, as the real ones do, and a different
  // one, so a test can tell which reply was printed.
  const patchSecret = ["patch", "reply", "p".repeat(20)].join("-");
  const getSecret = ["get", "reply", "g".repeat(20)].join("-");
  const patchReply = { ...payload, smtp_pass: patchSecret };
  // Holds the session-refresh limit a hosted project has by default (USE-123).
  const getReply = { ...payload, rate_limit_token_refresh: 150, smtp_pass: getSecret, smtp_host: "smtp.example.com", disable_signup: true };

  // Every console method that prints what it is given. console.debug and
  // console.dir are their own functions, not console.log, so each is spied.
  const PRINTING = ["log", "error", "info", "warn", "debug", "trace", "dir", "dirxml", "table"] as const;

  let bin: string;
  let clipboard: string;
  let printed: string[];
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeAll(() => {
    bin = mkdtempSync(path.join(tmpdir(), "hosted-auth-"));
    clipboard = path.join(bin, "clipboard");
    // Stand-ins for macOS's clipboard commands, on any system, that keep the
    // clipboard in a file.
    writeFileSync(path.join(bin, "pbpaste"), '#!/bin/sh\ncat "$FAKE_CLIPBOARD"\n');
    writeFileSync(path.join(bin, "pbcopy"), '#!/bin/sh\ncat > "$FAKE_CLIPBOARD"\n');
    chmodSync(path.join(bin, "pbpaste"), 0o755);
    chmodSync(path.join(bin, "pbcopy"), 0o755);
  });

  afterAll(() => {
    rmSync(bin, { recursive: true, force: true });
  });

  beforeEach(() => {
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
    vi.stubEnv("FAKE_CLIPBOARD", clipboard);
    writeFileSync(clipboard, "");
    printed = [];
    // Every argument in full, at any depth, so an object holding the SMTP
    // password shows it however deep it sits or however it is printed.
    const capture = (...args: unknown[]) => {
      printed.push(
        args
          .map((arg) => (typeof arg === "string" ? arg : inspect(arg, { depth: null, maxStringLength: null, maxArrayLength: null })))
          .join(" "),
      );
    };
    for (const method of PRINTING) vi.spyOn(console, method).mockImplementation(capture);
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      printed.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      printed.push(String(chunk));
      return true;
    });
    fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? Response.json(patchReply) : Response.json(getReply),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const fromClipboard = { stdin: async () => null, platform: "darwin" as const };
  const fromStdin = (text: string) => ({ stdin: async () => text, platform: "linux" as const });
  const output = () => printed.join("\n");

  // Runs the script under fake timers, moving the clock to each wait as soon as
  // the script has set it, and returns its exit code and the time it waited.
  async function runWaiting(argv: string[], deps: Parameters<typeof main>[1]) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const start = Date.now();
    let done = false;
    const run = main(argv, deps).finally(() => {
      done = true;
    });
    while (!done) {
      // Real I/O, such as the fake clipboard and the stubbed replies, settles first.
      await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersToNextTimerAsync();
    }
    return { code: await run, waited: (Date.now() - start) / 1000 };
  }

  function expectNothingSecretPrinted() {
    const text = output();
    expect(text).not.toContain(sampleToken);
    expect(text).not.toContain(otherKey);
    expect(text).not.toContain(patchSecret);
    expect(text).not.toContain(getSecret);
    expect(text).not.toContain("{{ .Token }}");
    expect(text).not.toContain("slice .Token");
  }

  it.each(PRINTING)("catches a reply printed with console.%s", (method) => {
    // The capture itself, so a script that prints a reply this way fails the tests below.
    (console[method] as (...args: unknown[]) => void)(patchReply);
    expect(output()).toContain(patchSecret);
  });

  it("sends one PATCH and one GET with the token from the clipboard, clearing the clipboard first", async () => {
    writeFileSync(clipboard, `${sampleToken}\n`);
    const onClipboard: string[] = [];
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      onClipboard.push(readFileSync(clipboard, "utf8"));
      return init?.method === "PATCH" ? Response.json(patchReply) : Response.json(getReply);
    });
    expect(await main([ref], fromClipboard)).toBe(0);
    // Already empty when the PATCH went out (QA on PR #118).
    expect(onClipboard).toEqual(["", ""]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [[patchUrl, patchInit], [getUrl, getInit]] = fetchMock.mock.calls as [string, RequestInit][];
    expect(patchUrl).toBe(url);
    expect(patchInit.method).toBe("PATCH");
    expect(patchInit.headers).toMatchObject({ authorization: `Bearer ${sampleToken}`, "content-type": "application/json" });
    expect(JSON.parse(String(patchInit.body))).toEqual(payload);
    // USE-117's code-check limit, USE-119's code settings and USE-123's
    // session-refresh limit, in the one PATCH.
    expect(JSON.parse(String(patchInit.body))).toMatchObject({
      rate_limit_verify: 60,
      smtp_max_frequency: 60,
      mailer_otp_exp: 600,
      mailer_otp_length: 10,
      rate_limit_email_sent: 20,
      rate_limit_token_refresh: 150,
    });
    expect(getUrl).toBe(url);
    expect(getInit.method).toBeUndefined();
    expect(getInit.headers).toMatchObject({ authorization: `Bearer ${sampleToken}` });

    expect(readFileSync(clipboard, "utf8")).toBe("");
    expect(printed).toContain("PATCH status: 200");
    expect(printed).toContain("Every setting the script sent reads back as sent.");
    expect(printed).toContain("Clipboard cleared.");
    expect(printed).toContain("  rate_limit_token_refresh: 150");
    expect(printed).toContain("  disable_signup: true");
    expect(printed).toContain("  external_phone_enabled: unknown");
    expectNothingSecretPrinted();
  });

  it("takes the token from standard input and leaves the clipboard alone", async () => {
    writeFileSync(clipboard, "something the deployer copied");
    expect(await main([ref], fromStdin(`${sampleToken}\n`))).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ authorization: `Bearer ${sampleToken}` });
    expect(readFileSync(clipboard, "utf8")).toBe("something the deployer copied");
    expect(printed).not.toContain("Clipboard cleared.");
    expectNothingSecretPrinted();
  });

  it("sends nothing when the clipboard holds another key, and still clears it", async () => {
    writeFileSync(clipboard, otherKey);
    expect(await main([ref], fromClipboard)).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readFileSync(clipboard, "utf8")).toBe("");
    expect(output()).toContain("not a Supabase personal access token");
    expect(printed).not.toContain("Delete the access token in the Supabase dashboard now.");
    expectNothingSecretPrinted();
  });

  it("sends nothing when standard input holds another key", async () => {
    expect(await main([ref], fromStdin(otherKey))).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expectNothingSecretPrinted();
  });

  it("sends nothing and leaves the clipboard alone when the ref is not one", async () => {
    writeFileSync(clipboard, sampleToken);
    for (const argv of [[], ["abc"], [ref, ref], [`https://${ref}.supabase.co`]]) {
      expect(await main(argv, fromClipboard)).toBe(1);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readFileSync(clipboard, "utf8")).toBe(sampleToken);
    expectNothingSecretPrinted();
  });

  // USE-412: the rule holds the counted 150 itself. A copy of the script that
  // sends another number, wherever that was changed, refuses its own number.
  describe("a copy of the script changed to send another number of session refreshes", () => {
    const constant = "export const TOKEN_REFRESH_PER_5_MINUTES = 150;";
    const line = "rate_limit_token_refresh: TOKEN_REFRESH_PER_5_MINUTES,";
    it.each([
      ["the constant is 300", constant, constant.replace("150", "300")],
      ["the constant is 151", constant, constant.replace("150", "151")],
      ["the constant is 149", constant, constant.replace("150", "149")],
      ["the constant is 150.5", constant, constant.replace("150", "150.5")],
      ["the payload's line says 300", line, "rate_limit_token_refresh: 300,"],
      ["the payload's line says 149", line, "rate_limit_token_refresh: 149,"],
    ])("sends nothing, says why and leaves the clipboard alone when %s", async (_what, before, after) => {
      const source = readFileSync(path.join(root, "scripts", "hosted-auth.mjs"), "utf8");
      expect(source.split(before)).toHaveLength(2);
      const copy = mkdtempSync(path.join(tmpdir(), "hosted-auth-script-"));
      try {
        const file = path.join(copy, "hosted-auth.mjs");
        writeFileSync(file, source.replace(before, after));
        writeFileSync(clipboard, sampleToken);
        // A project that keeps whatever it is sent, so that nothing but the rule can stop the run.
        let kept: unknown;
        fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
          if (init?.method === "PATCH") kept = JSON.parse(String(init.body));
          return Response.json(kept);
        });
        const changed = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as { main: typeof main };

        expect(await changed.main([ref], { ...fromClipboard, root })).toBe(1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(readFileSync(clipboard, "utf8")).toBe(sampleToken);
        expect(printed).toEqual([
          "rate_limit_token_refresh must be exactly 150 session refreshes per network address in 5 minutes, because other limits are worked out with that number (threats 253, 294 and 295).",
          "Nothing was sent.",
        ]);
        expectNothingSecretPrinted();
      } finally {
        rmSync(copy, { recursive: true, force: true });
      }
    });
  });

  // USE-223: a subject that fails its checks stops the script before it reads
  // the token, as a template that fails its checks does.
  it("sends nothing and leaves the clipboard alone when a subject fails its checks, naming the subject but never quoting it", async () => {
    const copy = mkdtempSync(path.join(tmpdir(), "hosted-auth-root-"));
    try {
      const toml = readFileSync(path.join(root, "supabase", "config.toml"), "utf8");
      const edited = toml.replace('subject = "About your Tuckaway account"', 'subject = "Do-not-print-me: {{ .ConfirmationURL }}"');
      expect(edited).not.toBe(toml);
      cpSync(path.join(root, "supabase", "templates"), path.join(copy, "supabase", "templates"), { recursive: true });
      writeFileSync(path.join(copy, "supabase", "config.toml"), edited);
      writeFileSync(clipboard, sampleToken);

      expect(await main([ref], { ...fromClipboard, root: copy })).toBe(1);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(readFileSync(clipboard, "utf8")).toBe(sampleToken);
      expect(printed).toEqual([
        'mailer_subjects_invite holds "{{", the start of a template action, and no subject may: it could put the code or a sign-in link where inbox lists and lock screens show it.',
        'mailer_subjects_invite contains "ConfirmationURL": no email may carry a link.',
        "Nothing was sent.",
      ]);
      expect(output().toLowerCase()).not.toContain("do-not-print-me");
      expectNothingSecretPrinted();
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it("prints only the message of a refused PATCH, skips the read-back and clears the clipboard", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ message: "Unauthorized", smtp_pass: patchSecret, token: sampleToken }, { status: 401 }),
    );
    writeFileSync(clipboard, sampleToken);
    expect(await main([ref], fromClipboard)).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(printed).toContain("PATCH status: 401");
    expect(printed).toContain("Error: message: Unauthorized");
    expect(readFileSync(clipboard, "utf8")).toBe("");
    expectNothingSecretPrinted();
  });

  // QA on PR #117: a wildcard must not end in "Every setting … reads back as sent."
  it("fails when the redirect URL holds a wildcard, and says what it must be", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? Response.json(patchReply) : Response.json({ ...getReply, site_url: "https://app.example.com", uri_allow_list: "https://app.example.com/**" }),
    );
    writeFileSync(clipboard, sampleToken);
    expect(await main([ref], fromClipboard)).toBe(1);
    expect(printed).toContain("1 setting(s) did not read back as sent. Stop and tell the team (threats 36 and 148).");
    expect(printed).toContain("Redirect URLs must be exactly the Google callback on the Site URL's address, with no wildcard (README, step B5).");
    expect(printed).not.toContain("Every setting the script sent reads back as sent.");
    // The redirect URL is not sent, so waiting would not change it.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(output()).not.toContain("Waiting");
    expectNothingSecretPrinted();
  });

  // USE-125: on the first real run the read-back straight after the PATCH
  // still held the old values, which the project showed minutes later.
  const stale = { ...getReply, smtp_max_frequency: 3600, mailer_otp_exp: 3600, rate_limit_email_sent: 30 };

  it("reads again every 5 s while the change is on its way, and passes once it reads back as sent", async () => {
    let reads = 0;
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return Response.json(patchReply);
      reads += 1;
      return Response.json(reads < 3 ? stale : getReply);
    });
    writeFileSync(clipboard, sampleToken);
    expect(await runWaiting([ref], fromClipboard)).toEqual({ code: 0, waited: 10 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls.slice(1).every(([, init]) => (init as RequestInit).method === undefined)).toBe(true);
    expect(printed).toContain(
      "Waiting for Supabase to apply the change: 3 setting(s) do not read back as sent yet. Reading again in 5 s (0 of 60 s waited).",
    );
    expect(printed).toContain(
      "Waiting for Supabase to apply the change: 3 setting(s) do not read back as sent yet. Reading again in 5 s (5 of 60 s waited).",
    );
    expect(printed).toContain("The change read back after 10 s.");
    // Only the read that matched is shown, and the run passes.
    expect(output()).not.toContain("DIFFERS");
    expect(printed).toContain("  smtp_max_frequency: 60");
    expect(printed).toContain("Every setting the script sent reads back as sent.");
    expect(readFileSync(clipboard, "utf8")).toBe("");
    expectNothingSecretPrinted();
  });

  it("gives up after 60 s when a setting never reads back as sent, and fails without printing either reply", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? Response.json(patchReply) : Response.json({ ...getReply, mailer_otp_length: 6 }),
    );
    writeFileSync(clipboard, sampleToken);
    expect(await runWaiting([ref], fromClipboard)).toEqual({ code: 1, waited: 60 });
    // The PATCH, then a read at 0 s and every 5 s up to 60 s.
    expect(fetchMock).toHaveBeenCalledTimes(14);
    expect(printed.filter((line) => line.startsWith("Waiting for Supabase to apply the change: 1 setting(s)"))).toHaveLength(12);
    expect(printed).toContain(
      "Waiting for Supabase to apply the change: 1 setting(s) do not read back as sent yet. Reading again in 5 s (55 of 60 s waited).",
    );
    expect(printed).toContain("Gave up waiting after 60 s.");
    expect(printed).toContain("  mailer_otp_length: 6  DIFFERS, sent 10");
    expect(output()).toContain("1 setting(s) did not read back as sent.");
    expect(printed).not.toContain("Every setting the script sent reads back as sent.");
    expect(readFileSync(clipboard, "utf8")).toBe("");
    expectNothingSecretPrinted();
  });

  // USE-123, threat 253: a session-refresh limit changed in the dashboard, or
  // one the Management API leaves out of its reply, fails the run once the
  // wait is over, like any other value the script sent.
  it.each([
    ["changed in the dashboard", 30, "  rate_limit_token_refresh: 30  DIFFERS, sent 150"],
    ["left out of the reply", undefined, "  rate_limit_token_refresh: not in the reply  DIFFERS, sent 150"],
  ])("fails after 60 s when the session-refresh limit is %s", async (_, value, line) => {
    // JSON leaves out a key whose value is undefined.
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? Response.json(patchReply) : Response.json({ ...getReply, rate_limit_token_refresh: value }),
    );
    expect(await runWaiting([ref], fromStdin(sampleToken))).toEqual({ code: 1, waited: 60 });
    expect(printed).toContain("Gave up waiting after 60 s.");
    expect(printed).toContain(line);
    expect(printed).toContain("1 setting(s) did not read back as sent. Stop and tell the team (threats 36 and 148).");
    expect(printed).not.toContain("Every setting the script sent reads back as sent.");
    expectNothingSecretPrinted();
  });

  // USE-409. Waiting would not change what the dashboard holds.
  it("fails at once, saying what to do, when the Custom Access Token hook is on and names another function", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? Response.json(patchReply) : Response.json({ ...getReply, hook_custom_access_token_enabled: true, hook_custom_access_token_uri: "pg-functions://postgres/private/refuse_sms" }),
    );
    expect(await runWaiting([ref], fromStdin(sampleToken))).toEqual({ code: 1, waited: 0 });
    expect(printed).toContain("1 setting(s) did not read back as sent. Stop and tell the team (threats 36 and 148).");
    expect(printed.filter((line) => line.includes("nobody can sign in"))).toEqual([
      "The Custom Access Token hook is on and names another function than private.short_session. If that function is missing or fails, nobody can sign in. In the dashboard, under Authentication > Hooks, select schema private and function short_session, or turn the hook off with its switch, never with \"Delete hook\" (README, \"The session hook\").",
    ]);
    expect(printed).not.toContain("Every setting the script sent reads back as sent.");
    expectNothingSecretPrinted();
  });

  it("does not quote a read-back that is not JSON", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? Response.json(patchReply) : new Response(`{"smtp_pass":"${getSecret}"`),
    );
    expect(await runWaiting([ref], fromStdin(sampleToken))).toEqual({ code: 1, waited: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(printed).toContain("The read-back is not JSON.");
    expect(output()).not.toContain("Waiting");
    expectNothingSecretPrinted();
  });

  it("stops at once, without waiting, when the read-back is refused", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH"
        ? Response.json(patchReply)
        : Response.json({ message: "Service unavailable", smtp_pass: getSecret, token: sampleToken }, { status: 503 }),
    );
    writeFileSync(clipboard, sampleToken);
    expect(await runWaiting([ref], fromClipboard)).toEqual({ code: 1, waited: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(printed).toContain("Read-back status: 503");
    expect(printed).toContain("Error: message: Service unavailable");
    expect(output()).not.toContain("Waiting");
    expect(output()).not.toContain("Read back:");
    expect(readFileSync(clipboard, "utf8")).toBe("");
    expectNothingSecretPrinted();
  });

  it("stops at once when a read-back during the wait is refused or is not JSON", async () => {
    for (const bad of [
      () => Response.json({ message: "Service unavailable", smtp_pass: getSecret }, { status: 503 }),
      () => new Response(`{"smtp_pass":"${getSecret}"`),
    ]) {
      printed.length = 0;
      let reads = 0;
      fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
        if (init?.method === "PATCH") return Response.json(patchReply);
        reads += 1;
        return reads === 1 ? Response.json({ ...getReply, mailer_otp_exp: 3600 }) : bad();
      });
      fetchMock.mockClear();
      expect(await runWaiting([ref], fromStdin(sampleToken))).toEqual({ code: 1, waited: 5 });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(printed.filter((line) => line.startsWith("Waiting"))).toHaveLength(1);
      expect(output()).not.toContain("Read back:");
      expectNothingSecretPrinted();
      vi.useRealTimers();
    }
  });

  // QA on PR #118: Ctrl-C during the wait skips every finally block, so the
  // clipboard must be empty by then. A real process and a real SIGINT, with
  // fetch replaced before the script loads and the fake clipboard on PATH.
  it("leaves the clipboard empty, and says to delete the token, when stopped with Ctrl-C during the wait", async () => {
    writeFileSync(clipboard, sampleToken);
    // The PATCH answers 200 and every read-back holds an old value, so the
    // script waits. "darwin", so the token comes from the clipboard anywhere.
    const preload = `data:text/javascript,${encodeURIComponent(
      [
        'Object.defineProperty(process, "platform", { value: "darwin" });',
        'globalThis.fetch = async (_url, init = {}) => Response.json(init.method === "PATCH" ? {} : { mailer_otp_length: 6 });',
      ].join("\n"),
    )}`;
    const child = spawn(process.execPath, ["--import", preload, path.join(root, "scripts", "hosted-auth.mjs"), ref], {
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (chunk) => {
        out += chunk;
        if (out.includes("Waiting for Supabase to apply the change")) resolve();
      });
      child.stderr.on("data", (chunk) => {
        out += chunk;
      });
      child.on("exit", () => reject(new Error(`The script ended before it waited:\n${out}`)));
    });
    child.kill("SIGINT");
    expect(await exited).toBe(130);
    expect(readFileSync(clipboard, "utf8")).toBe("");
    const lines = out.split("\n");
    expect(lines).toContain("Clipboard cleared.");
    expect(lines).toContain("Stopped.");
    expect(lines).toContain("Delete the access token in the Supabase dashboard now.");
    expect(out).not.toContain(sampleToken);
  });

  it("clears the clipboard when the call fails on the network", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    writeFileSync(clipboard, sampleToken);
    await expect(main([ref], fromClipboard)).rejects.toThrow("fetch failed");
    expect(readFileSync(clipboard, "utf8")).toBe("");
    expectNothingSecretPrinted();
  });
});
