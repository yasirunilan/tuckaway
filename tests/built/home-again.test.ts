import { request } from "node:http";

import { afterAll, beforeAll, expect, it } from "vitest";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { savedJustNow } from "./saved-just-now";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Home made again by Back once the router has let it go (USE-193, USE-249;
// docs/DESIGN.md, "Home made again" and "Home made again with a search"), in
// Chrome with the built app, on a 320px phone. The router keeps 3 routes:
// after Settings, Delete account and Export, Back makes home again. It draws
// every row it held, and the search it held, in its first render, so the
// browser puts the view back where it was, as it does for a kept home:
// - a kept home keeps the place, focus and rows on each Back from a row far
//   down, with one request for the list and no search sent;
// - home made again has every row, 75 and then 180, at the place it was left,
//   with focus on "Settings", before its answer, which is held back 2 s;
// - home made again with a search has the text, the 30 results, the place and
//   focus on the result opened, and sends no search;
// - nothing of either is in storage, the history entry or the address.
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const LIST = 75;
const LONG = 180;
const FOUND = 30;
// Made-up words: the notes' own, and the word the search looks for.
const NOTE = "Made-up kept note";
const WORD = "Zephyrquill";
const BASE = Date.parse("2026-12-05T12:00:00Z");

let app: BuiltApp;
let chrome: Chrome;
let list: SessionUser;
let long: SessionUser;
let finder: SessionUser;

/** `count` notes for `owner`, as from another device: note 1 the newest. */
async function saveNotes(owner: { id: string }, count: number) {
  for (let n = 1; n <= count; n++) {
    const { error } = await admin
      .from("items")
      .insert(await sealedItem({ user_id: owner.id, kind: "note", user_note: `${NOTE} ${n}`, skip_ai: true, created_at: new Date(BASE - n * 1000).toISOString() }));
    if (error) throw new Error(`note ${n}: ${error.message}`);
  }
}

/** One note saved through the app, as the add sheet saves it: its words are stored then, so that search finds it. */
function capture(who: SessionUser, note: string): Promise<number> {
  const body = JSON.stringify({ kind: "note", note, skipAi: true });
  return new Promise((resolve, reject) => {
    const url = new URL("/api/capture", app.base);
    const headers = { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), cookie: cookieHeader(who.jar), origin: app.base, "sec-fetch-site": "same-origin" };
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, method: "POST", headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(body);
  });
}

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the notes
  // sealed here open there and are drawn as saved items, not as rows that
  // can't be read.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  const listOwner = await createUserWithData("home-again-list");
  const longOwner = await createUserWithData("home-again-long");
  const finderOwner = await createUserWithData("home-again-search");
  for (const owner of [listOwner, longOwner, finderOwner]) {
    const { error } = await admin.from("items").delete().eq("user_id", owner.id);
    if (error) throw new Error(`empty the library: ${error.message}`);
  }
  await saveNotes(listOwner, LIST);
  await saveNotes(longOwner, LONG);
  list = await signIn(listOwner, { secure: true });
  long = await signIn(longOwner, { secure: true });
  finder = await signIn(finderOwner, { secure: true });
  for (let n = 1; n <= FOUND; n++) expect(await capture(finder, `${WORD} note ${n}`)).toBe(201);
  await parkQueuedJobs(listOwner, longOwner, finderOwner);
  chrome = await launchChrome();
}, 180_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  for (const account of [list, long, finder]) if (account) await deleteUser(account);
});

const ROWS = `[...document.querySelectorAll('main li a[href^="/items/"]')].filter((a) => a.checkVisibility())`;
const HOME_SHOWN = `location.pathname === "/" && ${ROWS}.length > 0`;
const BOX = `document.getElementById("search-box")`;

// What has focus: the page itself, or where the element is and its address.
const FOCUSED = `(() => {
  const element = document.activeElement;
  if (!element || element === document.body) return "the page itself";
  const where = element.closest("header") ? "header" : element.closest("main") ? "main" : "elsewhere";
  return where + " " + element.tagName.toLowerCase() + " " + (element.getAttribute("href") ?? element.textContent.trim());
})()`;

/** Whether a label reading `text` is on screen, not counting the hidden status region. */
const labelShown = (text: string) => `[...document.querySelectorAll("main h2")].some((h) => h.textContent.trim() === ${JSON.stringify(text)} && h.checkVisibility() && !h.closest("[role=status]"))`;

/** A tab the size of a 320px phone, signed in as `who`, showing home's first page. */
async function phoneHome(who: SessionUser): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.setCookies(app.base, who.jar);
  await tab.open(`${app.base}/`, { until: `${ROWS}.length >= 30` });
  return tab;
}

/** "Show more" until `count` rows are on screen. */
async function showMoreUntil(tab: ChromeTab, count: number) {
  for (let shown = Number(await tab.run(`${ROWS}.length`)); shown < count; shown = Number(await tab.run(`${ROWS}.length`))) {
    await tab.run(`([...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === "Show more" && b.checkVisibility()).click(), true)`);
    await tab.waitFor(`${ROWS}.length > ${shown}`, "the next page of rows");
  }
  expect(await tab.run(`${ROWS}.length`)).toBe(count);
}

/** The address of the `n`th row on screen, from 1. */
async function rowAt(tab: ChromeTab, n: number): Promise<string> {
  const href = await tab.run(`${ROWS}[${n - 1}].getAttribute("href")`);
  expect(href).toMatch(/^\/items\//);
  return String(href);
}

/** The row at `href` in the middle of the screen; then where its top is. */
async function centre(tab: ChromeTab, href: string): Promise<number> {
  return Number(await tab.run(`(() => {
    const row = document.querySelector('main li a[href="${href}"]');
    row.scrollIntoView({ block: "center", behavior: "instant" });
    return row.getBoundingClientRect().top;
  })()`));
}

const topOf = (href: string) => `document.querySelector('main li a[href="${href}"]').getBoundingClientRect().top`;

/** How many requests the tab has sent to `pathname`. */
const sentTo = (tab: ChromeTab, pathname: string) => tab.requests().filter(({ url }) => new URL(url).pathname === pathname).length;

/** Waits in the page for `ms`. */
const pause = (tab: ChromeTab, ms: number) => tab.run(`new Promise((done) => setTimeout(() => done(true), ${ms}))`);

/** Whether `pathname`'s page is on screen, with its own heading. */
const pageShown = (pathname: string) => `location.pathname === "${pathname}" && [...document.querySelectorAll("main h1")].some((h) => h.checkVisibility())`;

/** Presses the link to `href` once it is on screen, and waits for its page. */
async function follow(tab: ChromeTab, href: string) {
  const link = `[...document.querySelectorAll('a[href="${href}"]')].find((a) => a.checkVisibility())`;
  await tab.waitFor(`${link} !== undefined`, `the link to ${href}`);
  await tab.run(`(${link}.click(), true)`);
  await tab.waitFor(pageShown(href), `the page at ${href}`);
}

/** Three other pages by their links: Settings, Delete account from there, and Export from that. */
async function threePagesFrom(tab: ChromeTab) {
  await follow(tab, "/settings");
  await follow(tab, "/delete-account");
  await follow(tab, "/export");
}

/** The browser's Back, and the page at `pathname` shown. */
async function backTo(tab: ChromeTab, pathname: string) {
  await tab.run(`(history.back(), true)`);
  await tab.waitFor(pathname === "/" ? HOME_SHOWN : pageShown(pathname), `${pathname} shown again`);
}

/** Home's list answers 2 s late from now on, so that home can be looked at before its answer. */
async function holdHomesAnswer(tab: ChromeTab) {
  await tab.run(`(() => {
    const original = window.fetch;
    window.fetch = (input, init) => (new URL(String(input), location.href).pathname === "/api/items" ? new Promise((done) => setTimeout(() => done(original(input, init)), 2000)) : original(input, init));
    return true;
  })()`);
}

/** Marks the list home draws now: once the router has let home go, it is no longer in the page. */
const markList = (tab: ChromeTab) => tab.run(`(window.__homeList = document.querySelector("main ul"), true)`);
const listLetGo = (tab: ChromeTab) => tab.run(`window.__homeList instanceof Element && !window.__homeList.isConnected`);

/** Whether `text` is in storage, the history entry or the address. */
const keptOutside = (tab: ChromeTab, text: string) =>
  tab.run(`JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), history.state, location.href]).includes(${JSON.stringify(text)})`);

it("keeps the place, focus and rows on each Back from a row far down a kept home, with one request each time", async () => {
  const tab = await phoneHome(list);
  await showMoreUntil(tab, LIST);
  for (const n of [40, 45, 50, 55, 60]) {
    const href = await rowAt(tab, n);
    const top = await centre(tab, href);
    const asked = sentTo(tab, "/api/items");
    await tab.run(`(document.querySelector('main li a[href="${href}"]').click(), true)`);
    await tab.waitFor(pageShown(href), "the item page");
    await backTo(tab, "/");
    await pause(tab, 1500);
    const shown = (await tab.run(`({ rows: ${ROWS}.length, top: ${topOf(href)}, focused: ${FOCUSED} })`)) as { rows: number; top: number; focused: string };
    expect({ ...shown, top: undefined }).toEqual({ rows: LIST, top: undefined, focused: `main a ${href}` });
    expect(Math.abs(shown.top - top)).toBeLessThanOrEqual(1);
    expect(sentTo(tab, "/api/items") - asked).toBe(1);
  }
}, 120_000);

it.each([
  [LIST, 50],
  [LONG, 170],
])("draws all %i rows at the place they were left, with focus on Settings, when Back makes home again after three other pages", async (count, at) => {
  const tab = await phoneHome(count === LIST ? list : long);
  await showMoreUntil(tab, count);
  await centre(tab, await rowAt(tab, at));
  const left = Number(await tab.run(`scrollY`));
  expect(left).toBeGreaterThan(0);
  await markList(tab);
  await threePagesFrom(tab);
  // The router has let home go: the list it drew is no longer in the page.
  expect(await listLetGo(tab)).toBe(true);
  await holdHomesAnswer(tab);
  const asked = sentTo(tab, "/api/items");
  await backTo(tab, "/delete-account");
  await backTo(tab, "/settings");
  await backTo(tab, "/");
  await pause(tab, 300);
  // Before home's answer: its request is held in the page, not yet sent.
  expect(await tab.run(`({ rows: ${ROWS}.length, scrollY, focused: ${FOCUSED} })`)).toEqual({ rows: count, scrollY: left, focused: "header a /settings" });
  expect(sentTo(tab, "/api/items") - asked).toBe(0);
  // And with it: one request, for the first page.
  await pause(tab, 2500);
  expect(await tab.run(`({ rows: ${ROWS}.length, scrollY, focused: ${FOCUSED} })`)).toEqual({ rows: count, scrollY: left, focused: "header a /settings" });
  expect(sentTo(tab, "/api/items") - asked).toBe(1);
  expect(await keptOutside(tab, NOTE)).toBe(false);
}, 180_000);

/** Home with the made-up word searched for, and its results on screen. */
async function searchedHome(): Promise<ChromeTab> {
  // The results as if saved just now, so that no result's time words, and so its place, change during the case (USE-352).
  // The list's own rows are dated in the past, where their words stay put.
  await savedJustNow(finder);
  const tab = await phoneHome(finder);
  await tab.run(`(${BOX}.focus(), true)`);
  await tab.send("Input.insertText", { text: WORD });
  await tab.waitFor(`${labelShown(`${FOUND} matches`)} && ${ROWS}.length === ${FOUND}`, "the search's results");
  expect(sentTo(tab, "/api/search")).toBe(1);
  return tab;
}

it("keeps the search, its place and focus on each Back from a result of a kept home, and sends no search", async () => {
  const tab = await searchedHome();
  for (const n of [1, 5, 10, 15, 20]) {
    const href = await rowAt(tab, n);
    const top = await centre(tab, href);
    await tab.run(`(document.querySelector('main li a[href="${href}"]').click(), true)`);
    await tab.waitFor(pageShown(href), "the item page");
    await backTo(tab, "/");
    await pause(tab, 1500);
    const shown = (await tab.run(`({ text: ${BOX}.value, label: ${labelShown(`${FOUND} matches`)}, top: ${topOf(href)}, focused: ${FOCUSED} })`)) as { text: string; label: boolean; top: number; focused: string };
    expect({ ...shown, top: undefined }).toEqual({ text: WORD, label: true, top: undefined, focused: `main a ${href}` });
    expect(Math.abs(shown.top - top)).toBeLessThanOrEqual(1);
  }
  expect(sentTo(tab, "/api/search")).toBe(1);
}, 120_000);

it("brings the search back at its place, with focus on the result opened, when Back makes home again, and sends no search", async () => {
  const tab = await searchedHome();
  const href = await rowAt(tab, 20);
  await centre(tab, href);
  const left = Number(await tab.run(`scrollY`));
  expect(left).toBeGreaterThan(0);
  await markList(tab);
  await tab.run(`(document.querySelector('main li a[href="${href}"]').click(), true)`);
  await tab.waitFor(pageShown(href), "the item page");
  // The item page has no link to Settings: the router's own push stands in for one.
  await tab.run(`(window.next.router.push("/settings"), true)`);
  await tab.waitFor(pageShown("/settings"), "the settings page");
  await follow(tab, "/delete-account");
  await follow(tab, "/export");
  expect(await listLetGo(tab)).toBe(true);
  await holdHomesAnswer(tab);
  await backTo(tab, "/delete-account");
  await backTo(tab, "/settings");
  await backTo(tab, href);
  await backTo(tab, "/");
  await pause(tab, 300);
  // Before home's answer.
  expect(await tab.run(`({ text: ${BOX}.value, label: ${labelShown(`${FOUND} matches`)}, rows: ${ROWS}.length, scrollY, focused: ${FOCUSED} })`)).toEqual({
    text: WORD,
    label: true,
    rows: FOUND,
    scrollY: left,
    focused: `main a ${href}`,
  });
  await pause(tab, 2500);
  expect(sentTo(tab, "/api/search")).toBe(1);
  expect(await keptOutside(tab, WORD)).toBe(false);
  expect(await keptOutside(tab, WORD.toLowerCase())).toBe(false);
}, 180_000);
