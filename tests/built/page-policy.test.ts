import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "../db/helpers";
import { type Chrome, type ChromeTab, describeEvent, describeIssue, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// No page load of the built app causes a content security policy violation
// (USE-167, decision 170). Each page is loaded in the installed Chrome,
// headless with a new empty profile (./chrome.ts), once its scripts have run
// and React has taken it over. A row fails on any violation the page reports
// (`securitypolicyviolation`) or Chrome lists as an issue, named by directive,
// file, line and column. Once each page has loaded, Chrome is made to refuse
// a string timer on purpose, and the row fails unless the timer is refused and
// both reports see it: a browser that enforced nothing, or a listener that
// heard nothing, cannot pass. That control is asserted before the page's own
// reports, so a broken check is never read as a clean page or a page's
// violation. Only page loads are seen, not what a press or a later navigation
// runs. The security check is off, so Cloudflare's script is not loaded.
//
// The server is this file's own, with the run's made-up main key, so the
// account's items open and its picture is drawn: the shared app has another
// made-up key. Needs `pnpm build`, the local stack, and Google Chrome or
// Chromium (README, "Checks").

const local = inject("supabase");

const TITLE = "page-policy title";
const SHOWS_TITLE = `document.body.innerText.includes(${JSON.stringify(TITLE)})`;
// The picture's item page draws it from the image route, or from a blob: address after a failed load.
const PICTURE_DRAWN = `(document.querySelector('img[alt="Saved image"]')?.naturalWidth ?? 0) > 0`;

type Row = { page: string; signedIn: boolean; path: (user: TestUser) => string; until?: string };

// One row a page. The picture's item page is the one item page that loads an image.
const PAGES: Row[] = [
  { page: "sign-in, signed out", signedIn: false, path: () => "/sign-in" },
  { page: "home", signedIn: true, path: () => "/", until: SHOWS_TITLE },
  { page: "a link's item page", signedIn: true, path: (user) => `/items/${user.itemId}`, until: SHOWS_TITLE },
  { page: "a picture's item page", signedIn: true, path: (user) => `/items/${user.imageItemId}`, until: PICTURE_DRAWN },
  { page: "Settings", signedIn: true, path: () => "/settings" },
  { page: "the guide", signedIn: true, path: () => "/guide" },
];

let app: BuiltApp;
let user: SessionUser;
let chrome: Chrome;
let signedOut: ChromeTab;
let signedIn: ChromeTab;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  user = await signIn(await createUserWithData("page-policy"), { secure: true });
  await parkQueuedJobs(user);
  chrome = await launchChrome();
  console.info(`[page policy] ${chrome.version}`);
  signedOut = await chrome.newTab();
  signedIn = await chrome.newTab();
  await signedIn.setCookies(app.base, user.jar);
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  await deleteUser(user);
});

describe("a page load of the built app in Chrome", () => {
  it.each(PAGES)("$page: no policy violation, and a string timer is refused and reported", async ({ signedIn: asOwner, page, path, until }) => {
    const tab = asOwner ? signedIn : signedOut;
    const loaded = await tab.open(`${app.base}${path(user)}`, { until, watchLate: true });
    expect(loaded.pathname, `${page} was not drawn at its own address`).toBe(path(user));

    const control = await tab.refuseStringTimer();
    expect(control.ran, `${page}: the string timer ran`).toBe(false);
    expect(control.events.map((event) => `${event.effectiveDirective} ${event.blockedURI}`), `${page}: the page's reports of the refused timer`).toEqual(["script-src eval"]);
    expect(control.issues.map((issue) => issue.type), `${page}: Chrome's issues for the refused timer`).toEqual(["kEvalViolation"]);

    const errors = loaded.exceptions.length > 0 ? ` (the page's uncaught errors: ${loaded.exceptions.join("; ")})` : "";
    expect({ events: loaded.events.map(describeEvent), issues: loaded.issues.map(describeIssue) }, `${page}: violations while it loaded${errors}`).toEqual({ events: [], issues: [] });
  });

  // The check itself (USE-200): a violation that comes seconds after a page
  // has loaded, as one from a page's own late script would, is still caught.
  // Three seconds after the sign-in page's requests have settled, it is made
  // to refuse a string timer. The fixed half second the check once waited
  // missed it. Counted from there, where that half second began, the
  // violation comes after it however long the requests took (USE-259).
  it("catches a violation that comes three seconds after the page has loaded", async () => {
    const loaded = await signedOut.open(`${app.base}/sign-in`, { onceSettled: `setTimeout(() => setTimeout("window.__policyLateRan = true", 0), 3000)`, watchLate: true });
    const reported = [...loaded.events.map(describeEvent), ...loaded.issues.map(describeIssue)];
    expect(reported, "what a page's row is checked on").not.toEqual([]);
    expect(reported.join("\n")).toMatch(/eval/i);
  });
});
