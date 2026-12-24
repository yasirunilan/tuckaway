// The deployed sign-in page in a real browser, for `pnpm check:live
// https://<app>` (USE-186). The page is loaded once in headless Chrome
// (tests/built/chrome.ts): a new empty profile in a temporary folder that is
// removed afterwards, with no cookie, nothing typed and nothing signed in to.
// Every content security policy violation the page reports, or Chrome lists
// under Issues, fails the check. Only the app's host and the hosts the page's
// own policy lets it load from resolve in that Chrome, so it reaches nothing
// else, and never a Google service: the error page's own lookups are off too
// (PROFILE_PREFERENCES).
//
// A violation is named by its directive and the blocked address's origin and
// path alone: never a query string, a cookie or the page's text. A Chrome
// that can't be found or started, a page that doesn't load, a load that isn't
// answered by the address asked for with a 200 and no redirect, a tab that
// ends on another page, and a Chrome that doesn't refuse a string timer on the
// page (so its reports can't be relied on, as in
// tests/built/page-policy.test.ts) are a check not run, and the command fails
// on that too: it never passes a check it didn't run. Why it wasn't run is
// shown in the command's own words, never the page's. One run is one page
// load, with no retry.

import { hostAllowed, launchChrome, PageThrew } from "../tests/built/chrome.ts";

// The directives that say where a page may load from. Not form-action or
// frame-ancestors: nothing is loaded from those while the page loads.
const FETCH_DIRECTIVES = new Set([
  "default-src",
  "script-src",
  "script-src-elem",
  "script-src-attr",
  "style-src",
  "style-src-elem",
  "style-src-attr",
  "img-src",
  "connect-src",
  "font-src",
  "frame-src",
  "child-src",
  "worker-src",
  "media-src",
  "manifest-src",
  "object-src",
]);

// A source naming a host: an optional scheme, the host, an optional port and
// an optional path. Keywords ('self', nonces) and schemes alone (blob:) don't match.
const HOST_SOURCE = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^\s/:?#']+)(?::(?:\d{1,5}|\*))?(?:\/\S*)?$/i;

/**
 * The host names that `policy`, a page's Content-Security-Policy, lets it load
 * from, written out in it. A wildcard host, 'self', a scheme alone and
 * anything that isn't a plain host name are left out, and so is any of
 * Google's (`hostAllowed`): the policy comes from the server, so nothing in
 * it reaches Chrome's host rules unchecked.
 */
export function policyHosts(policy) {
  const hosts = new Set();
  for (const directive of String(policy ?? "").split(";")) {
    const [name = "", ...sources] = directive.trim().split(/\s+/);
    if (!FETCH_DIRECTIVES.has(name.toLowerCase())) continue;
    for (const source of sources) {
      const host = HOST_SOURCE.exec(source)?.[1]?.toLowerCase();
      if (host !== undefined && hostAllowed(host)) hosts.add(host);
    }
  }
  return [...hosts];
}

// What a page or Chrome may name in place of an address: inline, eval, data, blob, wasm-eval.
const KEYWORD = /^[a-z][a-z0-9-]{0,39}$/;
const DIRECTIVE = /^[a-z][a-z-]{0,39}$/;
const ISSUE_TYPE = /^k[A-Za-z]{1,60}$/;
const WEB = new Set(["http:", "https:", "ws:", "wss:"]);
const PATH_SHOWN = 200;

/**
 * A blocked address as a line may show it: a web address's origin and path,
 * any other address's scheme, or the word the browser gave in its place.
 * Never its query, its fragment, or a user name or password in it.
 */
export function shownAddress(raw) {
  const value = String(raw ?? "");
  if (value === "") return "";
  if (KEYWORD.test(value)) return value;
  let url;
  try {
    url = new URL(value);
  } catch {
    return "an address that can't be shown";
  }
  if (!WEB.has(url.protocol)) return url.protocol;
  const path = url.pathname.length > PATH_SHOWN ? `${url.pathname.slice(0, PATH_SHOWN)}…` : url.pathname;
  return `${url.origin}${path}`;
}

const shownDirective = (name) => (DIRECTIVE.test(String(name ?? "")) ? String(name) : "a directive that can't be shown");

/** One line for a violation the page reported, such as `img-src refused https://x.example/a.png`. */
export function describeReported(event) {
  return `${shownDirective(event.effectiveDirective)} refused ${shownAddress(event.blockedURI) || "something unnamed"}`;
}

/** One line for a violation Chrome listed, such as `script-src-elem refused (Chrome's kInlineViolation)`. */
export function describeListed(issue) {
  const blocked = shownAddress(issue.blockedURL);
  const type = ISSUE_TYPE.test(String(issue.type ?? "")) ? issue.type : "issue";
  return `${shownDirective(issue.directive)} refused ${blocked ? `${blocked} ` : ""}(Chrome's ${type})`;
}

/**
 * One line for each thing refused. Chrome lists under Issues what the page
 * also reports, so a listed one is shown only when no reported one has its
 * directive and address (an inline script's issue names no address); it
 * still shows what a page that reported nothing refused.
 */
export function violationLines({ events, issues }) {
  const reported = events.map((event) => ({ directive: shownDirective(event.effectiveDirective), address: shownAddress(event.blockedURI) }));
  const listedOnly = issues.filter((issue) => {
    const directive = shownDirective(issue.directive);
    const address = shownAddress(issue.blockedURL);
    return !reported.some((seen) => seen.directive === directive && (address === "" || address === seen.address));
  });
  return [...new Set([...events.map(describeReported), ...listedOnly.map(describeListed)])];
}

// Control and format characters, and line and paragraph breaks: a reason shows
// none, so nothing in it can move the terminal's cursor, colour or reorder its
// text, or start a line of its own.
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const REASON_SHOWN = 300;

/**
 * Why the check wasn't run, as a line may show it: the first line of what went
 * wrong, since the rest of a Chrome error can quote what the page reported,
 * with no control or format character, cut short. What the page's own script
 * threw is never shown: a page can make it say anything.
 */
export function notRun(error) {
  if (error instanceof PageThrew) return { ran: false, reason: "The page threw an error while Chrome checked it. What the page said isn't shown." };
  const said = String(error instanceof Error ? error.message : error).split("\n")[0].trim();
  const shown = [...said.replace(UNSHOWN, "?")].slice(0, REASON_SHOWN).join("");
  return { ran: false, reason: shown || "Chrome gave no reason." };
}

/** An address's origin and path, or "" for what isn't a web address. */
function originAndPath(raw) {
  try {
    const url = new URL(raw);
    return WEB.has(url.protocol) ? `${url.origin}${url.pathname}` : "";
  } catch {
    return "";
  }
}

/**
 * Why Chrome's load of `address` isn't the page to check, or null when it is:
 * Chrome's own network events (`answer`) must show the address asked for,
 * answered with a 200 and no redirect, and the tab must still be on it once
 * the page has loaded. A redirect to another site or a challenge, or an error
 * page, would otherwise be checked in the sign-in page's place.
 */
function notThePage(address, loaded) {
  const asked = originAndPath(address);
  const shown = shownAddress(address);
  const answer = loaded.answer;
  if (!answer) return `Chrome reported no answer to its load of ${shown}.`;
  if (answer.redirects > 0) return `Chrome's load of ${shown} was redirected, to ${shownAddress(answer.url) || "an address that can't be shown"}.`;
  if (originAndPath(answer.url) !== asked) return `Chrome's load of ${shown} was answered by ${shownAddress(answer.url) || "an address that can't be shown"}.`;
  if (answer.status !== 200) return `Chrome's load of ${shown} was answered with HTTP ${answer.status}, not 200.`;
  if (`${loaded.origin}${loaded.pathname}` !== asked) return `Chrome ended on another page than ${shown}.`;
  return null;
}

/**
 * Loads `address` once in Chrome and reads what the page's policy refused
 * while it loaded. `policy` is the page's Content-Security-Policy as the
 * server sent it: the address's host and the hosts it names resolve in
 * Chrome, and no other. `{ ran: true, violations }`, one line each, none
 * when the page kept to its policy; or `{ ran: false, reason }` when the
 * check could not be made. Chrome is always closed, and its profile removed,
 * before this returns.
 */
export async function checkPagePolicy(address, policy, launch = launchChrome) {
  const own = new URL(address).hostname;
  // Chrome would fail to look the page's host up, and show its error page in the sign-in page's place.
  if (!hostAllowed(own)) return { ran: false, reason: `Chrome can load the page only from a plain host name that isn't Google's, and ${own} isn't one.` };
  const hosts = [...new Set([own, ...policyHosts(policy)])];
  let chrome;
  try {
    chrome = await launch({ hosts });
  } catch (error) {
    return notRun(error);
  }
  try {
    const tab = await chrome.newTab();
    const loaded = await tab.open(address, { watchLate: true });
    const elsewhere = notThePage(address, loaded);
    if (elsewhere) return { ran: false, reason: elsewhere };
    // A browser that enforced nothing, or a listener that heard nothing,
    // would report no violation: a string timer must be refused and seen.
    const control = await tab.refuseStringTimer();
    const refused =
      !control.ran &&
      control.events.some((event) => event.effectiveDirective === "script-src" && event.blockedURI === "eval") &&
      control.issues.some((issue) => issue.type === "kEvalViolation");
    if (!refused) return { ran: false, reason: "Chrome did not refuse a string timer on the page and report it, so what it reported can't be relied on." };
    return { ran: true, violations: violationLines(loaded) };
  } catch (error) {
    return notRun(error);
  } finally {
    await chrome.close().catch(() => {});
  }
}
