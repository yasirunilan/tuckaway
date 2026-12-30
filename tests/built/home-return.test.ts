import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { UNREADABLE_TITLE } from "@/lib/items/summary";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A step back through history onto home, in Chrome with the built app, on a
// 320px phone (USE-188; docs/DESIGN.md, "Focus when home is shown again"):
// - focus goes to the control that led away, and the page stays where it
//   was left;
// - a row opened earlier that home's answer takes away does not take focus
//   with it, and when that answer takes away the row that has focus, focus
//   moves at once to the row that took its place;
// - on an empty library focus goes back to the guide's link, or to home's
//   heading when rows have come in its place, which a screen reader reads as
//   the heading "Saved items";
// - and the guide is where it was left, though the loading list shown until
//   home's answer is too short for that place, with that link whole and clear
//   of the floating Save button (USE-397), at 360px too, and with 200% text.
// Never to the page itself. Needs `pnpm build`, the local stack, and Google
// Chrome or Chromium (README, "Checks").

const NOTES = 12;
/** The notes of the account that has them, less those a check has deleted: each row's address, and its title. */
const saved = new Map<string, string>();

let app: BuiltApp;
let chrome: Chrome;
let user: SessionUser;
let empty: SessionUser;

/** A note saved for `owner`, as from another device. Returns its row's address. */
async function saveNote(owner: { id: string }, text: string) {
  const item = await sealedItem({ user_id: owner.id, kind: "note", user_note: text, skip_ai: true });
  const { error } = await admin.from("items").insert(item);
  if (error) throw new Error(`${text}: ${error.message}`);
  return `/items/${item.id}`;
}

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the notes
  // sealed here open there and are drawn as saved items, titles and all, not
  // as rows that can't be read (USE-274).
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  const owner = await createUserWithData("home-return");
  // Enough rows for home to scroll.
  for (let n = 1; n <= NOTES; n++) saved.set(await saveNote(owner, `Made-up note ${n}`), `Made-up note ${n}`);
  // And an account with nothing saved, which home greets with its guide.
  const nothing = await createUserWithData("home-return-empty");
  const { error } = await admin.from("items").delete().eq("user_id", nothing.id);
  if (error) throw new Error(`empty the library: ${error.message}`);
  await parkQueuedJobs(owner, nothing);
  user = await signIn(owner, { secure: true });
  empty = await signIn(nothing, { secure: true });
  chrome = await launchChrome();
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  for (const account of [user, empty]) if (account) await deleteUser(account);
});

// Each row's title as drawn: a saved item's own, or the words of a row that can't be read.
const ROW_TITLES = `[...document.querySelectorAll('main li a[href^="/items/"]')].map((a) => a.querySelector("bdi")?.textContent ?? a.textContent.trim())`;

/**
 * A tab the size of a 320px phone, signed in as `who`, showing home once
 * `until` holds. For the account with notes, home must first show them as the
 * notes saved here, before any check of focus or scrolling: rows that can't be
 * read are links too, and would let those checks pass.
 */
async function phoneHome(who = user, until = `document.querySelectorAll("main li a").length >= ${NOTES}`): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.setCookies(app.base, who.jar);
  await tab.open(`${app.base}/`, { until });
  if (who === user) {
    const titles = (await tab.run(ROW_TITLES)) as string[];
    expect(titles.filter((title) => title.includes(UNREADABLE_TITLE)), "rows that can't be read").toEqual([]);
    expect(titles, "the notes saved here, by title").toEqual(expect.arrayContaining([...saved.values()]));
  }
  return tab;
}

const HOME_SHOWN = `location.pathname === "/" && [...document.querySelectorAll('main li a[href^="/items/"]')].some((a) => a.checkVisibility())`;
const GUIDE_SHOWN = `[...document.querySelectorAll('main a[href="/import"]')].some((a) => a.checkVisibility())`;

/** The browser's Back, then home shown again once `shown` holds, its answer taken and the focus placed. */
async function back(tab: ChromeTab, shown = HOME_SHOWN) {
  await tab.run(`(history.back(), true)`);
  await tab.waitFor(shown, "home shown again");
  await tab.run(`new Promise((done) => setTimeout(() => done(true), 1500))`);
}

/** The addresses of `count` rows on screen, from the `from`th (from 0). */
async function rowAddresses(tab: ChromeTab, from: number, count: number): Promise<string[]> {
  const found = await tab.run(`[...document.querySelectorAll('main li a[href^="/items/"]')].filter((a) => a.checkVisibility()).slice(${from}, ${from + count}).map((a) => a.getAttribute("href"))`);
  expect(found).toHaveLength(count);
  return found as string[];
}

/** Deleted meanwhile, as from another device: home's next answer leaves its row out. */
async function removeItem(href: string) {
  const { error } = await admin.from("items").delete().eq("id", href.slice("/items/".length));
  if (error) throw new Error(`delete: ${error.message}`);
  saved.delete(href);
}

/** Presses home's "Settings" and waits for the settings page. */
async function toSettings(tab: ChromeTab) {
  await tab.run(`(document.querySelector('header a[href="/settings"]').click(), true)`);
  await tab.waitFor(`location.pathname === "/settings" && [...document.querySelectorAll("h1")].some((h) => h.textContent.trim() === "Settings" && h.checkVisibility())`, "the settings page");
}

/** Presses the guide's "Import screenshots" and waits for the import page. */
async function toImport(tab: ChromeTab) {
  await tab.run(`([...document.querySelectorAll('main a[href="/import"]')].find((a) => a.checkVisibility()).click(), true)`);
  await tab.waitFor(`location.pathname === "/import" && [...document.querySelectorAll("h1")].some((h) => h.textContent.trim() === "Import screenshots" && h.checkVisibility())`, "the import page");
}

type AxNode = { role?: { value: string }; name?: { value: string }; properties?: { name: string; value: { value: unknown } }[] };

/** What a screen reader is told of the element that has focus: its role, name, level and whether it is focused. */
async function readOut(tab: ChromeTab) {
  await tab.send("Accessibility.enable");
  const { result } = await tab.send<{ result: { objectId?: string } }>("Runtime.evaluate", { expression: "document.activeElement" });
  const { nodes } = await tab.send<{ nodes: AxNode[] }>("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
  const property = (name: string) => nodes[0]?.properties?.find((each) => each.name === name)?.value.value;
  return { role: nodes[0]?.role?.value, name: nodes[0]?.name?.value, level: property("level"), focused: property("focused") };
}

// What has focus: the page itself, or where the element is and its address.
const FOCUSED = `(() => {
  const element = document.activeElement;
  if (!element || element === document.body) return "the page itself";
  const where = element.closest("header") ? "header" : element.closest("main") ? "main" : "elsewhere";
  return where + " " + element.tagName.toLowerCase() + " " + (element.getAttribute("href") ?? element.textContent.trim());
})()`;

it("puts focus on Settings after Back from it, with home where it was left", async () => {
  const tab = await phoneHome();
  const left = await tab.run(`(window.scrollTo({ top: 300, behavior: "instant" }), scrollY)`);
  expect(left).toBe(300);
  await toSettings(tab);
  await back(tab);
  expect(await tab.run(`({ focused: ${FOCUSED}, scrollY })`)).toEqual({ focused: "header a /settings", scrollY: left });
});

// The case USE-188 was raised for: the row opened earlier goes on the Back from Settings.
it("keeps focus on Settings after Back from it while home's answer takes away the row opened before", async () => {
  const tab = await phoneHome();
  const [opened] = await rowAddresses(tab, 2, 1);
  await tab.run(`(document.querySelector('main li a[href="${opened}"]').click(), true)`);
  await tab.waitFor(`location.pathname === "${opened}" && [...document.querySelectorAll("main h1")].some((h) => h.checkVisibility())`, "the item page");
  await back(tab);
  // The Back from the item: its row has focus, and stays for this answer (USE-161).
  expect(await tab.run(FOCUSED)).toBe(`main a ${opened}`);
  await toSettings(tab);
  await removeItem(opened);
  await back(tab);
  expect(await tab.run(`!document.querySelector('main li a[href="${opened}"]')`)).toBe(true);
  expect(await tab.run(FOCUSED)).toBe("header a /settings");
});

it("moves focus at once to the row that took its place when home's answer takes away the row that has it", async () => {
  const tab = await phoneHome();
  const [gone, below] = await rowAddresses(tab, 2, 2);
  await toSettings(tab);
  await removeItem(gone);
  // Home's answer comes 2 seconds late, so that focus can be moved down to that row first.
  await tab.run(`(() => {
    const original = window.fetch;
    window.fetch = (input, init) => (String(input).startsWith("/api/items") ? new Promise((done) => setTimeout(() => done(original(input, init)), 2000)) : original(input, init));
    return true;
  })()`);
  await tab.run(`(history.back(), true)`);
  await tab.waitFor(HOME_SHOWN, "home shown again");
  await tab.run(`new Promise((done) => setTimeout(() => done(true), 300))`);
  expect(await tab.run(FOCUSED)).toBe("header a /settings");
  await tab.run(`(document.querySelector('main li a[href="${gone}"]').focus({ preventScroll: true }), true)`);
  await tab.waitFor(`!document.querySelector('main li a[href="${gone}"]')`, "home's answer without the row");
  await tab.run(`new Promise((done) => setTimeout(() => done(true), 300))`);
  expect(await tab.run(FOCUSED)).toBe(`main a ${below}`);
});

it("goes back to the guide's link on a Back to an empty library, once the guide is back", async () => {
  const tab = await phoneHome(empty, GUIDE_SHOWN);
  await toImport(tab);
  await back(tab, GUIDE_SHOWN);
  expect(await tab.run(FOCUSED)).toBe("main a /import");
});

describe.each([
  [360, 740, 100],
  [320, 640, 200],
] as const)("the guide on a %i by %i phone at %i per cent text, on a Back to it", (width, height, percent) => {
  // How far above the floating Save button a control that takes focus is brought to end: 1rem (globals.css).
  const room = (16 * percent) / 100;
  const LINK = `[...document.querySelectorAll('main a[href="/import"]')].find((a) => a.checkVisibility())`;
  const PLACE = `(() => {
    const link = ${LINK}.getBoundingClientRect();
    const save = [...document.querySelectorAll("main > button")].find((b) => b.textContent.trim() === "Save" && b.checkVisibility()).getBoundingClientRect();
    return { scrollY: Math.round(scrollY), top: link.top, clear: Number((save.top - link.bottom).toFixed(1)) };
  })()`;
  type Place = { scrollY: number; top: number; clear: number };

  /** The guide left by "Import screenshots" with the link ending `clear` px above the Save button, and shown again by Back. Where it was, and is now. */
  async function leftAndBack(clear: number): Promise<{ left: Place; seen: Place }> {
    const tab = await phoneHome(empty, GUIDE_SHOWN);
    await tab.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
    await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
    // Home's next answers wait until they are let go.
    await tab.run(`(() => {
      const original = window.fetch;
      window.held = [];
      window.fetch = (input, init) => (String(input).startsWith("/api/items") ? new Promise((go) => window.held.push(go)).then(() => original(input, init)) : original(input, init));
      return true;
    })()`);
    await tab.run(`(window.scrollTo({ top: scrollY + ${PLACE}.top, behavior: "instant" }), window.scrollBy({ top: ${clear} - ${PLACE}.clear, behavior: "instant" }), true)`);
    const left = (await tab.run(PLACE)) as Place;
    expect(Math.abs(left.clear - clear), `the link is left ${left.clear}px above the Save button`).toBeLessThanOrEqual(1);
    await toImport(tab);
    await tab.run(`(history.back(), true)`);
    await tab.waitFor(`location.pathname === "/" && window.held.length > 0 && [...document.querySelectorAll("main [aria-busy=true]")].some((list) => list.checkVisibility())`, "the loading list");
    // Focus waits on home's heading meanwhile.
    await tab.waitFor(`${FOCUSED} === "main h1 Saved items"`, "focus on home's heading");
    const longest = Number(await tab.run(`document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight`));
    expect(longest, "how far down the loading list goes").toBeLessThan(left.scrollY);
    await tab.run(`(window.held.splice(0).forEach((go) => go()), true)`);
    await tab.waitFor(`${FOCUSED} === "main a /import"`, "focus back on the guide's link");
    await tab.run(`new Promise((done) => setTimeout(() => done(true), 300))`);
    expect(await tab.run(FOCUSED)).toBe("main a /import");
    return { left, seen: (await tab.run(PLACE)) as Place };
  }

  it("is where it was left", async () => {
    const { left, seen } = await leftAndBack(room + 2);
    expect(seen).toEqual(left);
  });

  it("is where it was left, but for what brings a link pressed half under the Save button out from under it", async () => {
    const { left, seen } = await leftAndBack(-20);
    expect(Math.abs(seen.clear - room), JSON.stringify({ left, seen })).toBeLessThanOrEqual(1);
    expect(seen.top).toBeGreaterThanOrEqual(0);
    expect(seen.scrollY - left.scrollY).toBe(Math.round(seen.clear - left.clear));
  });
});

it("puts focus on home's heading, read as such, when rows have come in place of the guide", async () => {
  const tab = await phoneHome(empty, GUIDE_SHOWN);
  await toImport(tab);
  await saveNote(empty, "Made-up note saved elsewhere");
  await back(tab);
  expect(await tab.run(FOCUSED)).toBe("main h1 Saved items");
  expect(await readOut(tab)).toEqual({ role: "heading", name: "Saved items", level: 1, focused: true });
});
