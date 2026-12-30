import { closeSync, openSync, readSync, statSync } from "node:fs";

import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";

import { PAGE_SIZE } from "@/lib/items/list";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { savedJustNow } from "./saved-just-now";
import { startBuiltApp, type BuiltApp } from "./start-app";

// What added-above-clear.test.ts, added-above-holds.test.ts and
// turned-away.test.ts share (USE-297; docs/DESIGN.md, "Save button"): home on
// a 320 by 640 phone, unless a case says another width, in
// Chrome with the built app's styles, left for Settings and shown again by
// Back, which reads its first page again (USE-154). That read is held while
// focus is placed from the search box by Tab, and its answer then draws,
// above the focused row, a row saved elsewhere or the image allowance's
// notice. The held read and the search's answer are the page's own fetch,
// replaced in the page; the search's answer is the first page's rows, as no
// search words are stored for notes saved straight into the database. 200%
// text is the root at 200%, as in floating-save.test.ts. Light only: colour
// plays no part. Needs `pnpm build`, the local stack, and Google Chrome or
// Chromium (README, "Checks").
//
// Three files, each with a server, a Chrome and accounts of its own, each well
// under a minute: in one file of 25 cases, every call to the page went
// unanswered from about a minute in, whatever case was running. A failed
// case prints what the page and the server could still say, and what the
// server wrote meanwhile.

// The root's text size, how far above the Save button a moved row ends at
// least, and the row the designer started from, from 1: the one Tab reaches
// that many presses after the search box.
export const SIZES = [
  [100, 12, 4],
  [200, 28, 1],
] as const;
// "Show more"'s focus ring is a 2px outline 2px outside it (FOCUS in src/components/button.tsx). A row's is drawn just inside the row.
const RING = 4;
export const ADDED = "Made-up note saved elsewhere";
// The note saved from the add sheet whose save fails (USE-172), one line long.
export const SAVING = "Made-up note on its way";
// Each title fills two lines on a phone, at either text size, where it is
// cut, as most of the rows the designer measured did: so one row added at the top
// pushes the fourth row under the button at 100%, as it did there. A one-line
// row is short enough that the fourth row stays in the room.
const TWO_LINES = "with words enough that its title fills two lines on a phone at either text size";
export const CHANGES = [
  ["a row saved elsewhere, at the top of the list", "row"],
  ["the image allowance's notice, above the list", "notice"],
] as const;
type Drawn = (typeof CHANGES)[number][1];
/** What home's held first page brings when it is let go: one of the two above, or nothing of its own. */
export type Change = Drawn | "nothing";

// The page's parts the tests read, as functions in the page.
export const PARTS = `
  const save = () => [...document.querySelectorAll("main > button")].find((b) => b.textContent.trim() === "Save" && b.checkVisibility());
  const box = () => document.querySelector('[role="search"] input');
  const links = () => [...document.querySelectorAll('main li a[href^="/items/"]')].filter((a) => a.checkVisibility());
  const more = () => [...document.querySelectorAll("main section button")].find((b) => b.textContent.trim() === "Show more");
  const notice = () => [...document.querySelectorAll("main p")].some((p) => p.textContent.startsWith("Images are paused until") && p.checkVisibility());
  const scrollTo = (top) => window.scrollTo({ top, behavior: "instant" });
  const savingRow = () => [...document.querySelectorAll("main li")].find((li) => li.textContent.includes(${JSON.stringify(SAVING)}));
  const sheet = () => document.querySelector('dialog[aria-labelledby="save-heading"]');
`;

/** Two frames, for the page to settle. */
export async function settle(tab: ChromeTab) {
  await tab.run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
}

const pause = (tab: ChromeTab, ms: number) => tab.run(`new Promise((done) => setTimeout(() => done(true), ${ms}))`);

/**
 * Tab, as a keyboard presses it, to the next control that is not a row's
 * Delete. Each row's Delete comes after its link (USE-214), and these tests
 * count rows and "Show more", so Tab is pressed once more past a Delete.
 */
export async function pressTab(tab: ChromeTab) {
  do {
    await tab.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  } while ((await tab.run(`document.activeElement?.hasAttribute("data-row-delete") === true`)) === true);
}

/** Enter, as a keyboard presses it, and the page settled. */
export async function pressEnter(tab: ChromeTab) {
  await tab.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await settle(tab);
}

/** Focus put in the search box, then Tab `times` over, and the page settled. */
export async function tabFromBox(tab: ChromeTab, times: number) {
  await tab.run(`(() => { ${PARTS} box().focus(); return true; })()`);
  for (let n = 0; n < times; n++) await pressTab(tab);
  await settle(tab);
}

/** Which row has focus, from 1, or 0 for none. */
export const focusedRow = (tab: ChromeTab) => tab.run(`(() => { ${PARTS} return links().indexOf(document.activeElement) + 1; })()`) as Promise<number>;

/** Where the change will be drawn: just above the first row, which is on screen or above it. */
export const firstRowOnScreen = (tab: ChromeTab) => tab.run(`(() => { ${PARTS} return links()[0].getBoundingClientRect().top >= 0; })()`) as Promise<boolean>;

/** A search typed in the box, and its results drawn in place of the list. */
export async function searchFor(tab: ChromeTab) {
  await tab.run(`(() => { ${PARTS} box().focus(); return true; })()`);
  await tab.send("Input.insertText", { text: "made-up" });
  await tab.waitFor(
    `(() => { ${PARTS} return document.querySelector('[aria-label="Clear search"]') !== null && [...document.querySelectorAll("main section h2")].some((h) => /^\\d+ matches$/.test(h.textContent.trim())) && links().length >= ${PAGE_SIZE}; })()`,
    "the search's results",
  );
  await settle(tab);
}

export type Where = { same: boolean; nothing: boolean; moved: number; shifted: number; top: number; clear: number; below: boolean };

// Where the control in `window.before` is now, as `Where` says.
const WHERE = `
  const element = window.before.element;
  const row = element.matches?.("li a") ? element.closest("li") : element;
  const rect = row.getBoundingClientRect();
  const ring = row === element && element !== document.body ? rect.bottom + ${RING} : rect.bottom;
  return {
    same: document.activeElement === element,
    nothing: document.activeElement === document.body,
    moved: Math.round(scrollY - window.before.scrollY),
    shifted: Number((element.getBoundingClientRect().top - window.before.top).toFixed(1)),
    top: Math.round(rect.top),
    clear: Number(((save()?.getBoundingClientRect().top ?? innerHeight) - ring).toFixed(1)),
    below: rect.top >= innerHeight,
  };
`;

/**
 * Lets the held first page go and waits until `drawn` holds. Then where the
 * control that had focus is: whether focus is still on it, how far the page
 * scrolled and how far the control moved on screen meanwhile, where its top
 * is, how far its ring ends above the Save button, and whether it is below
 * the screen. A row is measured by the row its link fills.
 */
export async function letGo(tab: ChromeTab, drawn: string, what: string): Promise<Where> {
  await tab.run(`(() => {
    const element = document.activeElement;
    window.before = { element, scrollY, top: element.getBoundingClientRect().top };
    for (const send of window.held.splice(0)) send();
    return true;
  })()`);
  await tab.waitFor(`(() => { ${PARTS} return ${drawn}; })()`, what);
  await settle(tab);
  return (await tab.run(`(() => { ${PARTS} ${WHERE} })()`)) as Where;
}

/** The held first page let go, and its `change` drawn: `letGo`'s answer. */
export const release = (tab: ChromeTab, change: Drawn): Promise<Where> =>
  letGo(tab, change === "row" ? `links()[0]?.textContent.includes(${JSON.stringify(ADDED)})` : "notice()", "the change drawn");

/**
 * A note saved from the add sheet, with its save held by the page's fetch:
 * the sheet closes at the tap, and the row reads "Saving…" at the top of the
 * list until `failSave` answers it (USE-172). Nothing reaches the server.
 */
export async function saveHeld(tab: ChromeTab) {
  await tab.run(`(() => { ${PARTS}
    window.saves = [];
    const before = window.fetch;
    window.fetch = (input, init) => (String(input) === "/api/capture" && init?.method === "POST" ? new Promise((answer) => window.saves.push(answer)) : before(input, init));
    save().focus();
    save().click();
    return true;
  })()`);
  await tab.waitFor(`(() => { ${PARTS} return sheet().open && document.activeElement?.id === "save-text"; })()`, "the add sheet open, with focus in its field");
  await tab.send("Input.insertText", { text: SAVING });
  await tab.run(`(() => { ${PARTS} sheet().querySelector('button[type="submit"]').click(); return true; })()`);
  await tab.waitFor(
    `(() => { ${PARTS} return !sheet().open && !sheet().checkVisibility() && window.saves.length === 1 && savingRow()?.textContent.includes("Saving…"); })()`,
    "the sheet gone, and the row saving",
  );
  await settle(tab);
}

/**
 * With the page at its top, the first row, from 1, that doesn't end at least
 * `clearance` above the Save button, less a pixel: the first the row saving
 * has pushed out of the room. 0 for none.
 */
export const firstRowPastRoom = (tab: ChromeTab, clearance: number) =>
  tab.run(`(() => { ${PARTS}
    scrollTo(0);
    const room = save().getBoundingClientRect().top - ${clearance - 1};
    return links().findIndex((a) => a.closest("li").getBoundingClientRect().bottom > room) + 1;
  })()`) as Promise<number>;

/**
 * The page scrolled so that the focused row ends `clear` px above the Save
 * button, as rows-grow.test.ts places its rows: Chrome may have centred it
 * as Tab reached it. Then how far above the button it ends.
 */
export async function placeFocusedRow(tab: ChromeTab, clear: number): Promise<number> {
  const placed = (await tab.run(`(() => { ${PARTS}
    const row = document.activeElement.closest("li");
    const wanted = save().getBoundingClientRect().top - ${clear};
    scrollTo(scrollY + row.getBoundingClientRect().bottom - wanted);
    return Number((save().getBoundingClientRect().top - row.getBoundingClientRect().bottom).toFixed(1));
  })()`)) as number;
  await settle(tab);
  return placed;
}

/** Where the row still saving is drawn: its top and bottom, the screen's height, and how far the page is scrolled. */
export const savingRowPlace = (tab: ChromeTab) =>
  tab.run(`(() => { ${PARTS} const rect = savingRow().getBoundingClientRect(); return { top: Number(rect.top.toFixed(1)), bottom: Number(rect.bottom.toFixed(1)), screen: innerHeight, scrollY }; })()`) as Promise<{ top: number; bottom: number; screen: number; scrollY: number }>;

/**
 * Answers the held save with a server error and waits until its row reads
 * "Not saved", with its reason and buttons. Then where the control that had
 * focus is, as `release` says, how many pixels taller the row grew, and how
 * far above the Save button the focused row ended before.
 */
export async function failSave(tab: ChromeTab): Promise<Where & { grew: number; clearBefore: number }> {
  await tab.run(`(() => { ${PARTS}
    const element = document.activeElement;
    const clearBefore = Number((save().getBoundingClientRect().top - element.closest("li").getBoundingClientRect().bottom).toFixed(1));
    window.before = { element, scrollY, top: element.getBoundingClientRect().top, height: savingRow().getBoundingClientRect().height, clearBefore };
    for (const answer of window.saves.splice(0)) answer(new Response(null, { status: 500 }));
    return true;
  })()`);
  await tab.waitFor(`(() => { ${PARTS} return savingRow()?.textContent.includes("Not saved") && savingRow().querySelector("button") !== null; })()`, "the row turned Not saved");
  await settle(tab);
  const where = `(() => { ${WHERE} })()`;
  return (await tab.run(`(() => { ${PARTS} return { ...${where}, grew: Math.round(savingRow().getBoundingClientRect().height - window.before.height), clearBefore: window.before.clearBefore }; })()`)) as Where & { grew: number; clearBefore: number };
}

/** The answer to `call` as text, or that none came within `ms`. */
async function within(ms: number, call: Promise<unknown>): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = new Promise<string>((done) => {
    timer = setTimeout(() => done(`no answer within ${ms / 1000} s`), ms);
  });
  try {
    return await Promise.race([call.then((value) => JSON.stringify(value), (error: unknown) => `threw: ${String(error).split("\n")[0]}`), quiet]);
  } finally {
    clearTimeout(timer);
  }
}

// Where the page is and whether it still draws and runs timers. No row's
// text: only how many rows there are, and the page's headings.
const PAGE_NOW = `(() => ({
  path: location.pathname,
  visibility: document.visibilityState,
  focused: document.hasFocus(),
  rows: document.querySelectorAll('main li a[href^="/items/"]').length,
  headings: [...document.querySelectorAll("h1, h2")].map((h) => h.textContent.trim()).slice(0, 4),
}))()`;

async function probe(tab: ChromeTab): Promise<string> {
  const page = await within(3000, tab.run(PAGE_NOW));
  const frame = await within(2000, tab.run(`new Promise((done) => requestAnimationFrame(() => done("drawn")))`));
  const timer = await within(2000, tab.run(`new Promise((done) => setTimeout(() => done("ran"), 50))`));
  // Named for no account, so 400 while the page's session holds and 401 once it has ended.
  const session = await within(3000, tab.run(`fetch("/api/session").then((reply) => reply.status)`));
  return `${page}; a frame: ${frame}; a timer: ${timer}; /api/session from the page: ${session}`;
}

/**
 * Home with its first page held after Back, on a built server of its own
 * with this run's made-up main key, for accounts named after `name`: one
 * with a page and one more of two-line notes, so that the list runs well
 * past the screen and ends with "Show more"; with `long`, one with two pages
 * and one more, so that "Show more"'s first answer has more after it; and,
 * with `empty`, one with nothing saved, whose home is the guide.
 */
export function heldHome(name: string, { long = false, empty = false }: { long?: boolean; empty?: boolean } = {}) {
  let app: BuiltApp;
  let chrome: Chrome;
  let owner: SessionUser;
  let ownerId: string;
  let longUser: SessionUser | undefined;
  let emptyUser: SessionUser | undefined;
  let startedAt = 0;
  let logFrom = 0;
  const tabs: { tab: ChromeTab; who: SessionUser }[] = [];

  beforeAll(async () => {
    // Its stdout too: the app's own lines, such as a read turned away for the account's limits, go there.
    app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! }, { stdout: true });
    const made = await createUserWithData(name);
    for (let n = 1; n <= PAGE_SIZE + 1; n++) {
      const { error } = await admin.from("items").insert(await sealedItem({ user_id: made.id, kind: "note", user_note: `Made-up note ${n}, ${TWO_LINES}`, skip_ai: true }));
      if (error) throw new Error(`note ${n}: ${error.message}`);
    }
    await parkQueuedJobs(made);
    ownerId = made.id;
    owner = await signIn(made, { secure: true });
    if (long) {
      const madeLong = await createUserWithData(`${name}-long`);
      for (let n = 1; n <= 2 * PAGE_SIZE + 1; n++) {
        const { error } = await admin.from("items").insert(await sealedItem({ user_id: madeLong.id, kind: "note", user_note: `Made-up note ${n}`, skip_ai: true }));
        if (error) throw new Error(`long note ${n}: ${error.message}`);
      }
      await parkQueuedJobs(madeLong);
      longUser = await signIn(madeLong, { secure: true });
    }
    if (empty) {
      const madeEmpty = await createUserWithData(`${name}-empty`);
      const { error } = await admin.from("items").delete().eq("user_id", madeEmpty.id);
      if (error) throw new Error(`empty the library: ${error.message}`);
      await parkQueuedJobs(madeEmpty);
      emptyUser = await signIn(madeEmpty, { secure: true });
    }
    chrome = await launchChrome();
    startedAt = Date.now();
  }, 120_000);

  beforeEach(() => {
    logFrom = statSync(app.log).size;
  });

  // Each case's tab is emptied once it is done, so that the pages left
  // behind, all of one site, can't slow the next ones. A failed case's tab
  // is asked what it can still say first.
  afterEach(async ({ task }) => {
    const done = tabs.splice(0);
    if (task.result?.state === "fail") {
      const lines = [`${task.name}, ${Math.round((Date.now() - startedAt) / 1000)} s after the setup:`];
      for (const { tab, who } of done) lines.push(`  the page: ${await probe(tab)}`, `  /api/items for its account: ${await listStatus(who)}`);
      lines.push("  what the server wrote during the case:", ...serverLines().map((line) => `    ${line}`));
      console.error(lines.join("\n"));
    }
    for (const { tab } of done) await tab.send("Page.navigate", { url: "about:blank" }).catch(() => {});
  });

  afterAll(async () => {
    await chrome?.close();
    app?.stop();
    if (owner) await deleteUser(owner);
    if (longUser) await deleteUser(longUser);
    if (emptyUser) await deleteUser(emptyUser);
  });

  /** The status the list answers the account with now, and its wait if it is turned away. Never its rows. */
  async function listStatus(who: SessionUser): Promise<string> {
    try {
      const reply = await fetch(`${app.base}/api/items`, {
        headers: { cookie: cookieHeader(who.jar), origin: app.base, "sec-fetch-site": "same-origin" },
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      await reply.body?.cancel();
      const wait = reply.headers.get("retry-after");
      return wait ? `${reply.status}, Retry-After ${wait}` : String(reply.status);
    } catch (error) {
      return `no answer: ${String(error).split("\n")[0]}`;
    }
  }

  /** The last lines the server wrote since the case began. */
  function serverLines(): string[] {
    const size = statSync(app.log).size;
    if (size <= logFrom) return ["(nothing)"];
    const buffer = Buffer.alloc(size - logFrom);
    const fd = openSync(app.log, "r");
    try {
      readSync(fd, buffer, 0, buffer.length, logFrom);
    } finally {
      closeSync(fd);
    }
    return buffer.toString("utf8").split("\n").filter(Boolean).slice(-40);
  }

  /**
   * A new tab `width` wide and 640px tall, signed in, on home with its root
   * text at `percent`, and the page's fetch replaced: once `window.holding` is
   * set, the first page's request is held until `release` lets it go, with the
   * allowance's notice added to its answer when `window.change` says so; a
   * search is answered with the first page's rows; and "Show more"'s page
   * brings the notice too when `window.pageNotice` is set. Its one pointer
   * is a touch screen, as on a phone, whatever this computer has: with a
   * mouse or trackpad, as on a Mac, every row keeps room at its end for its
   * 44px Delete (USE-214), so its lines wrap at other words than on a phone.
   */
  async function home(percent: number, width = 320, who: "owner" | "long" | "empty" = "owner"): Promise<ChromeTab> {
    const user = who === "long" ? longUser! : who === "empty" ? emptyUser! : owner;
    const tab = await chrome.newTab();
    tabs.push({ tab, who: user });
    await tab.bringToFront();
    await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: width < 768 });
    await tab.emulate({ touch: true, reducedMotion: false });
    await tab.setCookies(app.base, user.jar);
    // As if saved just now, so that no row's time words, and so its height, change during the case (USE-352).
    await savedJustNow(user);
    const until = who === "empty" ? `[...document.querySelectorAll("main h2")].some((h) => h.textContent.trim() === "Save your first item")` : `document.querySelectorAll('main li a[href^="/items/"]').length >= ${PAGE_SIZE}`;
    await tab.open(`${app.base}/`, { until });
    await tab.run(`(() => {
      window.held = [];
      const real = window.fetch.bind(window);
      // As the server words it when the day's images are used up (USE-219): reached, until tomorrow.
      const allowance = () => ({ usedBytes: 302000000, budgetBytes: 300000000, resetsAt: new Date(Date.now() + 86400000).toISOString(), reached: true });
      window.fetch = (input, init) => {
        const address = String(input);
        if (address === "/api/items" && window.holding) {
          return new Promise((resolve, reject) => window.held.push(() => real(input, init).then(async (response) => {
            if (window.change !== "notice" || response.status !== 200) return response;
            return Response.json({ ...(await response.json()), dataBudget: allowance() });
          }).then(resolve, reject)));
        }
        // "Show more"'s page, with the allowance's notice when window.pageNotice says so.
        if (address.startsWith("/api/items?cursor=") && window.pageNotice) {
          return real(input, init).then(async (response) => (response.status === 200 ? Response.json({ ...(await response.json()), dataBudget: allowance() }) : response));
        }
        if (address === "/api/search") {
          return real("/api/items", { headers: init.headers }).then((response) => response.json()).then((page) => Response.json({
            owner: page.owner,
            more: false,
            items: page.items.map((item) => ({ ...item, titleFrom: "note", match: { in: ["note"], meaning: false } })),
          }));
        }
        return real(input, init);
      };
      return true;
    })()`);
    await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
    await settle(tab);
    return tab;
  }

  /** A note saved for the account, as from another device. Returns its id. */
  async function saveElsewhere(): Promise<string> {
    const row = await sealedItem({ user_id: ownerId, kind: "note", user_note: ADDED, skip_ai: true });
    const { error } = await admin.from("items").insert(row);
    if (error) throw new Error(`${ADDED}: ${error.message}`);
    return row.id;
  }

  async function removeItem(id: string) {
    const { error } = await admin.from("items").delete().eq("id", id);
    if (error) throw new Error(`delete: ${error.message}`);
  }

  /**
   * Home left for Settings, `change` made meanwhile, and home shown again by
   * Back, with its first page asked for again and held. The case is run, and
   * the row saved for it removed again.
   */
  async function awayAndBack(tab: ChromeTab, change: Change, then: () => Promise<void>) {
    await tab.run(`(window.holding = true, window.change = ${JSON.stringify(change)}, true)`);
    await tab.run(`(document.querySelector('header a[href="/settings"]').click(), true)`);
    await tab.waitFor(`location.pathname === "/settings" && [...document.querySelectorAll("h1")].some((h) => h.textContent.trim() === "Settings" && h.checkVisibility())`, "the settings page");
    const added = change === "row" ? await saveElsewhere() : null;
    try {
      await tab.run(`(history.back(), true)`);
      await tab.waitFor(`(() => { ${PARTS} return location.pathname === "/" && links().length > 0 && window.held.length > 0; })()`, "home shown again, its first page asked for again");
      // Focus placed as home places it after Back (USE-188), before this test moves it.
      await pause(tab, 300);
      await then();
    } finally {
      if (added) await removeItem(added);
    }
  }

  return { home, awayAndBack, account: (who: "owner" | "empty") => (who === "empty" ? emptyUser! : owner).id };
}

// Made up for a trial of the code scan. Never merged.
export const trialLineSaying = (words: string) => `[...document.querySelectorAll(".trial-three")].find((entry) => entry.textContent === ${JSON.stringify(words)})`;
