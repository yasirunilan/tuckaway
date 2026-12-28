import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { PAGE_SIZE } from "@/lib/items/list";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedContent, sealedItem, type TestUser } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { savedJustNow } from "./saved-just-now";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A waiting row that fills in by itself never leaves the focused control
// under the floating Save button (USE-336 with USE-297's rule; docs/DESIGN.md,
// "Save button" and "Home's waiting rows"), in Chrome with the built app's
// styles, on a 320 by 640 phone at 100% and 200% text:
// - a waiting row above the focused row is finished with a title of two
//   lines, so it grows by a line, and pushes the focused row down;
// - the focused row itself is finished and grows, its last line ending under
//   the Save button unless the page moves;
// - on the screen for a list that couldn't be loaded, at 200% text, the
//   focused "Added in this visit" row is finished and grows.
// These are finished as ones that couldn't be read. Since USE-172 a waiting
// row's line says it is saved, then that it is being read ("Saved just now ·
// Reading this note…"), which at 320px takes more lines than a ready row's,
// which gives only the time after the kind. So a row turning ready there can
// grow by less than its title's new line, or get shorter. A row that couldn't
// be read keeps a line as long ("Saved just now · Note couldn't be read"), so
// it grows by the line. Then, as the product owner asked (USE-172):
// - a waiting row above the focused row turns ready and grows, on a 412 by
//   640 phone at 100% text, where the waiting line fits on one line as the
//   ready one does, so the title's new line is all the change;
// - a waiting row above the focused row turns ready and gets shorter, at 320
//   by 640 and 200% text: nothing on screen above it moves, the page doesn't
//   move, and focus stays on its control, clear of the Save button. It is
//   finished with a title of one line, as its waiting title is, so only its
//   line changes, and it gets shorter whatever the time says. With the
//   two-line title it gets shorter at "Just now" but taller from "1 minute
//   ago", when the ready line wraps once more (measured in Chrome with the
//   built styles: 218.4px waiting, 189.8px or 226.2px ready).
// The rows are made once, and a case can start more than a minute after
// them, when every row's time words change, and at 320px and 200% text its
// height with them. So each case moves the listed account's rows forward to
// just before it opens home (saved-just-now.ts): every row then says "Just
// now" for the whole case, whenever in the run it comes, and the case checks
// that no row's time words changed while it ran (USE-352).
// Each time the focused row starts 2px clear of the room the rule keeps
// (12px above the button at 100% text, 28px at 200%), so the growth alone
// would leave it short of that; the page then moves just enough that the
// whole row ends inside the room, with focus still on its link. The status
// asks are held in the page until the row has been finished as the worker
// finishes it, so the case doesn't race the ask. These cases are apart from
// added-above-clear.test.ts because each waits for home's own ask, about 10
// seconds in, with a Chrome of its own (headless Chrome can stop drawing
// about a minute in with the Mac's display asleep). Needs `pnpm build`, the
// local stack, and Google Chrome or Chromium (README, "Checks").

// The root's text size, how far above the Save button the row ends at least, and the row that waits, from 1.
const SIZES = [
  [100, 12, 6],
  [200, 28, 4],
] as const;
// Made-up words only. The finished title fills two lines on a phone at either text size, where it is cut.
const TWO_LINES = "Made-up finished title with words enough that it fills two lines on a phone at either text size";
const WAITING = "Waiting note";
const NOTE = "Made-up ready note";
// Made-up words that fill one line on a 320px phone at 200% text, as the waiting title does.
const ONE_LINE = "Made-up note";

let app: BuiltApp;
let listed: SessionUser;
let failing: SessionUser;
let chrome: Chrome | undefined;
let base = 0;
const made: string[] = [];

/** The account's own seeded rows made old and finished, so only the case's rows wait and they lead the list. */
async function outOfTheWay(user: TestUser) {
  const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const { error } = await admin.from("items").update({ status: "ready", created_at: old }).eq("user_id", user.id);
  if (error) throw new Error(`out of the way: ${error.message}`);
  await parkQueuedJobs(user);
}

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so the titles sealed here are drawn.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  base = Date.now();
  const one = await createUserWithData("rows-grow");
  await outOfTheWay(one);
  // Two-line rows, ready and not analyzed, newest first: note 1 at the top.
  for (let n = 1; n <= PAGE_SIZE; n++) {
    const { error } = await admin
      .from("items")
      .insert(await sealedItem({ user_id: one.id, kind: "note", user_note: `${NOTE} ${n}, ${TWO_LINES}`, skip_ai: true, created_at: new Date(base - n * 1000).toISOString() }));
    if (error) throw new Error(`note ${n}: ${error.message}`);
  }
  listed = await signIn(one, { secure: true });
  // The list fails to load for this one: a row whose saved time the list can't read
  // ("infinity") makes home's first page a failed read, and the error screen shows.
  const two = await createUserWithData("rows-grow-error");
  await outOfTheWay(two);
  const broken = await sealedItem({ user_id: two.id, kind: "note", user_note: NOTE, skip_ai: true });
  const inserted = await admin.from("items").insert(broken);
  if (inserted.error) throw new Error(`broken: ${inserted.error.message}`);
  const forever = await admin.from("items").update({ created_at: "infinity" }).eq("id", broken.id);
  if (forever.error) throw new Error(`infinity: ${forever.error.message}`);
  failing = await signIn(two, { secure: true });
}, 120_000);

afterEach(async () => {
  await chrome?.close();
  chrome = undefined;
  for (const id of made.splice(0)) await admin.from("items").delete().eq("id", id);
});

afterAll(async () => {
  app?.stop();
  await deleteUser(listed);
  await deleteUser(failing);
});

// The page's parts the cases read, as functions in the page.
const PARTS = `
  const save = () => [...document.querySelectorAll("main > button")].find((b) => b.textContent.trim() === "Save" && b.checkVisibility());
  const sheet = () => document.querySelector('dialog[aria-labelledby="save-heading"]');
  const field = () => document.getElementById("save-text");
  const links = () => [...document.querySelectorAll('main li a[href^="/items/"]')].filter((a) => a.checkVisibility());
  const linkOf = (id) => document.querySelector('main li a[href="/items/' + id + '"]');
  const rowOf = (id) => linkOf(id).closest("li");
  // Each row's address and its time words, in either case: a waiting row's are mid-sentence ("Saved just now"), a ready row's not.
  const times = () => links().map((a) => a.getAttribute("href") + " " + (a.closest("li").querySelector("time")?.textContent.toLowerCase() ?? ""));
`;

/**
 * `who`'s home in a new Chrome, `width` by 640, with its root text at `percent`,
 * and the page's fetch replaced so that every status ask is held while
 * `window.holdAsks` is set, until `letAsksGo` sends them. Its one pointer is
 * a touch screen, as on a phone, whatever this computer has: with a mouse or
 * trackpad, as on a Mac, every row keeps room at its end for its 44px
 * Delete (USE-214), so its lines wrap at other words than on a phone.
 */
async function home(who: SessionUser, percent: number, until: string, width = 320): Promise<ChromeTab> {
  chrome = await launchChrome();
  const tab = await chrome.newTab();
  await tab.bringToFront();
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.emulate({ touch: true, reducedMotion: false });
  await tab.setCookies(app.base, who.jar);
  // The listed account's rows, the case's waiting row among them, as if saved just now. The other account's are saved in its case.
  if (who === listed) base += await savedJustNow(listed);
  await tab.open(`${app.base}/`, { until });
  await tab.run(`(() => {
    window.holdAsks = true;
    window.heldAsks = [];
    window.asked = 0;
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (!String(input).startsWith("/api/items/status")) return real(input, init);
      window.asked += 1;
      if (!window.holdAsks) return real(input, init);
      return new Promise((resolve, reject) => window.heldAsks.push(() => real(input, init).then(resolve, reject)));
    };
    return true;
  })()`);
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
  await settle(tab);
  return tab;
}

async function settle(tab: ChromeTab) {
  await tab.run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
}

const letAsksGo = (tab: ChromeTab) => tab.run(`(() => { window.holdAsks = false; for (const send of window.heldAsks.splice(0)) send(); return true; })()`);

/** A note saved for the account as from another device, waiting to be read, as row `at` of the list. Returns its id. */
async function waitingRow(user: TestUser, at: number): Promise<string> {
  const row = await sealedItem({ user_id: user.id, kind: "note", user_note: WAITING, skip_ai: false, created_at: new Date(base - (at - 0.5) * 1000).toISOString() });
  const { error } = await admin.from("items").insert(row);
  if (error) throw new Error(`waiting: ${error.message}`);
  made.push(row.id);
  await parkQueuedJobs(user);
  return row.id;
}

type Finished = "failed" | "ready";

/** The row finished as the worker finishes it, by default as one it couldn't read: its title, sealed with the account's key, then its state. */
async function finish(user: { id: string }, id: string, status: Finished = "failed", title = TWO_LINES) {
  const content = await admin.from("item_content").insert(await sealedContent({ item_id: id, user_id: user.id, title }));
  if (content.error) throw new Error(`content: ${content.error.message}`);
  const done = await admin.from("items").update({ status }).eq("id", id);
  if (done.error) throw new Error(`${status}: ${done.error.message}`);
}

/** Focus on `focusId`'s link, with no scroll, then the page scrolled so that its row ends `clear` px above the Save button. */
async function focusAt(tab: ChromeTab, focusId: string, clear: number) {
  const placed = (await tab.run(`(() => { ${PARTS}
    linkOf(${JSON.stringify(focusId)}).focus({ preventScroll: true });
    const wanted = save().getBoundingClientRect().top - ${clear};
    window.scrollTo({ top: scrollY + rowOf(${JSON.stringify(focusId)}).getBoundingClientRect().bottom - wanted, behavior: "instant" });
    return Number((save().getBoundingClientRect().top - rowOf(${JSON.stringify(focusId)}).getBoundingClientRect().bottom).toFixed(1));
  })()`)) as number;
  await settle(tab);
  // Within a pixel: the page scrolls by whole pixels, and a row may end half way through one.
  expect(Math.abs(placed - clear), `the row placed where the case starts: ${placed} px above Save`).toBeLessThanOrEqual(1);
}

type Grown = { same: boolean; moved: number; grew: number; top: number; clear: number; clearBefore: number };

type Shorter = Grown & { above: number; rows: number };

/** Lets the held asks go once the row is finished, waits for it to be drawn finished, and says where the focused row is then. */
async function grow(tab: ChromeTab, user: { id: string }, waitingId: string, focusId: string, status: Finished = "failed"): Promise<Grown> {
  return (await finished(tab, user, waitingId, focusId, status)) as Grown;
}

/**
 * As `grow`, with the finished row's `title`, and how far the rows on screen
 * at and above the finished one moved, the most of any of them, to a tenth of
 * a pixel, with how many there were.
 */
async function finished(tab: ChromeTab, user: { id: string }, waitingId: string, focusId: string, status: Finished, title = TWO_LINES): Promise<Shorter> {
  await tab.run(`(() => { ${PARTS}
    const row = rowOf(${JSON.stringify(focusId)});
    const waiting = rowOf(${JSON.stringify(waitingId)}).getBoundingClientRect();
    // The rows on screen whose bottom is at or above the finished row's: their links and tops.
    const above = links().map((a) => [a.getAttribute("href"), a.closest("li").getBoundingClientRect()]).filter(([, r]) => r.bottom > 0 && r.bottom <= waiting.bottom + 0.5).map(([href, r]) => [href, r.top]);
    window.before = { element: document.activeElement, scrollY, height: waiting.height, clear: save().getBoundingClientRect().top - row.getBoundingClientRect().bottom, above, times: times() };
    return true;
  })()`);
  await finish(user, waitingId, status, title);
  await letAsksGo(tab);
  await tab.waitFor(`(() => { ${PARTS} return linkOf(${JSON.stringify(waitingId)})?.textContent.includes(${JSON.stringify(title.slice(0, 30))}); })()`, "the waiting row drawn finished");
  await settle(tab);
  const { timesBefore, timesAfter, ...where } = (await tab.run(`(() => { ${PARTS}
    const rect = rowOf(${JSON.stringify(focusId)}).getBoundingClientRect();
    return {
      timesBefore: window.before.times,
      timesAfter: times(),
      same: document.activeElement === window.before.element,
      moved: Math.round(scrollY - window.before.scrollY),
      grew: Number((rowOf(${JSON.stringify(waitingId)}).getBoundingClientRect().height - window.before.height).toFixed(1)),
      top: Math.round(rect.top),
      clear: Number((save().getBoundingClientRect().top - rect.bottom).toFixed(1)),
      clearBefore: Number(window.before.clear.toFixed(1)),
      rows: window.before.above.length,
      above: Number(Math.max(0, ...window.before.above.map(([href, top]) => Math.abs(document.querySelector('main li a[href="' + href + '"]').closest("li").getBoundingClientRect().top - top))).toFixed(1)),
    };
  })()`)) as Shorter & { timesBefore: string[]; timesAfter: string[] };
  // What the case measured is the finished row alone, not a minute passing.
  expect(timesAfter, "every row's time words as they were before the row was finished").toEqual(timesBefore);
  return where;
}

const LISTED = `document.querySelectorAll('main li a[href^="/items/"]').length >= ${PAGE_SIZE}`;

describe("a waiting row on home that fills in by itself", () => {
  for (const [percent, clearance, at] of SIZES) {
    describe(`on a 320 by 640 phone at ${percent} per cent text`, () => {
      it("above the focused row: the page moves just enough, and focus stays", async () => {
        const waitingId = await waitingRow(listed, at);
        const tab = await home(listed, percent, LISTED);
        const focusId = (await tab.run(`(() => { ${PARTS} const all = links(); const i = all.indexOf(linkOf(${JSON.stringify(waitingId)})); return all[i + 1].getAttribute("href").slice(7); })()`)) as string;
        await focusAt(tab, focusId, clearance + 2);
        const result = await grow(tab, listed, waitingId, focusId);
        // Without the move the growth would leave the row short of the room.
        expect(result.grew, JSON.stringify(result)).toBeGreaterThan(4);
        expect(result.clearBefore - result.grew).toBeLessThan(clearance - 1);
        expect(result, JSON.stringify(result)).toMatchObject({ same: true });
        expect(result.moved, `the page moved down: ${JSON.stringify(result)}`).toBeGreaterThan(0);
        expect(result.top, "the row is whole on screen").toBeGreaterThanOrEqual(0);
        expect(result.clear, `the row ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
      }, 60_000);

      it("the focused row itself: the page moves just enough that the whole row ends inside the room, and focus stays", async () => {
        const waitingId = await waitingRow(listed, at);
        const tab = await home(listed, percent, LISTED);
        await focusAt(tab, waitingId, clearance + 2);
        const result = await grow(tab, listed, waitingId, waitingId);
        expect(result.grew, JSON.stringify(result)).toBeGreaterThan(4);
        expect(result.clearBefore - result.grew).toBeLessThan(clearance - 1);
        expect(result, JSON.stringify(result)).toMatchObject({ same: true });
        expect(result.moved, `the page moved down: ${JSON.stringify(result)}`).toBeGreaterThan(0);
        expect(result.top, "the row is whole on screen").toBeGreaterThanOrEqual(0);
        expect(result.clear, `the row ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
      }, 60_000);
    });
  }
});

describe("a waiting row that turns ready (USE-172)", () => {
  it("on a 412 by 640 phone at 100 per cent text, above the focused row: it grows by its title's new line, the page moves just enough, and focus stays", async () => {
    const [clearance, at] = [12, 6];
    const waitingId = await waitingRow(listed, at);
    const tab = await home(listed, 100, LISTED, 412);
    const focusId = (await tab.run(`(() => { ${PARTS} const all = links(); const i = all.indexOf(linkOf(${JSON.stringify(waitingId)})); return all[i + 1].getAttribute("href").slice(7); })()`)) as string;
    await focusAt(tab, focusId, clearance + 2);
    const result = await grow(tab, listed, waitingId, focusId, "ready");
    expect(result.grew, JSON.stringify(result)).toBeGreaterThan(4);
    expect(result.clearBefore - result.grew).toBeLessThan(clearance - 1);
    expect(result, JSON.stringify(result)).toMatchObject({ same: true });
    expect(result.moved, `the page moved down: ${JSON.stringify(result)}`).toBeGreaterThan(0);
    expect(result.top, "the row is whole on screen").toBeGreaterThanOrEqual(0);
    expect(result.clear, `the row ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
  }, 60_000);

  it("on a 320 by 640 phone at 200 per cent text, above the focused row, with a title of one line: it gets shorter, nothing on screen above it moves, the page doesn't move, and focus stays clear of Save", async () => {
    const [clearance, at] = [28, 4];
    const waitingId = await waitingRow(listed, at);
    const tab = await home(listed, 200, LISTED);
    const focusId = (await tab.run(`(() => { ${PARTS} const all = links(); const i = all.indexOf(linkOf(${JSON.stringify(waitingId)})); return all[i + 1].getAttribute("href").slice(7); })()`)) as string;
    await focusAt(tab, focusId, clearance + 2);
    const result = await finished(tab, listed, waitingId, focusId, "ready", ONE_LINE);
    expect(result.grew, `the row got shorter: ${JSON.stringify(result)}`).toBeLessThan(-4);
    expect(result, JSON.stringify(result)).toMatchObject({ same: true, moved: 0, above: 0 });
    expect(result.rows, "the finished row and those above it on screen were measured").toBeGreaterThanOrEqual(1);
    expect(result.top, "the row is whole on screen").toBeGreaterThanOrEqual(0);
    expect(result.clear, `the row ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
  }, 60_000);
});

describe("on the screen for a list that couldn't be loaded, at 200 per cent text", () => {
  it("a focused row saved in this visit that fills in by itself: the page moves just enough, and focus stays", async () => {
    const clearance = 28;
    const tab = await home(failing, 200, `document.body.textContent.includes("Couldn't load your items")`);
    // Three notes saved from this screen: the first saved is the lowest of them.
    const ids: string[] = [];
    for (let n = 1; n <= 3; n++) {
      await tab.run(`(() => { ${PARTS} save().focus(); save().click(); return true; })()`);
      await tab.waitFor(`(() => { ${PARTS} return sheet().open && document.activeElement === field(); })()`, "the add sheet open");
      await tab.run(`(() => { for (const a of document.getAnimations()) if (a.transitionProperty) a.finish(); return true; })()`);
      await tab.send("Input.insertText", { text: `${WAITING} ${n}` });
      await tab.run(`(() => { ${PARTS} sheet().querySelector('button[type="submit"]').click(); return true; })()`);
      await tab.waitFor(`(() => { ${PARTS} return !sheet().open && links().some((link) => link.textContent.includes(${JSON.stringify(`${WAITING} ${n}`)})); })()`, `saved note ${n}`);
      await tab.run(`(() => { for (const a of document.getAnimations()) if (a.transitionProperty) a.finish(); return true; })()`);
      const href = (await tab.run(`(() => { ${PARTS} return links().find((link) => link.textContent.includes(${JSON.stringify(`${WAITING} ${n}`)})).getAttribute("href"); })()`)) as string;
      ids.push(href.slice(7));
    }
    made.push(...ids);
    await parkQueuedJobs(failing);
    // The label since USE-172, as rows not saved can be there too.
    expect(await tab.run(`document.body.textContent.includes("Added in this visit")`)).toBe(true);
    const lowest = ids[0];
    expect(await tab.run(`(() => { ${PARTS} return links().at(-1) === linkOf(${JSON.stringify(lowest)}); })()`)).toBe(true);
    await focusAt(tab, lowest, clearance + 2);
    const result = await grow(tab, failing, lowest, lowest);
    expect(result.grew, JSON.stringify(result)).toBeGreaterThan(4);
    expect(result.clearBefore - result.grew).toBeLessThan(clearance - 1);
    expect(result, JSON.stringify(result)).toMatchObject({ same: true });
    expect(result.moved, `the page moved down: ${JSON.stringify(result)}`).toBeGreaterThan(0);
    expect(result.top, "the row is whole on screen").toBeGreaterThanOrEqual(0);
    expect(result.clear, `the row ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
  }, 60_000);
});
