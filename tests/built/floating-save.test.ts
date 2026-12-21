import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";

// The floating Save button never covers the control that has keyboard focus
// (USE-184; docs/DESIGN.md, "Save button"), in Chrome with the built app's
// styles, on a 320px phone at 100% and 200% text, in light and dark:
// - a row that is wholly on screen but under the button, reached with Tab, is
//   scrolled clear of it: its focus ring, drawn just inside the row, ends at
//   least 12px above the button at 100% text and 28px at 200%. Without the
//   room the page keeps, Chrome leaves it under the button;
// - scrolled to the end, the last row sits above the button, with at least
//   6rem below it;
// - the room is the button's 3.5rem, its 1rem from the bottom and 1rem to
//   spare, and there is none from 768px, where the button is hidden, nor once
//   another page is shown.
// 200% text is the root at 200%, as the design's renders were made. Needs
// `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const APP = inject("builtApp");
const NOTES = 14;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
// The root's text size, the room kept, and how far above the button a focused row's ring ends at least.
const SIZES = [
  [100, "88px", 12],
  [200, "176px", 28],
] as const;

let chrome: Chrome;
let user: SessionUser;

beforeAll(async () => {
  const owner = await createUserWithData("floating-save");
  // Enough rows to run well past the bottom of the screen.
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

/** A tab the size of a phone `width` wide, or of a computer from 768px, in `theme`, signed in. */
async function tabAt(theme: Theme, width = 320): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: width < 768 });
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await tab.setCookies(APP, user.jar);
  return tab;
}

/** Home with every row drawn, its root text at `percent`. */
async function home(tab: ChromeTab, percent: number) {
  await tab.open(`${APP}/`, { until: `document.querySelectorAll("main li a").length >= ${NOTES}` });
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
}

/** Tab, as a keyboard presses it, then two frames for the page to settle. */
async function pressTab(tab: ChromeTab) {
  await tab.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await tab.run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
}

// The page's parts this test reads, as functions in the page.
const PARTS = `
  const button = () => [...document.querySelectorAll("main > button")].find((b) => b.textContent.trim() === "Save" && b.checkVisibility());
  const links = () => [...document.querySelectorAll("main li a")].filter((a) => a.checkVisibility());
  const rowOf = (link) => link.closest("li").getBoundingClientRect();
  const scrollTo = (top) => window.scrollTo({ top, behavior: "instant" });
`;

type Clearance = { focused: boolean; scrolled: boolean; clear: number };

/**
 * The second row the button covers at the top of the page, with the page
 * scrolled so that the row ends 8px under the button's top edge: wholly on
 * screen, yet covered. Focus goes, without scrolling, to the row above it,
 * and Tab moves it on to that row, as a keyboard does. Then whether the page
 * moved, and how far the row's bottom is above the button's top.
 */
async function tabOntoCoveredRow(tab: ChromeTab): Promise<Clearance> {
  const target = (await tab.run(`(() => { ${PARTS}
    scrollTo(0);
    const top = button().getBoundingClientRect().top;
    const at = links().findIndex((a) => rowOf(a).bottom > top) + 1;
    scrollTo(scrollY + rowOf(links()[at]).bottom - (top + 8));
    links()[at - 1].focus({ preventScroll: true });
    window.before = scrollY;
    return at;
  })()`)) as number;
  await pressTab(tab);
  return (await tab.run(`(() => { ${PARTS}
    const link = links()[${target}];
    return { focused: document.activeElement === link, scrolled: scrollY !== window.before, clear: Math.round(button().getBoundingClientRect().top - rowOf(link).bottom) };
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

        it("scrolls a row that takes focus by Tab clear of the button", async () => {
          const result = await tabOntoCoveredRow(tab);
          expect(result.focused).toBe(true);
          expect(result.scrolled).toBe(true);
          expect(result.clear, `the row ends ${result.clear}px above the button's top`).toBeGreaterThanOrEqual(clearance);
        });

        it("leaves that row under the button without the room, so the room is what moves it", async () => {
          await tab.run(`(document.documentElement.removeAttribute("data-floating-save"), true)`);
          try {
            const result = await tabOntoCoveredRow(tab);
            expect(result).toMatchObject({ focused: true, scrolled: false });
            expect(result.clear).toBeLessThan(0);
          } finally {
            await tab.run(`(document.documentElement.setAttribute("data-floating-save", ""), true)`);
          }
        });

        it("shows the last row above the button once the page is scrolled to its end, with 6rem below it", async () => {
          const result = (await tab.run(`(() => { ${PARTS}
            scrollTo(document.documentElement.scrollHeight);
            const last = rowOf(links().at(-1));
            return { scrolled: scrollY > 0, clear: button().getBoundingClientRect().top - last.bottom, below: innerHeight - last.bottom };
          })()`)) as { scrolled: boolean; clear: number; below: number };
          expect(result.scrolled).toBe(true);
          expect(result.clear).toBeGreaterThan(0);
          expect(result.below).toBeGreaterThanOrEqual((6 * 16 * percent) / 100);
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
