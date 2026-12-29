import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createAccount, deleteAccount, keyOf, parkQueuedJobs, sealedContent, sealedItem, signInWithCode, type TestUser } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Rows in a very narrow window with a mouse and large text (USE-379;
// docs/DESIGN.md, "The Delete with a mouse or trackpad"), on the built app in
// Chrome:
// - at 320px and 200% text, and at the narrowest row whose layout doesn't
//   change, no word of a row loses letters: a link's, an image's and a note's,
//   on home and in search, being read, not read, not analyzed and not saved,
//   and the import row's;
// - on a row narrower than that, the Delete is under the picture; it shows
//   with the pointer and with the keyboard, whole, and nothing moves;
// - on wider rows and on a touch screen, the row is as it was;
// - the loading rows' squares are where the real rows' pictures are.
// 200% text is the root at 200%. Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const TITLE = "A made-up title about keeping roses through a long winter";
const KINDS = ["link", "image", "note"] as const;
const STATUSES = ["ready", "pending", "failed"] as const;
const COUNT = KINDS.length * STATUSES.length;
/** Home's own: each item's, and the import row. */
const ON_HOME = COUNT + 1;
/** A row narrower than 128px + 7.24rem has its Delete under its picture: 359.68px at 200% text. */
const turns = (rem: number) => 128 + 7.24 * rem;

let app: BuiltApp;
let chrome: Chrome;
let account: string | undefined;
let user: SessionUser;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  const email = `narrow-rows-${randomUUID()}@example.com`;
  const id = (account = await createAccount(email));
  await keyOf(id);
  const saved: { id: string; status: string }[] = [];
  for (const kind of KINDS) {
    for (const status of STATUSES) {
      const own = randomUUID();
      // An image with no file shows its placeholder, in the picture's own box.
      const source = kind === "link" ? { source_url: "https://www.garden.example/roses" } : kind === "image" ? { file_path: `${id}/${own}.png` } : { user_note: TITLE };
      // The ready ones are "Not analyzed".
      const item = await sealedItem({ id: own, user_id: id, kind, ...source, skip_ai: status === "ready" });
      const { error } = await admin.from("items").insert(item);
      if (error) throw new Error(`a ${kind}: ${error.message}`);
      if (kind !== "note" && status === "ready") {
        const content = await admin.from("item_content").insert(await sealedContent({ user_id: id, item_id: own, title: TITLE }));
        if (content.error) throw new Error(`its title: ${content.error.message}`);
      }
      saved.push({ id: own, status });
    }
  }
  // An imported image still waiting to be read: home folds these into its import row.
  // Only the person can start an import: the service key has no right to that table.
  const person = await signInWithCode(email);
  const batch = randomUUID();
  const imported = await person.from("imports").insert({ id: batch, skip_ai: false });
  if (imported.error) throw new Error(`an import: ${imported.error.message}`);
  const waiting = randomUUID();
  const waits = await admin.from("items").insert({ id: waiting, user_id: id, kind: "image", file_path: `${id}/${waiting}.png`, import_id: batch });
  if (waits.error) throw new Error(`an imported image: ${waits.error.message}`);
  await parkQueuedJobs({ id } as TestUser);
  for (const item of saved) {
    const { error } = await admin.from("items").update({ status: item.status }).eq("id", item.id);
    if (error) throw new Error(`a status: ${error.message}`);
  }
  user = await signIn({ id } as TestUser, { secure: true });
}, 90_000);

// A Chrome of its own for each case: with the Mac's display asleep, headless
// Chrome stops drawing about a minute into its life. With a mouse, where hover
// applies, on CI's computer too. A phone's tab emulates touch over it.
beforeEach(async () => {
  chrome = await launchChrome({ mouse: true });
}, 60_000);

afterEach(async () => {
  await chrome?.close();
});

afterAll(async () => {
  app?.stop();
  if (account) await deleteAccount(account);
  await sql.end();
});

const ROWS = `[...document.querySelectorAll("main li")].filter((row) => row.checkVisibility() && !row.closest('[aria-busy="true"]'))`;
const FRAMES = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";
const FINE = `matchMedia("(hover: hover) and (pointer: fine)").matches`;

async function newTab({ touch = false } = {}): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.bringToFront();
  await tab.emulate({ touch, reducedMotion: true });
  // No scrollbar takes room, so that a row is as wide as the window on every system.
  await tab.send("Emulation.setScrollbarsHidden", { hidden: true });
  await tab.setCookies(app.base, user.jar);
  return tab;
}

async function sized(tab: ChromeTab, width: number, percent: number, theme: "light" | "dark" = "light") {
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 2, mobile: false });
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
  await tab.run(FRAMES);
}

async function home(options: { touch?: boolean } = {}): Promise<ChromeTab> {
  const tab = await newTab(options);
  await sized(tab, 1024, 100);
  await tab.open(`${app.base}/`, { until: `${ROWS}.length === ${ON_HOME}` });
  expect(await tab.run(FINE)).toBe(!options.touch);
  return tab;
}

type Box = { left: number; top: number; right: number; bottom: number };
type Row = {
  says: string;
  row: Box;
  words: Box;
  /** Null for a note. */
  picture: Box | null;
  /** The Delete, or its empty space. Null on a touch screen. */
  end: Box | null;
  /** Each word that ends past the words' column, and by how much, or that is broken over two lines. */
  cut: string[];
};

/** Every row as drawn. A site's name and a title may still end in an ellipsis. */
const MEASURED = `${ROWS}.map((row) => {
  const box = ({ left, top, right, bottom }) => ({ left, top, right, bottom });
  const [words, ...rest] = row.children;
  const end = rest.find((part) => part.matches("[data-row-delete], [data-delete-space]"));
  const picture = rest.find((part) => part !== end);
  const column = words.getBoundingClientRect();
  const cut = [];
  const texts = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode;
    if (text.data === "·" || text.parentElement.closest(".sr-only, .truncate, .line-clamp-2")) continue;
    for (const match of text.data.matchAll(/\\S+/g)) {
      const range = document.createRange();
      range.setStart(text, match.index);
      range.setEnd(text, match.index + match[0].length);
      const pieces = [...range.getClientRects()];
      if (new Set(pieces.map(({ top }) => Math.round(top))).size > 1) cut.push(match[0] + " over two lines");
      for (const drawn of pieces) if (drawn.right > column.right + 0.25 || drawn.left < column.left - 0.25) cut.push(match[0] + " by " + Math.round(Math.max(drawn.right - column.right, column.left - drawn.left)) + "px");
    }
  }
  const drawn = end && getComputedStyle(end).display !== "none" && getComputedStyle(end).position !== "absolute";
  return { says: words.textContent, row: box(row.getBoundingClientRect()), words: box(column), picture: picture ? box(picture.getBoundingClientRect()) : null, end: drawn ? box(end.getBoundingClientRect()) : null, cut };
})`;
const measured = async (tab: ChromeTab) => (await tab.run(MEASURED)) as Row[];

const middle = ({ top, bottom }: Pick<Box, "top" | "bottom">) => (top + bottom) / 2;

/** Every row's parts stand where the design has them for this width, text size and kind of screen. */
function expectPlaces(rows: Row[], at: string, percent: number, touch = false) {
  const rem = (16 * percent) / 100;
  for (const { says, row, words, picture, end } of rows) {
    const near = (what: string, value: number, expected: number) => expect(Math.abs(value - expected), `${at}, "${says}": ${what} is at ${value}, not ${expected}`).toBeLessThan(0.3);
    // The rows' side padding is 12px at the default text size from 768px, and 16px below it.
    const inner = row.right - (row.right - row.left >= 600 ? 0.75 : 1) * rem;
    const under = !touch && picture !== null && row.right - row.left < turns(rem);
    const notSaved = says.includes("Not saved");
    if (touch) expect(end, `${at}, "${says}"`).toBeNull();
    else {
      near("the Delete's width", end!.right - end!.left, 48);
      near("the Delete's height", end!.bottom - end!.top, 48);
    }
    if (picture) near("the picture's width", picture.right - picture.left, 64);
    if (under) {
      near("the picture's right", picture.right, inner);
      near("the Delete's middle across", (end!.left + end!.right) / 2, (picture.left + picture.right) / 2);
      near("the Delete's top", end!.top, picture.bottom + 0.25 * rem);
      near("the words' right", words.right, picture.left - 0.75 * rem);
      if (notSaved) near("the picture's top", picture.top, words.top);
      else near("the picture and the Delete's middle", middle({ top: picture.top, bottom: end!.bottom }), middle(words));
      continue;
    }
    // As it was: the words, the picture and the Delete side by side.
    const side = [picture, end].filter((part) => part !== null);
    let right = inner;
    for (const part of side.reverse()) {
      near("a part's right", part.right, right);
      right = part.left - 0.75 * rem;
      if (notSaved) near("its top", part.top, words.top);
      else near("its middle", middle(part), middle(words));
    }
    near("the words' right", words.right, right);
  }
}

/** The statuses these cases are about are on the rows measured, and no word of any row is cut. */
function expectWhole(rows: Row[], at: string) {
  const all = rows.map(({ says }) => says).join("\n");
  for (const words of ["Not analyzed", "Reading this page…", "Page couldn't be read", "Reading this image…", "Image couldn't be read", "Reading this note…", "Note couldn't be read"]) expect(all).toContain(words);
  expect({ at, cut: rows.filter(({ cut }) => cut.length > 0).map(({ says, cut }) => ({ says, cut })) }).toEqual({ at, cut: [] });
}

/** Search's answer is home's first page: a built test has no AI to match by meaning, as in section-labels.test.ts. */
async function search(tab: ChromeTab) {
  await tab.run(`(() => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => String(input) !== "/api/search" ? real(input, init) : real("/api/items", { headers: init?.headers })
      .then((response) => response.json())
      .then((page) => Response.json({ owner: page.owner, more: false, items: page.items.map((item) => ({ ...item, titleFrom: "title", match: { in: ["note"], meaning: false } })) }));
    document.querySelector('[role="search"] input').focus();
    return true;
  })()`);
  await tab.send("Input.insertText", { text: "made-up" });
  await tab.waitFor(`[...document.querySelectorAll("main h2")].some((h) => /^\\d+ matches$/.test(h.textContent.trim())) && ${ROWS}.length === ${COUNT}`, "the search's answer");
}

/** A link whose save can't reach the app, so its row on home says so. */
async function notSaved(tab: ChromeTab) {
  await tab.run(`(() => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => String(input).startsWith("/api/capture") ? Promise.reject(new TypeError("Failed to fetch")) : real(input, init);
    [...document.querySelectorAll("button")].find((one) => one.textContent.trim() === "Save" && one.checkVisibility()).click();
    return true;
  })()`);
  await tab.waitFor(`document.getElementById("save-text")?.closest("dialog")?.open === true`, "The add sheet did not open");
  await tab.run(`(document.getElementById("save-text").focus(), true)`);
  await tab.send("Input.insertText", { text: "https://www.unsaved.example/a-made-up-page" });
  await tab.run(`([...document.querySelectorAll("dialog[open] button")].find((one) => one.textContent.trim() === "Save").click(), true)`);
  await tab.waitFor(`${ROWS}.some((row) => row.textContent.includes("Not saved"))`, "The row did not say it isn't saved");
}

describe("a row in a very narrow window with a mouse (USE-379)", () => {
  it.each(["home", "search"] as const)("shows every word whole on %s with 200 percent text, at 320px and at the narrowest row that keeps its layout", async (where) => {
    const tab = await home();
    if (where === "search") await search(tab);
    else await notSaved(tab);
    for (const theme of ["light", "dark"] as const) {
      for (const width of [320, 340, 359, 360]) {
        await sized(tab, width, 200, theme);
        const at = `${theme}, ${width}px`;
        const rows = await measured(tab);
        expect(rows, at).toHaveLength(where === "home" ? ON_HOME + 1 : COUNT);
        if (where === "home") {
          expect(rows[0].says).toContain("Reading 1 imported image");
          expect(rows[1].says).toContain("Check your connection and try again.");
        }
        expectWhole(rows, at);
        expectPlaces(rows, at, 200);
        expect({ at, sideways: await tab.run("document.documentElement.scrollWidth") }).toEqual({ at, sideways: width });
      }
    }
  }, 60_000);

  it("shows its Delete whole under the picture, with the pointer and with the keyboard, and nothing moves", async () => {
    const tab = await home();
    await sized(tab, 320, 200);
    for (const kind of ["Link", "Image", "Note"]) {
      const row = `${ROWS}.find((one) => one.querySelector("a")?.textContent.startsWith("${kind}: ") && one.textContent.includes("Not analyzed"))`;
      const button = `${row}.querySelector("[data-row-delete]")`;
      const shows = `(() => {
        const button = ${button};
        const style = getComputedStyle(button);
        const box = button.getBoundingClientRect();
        const inside = [[box.left + 2, box.top + box.height / 2], [box.right - 2, box.top + box.height / 2], [box.left + box.width / 2, box.top + 2], [box.left + box.width / 2, box.bottom - 2]];
        return { shown: style.opacity, ring: style.outlineStyle, answers: inside.every(([x, y]) => button.contains(document.elementFromPoint(x, y))), x: box.left + box.width / 2, y: box.top + box.height / 2 };
      })()`;
      await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
      await tab.run(`(document.activeElement?.blur(), ${row}.scrollIntoView({ block: "center", behavior: "instant" }), true)`);
      await tab.run(FRAMES);
      const before = await measured(tab);
      expectPlaces(before, `${kind}, at rest`, 200);
      const hidden = (await tab.run(shows)) as { shown: string; x: number; y: number };
      expect({ kind, shown: hidden.shown }).toEqual({ kind, shown: "0" });

      await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hidden.x, y: hidden.y });
      await tab.waitFor(`getComputedStyle(${button}).opacity === "1"`, `The ${kind} row's Delete did not show under the pointer`);
      expect({ kind, ...((await tab.run(shows)) as object) }).toEqual({ kind, ...hidden, shown: "1", answers: true });
      expect(await measured(tab)).toEqual(before);
      await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
      await tab.waitFor(`getComputedStyle(${button}).opacity === "0"`, `The ${kind} row's Delete did not go with the pointer`);

      // The next stop after the row's link.
      await tab.run(`(${row}.querySelector("a").focus({ preventScroll: true }), true)`);
      await tab.pressTab();
      expect(await tab.run(`document.activeElement === ${button}`), kind).toBe(true);
      await tab.run(`(${row}.scrollIntoView({ block: "center", behavior: "instant" }), true)`);
      await tab.run(FRAMES);
      expect({ kind, ...((await tab.run(shows)) as object) }).toMatchObject({ kind, shown: "1", ring: "solid", answers: true });
      const places = (rows: Row[]) => rows.map(({ row: own, words, picture, end }) => [words, picture, end].map((part) => part && [part.left - own.left, part.top - own.top, part.right - own.left, part.bottom - own.top].map((side) => Math.round(side * 10) / 10)));
      expect(places(await measured(tab))).toEqual(places(before));
    }
    // Pressed, it asks first, as on a wider row.
    for (const type of ["keyDown", "keyUp"]) await tab.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
    await tab.waitFor(`document.querySelector("dialog[open]") !== null`, "Delete did not ask");
  }, 60_000);

  it("is as it was where there is room, and on a touch screen at any width", async () => {
    const tab = await home();
    for (const [width, percent] of [[320, 100], [320, 150], [360, 200], [390, 200], [1024, 100], [1024, 200]] as const) {
      await sized(tab, width, percent);
      const rows = await measured(tab);
      expect(rows[0].row.right - rows[0].row.left).toBeGreaterThanOrEqual(turns((16 * percent) / 100));
      expectPlaces(rows, `${width}px, ${percent}%`, percent);
    }
    const phone = await home({ touch: true });
    for (const [width, percent] of [[320, 100], [320, 200], [360, 200]] as const) {
      await sized(phone, width, percent);
      expectPlaces(await measured(phone), `touch, ${width}px, ${percent}%`, percent, true);
    }
  }, 60_000);
});

/** `during` runs while no read of items can be answered, so home shows its loading rows. */
async function whileLoading<T>(during: () => Promise<T>): Promise<T> {
  let letGo = () => {};
  const released = new Promise<void>((resolve) => (letGo = resolve));
  let taken = () => {};
  const locked = new Promise<void>((resolve) => (taken = resolve));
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
  }
}

describe("home's loading rows (USE-379)", () => {
  it.each([
    ["with a mouse, at 1024px", 1024, 100, false],
    ["with a mouse, at 320px and 200 percent text", 320, 200, false],
    ["on a touch screen, at 320px and 200 percent text", 320, 200, true],
  ] as const)("have their squares where the real rows' pictures are %s", async (_where, width, percent, touch) => {
    const tab = await newTab({ touch });
    await sized(tab, width, percent);
    const SQUARES = `[...document.querySelectorAll('main [aria-busy="true"] li')].filter((row) => row.checkVisibility()).map((row) => row.children[1].getBoundingClientRect()).map(({ left, right }) => [left, right])`;
    const squares = await whileLoading(async () => {
      await tab.send("Page.navigate", { url: `${app.base}/` });
      await tab.waitFor(`${SQUARES}.length === 6 && ${SQUARES}.every(([left, right]) => right - left === 64)`, "home's loading rows");
      await sized(tab, width, percent);
      return (await tab.run(SQUARES)) as number[][];
    });
    await tab.waitFor(`${ROWS}.length === ${ON_HOME}`, "home's rows");
    await tab.run(FRAMES);
    const pictures = (await measured(tab)).filter(({ picture }) => picture !== null).map(({ picture }) => [picture!.left, picture!.right]);
    // The import row's, the links' and the images'.
    expect(pictures).toHaveLength(7);
    expect(squares).toHaveLength(6);
    for (const square of squares) for (const picture of pictures) expect(square).toEqual(picture);
  }, 60_000);
});
