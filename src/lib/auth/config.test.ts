import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { CODE_LENGTH as SCRIPT_CODE_LENGTH, CODE_LIFETIME_S, CODE_MARKUP, CODE_STYLE, markupProblems, SESSION_HOOK, subjectProblems } from "../../../scripts/hosted-auth.mjs";

import { CODE_LENGTH, RESEND_WAIT_SECONDS } from "./sign-in-state";
import { SIGN_UP_CODE_MESSAGE } from "./sign-up-state";

// Guards the local sign-in settings, which the hosted project is set up to mirror.
const root = process.cwd();
const config = readFileSync(join(root, "supabase/config.toml"), "utf8");

/** The uncommented `key = value` lines of one `[section]`, without nested sections. */
function section(name: string): Record<string, string> {
  const lines = config.split("\n");
  const start = lines.indexOf(`[${name}]`);
  if (start === -1) throw new Error(`No [${name}] section in supabase/config.toml`);
  const values: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("[")) break;
    const match = line.match(/^([a-z_]+)\s*=\s*(.+)$/);
    if (match) values[match[1]] = match[2].trim();
  }
  return values;
}

/**
 * The text of the newest migration that defines all of `names`, so a later
 * migration that replaces the functions is the one checked.
 */
function latestDefinitionOf(names: string[]): string {
  const directory = join(root, "supabase/migrations");
  const files = readdirSync(directory).filter((name) => name.endsWith(".sql")).sort().reverse();
  for (const file of files) {
    const text = readFileSync(join(directory, file), "utf8");
    if (names.every((name) => text.includes(`function ${name}(`))) return text;
  }
  throw new Error(`No migration defines ${names.join(" and ")}`);
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

// The two emails that carry the sign-in code. A password reset makes the same
// code as a sign-in request, so its email carries it too (USE-31).
const CODE_EMAILS = ["magic_link", "recovery"];
// Every other email the sign-in service can send.
const NOTICES = ["confirmation", "invite", "email_change", "reauthentication"];

/** The text of the email template configured for one type. */
function template(name: string): string {
  return readFileSync(join(root, JSON.parse(section(`auth.email.template.${name}`).content_path) as string), "utf8");
}

/** Every email's subject in a copy of supabase/config.toml, wherever its section is. */
function subjects(text: string): string[] {
  return [...text.matchAll(/^subject\s*=\s*(.+)$/gm)].map((match) => JSON.parse(match[1]) as string);
}

/**
 * The text left once every bare `<p>` and `</p>` is taken out. Any other
 * markup, in any case, leaves an angle bracket behind: an image, a link, a
 * style or another attribute that could load something when the email opens.
 */
function withoutBareParagraphs(html: string): string {
  return html.replace(/<\/?p>/g, "");
}

// The code's paragraph, exactly as designed (docs/DESIGN.md, "5. Sign-in
// email"). Its style loads nothing and sets no colour, so the mail app's own
// text colour works in light and dark. The code is printed digit by digit, in
// the markup the hosted-settings script checks (USE-170, decision 147). The
// style is the script's, the one attribute it lets an email hold (USE-171), so
// the two checks agree.
const CODE_PARAGRAPH = `<p style="${CODE_STYLE}">${CODE_MARKUP}</p>`;
// The warning directly under the code, word for word as the owner approved
// (USE-165). Its `<strong>` is the only markup a code email holds besides
// bare paragraphs and the code's style, and only in this paragraph.
const WARNING_PARAGRAPH = "<p><strong>Don't give this code to anyone, even if they say they're from Tuckaway.</strong> Anyone who has it can sign in to your account.</p>";

/** What is wrong with the markup of an email that carries the code: one designed paragraph, the warning under it, the rest bare. */
function codeEmailMarkupProblems(html: string): string[] {
  const problems: string[] = [];
  // In any case or spacing: QA on PR #60 found a check of lower case only.
  if ((html.match(/style\s*=/gi)?.length ?? 0) !== 1) problems.push("not exactly one style");
  if (html.split(CODE_PARAGRAPH).length !== 2) problems.push("not exactly one code paragraph as designed");
  if (html.split(`${CODE_PARAGRAPH}\n${WARNING_PARAGRAPH}\n`).length !== 2) problems.push("not exactly one warning, directly under the code");
  if (/[<>]/.test(withoutBareParagraphs(html.replace(CODE_PARAGRAPH, "").replace(WARNING_PARAGRAPH, "")))) problems.push("markup other than bare paragraphs");
  return problems;
}

/** A duration as the configuration writes it, such as "3600s" or "60m", in seconds. */
function seconds(duration: string): number {
  const match = JSON.parse(duration).match(/^(\d+)(s|m|h)$/);
  if (!match) throw new Error(`Not a duration this test reads: ${duration}`);
  return Number(match[1]) * { s: 1, m: 60, h: 3600 }[match[2] as "s" | "m" | "h"];
}

describe("sign-in settings in supabase/config.toml", () => {
  const auth = section("auth");
  const email = section("auth.email");

  it("keeps sign-ups and anonymous sign-ins off", () => {
    expect(auth.enable_signup).toBe("false");
    expect(auth.enable_anonymous_sign_ins).toBe("false");
  });

  // Supabase CLI 3 calls the provider switch `enabled`; it still reads the
  // CLI 2 name, `enable_signup`, so the old name must not linger beside it.
  it("keeps the email provider on, or nobody could sign in", () => {
    expect(email.enabled).toBe("true");
    expect(email).not.toHaveProperty("enable_signup");
  });

  it("allows no wildcard redirect address", () => {
    expect(auth.additional_redirect_urls).toBeDefined();
    expect(auth.additional_redirect_urls).not.toContain("*");
  });

  // USE-119, threat 38: one exact address, "Continue with Google"'s return.
  it("allows exactly one redirect address, the local app's Google callback", () => {
    expect(JSON.parse(auth.additional_redirect_urls)).toEqual([`${JSON.parse(auth.site_url)}/sign-in/google/callback`]);
  });

  // USE-119, threat 200. Off locally, so no test reaches Google; the
  // client's values only ever come from the environment; the nonce check is
  // never skipped; manual linking stays off, so a stolen session cannot
  // link the thief's own Google account.
  it("keeps Google off locally, with its client from the environment and the nonce check on", () => {
    const google = section("auth.external.google");
    expect(google.enabled).toBe("false");
    // Not SUPABASE_* names, which `pnpm db:start` refuses in an .env file (USE-247).
    expect(google.client_id).toBe('"env(LOCAL_GOOGLE_CLIENT_ID)"');
    expect(google.secret).toBe('"env(LOCAL_GOOGLE_SECRET)"');
    expect(google.skip_nonce_check).toBe("false");
    expect(google.email_optional).toBe("false");
    expect(auth.enable_manual_linking).toBe("false");
  });

  it("has every other external provider off, and no nonce check skipped anywhere", () => {
    const providers = [...config.matchAll(/^\[(auth\.external\.[a-z_]+)\]$/gm)].map((match) => match[1]);
    expect(providers).toContain("auth.external.google");
    for (const provider of providers) {
      expect(section(provider).enabled, provider).toBe("false");
      if ("skip_nonce_check" in section(provider)) expect(section(provider).skip_nonce_check, provider).toBe("false");
    }
  });

  it("rotates refresh tokens", () => {
    expect(auth.enable_refresh_token_rotation).toBe("true");
  });

  it("does not apply a change of address without confirmation, and asks an old session to prove itself before a password change", () => {
    expect(email.enable_confirmations).toBe("true");
    expect(email.double_confirm_changes).toBe("true");
    expect(email.secure_password_change).toBe("true");
  });

  // Anyone can make the sign-in service send these. With a code or a link in
  // them they would be a second way in, or a way to set a password.
  it.each(NOTICES)("sends a %s email that carries no code and no link, as bare paragraphs", (name) => {
    const html = template(name);
    expect(html.length).toBeGreaterThan(40);
    expect(html).not.toContain("{{");
    expect(html).not.toMatch(/href|https?:/i);
    expect(withoutBareParagraphs(html)).not.toMatch(/[<>]/);
  });

  // A type left out of the configuration is sent with the sign-in service's
  // default text, which holds a link and, for most types, a code.
  it("replaces every email the sign-in service can send", () => {
    const configured = [...config.matchAll(/^\[auth\.email\.template\.([a-z_]+)\]$/gm)].map((match) => match[1]);
    expect(configured.sort()).toEqual([...CODE_EMAILS, ...NOTICES].sort());
  });

  it("puts a code in the sign-in and reset emails only, and a link in none", () => {
    const directory = join(root, "supabase/templates");
    const files = readdirSync(directory).filter((name) => name.endsWith(".html"));
    // Six templates and four notifications (two of them for the authenticator app, USE-49).
    expect(files).toHaveLength(10);
    for (const name of files) {
      const html = readFileSync(join(directory, name), "utf8");
      expect(html, name).not.toMatch(/href|https?:|ConfirmationURL|SiteURL|RedirectTo|TokenHash/i);
      if (CODE_EMAILS.includes(name.replace(/\.html$/, ""))) {
        // Ten one-digit slices of the code, in order, and no other action (USE-170).
        const slices = Array.from({ length: CODE_LENGTH }, (_, digit) => `{{ slice .Token ${digit} ${digit + 1} }}`);
        expect(html.match(/\{\{.*?\}\}/g), name).toEqual(slices);
      } else expect(html, name).not.toContain("{{");
      // The separators between the digits are written as `&zwnj;`, never as
      // the invisible character, which nobody reviewing the file could see.
      expect(html, name).not.toMatch(/\p{Cf}/u);
    }
  });

  // USE-171: what `pnpm hosted:auth` refuses, refused here first. No tag or
  // attribute outside the set today's templates use, no tag left open, no
  // character reference but the code's `&zwnj;`, and no text that looks like
  // a web address or domain name, which a mail app may make a link.
  it("holds every template to the hosted-settings script's markup checks", () => {
    const directory = join(root, "supabase/templates");
    const files = readdirSync(directory).filter((name) => name.endsWith(".html"));
    expect(files).toHaveLength(10);
    for (const name of files) expect(markupProblems(readFileSync(join(directory, name), "utf8")), name).toEqual([]);
  });

  it.each(["evil.example.com", "WWW.example.org"])("would refuse a template that names %s", (address) => {
    expect(markupProblems(`${template("invite")}<p>Write to ${address} for help.</p>\n`)).toEqual([
      "holds text that looks like a web address or domain name, which a mail app may make a link.",
    ]);
  });

  // QA (PR #187): an address of numbers, bare or behind a scheme that markup
  // splits, so the template never holds "http" for the check above to find.
  it.each([
    ["Go to ht&zwnj;tps://203.0.113.7/login to finish.", ['holds "http" in the text a mail app shows: no email may carry a link.', 'contains "://": no email may carry a link.']],
    ["Go to ht<strong></strong>tps://203.0.113.7/login to finish.", ['holds "http" in the text a mail app shows: no email may carry a link.', 'contains "://": no email may carry a link.']],
    ["Write to 203.0.113.7/help for help.", []],
  ])("would refuse a template that says %s", (text, links) => {
    expect(markupProblems(`${template("invite")}<p>${text}</p>\n`)).toEqual([
      ...links,
      "holds text that looks like a web address or domain name, which a mail app may make a link.",
    ]);
  });

  // USE-268: a name or an address of numbers whose dot is the ideographic
  // full stop or its half-width form, which a browser reads as a dot.
  it.each([
    ["evil\u3002example", "the ideographic full stop"],
    ["evil\uff61example", "the half-width ideographic full stop"],
    ["203\u30020\uff61113\u30027", "both"],
  ])("would refuse a template that names %s, with %s as its dot", (address) => {
    expect(markupProblems(`${template("invite")}<p>Write to ${address} for help.</p>\n`)).toEqual([
      "holds text that looks like a web address or domain name, which a mail app may make a link.",
    ]);
  });

  // USE-223: what `pnpm hosted:auth` refuses in a subject, refused here first.
  // The sign-in service runs a subject as a template too, and inbox lists and
  // lock screens show it: no template action, no link and no address.
  it("holds every subject to the hosted-settings script's subject checks", () => {
    const all = subjects(config);
    expect(all).toHaveLength(10);
    for (const subject of all) expect(subjectProblems(subject), subject).toEqual([]);
  });

  const ACTION = 'holds "{{", the start of a template action, and no subject may: it could put the code or a sign-in link where inbox lists and lock screens show it.';
  const ADDRESS = "holds text that looks like a web address or domain name, which a mail app may make a link.";
  // The four subjects that passed both layers on PR #187 (QA's review,
  // USE-171), each in place of a real one.
  it.each([
    ["Sign in: {{ .ConfirmationURL }}", [ACTION, 'contains "ConfirmationURL": no email may carry a link.']],
    ["Your code is {{ .Token }}", [ACTION]],
    ["Go to https://evil.example/login", ['contains "http": no email may carry a link.', 'contains "://": no email may carry a link.', ADDRESS]],
    ["Visit evil.example.com", [ADDRESS]],
  ])("would refuse the subject %s", (subject, problems) => {
    const edited = config.replace('subject = "About your Tuckaway account"', `subject = ${JSON.stringify(subject)}`);
    expect(edited).not.toBe(config);
    expect(subjects(edited).flatMap((one) => subjectProblems(one))).toEqual(problems);
  });

  // USE-268: the same three, each in place of a real subject.
  it.each(["Visit evil\u3002example", "Visit evil\uff61example", "Visit 203\u30020\uff61113\u30027 now"])("would refuse the subject %s", (subject) => {
    const edited = config.replace('subject = "About your Tuckaway account"', `subject = ${JSON.stringify(subject)}`);
    expect(edited).not.toBe(config);
    expect(subjects(edited).flatMap((one) => subjectProblems(one))).toEqual([ADDRESS]);
  });

  // USE-31: a stranger's request for either email must put a working code in
  // the owner's inbox, and the newest code must be found under one subject.
  it("sends the sign-in code under one subject, whether a sign-in or a password reset asked for it", () => {
    for (const name of CODE_EMAILS) expect(section(`auth.email.template.${name}`).subject, name).toBe('"Your Tuckaway sign-in code"');
  });

  it("does not attach a phone number to an account without confirmation, and has no SMS provider to send one", () => {
    const sms = section("auth.sms");
    expect(sms.enabled).toBe("false");
    expect(sms).not.toHaveProperty("enable_signup");
    expect(sms.enable_confirmations).toBe("true");
    const providers = [...config.matchAll(/^\[(auth\.sms\.[a-z_]+)\]$/gm)].map((match) => match[1]);
    expect(providers.length).toBeGreaterThan(0);
    for (const provider of providers) expect(section(provider).enabled, provider).toBe("false");
  });

  // The sign-in service refuses any password longer than 72 characters, so a
  // longer minimum means no password is ever valid (threat 12).
  it("accepts no password at all", () => {
    expect(Number(auth.minimum_password_length)).toBeGreaterThan(72);
  });

  it("refuses every text message through the Send SMS hook", () => {
    const hook = section("auth.hook.send_sms");
    expect(hook.enabled).toBe("true");
    expect(hook.uri).toBe('"pg-functions://postgres/private/refuse_sms"');
  });

  // USE-409: every local and CI test signs in with it, as the hosted project does.
  it("keeps the account's stored details out of the access token through the Custom Access Token hook", () => {
    const hook = section("auth.hook.custom_access_token");
    expect(hook.enabled).toBe("true");
    expect(hook.uri).toBe(JSON.stringify(SESSION_HOOK));
  });

  // Raised locally because every database test signs its users in with a
  // code. The hosted project gets 60 from `pnpm hosted:auth` instead
  // (scripts/hosted-auth.test.ts), never this value (threats 35 and 146).
  it("raises the local code-verification limit for the database tests", () => {
    expect(Number(section("auth.rate_limit").token_verifications)).toBe(1000);
  });

  // USE-103. The service's default, kept locally because the database tests
  // ask for codes from one address. The hosted project gets 10 from
  // `pnpm hosted:auth` instead (scripts/hosted-auth.test.ts).
  it("keeps the local code-request limit at the service's default, for the database tests", () => {
    expect(Number(section("auth.rate_limit").sign_in_sign_ups)).toBe(30);
  });

  // USE-123, decision 167. The service's default, which the hosted project
  // also gets, from `pnpm hosted:auth` (scripts/hosted-auth.test.ts).
  it("keeps the local token-refresh limit at the service's default, 150 (threat 253)", () => {
    expect(Number(section("auth.rate_limit").token_refresh)).toBe(150);
  });

  // USE-103: the CAPTCHA would send every test's code request to Cloudflare.
  // The hosted project's is set in its dashboard only.
  it("keeps the sign-in service's CAPTCHA off on the local stack", () => {
    expect(config.split("\n")).not.toContain("[auth.captcha]");
    expect(config).toMatch(/^# \[auth\.captcha\]$/m);
  });

  it.each(["password_changed", "email_changed"])("tells the owner by email when the account's %s", (name) => {
    const notice = section(`auth.email.notification.${name}`);
    expect(notice.enabled).toBe("true");
    // Unlike the templates, these paths are relative to the supabase directory.
    const html = readFileSync(join(root, "supabase", JSON.parse(notice.content_path) as string), "utf8");
    expect(html.length).toBeGreaterThan(40);
    expect(html).not.toContain("{{");
    expect(html).not.toMatch(/href|https?:/i);
    expect(withoutBareParagraphs(html)).not.toMatch(/[<>]/);
  });

  // USE-49: the authenticator app as a second step. Codes from an app only:
  // phone factors are refused by design (threat 12), and WebAuthn factors and
  // passkeys are not offered.
  it("lets an account add an authenticator app and sign in with its codes", () => {
    const totp = section("auth.mfa.totp");
    expect(totp.enroll_enabled).toBe("true");
    expect(totp.verify_enabled).toBe("true");
  });

  it("keeps phone factors, WebAuthn factors and passkeys off", () => {
    const phone = section("auth.mfa.phone");
    expect(phone.enroll_enabled).toBe("false");
    expect(phone.verify_enabled).toBe("false");
    // Off by default; if a section is ever written, it must say off.
    for (const name of ["auth.mfa.web_authn", "auth.passkey"]) {
      if (!config.split("\n").includes(`[${name}]`)) continue;
      const values = section(name);
      for (const key of ["enroll_enabled", "verify_enabled", "enabled"]) if (key in values) expect(values[key], `${name}.${key}`).toBe("false");
    }
  });

  // Decision 79: the notices go out only with the deployer's own mail
  // provider. On Supabase's built-in mail each would use one of the two emails
  // an hour that sign-in codes need. This stack has none of its own.
  it.each(["mfa_factor_enrolled", "mfa_factor_unenrolled"])("sends the %s notice only with a mail provider of the deployment's own, with no code and no link", (name) => {
    const notice = section(`auth.email.notification.${name}`);
    const ownMail = config.split("\n").includes("[auth.email.smtp]") && section("auth.email.smtp").enabled === "true";
    expect(notice.enabled).toBe(String(ownMail));
    expect(JSON.parse(notice.subject)).toMatch(/authenticator app/);
    // Unlike the templates, these paths are relative to the supabase directory.
    const html = readFileSync(join(root, "supabase", JSON.parse(notice.content_path) as string), "utf8");
    expect(html.length).toBeGreaterThan(40);
    expect(html).not.toContain("{{");
    expect(html).not.toMatch(/href|https?:/i);
    expect(withoutBareParagraphs(html)).not.toMatch(/[<>]/);
  });

  it("uses codes of the length the sign-in screen asks for", () => {
    expect(Number(email.otp_length)).toBe(CODE_LENGTH);
    expect(CODE_LENGTH).toBe(10);
    // The code emails print exactly this many digits (USE-170).
    expect(SCRIPT_CODE_LENGTH).toBe(CODE_LENGTH);
  });

  // USE-119, decided by the owner on 9 December 2026, replacing decision 74.
  // A code lives 10 minutes, so one left unused in an inbox or a notification
  // soon stops working (threat 35). Within a minute of the last code for an
  // address, the service refuses every code and reset request for it before it
  // makes or sends anything. After that a request makes a new code, which
  // replaces the old one, and goes to the address's own inbox (threat 36).
  it("keeps a code for 10 minutes, within the bounds the threat model allows", () => {
    expect(Number(email.otp_expiry)).toBe(600);
    expect(Number(email.otp_expiry)).toBeGreaterThanOrEqual(300);
    expect(Number(email.otp_expiry)).toBeLessThanOrEqual(900);
  });

  // USE-106. The sweep of unclaimed sign-ups keeps one whose newest code is
  // younger than a code's lifetime, and the create-account step's words name
  // that lifetime, so all three move together, with what `pnpm hosted:auth`
  // sends to the hosted project.
  it("gives the sign-up sweep, the create-account step's words and the hosted script the same code lifetime", () => {
    const minutes = Number(email.otp_expiry) / 60;
    expect(Number.isInteger(minutes)).toBe(true);
    expect(CODE_LIFETIME_S).toBe(Number(email.otp_expiry));
    const sweep = latestDefinitionOf(["public.unclaimed_sign_ups", "public.remove_unclaimed_sign_up"]);
    const intervals = [...sweep.matchAll(/recovery_sent_at < pg_catalog\.now\(\) - interval '([^']+)'/g)].map((match) => match[1]);
    expect(intervals).toEqual([`${minutes} minutes`, `${minutes} minutes`]);
    expect(SIGN_UP_CODE_MESSAGE).toContain(`${minutes} minutes`);
    expect(SIGN_UP_CODE_MESSAGE.match(/\d+ minutes/g)).toEqual([`${minutes} minutes`]);
  });

  it("sends no new code to an address within a minute of the last, and never waits longer than a code lives", () => {
    expect(seconds(email.max_frequency)).toBe(60);
    expect(seconds(email.max_frequency)).toBeGreaterThanOrEqual(60);
    expect(seconds(email.max_frequency)).toBeLessThanOrEqual(Number(email.otp_expiry));
  });

  // What `pnpm hosted:auth` sends as the hosted project's email allowance.
  // This stack has no mail provider of its own, so it has no effect here.
  it("allows the whole app 20 emails an hour", () => {
    expect(Number(section("auth.rate_limit").email_sent)).toBe(20);
  });

  it("waits on the sign-in screen as long as the service does before offering another code", () => {
    expect(RESEND_WAIT_SECONDS).toBe(seconds(email.max_frequency));
  });

  it.each(CODE_EMAILS)("sends the %s email as bare paragraphs, with the code's paragraph styled exactly as designed", (name) => {
    const html = template(name);
    expect(html).not.toContain("ConfirmationURL");
    expect(html).not.toContain("SiteURL");
    expect(html).not.toMatch(/href|https?:/i);
    expect(codeEmailMarkupProblems(html)).toEqual([]);
  });

  // The two changes QA on PR #60 got past the first version of this check, and more of their kind.
  it.each([
    [`<P STYLE="background:url(//tracker.example/pixel.gif)">x</P>`, "not exactly one style"],
    [`<p Style = "color:red">x</p>`, "not exactly one style"],
    [`<p><img src=x></p>`, "markup other than bare paragraphs"],
    [`<p><!-- x --></p>`, "markup other than bare paragraphs"],
    [`<p>x</P>`, "markup other than bare paragraphs"],
    [`<p><strong>x</strong></p>`, "markup other than bare paragraphs"],
    [WARNING_PARAGRAPH, "markup other than bare paragraphs"],
  ])("would refuse a code email that also held %s", (extra, problem) => {
    expect(codeEmailMarkupProblems(`${template("recovery")}${extra}\n`)).toContain(problem);
  });

  it.each([
    ["moved to the end", (html: string) => `${html.replace(`${WARNING_PARAGRAPH}\n`, "")}${WARNING_PARAGRAPH}\n`],
    ["with other words", (html: string) => html.replace("Anyone who has it", "Whoever has it")],
    ["in bold throughout", (html: string) => html.replace("Tuckaway.</strong> Anyone who has it can sign in to your account.", "Tuckaway. Anyone who has it can sign in to your account.</strong>")],
  ])("would refuse the warning %s", (_, change) => {
    expect(codeEmailMarkupProblems(change(template("magic_link")))).toContain("not exactly one warning, directly under the code");
  });

  it("would refuse the code's paragraph with any other style", () => {
    const tracked = template("magic_link").replace("font-size: 28px;", "font-size: 28px; list-style-image: image-set('//tracker.example/p.png' 1x);");
    expect(codeEmailMarkupProblems(tracked)).toContain("not exactly one code paragraph as designed");
  });
});

// Sign-out redirects to the sign-in page, and Next.js gives the reply to an
// action the cache lifetime of the page it redirects to. A fully static page
// would put a year's lifetime on the reply that clears the session cookie.
describe("the sign-in page", () => {
  const page = readFileSync(join(root, "src/app/sign-in/page.tsx"), "utf8");

  it("reads the request on the server, so it is never fully static", () => {
    expect(page).toMatch(/await searchParams\b/);
    expect(page).toMatch(/async function Form\(/);
    expect(page).toMatch(/<Suspense[^>]*>\s*<Form searchParams=\{searchParams\} \/>/);
  });

  it("is not cached or forced static", () => {
    expect(page).not.toMatch(/["']use cache["']|["']use client["']|force-static|generateStaticParams|export const (dynamic|revalidate)\b/);
  });
});

describe("the app's source", () => {
  const files = sourceFiles(join(root, "src"));

  it("has no browser Supabase client, so the session stays out of reach of page scripts", () => {
    expect(files.length).toBeGreaterThan(5);
    const offenders = files.filter((file) => readFileSync(file, "utf8").includes("createBrowserClient"));
    expect(offenders).toEqual([]);
  });

  // USE-409. A client without the setting would write the account's stored
  // details into the session cookie again, at the first renewal it makes.
  it("keeps the account's stored details out of the session cookie in every client it makes", () => {
    const made = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split(/\bcreateServerClient\(/)
        .slice(1)
        .map((after) => ({ file: relative(root, file), setting: /\bcookies: \{\s*([^,]+),/.exec(after)?.[1] ?? null })),
    );
    expect([...new Set(made.map(({ file }) => file))].sort()).toEqual(
      [join("src", "app", "api", "sign-out", "route.ts"), join("src", "lib", "auth", "google-flow.ts"), join("src", "lib", "supabase", "server.ts"), join("src", "proxy.ts")].sort(),
    );
    for (const { file, setting } of made) expect(setting, file).toBe("encode: SESSION_CONTENT");
  });

  // With that setting, reading them from a session read back from the cookie
  // throws. The library's level check does so itself unless it is given the token.
  it("never reads the account's details from the session cookie", () => {
    const reads = files.filter((file) => /\bsession[?!]?\.user\b|getAuthenticatorAssuranceLevel\(\s*\)/.test(readFileSync(file, "utf8")));
    expect(reads.map((file) => relative(root, file))).toEqual([]);
    const checks = files.filter((file) => /getAuthenticatorAssuranceLevel\((?:accessToken|data\.session\.access_token)\)/.test(readFileSync(file, "utf8")));
    expect(checks.length).toBeGreaterThan(0);
  });

  // USE-31, threat 145. Asked from the app's server, every visitor's request
  // would count against the server's one address with the sign-in service,
  // and a flood through the sign-in page would stop the owner's too.
  // USE-105's "Email me a code" on the delete page asks the same way, for the
  // signed-in account's own address.
  it("asks the sign-in service for a code or a reset only from the browser, in request-code.ts and delete-state.ts", () => {
    const askers = files.filter((file) =>
      /signInWithOtp|resetPasswordForEmail|auth\.resend\b|\/auth\/v1\/(otp|magiclink|recover|resend)\b/.test(readFileSync(file, "utf8")),
    );
    expect(askers.map((file) => relative(root, file)).sort()).toEqual([join("src", "lib", "account", "delete-state.ts"), join("src", "lib", "auth", "request-code.ts")]);
    for (const asker of askers) expect(readFileSync(asker, "utf8")).not.toMatch(/["']use server["']|server-only|next\/headers|@supabase\//);
  });

  // USE-103: once the sign-in service's CAPTCHA is on, a code request
  // without a token is refused. A file that asks for codes without sending
  // one would break when the owner turns it on (threat 230).
  // Both deployed callers are named, so a new one, or one that stops asking,
  // is noticed here too; USE-105's delete page is the second.
  it("sends the security check's token from every file that asks the sign-in service for a code: request-code.ts and delete-state.ts", () => {
    const askers = files.filter((file) => /\/auth\/v1\/otp\b/.test(readFileSync(file, "utf8")));
    expect(askers.map((file) => relative(root, file)).sort()).toEqual([join("src", "lib", "account", "delete-state.ts"), join("src", "lib", "auth", "request-code.ts")]);
    for (const file of askers) expect(readFileSync(file, "utf8"), relative(root, file)).toMatch(/gotrue_meta_security: \{ captcha_token: captchaToken \}/);
  });

  // USE-103, threat 238 and decision 137: Cloudflare is reached from three
  // files only, the secret is read in one, and siteverify is named in one.
  // The bare domain may appear in words shown to people (a content blocker
  // needs it), never as an address.
  it("keeps Cloudflare's addresses, the secret and siteverify to their own modules", () => {
    const named = (pattern: RegExp) => files.filter((file) => pattern.test(readFileSync(file, "utf8"))).map((file) => relative(root, file)).sort();
    expect(named(/https:\/\/challenges\.cloudflare\.com|\/\/challenges\.cloudflare\.com/)).toEqual(
      [join("src", "lib", "auth", "bot-check.ts"), join("src", "lib", "auth", "security-check.ts"), join("src", "lib", "security", "headers.ts")].sort(),
    );
    expect(named(/TURNSTILE_SECRET_KEY/)).toEqual([join("src", "lib", "auth", "bot-check.ts")]);
    expect(named(/siteverify/)).toEqual([join("src", "lib", "auth", "bot-check.ts")]);
    expect(named(/challenges\.cloudflare\.com/)).toEqual(
      [
        join("src", "lib", "auth", "bot-check.ts"),
        join("src", "lib", "auth", "check-answers.ts"),
        join("src", "lib", "auth", "security-check.ts"),
        join("src", "lib", "security", "headers.ts"),
      ].sort(),
    );
  });

  it("has no password field and never signs in with a password", () => {
    const offenders = files.filter((file) => /type=["']password["']|signInWithPassword|signUp\(/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("does not use the secret key in sign-in code, but for the sign-up and review sign-in modules", () => {
    // The worker's client is the one file here that may read the key. A lint
    // rule lets only the worker, the token modules, the sign-up module, the
    // image-read module and the review sign-in module import it; this test
    // keeps the rest of sign-in away too. Both modules here are named in
    // CLAUDE.md rule 2: the sign-up module (USE-106) creates and confirms the
    // account for the one address a visitor typed, and the review sign-in
    // module (USE-110) asks for a one-time sign-in to the one marked review
    // account.
    const workerClient = /src\/lib\/supabase\/service\.ts$/;
    const signIn = files.filter(
      (file) => /src\/(lib\/(auth|supabase)|app)\/|src\/proxy\.ts$/.test(file) && !workerClient.test(file),
    );
    expect(signIn.length).toBeGreaterThan(5);
    const users = signIn.filter((file) =>
      /SUPABASE_SECRET_KEY|service_role|supabase\/service|\.\/service["']/.test(readFileSync(file, "utf8")),
    );
    expect(users.map((file) => relative(root, file)).sort()).toEqual([
      join("src", "lib", "auth", "review-sign-in.ts"),
      join("src", "lib", "auth", "sign-up.ts"),
    ]);
  });
});
