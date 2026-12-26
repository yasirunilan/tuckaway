import { inflateSync } from "node:zlib";

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The change between pages (USE-310; docs/DESIGN.md, A6 moment 1 and S4), in
// Chrome with the built app, on a 412px phone:
// - the page declares both themes in its head, so a page in dark is dark
//   even with no stylesheet at all;
// - from home to an item, to Settings, and from Settings to its pages, the
//   next page fades in as it rises 8px over 180ms while the page before
//   fades out over 100ms, all from one moment, each page's picture painted
//   on the page colour, and the top bar doesn't move: its two pictures
//   cross-fade, adding up to one at every moment;
// - every way back looks the same, and nothing moves: a link back (Settings'
//   Back, or an item's when this visit has no step back) leaves the old page
//   out of the change and fades the page it returns to in where it is, and
//   the top bar swaps at once;
// - a step through history, Back or Forward, is no view transition: the
//   page it lands on is at its place from the first frame, fading in where
//   it is, and focus goes to the row that was opened;
// - with reduced motion nothing moves or fades;
// - a touch during a change ends it, and does what it would have done;
// - while a change runs, the page is in the accessibility tree once;
// - in dark, no frame of a change is lighter than both of its pages, with
//   a click and with a touch that shows the row or link pressed;
// - every change ends as its arriving page's 180ms ends: no animation, the
//   document root's included, runs longer, forward or on a link back;
// - declaring both themes changes nothing drawn on any page, in dark;
// - each page's <main> reaches the bottom of the screen, which changes
//   nothing drawn on any page, and a short page never scrolls;
// - leaving a deleted item, by a link back or a step, nothing of the item
//   page or its confirmation is drawn once the way back starts.
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const NOTES = 40;
// The notes' own made-up words.
const NOTE = "Made-up change note";
const BASE = Date.parse("2026-12-05T12:00:00Z");
// The page's background in dark (docs/DESIGN.md, "Colour").
const DARK_BACKGROUND = [0x1a, 0x17, 0x14];
// The page colour in light, and no colour, as the browser gives them.
const LIGHT_PAGE = "rgb(250, 247, 242)";
const CLEAR = "rgba(0, 0, 0, 0)";
const ARRIVE = "cubic-bezier(0.2, 0, 0, 1)";
const LEAVE = "cubic-bezier(0.3, 0, 1, 1)";

let app: BuiltApp;
let chrome: Chrome;
let owner: SessionUser;

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the notes
  // sealed here open there and are drawn as saved items.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  const made = await createUserWithData("page-change");
  const { error } = await admin.from("items").delete().eq("user_id", made.id);
  if (error) throw new Error(`empty the library: ${error.message}`);
  for (let n = 1; n <= NOTES; n++) {
    const { error: failed } = await admin
      .from("items")
      .insert(await sealedItem({ user_id: made.id, kind: "note", user_note: `${NOTE} ${n}`, skip_ai: true, created_at: new Date(BASE - n * 1000).toISOString() }));
    if (failed) throw new Error(`note ${n}: ${failed.message}`);
  }
  owner = await signIn(made, { secure: true });
  await parkQueuedJobs(made);
}, 180_000);

// A Chrome of its own for each case, closed after it: a change held still is
// never left running into the next case, and no Chrome lives long. With the
// Mac's display asleep, headless Chrome stops drawing frames about a minute
// into its life, and animations, frames and touches then stall.
beforeEach(async () => {
  chrome = await launchChrome();
}, 60_000);

afterEach(async () => {
  await chrome?.close();
});

/** Closes this case's Chrome and starts another, for a case that would otherwise keep one past a minute. */
async function freshChrome() {
  await chrome.close();
  chrome = await launchChrome();
}

afterAll(async () => {
  app?.stop();
  if (owner) await deleteUser(owner);
});

const ROWS = `[...document.querySelectorAll('main li a[href^="/items/"]')].filter((a) => a.checkVisibility())`;
const HOME_SHOWN = `location.pathname === "/" && ${ROWS}.length >= 20`;
const ITEM_SHOWN = `location.pathname.startsWith("/items/") && [...document.querySelectorAll("main h1")].some((h) => h.checkVisibility())`;
const shown = (path: string) => `location.pathname === ${JSON.stringify(path)} && [...document.querySelectorAll("main h1, main h2")].some((h) => h.checkVisibility())`;
const LAST_ENDED = `window.__changes.length > 0 && window.__changes.at(-1).ended !== null`;

type Keyframe = { offset: number; opacity: string | null; transform: string | null; easing: string };
type Moving = { pseudo: string; name: string; duration: number; end: number; start: number | null; keyframes: Keyframe[]; blend: string; background: string };
type Change = { animations: Moving[] | "not ready" | null; ready: number | null; ended: number | null };
type Step = { path: string; scrollY: number; marked: boolean; fades: { target: string; shown: boolean; duration: number; keyframes: Keyframe[] }[] };

/**
 * The change's own animations. React leaves the document's root out of each
 * change: it hides the root's old picture with a still animation that takes
 * no time, and the browser's own fade of that picture is then never seen.
 */
const pageMoving = (animations: Moving[]) => animations.filter((a) => !a.pseudo.endsWith("(root)") && a.pseudo !== "::view-transition" && !(a.duration === 0 && a.name === ""));

// Watches every change between pages from now on: each animation the change
// runs, and when the change is ready and when it ends. With `window.__holdChange`, the change is held
// still once it is ready, and `window.__changeAt(ms)` shows it at a time. The page's own animations
// running then are held with it, and go on with `window.__changeGo()`: a loading bar's band (USE-312)
// waits 300ms and a change ends at 180ms, so only a change held this long would show the band moving,
// and two pictures of the same moment would differ.
const RECORD = `(() => {
  window.__changes = [];
  window.__pageHeld = [];
  const moving = () => document.getAnimations().filter((a) => String(a.effect?.pseudoElement ?? "").startsWith("::view-transition"));
  window.__changeAt = (ms) => (moving().forEach((a) => { a.currentTime = ms; }), true);
  window.__changeGo = () => (moving().forEach((a) => a.play()), window.__pageHeld.splice(0).forEach((a) => a.play()), true);
  const start = document.startViewTransition.bind(document);
  document.startViewTransition = (...given) => {
    const transition = start(...given);
    const change = { animations: null, ready: null, ended: null };
    window.__changes.push(change);
    transition.ready.then(
      () => {
        change.ready = performance.now();
        const all = moving();
        if (window.__holdChange) {
          all.forEach((a) => a.pause());
          const page = document.getAnimations().filter((a) => !all.includes(a) && a.playState === "running");
          page.forEach((a) => a.pause());
          window.__pageHeld.push(...page);
        }
        change.animations = all.map((a) => ({
          pseudo: a.effect.pseudoElement,
          name: a.animationName ?? "",
          duration: a.effect.getTiming().duration,
          end: a.effect.getComputedTiming().endTime,
          start: a.startTime,
          keyframes: a.effect.getKeyframes().map((k) => ({ offset: k.computedOffset, opacity: k.opacity ?? null, transform: k.transform ?? null, easing: k.easing })),
          blend: getComputedStyle(document.documentElement, a.effect.pseudoElement).mixBlendMode,
          background: getComputedStyle(document.documentElement, a.effect.pseudoElement).backgroundColor,
        }));
      },
      () => { change.animations = "not ready"; },
    );
    transition.finished.then(() => { change.ended = performance.now(); });
    return transition;
  };
  return true;
})()`;

// Watches every step through history from now on: what the first frame
// after it shows, before it is painted.
const STEPS = `(() => {
  window.__steps = [];
  window.addEventListener("popstate", () => requestAnimationFrame(() => {
    const fades = document.getAnimations().filter((a) => !a.effect?.pseudoElement && a.animationName === "page-step");
    window.__steps.push({
      path: location.pathname,
      scrollY: Math.round(window.scrollY),
      marked: document.documentElement.hasAttribute("data-page-step"),
      fades: fades.map((a) => ({
        target: a.effect.target.tagName,
        shown: a.effect.target.checkVisibility(),
        duration: a.effect.getTiming().duration,
        keyframes: a.effect.getKeyframes().map((k) => ({ offset: k.computedOffset, opacity: k.opacity ?? null, transform: k.transform ?? null, easing: k.easing })),
      })),
    });
  }));
  return true;
})()`;
const steps = async (tab: ChromeTab) => (await tab.run("window.__steps")) as Step[];
const STEP_OVER = `!document.documentElement.hasAttribute("data-page-step")`;

/** A tab the size of a phone, with touch, signed in unless `signedOut`, in `theme` and with reduced motion when asked. */
async function phone(options: { theme?: "light" | "dark"; reduce?: boolean; signedOut?: boolean } = {}): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 412, height: 915, deviceScaleFactor: 1, mobile: true });
  await tab.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await tab.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: options.theme ?? "light" },
      { name: "prefers-reduced-motion", value: options.reduce ? "reduce" : "no-preference" },
    ],
  });
  if (!options.signedOut) await tab.setCookies(app.base, owner.jar);
  return tab;
}

/** Home, with every change from now on watched. */
async function home(options: Parameters<typeof phone>[0] = {}): Promise<ChromeTab> {
  const tab = await phone(options);
  await tab.open(`${app.base}/`, { until: HOME_SHOWN });
  await tab.run(RECORD);
  await tab.run(STEPS);
  return tab;
}

const changes = async (tab: ChromeTab) => (await tab.run("window.__changes")) as Change[];

/** From now on, each change in `tab` is held still once it is ready. */
async function hold(tab: ChromeTab) {
  await tab.run("(window.__holdChange = true)");
}

const ON_HOME = `location.pathname === "/"`;
const ON_ITEM = `location.pathname.startsWith("/items/")`;

/**
 * Waits for change `n` to be ready, and held, once the address is `where`.
 * React holds back the parts of a page that come later until a running
 * change ends, so while one is held only the page's first part is there.
 */
async function whenHeld(tab: ChromeTab, n: number, where: string, what: string) {
  await tab.waitFor(`${where} && window.__changes[${n}] !== undefined && window.__changes[${n}].animations !== null`, what);
  const { animations } = (await changes(tab))[n];
  if (!Array.isArray(animations)) throw new Error(`${what}: the change was not ready: ${JSON.stringify(animations)}`);
}

/** A tap with a finger at the middle of the element `selector` finds first. */
async function touch(tab: ChromeTab, selector: string) {
  const at = (await tab.run(`(() => { const r = ${selector}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`)) as { x: number; y: number };
  await tab.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  await tab.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

const SETTINGS_LINK = `document.querySelector('header a[href="/settings"]')`;
const HEADER_BACK = `[...document.querySelectorAll("header a")].find((a) => a.textContent.trim() === "Back")`;

/** The one change since `before`, once it has ended, with its animations. */
async function lastChange(tab: ChromeTab, before: number): Promise<Moving[]> {
  await tab.waitFor(LAST_ENDED, "the change to end");
  const all = await changes(tab);
  expect(all.length).toBe(before + 1);
  const { animations } = all.at(-1)!;
  if (!Array.isArray(animations)) throw new Error(`the change had no animations: ${JSON.stringify(animations)}`);
  return pageMoving(animations);
}

const named = (animations: Moving[], name: string) => animations.filter((a) => a.name === name);

/**
 * Forward, in light: the next page rises 8px as it fades in over 180ms, and
 * the page before fades out over 100ms, both blended normally and each
 * painted on the page colour, so the page arriving covers the page leaving.
 * The top bar doesn't move: its two pictures are one cross-fade, each over
 * 180ms on the same curve, added together, and clear wherever the bar draws
 * nothing. All start together, and nothing else moves.
 */
function expectForward(animations: Moving[]) {
  const bar = animations.filter((a) => a.pseudo.endsWith("(top-bar)"));
  const page = animations.filter((a) => !a.pseudo.endsWith("(top-bar)"));
  expect(page.map((a) => a.name).sort()).toEqual(["page-in", "page-out"]);
  const [rise] = named(page, "page-in");
  expect(rise.pseudo).toMatch(/^::view-transition-new\(/);
  expect(rise.duration).toBe(180);
  expect(rise.keyframes[0]).toMatchObject({ offset: 0, opacity: "0", transform: "translateY(8px)", easing: ARRIVE });
  const [leave] = named(page, "page-out");
  expect(leave.pseudo).toMatch(/^::view-transition-old\(/);
  expect(leave.duration).toBe(100);
  expect(leave.keyframes[0].easing).toBe(LEAVE);
  expect(leave.keyframes.at(-1)).toMatchObject({ offset: 1, opacity: "0" });
  expect(leave.keyframes.every((k) => k.transform === null)).toBe(true);
  expect(page.map((a) => a.blend)).toEqual(["normal", "normal"]);
  expect(page.map((a) => a.background)).toEqual([LIGHT_PAGE, LIGHT_PAGE]);

  expect(bar.map((a) => [a.pseudo, a.name]).sort()).toEqual([
    ["::view-transition-new(top-bar)", "fade-in"],
    ["::view-transition-old(top-bar)", "page-out"],
  ]);
  for (const picture of bar) {
    expect(picture).toMatchObject({ duration: 180, blend: "plus-lighter", background: CLEAR });
    expect(picture.keyframes[0].easing).toBe(ARRIVE);
    expect(picture.keyframes.every((k) => k.transform === null)).toBe(true);
  }
  expect(named(bar, "fade-in")[0].keyframes[0]).toMatchObject({ offset: 0, opacity: "0" });
  expect(named(bar, "page-out")[0].keyframes.at(-1)).toMatchObject({ offset: 1, opacity: "0" });
  expect(new Set(animations.map((a) => a.start)).size).toBe(1);
}

it("declares both themes in the page's head, so that with no stylesheet at all a page in dark is darker than its own background", async () => {
  for (const [path, signedIn] of [["/", true], ["/sign-in", false]] as const) {
    const reply = await fetch(new URL(path, app.base), { headers: signedIn ? { cookie: cookieHeader(owner.jar) } : {}, redirect: "manual" });
    expect(reply.status).toBe(200);
    const head = (await reply.text()).split("</head>")[0];
    expect(head).toMatch(/<meta name="color-scheme" content="light dark"\/?>/);

    // The browser's own canvas, which is all there is before the styles load.
    const tab = await phone({ theme: "dark", signedOut: !signedIn });
    await tab.send("Network.enable");
    await tab.send("Network.setBlockedURLs", { urls: ["*.css"] });
    await tab.open(`${app.base}${path}`);
    expect(await tab.run("[...document.styleSheets].filter((sheet) => { try { return sheet.cssRules.length > 0; } catch { return false; } }).length")).toBe(0);
    const frame = readPng(await screenshot(tab));
    for (let y = 0; y < frame.height; y += 7) {
      const pixel = frame.pixel(frame.width - 2, y);
      expect(pixel.every((value, channel) => value <= DARK_BACKGROUND[channel])).toBe(true);
    }
  }
}, 120_000);

it("from home to an item, to Settings, and from Settings to Export: the next page fades in as it rises 8px over 180ms, while the page before fades out over 100ms", async () => {
  const tab = await home();
  await tab.run(`(${ROWS}[0].click(), true)`);
  await tab.waitFor(ITEM_SHOWN, "the item page");
  expectForward(await lastChange(tab, 0));

  // A step back through history, which is no view transition (below).
  await tab.run("(history.back(), true)");
  await tab.waitFor(HOME_SHOWN, "home again");
  await tab.run(`(${SETTINGS_LINK}.click(), true)`);
  await tab.waitFor(shown("/settings"), "Settings");
  expectForward(await lastChange(tab, 1));

  await tab.run(`(document.querySelector('main a[href="/export"]').click(), true)`);
  await tab.waitFor(shown("/export"), "Export");
  expectForward(await lastChange(tab, 2));
}, 120_000);

/** A link back: the page it returns to fades in where it is over 180ms, over nothing but the page colour, and nothing else is animated. */
function expectBack(animations: Moving[]) {
  expect(animations.map((a) => a.name)).toEqual(["fade-in"]);
  const [arrive] = animations;
  expect(arrive.pseudo).toMatch(/^::view-transition-new\(/);
  expect(arrive.pseudo).not.toBe("::view-transition-new(top-bar)");
  expect(arrive.duration).toBe(180);
  expect(arrive.keyframes[0]).toMatchObject({ offset: 0, opacity: "0", transform: null, easing: ARRIVE });
  expect(arrive.keyframes.every((k) => k.transform === null)).toBe(true);
  expect(arrive.blend).toBe("normal");
  expect(arrive.background).toBe(CLEAR);
}

it("looks like a step back on a link back: the old page and the top bar's old picture go at once, and the page it returns to fades in where it is, without rising", async () => {
  const first = String(await (await home()).run(`${ROWS}[0].getAttribute("href")`));
  for (const from of ["Settings", "an item opened by its address"] as const) {
    await freshChrome();
    let tab: ChromeTab;
    let before: number;
    if (from === "Settings") {
      tab = await home();
      await tab.run(`(${SETTINGS_LINK}.click(), true)`);
      await tab.waitFor(shown("/settings"), "Settings");
      await lastChange(tab, 0);
      before = 1;
    } else {
      // No step back in this visit: the item's "Back" is a link home.
      tab = await phone();
      await tab.open(`${app.base}${first}`, { until: ITEM_SHOWN });
      await tab.run(RECORD);
      await tab.run(STEPS);
      before = 0;
    }
    await hold(tab);
    await tab.run(`(${HEADER_BACK}.click(), true)`);
    await whenHeld(tab, before, ON_HOME, `home from ${from}, its change held`);
    await tab.run("window.__changeAt(0)");
    // The top bar's new picture is drawn at once, and its old one is gone.
    expect(await tab.run(`(() => { const old = getComputedStyle(document.documentElement, "::view-transition-old(top-bar)"); const now = getComputedStyle(document.documentElement, "::view-transition-new(top-bar)"); return [old.opacity, old.animationName, now.animationName]; })()`)).toEqual(["0", "none", "none"]);
    // Below the bar, at the start, there is only the page's background: the old page has gone, and home is still clear.
    const bottom = Math.ceil(Number(await tab.run(`document.querySelector("header").getBoundingClientRect().bottom`)));
    const frame = readPng(await screenshot(tab));
    const background = frame.pixel(4, bottom + 4);
    let other = 0;
    for (let y = bottom + 2; y < frame.height; y += 5) for (let x = 0; x < frame.width; x += 5) if (frame.pixel(x, y).some((value, channel) => value !== background[channel])) other += 1;
    expect({ from, other }).toEqual({ from, other: 0 });
    await tab.run("window.__changeGo()");
    await tab.waitFor(HOME_SHOWN, "home");
    expectBack(await lastChange(tab, before));
    // A link, not a step through history.
    expect(await steps(tab)).toEqual([]);
  }
}, 120_000);

it("ends each change, forward or a link back, as its arriving page's 180ms ends: no animation runs longer, the document root's included", async () => {
  const tab = await home();
  const seen: { to: string; root: number; longer: { pseudo: string; name: string; end: number }[] }[] = [];
  const look = async (n: number, to: string) => {
    await tab.waitFor(LAST_ENDED, `the change to ${to} to end`);
    const all = await changes(tab);
    expect(all.length).toBe(n + 1);
    const { animations } = all[n];
    if (!Array.isArray(animations)) throw new Error(`${to}: the change was not ready: ${JSON.stringify(animations)}`);
    seen.push({
      to,
      root: animations.filter((a) => a.pseudo.endsWith("(root)")).length,
      longer: animations.filter((a) => a.end > 180).map(({ pseudo, name, end }) => ({ pseudo, name, end })),
    });
  };
  await tab.run(`(${ROWS}[0].click(), true)`);
  await tab.waitFor(ITEM_SHOWN, "the item page");
  await look(0, "an item");
  await tab.run("(history.back(), true)");
  await tab.waitFor(HOME_SHOWN, "home again");
  await tab.run(`(${SETTINGS_LINK}.click(), true)`);
  await tab.waitFor(shown("/settings"), "Settings");
  await look(1, "Settings");
  // Settings' "Back" is a link back.
  await tab.run(`(${HEADER_BACK}.click(), true)`);
  await tab.waitFor(HOME_SHOWN, "home, by Settings' Back");
  await look(2, "home, by a link back");
  // The browser cross-fades the document's root in every change, unseen;
  // React holds what comes later until all of it has ended.
  expect(seen.map(({ to, root }) => ({ to, root: root > 0 }))).toEqual(seen.map(({ to }) => ({ to, root: true })));
  expect(seen.map(({ to, longer }) => ({ to, longer }))).toEqual(seen.map(({ to }) => ({ to, longer: [] })));
}, 120_000);

/** The first frame after a step: on `path`, marked, and the page it landed on fading in where it is over 180ms. */
function expectStep(step: Step | undefined, path: string) {
  expect(step).toMatchObject({ path, marked: true });
  expect(step!.fades).toHaveLength(1);
  const [fade] = step!.fades;
  expect(fade).toMatchObject({ target: "MAIN", shown: true, duration: 180 });
  expect(fade.keyframes[0]).toMatchObject({ offset: 0, opacity: "0", transform: null, easing: ARRIVE });
  expect(fade.keyframes.every((k) => k.transform === null)).toBe(true);
}

it("draws a step through history at once, Back or Forward, and fades in the page it lands on where it is, at its place and with focus on the row that was opened", async () => {
  const tab = await home();
  const href = String(await tab.run(`${ROWS}[24].getAttribute("href")`));
  const top = Number(await tab.run(`(() => { const row = document.querySelector('main li a[href="${href}"]'); row.scrollIntoView({ block: "center", behavior: "instant" }); return row.getBoundingClientRect().top; })()`));
  const kept = Number(await tab.run("Math.round(window.scrollY)"));
  expect(kept).toBeGreaterThan(0);
  await tab.run(`(document.querySelector('main li a[href="${href}"]').click(), true)`);
  await tab.waitFor(ITEM_SHOWN, "the item page");
  await lastChange(tab, 0);

  // The item page's "Back", one step back through history.
  await tab.run(`(${HEADER_BACK}.click(), true)`);
  await tab.waitFor(`${HOME_SHOWN} && window.__steps.length === 1`, "home again");
  const [back] = await steps(tab);
  expectStep(back, "/");
  // Its first frame is at home's place.
  expect(back.scrollY).toBe(kept);
  await tab.waitFor(STEP_OVER, "the fade to end");
  expect((await changes(tab)).length).toBe(1);
  expect(await tab.run(`document.querySelector('main li a[href="${href}"]').getBoundingClientRect().top`)).toBe(top);
  expect(await tab.run(`document.activeElement?.getAttribute("href")`)).toBe(href);

  // The browser's Forward is a step too, and looks like Back.
  await tab.run("(history.forward(), true)");
  await tab.waitFor(`${ITEM_SHOWN} && window.__steps.length === 2`, "the item page again");
  expectStep((await steps(tab))[1], href);
  await tab.waitFor(STEP_OVER, "the fade to end");
  expect((await changes(tab)).length).toBe(1);
}, 120_000);

it("with reduced motion, swaps pages at once: nothing moves or fades", async () => {
  const tab = await home({ reduce: true });
  await tab.run(`(${ROWS}[0].click(), true)`);
  await tab.waitFor(ITEM_SHOWN, "the item page");
  await tab.waitFor(`window.__changes.every((change) => change.ended !== null)`, "any change to end");
  await tab.run("(history.back(), true)");
  await tab.waitFor(`${HOME_SHOWN} && window.__steps.length === 1`, "home again");
  await tab.run(`(${SETTINGS_LINK}.click(), true)`);
  await tab.waitFor(shown("/settings"), "Settings");
  await tab.run(`(${HEADER_BACK}.click(), true)`);
  await tab.waitFor(HOME_SHOWN, "home");
  await tab.waitFor(`window.__changes.every((change) => change.ended !== null)`, "any change to end");
  const all = await changes(tab);
  expect(all).toHaveLength(3);
  for (const change of all) {
    if (!Array.isArray(change.animations)) throw new Error(`a change had no animations: ${JSON.stringify(change.animations)}`);
    expect(pageMoving(change.animations)).toEqual([]);
  }
  expect((await steps(tab))[0].fades).toEqual([]);
}, 120_000);

it("ends a change at a touch, and the touch does what it would have done", async () => {
  const tab = await home();
  await hold(tab);
  await touch(tab, `${ROWS}[0]`);
  await whenHeld(tab, 0, ON_ITEM, "the item page, its change held");
  await tab.run("window.__changeAt(50)");
  // Held still, the change would never end on its own.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect((await changes(tab))[0].ended).toBeNull();
  await touch(tab, HEADER_BACK);
  await tab.waitFor(HOME_SHOWN, "home, from the item page's Back");
  expect((await changes(tab))[0].ended).not.toBeNull();
}, 120_000);

it("keeps one page in the accessibility tree while a change runs", async () => {
  const tab = await home();
  await hold(tab);
  await tab.run(`(${ROWS}[0].click(), true)`);
  await whenHeld(tab, 0, ON_ITEM, "the item page, its change held");
  await tab.run("window.__changeAt(90)");
  await tab.send("Accessibility.enable");
  const { nodes } = await tab.send<{ nodes: { ignored: boolean; role?: { value: string }; name?: { value: string } }[] }>("Accessibility.getFullAXTree");
  const roles = (role: string) => nodes.filter((node) => !node.ignored && node.role?.value === role);
  expect(roles("main")).toHaveLength(1);
  expect(roles("banner")).toHaveLength(1);
  // Home's rows, which the item page left behind, are not read.
  expect(nodes.filter((node) => !node.ignored && node.role?.value === "link" && String(node.name?.value ?? "").includes(NOTE))).toEqual([]);
  await tab.run("window.__changeGo()");
  await tab.waitFor(LAST_ENDED, "the change to end");
}, 120_000);

/**
 * In dark, no frame of a change from home to an item or to Settings, each
 * started by `start`, is lighter than both of its pages. A touch shows the
 * press (moments 2 and 3) on the row or on the top bar's link at once, so
 * the page that leaves is drawn with it.
 */
async function expectNoLighterFrame(start: "click" | "touch") {
  for (const go of ["row", "settings"] as const) {
    await freshChrome();
    const tab = await home({ theme: "dark" });
    await hold(tab);
    const target = go === "row" ? `${ROWS}[0]` : SETTINGS_LINK;
    if (start === "click") await tab.run(`(${target}.click(), true)`);
    else await touch(tab, target);
    await whenHeld(tab, 0, go === "row" ? ON_ITEM : `location.pathname === "/settings"`, `the ${go === "row" ? "item page" : "Settings page"}, its change held`);
    // The page arriving is drawn live during the change, so a part of it
    // that is still coming (a font, say) would differ between frames. The
    // frames are taken once its fonts are in, and taken again until the
    // change's first and last frames are the same after them as before.
    await tab.waitFor(`document.fonts.status === "loaded"`, "the fonts");
    const at = async (ms: number) => {
      await tab.run(`window.__changeAt(${ms})`);
      return screenshot(tab);
    };
    let measured: { ms: number; lighter: Lighter }[] | null = null;
    for (let attempt = 1; attempt <= 3 && measured === null; attempt++) {
      const [first, last] = [await at(0), await at(179)];
      const frames: { ms: number; frame: Buffer }[] = [];
      for (const ms of [10, 25, 50, 75, 100, 130, 160]) frames.push({ ms, frame: await at(ms) });
      if (!first.equals(await at(0)) || !last.equals(await at(179))) continue;
      measured = frames.map(({ ms, frame }) => ({ ms, lighter: lighterPixels(readPng(frame), readPng(first), readPng(last)) }));
    }
    if (measured === null) throw new Error(`${go}: the page kept changing while its change was held`);
    for (const { ms, lighter } of measured) expect({ go, start, ms, lighter }).toEqual({ go, start, ms, lighter: { count: 0, box: null } });
    await tab.run("window.__changeGo()");
    await tab.waitFor(LAST_ENDED, "the change to end");
  }
}

it("in dark, draws no frame of a change lighter than both of its pages", async () => {
  await expectNoLighterFrame("click");
}, 180_000);

it("in dark, draws no frame of a change started by a touch, with the row or the top bar's link pressed, lighter than both of its pages", async () => {
  await expectNoLighterFrame("touch");
}, 180_000);

it("in dark, draws every page exactly as it did before both themes were declared", async () => {
  const pages: [string, string, string?][] = [
    ["/", HOME_SHOWN],
    ["/", HOME_SHOWN, "the add sheet"],
    ["/settings", shown("/settings")],
    ["/export", shown("/export")],
    ["/import", shown("/import")],
    ["/guide", shown("/guide")],
    ["/delete-account", shown("/delete-account")],
  ];
  const first = String(await (await home()).run(`${ROWS}[0].getAttribute("href")`));
  pages.push([first, ITEM_SHOWN]);
  const signedOut = ["/sign-in", "/sign-in/create"];
  for (const path of signedOut) pages.push([path, `location.pathname === ${JSON.stringify(path)} && [...document.querySelectorAll("main h1, main form")].some((e) => e.checkVisibility())`]);
  for (const [path, until, sheet] of pages) {
    await freshChrome();
    const tab = await phone({ theme: "dark", signedOut: signedOut.includes(path) });
    await tab.open(`${app.base}${path}`, { until });
    if (sheet) {
      await tab.run(`([...document.querySelectorAll("main > button")].find((b) => b.textContent.trim() === "Save" && b.checkVisibility()).click(), true)`);
      await tab.waitFor(`document.querySelector("dialog[open]")?.checkVisibility() === true`, "the add sheet");
      // In its place: the sheet slides in (USE-311), and a picture taken mid-slide would differ.
      await tab.waitFor(`document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().endTime === Infinity)`, "the sheet in its place");
      // Off the text box, whose blinking caret would differ between pictures.
      await tab.run(`(document.querySelector("dialog[open] button").focus(), true)`);
    }
    const declared = await screenshot(tab);
    // As before USE-310: no scheme declared is the light one.
    await tab.run(`(document.documentElement.style.colorScheme = "light", true)`);
    await tab.run("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    const undeclared = await screenshot(tab);
    expect({ path, sheet, same: declared.equals(undeclared) }).toEqual({ path, sheet, same: true });
  }
}, 180_000);

// The page as it was before each <main> took the rest of the screen: the
// body at least the page's height, and <main> only as tall as what is in it.
const UNSTRETCHED = `(() => {
  document.body.style.minHeight = "100%";
  const main = document.querySelector("main");
  if (main) main.style.flexGrow = "0";
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
})()`;
// Where <main> ends, from the top of the page, the page's whole height, and the screen's.
const ENDS = `(() => ({ main: Math.round(document.querySelector("main").getBoundingClientRect().bottom + scrollY), page: document.documentElement.scrollHeight, screen: innerHeight }))()`;
type Ends = { main: number; page: number; screen: number };
const SIGNED_OUT = ["/sign-in", "/sign-in/create"];
const signedOutShown = (path: string) => `location.pathname === ${JSON.stringify(path)} && [...document.querySelectorAll("main h1, main form")].some((e) => e.checkVisibility())`;

/** Every page there is, the first item's among them, and how to tell it is shown. */
async function everyPage(signedOut: boolean): Promise<[string, string][]> {
  const first = String(await (await home()).run(`${ROWS}[0].getAttribute("href")`));
  const pages: [string, string][] = [
    ["/", HOME_SHOWN],
    [first, ITEM_SHOWN],
    ["/settings", shown("/settings")],
    ["/export", shown("/export")],
    ["/import", shown("/import")],
    ["/guide", shown("/guide")],
    ["/delete-account", shown("/delete-account")],
  ];
  if (signedOut) for (const path of SIGNED_OUT) pages.push([path, signedOutShown(path)]);
  return pages;
}

it("lets each page's <main> reach the bottom of the screen, which changes nothing drawn on any page, in light and dark, on a phone and a desktop", async () => {
  const short: string[] = [];
  for (const [path, until] of await everyPage(true)) {
    await freshChrome();
    for (const theme of ["light", "dark"] as const) {
      for (const screen of ["phone", "desktop"] as const) {
        const label = `${path}, ${theme}, ${screen}`;
        const tab = await phone({ theme, signedOut: SIGNED_OUT.includes(path) });
        if (screen === "desktop") await tab.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await tab.open(`${app.base}${path}`, { until });
        await tab.waitFor(`document.fonts.status === "loaded"`, "the fonts");
        const ends = (await tab.run(ENDS)) as Ends;
        // A page in a change ends where its <main> does, at the bottom of the screen or below.
        if (!SIGNED_OUT.includes(path)) expect({ label, main: ends.main, below: ends.page >= ends.screen }).toEqual({ label, main: ends.page, below: true });
        const stretched = await screenshot(tab);
        await tab.run(UNSTRETCHED);
        const before = (await tab.run(ENDS)) as Ends;
        if (!SIGNED_OUT.includes(path) && before.main < before.screen) short.push(label);
        expect({ label, same: stretched.equals(await screenshot(tab)) }).toEqual({ label, same: true });
      }
    }
  }
  // At least one page shorter than the screen, so that a <main> stretched
  // to the bottom was drawn and compared.
  expect(short.length).toBeGreaterThan(0);
}, 240_000);

it("keeps a short page from scrolling, at 320×640 with 100% and 200% text", async () => {
  const short: string[] = [];
  for (const [path, until] of await everyPage(false)) {
    await freshChrome();
    for (const percent of [100, 200]) {
      const label = `${path} at ${percent}%`;
      const tab = await phone();
      await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
      await tab.open(`${app.base}${path}`, { until });
      if (percent !== 100) await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
      await tab.run("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
      const ends = (await tab.run(ENDS)) as Ends;
      await tab.run(UNSTRETCHED);
      const natural = (await tab.run(ENDS)) as Ends;
      if (natural.main <= ends.screen) {
        // Shorter than the screen: <main> stops at its bottom, and the page can't scroll even 1px.
        short.push(label);
        expect({ label, ...ends }).toEqual({ label, main: 640, page: 640, screen: 640 });
      } else {
        // Longer: the page is as tall as what is in it, and no taller.
        expect({ label, atEnd: Math.abs(ends.main - ends.page) <= 1, asTall: Math.abs(ends.page - natural.main) <= 1 }).toEqual({ label, atEnd: true, asTall: true });
      }
    }
  }
  expect(short.length).toBeGreaterThan(0);
}, 240_000);

// From the next step through history on, holds the page's fade still, with
// `window.__stepAt(ms)` to show it at a time and `window.__stepGo()` to let it run.
const HOLD_STEP = `(() => {
  addEventListener("popstate", () => requestAnimationFrame(() => {
    const fades = document.getAnimations().filter((a) => a.animationName === "page-step");
    fades.forEach((a) => a.pause());
    window.__stepFades = fades.length;
    window.__stepAt = (ms) => (fades.forEach((a) => { a.currentTime = ms; }), true);
    window.__stepGo = () => (fades.forEach((a) => a.play()), true);
  }), { once: true });
  return true;
})()`;
// Every label the open confirmation's buttons show from now on.
const WATCH_CONFIRMATION = `(() => {
  window.__labels = [];
  const sheet = document.querySelector("dialog[open]");
  new MutationObserver(() => window.__labels.push(...[...sheet.querySelectorAll("button")].map((b) => b.textContent.trim()))).observe(sheet, { subtree: true, childList: true, characterData: true });
  return true;
})()`;
const SHEET_OPEN = `[...document.querySelectorAll("dialog")].some((d) => d.open)`;
// The item page's title comes first and the rest of it, this button too, after (USE-313).
const DELETE_ITEM = `[...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === "Delete item")`;
const LIGHT_BACKGROUND = [0xfa, 0xf7, 0xf2];

it("draws nothing of a deleted item or its confirmation once the way back starts, by a link back or a step, in light and dark", async () => {
  for (const theme of ["light", "dark"] as const) {
    for (const way of ["link", "step"] as const) {
      const label = `${way === "link" ? "opened by its address, a link back" : "opened from the list, a step"}, ${theme}`;
      let tab: ChromeTab;
      if (way === "link") {
        const href = String(await (await home()).run(`${ROWS}[0].getAttribute("href")`));
        await freshChrome();
        tab = await phone({ theme });
        await tab.open(`${app.base}${href}`, { until: ITEM_SHOWN });
        await tab.run(RECORD);
        await tab.run(STEPS);
      } else {
        await freshChrome();
        tab = await home({ theme });
        await tab.run(`(${ROWS}[0].click(), true)`);
        await tab.waitFor(`${ITEM_SHOWN} && ${LAST_ENDED}`, `${label}: the item page`);
        await tab.run(HOLD_STEP);
      }
      await tab.waitFor(`${DELETE_ITEM}?.checkVisibility() === true`, `${label}: "Delete item"`);
      await tab.run(`(${DELETE_ITEM}.click(), true)`);
      await tab.waitFor(`document.querySelector("dialog[open]")?.checkVisibility() === true`, `${label}: the confirmation`);
      await tab.run(WATCH_CONFIRMATION);
      if (way === "link") await hold(tab);
      await tab.run(`([...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent.trim() === "Delete").click(), true)`);
      if (way === "link") await whenHeld(tab, 0, ON_HOME, `${label}: home, its change held`);
      else await tab.waitFor(`${ON_HOME} && window.__stepAt !== undefined`, `${label}: home, its fade held`);
      // The confirmation was open, and read "Deleting…", while the item was deleted.
      expect(await tab.run("window.__labels")).toContain("Deleting…");
      if (way === "link") expect((await changes(tab)).length).toBe(1);
      else expect({ fades: await tab.run("window.__stepFades"), changes: (await changes(tab)).length }).toEqual({ fades: 1, changes: 1 });

      const at = async (ms: number) => {
        await tab.run(way === "link" ? `window.__changeAt(${ms})` : `window.__stepAt(${ms})`);
        return { frame: await screenshot(tab), sheet: await tab.run(SHEET_OPEN) };
      };
      const top = Math.ceil(Number(await tab.run(`document.querySelector("header").getBoundingClientRect().bottom`))) + 1;
      const page = theme === "dark" ? DARK_BACKGROUND : LIGHT_BACKGROUND;
      let measured: { drawn: number; frames: { ms: number; sheet: unknown; outside: Lighter }[] } | null = null;
      for (let attempt = 1; attempt <= 3 && measured === null; attempt++) {
        const end = (await at(250)).frame;
        const frames: { ms: number; frame: Buffer; sheet: unknown }[] = [];
        for (const ms of [0, 10, 25, 50, 100, 150]) frames.push({ ms, ...(await at(ms)) });
        if (!end.equals((await at(250)).frame)) continue;
        const last = readPng(end);
        measured = { drawn: drawnPixels(last, page, top), frames: frames.map(({ ms, frame, sheet }) => ({ ms, sheet, outside: outsideFade(readPng(frame), page, last, top) })) };
      }
      if (measured === null) throw new Error(`${label}: home kept changing while its way back was held`);
      // Home is drawn by the end, so a frame showing anything else would stand out.
      expect(measured.drawn).toBeGreaterThan(1000);
      for (const { ms, sheet, outside } of measured.frames) expect({ label, ms, sheet, outside }).toEqual({ label, ms, sheet: false, outside: { count: 0, box: null } });
      await tab.run(way === "link" ? "window.__changeGo()" : "window.__stepGo()");
      if (way === "link") await tab.waitFor(LAST_ENDED, "the change to end");
      else await tab.waitFor(STEP_OVER, "the fade to end");
    }
  }
}, 240_000);

/** How many pixels below `top` differ from the page colour. */
function drawnPixels(frame: Png, page: number[], top: number): number {
  let count = 0;
  for (let y = top; y < frame.height; y += 1) for (let x = 0; x < frame.width; x += 1) if (frame.pixel(x, y).slice(0, 3).some((value, channel) => Math.abs(value - page[channel]) > 8)) count += 1;
  return count;
}

/**
 * The pixels below `top` that a page fading in over the page colour could
 * not draw: outside, in any channel, the page colour and the page as it ends
 * by more than 2 levels of rounding, and the box around them.
 */
function outsideFade(frame: Png, page: number[], last: Png, top: number): Lighter {
  const outside: Lighter = { count: 0, box: null };
  for (let y = top; y < frame.height; y += 1) {
    for (let x = 0; x < frame.width; x += 1) {
      const end = last.pixel(x, y);
      const seen = frame.pixel(x, y);
      if ([0, 1, 2].some((c) => seen[c] < Math.min(page[c], end[c]) - 2 || seen[c] > Math.max(page[c], end[c]) + 2)) {
        outside.count += 1;
        const [left, up, right, bottom] = outside.box ?? [x, y, x, y];
        outside.box = [Math.min(left, x), Math.min(up, y), Math.max(right, x), Math.max(bottom, y)];
      }
    }
  }
  return outside;
}

async function screenshot(tab: ChromeTab): Promise<Buffer> {
  await tab.bringToFront();
  const { data } = await tab.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
  return Buffer.from(data, "base64");
}

type Lighter = { count: number; box: [number, number, number, number] | null };

/**
 * How many pixels of `frame` are lighter, in any channel, than the same pixel
 * in both `before` and `after`, and the box around them (left, top, right,
 * bottom). The page arriving is drawn up to 8px lower during the change, so
 * each pixel is held against `after` up to 8px above.
 */
function lighterPixels(frame: Png, before: Png, after: Png): Lighter {
  const lighter: Lighter = { count: 0, box: null };
  for (let y = 0; y < frame.height; y += 1) {
    for (let x = 0; x < frame.width; x += 1) {
      const seen = frame.pixel(x, y);
      const most = before.pixel(x, y).slice(0, 3);
      for (let shift = 0; shift <= 8 && y - shift >= 0; shift += 1) {
        after.pixel(x, y - shift).slice(0, 3).forEach((value, channel) => (most[channel] = Math.max(most[channel], value)));
      }
      if (seen.slice(0, 3).some((value, channel) => value > most[channel] + 2)) {
        lighter.count += 1;
        const [left, top, right, bottom] = lighter.box ?? [x, y, x, y];
        lighter.box = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
      }
    }
  }
  return lighter;
}

type Png = { width: number; height: number; pixel(x: number, y: number): number[] };

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG, as Chrome's screenshots are. */
function readPng(bytes: Buffer): Png {
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const [depth, colourType, , , interlace] = bytes.subarray(24, 29);
  if (depth !== 8 || interlace !== 0 || ![2, 6].includes(colourType)) throw new Error("not a PNG this reads");
  const channels = colourType === 6 ? 4 : 3;
  const idat: Buffer[] = [];
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    if (bytes.toString("ascii", at + 4, at + 8) === "IDAT") idat.push(bytes.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows: Buffer[] = [];
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      const predicted = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, upLeft);
      row[x] = (row[x] + predicted) & 0xff;
    }
    rows.push(row);
    previous = row;
  }
  return { width, height, pixel: (x, y) => [...rows[y].subarray(x * channels, x * channels + 3)] };
}
