import { afterAll, beforeAll, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";

// A step back through history onto home, in Chrome with the built app, on a
// 320px phone (USE-188; docs/DESIGN.md, "Focus when home is shown again"):
// focus goes to the control that led away, the page stays where it was left,
// and when home's answer takes away the row that has focus, focus moves to
// the row that took its place. Never to the page itself. Needs `pnpm build`,
// the local stack, and Google Chrome or Chromium (README, "Checks").

const APP = inject("builtApp");
const NOTES = 12;

let chrome: Chrome;
let user: SessionUser;

beforeAll(async () => {
  const owner = await createUserWithData("home-return");
  // Enough rows for home to scroll.
  for (let n = 1; n <= NOTES; n++) {
    const { error } = await admin.from("items").insert(await sealedItem({ user_id: owner.id, kind: "note", user_note: `Made-up note ${n}`, skip_ai: true }));
    if (error) throw new Error(`note ${n}: ${error.message}`);
  }
  await parkQueuedJobs(owner);
  user = await signIn(owner, { secure: true });
  chrome = await launchChrome();
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  if (user) await deleteUser(user);
});

/** A signed-in tab the size of a 320px phone, showing home with every row. */
async function phoneHome(): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.setCookies(APP, user.jar);
  await tab.open(`${APP}/`, { until: `document.querySelectorAll("main li a").length >= ${NOTES}` });
  return tab;
}

const HOME_SHOWN = `location.pathname === "/" && [...document.querySelectorAll("main li a")].some((a) => a.checkVisibility())`;

/** The browser's Back, then home shown again, its answer taken and the focus placed. */
async function back(tab: ChromeTab) {
  await tab.run(`(history.back(), true)`);
  await tab.waitFor(HOME_SHOWN, "home shown again");
  await tab.run(`new Promise((done) => setTimeout(() => done(true), 1500))`);
}

// What has focus: the page itself, or where the element is and its address.
const FOCUSED = `(() => {
  const element = document.activeElement;
  if (!element || element === document.body) return "the page itself";
  const where = element.closest("header") ? "header" : element.closest("main li") ? "row" : element.closest("main") ? "main" : "elsewhere";
  return where + " " + element.tagName.toLowerCase() + " " + (element.getAttribute("href") ?? element.textContent.trim());
})()`;

it("puts focus on Settings after Back from it, with home where it was left", async () => {
  const tab = await phoneHome();
  const left = await tab.run(`(window.scrollTo({ top: 300, behavior: "instant" }), scrollY)`);
  expect(left).toBe(300);
  await tab.run(`(document.querySelector('header a[href="/settings"]').click(), true)`);
  await tab.waitFor(`location.pathname === "/settings" && [...document.querySelectorAll("h1")].some((h) => h.textContent.trim() === "Settings" && h.checkVisibility())`, "the settings page");
  await back(tab);
  expect(await tab.run(`({ focused: ${FOCUSED}, scrollY })`)).toEqual({ focused: "header a /settings", scrollY: left });
});

it("moves focus to the row that took its place when home's answer no longer has the row that was opened", async () => {
  const tab = await phoneHome();
  const [opened, below] = (await tab.run(`[...document.querySelectorAll("main li a")].filter((a) => a.checkVisibility()).slice(2, 4).map((a) => a.getAttribute("href"))`)) as [string, string];
  await tab.run(`(document.querySelector('main li a[href="${opened}"]').click(), true)`);
  await tab.waitFor(`location.pathname === "${opened}" && [...document.querySelectorAll("main h1")].some((h) => h.checkVisibility())`, "the item page");
  // Deleted meanwhile, as from another device.
  const { error } = await admin.from("items").delete().eq("id", opened.slice("/items/".length));
  expect(error).toBeNull();
  await back(tab);
  expect(await tab.run(`!document.querySelector('main li a[href="${opened}"]')`)).toBe(true);
  expect(await tab.run(FOCUSED)).toBe(`row a ${below}`);
});
