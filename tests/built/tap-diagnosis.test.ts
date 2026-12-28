import { afterAll, beforeAll, describe, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";
import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A diagnosis, never to be merged (USE-318). On CI, a tap on the Delete that a
// row was swiped open to gave pointerdown, touchstart, pointerup and touchend,
// and then no mousedown and no click. This says when that happens: after which
// swipe, how long after it, on what, and on a page without the app too. It
// prints every run and fails nothing. All its items are made up.

const WAIT_MS = 3_000;
const SHOWS_TITLE = `document.body.innerText.includes("row-delete title")`;

let app: BuiltApp;
let user: SessionUser;
/** As row-delete.test.ts starts it, with the settings of a computer with a mouse; and without them. */
let chrome: Chrome;
let plainChrome: Chrome;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: inject("supabase").serviceRoleKey });
  user = await signIn(await createUserWithData("row-delete"), { secure: true });
  await parkQueuedJobs(user);
  chrome = await launchChrome({ mouse: true });
  plainChrome = await launchChrome();
  say(`browser ${chrome.version}`);
}, 90_000);

afterAll(async () => {
  say(["", "SUMMARY, runs whose tap became a click:", ...summary].join("\n"));
  await chrome?.close();
  await plainChrome?.close();
  app?.stop();
  await deleteUser(user);
});

const summary: string[] = [];
const say = (line: string) => process.stdout.write(`${line.split("\n").map((one) => `[tap] ${one}`).join("\n")}\n`);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Point = { x: number; y: number };
type Row = { x: number; y: number; delete: Point; link: Point };

/** Writes down every touch, pointer, mouse and click event from now on, and whether anything stopped it. */
const LISTEN = `(() => {
  const log = (window.__log = []);
  const put = (what) => log.push(Math.round(performance.now()) + "ms " + what);
  window.__put = put;
  const part = (t) => !(t instanceof Element) ? String(t?.nodeName) : t.tagName.toLowerCase() + (t.closest("[data-row-delete]") ? "(Delete)" : t.closest("[data-swipe-row]") ? "(row)" : t.closest("dialog") ? "(dialog)" : "");
  for (const type of ["pointerdown", "pointerup", "pointercancel", "gotpointercapture", "lostpointercapture", "touchstart", "touchend", "touchcancel", "mousemove", "mousedown", "mouseup", "click", "contextmenu"])
    window.addEventListener(type, (event) => {
      const at = Math.round(event.timeStamp);
      if (type === "click") window.__clicks = (window.__clicks ?? 0) + 1;
      setTimeout(() => put(type + " on " + part(event.target) + ", stamp " + at + (event.cancelable && event.defaultPrevented ? ", STOPPED" : "")), 0);
    }, { capture: true, passive: true });
  let moves = 0;
  window.addEventListener("pointermove", () => { moves += 1; }, { capture: true, passive: true });
  window.addEventListener("pointerup", () => { put("after " + moves + " pointermoves"); moves = 0; }, { capture: true, passive: true });
  window.addEventListener("scroll", () => put("scroll"), true);
  return true;
})()`;

/** Watches the first row, as row-delete.test.ts does, and returns where to swipe it. */
const WATCH = `(() => {
  const row = document.querySelector("[data-swipe-row]");
  const panel = row.querySelector("[data-row-delete] > span");
  const watched = (window.__row = { open: false, settling: false, settled: false });
  new MutationObserver(() => {
    if (row.hasAttribute("data-row-open")) watched.open = true;
    if (panel.className.includes("transition-[translate]")) watched.settling = true;
    else if (watched.settling) watched.settled = true;
  }).observe(row, { attributes: true, subtree: true, attributeFilter: ["class", "data-row-open"] });
  const box = row.getBoundingClientRect();
  return { x: Math.round(box.left + box.width * 0.6), y: Math.round(box.top + box.height / 2) };
})()`;

const middle = (element: string) => `(() => { const b = (${element}).getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`;
const DELETE = `document.querySelector("[data-swipe-row] [data-row-delete]")`;
const OTHER_LINK = `document.querySelectorAll("[data-swipe-row]")[1].querySelector("a[href^='/items/']")`;

const down = (tab: ChromeTab, at: Point) => tab.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
const move = (tab: ChromeTab, at: Point) => tab.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at] });
const lift = (tab: ChromeTab) => tab.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

/** Ways to swipe 50px toward the row's start. */
const swipes = {
  /** As the test does it: each point as soon as Chrome has taken the last. */
  "all at once": (tab: ChromeTab, from: Point) => tab.touch([0, 12, 30, 50].map((by) => ({ x: from.x - by, y: from.y }))),
  /** A point every 16 ms, as a screen gives them, and lifted while it moves. */
  "like a finger": async (tab: ChromeTab, from: Point) => {
    await down(tab, from);
    for (let by = 5; by <= 50; by += 5) {
      await sleep(16);
      await move(tab, { x: from.x - by, y: from.y });
    }
    await sleep(16);
    await lift(tab);
  },
  /** The same, and lying still for 250 ms before it lifts. */
  "like a finger that stops first": async (tab: ChromeTab, from: Point) => {
    await down(tab, from);
    for (let by = 5; by <= 50; by += 5) {
      await sleep(16);
      await move(tab, { x: from.x - by, y: from.y });
    }
    await sleep(250);
    await lift(tab);
  },
  /** All at once, and lying still for 250 ms before it lifts. */
  "all at once, stopping first": async (tab: ChromeTab, from: Point) => {
    await down(tab, from);
    for (const by of [12, 30, 50]) await move(tab, { x: from.x - by, y: from.y });
    await sleep(250);
    await lift(tab);
  },
};
type Swipe = keyof typeof swipes;

// Another document counts as a click: a link was followed.
const clicks = async (tab: ChromeTab) => Number(await tab.run("window.__log ? (window.__clicks ?? 0) : -1").catch(() => -1));

/** Taps, and waits up to `ms` for a click. */
async function tap(tab: ChromeTab, at: Point, { holdMs = 0, ms = WAIT_MS } = {}): Promise<boolean> {
  const before = await clicks(tab);
  await tab.run(`(window.__put("TAP at ${at.x},${at.y}"), true)`);
  await down(tab, at);
  if (holdMs) await sleep(holdMs);
  await lift(tab);
  for (const until = Date.now() + ms; Date.now() < until; await sleep(50)) if ((await clicks(tab)) !== before) return true;
  return false;
}

const logOf = async (tab: ChromeTab) => ((await tab.run("window.__log ?? ['another document']").catch(() => ["no answer"])) as string[]).join("\n    ");

/** Runs `once` `times` times, prints each, and never fails. */
async function repeat(name: string, times: number, once: (n: number) => Promise<{ clicked: boolean; said: string }>) {
  const results: string[] = [];
  for (let n = 1; n <= times; n += 1) {
    try {
      const { clicked, said } = await once(n);
      results.push(clicked ? "click" : "NO CLICK");
      say(`${clicked ? "click   " : "NO CLICK"} ${name}, run ${n}: ${said}`);
    } catch (error) {
      results.push("error");
      say(`ERROR    ${name}, run ${n}: ${String((error as Error).message).split("\n")[0]}`);
    }
  }
  const line = `${results.filter((one) => one === "click").length} of ${times}  ${name}${results.includes("error") ? `  (${results.filter((one) => one === "error").length} errors)` : ""}`;
  summary.push(line);
  say(`== ${line}`);
}

async function home(browser: Chrome): Promise<ChromeTab> {
  const tab = await browser.newTab();
  await tab.setCookies(app.base, user.jar);
  await tab.emulate({ touch: true, reducedMotion: false });
  await tab.open(`${app.base}/`, { until: SHOWS_TITLE });
  await tab.run(LISTEN);
  return tab;
}

async function swipeOpen(tab: ChromeTab, swipe: Swipe): Promise<Row> {
  const from = (await tab.run(WATCH)) as Point;
  await swipes[swipe](tab, from);
  await tab.waitFor("window.__row.open && window.__row.settled", "the swiped row to open and settle");
  return { ...from, delete: (await tab.run(middle(DELETE))) as Point, link: (await tab.run(middle(OTHER_LINK))) as Point };
}

type Case = { name: string; times?: number; swipe?: Swipe | null; waitMs?: number; on?: "delete" | "link"; holdMs?: number; again?: boolean; plain?: boolean };

const CASES: Case[] = [
  { name: "app: tap on the Delete at once after settling", times: 6 },
  { name: "app: the same, 300 ms later", waitMs: 300 },
  { name: "app: the same, 1 s later", waitMs: 1_000 },
  { name: "app: the same, 3 s later", waitMs: 3_000 },
  { name: "app: tap on the Delete held for 80 ms", holdMs: 80 },
  { name: "app: tap on another row's link at once after settling", on: "link" },
  { name: "app: a second tap on the Delete, when the first gave no click", again: true, times: 5 },
  { name: "app: no swipe, tap on a row's link", swipe: null, on: "link" },
  { name: "app: swiped like a finger, then a tap on the Delete at once", swipe: "like a finger", times: 5 },
  { name: "app: swiped like a finger, then a tap on the Delete held for 80 ms", swipe: "like a finger", holdMs: 80, times: 5 },
  { name: "app: swiped like a finger that stops first, then a tap at once", swipe: "like a finger that stops first" },
  { name: "app: swiped all at once, stopping first, then a tap at once", swipe: "all at once, stopping first" },
  { name: "app: tap at once, in a Chrome without the mouse settings", plain: true },
];

describe("a tap after a swipe, on the app", () => {
  it.each(CASES)("$name", async ({ name, times = 3, swipe = "all at once", waitMs = 0, on = "delete", holdMs = 0, again = false, plain = false }) => {
    await repeat(name, times, async () => {
      const tab = await home(plain ? plainChrome : chrome);
      const at = swipe ? (await swipeOpen(tab, swipe))[on] : ((await tab.run(middle(OTHER_LINK))) as Point);
      if (waitMs) await sleep(waitMs);
      if (!again) {
        const clicked = await tap(tab, at, { holdMs });
        return { clicked, said: `dialogs open ${await tab.run(`document.querySelectorAll("dialog[open]").length`).catch(() => "?")}\n    ${await logOf(tab)}` };
      }
      const first = await tap(tab, at, { ms: 500 });
      if (first) return { clicked: true, said: "the FIRST tap already gave a click" };
      return { clicked: await tap(tab, at), said: `after a first tap with no click\n    ${await logOf(tab)}` };
    });
  }, 150_000);
});

// No app and none of its scripts: a strip that can be swiped, with a button at its end.
const STRIP = (touchAction: string, capture: boolean) => `(() => {
  document.body.style.margin = "0";
  document.body.innerHTML = '<div id="strip" style="touch-action:${touchAction};height:100px;background:#ddd;position:relative"><button id="end" style="position:absolute;right:0;top:0;width:88px;height:100px">End</button></div><button id="other" style="width:88px;height:60px">Other</button>';
  if (${capture}) document.getElementById("strip").addEventListener("pointermove", (event) => event.currentTarget.setPointerCapture(event.pointerId));
  return true;
})()`;

async function blank(touchAction: string, capture = false): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.emulate({ touch: true, reducedMotion: false });
  await tab.run(STRIP(touchAction, capture));
  await tab.run(LISTEN);
  return tab;
}

const BLANK: { name: string; touchAction: string; capture?: boolean; swipe: Swipe | null; waitMs?: number; on?: string }[] = [
  { name: "blank page: no swipe, tap", touchAction: "pan-y", swipe: null },
  { name: "blank page, pan-y: swiped all at once, tap 300 ms later", touchAction: "pan-y", swipe: "all at once", waitMs: 300 },
  { name: "blank page, pan-y with pointer capture: swiped all at once, tap 300 ms later", touchAction: "pan-y", capture: true, swipe: "all at once", waitMs: 300 },
  { name: "blank page, pan-y with pointer capture: swiped like a finger, tap 300 ms later", touchAction: "pan-y", capture: true, swipe: "like a finger", waitMs: 300 },
  { name: "blank page, pan-y with pointer capture: all at once, stopping first, tap 300 ms later", touchAction: "pan-y", capture: true, swipe: "all at once, stopping first", waitMs: 300 },
  { name: "blank page, pan-y with pointer capture: swiped all at once, tap 1 s later", touchAction: "pan-y", capture: true, swipe: "all at once", waitMs: 1_000 },
  { name: "blank page, touch-action auto: swiped all at once, tap 300 ms later", touchAction: "auto", swipe: "all at once", waitMs: 300 },
  { name: "blank page, pan-y: swiped all at once, tap on a button outside the strip 300 ms later", touchAction: "pan-y", swipe: "all at once", waitMs: 300, on: "other" },
];

describe("a tap after a swipe, on a page without the app", () => {
  it.each(BLANK)("$name", async ({ name, touchAction, capture, swipe, waitMs = 0, on = "end" }) => {
    await repeat(name, 3, async () => {
      const tab = await blank(touchAction, capture);
      if (swipe) await swipes[swipe](tab, { x: 400, y: 50 });
      if (waitMs) await sleep(waitMs);
      const clicked = await tap(tab, (await tab.run(middle(`document.getElementById(${JSON.stringify(on)})`))) as Point);
      return { clicked, said: `\n    ${await logOf(tab)}` };
    });
  }, 60_000);
});

// What Chrome itself makes of the touches: the gestures in its own trace.
describe("Chrome's gestures", () => {
  it.each(["app", "blank page"])("on the %s, swiped all at once and then tapped", async (where) => {
    try {
      const tab = where === "app" ? await home(chrome) : await blank("pan-y", true);
      await tab.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordUntilFull", includedCategories: ["input", "input.scrolling", "benchmark", "latencyInfo", "disabled-by-default-input", "ui"] } });
      const at = where === "app" ? (await swipeOpen(tab, "all at once")).delete : await swipes["all at once"](tab, { x: 400, y: 50 }).then(async () => (await tab.run(middle(`document.getElementById("end")`))) as Point);
      if (where !== "app") await sleep(300);
      const clicked = await tap(tab, at);
      await tab.send("Tracing.end");
      await sleep(2_500);
      type Traced = { name: string; ts: number; ph: string; args?: unknown };
      const traced = tab.events().filter(({ method }) => method === "Tracing.dataCollected").flatMap(({ params }) => (params as { value: Traced[] }).value).sort((a, b) => a.ts - b.ts);
      const start = traced.find(({ ts }) => ts > 0)?.ts ?? 0;
      // Each gesture's way from the finger to the page, without the timing records and the moves.
      const seen = traced
        .map((one) => ({ ...one, said: `${one.name} ${JSON.stringify(one.args ?? {})}` }))
        .filter(({ said }) => /gesture|tap|fling|suppress|OnTouchEvent|mouse/i.test(said) && !/latency|TouchMove|Action::MOVE|InitGestureDetectors|LatencyInfo|histogram/i.test(said) && (!/GestureScrollUpdate/.test(said) || said.startsWith("RenderInputRouter::ForwardGestureEvent")) && !/^FlingController::ObserveAndMaybeConsumeGestureEvent/.test(said))
        .map(({ ts, said }) => `${Math.round((ts - start) / 1000)}ms ${said.slice(0, 200)}`);
      say(`TRACE on the ${where}: ${clicked ? "click" : "NO CLICK"}, ${traced.length} events, ${seen.length} about touches\n    ${[...new Set(seen)].slice(0, 700).join("\n    ")}`);
    } catch (error) {
      say(`TRACE on the ${where} failed: ${String((error as Error).message).split("\n")[0]}`);
    }
  }, 60_000);
});
