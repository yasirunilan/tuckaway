import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// "Edit title and tags" opened again from the item's row on home (USE-201,
// Done when 3; docs/DESIGN.md, "Opened again while the save is out"), in
// Chrome with the built app, on a phone with touch. The item page is opened
// from its row, a title is saved with the save's answer held, and the owner
// goes Back while "Saving…" shows. A tap on the same row then shows the page
// the router kept, the same page and not one drawn afresh: the sheet opens by
// itself once the page change has ended, on "Saving…" with the title sent,
// and the answer lands in it. A failure that came while home showed opens
// with the sheet in the same way. A touch asks for the item page's empty
// frame (USE-313), so the second tap finds it in the tab; a click asks for
// nothing, and the tap waits for the server. The save's request is held in
// the page's own fetch. Needs `pnpm build`, the local stack, and Google
// Chrome or Chromium (README, "Checks").

const local = inject("supabase");

let app: BuiltApp;
let chrome: Chrome;
const accounts: SessionUser[] = [];

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the seeded item can be read on its page.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
}, 90_000);

// A Chrome for each case: headless Chrome on a Mac whose display is asleep
// stops drawing frames about a minute after it starts.
beforeEach(async () => {
  chrome = await launchChrome();
}, 60_000);

afterEach(async () => {
  await chrome?.close();
});

afterAll(async () => {
  app?.stop();
  for (const account of accounts) await deleteUser(account);
});

/** An account of its own for each case, with one saved item. */
async function account(name: string): Promise<SessionUser> {
  const made = await createUserWithData(`row-reopen-${name}`);
  await parkQueuedJobs(made);
  const user = await signIn(made, { secure: true });
  accounts.push(user);
  return user;
}

// The page's own fetch, wrapped: the save of the item's title, once asked
// for, is held until the test lets it go, and every moment a sheet opens is
// noted, with whether a page change or a step's fade was still running.
const HOLD = `(() => {
  const original = window.fetch;
  const hold = (window.__hold = { path: null, held: [], opens: [] });
  window.fetch = function (input, init) {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    const method = String((init && init.method) || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "PATCH" || url.pathname !== hold.path) return original.call(window, input, init);
    hold.path = null;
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
// The whole item page: its own heading, which can take focus from script.
const ITEM_SHOWN = (id: string) => `location.pathname === "/items/${id}" && [...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility() && h.getAttribute("tabindex") === "-1")`;
const OPEN_DIALOGS = `[...document.querySelectorAll("dialog")].filter((dialog) => dialog.open).length`;
const outside = (text: string) => `[...document.querySelectorAll("button")].find((button) => button.closest("dialog") === null && button.textContent.trim() === ${JSON.stringify(text)} && button.checkVisibility())`;
const inSheet = (text: string) => `[...document.querySelectorAll("dialog[open] button")].find((button) => button.textContent.trim() === ${JSON.stringify(text)})`;
const FOCUSED = `(() => {
  const element = document.activeElement;
  if (!element || element === document.body) return "the page itself";
  return (element.closest("dialog") ? "sheet " : "page ") + element.tagName.toLowerCase() + " " + element.textContent.trim();
})()`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A tab the size of a phone with a touch screen, motion on, signed in as `user`, showing home's row. */
async function phoneHome(user: SessionUser): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await tab.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  // Motion on, so that the page changes run.
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  await tab.setCookies(app.base, user.jar);
  const report = await tab.open(`${app.base}/`, { until: `Boolean(${ROW(user.itemId)})` });
  expect([...report.events, ...report.issues]).toEqual([]);
  await tab.run(HOLD);
  return tab;
}

/** Opens the item from its row: a tap of a finger, or a click, which makes no touch. */
async function fromRow(tab: ChromeTab, id: string, by: "touch" | "click") {
  if (by === "click") {
    await tab.run(`(${ROW(id)}.click(), true)`);
    return;
  }
  const { x, y } = (await tab.run(`(() => {
    const box = ${ROW(id)}.getBoundingClientRect();
    return { x: Math.round(box.left + Math.min(box.width / 2, 120)), y: Math.round(box.top + box.height / 2) };
  })()`)) as { x: number; y: number };
  await tab.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await tab.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** "Edit title and tags", `title` over the title, "Save": the save is held on its way. */
async function saveTitle(tab: ChromeTab, id: string, title: string) {
  await tab.run(`(${outside("Edit title and tags")}.click(), true)`);
  await tab.waitFor(`${OPEN_DIALOGS} === 1 && Boolean(document.querySelector("dialog[open] textarea"))`, "the edit sheet");
  await sleep(400);
  await tab.run(`(() => { const field = document.querySelector("dialog[open] textarea"); field.focus(); field.select(); return true; })()`);
  await tab.send("Input.insertText", { text: title });
  await tab.run(`(window.__hold.path = ${JSON.stringify(`/api/items/${id}`)}, ${inSheet("Save")}.click(), true)`);
  await tab.waitFor(`Boolean(${inSheet("Saving…")}) && window.__hold.held.length === 1`, "Saving…, held");
}

/** Back to home, and the page change over. */
async function back(tab: ChromeTab) {
  await tab.run(`(history.back(), true)`);
  await tab.waitFor(HOME_SHOWN, "home");
  await sleep(600);
}

const release = (tab: ChromeTab, how: "send" | "busy") => tab.run(`window.__hold.held.shift()(${JSON.stringify(how)})`);

/** Leaves the item page while its save of `title` is held; the page is marked so that the test can tell it is the same page when shown again. */
async function leaveWhileSaving(tab: ChromeTab, id: string, title: string, by: "touch" | "click") {
  await fromRow(tab, id, by);
  await tab.waitFor(ITEM_SHOWN(id), "the item page");
  await sleep(400);
  await saveTitle(tab, id, title);
  await tab.run(`(window.__kept = [...document.querySelectorAll("main article")].find((each) => each.checkVisibility()), true)`);
  await back(tab);
  expect(await tab.run(OPEN_DIALOGS)).toBe(0);
  expect(await tab.run(`window.__kept.isConnected`)).toBe(true);
  await tab.run(`(window.__hold.opens.length = 0, true)`);
}

for (const by of ["touch", "click"] as const) {
  it(`a save still out, opened again from its row by a ${by}: the kept page shows, the sheet opens by itself on Saving… once the change has ended, and the answer lands in it`, async () => {
    const user = await account(by);
    const tab = await phoneHome(user);
    const title = `Made-up title by ${by}`;
    await leaveWhileSaving(tab, user.itemId, title, by);

    await fromRow(tab, user.itemId, by);
    await tab.waitFor(`location.pathname === "/items/${user.itemId}" && ${OPEN_DIALOGS} === 1`, "the sheet opened by itself");
    await sleep(300);
    const opened = (await tab.run(`({
      kept: window.__kept.isConnected && window.__kept.checkVisibility(),
      opens: window.__hold.opens,
      focused: ${FOCUSED},
      value: document.querySelector("dialog[open] textarea").value,
      readOnly: document.querySelector("dialog[open] textarea").readOnly,
    })`)) as { kept: boolean; opens: { change: boolean; step: boolean; path: string }[]; focused: string; value: string; readOnly: boolean };
    expect(opened).toEqual({ kept: true, opens: [{ change: false, step: false, path: `/items/${user.itemId}` }], focused: "sheet button Saving…", value: title, readOnly: true });

    await release(tab, "send");
    await tab.waitFor(`${OPEN_DIALOGS} === 0`, "the sheet closed once saved");
    await tab.waitFor(`[...document.querySelectorAll('main [role="status"]')].some((each) => each.textContent.trim() === "Title saved.")`, "Title saved.");
    expect(await tab.run(`[...document.querySelectorAll("main article h1")].find((h) => h.checkVisibility()).textContent`)).toBe(`Link: ${title}`);
    expect(await tab.run(`window.__kept.isConnected`)).toBe(true);
  }, 90_000);
}

it("a save that failed while home showed, opened again from its row: the kept page shows, and the sheet opens by itself with what was sent and the failure", async () => {
  const user = await account("busy");
  const tab = await phoneHome(user);
  const title = "Made-up title that failed";
  await leaveWhileSaving(tab, user.itemId, title, "touch");
  await release(tab, "busy");
  await sleep(1_000);
  expect(await tab.run(OPEN_DIALOGS)).toBe(0);

  await fromRow(tab, user.itemId, "touch");
  await tab.waitFor(`location.pathname === "/items/${user.itemId}" && ${OPEN_DIALOGS} === 1`, "the sheet opened by itself");
  await tab.waitFor(`[...document.querySelectorAll("dialog[open] [role=alert]")].some((each) => each.textContent.includes("Tuckaway is busy"))`, "the failure's words");
  const opened = (await tab.run(`({
    kept: window.__kept.isConnected && window.__kept.checkVisibility(),
    opens: window.__hold.opens.length,
    value: document.querySelector("dialog[open] textarea").value,
    readOnly: document.querySelector("dialog[open] textarea").readOnly,
  })`)) as { kept: boolean; opens: number; value: string; readOnly: boolean };
  expect(opened).toEqual({ kept: true, opens: 1, value: title, readOnly: false });
}, 90_000);
