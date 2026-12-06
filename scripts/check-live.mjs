// Checks a deployed copy of the app from the outside: that no secret is in
// anything a browser downloads, and which security headers the sign-in page
// carries. A deployer tool, run by hand after each deployment:
//
//   pnpm check:live https://<your-app>.vercel.app
//
// It reads the sign-in page and every script under /_next/static/ that the
// page links to, and searches them for:
//   - the fixed markers of a privileged Supabase key (`sb_secret_`, `service_role`);
//   - the values of SUPABASE_SECRET_KEY, CRON_SECRET, AI_DESCRIBE_API_KEY and
//     AI_EMBED_API_KEY, if they are set in this shell.
// It prints only "found" or "not found" for each name, never a value. Set the
// secrets in the shell for the one command, not in a file:
//
//   SUPABASE_SECRET_KEY=... CRON_SECRET=... pnpm check:live https://<your-app>.vercel.app
//
// It covers what a signed-out visitor downloads. The scripts of the pages
// behind sign-in (home, settings, an item) are named only in those pages, so
// they are not reached. Next.js inlines into scripts only settings whose names
// start with NEXT_PUBLIC_, and no secret has such a name, so a secret could
// reach them only through code that names its value directly.
//
// It sends only GET requests to the address given, and nothing else anywhere.
// Exit code 1 means something was found or a page could not be read.

const SECRET_NAMES = ["SUPABASE_SECRET_KEY", "CRON_SECRET", "AI_DESCRIBE_API_KEY", "AI_EMBED_API_KEY"];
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

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseAddress(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail("Usage: pnpm check:live https://<your-app>.vercel.app");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) fail("The address must start with https:// (http:// only for localhost).");
  return url.origin;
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

const args = process.argv.slice(2);
if (args.length !== 1) fail("Usage: pnpm check:live https://<your-app>.vercel.app");
const origin = parseAddress(args[0]);

let page;
try {
  page = await read(`${origin}/sign-in`);
} catch {
  fail(`Could not read ${origin}/sign-in.`);
}
if (page.response.status !== 200) fail(`${origin}/sign-in answered ${page.response.status}, not 200.`);

console.log(`Security headers of ${origin}/sign-in:`);
for (const name of HEADERS) {
  const value = page.response.headers.get(name);
  console.log(`  ${name}: ${value ?? "MISSING"}`);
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
console.log("The scripts of pages behind sign-in are not reached by this check.");
if (scripts.length === 0) console.log("No scripts were found on the page. That is unexpected: check the address.");

const contains = (needle) => bodies.some((body) => body.includes(needle));
let found = false;

console.log("\nIn what the browser downloads:");
for (const marker of MARKERS) {
  const hit = contains(marker);
  found ||= hit;
  console.log(`  ${marker}: ${hit ? "FOUND" : "not found"}`);
}
for (const name of SECRET_NAMES) {
  const value = process.env[name]?.trim();
  if (!value) {
    console.log(`  ${name}: not checked (not set in this shell)`);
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
if (unreadable > 0 || scripts.length === 0) fail("\nSome files could not be read, so the check is incomplete.");
console.log("\nNothing secret was found.");
