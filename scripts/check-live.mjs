// Checks that no secret is in anything a browser downloads. A deployer tool,
// run by hand. Two modes:
//
//   pnpm check:live https://<your-app>.vercel.app
//     A deployed copy, from the outside. It reads the sign-in page and every
//     script under /_next/static/ that the page links to, and prints the
//     security headers of the sign-in page. It covers only what a signed-out
//     visitor downloads: the scripts of the pages behind sign-in (home,
//     settings, an item) are named only in those pages, so they are not
//     reached. It reads them with GET requests only. Then it loads the
//     sign-in page once in headless Chrome, as a signed-out visitor's browser
//     would, and fails on any content security policy violation there
//     (USE-186, ./live-policy.mjs). Chrome is found as for `pnpm test:built`:
//     CHROME_PATH, or where it is usually installed.
//
//   pnpm check:live --local
//     A production build on this computer (`pnpm build` first, with the same
//     NEXT_PUBLIC_ settings as the deployment). It reads every file under
//     .next/static, which holds the scripts of every page, signed in or not,
//     and the pages Next.js prepared at build time (.html, .rsc and .body
//     files under .next/server/app). It sends nothing over the network.
//
// Both search for:
//   - the fixed markers of a privileged Supabase key (`sb_secret_`, `service_role`);
//   - the values of SUPABASE_SECRET_KEY, CRON_SECRET, AI_DESCRIBE_API_KEY,
//     AI_EMBED_API_KEY, CONTENT_KEY (the content main key, USE-134),
//     CONTENT_KEY_NEXT (the key replacing it, USE-142) and the backup's
//     BACKUP_DATABASE_URL, BACKUP_B2_KEY_ID, BACKUP_B2_KEY, BACKUP_B2_BUCKET
//     and BACKUP_HEALTHCHECK_URL (USE-47), if they are set in this shell.
//     Each may be given as the value alone or as its whole line as stored,
//     `NAME=value` (USE-153), and the next key also as the line its key file
//     holds it in, `CONTENT_KEY=…` (USE-160). These forms would be searched
//     for whole and never found, so they are not searched for, and the check
//     fails:
//       - a value of more than one line, such as both of the content key's
//         stored lines pasted together (USE-160);
//       - another setting's line, such as the check value's (USE-160);
//       - a line with `export ` in front, as a shell file writes it, for
//         every secret (USE-263);
//       - a value in single or double quotes, as env files often write it,
//         given alone or as the setting's line (`NAME="…"`), for every secret
//         (USE-263);
//       - a content key, either one, that isn't in a key's form, `k<id>.` and
//         43 characters, such as both of its stored lines joined by a space,
//         a tab or a U+2028 or U+2029 separator (USE-263).
// They print only "found" or "not found" for each name, never a value. Set the
// secrets in the shell for the one command, not in a file:
//
//   SUPABASE_SECRET_KEY=... CRON_SECRET=... pnpm check:live https://<your-app>.vercel.app
//
// Exit code 1 means a secret or a marker was found, a file could not be read,
// a setting was given in one of the forms above that aren't searched for, or
// (live mode) the sign-in page has no content security policy, no
// strict-transport-security header on an https address, or broke its policy
// in Chrome, or the check in Chrome could not be run.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { settingValue } from "./setting-value.mjs";

// This script reads CONTENT_KEY and CONTENT_KEY_NEXT only to search for their values. Besides it, only
// the script that makes the key may name it (eslint-rules/content-key-read.mjs).
const SECRET_NAMES = [
  "SUPABASE_SECRET_KEY",
  "CRON_SECRET",
  "AI_DESCRIBE_API_KEY",
  "AI_EMBED_API_KEY",
  "CONTENT_KEY",
  "CONTENT_KEY_NEXT",
  "BACKUP_DATABASE_URL",
  "BACKUP_B2_KEY_ID",
  "BACKUP_B2_KEY",
  "BACKUP_B2_BUCKET",
  "BACKUP_HEALTHCHECK_URL",
];
// A replacing key's file holds it as CONTENT_KEY=…, the name it takes once the
// owner switches (scripts/content-key.mjs), so that line is the next key's too.
const STORED_AS = { CONTENT_KEY_NEXT: ["CONTENT_KEY"] };
// Every setting whose line the owner keeps. A secret given as another one's
// line is refused, naming only that setting, never searched for whole.
const LINE_NAMES = [...SECRET_NAMES, "CONTENT_KEY_CHECK", "CONTENT_KEY_NEXT_CHECK"];
// The content keys' one form, as the app reads it (src/lib/crypto/main-key.ts):
// the key's id, k0 or k1 to k999 with no leading zero, a dot, and its 32
// bytes in 43 base64url characters.
const CONTENT_KEY_FORM = /^k(?:0|[1-9][0-9]{0,2})\.[A-Za-z0-9_-]{43}$/;
const CONTENT_KEYS = ["CONTENT_KEY", "CONTENT_KEY_NEXT"];
const MARKERS = ["sb_secret_", "service_role"];
const HEADERS = [
  "content-security-policy",
  "strict-transport-security",
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
  "permissions-policy",
];
const MAX_SCRIPTS = 300;
const TIMEOUT_MS = 15_000;
// A value shorter than this would match by chance, so it is not searched for.
const MIN_SECRET_LENGTH = 16;
const USAGE = "Usage: pnpm check:live https://<your-app>.vercel.app\n       pnpm check:live --local";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseAddress(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail(USAGE);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) fail("The address must start with https:// (http:// only for localhost).");
  return url;
}

async function read(url) {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { response, text: await response.text() };
}

/** The script addresses under /_next/static/ that a page names, on its own origin only. */
function scriptAddresses(html, origin) {
  const found = new Set();
  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    let url;
    try {
      url = new URL(match[1].replaceAll("&amp;", "&"), origin);
    } catch {
      continue;
    }
    if (url.origin === origin && url.pathname.startsWith("/_next/static/") && url.pathname.endsWith(".js")) found.add(url.href);
  }
  return [...found].slice(0, MAX_SCRIPTS);
}

/** Every file under a directory, or none if it does not exist. */
function filesUnder(directory, keep = () => true) {
  try {
    return readdirSync(directory, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && keep(entry.name))
      .map((entry) => path.join(entry.parentPath, entry.name));
  } catch {
    return [];
  }
}

/** Collects the bodies to search. Returns problems that make the check fail, besides findings. */
async function collectLive(raw) {
  const url = parseAddress(raw);
  const origin = url.origin;
  const problems = [];

  let page;
  try {
    page = await read(`${origin}/sign-in`);
  } catch {
    fail(`Could not read ${origin}/sign-in.`);
  }
  if (page.response.status !== 200) fail(`${origin}/sign-in answered ${page.response.status}, not 200.`);

  console.log(`Security headers of ${origin}/sign-in:`);
  for (const name of HEADERS) console.log(`  ${name}: ${page.response.headers.get(name) ?? "MISSING"}`);
  if (!page.response.headers.get("content-security-policy")) problems.push("The sign-in page has no content security policy.");
  if (url.protocol === "https:" && !page.response.headers.get("strict-transport-security")) {
    problems.push("The sign-in page has no strict-transport-security header.");
  }

  const scripts = scriptAddresses(page.text, origin);
  const bodies = [page.text];
  let unreadable = 0;
  for (const address of scripts) {
    try {
      const { response, text } = await read(address);
      if (response.status === 200) bodies.push(text);
      else unreadable += 1;
    } catch {
      unreadable += 1;
    }
  }
  console.log(`\nRead the sign-in page and ${scripts.length - unreadable} of ${scripts.length} scripts it links to.`);
  console.log("This covers only what a signed-out visitor downloads. For the scripts of the pages behind sign-in, use --local.");
  if (scripts.length === 0) problems.push("No scripts were found on the sign-in page. Check the address.");
  if (unreadable > 0) problems.push("Some scripts could not be read, so the check is incomplete.");

  // One load in Chrome, where only this host and the hosts the policy names
  // resolve. Imported here, so that --local loads nothing of the browser's.
  console.log("\nThe sign-in page in Chrome, under its content security policy:");
  const policy = page.response.headers.get("content-security-policy");
  if (!policy) {
    console.log("  NOT RUN (the page has no policy)");
  } else {
    const { checkPagePolicy } = await import("./live-policy.mjs");
    const checked = await checkPagePolicy(`${origin}/sign-in`, policy);
    if (!checked.ran) {
      console.log(`  NOT RUN: ${checked.reason}`);
      problems.push("The policy check in Chrome was not run, so it is not known whether the sign-in page keeps to its policy.");
    } else if (checked.violations.length > 0) {
      for (const line of checked.violations) console.log(`  VIOLATION: ${line}`);
      problems.push("Chrome refused something on the sign-in page under its content security policy.");
    } else {
      console.log("  no violation, in one load of the sign-in page");
    }
  }
  return { bodies, problems };
}

function collectLocal() {
  const root = path.join(process.cwd(), ".next");
  const files = [
    ...filesUnder(path.join(root, "static")),
    ...filesUnder(path.join(root, "server", "app"), (name) => /\.(html|rsc|body)$/.test(name)),
  ];
  const problems = [];
  if (filesUnder(path.join(root, "static")).length === 0) fail("No .next/static found. Run `pnpm build` first, in the repository root.");
  const bodies = [];
  let unreadable = 0;
  for (const file of files) {
    try {
      bodies.push(readFileSync(file, "utf8"));
    } catch {
      unreadable += 1;
    }
  }
  console.log(`Read ${bodies.length} of ${files.length} files under .next/static and the prepared pages in .next/server/app.`);
  if (unreadable > 0) problems.push("Some files could not be read, so the check is incomplete.");
  return { bodies, problems };
}

const args = process.argv.slice(2);
if (args.length !== 1) fail(USAGE);
const { bodies, problems } = args[0] === "--local" ? collectLocal() : await collectLive(args[0]);

const contains = (needle) => bodies.some((body) => body.includes(needle));
let found = false;

console.log("\nIn what the browser downloads:");
for (const marker of MARKERS) {
  const hit = contains(marker);
  found ||= hit;
  console.log(`  ${marker}: ${hit ? "FOUND" : "not found"}`);
}
for (const name of SECRET_NAMES) {
  const raw = (process.env[name] ?? "").trim();
  if (/[\r\n]/.test(raw)) {
    console.log(`  ${name}: NOT CHECKED (more than one line)`);
    problems.push(`${name} holds more than one line, so it was not searched for. Give it its one line, ${name}=…, or the value alone.`);
    continue;
  }
  // `export NAME=value` would be searched for whole. Its value may also be
  // quoted, as shell files often write it, so it is refused, not read.
  if (/^export\s/.test(raw)) {
    console.log(`  ${name}: NOT CHECKED (a line with export in front)`);
    problems.push(`${name} holds a line with export in front, as a shell file writes it, so it was not searched for. Give it its one line, ${name}=…, or the value alone.`);
    continue;
  }
  // A whole line pasted from a password manager is searched for as its value.
  const stored = [name, ...(STORED_AS[name] ?? [])].find((line) => raw.startsWith(`${line}=`));
  const other = stored ? undefined : LINE_NAMES.find((line) => raw.startsWith(`${line}=`));
  if (other) {
    console.log(`  ${name}: NOT CHECKED (the line of ${other})`);
    problems.push(`${name} holds the line of ${other}, so it was not searched for. Give it its own value.`);
    continue;
  }
  const value = settingValue(stored ?? name, raw);
  if (!value) {
    console.log(`  ${name}: not checked (not set in this shell)`);
    continue;
  }
  // No secret starts or ends with a quote: a value that does was copied with
  // the quotes an env file wrote around it, and would be searched for with them.
  if (/^["']|["']$/.test(value)) {
    console.log(`  ${name}: NOT CHECKED (in quotes)`);
    problems.push(`${name} is in quotes, so it was not searched for. Give it its one line, ${name}=…, or the value alone, without the quotes.`);
    continue;
  }
  // Anything else given as a content key, such as both of its lines joined by
  // a space, would be searched for whole and never found.
  if (CONTENT_KEYS.includes(name) && !CONTENT_KEY_FORM.test(value)) {
    console.log(`  ${name}: NOT CHECKED (not in a content key's form)`);
    problems.push(`${name} isn't in a content key's form, k<id>. and 43 characters, so it was not searched for. Give it its one line, ${name}=…, or the value alone, not both of the key's lines.`);
    continue;
  }
  if (value.length < MIN_SECRET_LENGTH) {
    console.log(`  ${name}: not checked (shorter than ${MIN_SECRET_LENGTH} characters)`);
    continue;
  }
  const hit = contains(value);
  found ||= hit;
  console.log(`  ${name}: ${hit ? "FOUND" : "not found"}`);
}

if (found) fail("\nA secret or a privileged-key marker is in a public file. Rotate that secret and redeploy.");
if (problems.length > 0) fail(`\n${problems.join("\n")}`);
console.log("\nNothing secret was found.");
