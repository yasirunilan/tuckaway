import { request } from "node:http";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it } from "vitest";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedContent, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The item page's first frame at a tap (USE-313, decision 236; docs/DESIGN.md,
// A5 "Item page, first frame"), in Chrome with the built app, on a 320px
// phone with touch:
// - 20 touches on rows that scroll or press long ask for the page's empty
//   frame once, 2 requests, and read no item, count nothing and open nothing;
// - with the frame kept and the answer held, a tap draws the row's heading
//   within HEADING_FRAMES frames, none of them held back, less than LATE_MS
//   after the tap, and the answer keeps the same words in place, with the
//   router's announcement made once;
// - with the frame kept, moment 9's band (USE-312) crosses the first frame's
//   three bars and never its heading, and at the answer everything but the
//   heading fades in over 100ms, while the heading stays fully drawn; with
//   "Remove animations" on, the bars stay still and the page shows at once;
// - with the answer sent 100 ms after the first frame, with reduced motion
//   and in a browser without changes between pages, the whole page shows as
//   soon as the answer is in, with the heading in every frame between:
//   React would hold an item that replaced the boundary's fallback until
//   300 ms after it showed;
// - with the page change running (USE-310, A6 moment 1), the change ends
//   within two frames of its arriving page's 180ms, and the rest of the page is
//   drawn as it ends, within 80 ms of the later of that and the answer (S3);
// - a key or a touch that ends the change early ends that wait with it;
// - a tap 50 ms after the touch, before the frame has come, is no later
//   than a tap with no frame, and both draw the row's heading over the
//   loading shape first, never the title bar;
// - a press by keyboard makes no touch and asks for nothing;
// - search results do the same as home's rows;
// - a reload, a typed address and Forward show today's loading state.
// The router's requests are watched, and its answers held, in the page's own
// fetch, which the router calls for each. Needs `pnpm build`, the local
// stack, and Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const ROW_COUNT = 25;
// Two digits, so that no title is part of another.
const TITLE = (n: number) => `Made-up frame title ${String(n).padStart(2, "0")}`;
const WORD = "Quillframe";
const FOUND = 3;
const BASE = Date.parse("2026-12-05T12:00:00Z");
const PAGE_TITLE = "Saved item · Tuckaway";
// `--ease-arrive` in src/app/globals.css, as Chrome gives it.
const ARRIVE = "cubic-bezier(0.2, 0, 0, 1)";

let app: BuiltApp;
let chrome: Chrome;
let owner: SessionUser;
let finder: SessionUser;

/** One note saved through the app, as the add sheet saves it: its words are stored then, so that search finds it. */
function capture(who: SessionUser, note: string): Promise<number> {
  const body = JSON.stringify({ kind: "note", note, skipAi: true });
  return new Promise((resolve, reject) => {
    const url = new URL("/api/capture", app.base);
    const headers = { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), cookie: cookieHeader(who.jar), origin: app.base, "sec-fetch-site": "same-origin" };
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, method: "POST", headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** One GET of the page at `pathname`, as a typed address or a reload asks for it. */
function getPage(who: SessionUser, pathname: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, app.base);
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, method: "GET", headers: { cookie: cookieHeader(who.jar) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the items
  // sealed here open there and their titles are drawn.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  const listOwner = await createUserWithData("frame-touch");
  const finderOwner = await createUserWithData("frame-touch-search");
  for (const account of [listOwner, finderOwner]) {
    const { error } = await admin.from("items").delete().eq("user_id", account.id);
    if (error) throw new Error(`empty the library: ${error.message}`);
  }
  owner = await signIn(listOwner, { secure: true });
  finder = await signIn(finderOwner, { secure: true });
  // Captured first: rows put in by the admin client count toward the day's saves.
  for (let n = 1; n <= FOUND; n++) expect(await capture(finder, `${WORD} note ${n}`)).toBe(201);
  for (let n = 1; n <= ROW_COUNT; n++) {
    const item = await sealedItem({ user_id: listOwner.id, kind: "note", user_note: `The note's own words ${n}`, status: "ready", skip_ai: false, created_at: new Date(BASE - n * 1000).toISOString() });
    const saved = await admin.from("items").insert(item);
    if (saved.error) throw new Error(`note ${n}: ${saved.error.message}`);
    // An AI title on an analysed item: only `correct_item` may write the owner's title.
    const titled = await admin.from("item_content").insert(await sealedContent({ user_id: listOwner.id, item_id: item.id, title: TITLE(n) }));
    if (titled.error) throw new Error(`title ${n}: ${titled.error.message}`);
  }
  // The insert makes an analysed item wait, whatever it names: the client
  // never chooses the status. Finished here, as the worker would finish them,
  // so home has no waiting row to ask about (USE-336).
  const ready = await admin.from("items").update({ status: "ready" }).eq("user_id", listOwner.id);
  if (ready.error) throw new Error(`ready: ${ready.error.message}`);
  await parkQueuedJobs(listOwner, finderOwner);
}, 180_000);

afterAll(async () => {
  app?.stop();
  await sql.end();
  for (const account of [owner, finder]) if (account) await deleteUser(account);
});

// A Chrome for each case: with the display asleep, headless Chrome stops
// drawing frames, and answering touch input, about a minute after it starts.
beforeEach(async () => {
  chrome = await launchChrome();
});

afterEach(async () => {
  await chrome?.close();
});

const ROWS = `[...document.querySelectorAll('main li a[href^="/items/"]')].filter((a) => a.checkVisibility())`;

// The router's requests for an item's address, in the page's own fetch: what
// was asked for at a touch (`next-router-prefetch: 1`), what each answer was,
// and, while held, those still waiting. Also when the last touch and click
// came, and any refusal by the page's policy.
const WATCH = `(() => {
  const frame = { asks: [], answers: [], held: [], csp: [], touchedAt: null, clickedAt: null };
  window.__frame = frame;
  const original = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    const headers = new Headers(init && init.headers);
    if (!url.pathname.startsWith("/items/") || headers.get("rsc") !== "1") return original(input, init);
    const ask = headers.get("next-router-prefetch") === "1";
    const segment = headers.get("next-router-segment-prefetch");
    const send = () =>
      original(input, init).then((response) => {
        if (ask) response.clone().text().then((text) => frame.answers.push({ path: url.pathname, segment, status: response.status, cacheControl: response.headers.get("cache-control"), text }));
        else if (window.__timeAnswer) response.clone().arrayBuffer().then(() => (frame.answerInAt = performance.now()), () => {});
        return response;
      });
    if (ask) frame.asks.push({ path: url.pathname, segment });
    const hold = ask ? window.__holdAsks : window.__holdAnswer;
    return hold ? new Promise((done) => frame.held.push(() => done(send()))) : send();
  };
  document.addEventListener("securitypolicyviolation", (event) => frame.csp.push(event.violatedDirective));
  document.addEventListener("pointerdown", () => (frame.touchedAt = performance.now()), true);
  document.addEventListener("click", () => (frame.clickedAt = performance.now()), true);
  return true;
})()`;

// From now on, each heading the item page draws, whether it can take focus,
// and when; when the loading shape or the page was first drawn; and what the
// router's announcer says.
const WATCH_PAGE = `(() => {
  const frame = window.__frame;
  frame.headings = [];
  frame.shownAt = null;
  frame.announced = [];
  const look = () => {
    const now = performance.now();
    const h1 = [...document.querySelectorAll("main section > h1, main article h1")].find((h) => h.checkVisibility());
    const busy = [...document.querySelectorAll('main [aria-busy="true"]')].find((e) => e.checkVisibility());
    if ((h1 || busy) && frame.shownAt === null) frame.shownAt = now;
    if (h1) {
      const seen = { text: h1.textContent, focusable: h1.hasAttribute("tabindex") };
      const last = frame.headings[frame.headings.length - 1];
      if (!last || last.text !== seen.text || last.focusable !== seen.focusable) frame.headings.push({ ...seen, at: now });
    }
    const announcer = document.querySelector("next-route-announcer")?.shadowRoot?.childNodes[0];
    const said = announcer?.textContent ?? "";
    if (said && frame.announced[frame.announced.length - 1] !== said) frame.announced.push(said);
  };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  return true;
})()`;

// Each animation frame from now until the whole page has been drawn: the
// item page's heading then on screen, if any, and whether it is the page's
// own.
const SAMPLE_FRAMES = `(() => {
  const frame = window.__frame;
  frame.samples = [];
  const until = performance.now() + 10000;
  const sample = () => {
    const h1 = [...document.querySelectorAll("main section > h1, main article h1")].find((h) => h.checkVisibility());
    const whole = Boolean(h1 && h1.getAttribute("tabindex") === "-1");
    frame.samples.push({ at: performance.now(), text: h1 ? h1.textContent : null, whole });
    if (!whole && performance.now() < until) requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  return true;
})()`;

// Each animation frame the page begins from now until the item page's first
// heading is drawn. A heading that waits, for the server's answer or for a
// timer, lets frames go by; a slow computer runs the same work in longer
// frames, and only a few more (USE-350).
const COUNT_FRAMES = `(() => {
  const frame = window.__frame;
  frame.frames = [];
  const until = performance.now() + 10000;
  const tick = () => {
    frame.frames.push(performance.now());
    if (frame.headings.length === 0 && performance.now() < until) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
})()`;

// "At once" at the tap (USE-313): nothing waits between the tap and the row's
// heading, so the heading is in the page before the tap's fifth frame has
// begun. It was 50 ms by the clock, which a busy runner went past with nothing
// waiting: 65.7 and 50.1 ms on CI (USE-350). A slower computer lets one more
// frame begin while React builds the page: with Chrome's CPU slowed 4 times,
// every tap had 2 frames; slowed 6 times, 23 taps of 40 had 3. The fourth is
// room for a runner slower than that; a 200 ms timer lets 13 go by.
const HEADING_FRAMES = 4;
// Work that holds a frame back lets no frames go by, so no frame between the
// tap and the heading lasts this long. The longest with the CPU slowed 6
// times was 41 ms; 200 ms of work in the first frame's render made one of 203
// to 206 ms.
const HELD_FRAME_MS = 150;
// Nor may shorter holds add up: two frames of 120 ms of work each passed both
// limits above, with the heading a quarter of a second after the tap
// (USE-354). However the work is split, the heading comes sooner than this.
// The slowest tap measured took 76 ms, with the CPU slowed 8 times.
const LATE_MS = 200;

/** When the item page's first heading `read` came after the tap: in frames begun between the two, the longest of those frames, and in ms. */
function headingAfterTap(read: string) {
  return `(() => {
    const frame = window.__frame;
    const heading = frame.headings.find((h) => h.text === ${JSON.stringify(read)});
    const marks = [frame.clickedAt, ...frame.frames.filter((at) => at > frame.clickedAt && at < heading.at), heading.at];
    const tenths = (ms) => Math.round(ms * 10) / 10;
    return {
      frames: marks.length - 2,
      longest: tenths(Math.max(...marks.slice(1).map((at, n) => at - marks[n]))),
      ms: tenths(heading.at - frame.clickedAt),
    };
  })()`;
}

// The whole page: the page's own heading, which can take focus from script.
const WHOLE_PAGE = `[...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility() && h.getAttribute("tabindex") === "-1")`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A tab the size of a 320px phone with a touch screen, signed in as `who`,
 * showing home's rows, with the router watched. With `reduce`, it asks for
 * reduced motion; with `noChanges`, it is a browser that can't play changes
 * between pages.
 */
async function phoneHome(who: SessionUser, rows = ROW_COUNT, options: { reduce?: boolean; noChanges?: boolean } = {}): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  if (options.reduce) await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  if (options.noChanges) await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete Document.prototype.startViewTransition;" });
  await tab.setCookies(app.base, who.jar);
  const report = await tab.open(`${app.base}/`, { until: `${ROWS}.length >= ${rows}` });
  expect([...report.events, ...report.issues]).toEqual([]);
  await tab.run(WATCH);
  return tab;
}

/** The address of the row titled `title`. */
async function rowTitled(tab: ChromeTab, title: string): Promise<string> {
  const href = await tab.run(`${ROWS}.find((a) => a.textContent.includes(${JSON.stringify(title)}))?.getAttribute("href") ?? null`);
  expect(href).toMatch(/^\/items\/[0-9a-f-]{36}$/);
  return String(href);
}

/** Where to touch the row at `href`, once it is in the middle of the screen. */
async function pointOf(tab: ChromeTab, href: string): Promise<{ x: number; y: number }> {
  return (await tab.run(`(() => {
    const link = ${ROWS}.find((a) => a.getAttribute("href") === ${JSON.stringify(href)});
    link.scrollIntoView({ block: "center", behavior: "instant" });
    const box = link.getBoundingClientRect();
    return { x: Math.round(box.left + Math.min(box.width / 2, 120)), y: Math.round(box.top + box.height / 2) };
  })()`)) as { x: number; y: number };
}

type Gesture = "scroll" | "long-press" | "tap" | "late-tap";

/** Once the page has stopped moving: a tap on a page still coasting from a scroll only stops it, and opens nothing. */
async function settled(tab: ChromeTab) {
  let last: number | null = null;
  for (let poll = 0; poll < 50; poll++) {
    const now = Number(await tab.run("window.scrollY"));
    if (now === last) return;
    last = now;
    await sleep(200);
  }
  throw new Error("the page was still scrolling after 10 seconds");
}

/** A finger on the row at `href`: a scroll up the page, a long press, a tap, or a tap held 50 ms. */
async function touch(tab: ChromeTab, href: string, gesture: Gesture) {
  await settled(tab);
  const { x, y } = await pointOf(tab, href);
  if (gesture === "long-press") {
    // A held touch sent as touch events is a click in headless Chrome. Its own
    // gesture is a long press as on a phone: the link's menu, and no click.
    await tab.send("Input.synthesizeTapGesture", { x, y, duration: 900, tapCount: 1, gestureSourceType: "touch" });
    return;
  }
  await tab.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  if (gesture === "scroll") {
    for (let step = 1; step <= 6; step++) {
      await tab.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - step * 25 }] });
      await sleep(16);
    }
  }
  if (gesture === "late-tap") await sleep(50);
  await tab.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** The account's request counts, kind by kind. */
async function counts(who: { id: string }) {
  return [...(await sql`select kind, day_count, minute_count from private.request_counts where user_id = ${who.id} order by kind`)];
}

const sentSince = (tab: ChromeTab, since: number) => tab.requests().slice(since).map((sent) => ({ method: sent.method, pathname: new URL(sent.url).pathname }));
const ITEM_DATA = /^\/api\/items\/[0-9a-f-]{36}(\/.*)?$/;

/** What the router asked for at the touches, once both of its answers have come. */
async function askedFor(tab: ChromeTab) {
  await tab.waitFor(`window.__frame.answers.length >= window.__frame.asks.length && window.__frame.asks.length > 0`, "the empty frame's answers");
  return (await tab.run(`window.__frame.asks`)) as { path: string; segment: string | null }[];
}

/**
 * That the item page's first drawing held the row's heading `read`, and not
 * the title bar before it (docs/DESIGN.md, A5). With no frame kept, the page
 * is first drawn from the server's answer: over the loading shape, or, when
 * that answer already holds the item, as the whole page at once.
 */
async function headingDrawnFirst(tab: ChromeTab, read: string) {
  const first = (await tab.run(`({ heading: window.__frame.headings[0] ?? null, shownAt: window.__frame.shownAt })`)) as { heading: { text: string; focusable: boolean; at: number } | null; shownAt: number | null };
  expect(first.heading?.text).toBe(read);
  expect(first.heading?.at).toBe(first.shownAt);
}

it("asks for the empty frame once, in 2 requests, for 20 touches that scroll or press long, and reads, counts and opens nothing", async () => {
  const tab = await phoneHome(owner);
  const before = await counts(owner);
  const since = tab.requests().length;
  const hrefs: string[] = [];
  for (let n = 1; n <= 10; n++) hrefs.push(await rowTitled(tab, TITLE(n)));
  for (let n = 0; n < 20; n++) await touch(tab, hrefs[n % hrefs.length], n % 4 === 3 ? "long-press" : "scroll");
  await sleep(1500);

  expect(await tab.run("location.pathname")).toBe("/");
  const asks = await askedFor(tab);
  expect(asks).toHaveLength(2);
  expect(asks.map((ask) => ask.path)).toEqual([hrefs[0], hrefs[0]]);
  expect(asks.map((ask) => ask.segment)).toContain("/_tree");
  // The browser's own record agrees: only those 2 went to an item's address, and no item was read.
  const sent = sentSince(tab, since);
  expect(sent.filter(({ pathname }) => pathname.startsWith("/items/"))).toHaveLength(2);
  expect(sent.filter(({ pathname }) => ITEM_DATA.test(pathname))).toEqual([]);
  expect(await counts(owner)).toEqual(before);
  expect(await tab.run("window.__frame.csp")).toEqual([]);
}, 60_000);

it("draws the tapped row's heading by the tap's fifth frame with the frame kept, and the answer keeps it in place, announced once", async () => {
  const tab = await phoneHome(owner);
  const href = await rowTitled(tab, TITLE(3));
  await touch(tab, href, "scroll");
  await askedFor(tab);
  await tab.run(`(window.__holdAnswer = true, ${WATCH_PAGE}, ${COUNT_FRAMES})`);
  await touch(tab, href, "tap");
  await tab.waitFor(`location.pathname === ${JSON.stringify(href)}`, "the tap's step to the item's address");
  const read = `Note: ${TITLE(3)}`;
  await tab.waitFor(`window.__frame.headings.some((h) => h.text === ${JSON.stringify(read)})`, "the first frame's heading");
  const drawn = (await tab.run(headingAfterTap(read))) as { frames: number; longest: number; ms: number };
  const said = `the heading came ${drawn.ms} ms after the tap, ${drawn.frames} frames in, the longest ${drawn.longest} ms`;
  expect(drawn.frames, said).toBeLessThanOrEqual(HEADING_FRAMES);
  expect(drawn.longest, said).toBeLessThan(HELD_FRAME_MS);
  expect(drawn.ms, said).toBeLessThan(LATE_MS);
  const first = (await tab.run(`(() => {
    const frame = window.__frame;
    const heading = frame.headings.find((h) => h.text === ${JSON.stringify(read)});
    return { focusable: heading.focusable, loading: [...document.querySelectorAll('main [role="status"]')].some((s) => s.textContent === "Loading this item…"), held: frame.held.length, path: location.pathname };
  })()`)) as { focusable: boolean; loading: boolean; held: number; path: string };
  expect(first).toMatchObject({ focusable: false, loading: true, path: href });
  expect(first.held).toBeGreaterThan(0);

  await tab.run(`(window.__holdAnswer = false, window.__frame.held.splice(0).forEach((go) => go()), true)`);
  await tab.waitFor(`[...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility() && h.getAttribute("tabindex") === "-1")`, "the item page");
  await sleep(500);
  const after = (await tab.run(`({ headings: window.__frame.headings.map((h) => ({ text: h.text, focusable: h.focusable })), announced: window.__frame.announced, focused: document.activeElement === document.body, csp: window.__frame.csp })`)) as {
    headings: { text: string; focusable: boolean }[];
    announced: string[];
    focused: boolean;
    csp: string[];
  };
  // The same words throughout: the first frame's, then the page's own, which can take focus from script.
  expect(after.headings).toEqual([
    { text: read, focusable: false },
    { text: read, focusable: true },
  ]);
  expect(after.announced).toEqual([PAGE_TITLE]);
  expect(after.focused).toBe(true);
  expect(after.csp).toEqual([]);
});

// Look A's moment 9 (USE-312; docs/DESIGN.md, A5 and A6) on the first frame.
it("with the frame kept, the band crosses the first frame's three bars and never its heading, and at the answer all but the heading fades in over 100ms", async () => {
  const tab = await phoneHome(owner);
  const href = await rowTitled(tab, TITLE(11));
  await touch(tab, href, "scroll");
  await askedFor(tab);
  await tab.run(`(window.__holdAnswer = true, ${WATCH_PAGE})`);
  await touch(tab, href, "tap");
  const read = `Note: ${TITLE(11)}`;
  await tab.waitFor(`window.__frame.headings.some((h) => h.text === ${JSON.stringify(read)})`, "the first frame's heading");
  // The change between pages that drew it ends on its own (USE-310): its animations are on the document's root, around the heading.
  await tab.waitFor(`!document.activeViewTransition && !document.getAnimations().some((a) => a.effect?.pseudoElement?.startsWith("::view-transition"))`, "the change to end");
  const band = (await tab.run(`(() => {
    const h1 = document.querySelector("main section > h1");
    const around = [];
    for (let element = h1; element; element = element.parentElement) around.push(element);
    const bands = document.getAnimations().filter((a) => a.animationName === "loading-band");
    return {
      heading: h1.textContent,
      bars: document.querySelectorAll("main .loading-bar").length,
      bands: bands.map((a) => ({ busy: a.effect.target.matches('[aria-busy="true"] .loading-bar'), on: a.effect.pseudoElement, delay: a.effect.getTiming().delay, ms: a.effect.getTiming().duration, forever: a.effect.getTiming().iterations === Infinity })),
      onHeading: around.some((element) => element.classList.contains("loading-bar") || document.getAnimations().some((a) => a.effect?.target === element)),
    };
  })()`)) as { heading: string; bars: number; bands: { busy: boolean; on: string; delay: number; ms: number; forever: boolean }[]; onHeading: boolean };
  // The metadata bar and the two below it, each with its own band, which waits 300ms; nothing on the heading or around it.
  expect(band).toEqual({ heading: read, bars: 3, bands: Array.from({ length: 3 }, () => ({ busy: true, on: "::after", delay: 300, ms: 1600, forever: true })), onHeading: false });

  // The page's animations at a hundredth of their speed, so that the fade is read while under way.
  await tab.send("Animation.enable");
  await tab.send("Animation.setPlaybackRate", { playbackRate: 0.01 });
  await tab.run(`(window.__holdAnswer = false, window.__frame.held.splice(0).forEach((go) => go()), true)`);
  await tab.waitFor(WHOLE_PAGE, "the item page");
  const arrived = (await tab.run(`(() => {
    // A change React may play as it draws the answer, slowed with the rest, is ended as a touch would.
    document.activeViewTransition?.skipTransition();
    const article = document.querySelector("main article");
    const header = article.querySelector(":scope > header");
    const h1 = header.querySelector(":scope > h1");
    // What the page drew under the heading: the header's other lines, and the
    // rest of the article. A closed sheet isn't drawn, so it has nothing to fade.
    const parts = [...[...header.children].filter((part) => part !== h1), ...[...article.children].filter((part) => part !== header)].filter((part) => part.checkVisibility());
    const fades = document.getAnimations().filter((a) => a.animationName === "fade-in" && !a.effect.pseudoElement);
    for (const a of fades) {
      a.pause();
      a.currentTime = 0;
    }
    const around = [];
    for (let element = h1; element; element = element.parentElement) around.push(element);
    return {
      parts: parts.map((part) => ({ fades: fades.filter((a) => a.effect.target === part).map((a) => ({ ms: a.effect.getTiming().duration, delay: a.effect.getTiming().delay, easing: a.effect.getKeyframes()[0].easing })), opacity: getComputedStyle(part).opacity })),
      others: fades.filter((a) => !parts.includes(a.effect.target)).length,
      heading: { text: h1.textContent, opacity: around.map((element) => getComputedStyle(element).opacity) },
    };
  })()`)) as { parts: { fades: { ms: number; delay: number; easing: string }[]; opacity: string }[]; others: number; heading: { text: string; opacity: string[] } };
  // The metadata line, the edit button, the status region, the note and Delete at least.
  expect(arrived.parts.length).toBeGreaterThanOrEqual(4);
  for (const part of arrived.parts) expect(part).toEqual({ fades: [{ ms: 100, delay: 0, easing: ARRIVE }], opacity: "0" });
  expect(arrived.others).toBe(0);
  // Held at the fade's start, the heading and everything around it are fully drawn.
  expect(arrived.heading.text).toBe(read);
  expect(arrived.heading.opacity.filter((opacity) => opacity !== "1")).toEqual([]);

  // Once played, the fade's class goes, so a page shown again doesn't fade again.
  await tab.run(`(document.getAnimations().filter((a) => a.animationName === "fade-in").forEach((a) => a.finish()), true)`);
  await tab.waitFor(`document.querySelector("main .item-arrive") === null && document.querySelector("main article") !== null`, "the fade's class to go");
});

it('with "Remove animations" on and the frame kept, the first frame\'s bars stay still, and at the answer the whole page shows at once', async () => {
  const tab = await phoneHome(owner);
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const href = await rowTitled(tab, TITLE(12));
  await touch(tab, href, "scroll");
  await askedFor(tab);
  await tab.run(`(window.__holdAnswer = true, ${WATCH_PAGE})`);
  await touch(tab, href, "tap");
  const read = `Note: ${TITLE(12)}`;
  await tab.waitFor(`window.__frame.headings.some((h) => h.text === ${JSON.stringify(read)})`, "the first frame's heading");
  const still = (await tab.run(`(() => {
    const bars = [...document.querySelectorAll('main [aria-busy="true"] .loading-bar')];
    return {
      heading: document.querySelector("main section > h1").textContent,
      bars: bars.length,
      moving: document.getAnimations().filter((a) => a.animationName === "loading-band" || a.animationName === "fade-in").map((a) => a.animationName),
      at: bars.map((bar) => getComputedStyle(bar, "::after").translate),
    };
  })()`)) as { heading: string; bars: number; moving: string[]; at: string[] };
  // Each band stays off its bar's left end, and no band or fade runs.
  expect(still).toEqual({ heading: read, bars: 3, moving: [], at: ["-100%", "-100%", "-100%"] });

  await tab.run(`(window.__holdAnswer = false, window.__frame.held.splice(0).forEach((go) => go()), true)`);
  await tab.waitFor(WHOLE_PAGE, "the item page");
  const shown = (await tab.run(`(() => {
    const article = document.querySelector("main article");
    const header = article.querySelector(":scope > header");
    const h1 = header.querySelector(":scope > h1");
    const parts = [...[...header.children].filter((part) => part !== h1), ...[...article.children].filter((part) => part !== header)].filter((part) => part.checkVisibility());
    return { heading: h1.textContent, parts: parts.length, fades: document.getAnimations().filter((a) => a.animationName === "fade-in").length, opacity: parts.map((part) => getComputedStyle(part).opacity) };
  })()`)) as { heading: string; parts: number; fades: number; opacity: string[] };
  expect(shown.heading).toBe(read);
  expect(shown.parts).toBeGreaterThanOrEqual(4);
  expect(shown.fades).toBe(0);
  expect(shown.opacity.filter((opacity) => opacity !== "1")).toEqual([]);
  // No fade to play, so its class goes as the page is drawn.
  await tab.waitFor(`document.querySelector("main .item-arrive") === null && document.querySelector("main article") !== null`, "the fade's class to go");
});

// One frame at 60 a second.
const FRAME = 1000 / 60;

// From now on, when each change between pages is ready and when it ends.
const WATCH_CHANGES = `(() => {
  window.__frame.changes = [];
  if (window.__changesWatched || !document.startViewTransition) return true;
  window.__changesWatched = true;
  const start = document.startViewTransition.bind(document);
  document.startViewTransition = (...given) => {
    const transition = start(...given);
    const change = { readyAt: null, endedAt: null };
    window.__frame.changes.push(change);
    transition.ready.then(() => (change.readyAt = performance.now()), () => {});
    const ended = () => (change.endedAt = performance.now());
    transition.finished.then(ended, ended);
    return transition;
  };
  return true;
})()`;

/** One timed tap, all in ms after its first frame. */
type Timed = {
  read: string;
  releasedAfter: number;
  headings: { text: string; focusable: boolean }[];
  answerIn: number;
  whole: number;
  touchToWhole: number;
  changeReady: number | null;
  changeEnd: number | null;
  endedBy: number | null;
  between: (string | null)[];
};

/** The item page once, so that the taps timed are not the server's first. */
async function firstItemPage(tab: ChromeTab) {
  const before = await rowTitled(tab, TITLE(7));
  await touch(tab, before, "tap");
  await tab.waitFor(`location.pathname === ${JSON.stringify(before)} && ${WHOLE_PAGE}`, "the first item page");
}

/**
 * Back to home, then a tap on the row titled TITLE(n), with the item's
 * answer held and sent `release` ms after the first frame. The server reads
 * the item only once the answer is sent. With `end`, a key or a touch on the
 * heading `end.at` ms after the first frame ends a change still running.
 */
async function timedTap(tab: ChromeTab, n: number, release: number, end?: { by: "key" | "touch"; at: number }): Promise<Timed> {
  await tab.run(`(history.back(), true)`);
  await tab.waitFor(`location.pathname === "/" && ${ROWS}.length >= ${ROW_COUNT}`, "home shown again");
  const href = await rowTitled(tab, TITLE(n));
  await touch(tab, href, "scroll");
  await askedFor(tab);
  await tab.run(`(window.__holdAnswer = true, window.__timeAnswer = true, window.__frame.answerInAt = undefined, window.__frame.endedByAt = undefined, ${WATCH_PAGE}, ${SAMPLE_FRAMES}, ${WATCH_CHANGES})`);
  await touch(tab, href, "tap");
  const read = `Note: ${TITLE(n)}`;
  await tab.waitFor(`window.__frame.headings.some((h) => h.text === ${JSON.stringify(read)})`, "the first frame's heading");
  // Timed in the page.
  const releasedAfter = Number(
    await tab.run(`new Promise((done) => {
      const frame = window.__frame;
      frame.firstAt = frame.headings.find((h) => h.text === ${JSON.stringify(read)}).at;
      frame.tapAt = frame.touchedAt;
      if (${end ? "true" : "false"}) {
        const mark = () => { if (frame.endedByAt === undefined) frame.endedByAt = performance.now(); };
        document.addEventListener("keydown", mark, { capture: true, once: true });
        document.addEventListener("pointerdown", mark, { capture: true, once: true });
      }
      // A timer's wait is whole milliseconds, so it can end a fraction early.
      const release = () => {
        const left = frame.firstAt + ${release} - performance.now();
        if (left > 0) return setTimeout(release, Math.ceil(left));
        frame.releasedAt = performance.now();
        window.__holdAnswer = false;
        frame.held.splice(0).forEach((go) => go());
        done(frame.releasedAt - frame.firstAt);
      };
      release();
    })`),
  );
  if (end) {
    await tab.run(`new Promise((done) => setTimeout(() => done(true), Math.max(0, Math.ceil(window.__frame.firstAt + ${end.at} - performance.now()))))`);
    if (end.by === "key") {
      await tab.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
      await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
    } else {
      const at = (await tab.run(`(() => { const box = [...document.querySelectorAll("main section > h1")].find((h) => h.checkVisibility()).getBoundingClientRect(); return { x: Math.round(box.left + 8), y: Math.round(box.top + box.height / 2) }; })()`)) as { x: number; y: number };
      await tab.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
      await tab.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
  }
  await tab.waitFor(`location.pathname === ${JSON.stringify(href)} && ${WHOLE_PAGE}`, "the item page");
  await tab.waitFor(`window.__frame.answerInAt !== undefined`, "the item page's answer, all in");
  await sleep(300);
  const seen = (await tab.run(`(() => {
    const frame = window.__frame;
    const whole = frame.headings.find((h) => h.focusable);
    const [change] = frame.changes;
    const after = (at) => (at === null || at === undefined ? null : at - frame.firstAt);
    return {
      headings: frame.headings.map((h) => ({ text: h.text, focusable: h.focusable })),
      answerIn: frame.answerInAt - frame.firstAt,
      whole: whole.at - frame.firstAt,
      touchToWhole: whole.at - frame.tapAt,
      changeReady: after(change?.readyAt),
      changeEnd: after(change?.endedAt),
      endedBy: after(frame.endedByAt),
      between: frame.samples.filter((s) => s.at >= frame.firstAt && s.at <= whole.at).map((s) => s.text),
    };
  })()`)) as Omit<Timed, "read" | "releasedAfter">;
  return { read, releasedAfter, ...seen };
}

const timings = (runs: Timed[]) => JSON.stringify(runs.map(({ releasedAfter, answerIn, changeReady, changeEnd, endedBy, whole, touchToWhole }) => ({ releasedAfter, answerIn, changeReady, changeEnd, endedBy, whole, touchToWhole })));

/** The same words throughout: the first frame's, then the page's own; and never a frame without them. */
function expectHeadingThroughout(run: Timed) {
  expect(run.headings).toEqual([
    { text: run.read, focusable: false },
    { text: run.read, focusable: true },
  ]);
  // About 6 frames at 60 a second, or more.
  expect(run.between.length).toBeGreaterThanOrEqual(3);
  expect(run.between.filter((text) => text !== run.read)).toEqual([]);
}

it("with reduced motion, and in a browser without page changes, shows the whole page as soon as its answer is in, when that answer is sent 100 ms after the first frame, with the heading in every frame between", async () => {
  for (const way of ["reduced motion", "no page changes"] as const) {
    await chrome.close();
    chrome = await launchChrome();
    const tab = await phoneHome(owner, ROW_COUNT, way === "no page changes" ? { noChanges: true } : { reduce: true });
    expect(await tab.run(`"startViewTransition" in document`)).toBe(way === "reduced motion");
    await firstItemPage(tab);
    const runs: Timed[] = [];
    // A run shows React's hold only when the answer is in by 200 ms after
    // the first frame, since a held item is let go at 300 ms: up to 4 runs,
    // until one is.
    for (const n of [6, 8, 9, 10]) {
      runs.push(await timedTap(tab, n, 100));
      if (runs.at(-1)!.answerIn <= 200) break;
    }
    const run = runs.at(-1)!;
    const numbers = `${way}: ${timings(runs)}`;
    expect(run.answerIn, `no run's answer was in by 200 ms after the first frame: ${numbers}`).toBeLessThanOrEqual(200);
    expect(run.releasedAfter).toBeGreaterThanOrEqual(100);
    expect(run.releasedAfter).toBeLessThan(130);
    expectHeadingThroughout(run);
    // Drawn as soon as its answer is in. An item held until 300 ms after the
    // first frame would come at least 100 ms after an answer in by 200 ms.
    expect(run.whole - run.answerIn, numbers).toBeLessThan(80);
  }
}, 120_000);

it("with a page change running, shows the whole page as the change ends, within 80 ms of the later of that and its answer, when the answer is sent 100 ms after the first frame, with the heading in every frame between", async () => {
  const tab = await phoneHome(owner);
  await firstItemPage(tab);
  const runs: Timed[] = [];
  // The case is an answer that is in while the change still runs: up to 4 runs, until one is.
  for (const n of [6, 8, 9, 10]) {
    runs.push(await timedTap(tab, n, 100));
    const { answerIn, changeEnd } = runs.at(-1)!;
    if (changeEnd !== null && answerIn < changeEnd) break;
  }
  const run = runs.at(-1)!;
  const numbers = timings(runs);
  expect(run.changeReady, `no change was ready: ${numbers}`).not.toBeNull();
  expect(run.changeEnd, `no change ended: ${numbers}`).not.toBeNull();
  expect(run.answerIn, `no run's answer was in while its change ran: ${numbers}`).toBeLessThan(run.changeEnd!);
  expect(run.releasedAfter).toBeGreaterThanOrEqual(100);
  expect(run.releasedAfter).toBeLessThan(130);
  expectHeadingThroughout(run);
  // The change ends as its arriving page's 180ms ends (docs/DESIGN.md, A6
  // moment 1), and the rest of the page is drawn as it ends, never part-way
  // through it (S3). Two frames past 180ms: the animations start on the frame
  // after the change is ready, and it ends on a frame after they do. The
  // browser's own 0.25s for the root would end it 257ms or more after ready.
  expect(run.changeEnd! - run.changeReady!, numbers).toBeLessThanOrEqual(180 + 2 * FRAME);
  expect(run.whole, numbers).toBeGreaterThanOrEqual(run.changeEnd!);
  expect(run.whole - Math.max(run.answerIn, run.changeEnd!), numbers).toBeLessThan(80);
}, 60_000);

it("ends the wait with the change: after a key or a touch that ends a change early, the whole page shows within 80 ms of the later of that and its answer", async () => {
  const tab = await phoneHome(owner);
  await firstItemPage(tab);
  for (const [n, by] of [
    [6, "key"],
    [8, "touch"],
  ] as const) {
    // The answer is sent 10 ms after the first frame, and the change ended 60 ms after it.
    const run = await timedTap(tab, n, 10, { by, at: 60 });
    const numbers = `${by}: ${timings([run])}`;
    expect(run.changeReady, numbers).not.toBeNull();
    expect(run.endedBy, numbers).not.toBeNull();
    // It came while the change ran, and ended it then.
    expect(run.endedBy!, numbers).toBeLessThan(run.changeReady! + 180);
    expect(run.changeEnd! - run.endedBy!, numbers).toBeLessThan(3 * FRAME);
    expectHeadingThroughout(run);
    // A change left to run would hold the rest of the page until about 180 ms after it was ready.
    expect(run.whole - Math.max(run.answerIn, run.endedBy!), numbers).toBeLessThan(80);
  }
}, 60_000);

it("opens no later with a tap 50 ms after the touch, before the frame has come, than with no frame at all", async () => {
  const late: number[] = [];
  const plain: number[] = [];
  for (let run = 0; run < 5; run++) {
    // A touch asks for the frame, which is held; the tap comes 50 ms later.
    const touched = await phoneHome(owner);
    const href = await rowTitled(touched, TITLE(5));
    await touched.run(`(window.__holdAsks = true, ${WATCH_PAGE})`);
    await touch(touched, href, "late-tap");
    await touched.waitFor(`window.__frame.shownAt !== null`, "the item page's first drawing after a late tap");
    late.push(Number(await touched.run(`window.__frame.shownAt - window.__frame.clickedAt`)));
    await headingDrawnFirst(touched, `Note: ${TITLE(5)}`);
    // Asked for, and still held: the frame never came.
    expect(await touched.run(`window.__frame.asks.length > 0 && window.__frame.answers.length === 0`)).toBe(true);

    // No touch, so no frame: a press by keyboard.
    const pressed = await phoneHome(owner);
    await pressed.run(WATCH_PAGE);
    await pressed.run(`(${ROWS}.find((a) => a.getAttribute("href") === ${JSON.stringify(href)}).focus(), true)`);
    await pressed.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await pressed.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await pressed.waitFor(`window.__frame.shownAt !== null`, "the item page's first drawing after a press by keyboard");
    plain.push(Number(await pressed.run(`window.__frame.shownAt - window.__frame.clickedAt`)));
    await headingDrawnFirst(pressed, `Note: ${TITLE(5)}`);
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  // Room for a busy machine; a router that waited for the held frame would be seconds late.
  expect(median(late)).toBeLessThanOrEqual(median(plain) + 50);
}, 60_000);

it("asks for nothing on a press by keyboard, which makes no touch, and draws the row's heading first", async () => {
  const tab = await phoneHome(owner);
  const href = await rowTitled(tab, TITLE(2));
  await tab.run(WATCH_PAGE);
  await tab.run(`(${ROWS}.find((a) => a.getAttribute("href") === ${JSON.stringify(href)}).focus(), true)`);
  await tab.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await tab.waitFor(`location.pathname === ${JSON.stringify(href)} && [...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility())`, "the item page");
  expect(await tab.run(`window.__frame.asks`)).toEqual([]);
  await headingDrawnFirst(tab, `Note: ${TITLE(2)}`);
});

it("does the same for search results: one ask for many touches, and the heading at the tap", async () => {
  const tab = await phoneHome(finder, FOUND);
  await tab.run(`(document.getElementById("search-box").focus(), true)`);
  await tab.send("Input.insertText", { text: WORD });
  await tab.waitFor(`${ROWS}.length === ${FOUND} && ${ROWS}.every((a) => a.textContent.includes(${JSON.stringify(WORD)}))`, "the search's results");
  const hrefs = (await tab.run(`${ROWS}.map((a) => a.getAttribute("href"))`)) as string[];
  for (let n = 0; n < 6; n++) await touch(tab, hrefs[n % hrefs.length], "scroll");
  const asks = await askedFor(tab);
  expect(asks).toHaveLength(2);
  expect(sentSince(tab, 0).filter(({ pathname }) => ITEM_DATA.test(pathname))).toEqual([]);

  await tab.run(`(window.__holdAnswer = true, ${WATCH_PAGE}, ${COUNT_FRAMES})`);
  await touch(tab, hrefs[1], "tap");
  // A captured note has no title: its heading is the kind's word, never its words.
  await tab.waitFor(`window.__frame.headings.length > 0`, "the first frame's heading");
  const first = (await tab.run(`window.__frame.headings[0]`)) as { text: string; focusable: boolean };
  expect(first).toMatchObject({ text: "Note: Note", focusable: false });
  const drawn = (await tab.run(headingAfterTap("Note: Note"))) as { frames: number; longest: number; ms: number };
  const said = `the heading came ${drawn.ms} ms after the tap, ${drawn.frames} frames in, the longest ${drawn.longest} ms`;
  expect(drawn.frames, said).toBeLessThanOrEqual(HEADING_FRAMES);
  expect(drawn.longest, said).toBeLessThan(HELD_FRAME_MS);
  expect(drawn.ms, said).toBeLessThan(LATE_MS);
  await tab.run(`(window.__holdAnswer = false, window.__frame.held.splice(0).forEach((go) => go()), true)`);
  await tab.waitFor(`[...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility() && h.getAttribute("tabindex") === "-1")`, "the item page");
  expect(await tab.run(`[...document.querySelectorAll("main article h1")].find((h) => h.checkVisibility()).textContent`)).toBe("Note: Note");
});

it("shows today's loading state on a reload, a typed address and Forward, with nothing handed over", async () => {
  const tab = await phoneHome(owner);
  const href = await rowTitled(tab, TITLE(4));
  // A reload or a typed address: the server's page holds the loading state with the title bar, and no heading.
  const page = await getPage(owner, href);
  expect(page).toContain('aria-busy="true"');
  expect(page).toContain("w-[70%]");
  expect(page).not.toMatch(/<section class="px-4 pt-6 md:px-0"><h1/);

  // Forward to the item after a tap and Back: no first frame's heading is drawn.
  await touch(tab, href, "tap");
  await tab.waitFor(`location.pathname === ${JSON.stringify(href)} && [...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility())`, "the item page");
  await tab.run(`(history.back(), true)`);
  await tab.waitFor(`location.pathname === "/" && ${ROWS}.length > 0`, "home shown again");
  await tab.run(WATCH_PAGE);
  await tab.run(`(history.forward(), true)`);
  await tab.waitFor(`location.pathname === ${JSON.stringify(href)} && [...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility())`, "the item page again");
  expect(await tab.run(`window.__frame.headings.filter((h) => !h.focusable)`)).toEqual([]);
});
