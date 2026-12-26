import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The six other sheets move as the add sheet does (USE-332; docs/DESIGN.md,
// look A's moments 4 and 5, "Which sheets move"), in Chrome with the built
// app's styles. For each of the import confirmation, "Edit title and tags",
// the delete confirmation, the authenticator app's second step, "Sign out
// everywhere", and the capture token sheets (create, and revoke):
// - on a phone it slides up over 240ms as the dim fades in, and down over
//   180ms as it fades out, with focus back where it was at once;
// - while it slides down it draws what it showed when it began to, is inert
//   (nothing in it takes focus), and once it has gone it draws nothing; held
//   part way, with no transitionend, it draws nothing 230ms after the close
//   (150ms with "Remove animations" on);
// - opening it again part way down turns the movement round at once;
// - from 768px the dialog fades in rising 8px and fades out sinking 8px;
// - with "Remove animations" on, it and the dim fade over 100ms, and nothing
//   moves;
// - at 320px with 200% text, in light and dark, nothing in it is cut off
//   while it moves.
// The token reveal also still ignores a tap on the dim, and its "Leave
// without copying?" keeps its words on the way out. The token, copied, and
// the setup key slide out drawn as they were, and the QR code's address no
// longer loads once the sheet has closed (arch207's ruling on USE-332;
// threats 57 and 156). The secrets are compared in the page, so no failure
// prints one. The page's animations
// play at a hundredth of their speed, so that each check reads them while
// they are under way; their lengths and curves are read from the animations
// themselves. The add sheet's own checks are in ./sheet-motion.test.ts.
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const ARRIVE = "cubic-bezier(0.2, 0, 0, 1)";
const LEAVE = "cubic-bezier(0.3, 0, 1, 1)";
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

const local = inject("supabase");

let app: BuiltApp;
let chrome: Chrome;
let user: SessionUser;

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so the seeded item
  // can be read on its page, and the stack's service key, which the token
  // sheet's create step needs to make a token (src/lib/tokens/manage.ts).
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  user = await signIn(await createUserWithData("sheets-move"), { secure: true });
  await parkQueuedJobs(user);
}, 90_000);

// A Chrome for each case: headless Chrome on a Mac whose display is asleep
// stops drawing frames about a minute after it starts, and every case here
// reads frames. The project's own hook limit, which leaves room for a second
// start after one that gave no answer in 15 seconds (USE-340).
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

/** A button outside every sheet, shown, whose text is `text`. */
const outside = (text: string) =>
  `[...document.querySelectorAll("button")].find((button) => button.closest("dialog") === null && button.textContent.trim() === ${JSON.stringify(text)} && button.checkVisibility())`;

type Case = {
  name: string;
  page: () => string;
  /** The control that opens the sheet, as an expression. */
  opener: () => string;
  /** The sheet's own control that closes it without acting. */
  close: string;
  /** Run once on the app's origin before the page is loaded for the test. */
  prepare?: (tab: ChromeTab) => Promise<void>;
};

// An import of one screenshot that stopped part way, as this device's record
// of it: the import page offers to go on with it or discard it.
async function unfinishedImport(tab: ChromeTab) {
  const record = {
    version: 1,
    account: user.id,
    importId: randomUUID(),
    skipAi: false,
    createdAt: Date.now(),
    savedAt: Date.now(),
    entries: [{ name: "made-up-screenshot.png", size: 1024, lastModified: Date.now(), itemId: randomUUID(), state: "waiting", reason: null, failedOrder: null }],
  };
  await tab.run(`new Promise((resolve, reject) => {
    const opening = indexedDB.open("tuckaway-imports", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("imports", { keyPath: "importId" });
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const put = opening.result.transaction("imports", "readwrite").objectStore("imports").put(${JSON.stringify(record)});
      put.onsuccess = () => resolve(true);
      put.onerror = () => reject(put.error);
    };
  })`);
}

const SHEETS: Case[] = [
  { name: "the import confirmation", page: () => "/import", opener: () => outside("Discard this import"), close: "Keep it", prepare: unfinishedImport },
  { name: "the edit sheet", page: () => `/items/${user.itemId}`, opener: () => outside("Edit title and tags"), close: "Cancel" },
  { name: "the delete confirmation", page: () => `/items/${user.itemId}`, opener: () => outside("Delete item"), close: "Cancel" },
  { name: "the second step", page: () => "/settings", opener: () => `document.getElementById("second-step-opener")`, close: "Cancel" },
  { name: "sign out everywhere", page: () => "/settings", opener: () => outside("Sign out everywhere"), close: "Cancel" },
  { name: "the token sheet's create step", page: () => "/settings", opener: () => `document.getElementById("token-create")`, close: "Close" },
  { name: "the token sheet's revoke step", page: () => "/settings", opener: () => `document.getElementById(${JSON.stringify(`token-revoke-${user.tokenId}`)})`, close: "Cancel" },
];

// Run in the page before each check. The sheet is the dialog the opener
// opened, kept by the page so it is found again once it has closed. `moving`
// lists the transitions running on it and inside it, its backdrop's
// included, by what they move: display and overlay, which keep a closing
// dialog drawn, are left out and read through `drawn`.
const parts = (sheet: Case) => `
  const opener = () => ${sheet.opener()};
  const sheet = () => window.theSheet;
  const closer = () => [...sheet().querySelectorAll("button")].find((button) => (button.getAttribute("aria-label") ?? button.textContent.trim()) === ${JSON.stringify(sheet.close)});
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
  // Its words, and what its fields hold.
  const words = () => [sheet().textContent, ...[...sheet().querySelectorAll("input, textarea")].map((field) => field.value)].join(" | ");
  // How many of its controls take focus when asked: none while it is inert.
  const reachable = () => {
    const was = document.activeElement;
    const taken = [...sheet().querySelectorAll("a[href], button, input, textarea, select, [tabindex]")].filter((element) => (element.focus(), document.activeElement === element)).length;
    was?.focus?.();
    return taken;
  };
  const state = () => ({
    open: sheet().open,
    inert: sheet().inert,
    drawn: sheet().checkVisibility(),
    focus: document.activeElement === opener() ? "opener" : sheet().contains(document.activeElement) ? "sheet" : document.activeElement?.tagName ?? null,
    translate: getComputedStyle(sheet()).translate,
    moving: moving(sheet()),
  });
  const press = async (button) => { button.focus(); button.click(); await settled(); };
`;

type Moving = { on: string; property: string; ms: number; easing: string; from: string; to: string };
type State = { open: boolean; inert: boolean; drawn: boolean; focus: string | null; translate: string; moving: Moving[] };
type Closing = State & { words: string; reachable: number; halfway: string };

/** A tab in front, `width` wide, signed in, on the sheet's page, in `theme`, with the root text at `percent`, and its animations slowed. */
async function tabFor(sheet: Case, options: { width?: number; theme?: Theme; reduced?: boolean; percent?: number; jar?: SessionUser["jar"] } = {}): Promise<ChromeTab> {
  const { width = 320, theme = "light", reduced = false, percent = 100, jar = user.jar } = options;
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
  await tab.setCookies(app.base, jar);
  const until = `!!(${sheet.opener()})`;
  if (sheet.prepare) {
    await tab.open(`${app.base}/settings`);
    await sheet.prepare(tab);
  }
  await tab.open(`${app.base}${sheet.page()}`, { until });
  if (percent !== 100) await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
  await tab.send("Animation.enable");
  await tab.send("Animation.setPlaybackRate", { playbackRate: 0.01 });
  return tab;
}

/** Runs `script` in the page with the sheet's parts, and returns its value, awaited. */
const inPage = <T>(tab: ChromeTab, sheet: Case, script: string) => tab.run(`(async () => { ${parts(sheet)} ${script} })()`) as Promise<T>;

/** A tap on the opener: the sheet opens. Returns the state as it starts to. */
const open = (tab: ChromeTab, sheet: Case) =>
  inPage<State>(tab, sheet, `const control = opener(); await press(control); window.theSheet = document.querySelector("dialog[open]"); hold(sheet(), 0); return state();`);

/**
 * Its own control closes it. Returns the state with every transition held at
 * its start, its words and how many of its controls take focus then, and its
 * words held half way down: all read at once, well inside the backstop.
 */
const closeIt = (tab: ChromeTab, sheet: Case) =>
  inPage<Closing>(tab, sheet, `await press(closer()); hold(sheet(), 0); const start = { ...state(), words: words(), reachable: reachable() }; hold(sheet(), 90); return { ...start, halfway: words() };`);

/** Held where it is, with no transitionend: what it draws once the backstop has had time to end it. */
const afterBackstop = (tab: ChromeTab, sheet: Case) => inPage<{ text: string; drawn: boolean }>(tab, sheet, `await new Promise((resolve) => setTimeout(resolve, 300)); return { text: sheet().textContent, drawn: sheet().checkVisibility() };`);

/** A real pointer press at `x`, `y`, as a finger's tap reaches the page. */
async function tapAt(tab: ChromeTab, x: number, y: number) {
  await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

const OPENING_ON_A_PHONE: Moving[] = [
  { on: "::backdrop", property: "opacity", ms: 240, easing: ARRIVE, from: "0", to: "1" },
  { on: "itself", property: "translate", ms: 240, easing: ARRIVE, from: "0px 100%", to: "0px" },
];
// Chrome writes the start of the slide down as "0px 0%".
const CLOSING_ON_A_PHONE: Moving[] = [
  { on: "::backdrop", property: "opacity", ms: 180, easing: LEAVE, from: "1", to: "0" },
  { on: "itself", property: "translate", ms: 180, easing: LEAVE, from: "0px", to: "0px 100%" },
];

describe.each(SHEETS)("$name (USE-332)", (sheet) => {
  it("on a phone, slides up over 240ms and down over 180ms with the dim, keeps its words on the way down, and draws nothing once it has gone", async () => {
    const tab = await tabFor(sheet);
    expect(await open(tab, sheet)).toMatchObject({ open: true, inert: false, drawn: true, focus: "sheet", translate: "0px 100%", moving: OPENING_ON_A_PHONE });
    const shown = await inPage<string>(tab, sheet, `finish(); await settled(); return words();`);
    expect(shown).not.toBe("");

    const closing = await closeIt(tab, sheet);
    expect(closing).toEqual({ open: false, inert: true, drawn: true, focus: "opener", translate: "0px 0%", moving: CLOSING_ON_A_PHONE, words: shown, reachable: 0, halfway: shown });

    await inPage(tab, sheet, `finish(); return true;`);
    await tab.waitFor(`window.theSheet.textContent === ""`, `${sheet.name} drew nothing once it had gone`);
    expect(await inPage<State>(tab, sheet, `return state();`)).toMatchObject({ open: false, inert: false, drawn: false, focus: "opener", moving: [] });
  });

  it("held part way down with no transitionend, draws nothing 230ms after the close", async () => {
    const tab = await tabFor(sheet);
    await open(tab, sheet);
    await inPage(tab, sheet, `finish(); return true;`);
    expect((await closeIt(tab, sheet)).halfway).not.toBe("");
    expect(await afterBackstop(tab, sheet)).toEqual({ text: "", drawn: true });
  });

  it("opened again part way down, turns round at once from where it is, drawing what it shows now", async () => {
    const tab = await tabFor(sheet);
    await open(tab, sheet);
    const shown = await inPage<string>(tab, sheet, `finish(); await settled(); return words();`);
    await closeIt(tab, sheet);
    const held = await inPage<string>(tab, sheet, `hold(sheet(), 40); return getComputedStyle(sheet()).translate;`);
    expect(held).toMatch(/^0px \d+(\.\d+)?%$/);
    const again = await inPage<State & { words: string }>(tab, sheet, `await press(opener()); hold(sheet(), 0); return { ...state(), words: words() };`);
    expect(again).toMatchObject({ open: true, drawn: true, focus: "sheet", translate: held, words: shown });
    expect(again.moving.map(({ on, property, easing, to }) => ({ on, property, easing, to }))).toEqual([
      { on: "::backdrop", property: "opacity", easing: ARRIVE, to: "1" },
      { on: "itself", property: "translate", easing: ARRIVE, to: "0px" },
    ]);
  });

  it("from 768px, fades in rising 8px over 240ms, and fades out sinking 8px over 180ms", async () => {
    const tab = await tabFor(sheet, { width: 1024 });
    expect((await open(tab, sheet)).moving).toEqual([
      { on: "::backdrop", property: "opacity", ms: 240, easing: ARRIVE, from: "0", to: "1" },
      { on: "itself", property: "opacity", ms: 240, easing: ARRIVE, from: "0", to: "1" },
      { on: "itself", property: "translate", ms: 240, easing: ARRIVE, from: "0px 8px", to: "0px" },
    ]);
    await inPage(tab, sheet, `finish(); return true;`);
    expect(await closeIt(tab, sheet)).toMatchObject({
      open: false,
      drawn: true,
      focus: "opener",
      translate: "0px",
      moving: [
        { on: "::backdrop", property: "opacity", ms: 180, easing: LEAVE, from: "1", to: "0" },
        { on: "itself", property: "opacity", ms: 180, easing: LEAVE, from: "1", to: "0" },
        { on: "itself", property: "translate", ms: 180, easing: LEAVE, from: "0px", to: "0px 8px" },
      ],
    });
  });

  it('with "Remove animations" on, fades in and out over 100ms with the dim, and nothing moves', async () => {
    const tab = await tabFor(sheet, { reduced: true });
    expect(await open(tab, sheet)).toMatchObject({
      open: true,
      translate: "none",
      moving: [
        { on: "::backdrop", property: "opacity", ms: 100, easing: ARRIVE, from: "0", to: "1" },
        { on: "itself", property: "opacity", ms: 100, easing: ARRIVE, from: "0", to: "1" },
      ],
    });
    await inPage(tab, sheet, `finish(); return true;`);
    expect(await closeIt(tab, sheet)).toMatchObject({
      open: false,
      drawn: true,
      focus: "opener",
      translate: "none",
      moving: [
        { on: "::backdrop", property: "opacity", ms: 100, easing: LEAVE, from: "1", to: "0" },
        { on: "itself", property: "opacity", ms: 100, easing: LEAVE, from: "1", to: "0" },
      ],
    });
    // Its backstop is 150ms. 200ms after the close, held, it draws nothing.
    expect(await inPage<string>(tab, sheet, `await new Promise((resolve) => setTimeout(resolve, 200)); return sheet().textContent;`)).toBe("");
  });

  type Fit = { width: number; scrollWidth: number; clientWidth: number; pageWidth: number; outside: string[]; shifted: string[]; top: number; bottom: number };

  // Where each part of the sheet is drawn, from its own top left corner, half
  // way up and once it is up: the same, as only its translate changes.
  // Nothing ends past its sides, and up, it is all on screen.
  it.each(THEMES)("at 320px with 200%% text, in %s: nothing in it is cut off while it moves", async (theme) => {
    const tab = await tabFor(sheet, { theme, percent: 200 });
    const fit = await inPage<Fit>(
      tab,
      sheet,
      `await press(opener());
       window.theSheet = document.querySelector("dialog[open]");
       hold(sheet(), 120);
       // Not what is only for screen readers: a remove button's hidden name is clipped to its 1px box, and is never drawn.
       const parts = () => [...sheet().querySelectorAll("*")].filter((element) => element.closest(".sr-only") === null && element.getClientRects().length > 0 && element.getBoundingClientRect().width > 1);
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

describe("the token sheet's reveal (USE-332)", () => {
  const create = SHEETS.find((sheet) => sheet.name === "the token sheet's create step")!;
  const leave: Case = { ...create, close: "Leave without copying" };

  it("still ignores a tap on the dim, and its \"Leave without copying?\" keeps its words on the way out", async () => {
    const tab = await tabFor(create);
    await open(tab, create);
    await inPage(tab, create, `finish(); document.getElementById("token-label").focus(); return true;`);
    await tab.send("Input.insertText", { text: "Made-up tablet" });
    await inPage(tab, create, `await press(sheet().querySelector('button[type="submit"]')); return true;`);
    await tab.waitFor(`!!window.theSheet.querySelector('[aria-label="Token"]')`, "the token was shown");

    // The top of the screen is the dim: the sheet is at most the screen less 3rem.
    await tapAt(tab, 160, 16);
    await inPage(tab, create, `await settled(); return true;`);
    expect(await inPage<boolean>(tab, create, `return sheet().open && !!sheet().querySelector('[aria-label="Token"]');`)).toBe(true);

    // "Done" with no copy made asks first.
    await inPage(tab, create, `await press([...sheet().querySelectorAll("button")].find((button) => button.textContent.trim() === "Done")); return true;`);
    const asking = await inPage<string>(tab, leave, `return words();`);
    expect(asking).toContain("Leave without copying?");
    const closing = await inPage<State & { words: string }>(tab, leave, `await press(closer()); hold(sheet(), 0); return { ...state(), words: words() };`);
    expect(closing).toMatchObject({ open: false, drawn: true, translate: "0px 0%", moving: CLOSING_ON_A_PHONE, words: asking });
    await inPage(tab, leave, `finish(); return true;`);
    await tab.waitFor(`window.theSheet.textContent === ""`, "the sheet drew nothing once it had gone");
  });

  it("copied, slides out drawing the token as it was, inert, and draws nothing once it has gone", async () => {
    const done: Case = { ...create, close: "Done" };
    const tab = await tabFor(create);
    await open(tab, create);
    await inPage(tab, create, `finish(); document.getElementById("token-label").focus(); return true;`);
    await tab.send("Input.insertText", { text: "Made-up laptop" });
    await inPage(tab, create, `await press(sheet().querySelector('button[type="submit"]')); return true;`);
    await tab.waitFor(`!!window.theSheet.querySelector('[aria-label="Token"]')`, "the token was shown");
    // The clipboard answers yes, so "Done" closes the sheet straight away.
    await inPage(tab, create, `Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.resolve() } }); await press(document.getElementById("token-copy")); return true;`);
    await tab.waitFor(`window.theSheet.textContent.includes("Copied. Paste it into your device now.")`, "the token was copied");

    const closing = await inPage<State & { same: boolean; token: boolean; reachable: number }>(
      tab,
      done,
      `const token = sheet().querySelector('[aria-label="Token"]').textContent;
       const before = words();
       await press(closer());
       hold(sheet(), 0);
       const held = sheet().querySelector('[aria-label="Token"]');
       return { ...state(), same: words() === before, token: held !== null && held.textContent === token && token.length > 0, reachable: reachable() };`,
    );
    expect(closing).toMatchObject({ open: false, inert: true, drawn: true, translate: "0px 0%", moving: CLOSING_ON_A_PHONE, same: true, token: true, reachable: 0 });
    await inPage(tab, done, `finish(); return true;`);
    await tab.waitFor(`window.theSheet.textContent === "" && !window.theSheet.querySelector('[aria-label="Token"]')`, "the token was gone once the sheet had gone");
  });
});

describe("the second step's setup key (USE-332)", () => {
  const second = SHEETS.find((sheet) => sheet.name === "the second step")!;

  it("slides out drawing the key and its QR code as they were, inert; the QR code's address no longer loads; and draws nothing once it has gone", async () => {
    // A sign-in of its own, so it is recent enough to start a setup however long the run has taken.
    const fresh = await signIn(user, { secure: true });
    const keyStep: Case = { ...second, close: "Close" };
    const tab = await tabFor(second, { jar: fresh.jar });
    await open(tab, second);
    await inPage(tab, second, `finish(); await press([...sheet().querySelectorAll("button")].find((button) => button.textContent.trim() === "Continue")); return true;`);
    await tab.waitFor(`!!window.theSheet.querySelector('img[src^="blob:"]') && [...window.theSheet.querySelectorAll("button")].some((button) => button.textContent.trim() === "Copy setup key")`, "the setup key was shown");

    const closing = await inPage<State & { same: boolean; image: boolean; loads: boolean; reachable: number }>(
      tab,
      keyStep,
      `finish();
       const image = sheet().querySelector('img[src^="blob:"]');
       const address = image.src;
       const before = words();
       await press(closer());
       hold(sheet(), 0);
       const at = { ...state(), same: words() === before, image: sheet().querySelector('img[src^="blob:"]') === image, reachable: reachable() };
       const loads = await fetch(address).then(() => true, () => false);
       return { ...at, loads };`,
    );
    expect(closing).toMatchObject({ open: false, inert: true, drawn: true, translate: "0px 0%", moving: CLOSING_ON_A_PHONE, same: true, image: true, loads: false, reachable: 0 });
    await inPage(tab, keyStep, `finish(); return true;`);
    await tab.waitFor(`window.theSheet.textContent === "" && !window.theSheet.querySelector("img, a")`, "the key, its link and its QR code were gone once the sheet had gone");
  });
});
