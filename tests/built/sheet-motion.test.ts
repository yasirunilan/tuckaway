import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The add sheet and the "Don't analyze" switch move (USE-311; docs/DESIGN.md,
// look A's moments 4, 5 and 12), in Chrome with the built app's styles:
// - on a phone the sheet slides up over 240ms while the dim fades in, and
//   slides down over 180ms while it fades out, by every way of closing it.
//   Focus is in the field from the start, and the field takes typing while
//   the sheet is still on its way. Closing, focus is back on Save at once, and
//   the leaving sheet lets a tap through to the page;
// - Save sends the save at the tap, and the new row is in the list, saving,
//   before the sheet has gone, which leaves as it was at the tap (USE-172);
// - closing part way up, or opening again part way down, turns the movement
//   round at once, from where the sheet is;
// - from 768px the dialog fades in rising 8px and fades out sinking 8px;
// - with "Remove animations" on, everything fades over 100ms and nothing moves;
// - at 320px with 200% text, in light and dark, nothing in the sheet is cut
//   off while it moves, as only its translate changes;
// - the switch, in the sheet, in Settings and on the import page, slides its
//   thumb and fades its track over 180ms, with its new state set at once, and
//   changes at once with "Remove animations" on.
// Only translate and opacity move. The page's animations play at a hundredth
// of their speed, so that each check reads them while they are still under
// way; their lengths and curves are read from the animations themselves.
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const ARRIVE = "cubic-bezier(0.2, 0, 0, 1)";
const LEAVE = "cubic-bezier(0.3, 0, 1, 1)";
const NOTE = "Made-up note for the sheet's slide";
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

let app: BuiltApp;
let chrome: Chrome;
let user: SessionUser;

beforeAll(async () => {
  // A server of its own with this run's made-up main key: the seeded
  // account's key is wrapped with it, so a save from the sheet can be sealed
  // there. The shared server's key can't open it, and refuses the save.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  user = await signIn(await createUserWithData("sheet-motion"), { secure: true });
  await parkQueuedJobs(user);
  chrome = await launchChrome();
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  if (user) await deleteUser(user);
});

// Run in the page before each check. `moving` lists the transitions running
// on an element and inside it, its backdrop's included, by what they move:
// display and overlay, which keep a closing dialog drawn, are left out and
// read through `drawn`.
const PARTS = `
  const sheet = () => document.querySelector('dialog[aria-labelledby="save-heading"]');
  const field = () => document.getElementById("save-text");
  const shownSave = () => [...document.querySelectorAll("button")].find((button) => button.closest("dialog") === null && button.textContent.trim() === "Save" && button.checkVisibility());
  const camel = (name) => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  const transitions = (root) => document.getAnimations().filter((a) => a.transitionProperty && root.contains(a.effect.target) && a.playState !== "finished");
  const moving = (root) => transitions(root)
    .filter((a) => a.transitionProperty !== "display" && a.transitionProperty !== "overlay")
    .map((a) => {
      const timing = a.effect.getTiming();
      const frames = a.effect.getKeyframes();
      const key = camel(a.transitionProperty);
      const on = a.effect.target === root ? (a.effect.pseudoElement ?? "itself") : a.effect.target.tagName.toLowerCase();
      return { on, property: a.transitionProperty, ms: Math.round(timing.duration), easing: timing.easing, from: frames[0][key], to: frames[frames.length - 1][key] };
    })
    .sort((x, y) => (x.on + x.property < y.on + y.property ? -1 : 1));
  const hold = (root, ms) => { for (const a of transitions(root)) { a.pause(); a.currentTime = ms; } };
  const finish = () => { for (const a of document.getAnimations()) if (a.transitionProperty) a.finish(); };
  // React draws a press's change after the press itself, and runs the sheet's effects with it.
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  const state = () => ({
    open: sheet().open,
    drawn: sheet().checkVisibility(),
    focus: document.activeElement === field() ? "field" : document.activeElement === shownSave() ? "save" : document.activeElement?.tagName ?? null,
    translate: getComputedStyle(sheet()).translate,
    moving: moving(sheet()),
  });
`;

type Moving = { on: string; property: string; ms: number; easing: string; from: string; to: string };
type State = { open: boolean; drawn: boolean; focus: string | null; translate: string; moving: Moving[] };

/** A tab in front, `width` wide, signed in, on `page`, in `theme`, with the root text at `percent`, and its animations slowed. */
async function tabOn(page: string, options: { width?: number; theme?: Theme; reduced?: boolean; percent?: number; until: string }): Promise<ChromeTab> {
  const { width = 320, theme = "light", reduced = false, percent = 100, until } = options;
  const tab = await chrome.newTab();
  await tab.bringToFront();
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: width < 768 });
  await tab.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: theme },
      { name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" },
    ],
  });
  // Of several tabs only the one in front has focus; this one is given it.
  await tab.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await tab.setCookies(app.base, user.jar);
  await tab.open(`${app.base}${page}`, { until });
  if (percent !== 100) await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
  await tab.send("Animation.enable");
  await tab.send("Animation.setPlaybackRate", { playbackRate: 0.01 });
  return tab;
}

const home = (options: { width?: number; theme?: Theme; reduced?: boolean; percent?: number } = {}) =>
  tabOn("/", { ...options, until: `(() => { ${PARTS} return !!shownSave() && !!sheet(); })()` });

/** Runs `script` in the page with PARTS, and returns its value, awaited. */
const inPage = <T>(tab: ChromeTab, script: string) => tab.run(`(async () => { ${PARTS} ${script} })()`) as Promise<T>;

// A press of Save as a tap makes it: Save takes focus, then the click.
const TAP_SAVE = `shownSave().focus(); shownSave().click(); await settled();`;

/** A tap on Save: the sheet opens. Returns the state as it starts to. */
const open = (tab: ChromeTab) => inPage<State>(tab, `${TAP_SAVE} hold(sheet(), 0); return state();`);

/** The state with every transition held at its start, so that what is read doesn't depend on how long the last step took. */
const atStart = (tab: ChromeTab) => inPage<State>(tab, `hold(sheet(), 0); return state();`);

/** A real pointer press at `x`, `y`, as a finger's tap reaches the page. */
async function tapAt(tab: ChromeTab, x: number, y: number) {
  await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

async function pressEscape(tab: ChromeTab) {
  await tab.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
}

const CLOSES: Record<string, (tab: ChromeTab) => Promise<unknown>> = {
  "the close button": (tab: ChromeTab) => inPage(tab, `sheet().querySelector('button[aria-label="Close"]').click(); return true;`),
  Escape: pressEscape,
  // The top of the screen is the dim: the sheet is at most the screen less 3rem.
  "a tap on the dimmed page": (tab: ChromeTab) => tapAt(tab, 160, 16),
};

const OPENING_ON_A_PHONE: Moving[] = [
  { on: "::backdrop", property: "opacity", ms: 240, easing: ARRIVE, from: "0", to: "1" },
  { on: "itself", property: "translate", ms: 240, easing: ARRIVE, from: "0px 100%", to: "0px" },
];
const CLOSING_ON_A_PHONE: Moving[] = [
  { on: "::backdrop", property: "opacity", ms: 180, easing: LEAVE, from: "1", to: "0" },
  { on: "itself", property: "translate", ms: 180, easing: LEAVE, from: "0px", to: "0px 100%" },
];

describe("the add sheet on a phone (USE-311)", () => {
  it("opens by sliding up over 240ms as the dim fades in, with focus in the field from the start, and the field takes typing on the way", async () => {
    const tab = await home();
    const opened = await inPage<State & { scrolled: number }>(tab, `${TAP_SAVE} hold(sheet(), 0); const now = state(); hold(sheet(), 60); return { ...now, scrolled: scrollY };`);
    expect(opened).toEqual({ open: true, drawn: true, focus: "field", translate: "0px 100%", moving: OPENING_ON_A_PHONE, scrolled: 0 });
    // Typed while the sheet is held a quarter of the way up.
    await tab.send("Input.insertText", { text: NOTE });
    const typed = await inPage<{ value: string; translate: string; scrolled: number }>(tab, `return { value: field().value, translate: getComputedStyle(sheet()).translate, scrolled: scrollY };`);
    expect(typed.value).toBe(NOTE);
    expect(typed.translate).toMatch(/^0px \d+(\.\d+)?%$/);
    expect(typed.translate).not.toBe("0px 100%");
    expect(typed.scrolled).toBe(0);
    expect(await inPage<State>(tab, `finish(); return state();`)).toEqual({ open: true, drawn: true, focus: "field", translate: "0px", moving: [] });
  });

  describe.each(Object.entries(CLOSES))("closed by %s", (_route, close) => {
    it("slides down over 180ms as the dim fades out, with focus back on Save at once, and lets a tap through to the page", async () => {
      const tab = await home();
      await open(tab);
      await inPage(tab, `finish(); return true;`);
      await close(tab);
      const closing = await inPage<State & { inert: string; tapReaches: boolean }>(
        tab,
        // Held where it starts, so the leaving sheet is still over Save.
        `hold(sheet(), 0); const now = state(); const box = shownSave().getBoundingClientRect(); const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
         return { ...now, inert: getComputedStyle(sheet()).interactivity, tapReaches: shownSave().contains(hit) };`,
      );
      // Chrome writes the start of the slide down as "0px 0%".
      expect(closing).toEqual({ open: false, drawn: true, focus: "save", translate: "0px 0%", moving: CLOSING_ON_A_PHONE, inert: "inert", tapReaches: true });
      expect(await inPage<State>(tab, `finish(); return state();`)).toMatchObject({ open: false, drawn: false, focus: "save", moving: [] });
    });
  });

  it("Save sends the save at the tap, and the new row is in the list, saving, before the sheet has gone, which leaves as it was at the tap", async () => {
    const tab = await home();
    await open(tab);
    await inPage(tab, `finish(); return true;`);
    await tab.send("Input.insertText", { text: NOTE });
    // Typing turns Save from its empty look to filled over 100ms, still under way at this speed.
    await inPage(tab, `finish(); return true;`);
    const tapped = await inPage<{ sent: string[] }>(
      tab,
      `window.sent = [];
       const real = window.fetch.bind(window);
       window.fetch = (input, init) => { window.sent.push((init?.method ?? "GET") + " " + String(input)); return real(input, init); };
       // What the page holds when the sheet's dialog closes, in the same task.
       window.atClose = null;
       new MutationObserver(() => {
         if (sheet().open || window.atClose) return;
         // The row has no link until it is saved (USE-172).
         const rows = [...document.querySelectorAll("main li")].map((row) => row.textContent);
         window.atClose = { ...state(), row: rows.some((text) => text.includes(${JSON.stringify(NOTE)}) && text.includes("Saving…")), button: sheet().querySelector('button[type="submit"]').textContent };
       }).observe(sheet(), { attributes: true, attributeFilter: ["open"] });
       sheet().querySelector('button[type="submit"]').click();
       return { sent: [...window.sent] };`,
    );
    expect(tapped.sent).toEqual(["POST /api/capture"]);
    await tab.waitFor(`window.atClose !== null`, "the sheet closed after the save");
    const atClose = (await tab.run(`window.atClose`)) as State & { row: boolean; button: string };
    // The sheet closed at the tap, so it never read "Saving…": the row does.
    expect(atClose).toEqual({ open: false, drawn: true, focus: "save", translate: "0px 0%", moving: CLOSING_ON_A_PHONE, row: true, button: "Save" });
    // Nothing draws the sheet again on its way down, the save's answer included.
    await inPage(tab, `hold(sheet(), 90); return true;`);
    await tab.waitFor(
      `[...document.querySelectorAll('main li a[href^="/items/"]')].some((link) => link.textContent.includes(${JSON.stringify(NOTE)}))`,
      "the row saved, while the sheet is on its way down",
    );
    expect(await inPage<{ drawn: boolean; button: string; field: string }>(tab, `return { drawn: sheet().checkVisibility(), button: sheet().querySelector('button[type="submit"]').textContent, field: field().value };`)).toEqual({
      drawn: true,
      button: "Save",
      field: NOTE,
    });
  });

  it("closing part way up, and opening again part way down, turn the movement round at once from where the sheet is", async () => {
    const tab = await home();
    const up = await inPage<string>(tab, `${TAP_SAVE} hold(sheet(), 120); return getComputedStyle(sheet()).translate;`);
    expect(up).toMatch(/^0px \d+(\.\d+)?%$/);
    await tapAt(tab, 160, 16);
    const down = await inPage<State & { save: { x: number; y: number } }>(
      tab,
      `hold(sheet(), 0); const now = state(); hold(sheet(), 40); const box = shownSave().getBoundingClientRect(); return { ...now, save: { x: box.x + box.width / 2, y: box.y + box.height / 2 } };`,
    );
    expect(down).toMatchObject({ open: false, drawn: true, focus: "save", translate: up });
    expect(down.moving.map(({ on, property, easing, from, to }) => ({ on, property, easing, from, to }))).toEqual([
      { on: "::backdrop", property: "opacity", easing: LEAVE, from: expect.stringMatching(/^0\.\d+$/), to: "0" },
      { on: "itself", property: "translate", easing: LEAVE, from: up, to: "0px 100%" },
    ]);
    const held = await inPage<string>(tab, `return getComputedStyle(sheet()).translate;`);
    // Save, under the sheet on its way down, takes the tap.
    await tapAt(tab, down.save.x, down.save.y);
    const again = await atStart(tab);
    expect(again).toMatchObject({ open: true, drawn: true, focus: "field", translate: held });
    expect(again.moving.map(({ on, property, easing, from, to }) => ({ on, property, easing, from, to }))).toEqual([
      { on: "::backdrop", property: "opacity", easing: ARRIVE, from: expect.stringMatching(/^0\.\d+$/), to: "1" },
      { on: "itself", property: "translate", easing: ARRIVE, from: held, to: "0px" },
    ]);
  });
});

describe("the add dialog from 768px (USE-311)", () => {
  it("fades in rising 8px over 240ms, and fades out sinking 8px over 180ms", async () => {
    const tab = await home({ width: 1024 });
    expect((await open(tab)).moving).toEqual([
      { on: "::backdrop", property: "opacity", ms: 240, easing: ARRIVE, from: "0", to: "1" },
      { on: "itself", property: "opacity", ms: 240, easing: ARRIVE, from: "0", to: "1" },
      { on: "itself", property: "translate", ms: 240, easing: ARRIVE, from: "0px 8px", to: "0px" },
    ]);
    await inPage(tab, `finish(); return true;`);
    await pressEscape(tab);
    expect(await atStart(tab)).toEqual({
      open: false,
      drawn: true,
      focus: "save",
      translate: "0px",
      moving: [
        { on: "::backdrop", property: "opacity", ms: 180, easing: LEAVE, from: "1", to: "0" },
        { on: "itself", property: "opacity", ms: 180, easing: LEAVE, from: "1", to: "0" },
        { on: "itself", property: "translate", ms: 180, easing: LEAVE, from: "0px", to: "0px 8px" },
      ],
    });
  });
});

describe('the add sheet with "Remove animations" on (USE-311)', () => {
  it.each([320, 1024])("%ipx wide: the sheet and the dim fade in and out over 100ms, and nothing moves", async (width) => {
    const tab = await home({ width, reduced: true });
    const opened = await open(tab);
    expect(opened).toMatchObject({ open: true, focus: "field", translate: "none" });
    expect(opened.moving).toEqual([
      { on: "::backdrop", property: "opacity", ms: 100, easing: ARRIVE, from: "0", to: "1" },
      { on: "itself", property: "opacity", ms: 100, easing: ARRIVE, from: "0", to: "1" },
    ]);
    await inPage(tab, `finish(); return true;`);
    await pressEscape(tab);
    expect(await atStart(tab)).toEqual({
      open: false,
      drawn: true,
      focus: "save",
      translate: "none",
      moving: [
        { on: "::backdrop", property: "opacity", ms: 100, easing: LEAVE, from: "1", to: "0" },
        { on: "itself", property: "opacity", ms: 100, easing: LEAVE, from: "1", to: "0" },
      ],
    });
  });
});

type Fit = { width: number; scrollWidth: number; clientWidth: number; pageWidth: number; outside: string[]; shifted: string[]; top: number; bottom: number };

describe("the add sheet at 320px with 200% text (USE-311)", () => {
  // Where each part of the sheet is drawn, from the sheet's own top left
  // corner, half way up and once it is up: the same, as only the sheet's
  // translate changes. Nothing ends past its sides, and up, it is all on screen.
  it.each(THEMES)("in %s: nothing in the sheet is cut off while it moves", async (theme) => {
    const tab = await home({ theme, percent: 200 });
    const fit = await inPage<Fit>(
      tab,
      `${TAP_SAVE}
       hold(sheet(), 120);
       const parts = () => [...sheet().querySelectorAll("*")].filter((element) => element.getClientRects().length > 0 && element.getBoundingClientRect().width > 1);
       const at = () => { const frame = sheet().getBoundingClientRect(); return parts().map((element) => { const box = element.getBoundingClientRect(); return [Math.round(box.left - frame.left), Math.round(box.top - frame.top), Math.round(box.width), Math.round(box.height)].join(","); }); };
       const frame = sheet().getBoundingClientRect();
       const outside = parts().filter((element) => { const box = element.getBoundingClientRect(); return box.left < frame.left - 0.5 || box.right > frame.right + 0.5; }).map((element) => element.tagName + " " + (element.id || element.textContent.slice(0, 30)));
       const halfway = at();
       finish();
       const up = at();
       const shifted = halfway.filter((place, n) => place !== up[n]);
       const done = sheet().getBoundingClientRect();
       return { width: Math.round(done.width), scrollWidth: sheet().scrollWidth, clientWidth: sheet().clientWidth, pageWidth: document.documentElement.scrollWidth, outside, shifted, top: done.top, bottom: done.bottom };`,
    );
    expect(fit.width).toBe(320);
    expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
    expect(fit.pageWidth).toBeLessThanOrEqual(320);
    expect(fit.outside).toEqual([]);
    expect(fit.shifted).toEqual([]);
    expect(fit.top).toBeGreaterThanOrEqual(0);
    expect(fit.bottom).toBeLessThanOrEqual(640.5);
  });
});

// The switch's two parts: the track's colour and the thumb's place.
const thumbMoves = (from: string, to: string) => [
  { on: "span", property: "background-color", ms: 180, easing: ARRIVE, from: expect.stringMatching(/^rgb\(/), to: expect.stringMatching(/^rgb\(/) },
  { on: "span", property: "translate", ms: 180, easing: ARRIVE, from, to },
];

const SWITCHES = [
  ["in the add sheet", "/", "save-skip-ai"],
  ["in Settings", "/settings", "setting-skip-ai"],
  ["on the import page", "/import", "import-skip-ai"],
] as const;

describe.each(SWITCHES)('the "Don\'t analyze" switch %s (USE-311)', (_where, page, id) => {
  const pressed = `
    const input = document.getElementById(${JSON.stringify(id)});
    const row = input.closest("label");
    const thumb = row.querySelector("span[aria-hidden] > span");
    const before = input.checked;
    input.click();
    await settled();
    hold(row, 0);
    return { before, after: input.checked, moving: moving(row), thumb: getComputedStyle(thumb).translate };`;

  async function onPage(reduced: boolean, percent = 100): Promise<ChromeTab> {
    const tab = await tabOn(page, { reduced, percent, until: page === "/" ? `(() => { ${PARTS} return !!shownSave() && !!sheet(); })()` : `!!document.getElementById(${JSON.stringify(id)})` });
    if (page === "/") await inPage(tab, `${TAP_SAVE} finish(); return true;`);
    return tab;
  }

  it("slides its thumb and fades its track over 180ms, with its new state set at once", async () => {
    const tab = await onPage(false);
    const press = await inPage<{ before: boolean; after: boolean; moving: Moving[]; thumb: string }>(tab, pressed);
    expect(press.after).toBe(!press.before);
    const [from, to] = press.before ? ["20px", "0px"] : ["0px", "20px"];
    expect(press.thumb).toBe(from);
    expect(press.moving).toEqual(thumbMoves(from, to));
    expect(await inPage<string>(tab, `finish(); return getComputedStyle(document.getElementById(${JSON.stringify(id)}).closest("label").querySelector("span[aria-hidden] > span")).translate;`)).toBe(to);
  });

  // The track and thumb are sized in px, so the thumb's gap to the track's end is too, at any text size.
  it.each([
    ["100%", 100],
    ["200%", 200],
  ] as const)("at %s text, sits 4px inside the track's end, off and on", async (_size, percent) => {
    const tab = await onPage(false, percent);
    const measure = `finish();
      const input = document.getElementById(${JSON.stringify(id)});
      // The row's own child: while a change saves, its words hold a hidden line too (USE-322).
      const track = input.closest("label").querySelector(":scope > span[aria-hidden]");
      const t = track.getBoundingClientRect();
      const b = track.firstElementChild.getBoundingClientRect();
      return { checked: input.checked, left: b.left - t.left, right: t.right - b.right, track: [t.width, t.height], thumb: [b.width, b.height] };`;
    const first = await inPage<{ checked: boolean }>(tab, measure);
    await inPage(tab, `document.getElementById(${JSON.stringify(id)}).click(); await settled(); return true;`);
    const second = await inPage<{ checked: boolean }>(tab, measure);
    const [off, on] = first.checked ? [second, first] : [first, second];
    expect(off).toEqual({ checked: false, left: 4, right: 24, track: [52, 32], thumb: [24, 24] });
    expect(on).toEqual({ checked: true, left: 24, right: 4, track: [52, 32], thumb: [24, 24] });
  });

  it('changes at once with "Remove animations" on', async () => {
    const tab = await onPage(true);
    const press = await inPage<{ before: boolean; after: boolean; moving: Moving[]; thumb: string }>(tab, pressed);
    expect(press.after).toBe(!press.before);
    expect(press.moving).toEqual([]);
    expect(press.thumb).toBe(press.before ? "0px" : "20px");
  });
});
