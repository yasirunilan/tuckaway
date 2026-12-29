import { randomUUID } from "node:crypto";

import postgres from "postgres";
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
// - "Couldn't load this item" replaces it with the same fade, as one block,
//   once, and "Page not found" at once;
// - the loading bars' band waits 300ms, then crosses every 1.6s, linear: the
//   page's colour at 50%, 40% of a bar wide, moved by its translate;
// - a row saved on home starts on `accent-tint`, in light and in dark, which
//   fades to nothing over 600ms, linear, while the row keeps its height and
//   the rows below stay where they moved to, with focus left on Save;
// - a failed save's "Not saved" line, reason and buttons fade in over 100ms
//   as one, and never slide, while its title shows at once, with focus left
//   on Save, where the sheet closing at the tap put it (USE-172); the same
//   for a save answered busy (USE-162), with B6's words;
// - the item page's picture fades in over 180ms when it arrives, and at 320px
//   with 200% text the box of one whose shape isn't known yet is 4:3 until
//   then, takes the picture's shape in the frame its fade starts, and keeps
//   it after (the box of one tapped with its picture shown on its row:
//   picture-shape.test.ts);
// - with "Remove animations" on, the saved row's colour fade still plays,
//   and everything else shows at once, with the bars still.
// The page's animations play at a hundredth of their speed, from the page's
// load on, so that each check reads them while they are still under way. A
// fade that replaces a loading state is also held where it is as soon as the
// page shows what replaced it: the tab's load then waits for the page's
// requests to settle, for up to ten seconds, about as long as the slowed fade
// itself, so a read after that wait could find it over.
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
// A row's reason when its save gets no answer (USE-172, section 6).
const NOT_REACHED = "Tuckaway couldn't be reached. Check your connection and try again.";
// How a save fails, by the page's own fetch replaced in the page: with no
// answer, as on a phone with no signal, or with USE-162's busy answer to the
// save itself; and the row's reason then.
const FAILS = {
  offline: { reason: NOT_REACHED, page: `window.fetch = () => Promise.reject(new TypeError("Failed to fetch"));` },
  busy: {
    reason: "Tuckaway is busy right now. Wait a minute, then try again.",
    page: `const real = window.fetch.bind(window);
     window.fetch = (input, init) => (String(input) === "/api/capture" && init?.method === "POST"
       ? Promise.resolve(Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": "60" } }))
       : real(input, init));`,
  },
} as const;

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

// The project's own hook limit, which leaves room for a second start after
// one that gave no answer in 15 seconds (USE-340).
beforeEach(async () => {
  chrome = await launchChrome();
}, 60_000);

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
  // The part of a row that says it isn't saved, and why: what fades in as the row turns.
  const notSavedPart = (reason) => [...document.querySelectorAll("main li [data-fade-in]")].find((part) => part.textContent.includes(reason));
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
  // A change between pages (USE-310) animates its pictures of the page on the document's root: those are page-change.test.ts's.
  const changing = (a) => a.effect?.pseudoElement?.startsWith("::view-transition") ?? false;
  const on = (element) => document.getAnimations().filter((a) => a.effect?.target === element && !changing(a));
  // Ends a change between pages at once, as a touch does, so that what it holds back (the item's answer) is drawn.
  const endChanges = () => { document.activeViewTransition?.skipTransition(); for (const a of document.getAnimations()) if (changing(a)) a.finish(); };
  const hold = (animations, ms) => { for (const a of animations) { a.pause(); a.currentTime = ms; } };
  // The sheet's own transitions, and home's first-load fade, which every case but the first lets run out.
  const finishSheet = () => { for (const a of document.getAnimations()) if (a.transitionProperty) a.finish(); };
  const finishFirstLoad = () => { for (const a of document.getAnimations()) if (a.animationName === "fade-in") a.finish(); };
`;

// Run in the page as soon as `until` holds, before the load's wait for the page's requests. Never a change
// between pages, which would then hold back everything React draws after it.
const HOLD_ARRIVAL = `(() => { for (const a of document.getAnimations()) if (a.animationName === "fade-in" && !a.effect?.pseudoElement) a.pause(); return true; })()`;

/** A tab in front, 320px wide, signed in, on `page`, in `theme`, its animations slowed from the load on, and what replaced the loading state held at once (HOLD_ARRIVAL). */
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
  await tab.open(`${app.base}${page}`, { until, then: HOLD_ARRIVAL });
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

type Shown = { before: string | null; motion: Motion[]; opacity: string; translate: string; title: Motion[]; focus: string | null };

/** Sends a save from the sheet that fails as `cause` says, and reads its row's "Not saved" part as it appears (USE-172). */
async function failedSave(tab: ChromeTab, cause: keyof typeof FAILS = "offline"): Promise<Shown> {
  const { reason, page } = FAILS[cause];
  await typeInSheet(tab, "Made-up note that can't be sent");
  const before = await inPage<string | null>(
    tab,
    `${page}
     const focus = focused();
     sheet().querySelector('button[type="submit"]').click();
     return focus;`,
  );
  await tab.waitFor(`(() => { ${PARTS} return !!notSavedPart(${JSON.stringify(reason)}); })()`, "the row's Not saved part");
  const shown = await inPage<Omit<Shown, "before">>(
    tab,
    `const line = notSavedPart(${JSON.stringify(reason)});
     const motion = document.getAnimations().filter((a) => line.contains(a.effect?.target));
     const title = line.previousElementSibling;
     hold(motion, 0);
     return { motion: motion.map(info), opacity: getComputedStyle(line).opacity, translate: getComputedStyle(line).translate, title: on(title).map(info), focus: focused() };`,
  );
  return { before, ...shown };
}

describe("a message appearing (USE-312)", () => {
  it("a failed save's Not saved line, reason and buttons fade in as one over 100ms and never slide, its title shows at once, and focus stays on Save", async () => {
    const tab = await home();
    expect(await failedSave(tab)).toEqual({
      before: "field",
      motion: [{ name: "script", on: "div", ms: 100, delay: 0, forever: false, easing: ARRIVE, frames: [{ offset: 0, easing: "linear", opacity: "0" }], moves: false }],
      opacity: "0",
      translate: "none",
      title: [],
      focus: "save",
    });
  });

  it('with "Remove animations" on, it shows at once', async () => {
    const tab = await home({ reduced: true });
    expect(await failedSave(tab)).toEqual({ before: "field", motion: [], opacity: "1", translate: "none", title: [], focus: "save" });
  });

  // USE-162's busy answer reaches the row as any cause does (the product owner's ruling 3295980c on USE-172).
  it("a save answered busy: its Not saved line, B6's reason and buttons fade in as one over 100ms and never slide, its title shows at once, and focus stays on Save", async () => {
    const tab = await home();
    expect(await failedSave(tab, "busy")).toEqual({
      before: "field",
      motion: [{ name: "script", on: "div", ms: 100, delay: 0, forever: false, easing: ARRIVE, frames: [{ offset: 0, easing: "linear", opacity: "0" }], moves: false }],
      opacity: "0",
      translate: "none",
      title: [],
      focus: "save",
    });
  });

  it('a save answered busy, with "Remove animations" on: it shows at once', async () => {
    const tab = await home({ reduced: true });
    expect(await failedSave(tab, "busy")).toEqual({ before: "field", motion: [], opacity: "1", translate: "none", title: [], focus: "save" });
  });
});

/** Goes from home to the picture's item page, as a tap on its row does, ending the change between pages at once, and reads the picture as it arrives. */
async function pictureArriving(tab: ChromeTab): Promise<{ motion: Motion[]; opacity: string }> {
  await inPage(tab, `finishFirstLoad(); document.querySelector('main a[href="/items/${picture}"]').click(); return true;`);
  await tab.waitFor(`(() => { ${PARTS} endChanges(); const image = document.querySelector('img[alt="Saved image"]'); return !!image && !image.classList.contains("opacity-0"); })()`, "the picture to arrive");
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

  // The product owner's rule for a picture whose shape isn't known before it
  // loads (USE-338): its box changes size at most once, in the frame the
  // picture starts to fade in, never in two steps and never after the fade.
  // Its row has no small copy, and so no shape to hand on: an item of its
  // own, since the page makes the copy once it has shown the picture.
  it("at 320px with 200% text, the box of a picture whose row shows none keeps the 4:3 loading shape until the picture shows, takes the picture's shape once, in the frame its fade starts, and keeps it after the fade", async () => {
    const bare = randomUUID();
    const original = `${user.id}/${bare}.png`;
    expect((await admin.storage.from("items").upload(original, await sealImage(user.id, bare, PNG), { contentType: SEALED_LABEL })).error).toBeNull();
    expect((await admin.from("items").insert({ id: bare, user_id: user.id, kind: "image", status: "ready", file_path: original, skip_ai: true })).error).toBeNull();
    const tab = await home();
    await tab.run(`(document.documentElement.style.fontSize = "200%", document.fonts.ready.then(() => true))`);
    // Every answer takes 400ms more, so the loading box is drawn for a number of frames before the picture arrives.
    await tab.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: -1, uploadThroughput: -1 });
    // In every frame from the tap on: the box's size, whether the picture is drawn in it, and whether its fade is under way.
    await inPage(
      tab,
      `finishFirstLoad();
       window.__frames = [];
       const sample = () => {
         // The change between pages is ended as it starts.
         endChanges();
         const image = document.querySelector('main img[alt="Saved image"]');
         if (image) {
           const box = image.parentElement.getBoundingClientRect();
           window.__frames.push({ width: box.width, height: box.height, shown: !image.classList.contains("opacity-0"), fading: image.getAnimations().some((a) => a.transitionProperty === "opacity" && a.playState !== "finished") });
         }
         window.__sampling = requestAnimationFrame(sample);
       };
       window.__sampling = requestAnimationFrame(sample);
       document.querySelector('main a[href="/items/${bare}"]').click();
       return true;`,
    );
    await tab.waitFor(`window.__frames.filter((frame) => frame.shown).length >= 10`, "ten frames of the picture fading in");
    await tab.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    const faded = await inPage<number>(tab, `for (const a of document.querySelector('main img[alt="Saved image"]').getAnimations()) a.finish(); return window.__frames.length;`);
    await tab.waitFor(`window.__frames.length >= ${faded} + 10`, "ten frames after the fade");
    const frames = await inPage<{ width: number; height: number; shown: boolean; fading: boolean }[]>(tab, `cancelAnimationFrame(window.__sampling); return window.__frames;`);

    const first = frames.findIndex((frame) => frame.shown);
    // The loading box was drawn, and then the picture, which stayed.
    expect(first).toBeGreaterThan(0);
    expect(frames.slice(first).filter((frame) => !frame.shown)).toEqual([]);
    // The column's width, the same in every frame: 320px less the page's side margins, which grow with the text (256px at 200%).
    const widths = new Set(frames.map((frame) => frame.width));
    expect(widths.size).toBe(1);
    const [width] = widths;
    expect(width).toBe(256);
    // 4:3 of it until the picture shows.
    expect(new Set(frames.slice(0, first).map((frame) => frame.height))).toEqual(new Set([(width * 3) / 4]));
    // From the frame the picture shows on, one size: the made-up picture's own, 1 by 1, at the column's width.
    expect(new Set(frames.slice(first).map((frame) => frame.height))).toEqual(new Set([width]));
    // In that frame the fade has started.
    expect(frames[first].fading).toBe(true);
    // After the fade, the box stays as it was.
    expect(frames.slice(faded).filter((frame) => frame.fading || frame.height !== width)).toEqual([]);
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

/** Holds every read of the items table while `during` runs, as a database that doesn't answer: the item page's read gives up after 5 seconds. */
async function withItemsHeld<T>(during: () => Promise<T>): Promise<T> {
  const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
  let letGo = () => {};
  const released = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  let taken = () => {};
  const locked = new Promise<void>((resolve) => {
    taken = resolve;
  });
  const holding = sql.begin(async (tx) => {
    await tx`set local lock_timeout = '10s'`;
    await tx`set local idle_in_transaction_session_timeout = '60s'`;
    await tx`lock table public.items in access exclusive mode`;
    taken();
    await released;
  });
  try {
    await Promise.race([locked, holding]);
    return await during();
  } finally {
    letGo();
    await holding;
    await sql.end();
  }
}

const COULD_NOT_LOAD = "Couldn't load this item";
type Replaced = { heading: string | null; classed: boolean; motion: Motion[]; inside: Motion[]; opacity: string };

/** Opens the picture's item page by its address while its read can't be answered, and reads "Couldn't load this item" as it replaces the loading state, its fade held at the start. */
async function errorArriving(options: { reduced?: boolean } = {}): Promise<{ tab: ChromeTab; replaced: Replaced }> {
  const tab = await withItemsHeld(() => tabOn(`/items/${picture}`, `[...document.querySelectorAll("main h1")].some((h1) => h1.textContent === ${JSON.stringify(COULD_NOT_LOAD)})`, options));
  const replaced = await inPage<Replaced>(
    tab,
    `const alert = document.querySelector('main section[role="alert"]');
     const block = alert.parentElement;
     const motion = on(block);
     hold(motion, 0);
     return { heading: alert.querySelector("h1")?.textContent ?? null, classed: block.classList.contains("rows-arrive"), motion: motion.map(info), inside: [alert, ...alert.querySelectorAll("*")].flatMap(on).map(info), opacity: getComputedStyle(block).opacity };`,
  );
  return { tab, replaced };
}

describe("the item page's error replacing its loading state (USE-312)", () => {
  it(`"${COULD_NOT_LOAD}" fades in over 100ms as one block, as home's error does, and the fade's class goes once it has played`, async () => {
    const { tab, replaced } = await errorArriving();
    expect(replaced).toEqual({
      heading: COULD_NOT_LOAD,
      classed: true,
      motion: [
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
      ],
      inside: [],
      opacity: "0",
    });
    await inPage(tab, `finishFirstLoad(); return true;`);
    await tab.waitFor(`document.querySelector("main .rows-arrive") === null && document.querySelector('main section[role="alert"]') !== null`, "the fade's class to go");
  });

  it(`with "Remove animations" on, "${COULD_NOT_LOAD}" shows at once, and the fade's class goes as it is drawn`, async () => {
    const { tab, replaced } = await errorArriving({ reduced: true });
    expect(replaced).toMatchObject({ heading: COULD_NOT_LOAD, motion: [], inside: [], opacity: "1" });
    await tab.waitFor(`document.querySelector("main .rows-arrive") === null`, "the fade's class to go");
  });

  it('"Page not found" replaces it at once, with no fade', async () => {
    const tab = await tabOn(`/items/${randomUUID()}`, `[...document.querySelectorAll("main h1")].some((h1) => h1.textContent === "Page not found")`);
    const shown = await inPage<{ fades: Motion[]; opacity: string[] }>(
      tab,
      `const h1 = [...document.querySelectorAll("main h1")].find((h1) => h1.textContent === "Page not found");
       const around = [];
       for (let element = h1; element; element = element.parentElement) around.push(element);
       const fades = document.getAnimations().filter((a) => !changing(a) && (a.animationName === "fade-in" || a.effect?.getKeyframes().some((frame) => "opacity" in frame)));
       return { fades: fades.map(info), opacity: [...around, ...h1.closest("main").querySelectorAll("*")].map((element) => getComputedStyle(element).opacity) };`,
    );
    expect(shown.fades).toEqual([]);
    expect(shown.opacity.filter((opacity) => opacity !== "1")).toEqual([]);
  });
});
