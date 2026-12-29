import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The add sheet's image row at large text (USE-252; docs/DESIGN.md, "The image
// row at large text"), on the built app, in Chrome:
// - where the longest word of the row's two lines fits beside "Remove", the row
//   is as it was before: the picture, the lines and "Remove" side by side,
//   centred, 0.75rem apart;
// - where it doesn't, "Remove" is under the lines and starts where they do, and
//   the picture lines up with the first one;
// - in both, no word runs under "Remove" or its focus ring, the ring shows
//   whole, and focus moves as USE-240 has it when an image is chosen or removed.
// Larger text is a larger root font size. Needs `pnpm build`, the local stack,
// and Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const PICTURE = fileURLToPath(new URL("../../public/icons/icon-512.png", import.meta.url));
const HEIGHT = 800;
/** Where "Remove" goes under the lines, as [the screen's width, the text's percent]. */
const UNDER = [[320, 165], [320, 175], [320, 200], [340, 180], [360, 190], [360, 200], [375, 200]] as const;
/** Where it stays beside them. The last is the desktop's dialog. */
const BESIDE = [[320, 100], [320, 130], [320, 155], [340, 165], [360, 100], [360, 180], [390, 200], [412, 100], [412, 200], [1024, 200]] as const;

let app: BuiltApp;
let chrome: Chrome;
let owner: TestUser;
let user: SessionUser;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  owner = await createUserWithData("image-row");
  await parkQueuedJobs(owner);
  user = await signIn(owner, { secure: true });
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
});

const button = (label: string) => `[...document.querySelectorAll("dialog[open] button")].find((one) => one.textContent.trim() === "${label}")`;
const REMOVE = button("Remove");
const CHOOSE = button("Choose an image");
const FRAMES = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";
const focused = (tab: ChromeTab) => tab.run(`document.activeElement?.textContent.trim()`);

/** The screen at `width`, with its text at `percent`. */
async function sized(tab: ChromeTab, width: number, percent: number) {
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: HEIGHT, deviceScaleFactor: 2, mobile: width < 768 });
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
  await tab.run(FRAMES);
}

/** The add sheet open on home, before an image is chosen. */
async function sheet(width: number, percent: number): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: HEIGHT, deviceScaleFactor: 2, mobile: width < 768 });
  await tab.emulate({ touch: width < 768, reducedMotion: true });
  await tab.setCookies(app.base, user.jar);
  const save = `[...document.querySelectorAll("button")].find((one) => one.textContent.trim() === "Save" && one.checkVisibility())`;
  await tab.open(`${app.base}/`, { until: `${save} !== undefined` });
  await sized(tab, width, percent);
  await tab.run(`(${save}.click(), true)`);
  await tab.waitFor(`${CHOOSE} !== undefined`, "The add sheet did not open");
  return tab;
}

/** Chooses the picture, with focus on "Choose an image", as after its file dialog. */
async function choose(tab: ChromeTab) {
  await tab.run(`(${CHOOSE}.focus(), true)`);
  const { root } = await tab.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 });
  const { nodeId } = await tab.send<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector: "dialog[open] input[type=file]" });
  await tab.send("DOM.setFileInputFiles", { nodeId, files: [PICTURE] });
  await tab.waitFor(`${REMOVE} !== undefined`, "The image row did not show");
  await tab.run(FRAMES);
}

type Box = { left: number; top: number; right: number; bottom: number };
type Row = { row: Box; picture: Box; lines: Box; remove: Box; words: (Box & { word: string })[]; clip: Box; readFirst: boolean; sideways: number };

const measured = `(() => {
  const box = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  const remove = ${REMOVE};
  remove.scrollIntoView({ block: "center", behavior: "instant" });
  const dialog = remove.closest("dialog");
  const picture = dialog.querySelector("img");
  const said = [...dialog.querySelectorAll("p")].filter((one) => ["1 image chosen", "Made smaller and location removed before upload."].includes(one.textContent));
  const words = said.flatMap((line) => [...line.firstChild.data.matchAll(/\\S+/g)].map((match) => {
    const range = document.createRange();
    range.setStart(line.firstChild, match.index);
    range.setEnd(line.firstChild, match.index + match[0].length);
    return { word: match[0], ...box(range.getBoundingClientRect()) };
  }));
  // What cuts off anything drawn past it: the screen, and each part that scrolls.
  const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  for (let part = remove.parentElement; part; part = part.parentElement) {
    if (getComputedStyle(part).overflowX === "visible") continue;
    const edge = part.getBoundingClientRect();
    [clip.left, clip.top, clip.right, clip.bottom] = [Math.max(clip.left, edge.left), Math.max(clip.top, edge.top), Math.min(clip.right, edge.right), Math.min(clip.bottom, edge.bottom)];
  }
  return {
    row: box(picture.parentElement.getBoundingClientRect()),
    picture: box(picture.getBoundingClientRect()),
    lines: box(said[0].parentElement.getBoundingClientRect()),
    remove: box(remove.getBoundingClientRect()),
    words,
    clip,
    readFirst: said.length === 2 && said.every((line) => Boolean(line.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING)),
    sideways: Math.max(dialog.scrollWidth - dialog.clientWidth, document.documentElement.scrollWidth - innerWidth),
  };
})()`;

const middle = ({ top, bottom }: Box) => (top + bottom) / 2;

/** The row at one size: every place in it to a tenth of a pixel or so, and nothing over anything else. */
async function expectRow(tab: ChromeTab, [width, percent]: readonly [number, number], under: boolean) {
  await sized(tab, width, percent);
  const at = `${width}px, ${percent}%`;
  const { row, picture, lines, remove, words, clip, readFirst, sideways } = (await tab.run(measured)) as Row;
  const rem = (16 * percent) / 100;
  const gap = 0.75 * rem;
  // The pressed fill reaches 0.5rem past the label on each side, over the gap.
  const label = { left: remove.left + 0.5 * rem, right: remove.right - 0.5 * rem };
  const near = (what: string, value: number, expected: number) => expect(Math.abs(value - expected), `${at}: ${what} is at ${value}, not ${expected}`).toBeLessThan(0.2);

  // Only the longest word decides.
  const longest = Math.max(...words.map((one) => one.right - one.left));
  expect(words).toHaveLength(10);
  expect({ at, under: picture.right + gap + longest + gap + (label.right - label.left) > row.right }).toEqual({ at, under });

  near("the picture's left", picture.left, row.left);
  near("the picture's width", picture.right - picture.left, 64);
  near("the lines' left", lines.left, picture.right + gap);
  if (under) {
    near("the lines' right", lines.right, row.right);
    near("Remove's label's left", label.left, lines.left);
    near("Remove's top", remove.top, lines.bottom + 0.25 * rem);
    near("the lines' top", lines.top, row.top);
    near("the picture's top", picture.top, lines.top);
  } else {
    near("the lines' right", lines.right, label.left - gap);
    near("Remove's label's right", label.right, row.right);
    for (const [what, one] of [["the picture", picture], ["the lines", lines], ["Remove", remove]] as const) near(`${what}'s middle`, middle(one), middle(row));
    near("the row's height", row.bottom - row.top, Math.max(...[picture, lines, remove].map((one) => one.bottom - one.top)));
  }

  // The ring is 2px, 2px outside the button.
  const ring = { left: remove.left - 4, top: remove.top - 4, right: remove.right + 4, bottom: remove.bottom + 4 };
  const crossed = words.filter((one) => one.right > ring.left && one.left < ring.right && one.bottom > ring.top && one.top < ring.bottom);
  const cut = ring.left < clip.left || ring.top < clip.top || ring.right > clip.right || ring.bottom > clip.bottom;
  expect({ at, crossed: crossed.map((one) => one.word), cut, readFirst, sideways }).toEqual({ at, crossed: [], cut: false, readFirst: true, sideways: 0 });
  expect(remove.bottom - remove.top, at).toBeGreaterThanOrEqual(3 * rem - 0.1);
  expect(remove.right - remove.left, at).toBeGreaterThanOrEqual(3 * rem - 0.1);
}

describe("the add sheet's image row (USE-252)", () => {
  it("has Remove under the lines, starting where they do, where their longest word doesn't fit beside it", async () => {
    const tab = await sheet(320, 200);
    await choose(tab);
    for (const size of UNDER) await expectRow(tab, size, true);
  }, 60_000);

  it("is as it was, side by side, wherever that word fits", async () => {
    const tab = await sheet(320, 100);
    await choose(tab);
    for (const size of BESIDE) await expectRow(tab, size, false);
  }, 60_000);

  // The page's own words decide the move and the row's width decides where the
  // picture goes, so the two have to change at the same width.
  it("lines the picture up with the first line from the width at which Remove has to move, and not before", async () => {
    const tab = await sheet(320, 200);
    await choose(tab);
    await sized(tab, 320, 200);
    const { words, remove } = (await tab.run(measured)) as Row;
    // Two gaps, the longest word and Remove's label, in rem at 200% text.
    const needed = 2 * 0.75 + (Math.max(...words.map((one) => one.right - one.left)) + remove.right - remove.left) / 32 - 1;
    expect(Math.abs(needed - 8.02), `the row needs 64px + ${needed}rem`).toBeLessThan(0.1);
    for (const [rems, first] of [[8.01, true], [8.03, false]] as const) {
      // The text size at which the row is 64px and that many rem wide. The sheet's own sides may grow with the text too.
      let percent = 160;
      for (let turn = 0; turn < 5; turn += 1) {
        await sized(tab, 320, percent);
        const { row } = (await tab.run(measured)) as Row;
        percent = ((row.right - row.left - 64) / rems / 16) * 100;
      }
      await sized(tab, 320, percent);
      const { row, picture } = (await tab.run(measured)) as Row;
      expect(Math.abs((row.right - row.left - 64) / ((16 * percent) / 100) - rems)).toBeLessThan(0.005);
      expect(row.bottom - row.top).toBeGreaterThan(80);
      expect({ rems, first: Math.abs(picture.top - row.top) < 0.2, centred: Math.abs(middle(picture) - middle(row)) < 0.2 }).toEqual({ rems, first, centred: !first });
    }
  }, 60_000);

  it.each([
    ["under the lines", 320, true],
    ["beside them", 412, false],
  ] as const)("moves focus to Remove %s and back to Choose an image, its whole ring showing", async (_where, width, under) => {
    const tab = await sheet(width, 200);
    await choose(tab);
    expect(await focused(tab)).toBe("Remove");
    // A Tab away and back, so the focus is a keyboard's and its ring shows.
    await tab.pressTab();
    expect(await focused(tab)).not.toBe("Remove");
    for (const type of ["rawKeyDown", "keyUp"]) await tab.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
    await tab.waitFor(`document.activeElement === ${REMOVE}`, "Shift+Tab did not come back to Remove");
    expect(await tab.run(`(({ outlineStyle, outlineWidth, outlineOffset }) => [outlineStyle, outlineWidth, outlineOffset].join(" "))(getComputedStyle(document.activeElement))`)).toBe("solid 2px 2px");
    await expectRow(tab, [width, 200], under);
    await tab.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await tab.waitFor(`${REMOVE} === undefined`, "The image row did not go");
    expect(await focused(tab)).toBe("Choose an image");
  }, 60_000);
});
