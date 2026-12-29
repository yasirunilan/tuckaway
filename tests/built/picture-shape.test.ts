import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createAccount, deleteAccount, keyOf, parkQueuedJobs, type TestUser } from "../db/helpers";
import { SEALED_LABEL, sealImage, sealSmallImage } from "../db/sealed-files";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The shape of the picture's box on the item page (USE-338; docs/DESIGN.md,
// "The picture"), on the built app in Chrome, for a tall phone screenshot, a
// wide picture and a square one:
// - after a tap on a row whose picture has arrived, the box and what is below
//   it, "View full size" included, are where they stay from the first frame
//   the box is drawn, at 320px with 200% text and on a computer, in light and
//   dark, and the picture is asked for once;
// - the picture is whole, within 2px of the size the page has always given
//   it: the column's width, no less than 120px and no more than 70% of the screen tall;
// - after a reload the box changes size at most once;
// - a tall picture that can't be shown leaves a box of 4:3 at most, with its
//   message and "Try again" on a 360 by 740 screen without scrolling, and
//   "Try again" stays where it is until the answer to a press comes.
// 200% text is the root at 200%. Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");

const SHAPES = { tall: [1179, 2556], wide: [1600, 900], square: [1000, 1000] } as const;
type Shape = keyof typeof SHAPES;

let app: BuiltApp;
let chrome: Chrome;
let account: string | undefined;
let user: SessionUser;
const pictures = {} as Record<Shape | "missing", string>;

/** A made-up picture `width` by `height`, and its small copy of at most 400px, both drawn by Chrome as the app's own page draws the copy. */
async function drawPicture(tab: ChromeTab, width: number, height: number): Promise<{ original: Buffer; small: Buffer }> {
  const drawn = (await tab.run(`(async () => {
    const draw = async (width, height, type) => {
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      const context = canvas.getContext("2d");
      context.fillStyle = "#4a7a5c";
      context.fillRect(0, 0, width, height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, type));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
    };
    const scale = Math.min(1, 400 / Math.max(${width}, ${height}));
    return { original: await draw(${width}, ${height}, "image/png"), small: await draw(Math.round(${width} * scale), Math.round(${height} * scale), "image/webp") };
  })()`)) as { original: string; small: string };
  return { original: Buffer.from(drawn.original, "base64"), small: Buffer.from(drawn.small, "base64") };
}

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the pictures sealed here open there.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  const id = (account = await createAccount(`picture-shape-${randomUUID()}@example.com`));
  await keyOf(id);
  const drawing = await launchChrome();
  try {
    const tab = await drawing.newTab();
    for (const name of ["tall", "wide", "square", "missing"] as const) {
      const item = (pictures[name] = randomUUID());
      const [width, height] = SHAPES[name === "missing" ? "tall" : name];
      const { original, small } = await drawPicture(tab, width, height);
      const paths = { file_path: `${id}/${item}.png`, small_file_path: `${id}/${item}.small.webp` };
      // "missing": its row has its small copy, and its own file is gone.
      if (name !== "missing") expect((await admin.storage.from("items").upload(paths.file_path, await sealImage(id, item, original), { contentType: SEALED_LABEL })).error).toBeNull();
      expect((await admin.storage.from("items").upload(paths.small_file_path, await sealSmallImage(id, item, small), { contentType: SEALED_LABEL })).error).toBeNull();
      expect((await admin.from("items").insert({ id: item, user_id: id, kind: "image", status: "ready", skip_ai: true, ...paths })).error).toBeNull();
    }
  } finally {
    await drawing.close();
  }
  await parkQueuedJobs({ id } as TestUser);
  user = await signIn({ id } as TestUser, { secure: true });
}, 120_000);

afterAll(async () => {
  app?.stop();
  if (account) await deleteAccount(account);
});

// A Chrome of its own for each case: with the Mac's display asleep, headless
// Chrome stops drawing about a minute into its life.
beforeEach(async () => {
  chrome = await launchChrome();
}, 60_000);

afterEach(async () => {
  await chrome?.close();
});

type Screen = { width: number; height: number; text: 100 | 200; touch: boolean };
const PHONE: Screen = { width: 320, height: 640, text: 200, touch: true };
const COMPUTER: Screen = { width: 1280, height: 900, text: 100, touch: false };

// In every frame from the document's start: the box's size, where the box and
// what follows its block start in the document, where "View full size" and
// "Try again" are, and whether the picture shows. A change between pages is
// ended as it starts, so that it holds nothing back.
const SAMPLER = (text: number) => `(() => {
  window.__frames = [];
  const top = (element) => element ? element.getBoundingClientRect().top + scrollY : null;
  const named = (section, name) => [...section.querySelectorAll("button")].find((button) => button.closest("dialog") === null && button.textContent.startsWith(name));
  const sample = () => {
    requestAnimationFrame(sample);
    if (!document.documentElement) return;
    if (document.documentElement.style.fontSize !== "${text}%") document.documentElement.style.fontSize = "${text}%";
    document.activeViewTransition?.skipTransition();
    const heading = [...document.querySelectorAll("main article section > h2")].find((h2) => h2.textContent === "Image" && h2.checkVisibility());
    if (!heading) return;
    const section = heading.parentElement, box = heading.nextElementSibling, image = box.querySelector("img"), size = box.getBoundingClientRect();
    const view = named(section, "View full size"), again = named(section, "Try again");
    window.__frames.push({
      width: size.width, height: size.height, top: top(box), below: top(section.nextElementSibling), view: top(view ?? null), viewShown: !!view && getComputedStyle(view).visibility === "visible",
      again: top(again ?? null), busy: again?.getAttribute("aria-disabled") === "true", shown: !!image && !image.classList.contains("opacity-0"),
      fit: image ? getComputedStyle(image).objectFit : null, natural: image ? [image.naturalWidth, image.naturalHeight] : null, line: section.querySelector('[role="alert"]').textContent,
    });
  };
  requestAnimationFrame(sample);
})()`;

type Frame = {
  width: number;
  height: number;
  top: number;
  below: number;
  view: number | null;
  viewShown: boolean;
  again: number | null;
  busy: boolean;
  shown: boolean;
  fit: string | null;
  natural: [number, number] | null;
  line: string;
};

const frames = async (tab: ChromeTab) => (await tab.run("window.__frames")) as Frame[];

/** A tab in front, signed in, on `screen`, that samples every frame and has not opened a page yet. */
async function tabOn(screen: Screen, theme: "light" | "dark"): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.bringToFront();
  await tab.emulate({ touch: screen.touch, reducedMotion: false });
  await tab.send("Emulation.setDeviceMetricsOverride", { width: screen.width, height: screen.height, deviceScaleFactor: 1, mobile: screen.touch });
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: SAMPLER(screen.text) });
  await tab.setCookies(app.base, user.jar);
  return tab;
}

/** Every answer takes 400ms more, so that what is drawn while the page waits for one is drawn for a number of frames. */
const slowly = (tab: ChromeTab) => tab.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: -1, uploadThroughput: -1 });

/** From home, once the row's picture has arrived: a tap on the row of `item`. Returns the requests sent before it. */
async function tapRow(tab: ChromeTab, item: string): Promise<number> {
  const row = `document.querySelector('main li a[href="/items/${item}"]')`;
  await tab.open(`${app.base}/`, { until: `(() => { const image = ${row}?.closest("li").querySelector("img"); return !!image && image.complete && image.naturalWidth > 0; })()` });
  await slowly(tab);
  const before = tab.requests().length;
  await tab.run(`(${row}.click(), true)`);
  return before;
}

/** The height the page gives a picture of `shape` in a column `width` wide: whole, no less than 120px and no more than 70% of the screen tall. */
function pictureHeight(shape: Shape, width: number, screen: Screen): number {
  const [across, down] = SHAPES[shape];
  return Math.min(screen.height * 0.7, Math.max(120, (width * down) / across));
}

/** One of each value, in the order they came, however many frames each lasted. */
const steps = <T>(values: readonly T[]) => values.filter((value, n) => n === 0 || value !== values[n - 1]);

describe("after a tap on a row whose picture has arrived", () => {
  const CASES = [["at 320px with 200% text", PHONE], ["on a computer", COMPUTER]] as const;
  it.each(CASES.flatMap(([where, screen]) => (["light", "dark"] as const).map((theme) => [where, theme, screen] as const)))(
    "%s, in %s, nothing on the page moves as the picture arrives, whatever its shape",
    async (_where, theme, screen) => {
      for (const shape of ["tall", "wide", "square"] as const) {
        const tab = await tabOn(screen, theme);
        const before = await tapRow(tab, pictures[shape]);
        await tab.waitFor(`window.__frames.filter((frame) => frame.shown).length >= 10 && document.querySelector('main img[alt="Saved image"]').getAnimations().length === 0`, `the ${shape} picture to show and its fade to end`);
        const faded = (await frames(tab)).length;
        await tab.waitFor(`window.__frames.length >= ${faded + 10}`, "ten frames after the fade");
        const drawn = await frames(tab);
        // The box was drawn before the picture came, and "View full size" showed with the picture.
        expect(drawn[0], shape).toMatchObject({ shown: false, viewShown: false });
        expect(drawn.at(-1), shape).toMatchObject({ shown: true, viewShown: true, fit: "contain", natural: [...SHAPES[shape]] });
        for (const part of ["width", "height", "top", "view", "below"] as const) expect(steps(drawn.map((frame) => frame[part])), `${shape}: ${part}`).toHaveLength(1);
        expect(Math.abs(drawn[0].height - pictureHeight(shape, drawn[0].width, screen)), shape).toBeLessThanOrEqual(2);
        // The full picture, once, and the small copy never again.
        const asked = tab.requests().slice(before).map(({ url }) => new URL(url)).filter((url) => url.pathname.endsWith("/image"));
        expect(asked.map((url) => url.pathname + url.search), shape).toEqual([`/api/items/${pictures[shape]}/image`]);
      }
    },
  );
});

describe("after a reload", () => {
  it.each(["tall", "wide", "square"] as const)("the box of a %s picture changes size at most once, to the picture's own shape", async (shape) => {
    const tab = await tabOn(PHONE, "light");
    await tapRow(tab, pictures[shape]);
    await tab.waitFor(`window.__frames.some((frame) => frame.shown)`, "the picture to show after the tap");
    await tab.load(`${app.base}/items/${pictures[shape]}`, `window.__frames.filter((frame) => frame.shown).length >= 10`);
    const drawn = await frames(tab);
    const heights = steps(drawn.map((frame) => frame.height));
    expect(heights.length).toBeLessThanOrEqual(2);
    // Before it shows, 4:3: nothing of the shape was kept.
    for (const { height, width } of drawn.filter((frame) => !frame.shown)) expect(height).toBeCloseTo((width * 3) / 4, 1);
    expect(Math.abs(heights.at(-1)! - pictureHeight(shape, drawn[0].width, PHONE))).toBeLessThanOrEqual(2);
  });
});

describe("a tall picture that can't be shown", () => {
  it("leaves a box of 4:3, with its message and Try again on a 360 by 740 screen, and Try again stays still until a press is answered", async () => {
    const screen: Screen = { width: 360, height: 740, text: 100, touch: true };
    const tab = await tabOn(screen, "light");
    await tapRow(tab, pictures.missing);
    await tab.waitFor(`window.__frames.at(-1)?.line === "Couldn't show this image."`, "the message");
    const drawn = await frames(tab);
    // The picture's shape while the page loads it and asks by itself, then 4:3 in the frame the message shows.
    const failed = drawn.findIndex((frame) => frame.line !== "");
    expect(failed).toBeGreaterThan(0);
    expect(steps(drawn.slice(0, failed).map((frame) => frame.height))).toEqual([screen.height * 0.7]);
    for (const { height, width } of drawn.slice(failed)) expect(height).toBeCloseTo((width * 3) / 4, 1);
    // All of "Try again" is on screen, with the page not scrolled.
    const again = (await tab.run(`(() => { const button = [...document.querySelectorAll("main button")].find((button) => button.textContent.startsWith("Try again")); return { bottom: button.getBoundingClientRect().bottom, scrolled: scrollY }; })()`)) as { bottom: number; scrolled: number };
    expect(again.scrolled).toBe(0);
    expect(again.bottom).toBeLessThanOrEqual(screen.height);

    const pressed = drawn.length;
    await tab.run(`([...document.querySelectorAll("main button")].find((button) => button.textContent.startsWith("Try again")).click(), true)`);
    await tab.waitFor(`window.__frames.slice(${pressed}).some((frame) => frame.busy) && !window.__frames.at(-1).busy`, "the press to be answered");
    const after = (await frames(tab)).slice(pressed);
    expect(after.filter((frame) => frame.busy).length).toBeGreaterThan(1);
    expect(steps(after.map((frame) => frame.again))).toEqual([drawn.at(-1)!.again]);
    expect(steps(after.map((frame) => frame.height))).toHaveLength(1);
  });

  it("never grows its box on a phone held sideways, where 4:3 would be taller than 70% of the screen", async () => {
    const tab = await tabOn({ width: 740, height: 360, text: 100, touch: true }, "light");
    await tapRow(tab, pictures.missing);
    await tab.waitFor(`window.__frames.at(-1)?.line === "Couldn't show this image."`, "the message");
    expect(steps((await frames(tab)).map((frame) => frame.height))).toEqual([252]);
  });
});
