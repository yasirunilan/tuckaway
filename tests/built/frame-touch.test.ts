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
//   within 50 ms, and the answer keeps the same words in place, with the
//   router's announcement made once;
// - with the frame kept, moment 9's band (USE-312) crosses the first frame's
//   three bars and never its heading, and at the answer everything but the
//   heading fades in over 100ms, while the heading stays fully drawn; with
//   "Remove animations" on, the bars stay still and the page shows at once;
// - with the answer sent 100 ms after the first frame, the whole page shows
//   as soon as the answer is in, with the heading in every frame between:
//   React would hold an item that replaced the boundary's fallback until
//   300 ms after it showed;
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

// The whole page: the page's own heading, which can take focus from script.
const WHOLE_PAGE = `[...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility() && h.getAttribute("tabindex") === "-1")`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A tab the size of a 320px phone with a touch screen, signed in as `who`, showing home's rows, with the router watched. */
async function phoneHome(who: SessionUser, rows = ROW_COUNT): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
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

it("draws the tapped row's heading within 50 ms with the frame kept, and the answer keeps it in place, announced once", async () => {
  const tab = await phoneHome(owner);
  const href = await rowTitled(tab, TITLE(3));
  await touch(tab, href, "scroll");
  await askedFor(tab);
  await tab.run(`(window.__holdAnswer = true, ${WATCH_PAGE})`);
  await touch(tab, href, "tap");
  await tab.waitFor(`location.pathname === ${JSON.stringify(href)}`, "the tap's step to the item's address");
  const read = `Note: ${TITLE(3)}`;
  await tab.waitFor(`window.__frame.headings.some((h) => h.text === ${JSON.stringify(read)})`, "the first frame's heading");
  const first = (await tab.run(`(() => {
    const frame = window.__frame;
    const heading = frame.headings.find((h) => h.text === ${JSON.stringify(read)});
    return { after: heading.at - frame.clickedAt, focusable: heading.focusable, loading: [...document.querySelectorAll('main [role="status"]')].some((s) => s.textContent === "Loading this item…"), held: frame.held.length, path: location.pathname };
  })()`)) as { after: number; focusable: boolean; loading: boolean; held: number; path: string };
  expect(first.after).toBeLessThan(50);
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
    const article = document.querySelector("main article");
    const header = article.querySelector(":scope > header");
    const h1 = header.querySelector(":scope > h1");
    // What the page drew under the heading: the header's other lines, and the
    // rest of the article. A closed sheet isn't drawn, so it has nothing to fade.
    const parts = [...[...header.children].filter((part) => part !== h1), ...[...article.children].filter((part) => part !== header)].filter((part) => part.checkVisibility());
    const fades = document.getAnimations().filter((a) => a.animationName === "fade-in");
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

it("shows the whole page as soon as its answer is in, when that answer is sent 100 ms after the first frame, with the heading in every frame between", async () => {
  const tab = await phoneHome(owner);
  // One item page first, so that the ones timed are not the server's first.
  const before = await rowTitled(tab, TITLE(7));
  await touch(tab, before, "tap");
  await tab.waitFor(`location.pathname === ${JSON.stringify(before)} && ${WHOLE_PAGE}`, "the first item page");

  type Seen = { read: string; releasedAfter: number; headings: { text: string; focusable: boolean }[]; answerIn: number | null; wholeAfterAnswer: number; touchToWhole: number; between: (string | null)[] };
  const runs: Seen[] = [];
  // The server reads the item only once the answer is sent. A run shows
  // React's hold only when the answer is in by 200 ms after the first frame,
  // since a held item is let go at 300 ms: up to 4 runs, until one is.
  for (const n of [6, 8, 9, 10]) {
    await tab.run(`(history.back(), true)`);
    await tab.waitFor(`location.pathname === "/" && ${ROWS}.length >= ${ROW_COUNT}`, "home shown again");
    const href = await rowTitled(tab, TITLE(n));
    await touch(tab, href, "scroll");
    await askedFor(tab);
    await tab.run(`(window.__holdAnswer = true, window.__timeAnswer = true, window.__frame.answerInAt = undefined, ${WATCH_PAGE}, ${SAMPLE_FRAMES})`);
    await touch(tab, href, "tap");
    const read = `Note: ${TITLE(n)}`;
    await tab.waitFor(`window.__frame.headings.some((h) => h.text === ${JSON.stringify(read)})`, "the first frame's heading");
    // Timed in the page: the answer is sent 100 ms after the first frame.
    const releasedAfter = Number(
      await tab.run(`new Promise((done) => {
        const frame = window.__frame;
        frame.firstAt = frame.headings.find((h) => h.text === ${JSON.stringify(read)}).at;
        // A timer's wait is whole milliseconds, so it can end a fraction early.
        const release = () => {
          const left = frame.firstAt + 100 - performance.now();
          if (left > 0) return setTimeout(release, Math.ceil(left));
          frame.releasedAt = performance.now();
          window.__holdAnswer = false;
          frame.held.splice(0).forEach((go) => go());
          done(frame.releasedAt - frame.firstAt);
        };
        release();
      })`),
    );
    await tab.waitFor(`location.pathname === ${JSON.stringify(href)} && ${WHOLE_PAGE}`, "the item page");
    await tab.waitFor(`window.__frame.answerInAt !== undefined`, "the item page's answer, all in");
    await sleep(300);
    const seen = (await tab.run(`(() => {
      const frame = window.__frame;
      const whole = frame.headings.find((h) => h.focusable);
      return {
        headings: frame.headings.map((h) => ({ text: h.text, focusable: h.focusable })),
        answerIn: frame.answerInAt - frame.firstAt,
        wholeAfterAnswer: whole.at - frame.answerInAt,
        touchToWhole: whole.at - frame.touchedAt,
        between: frame.samples.filter((s) => s.at >= frame.firstAt && s.at <= whole.at).map((s) => s.text),
      };
    })()`)) as Omit<Seen, "read" | "releasedAfter">;
    runs.push({ read, releasedAfter, ...seen });
    if (seen.answerIn !== null && seen.answerIn <= 200) break;
  }

  const run = runs[runs.length - 1];
  const numbers = JSON.stringify(runs.map(({ releasedAfter, answerIn, wholeAfterAnswer, touchToWhole }) => ({ releasedAfter, answerIn, wholeAfterAnswer, touchToWhole })));
  expect(run.answerIn, `no run's answer was in by 200 ms after the first frame: ${numbers}`).toBeLessThanOrEqual(200);
  expect(run.releasedAfter).toBeGreaterThanOrEqual(100);
  expect(run.releasedAfter).toBeLessThan(130);
  expect(run.headings).toEqual([
    { text: run.read, focusable: false },
    { text: run.read, focusable: true },
  ]);
  // Drawn as soon as its answer is in. An item held until 300 ms after the
  // first frame would come at least 100 ms after an answer in by 200 ms.
  expect(run.wholeAfterAnswer, numbers).toBeLessThan(80);
  // About 6 frames at 60 a second; never one without the heading.
  expect(run.between.length).toBeGreaterThanOrEqual(3);
  expect(run.between.filter((text) => text !== run.read)).toEqual([]);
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

  await tab.run(`(window.__holdAnswer = true, ${WATCH_PAGE})`);
  await touch(tab, hrefs[1], "tap");
  // A captured note has no title: its heading is the kind's word, never its words.
  await tab.waitFor(`window.__frame.headings.length > 0`, "the first frame's heading");
  const first = (await tab.run(`({ heading: window.__frame.headings[0], after: window.__frame.headings[0].at - window.__frame.clickedAt })`)) as { heading: { text: string; focusable: boolean }; after: number };
  expect(first.heading).toMatchObject({ text: "Note: Note", focusable: false });
  expect(first.after).toBeLessThan(50);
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
