import { request } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Two parts of look A, in Chrome with the built app's styles, in light and
// dark (docs/DESIGN.md, A5):
// - the guide's AI note (USE-316), on the empty home and on `/guide`: it sits
//   on an `accent-tint` block with 10px corners, all its words at least 4.5 to
//   1 on it, its icon centred on the first line of its heading, and at
//   390x844 the first way's button still shows without scrolling, clear of
//   the floating Save button;
// - the guide's buttons (USE-380), on both: 52px tall around one line, and at
//   least 8px between their words and their top and bottom edges when a
//   label runs to more;
// - search's reason line (USE-317): a 16px magnifier, hidden from screen
//   readers, centred on the first line of the words, which wrap beside it,
//   4px below the metadata, at least 4.5 to 1.
// Both at 320px too, at 100% and 200% text: nothing scrolls sideways or is
// cut off. Needs `pnpm build`, the local stack, and Google Chrome or Chromium
// (README, "Checks").

// The first way has a button on every iPhone; on Android only once Chrome offers to install, which a test can't make it do.
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";
const TINT = { light: "rgb(228, 238, 233)", dark: "rgb(36, 53, 47)" } as const;
type Theme = keyof typeof TINT;
// A made-up word, only in the note of the one item saved.
const WORD = "Zephyrquill";

let app: BuiltApp;
let chrome: Chrome;
let empty: SessionUser;
let finder: SessionUser;

/** A link with a note, saved through the app, so that its words are stored and search finds it. "Don't analyze", so its title stays its address. */
function capture(who: SessionUser): Promise<number> {
  const body = JSON.stringify({ kind: "link", url: "https://guide-and-reason.invalid/a-page", note: `${WORD} in a note`, skipAi: true });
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

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that what is saved here opens, and with a privacy policy, whose link is part of the note.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, PRIVACY_URL: "https://example.com/privacy" });
  const owners = [await createUserWithData("guide-empty"), await createUserWithData("reason-line")];
  for (const owner of owners) {
    const { error } = await admin.from("items").delete().eq("user_id", owner.id);
    if (error) throw new Error(`empty the library: ${error.message}`);
  }
  empty = await signIn(owners[0], { secure: true });
  finder = await signIn(owners[1], { secure: true });
  expect(await capture(finder)).toBe(201);
  await parkQueuedJobs(...owners);
  chrome = await launchChrome();
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  for (const account of [empty, finder]) if (account) await deleteUser(account);
});

/** WCAG's contrast of two colours, each as `rgb(r, g, b)`. */
function contrast(one: string, other: string): number {
  const light = (color: string) => {
    const [r, g, b] = color.match(/\d+/g)!.map((part) => {
      const value = Number(part) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [high, low] = [light(one), light(other)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

/** An iPhone's tab, signed in as `who`, showing `path` once `until` holds. */
async function phone(who: SessionUser, theme: Theme, path: string, until: string): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setUserAgentOverride", { userAgent: IPHONE });
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  // A phone's touch screen, on a computer with a mouse too: with a mouse, each row keeps 68px at its end for its Delete.
  await tab.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await sized(tab, 390, 844);
  await tab.setCookies(app.base, who.jar);
  await tab.open(`${app.base}${path}`, { until });
  return tab;
}

const sized = (tab: ChromeTab, width: number, height: number) => tab.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });

/** The root text at `percent`, once the app's fonts have loaded and a frame has been drawn. */
const textAt = (tab: ChromeTab, percent: number) =>
  tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))))`);

// How far the page scrolls sideways, and the words that run past the box they are in. Words hidden from view, and a title cut at two lines on purpose, are left out.
const SPILLS = `(() => {
  const past = [];
  const walker = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement;
    if (parent.closest(".sr-only, [aria-hidden=true], dialog, li .truncate, li a[href^='/items/']") || !parent.checkVisibility()) continue;
    const box = parent.closest("p, h1, h2, h3, a, button").getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    if ([...range.getClientRects()].some((line) => line.right > box.right + 0.5 || line.right > innerWidth + 0.5)) past.push(walker.currentNode.data);
  }
  return { sideways: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth, past };
})()`;

/** Nothing scrolls sideways or is cut off on a 320px phone, at 100% and at 200% text. */
async function fitsNarrow(tab: ChromeTab) {
  await sized(tab, 320, 640);
  for (const percent of [100, 200]) {
    await textAt(tab, percent);
    expect(await tab.run(SPILLS), `${percent}% text`).toEqual({ sideways: 0, past: [] });
  }
}

const NOTE = `[...document.querySelectorAll("main h2, main h3")].find((h) => h.textContent === "What's sent to an AI provider")`;
const TOKEN_LINK = `[...document.querySelectorAll('main li a')].find((a) => a.textContent.trim() === "Set up a capture token" && a.checkVisibility())`;

const GUIDE = `(() => {
  const heading = ${NOTE};
  const block = heading.parentElement.parentElement;
  const style = getComputedStyle(block);
  const color = (element) => getComputedStyle(element).color;
  const way = ${TOKEN_LINK}.getBoundingClientRect();
  const save = [...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === "Save" && b.checkVisibility())?.getBoundingClientRect();
  return {
    fill: style.backgroundColor, corner: style.borderTopLeftRadius, padding: style.padding,
    words: [color(heading), color(heading.nextElementSibling), ...[...block.querySelectorAll("a")].map(color)],
    icon: color(block.querySelector("svg")), link: color(block.querySelector("a")),
    above: block.getBoundingClientRect().top - block.previousElementSibling.getBoundingClientRect().bottom,
    below: block.nextElementSibling.getBoundingClientRect().top - block.getBoundingClientRect().bottom,
    scrolled: scrollY, wayBottom: way.bottom, screen: innerHeight,
    underSave: Boolean(save) && way.bottom > save.top && way.top < save.bottom && way.right > save.left,
  };
})()`;

// The note's icon: its size, and how far its middle is from the middle of the heading's first line.
const NOTE_ICON = `(() => {
  const heading = ${NOTE};
  const mark = heading.parentElement.parentElement.querySelector("svg").getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(heading);
  const [first] = range.getClientRects();
  return { size: [mark.width, mark.height], offCentre: Math.abs((mark.top + mark.bottom) / 2 - (first.top + first.bottom) / 2) };
})()`;

/** The note's icon is 16px and centred on the heading's first line. */
async function iconCentred(tab: ChromeTab, at: string) {
  const icon = (await tab.run(NOTE_ICON)) as { size: number[]; offCentre: number };
  expect(icon.size, at).toEqual([16, 16]);
  expect(icon.offCentre, `the icon from the middle of the first line, ${at}`).toBeLessThanOrEqual(1);
}

// Each way's button: its height, its label's lines, and the room between its words and its top and bottom edges, inside the 1px line.
const WAY_BUTTONS = `[...document.querySelectorAll("main li a, main li button")].filter((one) => one.checkVisibility()).map((one) => {
  const range = document.createRange();
  range.selectNodeContents(one.lastChild);
  const lines = [...range.getClientRects()];
  const box = one.getBoundingClientRect();
  return {
    label: one.textContent.trim(), height: box.height, lines: new Set(lines.map((line) => Math.round(line.top))).size,
    room: Math.min(Math.min(...lines.map((line) => line.top)) - (box.top + one.clientTop), box.bottom - one.clientTop - Math.max(...lines.map((line) => line.bottom))),
  };
})`;
type WayButton = { label: string; height: number; lines: number; room: number };

describe.each([
  ["light", "/"],
  ["dark", "/"],
  ["light", "/guide"],
  ["dark", "/guide"],
] as const)("the guide's AI note, in %s, on %s", (theme, path) => {
  it("sits on the green tint, readable, with the first way's button on the first screen, and fits a narrow phone", async () => {
    const tab = await phone(empty, theme, path, `Boolean(${NOTE}) && Boolean(${TOKEN_LINK})`);
    await textAt(tab, 100);
    const guide = (await tab.run(GUIDE)) as { fill: string; corner: string; padding: string; words: string[]; icon: string; link: string; above: number; below: number; scrolled: number; wayBottom: number; screen: number; underSave: boolean };
    expect(guide).toMatchObject({ fill: TINT[theme], corner: "10px", padding: "16px", icon: guide.link, scrolled: 0, screen: 844, underSave: false });
    expect([guide.above, guide.below].map(Math.round)).toEqual([20, 24]);
    // The heading, the sentences and both links.
    expect(guide.words).toHaveLength(4);
    for (const color of guide.words) expect(contrast(color, guide.fill)).toBeGreaterThanOrEqual(4.5);
    expect(guide.wayBottom).toBeLessThanOrEqual(844);
    await iconCentred(tab, "at 390px and 100% text");
    const labels = path === "/" ? ["Set up a capture token", "Save something", "Import screenshots"] : ["Set up a capture token", "Import screenshots"];
    const ways = (await tab.run(WAY_BUTTONS)) as WayButton[];
    expect(ways.map(({ label, height, lines }) => ({ label, height, lines }))).toEqual(labels.map((label) => ({ label, height: 52, lines: 1 })));
    await fitsNarrow(tab);
    // Still at 320px and 200%.
    await iconCentred(tab, "at 320px and 200% text");
    const large = (await tab.run(WAY_BUTTONS)) as WayButton[];
    expect(large.map(({ label }) => label)).toEqual(labels);
    // The one that outgrows the button's minimum height.
    expect(large[0].lines).toBe(3);
    for (const { label, room } of large) expect(room, `"${label}": from its words to its edge`).toBeGreaterThanOrEqual(8);
  });
});

const REASON = `[...document.querySelectorAll("main li p")].find((p) => p.textContent === "Found in your note" && p.checkVisibility())`;

const REASON_LINE = `(() => {
  const reason = ${REASON};
  const icon = reason.querySelector("svg");
  const mark = icon.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(reason.lastChild);
  const lines = [...range.getClientRects()];
  return {
    hidden: icon.getAttribute("aria-hidden"), size: [mark.width, mark.height],
    offCentre: Math.abs((mark.top + mark.bottom) / 2 - (lines[0].top + lines[0].bottom) / 2),
    gap: lines[0].left - mark.right, lines: lines.length, beside: lines.every((line) => Math.abs(line.left - lines[0].left) < 1),
    below: reason.getBoundingClientRect().top - reason.previousElementSibling.getBoundingClientRect().bottom,
    color: getComputedStyle(reason).color, iconColor: getComputedStyle(icon).color, page: getComputedStyle(document.body).backgroundColor,
  };
})()`;
type ReasonLine = { hidden: string; size: number[]; offCentre: number; gap: number; lines: number; beside: boolean; below: number; color: string; iconColor: string; page: string };

describe.each(["light", "dark"] as const)("search's reason line, in %s", (theme) => {
  it("has the magnifier beside its first line, reads apart from the metadata, and wraps on a narrow phone", async () => {
    const tab = await phone(finder, theme, "/", `Boolean(document.querySelector('main li a[href^="/items/"]'))`);
    await tab.run(`(document.getElementById("search-box").focus(), true)`);
    await tab.send("Input.insertText", { text: WORD });
    await tab.waitFor(`Boolean(${REASON})`, "the result with its reason line");
    await textAt(tab, 100);
    const line = (await tab.run(REASON_LINE)) as ReasonLine;
    expect(line).toMatchObject({ hidden: "true", size: [16, 16], lines: 1, iconColor: line.color });
    expect([line.gap, line.below].map(Math.round)).toEqual([6, 4]);
    expect(line.offCentre).toBeLessThanOrEqual(1);
    expect(contrast(line.color, line.page)).toBeGreaterThanOrEqual(4.5);

    await fitsNarrow(tab);
    // Still at 320px and 200%: the words wrap beside the magnifier, which keeps its size and its place on the first line.
    const wrapped = (await tab.run(REASON_LINE)) as ReasonLine;
    expect(wrapped).toMatchObject({ size: [16, 16], beside: true });
    expect(wrapped.lines).toBeGreaterThan(1);
    expect(wrapped.offCentre).toBeLessThanOrEqual(1);
  });
});
