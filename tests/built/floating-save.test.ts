import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PAGE_SIZE } from "@/lib/items/list";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { savedJustNow } from "./saved-just-now";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The floating Save button never covers the control that has keyboard focus
// (USE-184; docs/DESIGN.md, "Save button"), in Chrome with the built app's
// styles, on a 320px phone at 100% and 200% text, in light and dark:
// - a row that is wholly on screen but under the button, with its title clear
//   of it, is scrolled clear of it when focus comes to it by Tab or by a
//   script that doesn't ask for no scrolling: its focus ring, drawn just
//   inside the row, ends at least 12px above the button at 100% text and 28px
//   at 200%. Without the room the page keeps, Chrome leaves it under the
//   button, and so it does for a script that asks for no scrolling. The same
//   for a row much taller than its title;
// - "Show more", reached with Tab while it is under the button, is scrolled
//   clear of it by the room alone, as it has no scroll margin of its own. Its
//   ring is drawn 4px outside it, so it may end up to 1px short of 12px and
//   28px, as Chrome stops scrolling on a whole pixel;
// - scrolled to the end, the last row sits above the button, with at least
//   6rem below it;
// - the room is the button's 3.5rem, its 1rem from the bottom and 1rem to
//   spare, and there is none from 768px, where the button is hidden, nor once
//   another page is shown.
// 200% text is the root at 200%, as the design's renders were made. Needs
// `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const NOTES = 14;
// Rows much taller than their titles (the design review of USE-184): each
// title is cut at the end of its second line, over a failed item's line 2
// (USE-207). A cut title is where scroll margins measured from a link inside a
// cut paragraph went wrong.
const TALL_NOTES = 8;
const TALL_NOTE = "with words enough that its title is cut at the end of its second line, on a phone at either text size";
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
// The root's text size, the room kept, and how far above the button a focused row's ring ends at least.
const SIZES = [
  [100, "88px", 12],
  [200, "176px", 28],
] as const;

let app: BuiltApp;
let chrome: Chrome;
let user: SessionUser;
let tallUser: SessionUser;
let moreUser: SessionUser;

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the notes
  // sealed here open there and are drawn as saved items, titles and all, not
  // as rows that can't be read.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  const owner = await createUserWithData("floating-save");
  // Enough rows to run well past the bottom of the screen.
  for (let n = 1; n <= NOTES; n++) {
    const { error } = await admin.from("items").insert(await sealedItem({ user_id: owner.id, kind: "note", user_note: `Made-up note ${n}`, skip_ai: true }));
    if (error) throw new Error(`note ${n}: ${error.message}`);
  }
  await parkQueuedJobs(owner);
  user = await signIn(owner, { secure: true });

  const tallOwner = await createUserWithData("floating-save-tall");
  for (let n = 1; n <= TALL_NOTES; n++) {
    const { error } = await admin.from("items").insert(await sealedItem({ user_id: tallOwner.id, kind: "note", user_note: `Made-up note ${n}, ${TALL_NOTE}`, skip_ai: false }));
    if (error) throw new Error(`tall note ${n}: ${error.message}`);
  }
  await parkQueuedJobs(tallOwner);
  // Saved as waiting, as every item is; then failed, as a worker would leave them.
  const failed = await admin.from("items").update({ status: "failed" }).eq("user_id", tallOwner.id);
  if (failed.error) throw new Error(`tall notes failed: ${failed.error.message}`);
  tallUser = await signIn(tallOwner, { secure: true });

  // One more item than home's first page, so that the page ends with "Show more".
  const moreOwner = await createUserWithData("floating-save-more");
  for (let n = 1; n <= PAGE_SIZE + 1; n++) {
    const { error } = await admin.from("items").insert(await sealedItem({ user_id: moreOwner.id, kind: "note", user_note: `Made-up note ${n}`, skip_ai: true }));
    if (error) throw new Error(`note ${n} of a page and one: ${error.message}`);
  }
  await parkQueuedJobs(moreOwner);
  moreUser = await signIn(moreOwner, { secure: true });
  chrome = await launchChrome();
}, 120_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  if (user) await deleteUser(user);
  if (tallUser) await deleteUser(tallUser);
  if (moreUser) await deleteUser(moreUser);
});

/** A tab the size of a phone `width` wide, or of a computer from 768px, in `theme`, signed in as `who`. */
async function tabAt(theme: Theme, width = 320, who = user): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: width < 768 });
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await tab.setCookies(app.base, who.jar);
  // As if saved just now, so that no row's time words, and so its height, change while the cases read this tab (USE-352).
  await savedJustNow(who);
  return tab;
}

/** Two frames, for the page to settle. */
async function settle(tab: ChromeTab) {
  await tab.run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
}

/** Home with all `rows` drawn, its root text at `percent`. */
async function home(tab: ChromeTab, percent: number, rows = NOTES) {
  await tab.open(`${app.base}/`, { until: `document.querySelectorAll("main li a").length >= ${rows}` });
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
  // Drawn at that size, as a page is long before a person moves focus.
  await settle(tab);
}

/** Tab, as a keyboard presses it, then two frames for the page to settle. */
async function pressTab(tab: ChromeTab) {
  await tab.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await settle(tab);
}

// The page's parts this test reads, as functions in the page.
const PARTS = `
  const button = () => [...document.querySelectorAll("main > button")].find((b) => b.textContent.trim() === "Save" && b.checkVisibility());
  const links = () => [...document.querySelectorAll("main li a")].filter((a) => a.checkVisibility());
  const rowOf = (link) => link.closest("li").getBoundingClientRect();
  // Each row's Delete comes after its link (USE-214): the control Tab leaves for the next row.
  const deleteOf = (link) => link.closest("li").querySelector("[data-row-delete]");
  const showMore = () => [...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === "Show more");
  const scrollTo = (top) => window.scrollTo({ top, behavior: "instant" });
`;

type Clearance = { focused: boolean; scrolled: boolean; clear: number; height: number; below: number; titleClear: number; cut: boolean; title: string };

// How focus comes to a row: Tab, as a keyboard presses it, or a script's
// focus(), as one that moves focus to a row it has just shown, with or
// without asking for no scrolling.
const BY_TAB = "by Tab";
const BY_SCRIPT = "by a script";
const BY_SCRIPT_UNSCROLLED = "by a script that asks for no scrolling";
type How = typeof BY_TAB | typeof BY_SCRIPT | typeof BY_SCRIPT_UNSCROLLED;

/**
 * The second row the button covers at the top of the page, with the page
 * scrolled so that the row ends 8px under the button's top edge: wholly on
 * screen, yet covered. Focus goes, without scrolling, to the row above it
 * (its Delete, the last control in it), then comes to that row `how` it is
 * asked to. Then whether the page moved,
 * how far the row's bottom is above the button's top, and how far the row's
 * title was above the room kept for the button before focus came: when it is,
 * the browser would leave the page as it is for the title alone.
 */
async function focusCoveredRow(tab: ChromeTab, how: How): Promise<Clearance> {
  const target = (await tab.run(`(() => { ${PARTS}
    scrollTo(0);
    const top = button().getBoundingClientRect().top;
    const at = links().findIndex((a) => rowOf(a).bottom > top) + 1;
    scrollTo(scrollY + rowOf(links()[at]).bottom - (top + 8));
    deleteOf(links()[at - 1]).focus({ preventScroll: true });
    window.before = scrollY;
    const room = parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
    window.titleClear = Math.round(innerHeight - room - links()[at].closest("p").getBoundingClientRect().bottom);
    return at;
  })()`)) as number;
  if (how === BY_TAB) await pressTab(tab);
  else {
    await tab.run(`(() => { ${PARTS} links()[${target}].focus(${how === BY_SCRIPT ? "" : "{ preventScroll: true }"}); return true; })()`);
    await settle(tab);
  }
  return (await tab.run(`(() => { ${PARTS}
    const link = links()[${target}];
    const row = rowOf(link);
    // How tall the row is, and how far below its title it ends: what the title's box alone leaves out.
    const title = link.closest("p").getBoundingClientRect();
    return { focused: document.activeElement === link, scrolled: scrollY !== window.before, clear: Math.round(button().getBoundingClientRect().top - row.bottom), height: Math.round(row.height), below: Math.round(row.bottom - title.bottom), titleClear: window.titleClear, cut: link.scrollHeight > link.clientHeight + 1, title: link.textContent.trim() };
  })()`)) as Clearance;
}

describe("on a 320px phone", () => {
  for (const theme of THEMES) {
    for (const [percent, room, clearance] of SIZES) {
      describe(`in ${theme}, at ${percent} per cent text`, () => {
        let tab: ChromeTab;
        beforeAll(async () => {
          tab = await tabAt(theme);
          await home(tab, percent);
        }, 60_000);

        it("keeps room for the button at the bottom: its height, its margin and 1rem to spare", async () => {
          const style = await tab.run(`(() => {
            const root = getComputedStyle(document.documentElement);
            return { dark: matchMedia("(prefers-color-scheme: dark)").matches, rootFont: root.fontSize, room: root.scrollPaddingBottom, marked: document.documentElement.hasAttribute("data-floating-save") };
          })()`);
          expect(style).toEqual({ dark: theme === "dark", rootFont: `${(16 * percent) / 100}px`, room, marked: true });
        });

        for (const how of [BY_TAB, BY_SCRIPT] as const) {
          it(`scrolls a row clear of the button when focus comes to it ${how}`, async () => {
            const result = await focusCoveredRow(tab, how);
            expect(result.titleClear, `the title ended ${result.titleClear}px above the room`).toBeGreaterThan(0);
            expect(result.focused).toBe(true);
            expect(result.scrolled).toBe(true);
            expect(result.clear, `the row ends ${result.clear}px above the button's top`).toBeGreaterThanOrEqual(clearance);
          });
        }

        it(`leaves that row under the button when focus comes to it ${BY_SCRIPT_UNSCROLLED}`, async () => {
          const result = await focusCoveredRow(tab, BY_SCRIPT_UNSCROLLED);
          expect(result).toMatchObject({ focused: true, scrolled: false });
          expect(result.clear).toBeLessThan(0);
        });

        for (const how of [BY_TAB, BY_SCRIPT] as const) {
          it(`leaves that row under the button without the room, when focus comes to it ${how}, so the room is what moves it`, async () => {
            await tab.run(`(document.documentElement.removeAttribute("data-floating-save"), true)`);
            try {
              const result = await focusCoveredRow(tab, how);
              expect(result).toMatchObject({ focused: true, scrolled: false });
              expect(result.clear).toBeLessThan(0);
            } finally {
              await tab.run(`(document.documentElement.setAttribute("data-floating-save", ""), true)`);
            }
          });
        }

        it("shows the last row above the button once the page is scrolled to its end, with 6rem below it", async () => {
          const result = (await tab.run(`(() => { ${PARTS}
            scrollTo(document.documentElement.scrollHeight);
            const last = rowOf(links().at(-1));
            return { scrolled: scrollY > 0, clear: button().getBoundingClientRect().top - last.bottom, below: innerHeight - last.bottom };
          })()`)) as { scrolled: boolean; clear: number; below: number };
          expect(result.scrolled).toBe(true);
          expect(result.clear).toBeGreaterThan(0);
          // The layout has its 6rem. Chrome stops scrolling on a whole pixel, so the last row can sit up to 1px lower.
          expect(result.below).toBeGreaterThanOrEqual((6 * 16 * percent) / 100 - 1);
        });
      });
    }
  }
});

describe("on a 320px phone, with rows much taller than their titles", () => {
  for (const theme of THEMES) {
    for (const [percent, , clearance] of SIZES) {
      describe(`in ${theme}, at ${percent} per cent text`, () => {
        let tab: ChromeTab;
        beforeAll(async () => {
          tab = await tabAt(theme, 320, tallUser);
          await home(tab, percent, TALL_NOTES);
        }, 60_000);

        for (const how of [BY_TAB, BY_SCRIPT] as const) {
          it(`scrolls a tall row clear of the button when focus comes to it ${how}`, async () => {
            const result = await focusCoveredRow(tab, how);
            // Its title is cut at the end of its second line: the link's own lines run on past its box.
            expect(result.cut, `the title is cut, in "${result.title}", ${result.height}px tall, ending ${result.below}px below its title`).toBe(true);
            expect(result.titleClear, `the title ended ${result.titleClear}px above the room`).toBeGreaterThan(0);
            expect(result.focused).toBe(true);
            expect(result.scrolled).toBe(true);
            expect(result.clear, `the row, ${result.height}px tall, ends ${result.clear}px above the button's top`).toBeGreaterThanOrEqual(clearance);
          });
        }
      });
    }
  }
});

/**
 * "Show more" placed wholly on screen but 8px under the button's top edge.
 * Focus goes, without scrolling, to the last row's Delete, the last control
 * in it, and Tab moves it on to "Show more", as a keyboard does. Then whether the page moved, and how far
 * the ring around "Show more", drawn outside it, ends above the button.
 */
async function tabOntoCoveredShowMore(tab: ChromeTab): Promise<{ focused: boolean; scrolled: boolean; clear: number }> {
  await tab.run(`(() => { ${PARTS}
    scrollTo(0);
    scrollTo(scrollY + showMore().getBoundingClientRect().bottom - (button().getBoundingClientRect().top + 8));
    deleteOf(links().at(-1)).focus({ preventScroll: true });
    window.before = scrollY;
    return true;
  })()`);
  await pressTab(tab);
  return (await tab.run(`(() => { ${PARTS}
    const more = showMore();
    const style = getComputedStyle(more);
    const ring = more.getBoundingClientRect().bottom + parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    return { focused: document.activeElement === more, scrolled: scrollY !== window.before, clear: Number((button().getBoundingClientRect().top - ring).toFixed(1)) };
  })()`)) as { focused: boolean; scrolled: boolean; clear: number };
}

describe("on a 320px phone, at the end of a page with more to show", () => {
  for (const theme of THEMES) {
    for (const [percent, , clearance] of SIZES) {
      describe(`in ${theme}, at ${percent} per cent text`, () => {
        let tab: ChromeTab;
        beforeAll(async () => {
          tab = await tabAt(theme, 320, moreUser);
          await home(tab, percent, PAGE_SIZE);
        }, 60_000);

        it('scrolls "Show more" clear of the button when Tab reaches it', async () => {
          const result = await tabOntoCoveredShowMore(tab);
          expect(result.focused).toBe(true);
          expect(result.scrolled).toBe(true);
          // Within 1px: Chrome stops scrolling on a whole pixel (des207 measured 11.7px at 100% text and 27.5px at 200%).
          expect(result.clear, `its ring ends ${result.clear}px above the button's top`).toBeGreaterThanOrEqual(clearance - 1);
        });

        it('leaves "Show more" under the button without the room, so the room is what moves it', async () => {
          await tab.run(`(document.documentElement.removeAttribute("data-floating-save"), true)`);
          try {
            const result = await tabOntoCoveredShowMore(tab);
            expect(result).toMatchObject({ focused: true, scrolled: false });
            expect(result.clear).toBeLessThan(0);
          } finally {
            await tab.run(`(document.documentElement.setAttribute("data-floating-save", ""), true)`);
          }
        });
      });
    }
  }
});

describe("where the button is not shown", () => {
  const ROOM = `(() => ({
    room: getComputedStyle(document.documentElement).scrollPaddingBottom,
    marked: document.documentElement.hasAttribute("data-floating-save"),
    shown: [...document.querySelectorAll("main > button")].some((b) => b.textContent.trim() === "Save" && b.checkVisibility()),
  }))()`;

  it("keeps no room from 768px, where the button is hidden", async () => {
    const tab = await tabAt("light", 1024);
    await home(tab, 100);
    // The mark stays: the button is drawn, and hidden at the same width.
    expect(await tab.run(ROOM)).toEqual({ room: "auto", marked: true, shown: false });
  });

  it("keeps no room once another page is shown, while the router keeps home hidden", async () => {
    const tab = await tabAt("light");
    await home(tab, 100);
    await tab.run(`(document.querySelector('header a[href="/settings"]').click(), true)`);
    await tab.waitFor(`location.pathname === "/settings" && [...document.querySelectorAll("h1")].some((h) => h.textContent.trim() === "Settings" && h.checkVisibility())`, "the settings page");
    expect(await tab.run(ROOM)).toEqual({ room: "auto", marked: false, shown: false });
  });
});
