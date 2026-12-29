import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A delete whose answer comes after its page was left (USE-351;
// docs/DESIGN.md, "Delete an item", its answers, and "After deleting from a
// row"), in Chrome with the built app, on a phone with touch. The page tests
// say what each answer leads to; this has the real router keep the page, real
// page changes and Chrome's own `close` event. The delete's request is held
// in the page's own fetch. Needs `pnpm build`, the local stack, and Google
// Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

let app: BuiltApp;
let chrome: Chrome;
const accounts: SessionUser[] = [];

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the seeded item can be read on its page.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
}, 90_000);

// A Chrome for each case, as in row-reopen.test.ts.
beforeEach(async () => {
  chrome = await launchChrome();
}, 60_000);

afterEach(async () => {
  await chrome?.close();
});

afterAll(async () => {
  app?.stop();
  for (const account of accounts) await deleteUser(account);
  await sql.end();
});

async function account(name: string): Promise<SessionUser> {
  const made = await createUserWithData(`late-delete-${name}`);
  await parkQueuedJobs(made);
  const user = await signIn(made, { secure: true });
  accounts.push(user);
  return user;
}

// The page's own fetch, wrapped: each delete is held until the test lets it
// go, and every moment a sheet opens is noted, with whether a page change or
// a step's fade was still running.
const HOLD = `(() => {
  const original = window.fetch;
  const hold = (window.__hold = { held: [], opens: [] });
  window.fetch = function (input, init) {
    const method = String((init && init.method) || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "DELETE") return original.call(window, input, init);
    return new Promise((resolve, reject) => {
      hold.held.push((how) => {
        if (how === "send") original.call(window, input, init).then(resolve, reject);
        else resolve(new Response(JSON.stringify({ error: "session_busy" }), { status: 503, headers: { "content-type": "application/json", "retry-after": "60", "cache-control": "private, no-store", "x-tuckaway-busy": "1" } }));
        return true;
      });
    });
  };
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.target.tagName !== "DIALOG" || !record.target.open) continue;
      hold.opens.push({ change: Boolean(document.activeViewTransition), step: document.documentElement.hasAttribute("data-page-step"), path: location.pathname });
    }
  }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["open"] });
  return true;
})()`;

const ROW = (id: string) => `[...document.querySelectorAll('main li a[href="/items/${id}"]')].find((a) => a.checkVisibility())`;
const HOME_SHOWN = `location.pathname === "/" && [...document.querySelectorAll('main li a[href^="/items/"]')].some((a) => a.checkVisibility())`;
const SETTINGS_SHOWN = `location.pathname === "/settings" && [...document.querySelectorAll("h1")].some((h) => h.textContent.trim() === "Settings" && h.checkVisibility())`;
const OPEN_DIALOGS = `[...document.querySelectorAll("dialog")].filter((dialog) => dialog.open).length`;
const inSheet = (text: string) => `[...document.querySelectorAll("dialog[open] button")].find((button) => button.textContent.trim() === ${JSON.stringify(text)})`;
const BUSY_WORDS = `[...document.querySelectorAll("dialog[open] [role=alert]")].some((each) => each.textContent.includes("It is still saved. Tuckaway is busy"))`;
const DELETED_SAID = `[...document.querySelectorAll('main [role="status"]')].some((each) => each.checkVisibility() && each.textContent.trim() === "Item deleted.")`;
const FOCUSED = `(() => {
  const element = document.activeElement;
  if (!element || element === document.body) return "the page itself";
  return (element.closest("dialog") ? "sheet " : "page ") + (element.getAttribute("href") ?? element.textContent.trim());
})()`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const release = (tab: ChromeTab, how: "send" | "busy") => tab.run(`window.__hold.held.shift()(${JSON.stringify(how)})`);

/** A tab the size of a phone with a touch screen, motion on, signed in as `user`, on `path`. */
async function phone(user: SessionUser, path: string, until: string): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await tab.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  await tab.setCookies(app.base, user.jar);
  const report = await tab.open(`${app.base}${path}`, { until });
  expect([...report.events, ...report.issues]).toEqual([]);
  await tab.run(HOLD);
  return tab;
}

/** "Delete" in the open confirmation: it is held on its way. */
async function confirm(tab: ChromeTab) {
  await tab.waitFor(`${OPEN_DIALOGS} === 1 && Boolean(${inSheet("Delete")})`, "the confirmation");
  await sleep(400);
  await tab.run(`(${inSheet("Delete")}.click(), true)`);
  await tab.waitFor(`Boolean(${inSheet("Deleting…")}) && window.__hold.held.length === 1`, "Deleting…, held");
}

/** One step through history, to where `shown` holds, and the page change over. */
async function step(tab: ChromeTab, by: "back" | "forward", shown: string) {
  await tab.run(`(history.${by}(), true)`);
  await tab.waitFor(shown, `the page ${by}`);
  await sleep(600);
}

/** Home after Settings in one history, and the delete of the account's row sent from its Delete, then Back to Settings. */
async function leaveHomeDeleting(user: SessionUser): Promise<ChromeTab> {
  const tab = await phone(user, "/settings", SETTINGS_SHOWN);
  await tab.run(`([...document.querySelectorAll('header a[href="/"]')].find((a) => a.checkVisibility()).click(), true)`);
  await tab.waitFor(HOME_SHOWN, "home");
  await sleep(600);
  await tab.run(`(window.__kept = ${ROW(user.itemId)}.closest("main"), ${ROW(user.itemId)}.closest("li").querySelector("[data-row-delete]").click(), true)`);
  await confirm(tab);
  await step(tab, "back", SETTINGS_SHOWN);
  expect(await tab.run(OPEN_DIALOGS)).toBe(0);
  await tab.run(`(window.__hold.opens.length = 0, true)`);
  return tab;
}

it("an item page's delete still out, opened again from its row: the confirmation opens by itself on Deleting… once the change has ended, and a failure that lands while home shows opens it with the words", async () => {
  const user = await account("item");
  const tab = await phone(user, "/", `Boolean(${ROW(user.itemId)})`);
  const itemShown = `location.pathname === "/items/${user.itemId}" && [...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility() && h.getAttribute("tabindex") === "-1")`;
  await tab.run(`(${ROW(user.itemId)}.click(), true)`);
  await tab.waitFor(itemShown, "the item page");
  await sleep(400);
  await tab.run(`([...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Delete item" && button.checkVisibility()).click(), true)`);
  await confirm(tab);
  await step(tab, "back", HOME_SHOWN);
  expect(await tab.run(OPEN_DIALOGS)).toBe(0);
  await tab.run(`(window.__hold.opens.length = 0, true)`);

  await tab.run(`(${ROW(user.itemId)}.click(), true)`);
  await tab.waitFor(`location.pathname === "/items/${user.itemId}" && ${OPEN_DIALOGS} === 1`, "the confirmation opened by itself");
  await sleep(300);
  expect(await tab.run(`({ opens: window.__hold.opens, focused: ${FOCUSED} })`)).toEqual({
    opens: [{ change: false, step: false, path: `/items/${user.itemId}` }],
    focused: "sheet Deleting…",
  });

  await step(tab, "back", HOME_SHOWN);
  await release(tab, "busy");
  await sleep(1_000);
  expect(await tab.run(OPEN_DIALOGS)).toBe(0);
  await step(tab, "forward", itemShown);
  await tab.waitFor(BUSY_WORDS, "the failure's words");
  expect(await tab.run(FOCUSED)).toBe("sheet Cancel");
}, 90_000);

it("a row's delete still out, home shown again by Forward: the confirmation opens by itself on Deleting…, and a failure that lands while home is hidden opens it with the words, the row still there", async () => {
  const user = await account("row-busy");
  const tab = await leaveHomeDeleting(user);
  await step(tab, "forward", HOME_SHOWN);
  await tab.waitFor(`${OPEN_DIALOGS} === 1`, "the confirmation opened by itself");
  await sleep(300);
  expect(await tab.run(`({ kept: window.__kept.checkVisibility(), opens: window.__hold.opens, focused: ${FOCUSED} })`)).toEqual({
    kept: true,
    opens: [{ change: false, step: false, path: "/" }],
    focused: "sheet Deleting…",
  });

  await step(tab, "back", SETTINGS_SHOWN);
  await release(tab, "busy");
  await sleep(1_000);
  expect(await tab.run(OPEN_DIALOGS)).toBe(0);
  await step(tab, "forward", HOME_SHOWN);
  await tab.waitFor(BUSY_WORDS, "the failure's words");
  expect(await tab.run(`({ focused: ${FOCUSED}, row: Boolean(${ROW(user.itemId)}) })`)).toEqual({ focused: "sheet Cancel", row: true });
}, 90_000);

it("a row's delete that lands while home is hidden: once home is shown the row is gone, focus is on the row in its place, and Item deleted. is said", async () => {
  const user = await account("row-deleted");
  const tab = await leaveHomeDeleting(user);
  const beforeAway = await tab.run(FOCUSED);
  await release(tab, "send");
  await sleep(1_500);
  expect(await tab.run(`({ focused: ${FOCUSED}, path: location.pathname })`)).toEqual({ focused: beforeAway, path: "/settings" });

  await step(tab, "forward", HOME_SHOWN);
  await tab.waitFor(DELETED_SAID, "Item deleted.");
  const seen = (await tab.run(`({
    kept: window.__kept.checkVisibility(),
    row: Boolean(${ROW(user.itemId)}),
    first: [...document.querySelectorAll('main li a[href^="/items/"]')].find((a) => a.checkVisibility()).getAttribute("href"),
    focused: ${FOCUSED},
    dialogs: ${OPEN_DIALOGS},
  })`)) as { kept: boolean; row: boolean; first: string; focused: string; dialogs: number };
  expect(seen).toEqual({ kept: true, row: false, first: seen.first, focused: `page ${seen.first}`, dialogs: 0 });
}, 90_000);

it("an item page's delete still out, its item found unreadable as its row opens it again: the confirmation stays open on Deleting…, shows the failure, and the next delete goes through (USE-376)", async () => {
  const user = await account("unreadable");
  const tab = await phone(user, "/", `Boolean(${ROW(user.itemId)})`);
  await tab.run(`(${ROW(user.itemId)}.click(), true)`);
  await tab.waitFor(`location.pathname === "/items/${user.itemId}" && [...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility() && h.getAttribute("tabindex") === "-1")`, "the item page");
  await sleep(400);
  await tab.run(`([...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Delete item" && button.checkVisibility()).click(), true)`);
  await confirm(tab);
  await step(tab, "back", HOME_SHOWN);

  // The title is now a value sealed as another field, so the server can't open the item.
  await sql`update public.item_content set title_sealed = summary_sealed where item_id = ${user.itemId}`;
  await tab.run(`(${ROW(user.itemId)}.click(), true)`);
  const TURNED = `[...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility() && h.textContent.includes("This item can't be shown"))`;
  await tab.waitFor(`${TURNED} && ${OPEN_DIALOGS} === 1`, "the page turned, with the confirmation open");
  await sleep(300);
  const SHEET = `({ title: document.querySelector("dialog[open] bdi").textContent, modal: document.querySelector("dialog[open]").matches(":modal"), focused: ${FOCUSED} })`;
  expect(await tab.run(SHEET)).toEqual({ title: "This item can't be shown", modal: true, focused: "sheet Deleting…" });

  await release(tab, "busy");
  await tab.waitFor(BUSY_WORDS, "the failure's words");
  expect(await tab.run(SHEET)).toEqual({ title: "This item can't be shown", modal: true, focused: "sheet Delete" });

  await confirm(tab);
  await release(tab, "send");
  await tab.waitFor(`${HOME_SHOWN} && ${DELETED_SAID}`, "home, saying Item deleted.");
  expect(await tab.run(`({ row: Boolean(${ROW(user.itemId)}), dialogs: ${OPEN_DIALOGS} })`)).toEqual({ row: false, dialogs: 0 });
}, 90_000);
