import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FIRST_WIDE } from "@/app/(app)/import/batch-view";
import { BUTTON_WIDTH } from "@/app/(app)/import/parts";
import { BUTTON_LINK } from "@/components/button";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Look A, moments 2 and 3, and S5 (USE-309; docs/DESIGN.md, A6), in Chrome
// with the built app's styles, on a 320px phone with touch, in light and dark:
// - on each page here, Chrome's own tap box is off on every control (S5), as
//   Tailwind's base styles turn it off for the page. Every enabled button,
//   and every link drawn as one, shows the app's press, and so does every row
//   that is a link to an item. A disabled or busy button shows none, and
//   nothing else shows one: a field or a link in a sentence shows what it
//   showed before;
// - pressed, a row fills with `sunken` at once and fades over 100ms with
//   `ease-leave`. A filled button turns `accent-hover`, an outlined, text or
//   icon button takes the `sunken` fill, a danger button its own darker red,
//   and every button shrinks to 98% over 100ms with `ease-arrive`. Nothing in
//   the layout moves. With reduced motion, a press changes colour only;
// - text on every pressed fill is at least 4.5 to 1, at 100% and 200% text,
//   and at 200% no pressed button's text is cut off;
// - a row held down is filled while it is held and opens its item when it is
//   let go; a quick tap fills it too, and opens it, as before. The floating
//   Save button, held, darkens and shrinks, and opens the sheet when let go,
//   with focus on its text box, as before.
// Each page's controls are pressed through DevTools' forced :active, which
// runs nothing. Chrome's own press, from a touch, marks a control and its
// ancestors pressed, so a row is forced along with its link. 200% text is the
// root at 200%, as the design's renders were made. Needs `pnpm build`, the
// local stack, and Google Chrome or Chromium (README, "Checks").

const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

let app: BuiltApp;
let user: SessionUser;
let emptyUser: SessionUser;
let noteId: string;
let linkId: string;

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the items
  // sealed here are drawn as saved items, with their titles, and with
  // "Continue with Google" on sign-in, which keeps Google's own press.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, GOOGLE_SIGN_IN: "on" });
  const owner = await createUserWithData("press-shows");
  const rows = [
    { kind: "note", user_note: "Made-up note, not analyzed", skip_ai: true },
    { kind: "note", user_note: "Made-up note that failed", skip_ai: false },
    // A link that led somewhere else: its page has the filled button and the outlined one.
    { kind: "link", source_url: "https://news.example/made-up", final_url: "https://news.example/made-up-moved", skip_ai: false },
  ];
  const ids: string[] = [];
  for (const row of rows) {
    const sealed = await sealedItem({ user_id: owner.id, ...row });
    const { error } = await admin.from("items").insert(sealed);
    if (error) throw new Error(`${row.kind}: ${error.message}`);
    ids.push(sealed.id);
  }
  await parkQueuedJobs(owner);
  // Saved as waiting, as every item is; one then failed, as a worker would leave it.
  const failed = await admin.from("items").update({ status: "failed" }).eq("id", ids[1]);
  if (failed.error) throw new Error(`failed note: ${failed.error.message}`);
  [noteId, , linkId] = ids;
  user = await signIn(owner, { secure: true });
  // An account with nothing saved, for the empty home's ways to save: the seeded items go.
  const empty = await createUserWithData("press-shows-empty");
  const emptied = await admin.from("items").delete().eq("user_id", empty.id);
  if (emptied.error) throw new Error(`empty account: ${emptied.error.message}`);
  emptyUser = await signIn(empty, { secure: true });
}, 120_000);

afterAll(async () => {
  app?.stop();
  if (user) await deleteUser(user);
  if (emptyUser) await deleteUser(emptyUser);
});

/** Light or dark, and reduced motion or not, as the phone's settings give them. */
async function media(tab: ChromeTab, theme: Theme, reducedMotion = false) {
  const features: { name: string; value: string }[] = [{ name: "prefers-color-scheme", value: theme }];
  if (reducedMotion) features.push({ name: "prefers-reduced-motion", value: "reduce" });
  await tab.send("Emulation.setEmulatedMedia", { features });
}

/**
 * Runs `body` on a 320px phone with touch, in `theme`, signed in as `who` or
 * signed out, in a Chrome started for this one case and closed after it. On
 * a Mac whose display was asleep, headless Chrome stopped drawing frames about
 * a minute after it started, in every tab, new ones too: from then on no
 * animation frame came, no transition moved and no touch was answered. A case
 * here takes seconds.
 */
async function onPhone(theme: Theme, who: SessionUser | null, body: (tab: ChromeTab) => Promise<void>) {
  const chrome = await launchChrome();
  try {
    const tab = await chrome.newTab();
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
    // Touch, as on a phone: the page has no hover, so a fill can only be the press.
    await tab.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await media(tab, theme);
    if (who) await tab.setCookies(app.base, who.jar);
    await body(tab);
  } finally {
    await chrome.close();
  }
}

async function wait(tab: ChromeTab, ms: number) {
  await tab.run(`new Promise((done) => setTimeout(() => done(true), ${ms}))`);
}

/** The root's text at `percent`, then two frames for the page to settle. */
async function textAt(tab: ChromeTab, percent: number) {
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
  await tab.run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
}

/** The middle of the element that `find` (an expression) gives, on screen. */
async function middleOf(tab: ChromeTab, find: string): Promise<{ x: number; y: number }> {
  return (await tab.run(`(() => { const e = ${find}; e.scrollIntoView({ block: "center", behavior: "instant" }); const box = e.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`)) as { x: number; y: number };
}

async function mouse(tab: ChromeTab, type: "mousePressed" | "mouseReleased", at: { x: number; y: number }) {
  await tab.send("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
}

// In the page: colours and contrast.
const COLOURS = `
  // Any colour Chrome computes (rgb, color(srgb), oklab for Tailwind's opacity steps), as Chrome draws it.
  const paint = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  const parse = (text) => {
    paint.fillStyle = "#010203";
    paint.fillStyle = text.trim();
    if (paint.fillStyle === "#010203" && text.trim().toLowerCase() !== "#010203") throw new Error("a colour this test can't read: " + text);
    paint.clearRect(0, 0, 1, 1);
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
    return [r / 255, g / 255, b / 255, a / 255];
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const luminance = (c) => { const f = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  // What an element is drawn on: every background from the page down to it, each over the last, and a pressed overlay.
  const backdrop = (element) => {
    const chain = [];
    for (let e = element; e; e = e.parentElement) chain.unshift(e);
    return chain.reduce((under, e) => {
      for (const layer of [getComputedStyle(e).backgroundColor, getComputedStyle(e, "::after").backgroundColor]) {
        const c = parse(layer);
        if (c[3] > 0) under = over(c, under);
      }
      return under;
    }, [1, 1, 1, 1]);
  };
  const token = (name) => parse(getComputedStyle(document.documentElement).getPropertyValue(name));
`;

// Marks each control a person can reach, in the open sheet when there is one,
// and each row that is a link, for DevTools to find.
const MARK = `(() => {
  for (const e of document.querySelectorAll("[data-press-probe]")) e.removeAttribute("data-press-probe");
  for (const e of document.querySelectorAll("[data-press-row]")) e.removeAttribute("data-press-row");
  const scope = document.querySelector("dialog[open]") ?? document;
  const shown = [...scope.querySelectorAll('a[href], button, summary, label, input:not([type="hidden"]), select, textarea, [role="button"]')].filter((e) => {
    if (!e.checkVisibility() || e.closest('[aria-hidden="true"], [inert]')) return false;
    const box = e.getBoundingClientRect();
    return box.width > 1 && box.height > 1;
  });
  shown.forEach((e, i) => e.setAttribute("data-press-probe", String(i)));
  for (const row of scope.querySelectorAll("li.press-row")) row.setAttribute("data-press-row", "");
  return shown.length;
})()`;

// What this test reads of each marked control, pressed or not.
const READ = `(() => {
  ${COLOURS}
  const visibleText = (root) => {
    const found = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!node.textContent.trim() || !parent.checkVisibility() || parent.closest(".sr-only")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      found.push({ node, parent, box });
    }
    return found;
  };
  const sunken = token("--sunken");
  return [...document.querySelectorAll("[data-press-probe]")].map((e) => {
    const style = getComputedStyle(e);
    const row = e.closest("li.press-row");
    const holder = row ?? e;
    const outer = holder.getBoundingClientRect();
    // Where each box is laid out: its place on screen with the press's shrink, drawn about the control's middle, taken out.
    const k = style.scale === "none" ? 1 : Number(style.scale);
    const [cx, cy] = [outer.left + outer.width / 2, outer.top + outer.height / 2];
    const laidOut = (box) => { const r = box.getBoundingClientRect(); return [cx + (r.left - cx) / k, cy + (r.top - cy) / k, r.width / k, r.height / k]; };
    // A turning spinner's box changes as it turns, pressed or not: it and what is in it are left out.
    const turning = (box) => { for (let n = box; n && n !== holder.parentElement; n = n.parentElement) if (getComputedStyle(n).animationName !== "none") return true; return false; };
    const boxes = [holder, ...holder.querySelectorAll("*")].filter((box) => !turning(box));
    const texts = visibleText(holder).map(({ node, parent, box }) => {
      const under = backdrop(parent);
      return { text: node.textContent.trim().slice(0, 40), ratio: Math.round(ratio(over(parse(getComputedStyle(parent).color), under), under) * 100) / 100, box: [box.left, box.top, box.right, box.bottom] };
    });
    const timing = (s) => [s.transitionProperty, s.transitionDuration, s.transitionTimingFunction].join(" / ");
    return {
      tag: e.tagName.toLowerCase(),
      tapBox: parse(style.webkitTapHighlightColor)[3],
      name: (e.getAttribute("aria-label") || e.textContent || e.getAttribute("href") || "").trim().replace(/\\s+/g, " ").slice(0, 50),
      enabled: !e.matches(':disabled, [aria-disabled="true"]'),
      itemLink: e.matches('li a[href^="/items/"]'),
      press: e.classList.contains("press"),
      rowDelete: e.hasAttribute("data-row-delete"),
      row: row !== null,
      fill: parse(style.backgroundColor),
      overlay: parse(getComputedStyle(e, "::after").backgroundColor),
      rowFill: row ? parse(getComputedStyle(row).backgroundColor) : null,
      scale: style.scale,
      transition: timing(style),
      rowTransition: row ? timing(getComputedStyle(row)) : null,
      layout: boxes.map(laidOut),
      boxes: boxes.map((box) => (box.tagName.toLowerCase() + " " + (box.getAttribute("class") ?? "")).slice(0, 80)),
      texts: texts.map(({ text, ratio }) => ({ text, ratio })),
      cut: !row && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1 || texts.some(({ box }) => box[0] < outer.left - 1 || box[2] > outer.right + 1 || box[1] < outer.top - 1 || box[3] > outer.bottom + 1)),
      tokens: { sunken, accent: token("--accent"), accentHover: token("--accent-hover"), danger: token("--danger") },
    };
  });
})()`;

type Colour = [number, number, number, number];
type Read = {
  tag: string;
  tapBox: number;
  name: string;
  enabled: boolean;
  itemLink: boolean;
  press: boolean;
  /** A row's Delete (USE-214), which has a press of its own. */
  rowDelete: boolean;
  row: boolean;
  fill: Colour;
  overlay: Colour;
  rowFill: Colour | null;
  scale: string;
  transition: string;
  rowTransition: string | null;
  layout: number[][];
  boxes: string[];
  texts: { text: string; ratio: number }[];
  cut: boolean;
  tokens: { sunken: Colour; accent: Colour; accentHover: Colour; danger: Colour };
};
type Control = { rest: Read; pressed: Read };

const close = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 0.01);

/** Every control on the page as it is, then pressed: each one, and each row, held in :active by DevTools. */
async function survey(tab: ChromeTab): Promise<Control[]> {
  // A sheet still sliding in would move under the press: every animation that ends has ended first.
  await tab.run(`Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null))).then(() => true)`);
  const count = (await tab.run(MARK)) as number;
  expect(count).toBeGreaterThan(0);
  await tab.send("DOM.enable");
  await tab.send("CSS.enable");
  const { root } = await tab.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 });
  const probes = (await tab.send<{ nodeIds: number[] }>("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "[data-press-probe]" })).nodeIds;
  const rows = (await tab.send<{ nodeIds: number[] }>("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "[data-press-row]" })).nodeIds;
  expect(probes).toHaveLength(count);
  const rest = (await tab.run(READ)) as Read[];
  for (const nodeId of [...probes, ...rows]) await tab.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["active"] });
  // Well past the press's 100ms.
  await wait(tab, 300);
  const pressed = (await tab.run(READ)) as Read[];
  for (const nodeId of [...probes, ...rows]) await tab.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
  await wait(tab, 300);
  return rest.map((read, i) => ({ rest: read, pressed: pressed[i] }));
}

/** Whether pressing it shows anything of the app's own: a fill or overlay on it, a fill on its row, or a shrink. */
function showsPress({ rest, pressed }: Control): boolean {
  const rowFilled = rest.rowFill !== null && pressed.rowFill !== null && !close(rest.rowFill, pressed.rowFill);
  return !close(rest.fill, pressed.fill) || !close(rest.overlay, pressed.overlay) || rowFilled || pressed.scale !== rest.scale;
}

/** The checks every page here must pass, at one text size, with or without reduced motion. */
function checkPage(controls: Control[], { percent, reducedMotion }: { percent: number; reducedMotion: boolean }) {
  const at = `${percent}%${reducedMotion ? ", reduced motion" : ""}`;
  expect(controls.filter(showsPress).length, `controls that show the press, at ${at}`).toBeGreaterThan(0);
  // Soft, so that one run names every control that fails, not only the first.
  const check = expect.soft;
  for (const control of controls) {
    const { rest, pressed } = control;
    const name = `<${rest.tag}> "${rest.name}", at ${at}`;
    // S5: Chrome's own tap box is off on every control, pressed or not, so none shows both.
    check([rest.tapBox, pressed.tapBox], `${name}: Chrome's tap box`).toEqual([0, 0]);
    // Not a row's Delete: it is the row's own end, and doesn't shrink, as a row doesn't (USE-214, moment 2).
    // Its own press is checked in row-delete.test.ts.
    if ((rest.tag === "button" && !rest.rowDelete) || rest.tag === "summary") check(rest.press, `${name}: a button has the press`).toBe(true);
    if (rest.itemLink) check(rest.row, `${name}: a row that is a link has the press`).toBe(true);
    // The press shows on a row, and on an enabled button or a link drawn as one, and on nothing else.
    const pressing = rest.row || (rest.press && rest.enabled);
    check(showsPress(control), `${name}: shows the press`).toBe(pressing);
    if (!pressing) continue;
    // Nothing in the layout moves: a button only shrinks as it is drawn.
    check(pressed.layout.length, `${name}: the boxes in it`).toBe(rest.layout.length);
    const shifts = rest.layout.map((box, i) => Math.max(...box.map((v, j) => Math.abs(v - (pressed.layout[i]?.[j] ?? Infinity)))));
    const most = shifts.indexOf(Math.max(0, ...shifts));
    check(shifts[most] ?? 0, `${name}: how far a box in it moved, in px (${rest.boxes[most]}: ${rest.layout[most]} to ${pressed.layout[most]})`).toBeLessThanOrEqual(0.5);
    for (const { text, ratio } of pressed.texts) check(ratio, `${name}: "${text}" on its pressed fill`).toBeGreaterThanOrEqual(4.5);
    if (percent === 200) check(pressed.cut, `${name}: its text is not cut off while pressed`).toBe(false);
    if (rest.row) {
      check(pressed.rowFill, `${name}: the row's fill`).toEqual(rest.tokens.sunken);
      check(rest.rowTransition, `${name}: the row's fade`).toBe("background-color / 0.1s / cubic-bezier(0.3, 0, 1, 1)");
      check(pressed.rowTransition, `${name}: the row's fill shows at once`).toBe("background-color / 0s / cubic-bezier(0.3, 0, 1, 1)");
      continue;
    }
    check(rest.transition, `${name}: the press's time and curve`).toBe("background-color, scale / 0.1s, 0.1s / cubic-bezier(0.2, 0, 0, 1), cubic-bezier(0.2, 0, 0, 1)");
    check(pressed.scale, `${name}: the shrink`).toBe(reducedMotion ? "none" : "0.98");
    if (close(rest.fill, rest.tokens.accent)) check(pressed.fill, `${name}: a filled button darkens one step`).toEqual(rest.tokens.accentHover);
    else if (close(rest.fill, rest.tokens.danger)) check(close(pressed.fill, rest.fill), `${name}: a danger button's own pressed colour`).toBe(false);
    else if (rest.fill[3] === 0) check(pressed.fill, `${name}: an outlined, text or icon button's fill`).toEqual(rest.tokens.sunken);
  }
}

const HOME_READY = `document.querySelectorAll('main li a[href^="/items/"]').length >= 3`;
const SAVE_BUTTON = `[...document.querySelectorAll("main > button")].find((b) => b.textContent.trim() === "Save" && b.checkVisibility())`;
const DELETE_ITEM = `[...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === "Delete item")`;

// `rows`: at least how many rows that are links to items the page shows. The account's own seeded items add to the three here.
type Page = { name: string; who: () => SessionUser | null; open: (tab: ChromeTab) => Promise<void>; rows?: number };

const PAGES: Page[] = [
  {
    name: "home",
    who: () => user,
    rows: 3,
    open: async (tab) => {
      await tab.open(`${app.base}/`, { until: HOME_READY });
    },
  },
  {
    name: "home with the add sheet open",
    who: () => user,
    open: async (tab) => {
      await tab.open(`${app.base}/`, { until: HOME_READY });
      await tab.run(`(${SAVE_BUTTON}.click(), true)`);
      await tab.waitFor(`document.querySelector("dialog[open] textarea") !== null`, "the add sheet");
    },
  },
  {
    name: "search results",
    who: () => user,
    rows: 3,
    open: async (tab) => {
      await tab.open(`${app.base}/`, { until: HOME_READY });
      // A built test has no AI to match by meaning, so search's answer is home's first page, each item matched by its note, as in added-above-clear-page.ts.
      await tab.run(`(() => {
        const real = window.fetch.bind(window);
        window.fetch = (input, init) => String(input) !== "/api/search" ? real(input, init) : real("/api/items", { headers: init?.headers })
          .then((response) => response.json())
          .then((page) => Response.json({ owner: page.owner, more: false, items: page.items.map((item) => ({ ...item, titleFrom: "note", match: { in: ["note"], meaning: false } })) }));
        return true;
      })()`);
      await tab.run(`(document.querySelector('[role="search"] input').focus(), true)`);
      await tab.send("Input.insertText", { text: "made-up" });
      const headings = `[...document.querySelectorAll("main section h2")].map((h) => h.textContent.trim())`;
      // Home's own "Recent" and "Searching…" come first: the answer is the label that counts matches.
      await tab.waitFor(`document.querySelector('[aria-label="Clear search"]') !== null && ${headings}.some((h) => /match/i.test(h))`, "the search's answer");
      expect(await tab.run(headings), "the search's answer").toContainEqual(expect.stringMatching(/^(1 match|\d+ matches)$/));
    },
  },
  {
    name: "the empty home",
    who: () => emptyUser,
    open: async (tab) => {
      await tab.open(`${app.base}/`, { until: `document.querySelector("main h2") !== null` });
    },
  },
  {
    name: "a note's page",
    who: () => user,
    open: async (tab) => {
      await tab.open(`${app.base}/items/${noteId}`, { until: `${DELETE_ITEM} !== undefined` });
    },
  },
  {
    name: "a note's delete confirmation",
    who: () => user,
    open: async (tab) => {
      await tab.open(`${app.base}/items/${noteId}`, { until: `${DELETE_ITEM} !== undefined` });
      await tab.run(`(${DELETE_ITEM}.click(), true)`);
      await tab.waitFor(`document.querySelector("dialog[open]")?.checkVisibility() === true`, "the delete confirmation");
    },
  },
  {
    name: "a link's page",
    who: () => user,
    open: async (tab) => {
      await tab.open(`${app.base}/items/${linkId}`, { until: `document.querySelectorAll('main a[target="_blank"]').length === 2` });
    },
  },
  {
    name: "settings",
    who: () => user,
    open: async (tab) => {
      await tab.open(`${app.base}/settings`, { until: `document.querySelector("main h1") !== null` });
    },
  },
  {
    name: "sign-in",
    who: () => null,
    open: async (tab) => {
      await tab.open(`${app.base}/sign-in`, { until: `document.querySelector('input[type="email"]') !== null && document.querySelector('a[href^="/sign-in/google"]') !== null` });
    },
  },
];

describe("every press shows at once, in the built app (USE-309)", () => {
  for (const theme of THEMES) {
    for (const page of PAGES) {
      it(`${page.name}, ${theme}: every row and enabled button shows the press, nothing else does, Chrome's tap box is off, and text reads on each pressed fill`, async () => {
        await onPhone(theme, page.who(), async (tab) => {
          await page.open(tab);
          for (const percent of [100, 200]) {
            await textAt(tab, percent);
            const controls = await survey(tab);
            if (page.rows) expect(controls.filter((control) => control.rest.row && control.rest.itemLink).length, "rows that are links to items").toBeGreaterThanOrEqual(page.rows);
            checkPage(controls, { percent, reducedMotion: false });
          }
          // Android's "Remove animations".
          await textAt(tab, 100);
          await media(tab, theme, true);
          checkPage(await survey(tab), { percent: 100, reducedMotion: true });
        });
      }, 120_000);
    }

    it(`a row, ${theme}: filled while held, and let go it opens its item; a quick tap fills it and opens it too`, async () => {
      await onPhone(theme, user, async (tab) => {
        const row = `document.querySelector('main li a[href="/items/${noteId}"]').closest("li")`;
        const fill = `(() => { ${COLOURS} return { fill: parse(getComputedStyle(${row}).backgroundColor), sunken: token("--sunken"), at: location.pathname }; })()`;
        await tab.open(`${app.base}/`, { until: HOME_READY });
        const at = await middleOf(tab, `${row}.querySelector("a")`);
        expect(((await tab.run(fill)) as { fill: Colour }).fill[3]).toBe(0);
        await mouse(tab, "mousePressed", at);
        await wait(tab, 50);
        const held = (await tab.run(fill)) as { fill: Colour; sunken: Colour; at: string };
        expect(held.fill, "filled while held").toEqual(held.sunken);
        expect(held.at, "nothing opens until it is let go, as before").toBe("/");
        await mouse(tab, "mouseReleased", at);
        await tab.waitFor(`location.pathname === "/items/${noteId}"`, "the note's page");

        // A quick tap: Chrome keeps the row pressed for a moment, so even a tap shows the fill.
        await tab.open(`${app.base}/`, { until: HOME_READY });
        await tab.run(`(() => {
          ${COLOURS}
          const row = ${row};
          const sunken = token("--sunken");
          window.__filled = false;
          const watch = () => {
            if (!row.isConnected) return;
            if (parse(getComputedStyle(row).backgroundColor).every((v, i) => Math.abs(v - sunken[i]) < 0.01)) window.__filled = true;
            requestAnimationFrame(watch);
          };
          watch();
          return true;
        })()`);
        const tapAt = await middleOf(tab, `${row}.querySelector("a")`);
        await tab.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [tapAt] });
        await tab.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await tab.waitFor(`location.pathname === "/items/${noteId}"`, "the note's page, from a tap");
        expect(await tab.run(`window.__filled`), "a quick tap shows the fill").toBe(true);
      });
    }, 60_000);

    it(`the floating Save button, ${theme}: held, it darkens and shrinks; let go, the sheet opens with focus on its text box, as before`, async () => {
      await onPhone(theme, user, async (tab) => {
        await tab.open(`${app.base}/`, { until: HOME_READY });
        const at = await middleOf(tab, SAVE_BUTTON);
        await mouse(tab, "mousePressed", at);
        await wait(tab, 200);
        const held = (await tab.run(
          `(() => { ${COLOURS} const b = ${SAVE_BUTTON}; return { fill: parse(getComputedStyle(b).backgroundColor), hover: token("--accent-hover"), scale: getComputedStyle(b).scale, open: document.querySelector("dialog[open]") !== null }; })()`,
        )) as { fill: Colour; hover: Colour; scale: string; open: boolean };
        expect(held).toEqual({ fill: held.hover, hover: held.hover, scale: "0.98", open: false });
        await mouse(tab, "mouseReleased", at);
        await tab.waitFor(`document.activeElement === document.querySelector("dialog[open] textarea")`, "the add sheet, with focus on its text box");
      });
    }, 60_000);

    // The import's first button, "Resume" or "Try now", is the primary button
    // below 768px and drawn as the outlined button from there. Its label is
    // then `accent`, so pressed or hovered it takes the outlined button's
    // `sunken` fill, never the primary's `accent-hover`. Its classes, as the
    // import page gives them, on a button put into the built sign-in page.
    it(`the import's first button at 768px, ${theme}: drawn outlined, pressed and hovered it takes the sunken fill, and its label reads on it`, async () => {
      // A window with a mouse, where hover applies, on CI's computer too.
      const chrome = await launchChrome({ mouse: true });
      try {
        const tab = await chrome.newTab();
        await tab.send("Emulation.setDeviceMetricsOverride", { width: 768, height: 900, deviceScaleFactor: 1, mobile: false });
        await media(tab, theme);
        await tab.open(`${app.base}/sign-in`, { until: `document.querySelector('input[type="email"]') !== null` });
        const classes = `${BUTTON_LINK.primary} ${FIRST_WIDE} ${BUTTON_WIDTH}`;
        await tab.run(`(() => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = ${JSON.stringify(classes)};
          button.textContent = "Resume";
          button.setAttribute("data-press-probe", "0");
          document.querySelector("main").append(button);
          return matchMedia("(hover: hover) and (width >= 48rem)").matches;
        })()`).then((wide) => expect(wide, "hover applies, and the window is 768px wide").toBe(true));
        await tab.send("DOM.enable");
        await tab.send("CSS.enable");
        const { root } = await tab.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 });
        const { nodeId } = await tab.send<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-press-probe]" });
        const read = async (state: string[]) => {
          await tab.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: state });
          await wait(tab, 300);
          return ((await tab.run(READ)) as Read[])[0];
        };
        const rest = await read([]);
        expect(rest.fill[3], "drawn outlined: no fill at rest").toBe(0);
        for (const [what, state] of [["pressed", ["active"]], ["hovered", ["hover"]]] as const) {
          const shown = await read([...state]);
          expect(close(shown.fill, rest.tokens.sunken), `${what}, the fill is sunken`).toBe(true);
          expect(shown.texts.length, `${what}, its label is read`).toBeGreaterThan(0);
          for (const text of shown.texts) expect(text.ratio, `${what}, "${text.text}" on its fill`).toBeGreaterThanOrEqual(4.5);
        }
      } finally {
        await chrome.close();
      }
    }, 60_000);
  }
});
