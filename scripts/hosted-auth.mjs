// Applies Tuckaway's sign-in emails and code settings to a hosted Supabase
// project through the Management API, then reads them back, waiting up to a
// minute for the change to apply (USE-125). A deployer tool,
// run by hand (README, "On a hosted Supabase project"):
//
//   pnpm hosted:auth <project ref>
//
// It sets, in one PATCH of /v1/projects/<ref>/config/auth:
//   - the code length, the code's lifetime, the interval between emails to
//     one address and the whole app's emails an hour, from
//     supabase/config.toml (threats 35, 36 and 149; USE-119);
//   - the limit on email-code checks per network address,
//     `VERIFY_PER_5_MINUTES` (threat 146). Not from supabase/config.toml,
//     whose value is raised for the database tests only;
//   - the limit on code requests per network address, `OTP_PER_5_MINUTES`
//     (USE-103, threat 230). Not from supabase/config.toml either, which
//     keeps the service's default for the database tests;
//   - the limit on session refreshes per network address,
//     `TOKEN_REFRESH_PER_5_MINUTES`, the service's own default, so that a
//     change made in the dashboard shows at the next run (USE-123, threat 253,
//     decision 167). Not from supabase/config.toml either, though the local
//     stack holds the same value;
//   - the subject and body of every email template, from supabase/config.toml
//     and supabase/templates/;
//   - the four notification emails, all on, the authenticator-app ones
//     included, because a hosted project now needs its own mail provider
//     (decision 79);
//   - for "Continue with Google" (USE-119, threat 200), two switches that stay
//     off whether or not Google is set up: Supabase's "skip nonce check" and
//     manual linking, with which a stolen session could link the thief's own
//     Google account.
// It never sets the mail provider (SMTP) itself: that password goes into the
// dashboard only. Nor does it set the Google provider, its client ID or
// secret, or the redirect URL: the secret goes into the dashboard only, the
// provider is turned on there with it, and the redirect URL holds the app's
// address. The read-back shows all four, the secret only as "set", and fails
// on a redirect URL that is not exactly the Google callback on the Site URL's
// https address, or that holds a wildcard. Nor does it set the CAPTCHA
// (USE-103): its secret goes into the dashboard only, and it must be turned
// on only after the app sends tokens (README, "The security check"). The
// read-back shows whether it is on and with which provider, the secret only
// as "set", and fails if it is on with a provider other than Turnstile. Nor
// does it set the Custom Access Token hook (USE-409): it may be on only once
// the migrations have made its function, which this script can't see. The
// read-back marks it when it is off, and fails if it is on and names another
// function.
//
// The personal access token is read from standard input. When standard input
// is empty or a terminal, on macOS it is read from the clipboard, which is
// cleared straight away, before anything is sent, so that stopping the script
// (Ctrl-C during the read-back's wait) cannot leave the token there. Either way
// it never appears on a command line, on screen, in a file or in the shell
// history:
//
//   pnpm hosted:auth <project ref>                      # macOS, token copied first
//   read -rs T; printf %s "$T" | pnpm hosted:auth <ref>; unset T
//
// Only a personal access token, which starts with "sbp_", is sent. Anything
// else is refused unsent and unprinted: the clipboard may still hold another
// key, such as the mail provider's from README step A4.
//
// The PATCH reply and the read-back are the whole sign-in configuration, the
// SMTP password included, so neither is printed. The script prints the PATCH
// status, the error message when a call fails, and a fixed list of
// non-secret values from the read-back. Exit code 1 means the token or the ref
// was refused, a template or a subject failed its checks, a call failed, or a
// value it set did not read back as sent within READBACK_WAIT_S.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const API = "https://api.supabase.com/v1/projects";
const TIMEOUT_MS = 20_000;
const TOKEN_PREFIX = "sbp_";
// Supabase answers the PATCH before the change reaches every server: on the
// first real run the read-back straight after it still held the old values,
// and the dashboard showed the new ones minutes later (USE-125). So the
// settings are read again every READBACK_EVERY_S until all that was sent
// comes back, and only after READBACK_WAIT_S is a difference reported.
const READBACK_EVERY_S = 5;
const READBACK_WAIT_S = 60;
const USAGE = "Usage: pnpm hosted:auth <project ref>   (the token on standard input, or on the clipboard on macOS)";

// Email-code checks per network address in 5 minutes (`rate_limit_verify`;
// the service's default is 30). The app checks every code from its server, so
// every visitor's check counts against the host's few addresses: 60 lets
// about 12 sign-ins a minute through, twice the default, while keeping
// guessing from one address slow (threat 147). The owner's decision of
// 9 December 2026, recorded on USE-100, which lowered USE-117's 150.
export const VERIFY_PER_5_MINUTES = 60;

// Code and reset requests per network address in 5 minutes (`rate_limit_otp`;
// the service's default is 30). A person needs one to three; this is the
// sustained rate, and the service's bucket still lets a burst of 30 through
// (threat 230). The owner's decision of 16 December 2026, recorded on USE-103.
export const OTP_PER_5_MINUTES = 10;
const MAX_OTP_PER_5_MINUTES = 30;

// Session refreshes per network address in 5 minutes
// (`rate_limit_token_refresh`), the service's own default. The app's server
// refreshes every visitor's session, so every refresh counts against the
// host's few addresses; at the 30-account cap the busiest likely hour uses
// about 15% of it. Raising it would only refill faster: the service fixes the
// burst at 30 whatever the setting, and the burst runs out first. It is sent
// so that a change made in the dashboard shows. Any other value is refused,
// lower or higher: threats 294 and 295 count with this one, so it isn't
// changed without counting again (threat 253, decision 167).
export const TOKEN_REFRESH_PER_5_MINUTES = 150;
// The number those threats count with, written on its own. A rule that read
// the number above instead would let any change of it through.
const COUNTED_TOKEN_REFRESH_PER_5_MINUTES = 150;

// The email templates, by their name in supabase/config.toml and in the API.
const TEMPLATES = ["magic_link", "recovery", "confirmation", "invite", "email_change", "reauthentication"];
const NOTIFICATIONS = ["password_changed", "email_changed", "mfa_factor_enrolled", "mfa_factor_unenrolled"];
// Only these two emails may carry the sign-in code. A reset makes the same
// code as a sign-in request, so its email carries it too (threat 36).
const WITH_CODE = new Set(["mailer_templates_magic_link_content", "mailer_templates_recovery_content"]);
// The code's length, which the sign-in screen asks for (src/lib/auth/config.test.ts
// holds the two together). The code's markup below prints exactly this many
// digits, and the sign-in service sends nothing at all for a code of another
// length, because a slice past the end of the code fails the email (threat 243).
export const CODE_LENGTH = 10;
// The code, one digit at a time, with a zero-width non-joiner between each two
// (decision 147, threat 243). Mail apps' phone-number matchers count spaces,
// dashes and the other zero-width characters as phone punctuation, but not
// this one, so no app finds a phone number in it and makes it a link. It is
// invisible, a copy keeps the code one word, and the code field drops it. The
// entity is written out, never the character itself.
export const CODE_MARKUP = Array.from({ length: CODE_LENGTH }, (_, digit) => `{{ slice .Token ${digit} ${digit + 1} }}`).join("&zwnj;");
// What would put a link, or something that becomes one, into an email, in any
// case. `://` is any scheme's, ftp's as much as https's. Each is looked for in
// the template or subject and in the text a mail app shows (USE-171, USE-223),
// where markup or an invisible character no longer splits it.
const LINK_MARKERS = ["href", "http", "://", "ConfirmationURL", "TokenHash", "RedirectTo", "SiteURL"];
// The code's paragraph's one style, exactly as designed (docs/DESIGN.md,
// "5. Sign-in email"). It loads nothing and sets no colour, so the mail app's
// own text colour works in light and dark. src/lib/auth/config.test.ts builds
// the designed paragraph from it.
export const CODE_STYLE = "font-family: Menlo, Consolas, 'Courier New', monospace; font-size: 28px; line-height: 1.2; letter-spacing: 0.12em; word-break: break-all;";
// Every tag an email may hold, written exactly so: what today's templates are
// made of, which src/lib/auth/config.test.ts holds each email to more
// strictly (bare paragraphs, the code's paragraph with its one style, and the
// bold start of the warning under the code). Any other tag or attribute could
// load an image or send a form to another site, carrying the code with it
// (USE-171, threat 148).
export const ALLOWED_TAGS = ["<p>", "</p>", `<p style="${CODE_STYLE}">`, "<strong>", "</strong>"];
// The one character reference an email may hold: the code's separator. Any
// other, such as `&#46;` for a dot or `&#104;` for an h, could spell out an
// address or a link marker that the checks here would not see.
const SEPARATOR = "&zwnj;";
// What a mail app shows as nothing: format characters, such as a zero-width
// space, and the other characters Unicode lets an app leave unseen
// (Default_Ignorable_Code_Point), such as variation selectors and the
// combining grapheme joiner. Not the invisible letters, the Hangul fillers,
// which still count as letters.
const INVISIBLE = /(?!\p{L})[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

// The code settings the threat model allows (USE-119). A code lives exactly
// 10 minutes: long enough for a slow email, short enough that one left
// unused stops working soon (threat 35). Exactly, not a range, because the
// sweep of unclaimed sign-ups and the code step's words count on it (USE-106,
// supabase/migrations/20261216100000_sign_ups.sql; src/lib/auth/config.test.ts
// holds them together). The interval is at least a minute, so a stranger
// replaces a code at most once a minute, and never longer than a code lives,
// so nobody waits for a code that has already expired (threat 36). The
// hourly allowance is at most the mail provider's 100 a day.
export const CODE_LIFETIME_S = 600;
const MIN_INTERVAL = 60;
const MAX_EMAILS_AN_HOUR = 100;

// Values the script does not set but the README's table asks for. Shown next
// to what the project holds, so a dashboard setting that was missed stands out.
const DASHBOARD = [
  // Stays on for good, also once sign-ups open (USE-106, decision 135): the
  // app's server makes every new account after its own checks, and the
  // account API works with this on. Off, anyone holding the public key could
  // make an account past the app's switch, bot check and cap.
  ["disable_signup", true],
  ["external_anonymous_users_enabled", false],
  ["external_email_enabled", true],
  ["mailer_autoconfirm", false],
  ["mailer_secure_email_change_enabled", true],
  ["security_update_password_require_reauthentication", true],
  ["password_min_length", 73],
  ["external_phone_enabled", false],
  ["hook_send_sms_enabled", true],
  ["mfa_totp_enroll_enabled", true],
  ["mfa_totp_verify_enabled", true],
  ["mfa_phone_enroll_enabled", false],
  ["mfa_phone_verify_enabled", false],
];
// Non-secret values shown as they are, with nothing to compare them with.
const SHOWN = ["site_url", "jwt_exp", "smtp_host", "smtp_port", "smtp_user", "smtp_admin_email", "smtp_sender_name", "external_google_enabled"];
// Shown only as "set" or "not set": the client ID is not secret but needs no
// printing, and the secret must never be printed.
const PRESENCE = ["external_google_client_id", "external_google_secret", "security_captcha_secret"];
// The sign-in service's CAPTCHA (USE-103), turned on in the dashboard only.
const CAPTCHA_PROVIDER = "turnstile";
// The function the Custom Access Token hook runs (USE-409), as Supabase stores
// it: from supabase/migrations/20261224000000_short_session.sql, and on in
// supabase/config.toml (src/lib/auth/config.test.ts holds the two together).
export const SESSION_HOOK = "pg-functions://postgres/private/short_session";
// Where Supabase sends the browser back after Google (src/lib/auth/routes.ts).
export const GOOGLE_CALLBACK_PATH = "/sign-in/google/callback";

/**
 * The sections of a TOML file, as plain objects of their string, number and
 * boolean keys. Enough for supabase/config.toml; arrays and tables inside
 * values are skipped.
 *
 * @param {string} text
 * @returns {Record<string, Record<string, string | number | boolean>>}
 */
export function parseToml(text) {
  /** @type {Record<string, Record<string, string | number | boolean>>} */
  const sections = { "": {} };
  let current = sections[""];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      current = sections[header[1]] ??= {};
      continue;
    }
    const pair = /^([A-Za-z0-9_]+)\s*=\s*(.+?)\s*(#.*)?$/.exec(line);
    if (!pair) continue;
    const value = pair[2];
    if (/^"([^"\\]*)"$/.test(value)) current[pair[1]] = value.slice(1, -1);
    else if (value === "true" || value === "false") current[pair[1]] = value === "true";
    else if (/^-?\d+$/.test(value)) current[pair[1]] = Number(value);
  }
  return sections;
}

/** "3600s" or 3600 as seconds. */
function seconds(value, name) {
  const match = /^(\d+)s?$/.exec(String(value ?? ""));
  if (!match) throw new Error(`supabase/config.toml has no usable ${name}.`);
  return Number(match[1]);
}

function required(section, key, where) {
  const value = section?.[key];
  if (typeof value !== "string" || value === "") throw new Error(`supabase/config.toml has no ${key} in [${where}].`);
  return value;
}

/** The body of a template, from supabase/templates/, whichever folder config.toml counts from. */
function templateBody(root, contentPath) {
  return readFileSync(path.join(root, "supabase", "templates", path.basename(contentPath)), "utf8");
}

/**
 * The PATCH body, built from supabase/config.toml and supabase/templates/.
 *
 * @param {string} root
 * @returns {Record<string, string | number | boolean>}
 */
export function buildPayload(root) {
  const config = parseToml(readFileSync(path.join(root, "supabase", "config.toml"), "utf8"));
  const email = config["auth.email"];
  /** @type {Record<string, string | number | boolean>} */
  const payload = {
    smtp_max_frequency: seconds(email?.max_frequency, "max_frequency"),
    mailer_otp_exp: seconds(email?.otp_expiry, "otp_expiry"),
    mailer_otp_length: Number(email?.otp_length),
    // Has no effect on the local stack, which has no mail provider of its own.
    rate_limit_email_sent: Number(config["auth.rate_limit"]?.email_sent),
    rate_limit_verify: VERIFY_PER_5_MINUTES,
    rate_limit_otp: OTP_PER_5_MINUTES,
    rate_limit_token_refresh: TOKEN_REFRESH_PER_5_MINUTES,
    // USE-119, threat 200. Off on every project, Google or not.
    external_google_skip_nonce_check: false,
    security_manual_linking_enabled: false,
  };
  for (const name of TEMPLATES) {
    const where = `auth.email.template.${name}`;
    const section = config[where];
    payload[`mailer_subjects_${name}`] = required(section, "subject", where);
    payload[`mailer_templates_${name}_content`] = templateBody(root, required(section, "content_path", where));
  }
  for (const name of NOTIFICATIONS) {
    const where = `auth.email.notification.${name}`;
    const section = config[where];
    // On for every notification on the hosted project. The local stack keeps
    // the authenticator-app ones off because it has no mail provider of its
    // own; a hosted project must have one (decision 79).
    payload[`mailer_notifications_${name}_enabled`] = true;
    payload[`mailer_subjects_${name}_notification`] = required(section, "subject", where);
    payload[`mailer_templates_${name}_notification_content`] = templateBody(root, required(section, "content_path", where));
  }
  return payload;
}

/**
 * The tags of a template, each from its `<` to its `>`, and whether the last
 * one is left open: its `>`, or the closing quote of one of its attributes,
 * never comes. As for the sign-in service's parser, a `>` inside quotes does
 * not end a tag. A template left open is one that parser can't render, so the
 * service would send no email at all.
 *
 * @param {string} html
 */
function tagsOf(html) {
  const tags = [];
  for (let start = html.indexOf("<"); start !== -1; ) {
    let quote = "";
    let end = start + 1;
    for (; end < html.length; end += 1) {
      const char = html[end];
      if (quote !== "") {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'") quote = char;
      else if (char === ">") break;
    }
    if (end === html.length) return { tags, open: true };
    tags.push(html.slice(start, end + 1));
    start = html.indexOf("<", end + 1);
  }
  return { tags, open: false };
}

/**
 * Plain text as a mail app shows it: the invisible characters (`INVISIBLE`)
 * gone, and compatibility forms folded, so a full-width dot is a dot. An app
 * that looks for links might skip what is invisible, so the checks do too.
 *
 * @param {string} text
 */
function shownPlain(text) {
  return text.replace(INVISIBLE, "").normalize("NFKC");
}

/**
 * The words of a template as a mail app shows them, for the checks on links
 * and addresses: each paragraph apart, bold run into the words around it, and
 * the code's separators gone, then read as `shownPlain` reads plain text.
 *
 * @param {string} html
 */
function shownText(html) {
  return shownPlain(html.replace(/<\/?strong>/g, "").replace(/<[^>]*>/g, " ").replaceAll(SEPARATOR, ""));
}

// A dot as a web address reads one: "." or the ideographic full stop "\u3002",
// which UTS #46, and so a browser, makes a dot in a name (USE-268). The text
// is NFKC by now, so the full-width "\uff0e" is "." and the half-width
// "\uff61" is "\u3002".
const DOT = "[.\u3002]";
const NAME = new RegExp(`[\\p{L}\\p{N}\\p{M}]${DOT}\\p{L}`, "u");
const NUMBERS = new RegExp(`\\p{N}+(?:${DOT}\\p{N}+){3}`, "u");

/**
 * Whether text a mail app shows looks like a web address or domain name, which
 * the app may make a link: a dot between a letter, digit or mark and a
 * letter, with no space, or four numbers joined by dots. See `looksLikeAddress`.
 *
 * @param {string} text
 */
function addressIn(text) {
  return NAME.test(text) || NUMBERS.test(text);
}

/**
 * Whether a template holds text that looks like a web address or domain name,
 * which a mail app may make a link, such as `evil.example.com`,
 * `WWW.example.org` or `203.0.113.7`: a dot between a letter, digit or mark
 * and a letter, with no space, in any case, or four numbers joined by dots,
 * as an address of numbers is written. A sentence's end, "sent. A new code",
 * has a space, and a number, "1.5", or a version, "2.0.1", has fewer than
 * four. A digit before the dot counts, because a name such as
 * `tracker9.example` ends in one. So "e.g." counts too, and the emails' words
 * avoid it.
 *
 * @param {string} html
 */
export function looksLikeAddress(html) {
  return addressIn(shownText(html));
}

// The address check's reason, a template's and a subject's alike.
const ADDRESS = "holds text that looks like a web address or domain name, which a mail app may make a link.";

/**
 * The link markers in an email's template or subject, in any case: as
 * written, or in any of the ways a mail app may show it (`views`).
 *
 * @param {string} written
 * @param {string[]} views
 * @returns {string[]}
 */
function markerProblems(written, views) {
  const problems = [];
  const lower = written.toLowerCase();
  const shown = views.map((view) => view.toLowerCase());
  for (const marker of LINK_MARKERS) {
    const sought = marker.toLowerCase();
    if (lower.includes(sought)) problems.push(`contains "${marker}": no email may carry a link.`);
    // Split by markup or an invisible character, or written in full-width
    // letters: what the reader sees is a link all the same.
    else if (shown.some((view) => view.includes(sought))) problems.push(`holds "${marker}" in the text a mail app shows: no email may carry a link.`);
  }
  return problems;
}

/**
 * What is wrong with a template, as fixed reasons that never quote it: a link
 * marker, in the template or in the text a mail app shows (USE-170, USE-171),
 * and markup outside what today's templates use (USE-171). Defence in depth:
 * `pnpm check` holds the repository's templates to their design
 * (src/lib/auth/config.test.ts, which runs these checks too), and this is the
 * last check before the emails reach real inboxes.
 *
 * @param {string} html
 * @returns {string[]}
 */
export function markupProblems(html) {
  const problems = markerProblems(html, [shownText(html)]);
  const { tags, open } = tagsOf(html);
  const outside = tags.filter((tag) => !ALLOWED_TAGS.includes(tag));
  // An allowed tag's name with something after it: an attribute, or a style
  // other than the code's, such as `<p background="//…">`.
  const withAttribute = (tag) => /^<(p|strong)\s+[^\s>]/.test(tag);
  if (outside.some((tag) => !withAttribute(tag))) {
    problems.push("holds a tag outside the allowed set: <p>, <strong> and the code's paragraph, each written as in today's templates.");
  }
  if (outside.some(withAttribute)) problems.push("holds an attribute outside the allowed set: the code paragraph's style, exactly as designed, is the only one.");
  if (open) problems.push("leaves a tag or an attribute's quote open, so the sign-in service could not render it and would send no email.");
  if (/&(?!zwnj;)[#A-Za-z]/.test(html)) problems.push("holds a character reference other than the code's &zwnj;, which could spell out what the other checks look for.");
  if (looksLikeAddress(html)) problems.push(ADDRESS);
  return problems;
}

/**
 * What is wrong with an email's subject, as fixed reasons that never quote it
 * (USE-223). The sign-in service runs a subject as a template too, and inbox
 * lists and lock screens show it, so a subject is held to the template's
 * checks on actions, links and addresses. A mail app shows a subject as plain
 * text, so the checks on tags, attributes and character references don't
 * apply. It does decode an encoded word (RFC 2047) in a subject, which could
 * spell out what the other checks look for, so a subject may hold none.
 *
 * @param {string} subject
 * @returns {string[]}
 */
export function subjectProblems(subject) {
  const problems = [];
  // `{{ .Token }}` would put the code, and `{{ .ConfirmationURL }}` a working
  // sign-in link, where anyone who sees the phone can read it.
  if (subject.includes("{{")) {
    problems.push('holds "{{", the start of a template action, and no subject may: it could put the code or a sign-in link where inbox lists and lock screens show it.');
  }
  // A mail app would show `=?utf-8?q?=68ttps=3A=2F=2F…?=` decoded, as a link.
  if (subject.includes("=?")) {
    problems.push('holds "=?", the start of an encoded word, which a mail app decodes, so it could spell out what the other checks look for.');
  }
  // As a mail app shows a subject, and as the checks read a template's words,
  // so whatever they find in a template they find here too, and a name
  // between angle brackets, which a subject shows, is not taken out as a tag.
  const views = [shownPlain(subject), shownText(subject)];
  problems.push(...markerProblems(subject, views));
  if (views.some(addressIn)) problems.push(ADDRESS);
  return problems;
}

/** What is wrong with a payload, as messages that name a setting, never a body or a subject. */
export function payloadProblems(payload) {
  const problems = [];
  if (payload.mailer_otp_length !== CODE_LENGTH) {
    problems.push(`mailer_otp_length must be ${CODE_LENGTH}, the length the sign-in screen asks for (threat 147).`);
  }
  const lifetime = payload.mailer_otp_exp;
  if (lifetime !== CODE_LIFETIME_S) {
    problems.push(`mailer_otp_exp must be ${CODE_LIFETIME_S} seconds, the lifetime the sign-up sweep and the code step count on (threat 35).`);
  }
  const interval = payload.smtp_max_frequency;
  if (!Number.isInteger(interval) || interval < MIN_INTERVAL || !(interval <= lifetime)) {
    problems.push(`smtp_max_frequency must be at least ${MIN_INTERVAL} seconds and no more than mailer_otp_exp (threat 36).`);
  }
  const hourly = payload.rate_limit_email_sent;
  if (!Number.isInteger(hourly) || hourly < 1 || hourly > MAX_EMAILS_AN_HOUR) {
    problems.push(`rate_limit_email_sent must be 1 to ${MAX_EMAILS_AN_HOUR} (threat 149).`);
  }
  const otp = payload.rate_limit_otp;
  if (!Number.isInteger(otp) || otp < 1 || otp > MAX_OTP_PER_5_MINUTES) {
    problems.push(`rate_limit_otp must be 1 to ${MAX_OTP_PER_5_MINUTES} code requests per network address in 5 minutes (threat 230).`);
  }
  const refresh = payload.rate_limit_token_refresh;
  if (refresh !== COUNTED_TOKEN_REFRESH_PER_5_MINUTES) {
    problems.push(`rate_limit_token_refresh must be exactly ${COUNTED_TOKEN_REFRESH_PER_5_MINUTES} session refreshes per network address in 5 minutes, because other limits are worked out with that number (threats 253, 294 and 295).`);
  }
  for (const [key, value] of Object.entries(payload)) {
    if (key.startsWith("mailer_subjects_")) {
      if (typeof value !== "string" || value.trim() === "") problems.push(`${key} is empty.`);
      else for (const reason of subjectProblems(value)) problems.push(`${key} ${reason}`);
      continue;
    }
    if (!key.endsWith("_content")) continue;
    if (typeof value !== "string" || value.trim() === "") {
      problems.push(`${key} is empty.`);
      continue;
    }
    // Only the code's markup may run in a template. Any other action could
    // drop or cut the code, or print a link the checks below can't see; and a
    // template the service can't parse is replaced by its default, which
    // holds a link (threat 243).
    if (WITH_CODE.has(key)) {
      const around = value.split(CODE_MARKUP);
      if (around.length !== 2) problems.push(`${key} does not hold the code's markup exactly once.`);
      else if (around.join("").includes("{{")) problems.push(`${key} holds a template action besides the code's markup.`);
    } else if (value.includes(".Token")) {
      problems.push(`${key} carries a code, and only the sign-in and reset emails may.`);
    } else if (value.includes("{{")) {
      problems.push(`${key} holds a template action, and only the code emails may, for the code alone.`);
    }
    for (const reason of markupProblems(value)) problems.push(`${key} ${reason}`);
  }
  return problems;
}

function show(value) {
  return value === undefined ? "not in the reply" : JSON.stringify(value);
}

/**
 * The lines to print for a read-back, and the settings the script sent that
 * did not come back as sent. Template bodies are compared, never printed.
 */
export function readBack(config, payload) {
  const lines = [];
  const mismatches = [];
  for (const [key, sent] of Object.entries(payload)) {
    const held = config[key];
    // A body may come back with its final newline trimmed; that is the same email.
    const same = key.endsWith("_content") ? typeof held === "string" && held.trimEnd() === sent.trimEnd() : held === sent;
    if (!same) mismatches.push(key);
    if (key.endsWith("_content")) lines.push(`  ${key}: ${same ? "as in the repository" : "DIFFERS from the repository"}`);
    else lines.push(`  ${key}: ${show(config[key])}${same ? "" : `  DIFFERS, sent ${JSON.stringify(sent)}`}`);
  }
  lines.push("Set in the dashboard (README table):");
  for (const [key, expected] of DASHBOARD) {
    const value = config[key];
    // A setting the reply leaves out, or holds as null, may still be set as
    // asked, so it is not marked: the deployer checks it in the dashboard instead.
    if (value === undefined || value === null) lines.push(`  ${key}: unknown`);
    else lines.push(`  ${key}: ${show(value)}${value === expected ? "" : `  <- the README asks for ${JSON.stringify(expected)}`}`);
  }
  for (const key of SHOWN) lines.push(`  ${key}: ${show(config[key])}`);
  for (const key of PRESENCE) lines.push(`  ${key}: ${config[key] === undefined ? "not in the reply" : typeof config[key] === "string" && config[key] !== "" ? "set" : "not set"}`);
  // The CAPTCHA is not sent either. Off is shown with a reminder and does not
  // fail the run: it is turned on in its own owner step, after the app sends
  // tokens. On with any provider but Turnstile fails it, because the app's
  // pages send Turnstile tokens only, so every code request would be refused.
  const captchaOn = config.security_captcha_enabled === true;
  const provider = config.security_captcha_provider;
  const wrongProvider = captchaOn && provider !== CAPTCHA_PROVIDER;
  const offNote = config.security_captcha_enabled === false ? "  <- turn on before sign-ups open (USE-113)" : "";
  lines.push(`  security_captcha_enabled: ${show(config.security_captcha_enabled)}${offNote}`);
  lines.push(`  security_captcha_provider: ${show(provider)}${wrongProvider ? `  <- the README asks for ${JSON.stringify(CAPTCHA_PROVIDER)}` : ""}`);
  if (wrongProvider) mismatches.push("security_captcha_provider");
  // The Custom Access Token hook is not sent either. Not on, which Supabase
  // may give as null, is marked and does not fail the run: it is turned on in
  // its own owner step, after the migrations. On with any function but this
  // one fails it, because while the hook's function is missing or fails,
  // nobody can sign in.
  const hookOn = config.hook_custom_access_token_enabled;
  const hookNames = config.hook_custom_access_token_uri;
  const wrongHook = hookOn === true && hookNames !== SESSION_HOOK;
  lines.push(`  hook_custom_access_token_enabled: ${show(hookOn)}${hookOn === true || hookOn === undefined ? "" : "  <- the README asks for true"}`);
  lines.push(`  hook_custom_access_token_uri: ${show(hookNames)}${wrongHook ? `  <- the README asks for ${JSON.stringify(SESSION_HOOK)}` : ""}`);
  if (wrongHook) mismatches.push("hook_custom_access_token_uri");
  // The redirect URL is not sent, but a wrong one fails the run like a value
  // that did not read back (QA on PR #117): a wildcard always, and anything
  // but the callback once the Site URL is the app's https address.
  const redirect = expectedRedirect(config.site_url);
  const held = config.uri_allow_list;
  const wrong = redirect !== null && held !== redirect;
  const wildcard = typeof held === "string" && held.includes("*");
  const asked = wrong ? `  <- the README asks for ${JSON.stringify(redirect)}` : "";
  lines.push(`  uri_allow_list: ${show(held)}${asked}${wildcard ? "  <- never a wildcard (threat 38)" : ""}`);
  if (wrong || wildcard) mismatches.push("uri_allow_list");
  return { lines, mismatches };
}

/**
 * The one redirect URL "Continue with Google" needs: the callback on the
 * Site URL's own address. Null when the Site URL is not an https address yet
 * (before README step B5).
 */
export function expectedRedirect(siteUrl) {
  if (typeof siteUrl !== "string") return null;
  try {
    const url = new URL(siteUrl);
    return url.protocol === "https:" && url.username === "" && url.password === "" ? `${url.origin}${GOOGLE_CALLBACK_PATH}` : null;
  } catch {
    return null;
  }
}

/** A project ref: the 20 lower-case letters in https://<ref>.supabase.co. */
export function parseRef(raw) {
  return typeof raw === "string" && /^[a-z]{20}$/.test(raw) ? raw : null;
}

/**
 * The access token, and where it came from. `deps.stdin` is the text piped in,
 * or null when standard input is a terminal.
 */
export function readToken({ stdin, platform, paste }) {
  let token = (stdin ?? "").replace(/\s+/g, "");
  let source = "stdin";
  if (token === "") {
    if (platform !== "darwin") return { error: "No access token on standard input. Pipe it in; see the top of scripts/hosted-auth.mjs." };
    token = paste().replace(/\s+/g, "");
    source = "clipboard";
  }
  // Printable ASCII only, so it cannot break the Authorization header.
  if (token.length < 20 || !/^[\x21-\x7e]+$/.test(token)) {
    const where = source === "stdin" ? "No access token on the standard input. Pipe in the whole token." : "No access token on the clipboard. Copy the token first.";
    return { error: where, source };
  }
  if (!token.startsWith(TOKEN_PREFIX)) {
    const where = source === "stdin" ? "standard input" : "clipboard";
    return { error: `What is on the ${where} is not a Supabase personal access token, which starts with ${TOKEN_PREFIX}. Nothing was sent.`, source };
  }
  return { token, source };
}

/** The message of an error reply, short. The reply to a refused call carries no settings. */
export function apiError(text) {
  try {
    const body = JSON.parse(text);
    const parts = ["message", "msg", "error", "code", "error_code"]
      .filter((key) => typeof body?.[key] === "string" || typeof body?.[key] === "number")
      .map((key) => `${key}: ${body[key]}`);
    if (parts.length > 0) return parts.join(", ").slice(0, 500);
  } catch {
    // Not JSON: fall through to the start of the text.
  }
  return text.slice(0, 300);
}

async function readStdin() {
  if (process.stdin.isTTY) return null;
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

async function call(ref, token, init = {}) {
  return fetch(`${API}/${ref}/config/auth`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...init.headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/**
 * The script. `stdin` and `platform` can be replaced so that tests reach the
 * clipboard path on any system; the clipboard itself is always pbpaste and
 * pbcopy, found on PATH. `root`, the folder that holds supabase/, can be too,
 * so that a test can give it an email it must refuse.
 */
export async function main(argv = process.argv.slice(2), { stdin = readStdin, platform = process.platform, root = path.join(import.meta.dirname, "..") } = {}) {
  const ref = parseRef(argv[0]);
  if (!ref || argv.length !== 1) {
    console.error(USAGE);
    return 1;
  }

  const payload = buildPayload(root);
  const problems = payloadProblems(payload);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error("Nothing was sent.");
    return 1;
  }

  const read = readToken({
    stdin: await stdin(),
    platform,
    paste: () => execFileSync("pbpaste", { encoding: "utf8" }),
  });
  if (read.source === "clipboard") {
    execFileSync("pbcopy", { input: "" });
    console.log("Clipboard cleared.");
  }
  const remind = () => {
    if (read.token) console.log("Delete the access token in the Supabase dashboard now.");
  };
  // Ctrl-C skips the finally below, and the reminder with it.
  const onInterrupt = () => {
    console.log("Stopped.");
    remind();
    process.exit(130);
  };
  process.once("SIGINT", onInterrupt);
  try {
    if (read.error) {
      console.error(read.error);
      return 1;
    }

    const patch = await call(ref, read.token, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    console.log(`PATCH status: ${patch.status}`);
    // A successful reply is the whole configuration, SMTP password included.
    const patchText = await patch.text();
    if (!patch.ok) {
      console.log(`Error: ${apiError(patchText)}`);
      return 1;
    }

    let waited = 0;
    let result;
    for (;;) {
      const get = await call(ref, read.token);
      const getText = await get.text();
      if (!get.ok) {
        console.log(`Read-back status: ${get.status}`);
        console.log(`Error: ${apiError(getText)}`);
        return 1;
      }
      let held;
      try {
        held = JSON.parse(getText);
      } catch {
        // The parser's own message quotes the text, which is the configuration.
        console.log("The read-back is not JSON.");
        return 1;
      }
      result = readBack(held, payload);
      // Only what was sent can still be on its way; a wrong redirect URL,
      // which is not sent, will not change by waiting.
      const pending = result.mismatches.filter((key) => Object.hasOwn(payload, key)).length;
      if (pending === 0) {
        if (waited > 0) console.log(`The change read back after ${waited} s.`);
        break;
      }
      if (waited >= READBACK_WAIT_S) {
        console.log(`Gave up waiting after ${READBACK_WAIT_S} s.`);
        break;
      }
      console.log(
        `Waiting for Supabase to apply the change: ${pending} setting(s) do not read back as sent yet. Reading again in ${READBACK_EVERY_S} s (${waited} of ${READBACK_WAIT_S} s waited).`,
      );
      await new Promise((resolve) => setTimeout(resolve, READBACK_EVERY_S * 1000));
      waited += READBACK_EVERY_S;
    }
    const { lines, mismatches } = result;
    console.log("Read back:");
    for (const line of lines) console.log(line);
    if (mismatches.length > 0) {
      console.log(`${mismatches.length} setting(s) did not read back as sent. Stop and tell the team (threats 36 and 148).`);
      if (mismatches.includes("uri_allow_list")) console.log("Redirect URLs must be exactly the Google callback on the Site URL's address, with no wildcard (README, step B5).");
      if (mismatches.includes("security_captcha_provider")) console.log("CAPTCHA protection must use Cloudflare Turnstile, with the same widget's secret as Vercel's (README, \"The security check\").");
      if (mismatches.includes("hook_custom_access_token_uri")) {
        console.log("The Custom Access Token hook is on and names another function than private.short_session. If that function is missing or fails, nobody can sign in. In the dashboard, under Authentication > Hooks, select schema private and function short_session, or turn the hook off with its switch, never with \"Delete hook\" (README, \"The session hook\").");
      }
      return 1;
    }
    console.log("Every setting the script sent reads back as sent.");
    return 0;
  } finally {
    process.off("SIGINT", onInterrupt);
    remind();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (error) {
    // A network or file error names no token: the token is only ever in a header.
    console.error(error instanceof Error ? `${error.name}: ${error.message}` : "Failed.");
    process.exitCode = 1;
  }
}
