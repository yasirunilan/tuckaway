import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DISMISS, ENDED_WHY, nowSavedText, settingsLine, waitingLines } from "@/lib/share/kept-words";
import { metaKey, SHARE_CACHE } from "@/lib/share/inbox";
import { recordKey } from "@/lib/share/store";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";
import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// What home and Settings show of the shares a phone keeps to be saved later
// (USE-402; docs/DESIGN.md, "Shares saved later"), on the built app in Chrome:
// - placed as drawn on home, on the empty home and in Settings, in light and
//   dark, on a phone, at 320px with 200% text and on a desktop, with nothing
//   to scroll sideways;
// - all in one frame as home loads, and there in every frame when Back shows
//   home again, which is as high as it was left;
// - "Dismiss" with the keyboard, and after a reload;
// - a share that is saved while home is open: the notice and the item change
//   places in one frame, and it is said once;
// - never another account's.
// The shares are made up, and put in the browser's cache as
// src/lib/share/store.ts describes them. Those that wait are pictures, which
// this version keeps waiting: a link or a note would be saved as soon as a
// page of the app loads. The worker's news of one that is saved is given to
// the page as the worker gives it. The worker's own work, with real shares, is
// in tests/built/share-offline.test.ts.
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const NOTES = 14;
const HOUR = 3_600_000;
/** One of the app's icons: a page of its origin that runs none of its code. */
const RESTING = "/icons/icon-192.png";
/** In everything made up that was shared, so a page that showed any of it would hold it. */
const WORDS = "MADE-UP-KEPT-402";
/** The design's `pending`. */
const PENDING = { light: "rgb(122, 79, 0)", dark: "rgb(224, 181, 101)" } as const;

let app: BuiltApp;
let chrome: Chrome;
/** Has rows enough for home to scroll. */
let user: SessionUser;
let empty: SessionUser;

async function saveNote(owner: { id: string }, text: string, id: string = randomUUID()) {
  const { error } = await admin.from("items").insert(await sealedItem({ id, user_id: owner.id, kind: "note", user_note: text, skip_ai: true }));
  if (error) throw new Error(`${text}: ${error.message}`);
}

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  const [owner, nothing] = [await createUserWithData("kept-shares"), await createUserWithData("kept-shares-empty")];
  for (let n = 1; n <= NOTES; n++) await saveNote(owner, `Made-up note ${n}`);
  const { error } = await admin.from("items").delete().eq("user_id", nothing.id);
  if (error) throw new Error(`empty the library: ${error.message}`);
  await parkQueuedJobs(owner, nothing);
  user = await signIn(owner, { secure: true });
  empty = await signIn(nothing, { secure: true });
}, 90_000);

// A Chrome of its own for each case: with the Mac's display asleep, headless
// Chrome stops drawing about a minute into its life.
beforeEach(async () => {
  chrome = await launchChrome();
}, 60_000);

afterEach(async () => {
  await chrome?.close();
});

afterAll(async () => {
  app?.stop();
  for (const account of [user, empty]) if (account) await deleteUser(account);
});

/** A share of `owner`'s that waits. */
function waits(owner: SessionUser, id: string = randomUUID()): [string, unknown] {
  const now = Date.now();
  return [metaKey(id), { id, receivedAt: now, title: WORDS, text: WORDS, url: "", problem: null, fileType: "image/png", fileSize: 1, fileCount: 1, waitingSince: now, account: owner.id, kind: "image" }];
}

/** What became of a share of `owner`'s: it wasn't saved, unless `change` says otherwise. */
function ended(owner: SessionUser, change: Record<string, unknown> = {}): [string, unknown] {
  const id = randomUUID();
  return [recordKey(id), { id, account: owner.id, kind: "link", sharedAt: Date.now() - 2.5 * HOUR, state: "ended", cause: "expired", until: Date.now() + 6 * 24 * HOUR, dismissed: false, ...change }];
}

/** Two that wait, and two that weren't saved, the older first in the cache. */
const TWO_AND_TWO = (owner: SessionUser) => [waits(owner), waits(owner), ended(owner, { sharedAt: Date.now() - 3.5 * 24 * HOUR }), ended(owner, { kind: "image", cause: "item_limit" })];

const PUT = (entries: [string, unknown][], gone: string[] = []) => `(async () => {
  const cache = await caches.open(${JSON.stringify(SHARE_CACHE)});
  for (const key of ${JSON.stringify(gone)}) await cache.delete(key);
  for (const [key, value] of ${JSON.stringify(entries)}) await cache.put(key, Response.json(value));
  return true;
})()`;

const NOTICES = `[...document.querySelectorAll("main p")].filter((line) => line.checkVisibility() && /(kept on this phone (isn't|aren't) saved yet|shared .+ wasn't saved)$/.test(line.textContent)).map((line) => line.parentElement.parentElement)`;
const ROWS = `[...document.querySelectorAll('main li a[href^="/items/"]')].filter((link) => link.checkVisibility())`;
const FRAMES = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";
const wait = (ms: number) => `new Promise((done) => setTimeout(() => done(true), ${ms}))`;

/** In every frame of every page of a tab: what of home is drawn, and what its status region said. */
const RECORD = `
  window.framesDrawn = [];
  window.linesSaid = [];
  (function drawn() {
    if (document.body && location.pathname === "/") {
      const notices = ${NOTICES};
      window.framesDrawn.push({ rows: ${ROWS}.length, notices: notices.length, first: notices[0]?.querySelector("p").textContent ?? null, height: document.documentElement.scrollHeight, top: Math.round(scrollY) });
      for (const region of document.querySelectorAll('[role="status"]')) if (region.textContent && region.textContent !== window.linesSaid.at(-1)) window.linesSaid.push(region.textContent);
    }
    requestAnimationFrame(drawn);
  })();`;
type Frame = { rows: number; notices: number; first: string | null; height: number; top: number };

/** A tab of a browser that keeps `entries`, signed in as `who`, on none of the app's pages yet. */
async function newTab(who: SessionUser, entries: [string, unknown][], { reducedMotion = true } = {}): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.bringToFront();
  await tab.emulate({ touch: true, reducedMotion });
  await tab.send("Emulation.setScrollbarsHidden", { hidden: true });
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORD });
  await tab.load(`${app.base}${RESTING}`, `document.readyState === "complete"`);
  await tab.run(PUT(entries));
  await tab.setCookies(app.base, who.jar);
  return tab;
}

const openHome = (tab: ChromeTab, notices: number) => tab.open(`${app.base}/`, { until: `${NOTICES}.length === ${notices}` });

async function sized(tab: ChromeTab, width: number, percent: number, theme: "light" | "dark") {
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 2, mobile: width < 768 });
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
  await tab.run(FRAMES);
}

const SIZES = [
  [360, 100, "light"],
  [360, 100, "dark"],
  [320, 200, "light"],
  [320, 200, "dark"],
  [1024, 100, "light"],
] as const;

type Notice = {
  says: string;
  why: string;
  top: number;
  bottom: number;
  icon: { size: [number, number]; right: number; middle: number; colour: string };
  /** The first line of the words: its letters' left edge and middle. */
  letters: { left: number; middle: number; colour: string };
  below: number;
  button: { size: [number, number]; below: number; letters: number; describedBy: string } | null;
};
type Page = { notices: Notice[]; header: number; heading: number; recent: number | null; sideways: number };

/** Home as drawn. Tops are from the top of the page. */
const MEASURED = `(() => {
  const at = (element) => element.getBoundingClientRect();
  const letters = (element) => { const range = document.createRange(); range.selectNodeContents(element); return range.getClientRects()[0]; };
  const heading = (text) => [...document.querySelectorAll("main h2")].find((one) => one.checkVisibility() && one.textContent.trim() === text);
  const recent = heading("Recent");
  const guide = heading("Save your first item");
  return {
    notices: ${NOTICES}.map((notice) => {
      const [says, why] = notice.querySelectorAll("p");
      const icon = notice.querySelector("svg");
      const button = notice.querySelector("button");
      const line = letters(says);
      return {
        says: says.textContent, why: why.textContent, top: at(notice).top + scrollY, bottom: at(notice).bottom + scrollY,
        icon: { size: [at(icon).width, at(icon).height], right: at(icon).right, middle: (at(icon).top + at(icon).bottom) / 2, colour: getComputedStyle(icon).color },
        letters: { left: line.left, middle: (line.top + line.bottom) / 2, colour: getComputedStyle(says).color },
        below: at(why).top - at(says).bottom,
        button: button && { size: [at(button).width, at(button).height], below: at(button).top - at(why).bottom, letters: letters(button).left, describedBy: document.getElementById(button.getAttribute("aria-describedby")).textContent },
      };
    }),
    header: at([...document.querySelectorAll("header")].find((one) => one.checkVisibility())).bottom + scrollY,
    heading: guide ? at(guide).top + scrollY : 0,
    recent: recent ? at(recent).top + scrollY : null,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
})()`;

/** A space of the design at a text size: spaces grow with the text, and icons don't. */
const space = (px: number, percent: number) => (px * percent) / 100;

/** What every place has in common, at any size. */
function placedAsDrawn({ notices, sideways }: Page, percent: number, theme: "light" | "dark") {
  expect(sideways).toBe(0);
  expect(notices.map(({ says }) => says)).toEqual([waitingLines(2).line1, "An image shared 2 hours ago wasn't saved", "A link shared 3 days ago wasn't saved"]);
  expect(notices.map(({ why }) => why)).toEqual([waitingLines(2).line2, ENDED_WHY.item_limit, ENDED_WHY.expired]);
  for (const [at, notice] of notices.entries()) {
    if (at > 0) expect(notice.top - notices[at - 1].bottom).toBeCloseTo(space(16, percent), 0);
    expect(notice.icon.size).toEqual([20, 20]);
    expect(Math.abs(notice.icon.middle - notice.letters.middle)).toBeLessThanOrEqual(1);
    expect(notice.letters.left - notice.icon.right).toBeCloseTo(space(8, percent), 0);
    expect(notice.below).toBeCloseTo(space(4, percent), 0);
  }
  const [count, ...lines] = notices;
  expect([count.icon.colour, count.letters.colour]).toEqual([PENDING[theme], PENDING[theme]]);
  expect(count.button).toBeNull();
  for (const { says, letters, icon, button } of lines) {
    expect([icon.colour, letters.colour]).not.toContain(PENDING[theme]);
    expect(Math.min(...button!.size)).toBeGreaterThanOrEqual(48);
    expect(button!.below).toBeCloseTo(space(4, percent), 0);
    expect(button!.letters).toBeCloseTo(letters.left, 0);
    expect(button!.describedBy).toBe(says);
  }
}

describe("the shares a phone keeps", () => {
  it("are drawn as designed on home, in light and dark, on a phone, with large text and on a desktop", async () => {
    const tab = await newTab(user, TWO_AND_TWO(user));
    await openHome(tab, 3);
    for (const [width, percent, theme] of SIZES) {
      await sized(tab, width, percent, theme);
      const page = (await tab.run(MEASURED)) as Page;
      placedAsDrawn(page, percent, theme);
      expect(page.recent! - page.notices.at(-1)!.bottom, `"Recent" at ${width}px and ${percent}%`).toBeCloseTo(space(20, percent), 0);
    }
    expect(await tab.run(`document.documentElement.outerHTML.includes(${JSON.stringify(WORDS)})`)).toBe(false);
  });

  it("are drawn as designed above the guide on an empty home", async () => {
    const tab = await newTab(empty, TWO_AND_TWO(empty));
    await openHome(tab, 3);
    for (const [width, percent, theme] of SIZES) {
      await sized(tab, width, percent, theme);
      const page = (await tab.run(MEASURED)) as Page;
      placedAsDrawn(page, percent, theme);
      expect(page.notices[0].top - page.header, `below the top bar at ${width}px and ${percent}%`).toBeCloseTo(space(24, percent), 0);
      expect(page.heading - page.notices.at(-1)!.bottom, `above the guide at ${width}px and ${percent}%`).toBeCloseTo(space(24, percent), 0);
    }
  });

  it("are one line under the account in Settings", async () => {
    const tab = await newTab(user, TWO_AND_TWO(user));
    const line = `[...document.querySelectorAll("main p")].find((one) => one.textContent === ${JSON.stringify(settingsLine(2))})`;
    await tab.open(`${app.base}/settings`, { until: `${line} !== undefined` });
    for (const [width, percent, theme] of SIZES) {
      await sized(tab, width, percent, theme);
      const drawn = (await tab.run(`(() => {
        const at = (element) => element.getBoundingClientRect();
        const line = ${line};
        const icon = line.querySelector("svg");
        const words = line.lastElementChild;
        const range = document.createRange();
        range.selectNodeContents(words);
        const letters = range.getClientRects()[0];
        const row = line.previousElementSibling;
        return { row: row.textContent.includes("Signed in as") && row.textContent.includes("Sign out"), below: at(line).top - at(row).bottom, icon: [at(icon).width, at(icon).height], gap: letters.left - at(icon).right,
          level: Math.abs((at(icon).top + at(icon).bottom) / 2 - (letters.top + letters.bottom) / 2), colours: new Set([getComputedStyle(icon).color, getComputedStyle(words).color]).size,
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      })()`)) as { row: boolean; below: number; icon: number[]; gap: number; level: number; colours: number; sideways: number };
      expect(drawn).toMatchObject({ row: true, icon: [16, 16], colours: 1, sideways: 0 });
      expect(drawn.below).toBeCloseTo(space(8, percent), 0);
      expect(drawn.gap).toBeCloseTo(space(8, percent), 0);
      expect(drawn.level).toBeLessThanOrEqual(1);
    }
  });

  it("are all drawn in one frame as home loads, and in every frame when Back shows home again, as high as it was left", async () => {
    const tab = await newTab(user, TWO_AND_TWO(user), { reducedMotion: false });
    await openHome(tab, 3);
    const loaded = (await tab.run("window.framesDrawn")) as Frame[];
    expect([...new Set(loaded.map(({ notices }) => notices))].filter((count) => count !== 0)).toEqual([3]);
    const from = loaded.findIndex(({ notices }) => notices === 3);
    expect(loaded.slice(from).every(({ notices }) => notices === 3)).toBe(true);

    await tab.run(`(scrollTo({ top: 300, behavior: "instant" }), true)`);
    await tab.run(FRAMES);
    const left = (await tab.run("window.framesDrawn.at(-1)")) as Frame;
    expect(left.top).toBe(300);
    await tab.run(`(${ROWS}[3].click(), true)`);
    await tab.waitFor(`location.pathname.startsWith("/items/") && ${ROWS}.length === 0`, "the item page");
    await tab.run(wait(1000));
    await tab.run(`(window.framesDrawn = [], history.back(), true)`);
    await tab.waitFor(`location.pathname === "/" && ${ROWS}.length >= ${NOTES}`, "home shown again");
    await tab.run(wait(1500));
    const shown = ((await tab.run("window.framesDrawn")) as Frame[]).filter(({ rows }) => rows > 0);
    expect(shown.length).toBeGreaterThan(5);
    expect([...new Set(shown.map(({ notices }) => notices))]).toEqual([3]);
    expect([...new Set(shown.map(({ height }) => height))]).toEqual([left.height]);
    expect(shown.at(-1)!.top).toBe(300);
  });

  it("go one by one with Dismiss from the keyboard, for good, with focus on the next and then on home's heading", async () => {
    const tab = await newTab(user, TWO_AND_TWO(user));
    await openHome(tab, 3);
    const pressEnter = async () => {
      await tab.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await tab.run(FRAMES);
    };
    const focused = () => tab.run(`(() => { const one = document.activeElement; return { tag: one.tagName, says: one.textContent.trim(), about: document.getElementById(one.getAttribute("aria-describedby"))?.textContent ?? null }; })()`);
    for (let presses = 0; presses < 20 && ((await focused()) as { says: string }).says !== DISMISS; presses++) await tab.pressTab();
    expect(await focused()).toMatchObject({ tag: "BUTTON", says: DISMISS, about: "An image shared 2 hours ago wasn't saved" });
    await pressEnter();
    expect(await focused()).toMatchObject({ tag: "BUTTON", says: DISMISS, about: "A link shared 3 days ago wasn't saved" });
    await pressEnter();
    expect(await focused()).toMatchObject({ tag: "H1", says: "Saved items" });
    expect(await tab.run(`${NOTICES}.length`)).toBe(1);
    const dismissed = `(async () => {
      const cache = await caches.open(${JSON.stringify(SHARE_CACHE)});
      const records = (await cache.keys()).filter((request) => new URL(request.url).pathname.startsWith("/share/record/"));
      return Promise.all(records.map(async (request) => (await (await cache.match(request)).json()).dismissed));
    })()`;
    await expect.poll(() => tab.run(dismissed), { timeout: 10_000, interval: 100 }).toEqual([true, true]);
    await openHome(tab, 1);
    await tab.run(wait(500));
    expect(((await tab.run("window.framesDrawn")) as Frame[]).every(({ notices, first }) => notices === 0 || (notices === 1 && first === waitingLines(2).line1))).toBe(true);
  });

  it("give way to the item in one frame when one is saved while home is open, and it is said once", async () => {
    const id = randomUUID();
    const share = waits(user, id);
    const tab = await newTab(user, [share]);
    await openHome(tab, 1);
    const rows = (await tab.run(`${ROWS}.length`)) as number;
    const asked = () => tab.requests().filter(({ url }) => new URL(url).pathname === "/api/items").length;
    const before = asked();
    await saveNote(user, "Saved from the phone", id);
    await parkQueuedJobs(user);
    await tab.run(`(window.framesDrawn = [], window.linesSaid = [], true)`);
    await tab.run(PUT([[recordKey(id), { ...(ended(user)[1] as object), id, kind: "note", state: "saved", cause: null }]], [share[0]]));
    await tab.run(`(navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "tuckaway-share", id: ${JSON.stringify(id)}, state: "saved" } })), true)`);
    await tab.waitFor(`${NOTICES}.length === 0`, "the notice gone");
    await tab.run(wait(3000));
    const drawn = (await tab.run("window.framesDrawn")) as Frame[];
    expect([...new Set(drawn.map(({ notices, rows }) => `${notices} notice, ${rows} rows`))]).toEqual([`1 notice, ${rows} rows`, `0 notice, ${rows + 1} rows`]);
    expect(await tab.run("window.linesSaid")).toEqual([nowSavedText(1)]);
    expect(asked() - before).toBe(1);
  });

  it("are never shown to another account that signs in on the same phone, and those that weren't saved are still there for their own", async () => {
    const tab = await newTab(user, TWO_AND_TWO(user));
    await openHome(tab, 3);
    await tab.send("Network.clearBrowserCookies");
    await tab.setCookies(app.base, empty.jar);
    await tab.open(`${app.base}/`, { until: `[...document.querySelectorAll("main h2")].some((one) => one.textContent.trim() === "Save your first item")` });
    await tab.run(wait(1000));
    expect(((await tab.run("window.framesDrawn")) as Frame[]).every(({ notices }) => notices === 0)).toBe(true);
    await tab.open(`${app.base}/settings`, { until: `document.body.innerText.includes("Signed in as")` });
    await tab.run(wait(1000));
    expect(await tab.run(`document.body.innerText.includes("kept on this phone")`)).toBe(false);
    await tab.send("Network.clearBrowserCookies");
    await tab.setCookies(app.base, user.jar);
    // The two that waited went as the other account signed in, and each has a line of its own now (USE-404).
    await openHome(tab, 4);
    expect(((await tab.run(MEASURED)) as Page).notices.map(({ button }) => button !== null)).toEqual([true, true, true, true]);
  });
});
