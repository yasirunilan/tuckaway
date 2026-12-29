import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The block that each "Don't analyze" switch stands on (USE-322;
// docs/DESIGN.md, A3 and A5), on the built app: in the add sheet, in Settings
// and on the import page. In Chrome at 320px wide, in light and dark, at 100%
// and 200% text:
// - it has the `sunken` fill, 10px corners and 16px of padding, with the
//   design's space above and below;
// - its words are at least 4.5 to 1 on it, and the switch's track 3 to 1;
// - all of its words and its track are inside it, and nothing scrolls sideways;
// - a tap or a click anywhere on it turns the switch: a corner, the words, the
//   switch; a click beside it doesn't;
// - with a keyboard, the one focus ring is around the block, and it shows
//   whole when the block that takes focus is partly off the screen.
// And in Settings: the block that stands in while the page loads has the same
// height, the block keeps its height while "Saving…" shows, and the guide's
// link lands on the section's heading.
// 200% text is the root at 200%. Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const SUNKEN = { light: "rgb(241, 236, 227)", dark: "rgb(46, 41, 36)" };
const ACCENT = { light: "rgb(47, 93, 80)", dark: "rgb(143, 199, 180)" };
const WIDTH = 320;
const HEADING = "What's sent to an AI provider";

let app: BuiltApp;
let chrome: Chrome;
let owner: TestUser;
let user: SessionUser;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  owner = await createUserWithData("dont-analyze-block");
  await parkQueuedJobs(owner);
  user = await signIn(owner, { secure: true });
}, 90_000);

// A Chrome of its own for each case: with the Mac's display asleep, headless
// Chrome stops drawing about a minute into its life.
beforeEach(async () => {
  // Every case starts with "Don't analyze new items" off, as a case in
  // Settings turns it on for the account, and the other two places start at it.
  await sql`delete from public.user_settings where user_id = ${owner.id}`;
  chrome = await launchChrome();
}, 60_000);

afterEach(async () => {
  await chrome?.close();
});

afterAll(async () => {
  app?.stop();
  if (owner) await deleteUser(owner);
  await sql.end();
});

/** A phone on `path`, once `until` holds. */
async function phone(path: string, until: string): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await sized(tab, WIDTH);
  await tab.emulate({ touch: true, reducedMotion: true });
  await tab.setCookies(app.base, user.jar);
  await tab.open(`${app.base}${path}`, { until });
  return tab;
}

const sized = (tab: ChromeTab, width: number) => tab.send("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: true });

/** The page in `theme` with its text at `percent`, once the fonts have loaded. */
async function drawnIn(tab: ChromeTab, theme: Theme, percent: number) {
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
}

const FLOATING_SAVE = `[...document.querySelectorAll("main > button")].find((one) => one.textContent.trim() === "Save" && one.checkVisibility())`;

/** Each place with a block: its page, its switch, and the space above it and, where something is always there, below it, at 100% text. */
const PLACES = [
  { where: "in the add sheet", path: "/", id: "save-skip-ai", above: 16, below: 16 },
  { where: "in Settings", path: "/settings", id: "setting-skip-ai", above: 16, below: null },
  { where: "on the import page", path: "/import", id: "import-skip-ai", above: 24, below: 16 },
] as const;
type Place = (typeof PLACES)[number];

async function at({ path, id }: Pick<Place, "path" | "id">): Promise<ChromeTab> {
  const tab = await phone(path, path === "/" ? `${FLOATING_SAVE} !== undefined` : `document.getElementById("${id}") !== null`);
  if (path === "/") {
    await tab.run(`(${FLOATING_SAVE}.click(), true)`);
    await tab.waitFor(`document.getElementById("${id}")?.closest("dialog")?.open === true`, "The add sheet did not open");
  }
  return tab;
}

type Drawn = { fill: string; corners: string[]; padding: string; above: number; below: number | null; label: string; helpers: string[]; track: string; outside: string[]; sideways: number };

const drawn = (id: string) => `(() => {
  const block = document.getElementById("${id}").closest("label");
  const style = getComputedStyle(block);
  const box = block.getBoundingClientRect();
  const track = block.querySelector(":scope > span[aria-hidden]");
  const [label, ...helpers] = block.firstElementChild.children;
  const outside = [];
  const within = (name, r) => { if (r.left < box.left + 15.5 || r.right > box.right - 15.5 || r.top < box.top + 15.5 || r.bottom > box.bottom - 15.5) outside.push(name); };
  within("the track", track.getBoundingClientRect());
  for (const words of [label, ...helpers]) {
    const range = document.createRange();
    range.selectNodeContents(words);
    for (const r of range.getClientRects()) within(words.textContent, r);
  }
  // The next thing below that is drawn: not an empty message region, nor words for a screen reader alone.
  let after = block.parentElement.nextElementSibling;
  while (after && after.getBoundingClientRect().height <= 1) after = after.nextElementSibling;
  return {
    fill: style.backgroundColor,
    corners: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius],
    padding: style.padding,
    above: Math.round(box.top - block.parentElement.previousElementSibling.getBoundingClientRect().bottom),
    below: after ? Math.round(after.getBoundingClientRect().top - box.bottom) : null,
    label: getComputedStyle(label).color,
    helpers: helpers.map((one) => getComputedStyle(one).color),
    track: getComputedStyle(track).backgroundColor,
    outside,
    sideways: document.documentElement.scrollWidth,
  };
})()`;

/** The ring around the block and around its track, as `width style colour offset`, or null for none. */
const rings = (id: string) => `(() => {
  const block = document.getElementById("${id}").closest("label");
  return [block, block.querySelector(":scope > span[aria-hidden]")].map((one) => {
    const style = getComputedStyle(one);
    return style.outlineStyle === "none" ? null : [style.outlineWidth, style.outlineStyle, style.outlineColor, style.outlineOffset].join(" ");
  });
})()`;

/** WCAG's contrast between two `rgb()` colours. */
function contrast(a: string, b: string): number {
  const light = (colour: string) => {
    const [r, g, bl] = colour.match(/[\d.]+/g)!.map((value) => Number(value) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

describe.each(PLACES)("the \"Don't analyze\" block $where (USE-322)", (place) => {
  const { id } = place;

  it("is drawn as designed, with everything inside it", async () => {
    const tab = await at(place);
    for (const theme of THEMES) {
      for (const percent of [100, 200]) {
        await drawnIn(tab, theme, percent);
        const label = `${theme}, ${percent}%`;
        const scale = percent / 100;
        const block = (await tab.run(drawn(id))) as Drawn;
        const { fill, corners, padding, above, outside, sideways } = block;
        expect({ label, fill, corners, padding, above, outside, sideways }).toEqual({
          label,
          fill: SUNKEN[theme],
          corners: ["10px", "10px", "10px", "10px"],
          padding: "16px",
          above: place.above * scale,
          outside: [],
          sideways: WIDTH,
        });
        if (place.below !== null) expect({ label, below: block.below }).toEqual({ label, below: place.below * scale });
        expect(block.helpers.length, label).toBeGreaterThan(0);
        for (const words of [block.label, ...block.helpers]) expect(contrast(words, fill), label).toBeGreaterThanOrEqual(4.5);
        expect(contrast(block.track, fill), label).toBeGreaterThanOrEqual(3);
      }
    }
  }, 60_000);

  it("has the focus ring around the whole block, and only with a keyboard", async () => {
    const tab = await at(place);
    expect(await tab.run(rings(id))).toEqual([null, null]);
    // From whatever comes just before the switch in its page or sheet.
    await tab.run(`(() => {
      const input = document.getElementById("${id}");
      const stops = [...(input.closest("dialog") ?? document).querySelectorAll("a[href], button, input, textarea")].filter((one) => one.tabIndex >= 0 && !one.disabled && one.checkVisibility());
      stops[stops.indexOf(input) - 1].focus();
      return true;
    })()`);
    await tab.pressTab();
    expect(await tab.run("document.activeElement.id")).toBe(id);
    for (const theme of THEMES) {
      await drawnIn(tab, theme, 100);
      expect({ theme, rings: await tab.run(rings(id)) }).toEqual({ theme, rings: [`2px solid ${ACCENT[theme]} 2px`, null] });
    }
  }, 60_000);

  // The add sheet has nothing to scroll at 100% text; control-shapes.test.ts focuses its controls in turn.
  it.skipIf(place.path === "/")("shows its ring whole when the keyboard comes to it while part of it is off the screen", async () => {
    const tab = await at(place);
    const box = `document.getElementById("${id}").closest("label").getBoundingClientRect()`;
    // Room above and below, so that the block can be scrolled past either edge.
    await tab.run(`(document.body.style.paddingBlock = "100vh", true)`);
    for (const [edge, across] of [
      ["top", 0],
      ["bottom", "innerHeight"],
    ] as const) {
      for (const part of [0.05, 0.5, 0.95]) {
        const where = `${part} of it past the screen's ${edge}`;
        // In turn, whether Chrome's own box for the switch is on the screen or not.
        await tab.run(`(() => {
          document.activeElement?.blur();
          const box = ${box};
          window.scrollTo({ top: scrollY + box.top + box.height * ${edge === "top" ? part : 1 - part} - ${across}, behavior: "instant" });
          return true;
        })()`);
        expect({ where, whole: await tab.run(`${box}.top >= 0 && ${box}.bottom <= innerHeight`) }).toEqual({ where, whole: false });
        // As a keyboard's focus does: it scrolls to what takes it, and the ring shows.
        await tab.run(`(document.getElementById("${id}").focus({ focusVisible: true }), new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))`);
        // The ring is 4px outside the block. Chrome scrolls by whole pixels, so an edge can be up to half of one out.
        const ring = (await tab.run(`({ top: ${box}.top - 4, bottom: innerHeight - ${box}.bottom - 4 })`)) as { top: number; bottom: number };
        expect({ where, ...ring, cut: ring.top < -0.5 || ring.bottom < -0.5 }).toEqual({ where, ...ring, cut: false });
      }
    }
  }, 60_000);

  // At this size the block is taller than the screen in Settings.
  it("has its switch and its ring's sides on the screen when Tab or Shift+Tab comes to it at 320 by 640px and 200% text, and turns once at each press down it", async () => {
    const tab = await at(place);
    await drawnIn(tab, "light", 200);
    const block = `document.getElementById("${id}").closest("label")`;
    if (place.path === "/") {
      // The sheet's Save comes after the switch once there is something to save.
      await tab.run(`(document.getElementById("${id}").closest("dialog").querySelector("textarea").focus(), true)`);
      await tab.send("Input.insertText", { text: "A note" });
    }
    for (const [key, from, modifiers] of [
      ["Tab", -1, 0],
      ["Shift+Tab", 1, 8],
    ] as const) {
      const beside = await tab.run(`(() => {
        const input = document.getElementById("${id}");
        const all = [...(input.closest("dialog") ?? document).querySelectorAll("button, a[href], summary, input:not([type=hidden]), textarea, [tabindex='0']")].filter((one) => one.checkVisibility({ visibilityProperty: true }) && !one.disabled && one.tabIndex >= 0);
        const next = all[all.indexOf(input) + ${from}];
        next?.focus();
        next?.scrollIntoView({ block: "center", behavior: "instant" });
        return next !== undefined && document.activeElement === next;
      })()`);
      expect({ key, beside }).toEqual({ key, beside: true });
      for (const type of ["rawKeyDown", "keyUp"]) await tab.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers });
      await tab.waitFor(`document.activeElement?.id === "${id}"`, `${key} did not come to the switch`);
      await tab.run("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
      const track = (await tab.run(`(({ top, bottom }) => ({ top, bottom }))(${block}.querySelector(":scope > span[aria-hidden]").getBoundingClientRect())`)) as { top: number; bottom: number };
      expect({ key, ...track, shows: track.top >= -0.5 && track.bottom <= 640.5 }).toEqual({ key, ...track, shows: true });
      // The ring's sides are 4px outside the block, and nothing up to the page cuts them off.
      const sides = await tab.run(`(() => {
        const box = ${block}.getBoundingClientRect();
        let [left, right] = [0, document.documentElement.clientWidth];
        for (let part = ${block}.parentElement; part && part !== document.body; part = part.parentElement) {
          if (getComputedStyle(part).overflowX === "visible") continue;
          const edge = part.getBoundingClientRect();
          [left, right] = [Math.max(left, edge.left), Math.min(right, edge.right)];
        }
        return { ring: getComputedStyle(${block}).outlineStyle, left: box.left - 4 >= left - 0.5, right: box.right + 4 <= right + 0.5 };
      })()`);
      expect({ key, sides }).toEqual({ key, sides: { ring: "solid", left: true, right: true } });
    }
    // How often the switch turned: a press on the label also presses the checkbox, which must not count twice.
    await tab.run(`(window.turns = 0, document.getElementById("${id}").addEventListener("change", () => window.turns++), true)`);
    let on = (await tab.run(`document.getElementById("${id}").checked`)) as boolean;
    let turns = 0;
    for (const how of ["tapped", "clicked"] as const) {
      await tab.emulate({ touch: how === "tapped", reducedMotion: true });
      for (const down of [0.02, 0.25, 0.5, 0.75, 0.98]) {
        const { x, y } = (await tab.run(`(() => {
          const line = () => { const box = ${block}.getBoundingClientRect(); return box.top + box.height * ${down}; };
          let part = ${block}.parentElement;
          while (part !== document.body && !["auto", "scroll"].includes(getComputedStyle(part).overflowY)) part = part.parentElement;
          (part === document.body ? document.scrollingElement : part).scrollBy({ top: line() - 320, behavior: "instant" });
          const box = ${block}.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: line() };
        })()`)) as { x: number; y: number };
        if (how === "tapped") await tab.touch([{ x, y }]);
        else for (const type of ["mousePressed", "mouseReleased"]) await tab.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
        on = !on;
        turns++;
        const where = `${how} ${down * 100}% of the way down`;
        await tab.waitFor(`window.turns >= ${turns} && ${block}.getAttribute("aria-busy") !== "true"`, `${where}: the switch did not turn`);
        await tab.run("new Promise((done) => setTimeout(() => done(true), 100))");
        expect({ where, turns: await tab.run("window.turns"), on: await tab.run(`document.getElementById("${id}").checked`) }).toEqual({ where, turns, on });
      }
    }
  }, 60_000);

  it.each(["tapped", "clicked"] as const)("turns its switch when it is %s anywhere: a corner, the words, the space between and the switch itself", async (how) => {
    const tab = await at(place);
    if (how === "clicked") await tab.emulate({ touch: false, reducedMotion: true });
    const press = async ({ x, y }: { x: number; y: number }) => {
      if (how === "tapped") return tab.touch([{ x, y }]);
      await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      for (const type of ["mousePressed", "mouseReleased"]) await tab.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    };
    const points = (await tab.run(`(() => {
      const block = document.getElementById("${id}").closest("label");
      block.scrollIntoView({ block: "center" });
      const box = block.getBoundingClientRect();
      const middle = (r) => [r.left + r.width / 2, r.top + r.height / 2];
      const words = [...block.firstElementChild.children].map((line, n) => {
        const range = document.createRange();
        range.selectNodeContents(line);
        return [n === 0 ? "the label" : "helper line " + n, ...middle(range.getClientRects()[0])];
      });
      const track = block.querySelector(":scope > span[aria-hidden]").getBoundingClientRect();
      const all = [["the top left corner", box.left + 6, box.top + 6], ["the bottom right corner", box.right - 6, box.bottom - 6], ...words, ["beside the switch", track.left - 8, track.top + track.height / 2], ["the switch", ...middle(track)], ["left of the block", box.left - 6, box.top + box.height / 2], ["right of the block", box.right + 6, box.top + box.height / 2], ["above the block", box.left + box.width / 2, box.top - 6], ["below the block", box.left + box.width / 2, box.bottom + 6]];
      return all.map(([where, x, y]) => ({ where, x, y, block: document.elementFromPoint(x, y)?.closest("label") === block }));
    })()`)) as { where: string; x: number; y: number; block: boolean }[];
    const beside = points.splice(-4);
    expect(points.length).toBeGreaterThanOrEqual(6);
    let on = false;
    expect(await tab.run(`document.getElementById("${id}").checked`)).toBe(on);
    for (const { where, x, y, block } of points) {
      expect({ where, block }).toEqual({ where, block: true });
      await press({ x, y });
      on = !on;
      // In Settings the tap also saves, which ends before the next one.
      await tab.waitFor(`document.getElementById("${id}").checked === ${on} && document.getElementById("${id}").closest("label").getAttribute("aria-busy") !== "true"`, `Pressing ${where} did not turn the switch ${on ? "on" : "off"}`);
    }
    // Beside it, with the mouse alone: Chrome gives a finger that lands a few px from a control that control.
    if (how === "tapped") return;
    for (const point of beside) {
      await press(point);
      // Longer than a press takes to turn it.
      await tab.run("new Promise((done) => setTimeout(() => done(true), 400))");
      expect({ ...point, on: await tab.run(`document.getElementById("${id}").checked`) }).toEqual({ ...point, block: false, on });
    }
  }, 60_000);
});

describe("Settings' first section (USE-322)", () => {
  it("has an empty block while the page loads, as high as the switch's own at every size", async () => {
    const tab = await at(PLACES[1]);
    const heights = `(async () => {
      const page = await (await fetch("/settings")).text();
      const loading = new DOMParser().parseFromString(page, "text/html").querySelector('section[aria-labelledby="new-items-heading"][aria-busy="true"] div[aria-hidden="true"]');
      if (!loading) return null;
      const block = document.getElementById("setting-skip-ai").closest("label");
      const copy = document.importNode(loading, true);
      block.after(copy);
      const shown = [...copy.querySelectorAll("*")].filter((one) => one.checkVisibility({ visibilityProperty: true }) && one.textContent.trim() !== "").length;
      const both = [block, copy].map((one) => one.getBoundingClientRect()).map(({ width, height }) => [width, height]);
      const fill = getComputedStyle(copy).backgroundColor;
      copy.remove();
      return { shown, fill, block: both[0], loading: both[1] };
    })()`;
    for (const width of [WIDTH, 412, 768]) {
      await sized(tab, width);
      for (const percent of [100, 200]) {
        await drawnIn(tab, "light", percent);
        const at = `${width}px, ${percent}%`;
        const found = (await tab.run(heights)) as { shown: number; fill: string; block: number[]; loading: number[] } | null;
        expect({ at, found: found && { shown: found.shown, fill: found.fill, loading: found.loading } }).toEqual({ at, found: { shown: 0, fill: SUNKEN.light, loading: found?.block } });
      }
    }
  }, 60_000);

  it("keeps the block's height while \"Saving…\" shows, so nothing below it moves, and reads none of the hidden words", async () => {
    const tab = await at(PLACES[1]);
    // The save is held until the test lets it go.
    await tab.run(`(() => {
      const before = window.fetch;
      window.fetch = (...call) => (call[1]?.method === "POST" ? new Promise((answer) => { window.letGo = () => { window.letGo = null; answer(before(...call)); }; }) : before(...call));
      return true;
    })()`);
    const label = `document.getElementById("setting-skip-ai").closest("label")`;
    const read = async () => {
      const { nodes } = await tab.send<{ nodes: { ignored: boolean; name?: { value: string } }[] }>("Accessibility.getFullAXTree");
      const names = nodes.filter((one) => !one.ignored).map((one) => String(one.name?.value ?? ""));
      return { line2: names.some((name) => name.includes("Turning this on also stops")), saving: names.some((name) => name.includes("Saving…")) };
    };
    const places = () =>
      tab.run(`(() => {
        const down = (one) => Math.round((one.getBoundingClientRect().top + scrollY) * 10) / 10;
        return { block: ${label}.getBoundingClientRect().height, below: [...document.querySelectorAll("main h2")].filter((one) => one.checkVisibility()).slice(1).map(down) };
      })()`) as Promise<{ block: number; below: number[] }>;
    for (const [width, percent] of [[360, 100], [WIDTH, 200]]) {
      await sized(tab, width);
      await drawnIn(tab, "light", percent);
      const size = `${width}px, ${percent}%`;
      const before = await places();
      expect(before.below.length, size).toBeGreaterThan(1);
      expect({ size, ...(await read()) }).toEqual({ size, line2: true, saving: false });
      await tab.run(`(document.getElementById("setting-skip-ai").click(), true)`);
      await tab.waitFor(`typeof window.letGo === "function" && ${label}.getAttribute("aria-busy") === "true"`, "The save did not start");
      expect({ size, while: await places(), ...(await read()) }).toEqual({ size, while: before, line2: false, saving: true });
      await tab.run("(window.letGo(), true)");
      await tab.waitFor(`${label}.getAttribute("aria-busy") !== "true"`, "The save did not end");
      expect({ size, after: await places(), ...(await read()) }).toEqual({ size, after: before, line2: true, saving: false });
    }
  }, 60_000);

  it("is where the guide's \"Don't analyze new items\" lands: its heading at the top, focused", async () => {
    const link = `[...document.querySelectorAll("main a")].find((one) => one.textContent === "Don't analyze new items")`;
    const tab = await phone("/guide", `${link} !== undefined`);
    await tab.run(`(${link}.click(), true)`);
    await tab.waitFor(`location.pathname === "/settings" && document.activeElement?.id === "new-items-heading"`, "The heading did not take focus");
    const heading = (await tab.run(`(() => {
      const one = document.activeElement;
      return { tag: one.tagName, words: one.textContent, top: Math.round(one.getBoundingClientRect().top), ring: getComputedStyle(one).outlineStyle };
    })()`)) as Record<string, unknown>;
    expect(heading).toEqual({ tag: "H2", words: HEADING, top: 0, ring: "none" });
    expect(await tab.accessibleName("document.activeElement")).toBe(HEADING);
  }, 60_000);
});
