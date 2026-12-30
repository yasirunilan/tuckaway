import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { SIGNED_OUT_EVERYWHERE_PATH } from "@/lib/auth/ended-marker";
import { SESSION_CHECK_PATH } from "@/lib/auth/page-account";
import { RETRY_WAITS_MS } from "@/lib/import/run";

import { clientWithJar, signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, PNG, type TestUser } from "../db/helpers";
import { totp } from "../db/totp";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A button pressed again after an error moves nothing while it waits
// (USE-241; docs/DESIGN.md, Components, "Busy button", "Nothing moves while
// it waits"), on the built app in Chrome: every busy button that has a
// message above it, at 320px with 200% text, with its sheet or page scrolled
// to the end and partway, and at 1280px. Where a button has others next to
// it, they stay put as well, also at 768px and with 150% and 200% text, on a
// first press too. So do a running import's, while one reads "Checking…"
// (USE-393).
//
// Each request is held in the page, so the wait lasts as long as the test
// needs, and answered there as the server or the proxy answers it: nothing
// is saved, deleted or signed out. From the press to the answer, the
// button's place, the heading's, the sheet's edges and the scroll are read
// at every change of the page and in every frame, and must never differ.
// Meanwhile the message is not shown, not read and not focusable, and the
// answer is a new element, so a screen reader says it again. Each place's
// words and states are in src/app/kept-space.page.test.ts. Needs `pnpm
// build`, the local stack, and Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
type Window = { name: string; width: number; height: number; text: number; scrolled: number };
const WINDOWS: readonly Window[] = [
  { name: "320px, 200% text, scrolled to the end", width: 320, height: 640, text: 200, scrolled: 1 },
  { name: "320px, 200% text, scrolled partway", width: 320, height: 640, text: 200, scrolled: 0.5 },
  { name: "1280px", width: 1280, height: 900, text: 100, scrolled: 1 },
];
/** Some buttons sit side by side from 768px, each as wide as its label, and under each other on a phone. */
const BESIDE: readonly Window[] = [{ name: "280px, 200% text", width: 280, height: 640, text: 200, scrolled: 1 }, WINDOWS[0], ...[768, 1280].flatMap((width) => [100, 150, 200].map((text) => ({ name: `${width}px, ${text}% text`, width, height: 900, text, scrolled: 1 })))];

let app: BuiltApp;
let chrome: Chrome;
/** Their item, their token, and no authenticator app. */
let owner: TestUser;
let user: SessionUser;
/** Someone with the authenticator app on. */
let guarded: TestUser;
let guardedUser: SessionUser;

beforeAll(async () => {
  app = await startBuiltApp({
    CONTENT_KEY: process.env.CONTENT_KEY!,
    CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!,
    SUPABASE_SECRET_KEY: local.serviceRoleKey,
    // Sign-ups open, with the security check on and no secret for it: "Send
    // code" on the create step is then refused before any account is made.
    SIGN_UPS: "open",
    TERMS_URL: "https://example.com/terms",
    PRIVACY_URL: "https://example.com/privacy",
    TERMS_VERSION: "2026-12-01",
    BOT_CHECK: "",
    TURNSTILE_SECRET_KEY: "",
    VERCEL_ENV: "",
  });
  owner = await createUserWithData("pressed-again");
  guarded = await createUserWithData("pressed-again-guarded");
  await parkQueuedJobs(owner, guarded);
  const ready = await admin.from("items").update({ status: "ready" }).eq("id", owner.itemId);
  if (ready.error) throw new Error(`the item's status: ${ready.error.message}`);
  user = await signIn(owner, { secure: true });

  guardedUser = await signIn(guarded, { secure: true });
  const service = clientWithJar(guardedUser.jar, guardedUser.cookieOptions);
  const enrolled = await service.auth.mfa.enroll({ factorType: "totp" });
  if (enrolled.error) throw new Error(`enrol: ${enrolled.error.message}`);
  const verified = await service.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
  if (verified.error) throw new Error(`verify: ${verified.error.message}`);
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
  if (owner) await deleteUser(owner);
  if (guarded) await deleteUser(guarded);
});

// ---------------------------------------------------------------------------
// In the page
// ---------------------------------------------------------------------------

/**
 * How a held request is answered. `busy`: as the proxy answers a server
 * function (`action`) or an endpoint while Tuckaway is busy. `lost`: no
 * reply. `real`: it goes to the server now. Otherwise a status and a body.
 */
type Answer = "busy" | "lost" | "real" | { status: number; body?: unknown };

/**
 * `again.hold(what)`: the next request that changes something, a server
 * function's ("action") or one whose address holds `what`, waits for
 * `again.answer`. So does the next question whether the tab is still signed
 * in, for `SESSION_CHECK_PATH`. `again.uploads(how)`: from now on an import's
 * uploads never end ("wait"), or fail at once, each try as the one before
 * ("fail"). `again.watch(place)`: reads `place` at every change of the
 * page and in every frame, until `again.watched()` returns each different
 * thing it read.
 */
const KIT = `(() => {
  const real = window.fetch.bind(window);
  let holding = null, held = null, seen = null, watching = null, uploads = null;
  window.fetch = (input, init) => {
    const method = init?.method ?? input.method ?? "GET";
    const action = new Headers(init?.headers).has("next-action");
    const asks = method === "GET" || method === "HEAD";
    const wanted = holding !== null && asks === (holding === ${JSON.stringify(SESSION_CHECK_PATH)}) && (holding === "action" ? action : String(input.url ?? input).includes(holding));
    if (!wanted && uploads !== null && !asks && String(input.url ?? input).includes("/api/capture")) return uploads === "wait" ? new Promise(() => {}) : Promise.resolve(Response.json({}, { status: 500 }));
    if (!wanted) return real(input, init);
    holding = null;
    return new Promise((resolve, reject) => { held = { action, resolve, reject, go: () => resolve(real(input, init)) }; });
  };
  window.again = {
    hold(what) { holding = what; },
    isHeld: () => held !== null,
    uploads(how) { uploads = how; },
    answer(how) {
      const { action, resolve, reject, go } = held;
      held = null;
      if (how === "real") go();
      else if (how === "lost") reject(new TypeError("Failed to fetch"));
      else if (how !== "busy") resolve(new Response(how.body === undefined ? null : JSON.stringify(how.body), { status: how.status, headers: { "content-type": "application/json" } }));
      else if (action) resolve(new Response("session_busy", { status: 503, headers: { "content-type": "text/plain" } }));
      else resolve(Response.json({ error: "session_busy" }, { status: 503 }));
      return true;
    },
    watch(place) {
      seen = new Set();
      const look = () => seen.add(JSON.stringify(place()));
      const observer = new MutationObserver(look);
      observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      const frame = () => { if (watching) { look(); requestAnimationFrame(frame); } };
      watching = () => { look(); observer.disconnect(); watching = null; };
      look();
      requestAnimationFrame(frame);
      return true;
    },
    watched() { watching(); return [...seen].map((one) => JSON.parse(one)); },
    frames: (count) => new Promise((done) => { const next = () => (count-- > 0 ? requestAnimationFrame(next) : done(true)); next(); }),
  };
  return true;
})()`;

/** The open sheet, or the page. */
const HERE = `(document.querySelector("dialog:modal") ?? document.querySelector("main"))`;
const button = (label: RegExp) => `[...${HERE}.querySelectorAll("button")].find((one) => ${label}.test(one.textContent.trim()) && one.checkVisibility())`;
const press = (tab: ChromeTab, label: RegExp) => tab.run(`(${button(label)}.click(), true)`);
const appears = (tab: ChromeTab, label: RegExp) => tab.waitFor(`${button(label)} !== undefined`, `the button ${label}`);

/** `text` typed in the field with `id`, or in the open sheet's own, in place of what it held. */
async function fill(tab: ChromeTab, text: string, id?: string) {
  const field = id ? `document.getElementById(${JSON.stringify(id)})` : `${HERE}.querySelector("input:not([type=checkbox]), textarea")`;
  await tab.run(`(() => { const field = ${field}; field.focus(); field.select(); return true; })()`);
  await tab.send("Input.insertText", { text });
}

// ---------------------------------------------------------------------------
// The places
// ---------------------------------------------------------------------------

type Place = {
  path: string;
  /** Holds once the page is there. */
  until: string;
  who?: () => SessionUser;
  /** Opens the sheet and fills it in, up to the button's first press. */
  reach?(tab: ChromeTab): Promise<void>;
  /** The message is there once the place is reached: the add sheet comes back with it. */
  reached?: true;
  button: RegExp;
  /** The request the button sends: a server function's, or a part of its address. */
  sends: string;
  /** The answer to every press. */
  answer: Answer;
  /** Where the message shows: the last alert region here, unless it is a field's note. */
  message?: string;
  words: RegExp;
  /** Whether the message has a way out of its own, which nothing reaches while the button waits. */
  link?: true;
};

const ALERT = `[...${HERE}.querySelectorAll('[role="alert"]:not(.sr-only)')].at(-1)`;
const note = (id: string) => `document.getElementById("${id}-note")`;
const FIELD_NOTE = `document.getElementById(${HERE}.querySelector("input").id + "-note")`;
const BUSY = /busy/i;
const SIGNED_OUT = /signed out/;

/** The message's words as a reader sees them: `innerText` leaves out what is hidden. */
const shown = (message: string) => `(${message}?.innerText.trim() ?? "")`;

const SETTINGS = { path: "/settings", until: `document.querySelector("#tokens-heading") !== null && document.querySelector('main [aria-busy="true"]') === null` };
const DELETE_ACCOUNT = { path: "/delete-account", until: `[...document.querySelectorAll("main button")].some((one) => one.textContent === "Email me a code")` };
const ITEM = { path: () => `/items/${owner.itemId}`, until: `[...document.querySelectorAll("main button")].some((one) => one.textContent.trim() === "Delete item")` };

const openSheet = (label: RegExp) => async (tab: ChromeTab) => {
  await appears(tab, label);
  await press(tab, label);
  await tab.waitFor(`document.querySelector("dialog:modal") !== null`, "the sheet");
};

async function turningOn(tab: ChromeTab) {
  await openSheet(/^Turn on authenticator app$/)(tab);
  // A real setup, never finished: it goes with the account.
  await press(tab, /^Continue$/);
  await appears(tab, /^Next$/);
  await press(tab, /^Next$/);
  await tab.waitFor(`${button(/^Turn on$/)} !== undefined`, "the code's step");
  await fill(tab, "123456");
}

async function turningOff(tab: ChromeTab) {
  await openSheet(/^Turn off authenticator app$/)(tab);
  await fill(tab, "123456");
}

/** Puts the page's clock forward. */
const later = (tab: ChromeTab, seconds: number) => tab.run(`(() => { const now = Date.now.bind(Date); Date.now = () => now() + ${seconds * 1000}; return true; })()`);

/** The code's view, as if a code had just been asked for a minute after another: a new one may be asked for in 2 seconds. */
async function withCode(tab: ChromeTab, counting = false) {
  // A minute later on the page's clock, so this session's own code isn't the one that was "just now".
  await later(tab, 61);
  await tab.run(`again.hold("/auth/v1/otp")`);
  await press(tab, /^Email me a code$/);
  await answer(tab, JUST_ASKED);
  await tab.waitFor(`document.getElementById("delete-code") !== null`, "the code's view");
  await fill(tab, "0123456789", "delete-code");
  if (counting) return;
  await tab.waitFor(`${button(/^Send a new code$/)} !== undefined`, "the end of the wait for a new code");
}

/** As the sign-in service refuses a second email within a minute, with 1 second left. */
const JUST_ASKED: Answer = { status: 429, body: { error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 1 seconds." } };
const SERVICE_DOWN: Answer = { status: 503, body: {} };
const NO_CODE = /^Couldn't send a code/;
const LATER = /^Tuckaway couldn't send a code just now/;

const SIGNED_OUT_ANSWER: Answer = { status: 401, body: { error: "signed_out" } };

/** A note saved from the add sheet, which closes at the press, and comes back as the save finds the person signed out. */
async function cameBack(tab: ChromeTab) {
  await tab.run(`([...document.querySelectorAll("main > button, header button")].find((one) => one.textContent.trim() === "Save" && one.checkVisibility()).click(), true)`);
  await tab.waitFor(`document.querySelector("dialog:modal") !== null`, "the add sheet");
  await fill(tab, "A made-up note");
  await tab.run(`again.hold("/api/capture")`);
  await press(tab, /^Save$/);
  await answer(tab, SIGNED_OUT_ANSWER);
  await tab.waitFor(`document.querySelector("dialog:modal") !== null && ${shown(ALERT)} !== ""`, "the add sheet, back");
}

const ADD = {
  path: "/",
  until: `[...document.querySelectorAll("main > button, header button")].some((one) => one.textContent.trim() === "Save" && one.checkVisibility())`,
  button: /^Sav(e|ing…)$/,
  sends: "/api/capture",
};

/** So many images chosen, each a made-up one. No more than imports have left today: the button names only those (`importFit`). */
const choose = (count: number) => async (tab: ChromeTab) => {
  await tab.run(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(PNG.toString("base64"))}), (char) => char.charCodeAt(0));
    const files = new DataTransfer();
    for (let one = 0; one < ${count}; one += 1) files.items.add(new File([bytes], \`made-up-\${one}.png\`, { type: "image/png" }));
    const input = document.querySelector('input[type="file"]');
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  await appears(tab, new RegExp(`^Import ${count} images?$`));
};

const PLACES: Record<string, Omit<Place, "path"> & { path: string | (() => string) }> = {
  "the add sheet that came back, Save": { ...ADD, reach: cameBack, reached: true, answer: SIGNED_OUT_ANSWER, words: SIGNED_OUT, link: true },
  "the add sheet that came back, Save, after its busy line": {
    ...ADD,
    async reach(tab) {
      await cameBack(tab);
      await tab.run(`again.hold("/api/capture")`);
      await press(tab, /^Save$/);
      await answer(tab, "busy");
      await tab.waitFor(`${BUSY}.test(${shown(ALERT)})`, "the busy line");
    },
    reached: true,
    answer: "busy",
    words: BUSY,
  },
  "the delete sheet, Delete": { ...ITEM, reach: openSheet(/^Delete item$/), button: /^Delet(e|ing…)$/, sends: "/api/items/", answer: SIGNED_OUT_ANSWER, words: SIGNED_OUT, link: true },
  "the edit sheet, Save": {
    ...ITEM,
    async reach(tab) {
      await openSheet(/^Edit title and tags$/)(tab);
      await fill(tab, "Another made-up title");
    },
    button: /^Sav(e|ing…)$/,
    sends: "/api/items/",
    answer: SIGNED_OUT_ANSWER,
    words: SIGNED_OUT,
    link: true,
  },
  "the token sheet, Create token": {
    ...SETTINGS,
    async reach(tab) {
      await openSheet(/^Create a token$/)(tab);
      await fill(tab, "Made-up tablet");
    },
    button: /^Creat(e token|ing…)$/,
    sends: "action",
    answer: "busy",
    words: BUSY,
  },
  "the revoke sheet, Revoke token": { ...SETTINGS, reach: openSheet(/^Revoke/), button: /^Revok(e token|ing…)$/, sends: "action", answer: "busy", words: BUSY },
  "Sign out everywhere": { ...SETTINGS, reach: openSheet(/^Sign out everywhere$/), button: /^Sign(ing)? out/, sends: "action", answer: "busy", words: BUSY },
  "the authenticator app, Turn on, a code that wasn't checked": { ...SETTINGS, reach: turningOn, button: /^Turn(ing)? on/, sends: "action", answer: "busy", message: FIELD_NOTE, words: BUSY },
  "the authenticator app, Turn on, no reply": { ...SETTINGS, reach: turningOn, button: /^Turn(ing)? on/, sends: "action", answer: "lost", words: /connection/ },
  "the authenticator app, Turn off, a code that wasn't checked": { ...SETTINGS, who: () => guardedUser, reach: turningOff, button: /^Turn(ing)? off/, sends: "action", answer: "busy", message: FIELD_NOTE, words: BUSY },
  "the authenticator app, Turn off, no reply": { ...SETTINGS, who: () => guardedUser, reach: turningOff, button: /^Turn(ing)? off/, sends: "action", answer: "lost", words: /connection/ },
  "delete account, Email me a code": { ...DELETE_ACCOUNT, button: /^(Email me a code|Sending…)$/, sends: "/auth/v1/otp", answer: SERVICE_DOWN, words: NO_CODE },
  "delete account, Delete account, a code that wasn't checked": { ...DELETE_ACCOUNT, reach: withCode, button: /^Delet(e account|ing…)$/, sends: "action", answer: "busy", message: note("delete-code"), words: BUSY },
  "delete account, Delete account, no reply": { ...DELETE_ACCOUNT, reach: withCode, button: /^Delet(e account|ing…)$/, sends: "action", answer: "lost", words: /connection/ },
  "delete account, Send a new code": { ...DELETE_ACCOUNT, reach: withCode, button: /^Send(ing…| a new code)$/, sends: "/auth/v1/otp", answer: SERVICE_DOWN, words: NO_CODE },
  "the import page, Import 1 image": {
    path: "/import",
    until: `document.querySelector('input[type="file"]') !== null`,
    reach: choose(1),
    button: /^(Import \d+ images?|Starting…)$/,
    sends: "/api/imports",
    answer: SIGNED_OUT_ANSWER,
    words: SIGNED_OUT,
    link: true,
  },
};

const SIGN_IN: Record<string, Place> = {
  "sign in, Send code": {
    path: "/sign-in",
    until: `document.getElementById("email") !== null`,
    reach: (tab) => fill(tab, "made-up@example.com", "email"),
    button: /^Send(ing…| code)$/,
    sends: "/auth/v1/otp",
    answer: { status: 429, body: { error_code: "over_request_rate_limit" } },
    message: note("email"),
    words: LATER,
  },
  "create an account, Send code": {
    path: "/sign-in/create",
    until: `document.getElementById("agree") !== null`,
    async reach(tab) {
      await fill(tab, "made-up@example.com", "email");
      await tab.run(`(document.getElementById("agree").click(), true)`);
    },
    button: /^Send(ing…| code)$/,
    sends: "action",
    // The server's own refusal, which makes no account.
    answer: "real",
    message: note("email"),
    words: LATER,
  },
};

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

/** Answers the held request, once the press has sent it. */
async function answer(tab: ChromeTab, how: Answer) {
  await tab.waitFor("again.isHeld()", "the press's request");
  await tab.run(`again.answer(${JSON.stringify(how)})`);
}

async function openAt({ path, until, who }: Pick<Place, "path" | "until" | "who">): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.emulate({ touch: false, reducedMotion: true });
  if (who) await tab.setCookies(app.base, who().jar);
  await tab.open(`${app.base}${path}`, { until });
  await tab.run(KIT);
  return tab;
}

/** The part of the page that scrolls and holds the button: its sheet, or the page. */
const scroller = (label: RegExp) => `(() => {
  let at = ${button(label)};
  while (at && !(/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight + 1)) at = at.parentElement;
  return at ?? document.scrollingElement;
})()`;

/** Where the button is, and the heading and the sheet above it, to a tenth of a pixel. */
const placeOf = (label: RegExp) => `(() => {
  const round = (value) => Math.round(value * 10) / 10;
  const at = (element, ...sides) => { const box = element.getBoundingClientRect(); return sides.map((side) => round(box[side])); };
  const sheet = document.querySelector("dialog:modal");
  const button = ${button(label)};
  return {
    button: button ? at(button, "top", "left", "height") : null,
    heading: at(${HERE}.querySelector("h1, h2"), "top", "left"),
    sheet: sheet ? at(sheet, "top", "bottom", "left", "right") : null,
    scrolled: round(${scroller(label)}.scrollTop),
  };
})()`;

/** The window's size and the text's, everything still, and the button's part of the page scrolled there. */
async function setWindow(tab: ChromeTab, { width, height, text, scrolled }: Window, label: RegExp) {
  // As a phone below 768px, where a scroll bar takes no room: on Linux it would take 15px, and the busy labels wouldn't fit at 280px.
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 768 });
  await tab.run(`(document.documentElement.style.fontSize = "${text}%", document.fonts.ready.then(() => again.frames(2)))`);
  await tab.run(`(() => { const part = ${scroller(label)}; part.scrollTop = (part.scrollHeight - part.clientHeight) * ${scrolled}; return again.frames(2); })()`);
  await tab.waitFor("document.getAnimations().every((one) => one.playState !== 'running')", "everything to stand still");
}

/** The pressed button and the ones next to it, to a tenth of a pixel. */
const rowOf = (label: RegExp) => `(() => {
  const round = (value) => Math.round(value * 10) / 10;
  return [...${button(label)}.parentElement.querySelectorAll("a, button")].map((one) => { const { left, top, width, height } = one.getBoundingClientRect(); return { left: round(left), top: round(top), width: round(width), height: round(height) }; });
})()`;
type Box = { left: number; top: number; width: number; height: number };

/** The names a screen reader finds for the buttons here, in Chrome's accessibility tree. */
async function buttonNames(tab: ChromeTab): Promise<string[]> {
  type Node = { ignored: boolean; role?: { value?: string }; name?: { value?: string } };
  const { nodes } = await tab.send<{ nodes: Node[] }>("Accessibility.getFullAXTree");
  return nodes.filter(({ ignored, role }) => !ignored && role?.value === "button").map(({ name }) => name?.value ?? "");
}

/** Presses the button, at its first press or a later one, and checks that its row stands still while it waits. */
async function rowStaysPut(tab: ChromeTab, at: string, { button: label, sends }: Pick<Place, "button" | "sends">, meanwhile?: () => Promise<unknown>): Promise<Box[]> {
  await tab.run(`(again.hold(${JSON.stringify(sends)}), again.watch(() => ({ ...${placeOf(label)}, row: ${rowOf(label)} })))`);
  await tab.run(`(() => { const button = ${button(label)}; button.focus({ preventScroll: true }); button.click(); return true; })()`);
  await tab.waitFor("again.isHeld()", "the press's request");
  await meanwhile?.();
  await tab.run("again.frames(3)");
  const places = (await tab.run("again.watched()")) as { row: Box[] }[];
  expect({ at, places }).toEqual({ at, places: [places[0]] });
  expect(places[0].row.length, at).toBeGreaterThan(1);
  // The busy label is the only one shown, on one line in the middle of the button.
  const waiting = (await tab.run(`(() => {
    const button = ${button(label)}, box = button.getBoundingClientRect(), walk = document.createTreeWalker(button, NodeFilter.SHOW_TEXT), words = [];
    while (walk.nextNode()) if (walk.currentNode.parentElement.checkVisibility({ visibilityProperty: true })) words.push(walk.currentNode);
    const range = document.createRange();
    range.setStart(words[0], 0);
    range.setEnd(words.at(-1), words.at(-1).length);
    const text = range.getBoundingClientRect();
    return {
      busy: button.getAttribute("aria-disabled"),
      label: button.textContent,
      lines: range.getClientRects().length,
      middle: Math.abs(text.left + text.right - box.left - box.right) < 2 && Math.abs(text.top + text.bottom - box.top - box.bottom) < 4,
      inside: text.left >= box.left && text.right <= box.right,
    };
  })()`)) as { label: string };
  expect({ at, waiting }).toEqual({ at, waiting: { busy: "true", label: expect.stringMatching(/^[A-Z][a-z]+ing…$/), lines: 1, middle: true, inside: true } });
  expect(await buttonNames(tab), at).toContain(waiting.label);
  return places[0].row;
}

/** Without its spaces: a line may be one text node or one for each word. */
const run = (words: string) => words.replace(/\s+/g, "");

/** The text a screen reader finds on this page, in Chrome's accessibility tree, as one `run`. */
async function toldAll(tab: ChromeTab): Promise<string> {
  type Node = { ignored: boolean; role?: { value?: string }; name?: { value?: string } };
  const { nodes } = await tab.send<{ nodes: Node[] }>("Accessibility.getFullAXTree");
  return run(nodes.filter(({ ignored, role }) => !ignored && role?.value === "StaticText").map(({ name }) => name?.value ?? "").join(""));
}

/**
 * Presses the button, whose message is shown, and checks the wait: nothing
 * moves, and nothing is left of the message but its space.
 */
async function waitsInPlace(tab: ChromeTab, at: string, { button: label, sends, link }: Place, message: string): Promise<string> {
  const words = (await tab.run(shown(message))) as string;
  // The line itself: a link under it is read after it.
  const line = run((await tab.run(shown(`${message}.querySelector("p")`))) as string);
  expect({ at, line: line.length > 0 }).toEqual({ at, line: true });
  expect(await toldAll(tab), at).toContain(line);

  await tab.run(`(again.hold(${JSON.stringify(sends)}), again.watch(() => ${placeOf(label)}))`);
  // Pressed without scrolling to it: a finger is on it where it is.
  await tab.run(`(() => { const button = ${button(label)}; button.focus({ preventScroll: true }); button.click(); return true; })()`);
  await tab.waitFor("again.isHeld()", "the press's request");
  await tab.run("again.frames(3)");
  const waiting = await tab.run(`({
    busy: ${button(label)}.getAttribute("aria-disabled"),
    shown: ${shown(message)},
    focused: document.activeElement === ${button(label)},
    links: [...${message}.querySelectorAll("a, button")].filter((way) => { way.focus(); return document.activeElement === way; }).length,
    kept: ${message}.querySelectorAll(${JSON.stringify(link ? "a" : "p")}).length > 0,
  })`);
  expect({ at, waiting }).toEqual({ at, waiting: { busy: "true", shown: "", focused: true, links: 0, kept: true } });
  expect(await toldAll(tab), at).not.toContain(line);
  await tab.run(`(window.keptLine = ${message}.querySelector("p"), true)`);
  const places = (await tab.run("again.watched()")) as unknown[];
  expect({ at, places }).toEqual({ at, places: [places[0]] });
  return words;
}

/** The answer has come: its message is shown, by an element that wasn't there during the wait. */
async function saysAgain(tab: ChromeTab, at: string, { button: label }: Place, message: string, words: string) {
  await tab.waitFor(`${button(label)}?.getAttribute("aria-disabled") === null && ${shown(message)} !== ""`, "the answer's message");
  const said = await tab.run(`({ words: ${shown(message)}, afresh: !window.keptLine.isConnected && ${message}.querySelector("p") !== window.keptLine })`);
  expect({ at, said }).toEqual({ at, said: { words, afresh: true } });
}

async function pressedAgain(place: Place) {
  const tab = await openAt(place);
  await place.reach?.(tab);
  const message = place.message ?? ALERT;
  if (!place.reached) {
    await tab.run(`again.hold(${JSON.stringify(place.sends)})`);
    await press(tab, place.button);
    await answer(tab, place.answer);
  }
  await tab.waitFor(`${button(place.button)}?.getAttribute("aria-disabled") === null && ${place.words}.test(${shown(message)})`, "the first message");
  for (const window of WINDOWS) {
    await setWindow(tab, window, place.button);
    const words = await waitsInPlace(tab, window.name, place, message);
    await answer(tab, place.answer);
    await saysAgain(tab, window.name, place, message, words);
  }
  return tab;
}

describe("pressed again after its message, a button and what is above it stay put until the answer (USE-241)", () => {
  it.each(Object.entries(PLACES))("%s", async (_name, place) => {
    await pressedAgain({ who: () => user, ...place, path: typeof place.path === "string" ? place.path : place.path() });
  }, 60_000);

  it.each(Object.entries(SIGN_IN))("%s", async (_name, place) => {
    await pressedAgain(place);
  }, 60_000);

  it("delete account, Email me a code, after the line about a sign-in just now", async () => {
    // A sign-in of its own: the line is for one less than a minute old.
    const justNow = await signIn(owner, { secure: true });
    const place: Place = { ...DELETE_ACCOUNT, who: () => justNow, button: /^(Email me a code|Sending…)$/, sends: "/auth/v1/otp", answer: SERVICE_DOWN, words: /less than a minute ago/ };
    const tab = await openAt(place);
    for (const window of WINDOWS) {
      await tab.run(`again.hold("/auth/v1/otp")`);
      await press(tab, place.button);
      await answer(tab, JUST_ASKED);
      await tab.waitFor(`${place.words}.test(${shown(ALERT)}) && ${button(/^Email me a code$/)} !== undefined`, "the line, and the end of its wait");
      await setWindow(tab, window, place.button);
      await waitsInPlace(tab, window.name, place, ALERT);
      await answer(tab, place.answer);
      await tab.waitFor(`${button(place.button)}?.getAttribute("aria-disabled") === null && ${shown(ALERT)} !== ""`, "the answer's message");
    }
  }, 60_000);

  it.each(WINDOWS)("sign in, Send code, under the line at the top of the page, at $name", async (window) => {
    const place: Place = { ...SIGN_IN["sign in, Send code"], path: SIGNED_OUT_EVERYWHERE_PATH, message: `document.querySelector('main [role="status"]')` };
    const tab = await openAt(place);
    await place.reach?.(tab);
    await setWindow(tab, window, place.button);
    // Its first press takes the line away. The field, which had no message, keeps its helper.
    const helper = (await tab.run(shown(note("email")))) as string;
    expect(helper).not.toBe("");
    await waitsInPlace(tab, window.name, place, place.message!);
    expect(await tab.run(shown(note("email")))).toBe(helper);
    await answer(tab, place.answer);
    await tab.waitFor(`${button(place.button)}?.getAttribute("aria-disabled") === null`, "the answer");
    expect(await tab.run(`${place.message}.textContent`)).toBe("");
  }, 60_000);
});

const DELETE_CODE = PLACES["delete account, Delete account, no reply"];

// A busy label is shorter: side by side the button would get narrower, and under each other one line lower.
describe("a busy button with others next to it keeps its size, so none of them moves (USE-241)", () => {
  type Side = {
    place: keyof typeof PLACES;
    /** Back to no message above the button, for the next first press. */
    afresh(tab: ChromeTab, place: Place): Promise<unknown>;
  };
  const SIDE_BY_SIDE: Side[] = [
    { place: "delete account, Email me a code", afresh: reopen },
    {
      place: "delete account, Delete account, no reply",
      async afresh(tab) {
        await newCode(tab);
        await fill(tab, "0123456789", "delete-code");
      },
    },
    { place: "delete account, Send a new code", afresh: newCode },
    { place: "the import page, Import 1 image", afresh: choose(20) },
  ];

  async function reopen(tab: ChromeTab, { path, until }: Place) {
    await tab.open(`${app.base}${path}`, { until });
    await tab.run(KIT);
  }

  /** A new code takes the message for the last one away. */
  async function newCode(tab: ChromeTab) {
    await tab.run(`again.hold("/auth/v1/otp")`);
    await press(tab, /^Send a new code$/);
    await answer(tab, JUST_ASKED);
    await appears(tab, /^Send a new code in /);
    await later(tab, 2);
    await appears(tab, /^Send a new code$/);
  }

  it.each(SIDE_BY_SIDE)("$place", async ({ place: name, afresh }) => {
    const { path, ...rest } = PLACES[name];
    const place: Place = { who: () => user, ...rest, path: path as string };
    const tab = await openAt(place);
    await place.reach?.(tab);
    const message = `${shown(ALERT)}`;
    for (const window of BESIDE) {
      await afresh(tab, place);
      await tab.waitFor(`${message} === "" && ${button(place.button)}?.getAttribute("aria-disabled") === null`, "no message");
      for (const time of ["a first press", "pressed again"]) {
        await setWindow(tab, window, place.button);
        await rowStaysPut(tab, `${window.name}, ${time}`, place);
        await answer(tab, place.answer);
        await tab.waitFor(`${button(place.button)}?.getAttribute("aria-disabled") === null && ${message} !== ""`, "the answer's message");
      }
    }
  }, 60_000);

  // A button's least height has room for two lines with 200% text, so a label of three makes it taller.
  it("the import page, Import 20 images, in the widest window where that takes three lines", async () => {
    const { path, ...rest } = PLACES["the import page, Import 1 image"];
    const place: Place = { who: () => user, ...rest, path: path as string };
    const tab = await openAt(place);
    await choose(20)(tab);
    // Looked for: "Starting…" is only a little shorter than "Import 20", and still has to fit on one line.
    let window = WINDOWS[0];
    let own = 0;
    let next = 0;
    do {
      const width = window.width - 2;
      window = { ...window, name: `${width}px, 200% text`, width };
      await setWindow(tab, window, place.button);
      [own, next] = ((await tab.run(rowOf(place.button))) as Box[]).map(({ height }) => height);
    } while (own <= next && window.width > 240);
    expect(own, `the button's height next to one of ${next}px, at ${window.name}`).toBeGreaterThan(next);
    for (const time of ["a first press", "pressed again"]) {
      await setWindow(tab, window, place.button);
      await rowStaysPut(tab, `${window.name}, ${time}`, place);
      await answer(tab, place.answer);
      await tab.waitFor(`${button(place.button)}?.getAttribute("aria-disabled") === null && ${shown(ALERT)} !== ""`, "the answer's message");
    }
  }, 60_000);

  it("delete account, Delete account, while the wait for a new code ends next to it", async () => {
    const tab = await openAt({ ...DELETE_ACCOUNT, who: () => user });
    await withCode(tab, true);
    const window = BESIDE.at(-1)!;
    await setWindow(tab, window, DELETE_CODE.button);
    expect(await tab.run(`${button(/^Send a new code in /)} !== undefined`)).toBe(true);
    await rowStaysPut(tab, window.name, DELETE_CODE, () =>
      tab.waitFor(`[...${HERE}.querySelectorAll("button")].some((one) => one.textContent.trim() === "Send a new code")`, "the end of the wait for a new code"),
    );
    await answer(tab, "lost");
    await appears(tab, /^Send a new code$/);
  }, 60_000);
});

// "Checking…" is wider than "Resume" and "Try now", and narrower than "Try 9 again".
describe("a running import's buttons stay where they are while one of them reads 'Checking…' (USE-393)", () => {
  const WIDE = BESIDE.filter(({ width }) => width >= 768);
  const FIRST = /^(Pause|Resume|Try now|Checking…)$/;
  const FAILED = /^(Try \d+ again|Checking…)$/;
  const goesOn: Answer = { status: 204 };

  /** An import of so many images, started: no image reaches the server. */
  async function importing(count: number, uploads: "wait" | "fail"): Promise<ChromeTab> {
    const tab = await openAt({ ...PLACES["the import page, Import 1 image"], path: "/import", who: () => user });
    // The waits between a file's tries go by at once.
    await tab.run(`(() => {
      const wait = window.setTimeout.bind(window);
      window.setTimeout = (run, ms, ...rest) => wait(run, ${JSON.stringify(RETRY_WAITS_MS)}.includes(ms) ? 0 : ms, ...rest);
      return true;
    })()`);
    await choose(count)(tab);
    await tab.run(`(again.uploads(${JSON.stringify(uploads)}), again.hold("/api/imports"))`);
    await press(tab, /^Import \d+ images?$/);
    // Not analyzed, so the server isn't asked how reading goes.
    await answer(tab, { status: 201, body: { skipAi: true } });
    return tab;
  }

  it("Resume and Try now, and from 768px Cancel import has one place whatever they say", async () => {
    const tab = await importing(20, "wait");
    await appears(tab, /^Pause$/);
    for (const window of [WINDOWS[0], ...WIDE]) {
      const at = window.name;
      const rows: Record<string, Box[]> = {};
      const read = async (label: string) => {
        await appears(tab, new RegExp(`^${label}$`));
        rows[label] = (await tab.run(rowOf(FIRST))) as Box[];
      };
      await press(tab, /^Pause$/);
      await appears(tab, /^Resume$/);
      await setWindow(tab, window, FIRST);
      await read("Resume");
      await rowStaysPut(tab, `${at}, Resume`, { button: FIRST, sends: SESSION_CHECK_PATH });
      await answer(tab, goesOn);
      await read("Pause");
      await tab.run(`window.dispatchEvent(new Event("offline"))`);
      await read("Try now");
      await rowStaysPut(tab, `${at}, Try now`, { button: FIRST, sends: SESSION_CHECK_PATH });
      await answer(tab, goesOn);
      await appears(tab, /^Pause$/);
      // The lines above the buttons aren't the same in each state, so only their places across are.
      const across = Object.entries(rows).map(([label, row]) => ({ label, row: row.map(({ left, width, height }) => ({ left, width, height })) }));
      if (window.width >= 768) expect({ at, across }).toEqual({ at, across: across.map(({ label }) => ({ label, row: across[0].row })) });
    }
  }, 60_000);

  it.each([1, 20])("Try %i again", async (count) => {
    const tab = await importing(count, "fail");
    for (const window of [WINDOWS[0], ...WIDE]) {
      await appears(tab, new RegExp(`^Try ${count} again$`));
      await setWindow(tab, window, FAILED);
      await rowStaysPut(tab, window.name, { button: FAILED, sends: SESSION_CHECK_PATH });
      await answer(tab, goesOn);
    }
  }, 60_000);
});

/** Holds every read of `table` while `during` runs: the database gives each up after its own limit, 8 seconds for a signed-in person's. */
async function withTableHeld<T>(table: "public.usage" | "public.user_settings", during: () => Promise<T>): Promise<T> {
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
    await tx`lock table ${tx(table)} in access exclusive mode`;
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

// The line above these says that something couldn't be read, which is still
// true while it is read again: it stays as it is until the answer.
describe("Try again, under a line about what couldn't be read, moves nothing until the answer (USE-241)", () => {
  it.each([
    ["the limits, on Settings", "/settings", "public.usage", /^Couldn't load your limits/],
    ["the setting for new items, on the import page", "/import", "public.user_settings", /^Couldn't load your setting/],
  ] as const)("%s", async (_name, path, table, unread) => {
    const label = /^(Try again|Loading…)$/;
    const tab = await withTableHeld(table, () => openAt({ path, until: `${button(label)} !== undefined`, who: () => user }));
    const line = `${button(label)}.previousElementSibling`;
    expect(await tab.run(shown(line))).toMatch(unread);
    for (const window of WINDOWS) {
      const at = window.name;
      await setWindow(tab, window, label);
      const words = await tab.run(shown(line));
      await tab.run(`(again.hold("action"), window.lineBefore = ${line}.querySelector("p"), again.watch(() => ({ ...${placeOf(label)}, words: ${shown(line)}, same: ${line}.querySelector("p") === window.lineBefore })))`);
      await tab.run(`(() => { const button = ${button(label)}; button.focus({ preventScroll: true }); button.click(); return true; })()`);
      await tab.waitFor("again.isHeld()", "the press's request");
      await tab.run("again.frames(3)");
      expect({ at, label: await tab.run(`${button(label)}.textContent`) }).toEqual({ at, label: "Loading…" });
      const places = (await tab.run("again.watched()")) as unknown[];
      expect({ at, places }).toEqual({ at, places: [expect.objectContaining({ words, same: true })] });

      await answer(tab, "busy");
      await tab.waitFor(`${button(label)}?.textContent === "Try again"`, "the answer");
      // A new line, even with the same words, so a screen reader says it.
      expect({ at, said: await tab.run(`({ busy: ${BUSY}.test(${shown(line)}), afresh: !window.lineBefore.isConnected })`) }).toEqual({ at, said: { busy: true, afresh: true } });
    }
  }, 60_000);
});
