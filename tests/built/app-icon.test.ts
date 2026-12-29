import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { UNREADABLE_TITLE } from "@/lib/items/summary";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { readPng, type Png } from "./png";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The app icon beside the name (USE-315; docs/DESIGN.md, A3's "Top bar" and
// A5's "Sign-in, and the steps that share its header"), and the wordmark's
// focus ring (USE-273), in Chrome with the built app's styles, on a 320 by
// 640 phone at 100% and 200% text, in light and dark:
// - on every page with the top bar, the home link starts with the 32px app
//   icon, 10px (0.625rem) before the word and centred on its line, green in
//   both themes; home's "Settings" starts with a 20px gear in the word's
//   colour, 8px (0.5rem) before it; neither icon is in the accessibility
//   tree, and the two links keep their names;
// - the home link's focus ring, reached by Tab, shows whole, around the icon
//   and the word, by its place on the screen and by its pixels in a
//   screenshot: at 200% text home's action has a line of its own, and the
//   ring's top edge would be cut without the room above the bar's lines;
// - nothing in the bar runs off the screen, and the action is beside the
//   home link at 100% text, and below it when they don't fit;
// - sign-in, its code step and "Create an account" start with the 48px app
//   icon, 6rem from the top, the wordmark 1rem below it and the tagline
//   0.5rem below that, all at the same place on each step.
// 200% text is the root at 200%, as the design's renders were made. The pages
// with the top bar are drawn by an app with this run's made-up main key, so
// that home's rows and the item page are the account's saved items, not items
// that can't be read (USE-274). Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const SHARED = inject("builtApp");
const OPEN_SIGN_UPS = { SIGN_UPS: "open", TERMS_URL: "https://example.com/terms", PRIVACY_URL: "https://example.com/privacy", TERMS_VERSION: "2026-12-01" };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const SIZES = [100, 200] as const;
type Size = (typeof SIZES)[number];
// The app icon's own colours (docs/design/logo/icon.svg), in both themes.
const TILE = "rgb(47, 93, 80)";
const MARK = "rgb(250, 247, 242)";
// The focus ring's colour in each theme: `accent`.
const ACCENT: Record<Theme, string> = { light: "rgb(47, 93, 80)", dark: "rgb(143, 199, 180)" };
const NOTE = "Made-up note for the item page";
const HOME_LINK = `header a[aria-label="Tuckaway, home"]`;

let app: BuiltApp;
let open: BuiltApp;
let chrome: Chrome;
let user: SessionUser;
let item: string;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  open = await startBuiltApp(OPEN_SIGN_UPS);
  const made = await createUserWithData("app-icon");
  // One item, for its page's top bar.
  const { data, error } = await admin
    .from("items")
    .insert(await sealedItem({ user_id: made.id, kind: "note", user_note: NOTE, skip_ai: true }))
    .select("id")
    .single();
  if (error || !data) throw new Error(`the item: ${error?.message}`);
  item = data.id as string;
  await parkQueuedJobs(made);
  user = await signIn(made, { secure: true });
}, 90_000);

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
  open?.stop();
  if (user) await deleteUser(user);
});

/** A tab the size of a phone, in light, signed in unless `signedOut`. */
async function phone(signedOut = false): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await inTheme(tab, "light");
  if (!signedOut) await tab.setCookies(app.base, user.jar);
  return tab;
}

/** Turns the phone to `theme`, the page it shows included. */
async function inTheme(tab: ChromeTab, theme: Theme) {
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
}

/** The root text at `percent`, once the app's fonts have loaded. */
async function textAt(tab: ChromeTab, percent: Size) {
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
}

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };

type Bar = {
  dark: boolean;
  root: number;
  width: number;
  scrollWidth: number;
  link: Box;
  tile: Box;
  word: Box;
  tileFill: string;
  markFill: string;
  action: Box | null;
  settings: { gear: Box; word: Box; colour: string; stroke: string } | null;
  outside: string[];
};

// Boxes in the window, and the box around a link's words.
const BOXES = `
  const box = (element) => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const words = (element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const all = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      all.push(range.getBoundingClientRect());
    }
    const left = Math.min(...all.map((r) => r.left));
    const right = Math.max(...all.map((r) => r.right));
    const top = Math.min(...all.map((r) => r.top));
    const bottom = Math.max(...all.map((r) => r.bottom));
    return { left, right, top, bottom, width: right - left, height: bottom - top };
  };
`;

// The top bar as drawn: the home link, its icon and its word; the action, if
// any; home's Settings, its gear and its word; and anything in the bar that
// runs off the screen.
const BAR = `(() => {
  ${BOXES}
  const header = document.querySelector("header");
  const link = document.querySelector(${JSON.stringify(HOME_LINK)});
  const tile = link.querySelector("svg");
  const action = header.querySelector("div.ml-auto");
  // By its word: "Back" on Settings' own pages leads to /settings too.
  const settings = [...header.querySelectorAll("a")].find((link) => link.textContent.trim() === "Settings");
  const gear = settings ? settings.querySelector("svg") : null;
  const outside = [...header.querySelectorAll("*")]
    .filter((element) => element.checkVisibility())
    .filter((element) => { const r = element.getBoundingClientRect(); return r.width > 0 && (r.left < -0.5 || r.right > innerWidth + 0.5); })
    .map((element) => element.tagName.toLowerCase() + " " + element.textContent.trim().slice(0, 20));
  return {
    dark: matchMedia("(prefers-color-scheme: dark)").matches,
    root: parseFloat(getComputedStyle(document.documentElement).fontSize),
    width: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    link: box(link),
    tile: box(tile),
    word: words(link),
    tileFill: getComputedStyle(tile.querySelector("rect")).fill,
    markFill: getComputedStyle(tile.querySelector("path")).fill,
    action: action ? box(action) : null,
    settings: settings ? { gear: box(gear), word: words(settings), colour: getComputedStyle(settings).color, stroke: getComputedStyle(gear.querySelector("path")).stroke } : null,
    outside,
  };
})()`;

type Ring = { focusVisible: boolean; style: string; width: string; offset: string; colour: string; ring: Box };

// The focus ring of the element that has focus, when it is the home link: a
// 2px outline 2px outside it (FOCUS in src/components/button.tsx).
const RING = `(() => {
  const link = document.activeElement;
  if (!link || !link.matches(${JSON.stringify(HOME_LINK)})) return null;
  const style = getComputedStyle(link);
  const r = link.getBoundingClientRect();
  const out = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
  return {
    focusVisible: link.matches(":focus-visible"),
    style: style.outlineStyle,
    width: style.outlineWidth,
    offset: style.outlineOffset,
    colour: style.outlineColor,
    ring: { left: r.left - out, right: r.right + out, top: r.top - out, bottom: r.bottom + out, width: r.width + 2 * out, height: r.height + 2 * out },
  };
})()`;

/**
 * The edges of `ring` that `frame`, a screenshot of the window, has in
 * `colour`, both of their pixels thick, from end to end. An edge that
 * anything cuts, covers or clips is left out, wherever the page says the ring
 * is.
 */
function drawnEdges(frame: Png, ring: Box, colour: string): string[] {
  const wanted = colour.match(/\d+/g)!.map(Number);
  const has = (x: number, y: number) => x >= 0 && y >= 0 && x < frame.width && y < frame.height && frame.pixel(x, y).every((value, channel) => Math.abs(value - wanted[channel]) <= 2);
  // The whole pixels from `from` to `to`.
  const pixels = (from: number, to: number) => Array.from({ length: Math.ceil(to) - Math.floor(from) }, (_, n) => Math.floor(from) + n);
  // Chrome draws the ring on whole pixels, so an end may be one short of where the page puts it.
  const across = pixels(ring.left + 1, ring.right - 1);
  const down = pixels(ring.top + 1, ring.bottom - 1);
  const edges = {
    top: across.every((x) => pixels(ring.top, ring.top + 2).filter((y) => has(x, y)).length === 2),
    right: down.every((y) => pixels(ring.right - 2, ring.right).filter((x) => has(x, y)).length === 2),
    bottom: across.every((x) => pixels(ring.bottom - 2, ring.bottom).filter((y) => has(x, y)).length === 2),
    left: down.every((y) => pixels(ring.left, ring.left + 2).filter((x) => has(x, y)).length === 2),
  };
  return Object.entries(edges).flatMap(([edge, whole]) => (whole ? [edge] : []));
}

type AxNode = { ignored?: boolean; role?: { value: string }; name?: { value: string } };

/** What the accessibility tree has for the element `expression` finds: its role and name, or that it is left out. */
async function inTree(tab: ChromeTab, expression: string) {
  await tab.send("Accessibility.enable");
  const { result } = await tab.send<{ result: { objectId?: string } }>("Runtime.evaluate", { expression });
  if (!result.objectId) throw new Error(`nothing found by ${expression}`);
  const { nodes } = await tab.send<{ nodes: AxNode[] }>("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
  return nodes[0]?.ignored ? "left out" : `${nodes[0]?.role?.value} "${nodes[0]?.name?.value}"`;
}

const near = (actual: number, expected: number, within = 0.5) => Math.abs(actual - expected) <= within;
const middle = (box: Box) => (box.top + box.bottom) / 2;

describe("the top bar (USE-315, USE-273)", () => {
  // Every page with the top bar, and the action it has on the right.
  const PAGES: [string, () => string, "Settings" | "Back" | null][] = [
    ["home", () => "/", "Settings"],
    ["an item", () => `/items/${item}`, "Back"],
    ["a missing item", () => "/items/00000000-0000-4000-8000-000000000000", null],
    ["an address no route has", () => "/no-such-page", null],
    ["Settings", () => "/settings", "Back"],
    ["import", () => "/import", "Back"],
    ["export", () => "/export", "Back"],
    ["ways to save", () => "/guide", "Back"],
    ["delete account", () => "/delete-account", "Back"],
    ["the share page", () => "/share", null],
  ];

  it.each(PAGES)("on %s: the icon before the name, the ring whole, and nothing cut off, at 320px in both themes at 100% and 200% text", async (page, path, action) => {
    const tab = await phone();
    await tab.open(`${app.base}${path()}`, { until: `!!document.querySelector(${JSON.stringify(HOME_LINK)}) && document.fonts.status === "loaded"` });
    // The item page is the saved note's own, and home has its row: neither is drawn as an item that can't be read.
    if (path() === "/" || path() === `/items/${item}`) {
      await tab.waitFor(`document.body.innerText.includes(${JSON.stringify(NOTE)})`, `the saved note on ${page}`);
      expect(await tab.run(`document.body.innerText.includes(${JSON.stringify(UNREADABLE_TITLE)})`), `an item that can't be read, on ${page}`).toBe(false);
    }
    for (const theme of THEMES) {
      await inTheme(tab, theme);
      for (const size of SIZES) {
        const label = `${path()}, ${theme}, ${size}%`;
        await textAt(tab, size);
        // From the top of the page, with nothing focused, and Tab starting from there: from where focus last was.
        await tab.run(`(() => {
          document.body.tabIndex = -1;
          document.body.focus({ preventScroll: true });
          document.body.removeAttribute("tabindex");
          window.scrollTo({ top: 0, behavior: "instant" });
          return true;
        })()`);
        const bar = (await tab.run(BAR)) as Bar;
        expect([label, bar.dark, bar.root, bar.width]).toEqual([label, theme === "dark", size === 100 ? 16 : 32, 320]);

        // The icon: 32px at both sizes, its own green and paper in both themes,
        // 0.625rem before the word and centred on its line.
        expect([label, bar.tile.width, bar.tile.height, bar.tileFill, bar.markFill]).toEqual([label, 32, 32, TILE, MARK]);
        expect({ label, gap: bar.word.left - bar.tile.right }).toEqual({ label, gap: expect.closeTo(0.625 * bar.root, 0) });
        expect({ label, centred: near(middle(bar.tile), middle(bar.word), 1) }).toEqual({ label, centred: true });
        expect({ label, inLink: bar.tile.left >= bar.link.left && bar.word.right <= bar.link.right + 0.5 }).toEqual({ label, inLink: true });

        // Nothing runs off the screen.
        expect({ label, outside: bar.outside, scrollWidth: bar.scrollWidth <= 320, word: bar.word.right <= 320 }).toEqual({ label, outside: [], scrollWidth: true, word: true });
        expect({ label, hasAction: bar.action !== null }).toEqual({ label, hasAction: action !== null });
        if (bar.action) {
          const sameLine = bar.action.top < bar.link.bottom - 0.5;
          // Beside the home link, at least 0.75rem from it, or on a line of its own below it.
          expect({ label, clear: sameLine ? bar.action.left - bar.link.right >= 0.75 * bar.root - 0.5 : bar.action.top >= bar.link.bottom - 0.5 }).toEqual({ label, clear: true });
          if (size === 100) expect({ label, sameLine }).toEqual({ label, sameLine: true });
          if (action === "Settings" && size === 200) expect({ label, sameLine }).toEqual({ label, sameLine: false });
          // Still on the right.
          expect({ label, right: near(bar.action.right, 320 - bar.root) }).toEqual({ label, right: true });
        }

        // Home's Settings: the 20px gear at both sizes, in the word's colour, 0.5rem before it.
        if (action === "Settings") {
          const settings = bar.settings!;
          expect([label, settings.gear.width, settings.gear.height, settings.stroke]).toEqual([label, 20, 20, settings.colour]);
          expect({ label, gap: settings.word.left - settings.gear.right }).toEqual({ label, gap: expect.closeTo(0.5 * bar.root, 0) });
          expect({ label, centred: near(middle(settings.gear), middle(settings.word), 1) }).toEqual({ label, centred: true });
        } else {
          expect({ label, settings: bar.settings }).toEqual({ label, settings: null });
        }

        // The ring, on the page's first stop by Tab: whole on the screen, around the icon and the word.
        await tab.pressTab();
        const focused = (await tab.run(RING)) as Ring | null;
        expect({ label, reached: focused !== null }).toEqual({ label, reached: true });
        const { ring, ...drawn } = focused!;
        expect({ label, ...drawn }).toEqual({ label, focusVisible: true, style: "solid", width: "2px", offset: "2px", colour: ACCENT[theme] });
        expect({ label, top: ring.top >= 0, left: ring.left >= 0, right: ring.right <= 320 }).toEqual({ label, top: true, left: true, right: true });
        expect({ label, around: ring.left < bar.tile.left && ring.right > bar.word.right && ring.top < Math.min(bar.tile.top, bar.word.top) && ring.bottom > Math.max(bar.tile.bottom, bar.word.bottom) }).toEqual({ label, around: true });
        // And drawn whole: its place alone wouldn't show a ring that something clips.
        const { data } = await tab.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
        expect({ label, drawn: drawnEdges(readPng(Buffer.from(data, "base64")), ring, ACCENT[theme]) }).toEqual({ label, drawn: ["top", "right", "bottom", "left"] });
      }
    }

    // Only the names: the icons are left out of the accessibility tree.
    expect(await inTree(tab, `document.querySelector(${JSON.stringify(HOME_LINK)})`)).toBe('link "Tuckaway, home"');
    expect(await inTree(tab, `document.querySelector(${JSON.stringify(`${HOME_LINK} svg`)})`)).toBe("left out");
    if (action === "Settings") {
      expect(await inTree(tab, `document.querySelector('header a[href="/settings"]')`)).toBe('link "Settings"');
      expect(await inTree(tab, `document.querySelector('header a[href="/settings"] svg')`)).toBe("left out");
    }
  }, 60_000);
});

type Head = { dark: boolean; root: number; scrollWidth: number; tile: Box; wordmark: Box; tagline: Box; tileFill: string; markFill: string; words: string[] };

// Sign-in's header, in the page: each box is measured from the top of the
// page, not the window, so that a page scrolled to its form still compares.
const HEAD = `(() => {
  ${BOXES}
  const main = document.querySelector("main");
  const tile = main.querySelector(":scope > svg");
  const [wordmark, tagline] = [...main.querySelectorAll(":scope > p")];
  const inPage = (b) => ({ ...b, top: b.top + scrollY, bottom: b.bottom + scrollY });
  return {
    dark: matchMedia("(prefers-color-scheme: dark)").matches,
    root: parseFloat(getComputedStyle(document.documentElement).fontSize),
    scrollWidth: document.documentElement.scrollWidth,
    tile: inPage(box(tile)),
    wordmark: inPage(box(wordmark)),
    tagline: inPage(box(tagline)),
    tileFill: getComputedStyle(tile.querySelector("rect")).fill,
    markFill: getComputedStyle(tile.querySelector("path")).fill,
    words: [wordmark.textContent, tagline.textContent],
  };
})()`;

/** Sign-in's header as the page shows it, at each text size. */
async function headsOf(tab: ChromeTab): Promise<Record<Size, Head>> {
  const heads: Partial<Record<Size, Head>> = {};
  for (const size of SIZES) {
    await textAt(tab, size);
    heads[size] = (await tab.run(HEAD)) as Head;
  }
  return heads as Record<Size, Head>;
}

const headingIs = (heading: string) => `[...document.querySelectorAll("h1")].some((h) => h.textContent.trim() === ${JSON.stringify(heading)})`;

describe("sign-in's header (USE-315)", () => {
  it.each(THEMES)("in %s: the 48px icon 6rem from the top, the wordmark and the tagline under it, all at the same place on sign-in, its code step and Create an account, at 100% and 200% text", async (theme) => {
    const tab = await phone(true);
    await inTheme(tab, theme);
    await tab.open(`${SHARED}/sign-in`, { until: `${headingIs("Sign in")} && document.fonts.status === "loaded"` });
    const heads = await headsOf(tab);
    for (const size of SIZES) {
      const label = `${theme}, ${size}%`;
      const head = heads[size];
      expect([label, head.dark, head.root]).toEqual([label, theme === "dark", size === 100 ? 16 : 32]);
      expect([label, head.tile.width, head.tile.height, head.tileFill, head.markFill]).toEqual([label, 48, 48, TILE, MARK]);
      expect({ label, top: head.tile.top, left: head.tile.left }).toEqual({ label, top: expect.closeTo(6 * head.root, 0), left: expect.closeTo(1.5 * head.root, 0) });
      expect({ label, wordmark: head.wordmark.top - head.tile.bottom, tagline: head.tagline.top - head.wordmark.bottom }).toEqual({
        label,
        wordmark: expect.closeTo(head.root, 0),
        tagline: expect.closeTo(0.5 * head.root, 0),
      });
      expect({ label, scrollWidth: head.scrollWidth <= 320, words: head.words }).toEqual({ label, scrollWidth: true, words: ["Tuckaway", "Save it now, find it later."] });
    }
    expect(await inTree(tab, `document.querySelector("main > svg")`)).toBe("left out");

    // The code step, for an address with no account: the same screen as for one with an account.
    await tab.run(`document.getElementById("email").focus()`);
    await tab.send("Input.insertText", { text: `use-315-${theme}@example.com` });
    await tab.run(`[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Send code").click()`);
    await tab.waitFor(headingIs("Check your email"), "the code step");
    expect({ step: "code", heads: await headsOf(tab) }).toEqual({ step: "code", heads });

    await tab.open(`${open.base}/sign-in/create`, { until: `${headingIs("Create an account")} && document.fonts.status === "loaded"` });
    expect({ step: "create", heads: await headsOf(tab) }).toEqual({ step: "create", heads });
  }, 60_000);
});
