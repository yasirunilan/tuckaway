import { isDeepStrictEqual } from "node:util";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { BUSY_HEADING } from "@/lib/auth/busy-words";
import { KEPT_STATUS, keptView } from "@/lib/share/kept-words";
import { metaKey, SHARE_CACHE } from "@/lib/share/store";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { type Control, CONTROLS } from "./control-shapes";
import { expired } from "./expired-session";
import { startBuiltApp, type BuiltApp, type SignInGate } from "./start-app";

// The two pages drawn without the app (USE-341; docs/DESIGN.md, "The worker's
// offline page" and "Tuckaway is busy", section 1), in Chrome with the built
// app: the service worker's offline page and the busy page, whose hand-written
// styles the app's shared ones don't reach. The offline page is drawn for a
// share that asks and for one that is kept to be saved later (USE-404), each
// made up and put in the worker's cache. On a phone with touch, at 360px
// and 100% text and at 320px and 200%, in light and dark:
// - buttons have 10px corners and are at least 48px tall, and the focus ring of
//   each shows whole;
// - the heading is 24px, the offline page's status line is 40px tall as the
//   share page's is, or as tall as its words when they take two lines, and the
//   app icon stands 10px before the wordmark, 32px at any text size;
// - nothing scrolls sideways or is cut off, and the page loads nothing. Only
//   the offline page has a script, the one its policy allows;
// - a button held down turns its pressed colour and shrinks to 98%, or only
//   changes colour with reduced motion, and comes back when let go. A mouse
//   holds it, because a touch sent as DevTools' touch events presses nothing
//   until it is let go; a finger's tap then shows that a touch presses it
//   too. Chrome's own tap highlight is off.
// 200% text is the root at 200%. Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const SHARE_ID = "00000000-0000-4000-8000-000000000000";
const SHARE = `/share?id=${SHARE_ID}`;
/** One of the app's icons: a page of the app's origin that runs none of its code. */
const RESTING = "/icons/icon-192.png";
const HEIGHT = 640;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const SCREENS = THEMES.flatMap((theme) => [
  { name: `360px, 100% text, ${theme}`, width: 360, percent: 100, theme },
  { name: `320px, 200% text, ${theme}`, width: 320, percent: 200, theme },
]);

/** The app's own colours for a press (src/app/globals.css). */
const PRESSED = {
  light: { "Try again": "rgb(38, 77, 66)", "Sign out": "rgb(241, 236, 227)" },
  dark: { "Try again": "rgb(166, 214, 197)", "Sign out": "rgb(46, 41, 36)" },
};

/** One line of a status line's words, 14px at 1.4, at a text size. */
const wordsLine = (scale: number) => 19.6 * scale;

/** `status`: the words of its status line, and how tall that is at a text size. `share`: what the phone holds of the share, for the worker's page. */
type Page = { name: string; path: string; heading: string; buttons: (keyof (typeof PRESSED)["light"])[]; status: { words: string; height: (scale: number) => number } | null; share: object | null };
const PAGES: Page[] = [
  // 40px at any text size, as on the share page.
  { name: "the offline page", path: SHARE, heading: "This wasn't saved", buttons: ["Try again"], status: { words: "Not saved", height: () => 40 }, share: {} },
  // Beside its clock, its words take two lines at 320px and 200% text.
  { name: "the offline page of a share that is kept", path: SHARE, heading: keptView("offline").heading, buttons: [], status: { words: KEPT_STATUS, height: (scale) => Math.max(40, 2 * wordsLine(scale)) }, share: { autoSave: true, waitingSince: Date.now(), kind: "note" } },
  { name: "the busy page", path: "/settings", heading: BUSY_HEADING, buttons: ["Try again", "Sign out"], status: null, share: null },
  // Its line keeps its own height: its words' line, or its 20px clock when that is taller.
  { name: "the busy page at a share's address", path: SHARE, heading: BUSY_HEADING, buttons: ["Try again", "Sign out"], status: { words: "Not saved yet", height: (scale) => Math.max(20, wordsLine(scale)) }, share: null },
];

let app: BuiltApp & { gate: SignInGate };
let chrome: Chrome;
let user: SessionUser;

beforeAll(async () => {
  app = await startBuiltApp({}, { signInGate: true });
  user = await signIn(await createUserWithData("static-pages"), { secure: true });
}, 60_000);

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
  if (user) await deleteUser(user);
});

async function media(tab: ChromeTab, theme: Theme, reducedMotion: boolean) {
  await tab.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: theme },
      { name: "prefers-reduced-motion", value: reducedMotion ? "reduce" : "no-preference" },
    ],
  });
}

/** Loads `page` for real: the worker's own answer while it is offline, or the proxy's while the sign-in service refuses every refresh. */
async function open(page: Page): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 360, height: HEIGHT, deviceScaleFactor: 1, mobile: true });
  await tab.emulate({ touch: true, reducedMotion: false });
  if (page.share) {
    // Any page of the app registers the worker, sign-in too.
    await tab.load(`${app.base}/sign-in`, `document.querySelector("h1") !== null`);
    await tab.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => Boolean(found?.active))`, "The share worker was not registered and active");
    // The sign-in page empties a held share, so this one is put there from a page that does nothing. A page has shown it before, so the worker's page asks nothing about it.
    await tab.load(`${app.base}${RESTING}`, `document.readyState === "complete"`);
    const now = Date.now();
    const held = { id: SHARE_ID, receivedAt: now, title: "", text: "A made-up note", url: "", problem: null, fileType: null, fileSize: null, fileCount: 0, openedAt: now, ...page.share };
    await tab.run(`caches.open(${JSON.stringify(SHARE_CACHE)}).then((cache) => cache.put(${JSON.stringify(metaKey(SHARE_ID))}, Response.json(${JSON.stringify(held)}))).then(() => true)`);
    await tab.setWorkerOffline(true);
  } else {
    app.gate.refuse();
    await tab.setCookies(app.base, await expired(user.jar));
  }
  await tab.load(`${app.base}${page.path}`, `document.readyState === "complete" && document.querySelector("h1")?.textContent === ${JSON.stringify(page.heading)}`);
  return tab;
}

type Shape = {
  heading: { size: number; line: number; weight: string };
  status: { words: string; height: number; above: number; below: number } | null;
  icon: { width: number; height: number; gap: number; offCentre: number; name: string | null; hidden: string | null };
  sideways: number;
  cut: string[];
  loaded: string[];
  scripts: number;
  highlight: string[];
};

// Run in the page. `offCentre`: how far the icon's middle is from the word's.
const SHAPE = `(() => {
  const box = (element) => element.getBoundingClientRect();
  const h1 = document.querySelector("h1");
  const status = document.querySelector(".status");
  const bar = document.querySelector(".bar");
  const icon = bar.querySelector("svg");
  const word = document.createRange();
  word.selectNodeContents(bar.lastChild);
  const middle = (rect) => (rect.top + rect.bottom) / 2;
  const round = (value) => Math.round(value * 10) / 10;
  const type = getComputedStyle(h1);
  return {
    heading: { size: parseFloat(type.fontSize), line: round(parseFloat(type.lineHeight)), weight: type.fontWeight },
    status: status && { words: status.textContent, height: round(box(status).height), above: round(box(status).top - box(document.querySelector("header")).bottom), below: round(box(h1).top - box(status).bottom) },
    icon: icon && { width: round(box(icon).width), height: round(box(icon).height), gap: round(word.getBoundingClientRect().left - box(icon).right), offCentre: round(Math.abs(middle(word.getBoundingClientRect()) - middle(box(icon)))), name: icon.getAttribute("aria-label"), hidden: icon.getAttribute("aria-hidden") },
    sideways: document.documentElement.scrollWidth - innerWidth,
    cut: [...document.querySelectorAll("main p:not(.alert, .said), h1, a, button, .bar")].filter((one) => one.scrollWidth > one.clientWidth || one.scrollHeight > one.clientHeight + 1 || box(one).left < 0 || box(one).right > innerWidth).map((one) => one.textContent),
    loaded: performance.getEntriesByType("resource").map((entry) => entry.name),
    scripts: document.scripts.length,
    highlight: [...document.querySelectorAll("a, button")].map((one) => getComputedStyle(one).webkitTapHighlightColor),
  };
})()`;

/** Past a press's 100ms. */
const SETTLE = `new Promise((done) => setTimeout(() => done(true), 250))`;

describe.each(PAGES)("$name", (page) => {
  it("has the app's shapes, sizes and icon, whole at both widths and in both themes, and loads nothing", async () => {
    const tab = await open(page);
    for (const { name: at, width, percent, theme } of SCREENS) {
      await tab.send("Emulation.setDeviceMetricsOverride", { width, height: HEIGHT, deviceScaleFactor: 1, mobile: true });
      await media(tab, theme, true);
      await tab.run(`(document.documentElement.style.fontSize = "${percent}%", new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))`);
      const shape = (await tab.run(SHAPE)) as Shape;
      const scale = percent / 100;
      expect({ at, heading: shape.heading }).toEqual({ at, heading: { size: 24 * scale, line: 30 * scale, weight: "500" } });
      const status = page.status && { words: page.status.words, height: page.status.height(scale), above: 48, below: 8 };
      expect({ at, status: shape.status }).toEqual({ at, status });
      expect({ at, icon: shape.icon }).toEqual({ at, icon: { width: 32, height: 32, gap: 10, offCentre: expect.any(Number), name: null, hidden: "true" } });
      expect(shape.icon.offCentre, `${at}: the icon's middle and the word's`).toBeLessThanOrEqual(1);
      expect({ at, sideways: shape.sideways, cut: shape.cut, loaded: shape.loaded, scripts: shape.scripts }).toEqual({ at, sideways: 0, cut: [], loaded: [], scripts: page.share ? 1 : 0 });
      expect({ at, highlight: shape.highlight }).toEqual({ at, highlight: page.buttons.map(() => "rgba(0, 0, 0, 0)") });

      // Focus on a button that has it already would not bring it into view.
      await tab.run(`(document.activeElement?.blur(), true)`);
      const controls = (await tab.run(CONTROLS)) as Control[];
      expect(controls.map((one) => one.name)).toEqual(page.buttons);
      expect({ at, radius: controls.map((one) => one.radius) }).toEqual({ at, radius: controls.map(() => "10px") });
      expect({ at, small: controls.filter((one) => one.height < 47.9 || one.width < 47.9) }).toEqual({ at, small: [] });
      expect({ at, cut: controls.filter((one) => !one.ring || one.cut > 0.5) }).toEqual({ at, cut: [] });
    }
  }, 60_000);

  it.runIf(page.buttons.length > 0)("a held button takes its pressed look and comes back when let go, and a finger's tap makes it :active", async () => {
    const tab = await open(page);
    // For a failure's message: what of a press reached the page.
    await tab.run(`(() => {
      for (const type of ["pointerdown", "pointerup", "pointercancel", "contextmenu", "click"]) addEventListener(type, (event) => window.heard.push(event.pointerType + " " + type), true);
      return true;
    })()`);
    for (const theme of THEMES) {
      for (const reducedMotion of [false, true]) {
        await media(tab, theme, reducedMotion);
        // The colours fade to a new theme's too.
        await tab.run(SETTLE);
        for (const words of page.buttons) {
          const find = `[...document.querySelectorAll("a, button")].find((one) => one.textContent === ${JSON.stringify(words)})`;
          const LOOK = `(({ backgroundColor, scale }) => ({ fill: backgroundColor, scale }))(getComputedStyle(${find}))`;
          const at = (await tab.run(`(() => {
            const one = ${find};
            // Its link or form is not followed.
            one.onclick = (event) => event.preventDefault();
            window.heard = [];
            one.scrollIntoView({ block: "center" });
            const box = one.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          })()`)) as { x: number; y: number };
          const rest = await tab.run(LOOK);
          const what = `${words}, ${theme}${reducedMotion ? ", reduced motion" : ""}`;
          const heard = async () => `the page heard ${JSON.stringify(await tab.run(`window.heard.splice(0)`))}`;

          const mouse = { ...at, button: "left", clickCount: 1 };
          await tab.send("Input.dispatchMouseEvent", { ...mouse, type: "mousePressed", buttons: 1 });
          await tab.run(SETTLE);
          const held = await tab.run(LOOK);
          await tab.send("Input.dispatchMouseEvent", { ...mouse, type: "mouseReleased", buttons: 0 });
          await tab.run(SETTLE);
          const letGo = await tab.run(LOOK);
          const fromMouse = await heard();

          // Chrome marks what a tap touched as pressed for a moment only, so
          // the page notes it, on every frame and at the click, from before the tap.
          await tab.run(`(() => {
            const one = ${find};
            window.pressed = new Promise((done) => {
              const giveUp = performance.now() + 5000;
              const look = () => one.matches(":active") && (done(true), true);
              addEventListener("click", look, { capture: true, once: true });
              const watch = () => look() || (performance.now() > giveUp ? done(false) : requestAnimationFrame(watch));
              watch();
            });
            return true;
          })()`);
          await tab.touch([at]);
          const tapped = await tab.run(`window.pressed`);
          const fromTap = await heard();
          await tab.run(SETTLE);

          const seen = { what, held, letGo, tapped };
          const wanted = { what, held: { fill: PRESSED[theme][words], scale: reducedMotion ? "none" : "0.98" }, letGo: rest, tapped: true };
          let why = "";
          if (!isDeepStrictEqual(seen, wanted)) {
            // Only told, never judged: what Chrome makes of a finger held for 400ms.
            await tab.run(`(() => {
              const one = ${find};
              window.looks = [];
              const until = performance.now() + 3000;
              const watch = () => {
                if (one.matches(":active")) window.looks.push(${LOOK});
                if (performance.now() < until) requestAnimationFrame(watch);
              };
              watch();
              return true;
            })()`);
            const sent = await tab.send("Input.synthesizeTapGesture", { ...at, duration: 400, tapCount: 1, gestureSourceType: "touch" }).then(() => "sent", String);
            await tab.run(SETTLE);
            const looks = JSON.stringify(await tab.run(`({ frames: window.looks.length, last: window.looks.at(-1) ?? null })`));
            why = `mouse: ${fromMouse}; tap: ${fromTap}; a finger held for 400ms, ${sent}: ${await heard()}, :active ${looks}`;
          }
          expect(seen, why).toEqual(wanted);
        }
      }
    }
  }, 60_000);
});
