import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";
import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A row's Delete on home, as Chrome names it from the server's markup and
// draws it from the built app's own CSS (USE-214). The page tests read the
// classes, and markup drawn in the browser; this reads what Chrome makes of
// them. Each once read right there while Chrome did something else:
// - the name a screen reader is told, for a row the server drew;
// - with a mouse or trackpad, as headless Chrome is, the 2px accent ring 2px
//   outside a Delete that Tab reaches (docs/DESIGN.md, "The Delete with a
//   mouse or trackpad"), and its icon in `danger` while it is pressed;
// - on a touch screen, a swiped row's slide, and none with "reduce motion",
//   and an open Delete's own darker red while it is pressed, at once;
// - the Delete's edge stays under the finger while it moves, and when the
//   finger lifts goes from there to where it settles, over 180ms with the
//   arriving curve, or at once with "reduce motion", whatever has focus
//   (USE-318, look A's moment 13);
// - the first tap after a quick sideways move works, on the Delete, on the
//   row closed again and on a row whose Delete never showed: on Linux and
//   Android, Chrome spends it on stopping the touch's glide unless the row
//   has cancelled the touch's moves (USE-318). A Mac's Chrome never does, so
//   there these cases pass either way;
// - a finger that goes up from a row still scrolls the page;
// - pressed, nothing in a Delete changes size or place: it is the row's own
//   end, and doesn't shrink as a button does (look A's moments 2 and 3).
//
// The server is this file's own, with the run's made-up main key, so the
// account's items open. Needs `pnpm build`, the local stack, and Google
// Chrome or Chromium (README, "Checks").

const local = inject("supabase");

const SHOWS_TITLE = `document.body.innerText.includes(${JSON.stringify("row-delete title")})`;
const ON_DELETE = `document.activeElement?.matches("[data-row-delete]") === true`;
const MOUSE = `matchMedia("(hover: hover) and (pointer: fine)").matches`;

/**
 * Watches the first row from now on: whether it opens, whether its Delete
 * takes the classes it settles with, and each transition that runs on it.
 * Returns a point on the row to swipe from, clear of the screen's edges.
 */
const WATCH_FIRST_ROW = `(() => {
  const row = document.querySelector("[data-swipe-row]");
  const panel = row.querySelector("[data-row-delete] > span");
  const watched = { open: false, settling: false, settled: false, slides: [] };
  window.__row = watched;
  new MutationObserver(() => {
    if (row.hasAttribute("data-row-open")) watched.open = true;
    if (panel.className.includes("transition-[translate]")) watched.settling = true;
    else if (watched.settling) watched.settled = true;
  }).observe(row, { attributes: true, subtree: true, attributeFilter: ["class", "data-row-open"] });
  panel.addEventListener("transitionrun", (event) => watched.slides.push(event.propertyName));
  const box = row.getBoundingClientRect();
  return { x: Math.round(box.left + box.width * 0.6), y: Math.round(box.top + box.height / 2) };
})()`;

/** The first row's Delete as it is drawn: its icon's colour, its red's, whether that red fades, and every box in it. */
const READ_DELETE = `(() => {
  const button = document.querySelector("[data-swipe-row] [data-row-delete]");
  const panel = button.firstElementChild;
  // The theme's danger, as Chrome computes a colour.
  const swatch = document.createElement("span");
  swatch.style.color = "var(--danger)";
  document.body.append(swatch);
  const danger = getComputedStyle(swatch).color;
  swatch.remove();
  const style = getComputedStyle(panel);
  const durations = style.transitionDuration.split(", ");
  const fades = style.transitionProperty.split(", ").some((name, i) => ["all", "background", "background-color"].includes(name) && parseFloat(durations[i % durations.length]) > 0);
  const boxes = [button, ...button.querySelectorAll("*")].map((box) => {
    const r = box.getBoundingClientRect();
    return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 100) / 100);
  });
  return { danger, icon: getComputedStyle(button.querySelector("svg")).color, fill: style.backgroundColor, fades, boxes };
})()`;

type DeleteDrawn = { danger: string; icon: string; fill: string; fades: boolean; boxes: number[][] };

/** The first row's Delete as it is, then held pressed by DevTools' forced :active, as a finger, a click or a key holds it. */
async function pressDelete(on: ChromeTab): Promise<{ rest: DeleteDrawn; held: DeleteDrawn }> {
  await on.send("DOM.enable");
  await on.send("CSS.enable");
  const { root } = await on.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 });
  const { nodeId } = await on.send<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-swipe-row] [data-row-delete]" });
  const rest = (await on.run(READ_DELETE)) as DeleteDrawn;
  await on.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["active"] });
  // Well past a button's 100ms press.
  await on.run(`new Promise((done) => setTimeout(() => done(true), 300))`);
  const held = (await on.run(READ_DELETE)) as DeleteDrawn;
  await on.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
  return { rest, held };
}

/** The first row's Delete from now on: how far its red reaches over the row, and each slide that moves it, measured at its two ends. */
const MEASURE_SLIDES = `(() => {
  const row = document.querySelector("[data-swipe-row]");
  const panel = row.querySelector("[data-row-delete] > span");
  const reach = () => Math.round((row.getBoundingClientRect().right - panel.getBoundingClientRect().left) * 100) / 100;
  const slides = [];
  panel.addEventListener("transitionrun", () => {
    for (const slide of panel.getAnimations()) {
      const { duration, delay, easing } = slide.effect.getTiming();
      const at = (ms) => { slide.currentTime = ms; return reach(); };
      slide.pause();
      const [from, to] = [at(0), at(duration)];
      if (from !== to) slides.push({ moves: slide.transitionProperty, duration, delay, easing, from, to });
      slide.currentTime = 0;
      slide.play();
    }
  });
  window.__settle = { row, panel, reach, slides };
  const box = row.getBoundingClientRect();
  return { x: Math.round(box.left + box.width * 0.6), y: Math.round(box.top + box.height / 2), full: Math.round(row.querySelector("[data-row-delete]").getBoundingClientRect().width * 100) / 100 };
})()`;

/** The slides since the last read, how far the Delete reaches now, and whether the row is open and anything asks to delete. */
const SETTLED = `(() => {
  const { row, reach, slides } = window.__settle;
  return { slides: slides.splice(0), reach: reach(), open: row.hasAttribute("data-row-open"), asks: document.querySelector("dialog[open]") !== null };
})()`;

type Settled = { slides: { moves: string; duration: number; delay: number; easing: string; from: number; to: number }[]; reach: number; open: boolean; asks: boolean };

/**
 * Writes down what happens on the page from now on, for a test that fails to
 * say: each pointer, touch, mouse, click, scroll and visibility event with
 * what it hit, and each change of the first row and of a dialog, all with the
 * time since the page started. It names elements by what they are part of,
 * never by their words.
 */
const RECORD = `(() => {
  const log = [];
  const put = (what) => log.push(Math.round(performance.now()) + "ms " + what);
  const row = document.querySelector("[data-swipe-row]");
  const button = row.querySelector("[data-row-delete]");
  const part = (target) => {
    if (!(target instanceof Element)) return target === document ? "the document" : target === window ? "the window" : "nothing";
    const home = target.closest("dialog") ? "a dialog" : target.closest("[data-row-delete]") ? "a Delete" : target.closest("[data-swipe-row]") ? "a row" : "neither a row nor a dialog";
    return target.tagName.toLowerCase() + " in " + home + (row.contains(target) ? " (the first row)" : "");
  };
  for (const type of ["pointerdown", "pointerup", "pointercancel", "touchstart", "touchend", "touchcancel", "mousedown", "mouseup", "click", "contextmenu"])
    window.addEventListener(type, (event) => {
      put(type + " on " + part(event.target) + (event.clientX === undefined ? "" : " at " + Math.round(event.clientX) + "," + Math.round(event.clientY)));
      if (type === "click") setTimeout(() => put("that click was " + (event.defaultPrevented ? "stopped" : "let through")), 0);
    }, true);
  window.addEventListener("scroll", (event) => put("scroll of " + part(event.target) + ", the page at " + Math.round(scrollY)), true);
  document.addEventListener("visibilitychange", () => put("the page is " + document.visibilityState));
  document.addEventListener("focusin", (event) => put("focus on " + part(event.target)));
  let was = "";
  const look = () => {
    const now = "open " + row.hasAttribute("data-row-open") + ", its Delete takes taps " + (getComputedStyle(button).pointerEvents !== "none") + ", the same element " + (document.querySelector("[data-swipe-row]") === row) + ", dialogs open " + document.querySelectorAll("dialog[open]").length;
    if (now !== was) put("the first row: " + (was = now));
  };
  look();
  new MutationObserver(look).observe(document.body, { attributes: true, childList: true, subtree: true, attributeFilter: ["class", "open", "data-row-open"] });
  window.__record = { log, put, part };
  return true;
})()`;

/** What `RECORD` wrote down, and how the page is now: its path without ids, its dialogs and its focus. */
const RECORDED = `(() => {
  const path = location.pathname.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<id>");
  const record = window.__record;
  if (!record) return "Another document is shown, at " + path + ".";
  return [...record.log, "Now: at " + path + ", dialogs open " + document.querySelectorAll("dialog[open]").length + ", focus on " + record.part(document.activeElement)].join("\\n  ");
})()`;

/** Runs `steps`; when they fail, the error also says what `RECORD` wrote down. */
async function recorded(on: ChromeTab, steps: () => Promise<void>) {
  await on.run(RECORD);
  try {
    await steps();
  } catch (error) {
    const said = await on.run(RECORDED).catch(() => "The page didn't answer.");
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nWhat happened on the page:\n  ${String(said)}`, { cause: error });
  }
}

/** Moment 13's settle, from one reach to another. */
const slide = (from: number, to: number) => ({ moves: "translate", duration: 180, delay: 0, easing: "cubic-bezier(0.2, 0, 0, 1)", from, to });

let app: BuiltApp;
let user: SessionUser;
let chrome: Chrome;
let tab: ChromeTab;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  user = await signIn(await createUserWithData("row-delete"), { secure: true });
  await parkQueuedJobs(user);
  // A computer with a mouse, where hover applies, on CI's computer too (USE-309). The phone tabs emulate touch over it.
  chrome = await launchChrome({ mouse: true });
  tab = await chrome.newTab();
  await tab.setCookies(app.base, user.jar);
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  await deleteUser(user);
});

describe("a row's Delete in Chrome, with a mouse or trackpad", () => {
  it("is named Delete, a space and the row's title, for a row the server drew", async () => {
    await tab.open(`${app.base}/`, { until: SHOWS_TITLE });
    // The link's row: the account's picture is drawn first.
    const button = `[...document.querySelectorAll("[data-row-delete]")].find((button) => button.querySelector("bdi")?.textContent === "row-delete title")`;
    expect(await tab.accessibleName(button)).toBe("Delete row-delete title");
  });

  it("shows the accent ring, 2px wide and 2px outside it, once Tab reaches it", async () => {
    await tab.open(`${app.base}/`, { until: SHOWS_TITLE });
    expect(await tab.run(MOUSE), "headless Chrome is a mouse device").toBe(true);
    for (let presses = 0; presses < 40 && (await tab.run(ON_DELETE)) !== true; presses++) await tab.pressTab();
    expect(await tab.run(ON_DELETE), "Tab reached a row's Delete").toBe(true);

    const drawn = await tab.run(`(() => {
      const button = document.activeElement;
      const style = getComputedStyle(button);
      // The theme's accent, as Chrome computes a colour.
      const probe = document.createElement("span");
      probe.style.color = "var(--accent)";
      document.body.append(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      return {
        keyboardFocus: button.matches(":focus-visible"),
        shown: style.opacity,
        ring: { style: style.outlineStyle, width: style.outlineWidth, offset: style.outlineOffset, accent: style.outlineColor === accent },
      };
    })()`);
    expect(drawn).toEqual({ keyboardFocus: true, shown: "1", ring: { style: "solid", width: "2px", offset: "2px", accent: true } });
  });

  it("turns its icon danger while it is pressed, and doesn't shrink", async () => {
    await tab.open(`${app.base}/`, { until: SHOWS_TITLE });
    expect(await tab.run(MOUSE), "headless Chrome is a mouse device").toBe(true);
    // Pressed alone, as a key press is, without the pointer on it, which turns it danger too.
    const { rest, held } = await pressDelete(tab);
    expect(rest.icon, "the icon at rest").not.toBe(rest.danger);
    expect(held.icon, "the icon while pressed").toBe(held.danger);
    expect(held.boxes, "every box in it, while pressed").toEqual(rest.boxes);
  });
});

describe("a row swiped open in Chrome, on a touch screen", () => {
  it.each([
    ["slides into place", false, ["translate"]],
    ["settles at once with reduce motion", true, []],
  ])("%s", async (_, reducedMotion, slides) => {
    const phone = await chrome.newTab();
    await phone.setCookies(app.base, user.jar);
    await phone.emulate({ touch: true, reducedMotion });
    await phone.open(`${app.base}/`, { until: SHOWS_TITLE });
    expect(await phone.run(MOUSE), "a touch screen is the only pointer").toBe(false);
    expect(await phone.run(`matchMedia("(prefers-reduced-motion: reduce)").matches`)).toBe(reducedMotion);

    const from = (await phone.run(WATCH_FIRST_ROW)) as { x: number; y: number };
    // Toward the row's start, past half of the Delete's 88px and short of all
    // of it, so it moves on as it settles.
    await phone.touch([0, 12, 30, 50].map((by) => ({ x: from.x - by, y: from.y })));
    await phone.waitFor("window.__row.open && window.__row.settled", "the swiped row to open and settle");
    expect(await phone.run("window.__row.slides")).toEqual(slides);
  });

  // With something focused, home measures the page as it changes: the slide
  // must still start at the finger.
  it.each([
    ["over 180ms with the arriving curve", false, null],
    ["over 180ms with the arriving curve, with focus on its link", false, `document.querySelector("[data-swipe-row] a[href^='/items/']")`],
    ["over 180ms with the arriving curve, with focus in the search box", false, `document.getElementById("search-box")`],
    ["at once with reduce motion", true, null],
  ])("stays under the finger, then settles onto Delete or back closed %s", async (_, reducedMotion, focused) => {
    const phone = await chrome.newTab();
    await phone.setCookies(app.base, user.jar);
    await phone.emulate({ touch: true, reducedMotion });
    await phone.open(`${app.base}/`, { until: SHOWS_TITLE });
    expect(await phone.run(MOUSE), "a touch screen is the only pointer").toBe(false);
    if (focused) expect(await phone.run(`(${focused}.focus({ preventScroll: true }), document.activeElement === ${focused})`), "focus is there").toBe(true);
    const { x, y, full } = (await phone.run(MEASURE_SLIDES)) as { x: number; y: number; full: number };
    expect(full, "wider than every reach below that is not the whole Delete").toBeGreaterThan(80);

    /**
     * One touch, `by` px toward the row's start at each step (less than 0,
     * toward its end), checking the Delete's reach under the finger at each.
     * It lies still before it lifts, so that it is never a flick, and returns
     * once the Delete rests at `to`.
     */
    const swipe = async (steps: { by: number; reach: number }[], to: number): Promise<Settled> => {
      await phone.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (const { by, reach } of steps) {
        await phone.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - by, y }] });
        await phone.waitFor(`Math.abs(window.__settle.reach() - ${reach}) < 0.5`, `the Delete to reach ${reach}px with the finger ${by}px along`);
      }
      await new Promise((done) => setTimeout(done, 200));
      expect(await phone.run("window.__settle.slides.length"), "slides while the finger is down").toBe(0);
      await phone.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await phone.waitFor(`Math.abs(window.__settle.reach() - ${to}) < 0.5 && window.__settle.panel.getAnimations().length === 0`, `the Delete to settle at ${to}px`);
      return (await phone.run(SETTLED)) as Settled;
    };
    const slides = (from: number, to: number) => (reducedMotion ? [] : [slide(from, to)]);

    // Less than half of it showing: back closed.
    expect(await swipe([{ by: 20, reach: 20 }, { by: 38, reach: 38 }, { by: 30, reach: 30 }], 0)).toEqual({ slides: slides(30, 0), reach: 0, open: false, asks: false });
    // More than half: onto Delete, which asks nothing by itself.
    expect(await swipe([{ by: 30, reach: 30 }, { by: 70, reach: 70 }, { by: 60, reach: 60 }], full)).toEqual({ slides: slides(60, full), reach: full, open: true, asks: false });
    // The open row, swiped back toward its end.
    expect(await swipe([{ by: -20, reach: full - 20 }, { by: -60, reach: full - 60 }], 0)).toEqual({ slides: slides(full - 60, 0), reach: 0, open: false, asks: false });
    // Past the Delete's whole width it stops there, and has nowhere to settle to.
    expect(await swipe([{ by: 60, reach: 60 }, { by: 120, reach: full }], full)).toEqual({ slides: [], reach: full, open: true, asks: false });
    if (focused) expect(await phone.run(`document.activeElement === ${focused}`), "focus is still there").toBe(true);
  });

  it("asks before it deletes, from a tap on the Delete it settled onto, and gives that Delete the focus back", async () => {
    const phone = await chrome.newTab();
    await phone.setCookies(app.base, user.jar);
    await phone.emulate({ touch: true, reducedMotion: false });
    await phone.open(`${app.base}/`, { until: SHOWS_TITLE });
    await recorded(phone, async () => {
      const from = (await phone.run(WATCH_FIRST_ROW)) as { x: number; y: number };
      await phone.touch([0, 12, 30, 50].map((by) => ({ x: from.x - by, y: from.y })));
      await phone.waitFor("window.__row.open && window.__row.settled", "the swiped row to open and settle");
      const rows = await phone.run(`document.querySelectorAll("[data-swipe-row]").length`);

      const at = (await phone.run(`(() => {
        const row = document.querySelector("[data-swipe-row]");
        const box = row.querySelector("[data-row-delete]").getBoundingClientRect();
        const at = { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
        const under = document.elementFromPoint(at.x, at.y);
        window.__record.put("about to tap " + at.x + "," + at.y + ", on " + window.__record.part(under));
        return { ...at, open: row.hasAttribute("data-row-open"), onDelete: row.querySelector("[data-row-delete]").contains(under) };
      })()`)) as { x: number; y: number; open: boolean; onDelete: boolean };
      expect(at, "the row is still open, with its Delete under the finger").toMatchObject({ open: true, onDelete: true });
      await phone.touch([{ x: at.x, y: at.y }]);
      await phone.waitFor(`document.querySelector("dialog[open]") !== null && document.activeElement?.textContent.trim() === "Cancel"`, "the confirmation, on Cancel");
      await phone.run("(document.activeElement.click(), true)");
      await phone.waitFor(`document.querySelector("dialog[open]") === null && ${ON_DELETE}`, "the focus back on the row's Delete");
      expect(await phone.run(`document.querySelectorAll("[data-swipe-row]").length`), "every row is still there").toBe(rows);
    });
  });

  it("asks before it deletes at the first tap after a flick at a finger's pace", async () => {
    const phone = await chrome.newTab();
    await phone.setCookies(app.base, user.jar);
    await phone.emulate({ touch: true, reducedMotion: false });
    await phone.open(`${app.base}/`, { until: SHOWS_TITLE });
    await recorded(phone, async () => {
      const from = (await phone.run(WATCH_FIRST_ROW)) as { x: number; y: number };
      // About 160px in 105ms, and up without a rest. An Android emulator lost
      // every tap after a swipe at this pace before the row cancelled the
      // moves, but Chrome on Linux lost none after one much like it. So this
      // passing doesn't show that Android is fixed: only a check there does.
      await phone.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
      for (const by of [9, 45, 85, 125, 160]) {
        await new Promise((done) => setTimeout(done, 20));
        await phone.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x - by, y: from.y }] });
      }
      await phone.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await phone.waitFor("window.__row.open && window.__row.settled", "the swiped row to open and settle");
      const at = (await phone.run(`(() => {
        const box = document.querySelector("[data-swipe-row] [data-row-delete]").getBoundingClientRect();
        return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
      })()`)) as { x: number; y: number };
      await phone.touch([at]);
      await phone.waitFor(`document.querySelector("dialog[open]") !== null && document.activeElement?.textContent.trim() === "Cancel"`, "the confirmation, on Cancel");
    });
  });

  // The sideways moves that show no Delete start the same glide.
  it.each([
    ["toward its end", [[0, 0], [12, 0], [30, 0], [50, 0]]],
    ["too slanted to be a swipe", [[0, 0], [-12, 8], [-30, 20], [-45, 30]]],
  ])("opens its item at the first tap after a quick sideways move %s", async (_, steps) => {
    const phone = await chrome.newTab();
    await phone.setCookies(app.base, user.jar);
    await phone.emulate({ touch: true, reducedMotion: false });
    await phone.open(`${app.base}/`, { until: SHOWS_TITLE });
    await recorded(phone, async () => {
      const from = (await phone.run(WATCH_FIRST_ROW)) as { x: number; y: number };
      await phone.touch(steps.map(([across, down]) => ({ x: from.x + across, y: from.y + down })));
      expect(await phone.run("[window.__row.open || window.__row.settling, location.pathname]"), "no Delete, and still at home").toEqual([false, "/"]);
      await phone.touch([from]);
      await phone.waitFor(`location.pathname.startsWith("/items/")`, "the item's page");
    });
  });

  it("closes again, and the next tap on it opens its item at once", async () => {
    const phone = await chrome.newTab();
    await phone.setCookies(app.base, user.jar);
    await phone.emulate({ touch: true, reducedMotion: false });
    await phone.open(`${app.base}/`, { until: SHOWS_TITLE });
    await recorded(phone, async () => {
      const from = (await phone.run(WATCH_FIRST_ROW)) as { x: number; y: number };
      const settled = `window.__row.settled && !document.querySelector("[data-swipe-row] [data-row-delete] > span").className.includes("transition-[translate]")`;
      await phone.touch([0, 12, 30, 50].map((by) => ({ x: from.x - by, y: from.y })));
      await phone.waitFor(`window.__row.open && ${settled}`, "the swiped row to open and settle");
      await phone.run("(window.__row.settling = window.__row.settled = false, true)");
      await phone.touch([0, 12, 30, 50].map((by) => ({ x: from.x - 50 + by, y: from.y })));
      await phone.waitFor(`${settled} && !document.querySelector("[data-swipe-row]").hasAttribute("data-row-open")`, "the row swiped back to close and settle");
      await phone.touch([from]);
      await phone.waitFor(`location.pathname.startsWith("/items/")`, "the item's page");
    });
  });

  it("scrolls the page with a finger that goes up from it, and shows no Delete", async () => {
    const phone = await chrome.newTab();
    await phone.setCookies(app.base, user.jar);
    await phone.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 300, deviceScaleFactor: 1, mobile: true });
    await phone.emulate({ touch: true, reducedMotion: false });
    await phone.open(`${app.base}/`, { until: SHOWS_TITLE });
    const { x, y } = (await phone.run(WATCH_FIRST_ROW)) as { x: number; y: number };
    expect(await phone.run("[scrollY, document.scrollingElement.scrollHeight > innerHeight + 60]"), "at the top, with room to scroll").toEqual([0, true]);
    // Up and a little sideways, as a thumb goes.
    await phone.touch([0, 9, 20, 40, 60, 80].map((by) => ({ x: x - Math.round(by / 4), y: y - by })));
    await phone.waitFor("scrollY >= 40", "the page to scroll with the finger");
    expect(await phone.run("window.__row.open || window.__row.settling"), "the row moved").toBe(false);
  });

  it("turns its own darker red at once while the open Delete is pressed, and nothing in it changes size", async () => {
    const phone = await chrome.newTab();
    await phone.setCookies(app.base, user.jar);
    await phone.emulate({ touch: true, reducedMotion: false });
    await phone.open(`${app.base}/`, { until: SHOWS_TITLE });
    expect(await phone.run(MOUSE), "a touch screen is the only pointer").toBe(false);
    const from = (await phone.run(WATCH_FIRST_ROW)) as { x: number; y: number };
    await phone.touch([0, 12, 30, 50].map((by) => ({ x: from.x - by, y: from.y })));
    await phone.waitFor("window.__row.open && window.__row.settled", "the swiped row to open and settle");

    const { rest, held } = await pressDelete(phone);
    expect(rest.fill, "the open Delete's red").toBe(rest.danger);
    expect(held.fill, "its own darker red while pressed").not.toBe(rest.fill);
    expect(held.fades, "the pressed red shows at once, and goes at release").toBe(false);
    expect(held.boxes, "every box in it, while pressed").toEqual(rest.boxes);
  });
});
