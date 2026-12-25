import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, PNG } from "../db/helpers";
import { SEALED_LABEL, sealImage } from "../db/sealed-files";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Rows, pictures and messages arriving (USE-312; docs/DESIGN.md, look A's
// moments 6, 8, 9 and 14), in Chrome with the built app's styles:
// - home's rows fade in over 100ms as they replace the loading rows, once;
// - the item page's parts, all but its heading, fade in the same way as they
//   replace its loading state, once, while the heading is drawn at once;
// - the loading bars' band waits 300ms, then crosses every 1.6s, linear: the
//   page's colour at 50%, 40% of a bar wide, moved by its translate;
// - a row saved on home starts on `accent-tint`, in light and in dark, which
//   fades to nothing over 600ms, linear, while the row keeps its height and
//   the rows below stay where they moved to, with focus left on Save;
// - a failed save's error fades in over 100ms and never slides, with focus
//   left in the field;
// - the item page's picture fades in over 180ms when it arrives;
// - with "Remove animations" on, the saved row's colour fade still plays,
//   and everything else shows at once, with the bars still.
// The page's animations play at a hundredth of their speed, from the page's
// load on, so that each check reads them while they are still under way.
// Each case has a Chrome of its own: with the Mac's display asleep, Chrome
// for Testing stops drawing frames about a minute after it starts.
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const local = inject("supabase");
const ARRIVE = "cubic-bezier(0.2, 0, 0, 1)";
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
// `--accent-tint` in src/app/globals.css, as Chrome gives it.
const TINT: Record<Theme, string> = { light: "rgb(228, 238, 233)", dark: "rgb(36, 53, 47)" };
const COULD_NOT_SAVE = "Couldn't save. Check your connection and try again.";

let app: BuiltApp;
let chrome: Chrome;
let user: SessionUser;
let picture: string;

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that a save
  // from the sheet can be sealed and the picture opened, and with the secret
  // key, which the image route reads the stored picture with.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  user = await signIn(await createUserWithData("arrive-motion"), { secure: true });
  // A picture of the account's, stored sealed as a confirmed save leaves it.
  picture = randomUUID();
  const original = `${user.id}/${picture}.png`;
  expect((await admin.storage.from("items").upload(original, await sealImage(user.id, picture, PNG), { contentType: SEALED_LABEL })).error).toBeNull();
  expect((await admin.from("items").insert({ id: picture, user_id: user.id, kind: "image", status: "ready", file_path: original, skip_ai: true })).error).toBeNull();
  await parkQueuedJobs(user);
}, 90_000);

afterAll(async () => {
  app?.stop();
  if (user) await deleteUser(user);
});

beforeEach(async () => {
  chrome = await launchChrome();
}, 30_000);

afterEach(async () => {
  await chrome?.close();
});

// Run in the page before each check.
const PARTS = `
  const sheet = () => document.querySelector('dialog[aria-labelledby="save-heading"]');
  const field = () => document.getElementById("save-text");
  const shownSave = () => [...document.querySelectorAll("button")].find((button) => button.closest("dialog") === null && button.textContent.trim() === "Save" && button.checkVisibility());
  const rows = () => [...document.querySelectorAll("main li")].filter((row) => row.querySelector('a[href^="/items/"]'));
  const rowOf = (text) => rows().find((row) => row.textContent.includes(text));
  const errorLine = () => [...(sheet()?.querySelectorAll('[role="alert"] p') ?? [])].find((line) => line.textContent.includes(${JSON.stringify(COULD_NOT_SAVE)}));
  const focused = () => document.activeElement === field() ? "field" : document.activeElement === shownSave() ? "save" : document.activeElement?.tagName ?? null;
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  // Every animation and transition, its length, curve and keyframes, and whether any of them moves or sizes something.
  const MOVES = ["translate", "transform", "top", "bottom", "left", "right", "height", "width", "marginTop", "marginBottom", "scale"];
  const info = (a) => {
    const timing = a.effect.getTiming();
    const frames = a.effect.getKeyframes();
    return {
      name: a.animationName ?? a.transitionProperty ?? "script",
      on: a.effect.pseudoElement ?? a.effect.target.tagName.toLowerCase(),
      ms: Math.round(timing.duration),
      delay: timing.delay,
      forever: timing.iterations === Infinity,
      easing: timing.easing,
      frames: frames.map(({ offset, easing, opacity, translate }) => ({ offset, easing, opacity, translate })),
      moves: frames.some((frame) => MOVES.some((property) => property in frame)),
    };
  };
  const on = (element) => document.getAnimations().filter((a) => a.effect?.target === element);
  const hold = (animations, ms) => { for (const a of animations) { a.pause(); a.currentTime = ms; } };
  // The sheet's own transitions, and home's first-load fade, which every case but the first lets run out.
  const finishSheet = () => { for (const a of document.getAnimations()) if (a.transitionProperty) a.finish(); };
  const finishFirstLoad = () => { for (const a of document.getAnimations()) if (a.animationName === "fade-in") a.finish(); };
`;

/** A tab in front, 320px wide, signed in, on `page`, in `theme`, its animations slowed from the load on. */
async function tabOn(page: string, until: string, options: { theme?: Theme; reduced?: boolean } = {}): Promise<ChromeTab> {
  const { theme = "light", reduced = false } = options;
  const tab = await chrome.newTab();
  await tab.bringToFront();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: theme },
      { name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" },
    ],
  });
  await tab.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await tab.send("Animation.enable");
  await tab.send("Animation.setPlaybackRate", { playbackRate: 0.01 });
  await tab.setCookies(app.base, user.jar);
  await tab.open(`${app.base}${page}`, { until });
  return tab;
}

const home = (options: { theme?: Theme; reduced?: boolean } = {}) => tabOn("/", `(() => { ${PARTS} return !!shownSave() && !!sheet() && rows().length > 0; })()`, options);

/** Runs `script` in the page with PARTS, and returns its value, awaited. */
const inPage = <T>(tab: ChromeTab, script: string) => tab.run(`(async () => { ${PARTS} ${script} })()`) as Promise<T>;

/** Opens the add sheet with a tap on Save, lets it finish opening, and types `text` into its field. */
async function typeInSheet(tab: ChromeTab, text: string) {
  await inPage(tab, `finishFirstLoad(); shownSave().focus(); shownSave().click(); await settled(); finishSheet(); return true;`);
  await tab.send("Input.insertText", { text });
}

type Motion = { name: string; on: string; ms: number; delay: number; forever: boolean; easing: string; frames: { offset: number; easing: string; opacity?: string; translate?: string }[]; moves: boolean };

describe("home's rows and loading bars (USE-312)", () => {
  it("the rows fade in over 100ms as they replace the loading rows, and lose the fade once it has played", async () => {
    const tab = await home();
    const fading = await inPage<{ around: number; motion: Motion[] }>(
      tab,
      `const wrapper = document.querySelector(".rows-arrive"); return { around: wrapper ? rows().filter((row) => wrapper.contains(row)).length : 0, motion: wrapper ? on(wrapper).map(info) : [] };`,
    );
    expect(fading.around).toBeGreaterThan(0);
    expect(fading.motion).toEqual([
      {
        name: "fade-in",
        on: "div",
        ms: 100,
        delay: 0,
        forever: false,
        easing: "linear",
        frames: [
          { offset: 0, easing: ARRIVE, opacity: "0" },
          { offset: 1, easing: ARRIVE, opacity: "1" },
        ],
        moves: false,
      },
    ]);
    await inPage(tab, `finishFirstLoad(); return true;`);
    await tab.waitFor(`document.querySelector(".rows-arrive") === null`, "the fade's class to go");
    expect(await inPage<number>(tab, `return rows().length;`)).toBeGreaterThan(0);
  });

  it("the loading bars: after 300ms a band of the page's colour at 50%, 40% of a bar wide, crosses them from left to right every 1.6s, linear, moved by its translate", async () => {
    const tab = await home();
    const band = await inPage<{ motion: Motion[]; width: string; colour: string; mixed: string; clipped: string; at: string[] }>(
      tab,
      // A loading bar as ListSkeleton draws one, 200px wide, in the page's own styles.
      `const bar = document.createElement("div");
       bar.className = "loading-bar h-3 rounded-full bg-sunken";
       bar.style.width = "200px";
       document.querySelector("main").append(bar);
       const motion = on(bar);
       const layer = getComputedStyle(bar, "::after");
       const probe = document.createElement("i");
       probe.style.backgroundColor = "color-mix(in oklab, " + getComputedStyle(document.documentElement).getPropertyValue("--background").trim() + " 50%, transparent)";
       document.body.append(probe);
       const at = (ms) => { hold(motion, ms); return getComputedStyle(bar, "::after").translate; };
       return { motion: motion.map(info), width: layer.width, colour: layer.backgroundColor, mixed: getComputedStyle(probe).backgroundColor, clipped: getComputedStyle(bar).overflow, at: [at(0), at(299), at(1100), at(1899), at(2700)] };`,
    );
    expect(band.motion).toEqual([
      {
        name: "loading-band",
        on: "::after",
        ms: 1600,
        delay: 300,
        forever: true,
        easing: "linear",
        frames: [
          { offset: 0, easing: "linear", translate: "-100%" },
          { offset: 1, easing: "linear", translate: "250%" },
        ],
        moves: true,
      },
    ]);
    expect(band.width).toBe("80px");
    expect(band.colour).toBe(band.mixed);
    expect(band.colour).toMatch(/ \/ 0\.5\)$/);
    // Off the bar's left end while it waits, so a load faster than 300ms never shows it; half way at 800ms of its 1.6s; and round again.
    expect(band.clipped).toBe("hidden");
    expect(band.at).toEqual(["-100%", "-100%", "75%", expect.stringMatching(/^249\.\d+%$/), "75%"]);
  });

  it('with "Remove animations" on: the rows show at once, the bars stay still, and the fade\'s class goes as the rows are drawn', async () => {
    const tab = await home({ reduced: true });
    const still = await inPage<{ wrapper: boolean; motion: Motion[]; bar: Motion[]; translate: string }>(
      tab,
      `const bar = document.createElement("div");
       bar.className = "loading-bar h-3 rounded-full bg-sunken";
       bar.style.width = "200px";
       document.querySelector("main").append(bar);
       const ours = document.getAnimations().filter((a) => a.animationName === "fade-in" || a.animationName === "loading-band");
       return { wrapper: document.querySelector(".rows-arrive") !== null, motion: ours.map(info), bar: on(bar).map(info), translate: getComputedStyle(bar, "::after").translate };`,
    );
    expect(still).toEqual({ wrapper: false, motion: [], bar: [], translate: "-100%" });
  });
});

type Tinted = { opacity: string; colour: string; height: number; below: number };
type Saved = { tinted: boolean; tints: Motion[]; others: Motion[]; start: Tinted; half: Tinted; focus: string | null };

/** Saves `text` from the add sheet, and reads the new row's tint held at its start and half way. */
async function saveAndRead(tab: ChromeTab, text: string): Promise<{ before: number; saved: Saved }> {
  const before = await inPage<number>(tab, `return rows()[0].getBoundingClientRect().top + scrollY;`);
  await inPage(tab, `window.below = rows()[0]; return true;`);
  await typeInSheet(tab, text);
  await inPage(tab, `sheet().querySelector('button[type="submit"]').click(); return true;`);
  await tab.waitFor(`(() => { ${PARTS} return !!rowOf(${JSON.stringify(text)}) && !sheet().open; })()`, "the saved row, with the sheet closing");
  const saved = await inPage<Saved>(
    tab,
    `const row = rowOf(${JSON.stringify(text)});
     const tints = on(row).filter((a) => a.effect.pseudoElement === "::before");
     // Anything else running on the list or a row: a row growing or moving would be here.
     // A pending row's spinner turns inside its row, and is not one.
     const list = row.parentElement;
     const others = document.getAnimations().filter((a) => (a.effect?.target === list || a.effect?.target?.parentElement === list) && !tints.includes(a)).map(info);
     const at = (ms) => {
       hold(tints, ms);
       const layer = getComputedStyle(row, "::before");
       return { opacity: layer.opacity, colour: layer.backgroundColor, height: row.getBoundingClientRect().height, below: window.below.getBoundingClientRect().top + scrollY };
     };
     return { tinted: row.classList.contains("arrive-tint"), tints: tints.map(info), others, start: at(0), half: at(300), focus: focused() };`,
  );
  return { before, saved };
}

const TINT_FADE: Motion = {
  name: "script",
  on: "::before",
  ms: 600,
  delay: 0,
  forever: false,
  easing: "linear",
  frames: [{ offset: 0, easing: "linear", opacity: "1" }],
  moves: false,
};

describe("a row saved on home (USE-312)", () => {
  it.each(THEMES)("in %s: appears in place at full height on the accent tint, which fades to nothing over 600ms, linear, with the rows below moved once and focus left on Save", async (theme) => {
    const tab = await home({ theme });
    const note = `Made-up note for the ${theme} tint ${randomUUID().slice(0, 8)}`;
    const { before, saved } = await saveAndRead(tab, note);
    expect(saved.tinted).toBe(true);
    expect(saved.tints).toEqual([TINT_FADE]);
    expect(saved.others).toEqual([]);
    expect(saved.start).toMatchObject({ opacity: "1", colour: TINT[theme] });
    expect(saved.half).toMatchObject({ opacity: "0.5", colour: TINT[theme] });
    // At full height from the start, and the row that was first moved down by it once.
    expect(saved.start.height).toBeGreaterThanOrEqual(64);
    expect(saved.half.height).toBe(saved.start.height);
    expect(saved.start.below - before).toBeGreaterThanOrEqual(saved.start.height);
    expect(saved.half.below).toBe(saved.start.below);
    expect(saved.focus).toBe("save");

    // Once it has run, the row is as any other, and focus has not moved.
    await inPage(tab, `for (const a of on(rowOf(${JSON.stringify(note)}))) a.finish(); return true;`);
    await tab.waitFor(`(() => { ${PARTS} return !rowOf(${JSON.stringify(note)}).classList.contains("arrive-tint"); })()`, "the tint's class to go");
    expect(await inPage(tab, `const row = rowOf(${JSON.stringify(note)}); return { layer: getComputedStyle(row, "::before").content, focus: focused() };`)).toEqual({ layer: "none", focus: "save" });
  });

  it('with "Remove animations" on, the colour fade still plays: it is colour only', async () => {
    const tab = await home({ reduced: true });
    const { saved } = await saveAndRead(tab, `Made-up note for the reduced tint ${randomUUID().slice(0, 8)}`);
    expect(saved.tints).toEqual([TINT_FADE]);
    expect(saved.others).toEqual([]);
    expect(saved.start).toMatchObject({ opacity: "1", colour: TINT.light });
    expect(saved.half.opacity).toBe("0.5");
  });
});

type Shown = { before: string | null; motion: Motion[]; opacity: string; translate: string; focus: string | null };

/** Sends a save from the sheet that fails as on a phone with no signal, and reads its error line as it appears. */
async function failedSave(tab: ChromeTab): Promise<Shown> {
  await typeInSheet(tab, "Made-up note that can't be sent");
  const before = await inPage<string | null>(
    tab,
    `window.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
     const focus = focused();
     sheet().querySelector('button[type="submit"]').click();
     return focus;`,
  );
  await tab.waitFor(`(() => { ${PARTS} return !!errorLine(); })()`, "the error line");
  const shown = await inPage<Omit<Shown, "before">>(
    tab,
    `const line = errorLine();
     const motion = document.getAnimations().filter((a) => line.contains(a.effect?.target));
     hold(motion, 0);
     return { motion: motion.map(info), opacity: getComputedStyle(line).opacity, translate: getComputedStyle(line).translate, focus: focused() };`,
  );
  return { before, ...shown };
}

describe("a message appearing (USE-312)", () => {
  it("a failed save's error fades in over 100ms and never slides, and focus stays in the field", async () => {
    const tab = await home();
    expect(await failedSave(tab)).toEqual({
      before: "field",
      motion: [{ name: "script", on: "p", ms: 100, delay: 0, forever: false, easing: ARRIVE, frames: [{ offset: 0, easing: "linear", opacity: "0" }], moves: false }],
      opacity: "0",
      translate: "none",
      focus: "field",
    });
  });

  it('with "Remove animations" on, it shows at once', async () => {
    const tab = await home({ reduced: true });
    expect(await failedSave(tab)).toEqual({ before: "field", motion: [], opacity: "1", translate: "none", focus: "field" });
  });
});

/** Goes from home to the picture's item page, as a tap on its row does, and reads the picture as it arrives. */
async function pictureArriving(tab: ChromeTab): Promise<{ motion: Motion[]; opacity: string }> {
  await inPage(tab, `finishFirstLoad(); document.querySelector('main a[href="/items/${picture}"]').click(); return true;`);
  await tab.waitFor(`(() => { const image = document.querySelector('img[alt="Saved image"]'); return !!image && image.classList.contains("w-full"); })()`, "the picture to arrive");
  return inPage(
    tab,
    `const image = document.querySelector('img[alt="Saved image"]');
     const motion = on(image);
     hold(motion, 0);
     return { motion: motion.map(info), opacity: getComputedStyle(image).opacity };`,
  );
}

describe("a picture arriving on the item page (USE-312)", () => {
  it("fades in over 180ms over its placeholder", async () => {
    const tab = await home();
    expect(await pictureArriving(tab)).toEqual({
      motion: [
        {
          name: "opacity",
          on: "img",
          ms: 180,
          delay: 0,
          forever: false,
          easing: ARRIVE,
          frames: [
            { offset: 0, easing: "linear", opacity: "0" },
            { offset: 1, easing: "linear", opacity: "1" },
          ],
          moves: false,
        },
      ],
      opacity: "0",
    });
  });

  it('with "Remove animations" on, it shows at once', async () => {
    const tab = await home({ reduced: true });
    expect(await pictureArriving(tab)).toEqual({ motion: [], opacity: "1" });
  });
});

type Arrived = { classed: boolean; parts: { motion: Motion[]; opacity: string }[]; heading: Motion[]; opacity: string[] };

/** Opens the picture's item page by its address, and reads each part the page drew under its heading, held at its fade's start, and the heading and everything around it. */
async function itemArriving(options: { reduced?: boolean } = {}): Promise<{ tab: ChromeTab; arrived: Arrived }> {
  const tab = await tabOn(`/items/${picture}`, `!!document.querySelector("main article > header > h1")`, options);
  const arrived = await inPage<Arrived>(
    tab,
    `const article = document.querySelector("main article");
     const header = article.querySelector(":scope > header");
     const h1 = header.querySelector(":scope > h1");
     // The header's other lines, and the rest of the article. A closed sheet isn't drawn, so it has nothing to fade.
     const parts = [...[...header.children].filter((part) => part !== h1), ...[...article.children].filter((part) => part !== header)].filter((part) => part.checkVisibility());
     const motion = parts.map(on);
     hold(motion.flat(), 0);
     const around = [];
     for (let element = h1; element; element = element.parentElement) around.push(element);
     return { classed: article.classList.contains("item-arrive"), parts: parts.map((part, n) => ({ motion: motion[n].map(info), opacity: getComputedStyle(part).opacity })), heading: around.flatMap(on).map(info), opacity: around.map((element) => getComputedStyle(element).opacity) };`,
  );
  return { tab, arrived };
}

describe("the item page replacing its loading state (USE-312)", () => {
  it("everything but the heading fades in over 100ms, the heading is drawn at once, and the fade's class goes once it has played", async () => {
    const { tab, arrived } = await itemArriving();
    expect(arrived.classed).toBe(true);
    // The metadata line, the edit button, the status region, the picture and Delete at least.
    expect(arrived.parts.length).toBeGreaterThanOrEqual(4);
    const fade = { name: "fade-in", ms: 100, delay: 0, forever: false, easing: "linear", frames: [{ offset: 0, easing: ARRIVE, opacity: "0" }, { offset: 1, easing: ARRIVE, opacity: "1" }], moves: false };
    for (const part of arrived.parts) expect(part).toEqual({ motion: [{ ...fade, on: expect.any(String) }], opacity: "0" });
    expect(arrived.heading).toEqual([]);
    expect(arrived.opacity.filter((opacity) => opacity !== "1")).toEqual([]);
    await inPage(tab, `finishFirstLoad(); return true;`);
    await tab.waitFor(`document.querySelector("main .item-arrive") === null && document.querySelector("main article") !== null`, "the fade's class to go");
  });

  it('with "Remove animations" on, it all shows at once, and the fade\'s class goes as the page is drawn', async () => {
    const { tab, arrived } = await itemArriving({ reduced: true });
    expect(arrived.parts.length).toBeGreaterThanOrEqual(4);
    expect(arrived.parts.filter((part) => part.motion.length > 0 || part.opacity !== "1")).toEqual([]);
    expect(arrived.heading).toEqual([]);
    expect(arrived.opacity.filter((opacity) => opacity !== "1")).toEqual([]);
    await tab.waitFor(`document.querySelector("main .item-arrive") === null`, "the fade's class to go");
  });
});
