import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createAccount, deleteAccount, keyOf, parkQueuedJobs, sealedContent, sealedItem, type TestUser } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The item page's title, link buttons and tags (USE-321; docs/DESIGN.md, A5
// "Item page" and A3 "Tag chip"), on the built app in Chrome:
// - the title is the largest text on the page, in the page's own text colour;
// - "Open" and "Copy" are side by side, each half the column with 12px
//   between them, or both full width, one above the other, when either one's
//   widest words don't fit its half; and neither moves nor changes size while
//   the copy button says "Copied" or "Couldn't copy", at every width of phone;
// - when an address can't be opened, its copy button stands alone: outlined,
//   full width, 16px under the line that says so;
// - tags are chips on `accent-tint`: at least 2rem tall, 8px apart, their
//   text at least 4.5 to 1, a long one whole inside its own chip;
// - a tag is no control: Tab never stops on one, and a tap changes nothing;
// - a screen reader is told a list with each tag once, and never the words
//   that only hold a button's width;
// - nothing scrolls sideways at 320px and 200% text, in light and dark.
// 200% text is the root at 200%. Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const TITLE = "A made-up page about keeping sourdough alive through a long winter";
const LONG_TAG = "a much longer made-up tag about hydrationpercentagesexplained and more";
const TAGS = ["bread", "winter", "sourdough", LONG_TAG, "rye"];
const TINT = { light: "rgb(228, 238, 233)", dark: "rgb(36, 53, 47)" } as const;
/** Each phone width and text size the buttons are measured at. */
const PHONES = [320, 340, 360, 393, 412, 430].flatMap((width) => [100, 130, 200].map((percent) => ({ width, percent })));

let app: BuiltApp;
let chrome: Chrome;
let account: string | undefined;
let user: SessionUser;
/** One address; and a link that led to another one, whose host is longer than a phone's half. */
let link: string;
let led: string;
/** A link whose own address and the one it led to can't be opened from the app. */
let closed: string;

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the items sealed here open there.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  const id = (account = await createAccount(`item-page-${randomUUID()}@example.com`));
  await keyOf(id);
  const save = async (address: string, finalUrl: string | null) => {
    const item = await sealedItem({ user_id: id, kind: "link", source_url: address, final_url: finalUrl, skip_ai: false });
    const saved = await admin.from("items").insert(item);
    if (saved.error) throw new Error(`a link: ${saved.error.message}`);
    const described = await admin.from("item_content").insert(await sealedContent({ user_id: id, item_id: item.id, title: TITLE, summary: "A made-up summary.", tags: TAGS, extracted_text: "A made-up first paragraph." }));
    if (described.error) throw new Error(`its content: ${described.error.message}`);
    return item.id;
  };
  link = await save("https://example.com/made-up", null);
  led = await save("https://a.example/x", "https://www.a-longer-made-up-site.example/page");
  closed = await save("ftp://files.example/made-up", "ftp://files.example/elsewhere");
  await parkQueuedJobs({ id } as TestUser);
  const ready = await admin.from("items").update({ status: "ready" }).eq("user_id", id);
  if (ready.error) throw new Error(`their status: ${ready.error.message}`);
  user = await signIn({ id } as TestUser, { secure: true });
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
  if (account) await deleteAccount(account);
});

const screenIs = (tab: ChromeTab, width: number) => tab.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 });

/** An item's page on a phone with touch. */
async function page(id: string): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await screenIs(tab, 360);
  await tab.emulate({ touch: true, reducedMotion: true });
  await tab.setCookies(app.base, user.jar);
  await tab.open(`${app.base}/items/${id}`, { until: `document.querySelectorAll("main ul li bdi").length === ${TAGS.length}` });
  return tab;
}

const textAt = (tab: ChromeTab, percent: number) => tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => resolve(true)))))`);

type Pair = { column: number; gap: number; open: number[]; copy: number[]; needs: number; stacked: boolean };

/**
 * Each "Open" and the "Copy" after it: their boxes inside the column, and the
 * width the wider one needs for its widest words on one line, measured on
 * copies of the two buttons outside the pair.
 */
const PAIRS = `[...document.querySelectorAll('main a[target="_blank"]')].map((open) => {
  const pair = open.parentElement;
  const copy = open.nextElementSibling;
  const at = pair.getBoundingClientRect();
  const box = (element) => { const { left, top, width, height } = element.getBoundingClientRect(); return [left - at.left, top - at.top, width, height].map((value) => Math.round(value * 10) / 10); };
  const alone = (button, words) => {
    const twin = button.cloneNode(true);
    if (words) twin.textContent = words;
    twin.style.cssText = "position:absolute;visibility:hidden;width:max-content;min-width:0";
    document.querySelector("main").append(twin);
    const { width } = twin.getBoundingClientRect();
    twin.remove();
    return width;
  };
  const [openBox, copyBox] = [box(open), box(copy)];
  const words = ["Copied", "Couldn't copy", document.querySelectorAll('main a[target="_blank"]')[1] === open ? "Copy address" : "Copy link"];
  return { column: at.width, gap: parseFloat(getComputedStyle(pair).columnGap), open: openBox, copy: copyBox, needs: Math.max(alone(open), ...words.map((each) => alone(copy, each))), stacked: copyBox[1] > openBox[1] };
})`;

/** Presses the copy button at `index`, which the browser answers as `works` says, and waits for its words. */
async function copy(tab: ChromeTab, index: number, works: boolean) {
  await tab.run(`(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => ${works ? "Promise.resolve()" : `Promise.reject(new Error("refused"))`} } });
    document.querySelectorAll('main a[target="_blank"]')[${index}].nextElementSibling.click();
    return true;
  })()`);
  await tab.waitFor(`document.querySelectorAll('main a[target="_blank"]')[${index}].nextElementSibling.textContent === ${JSON.stringify(works ? "Copied" : "Couldn't copy")}`, "the copy button's answer");
}

/** The pairs are halves or a stack, by what fits, at each phone width and text size, and the same whatever the copy button says. */
async function pairsHold(tab: ChromeTab, index: number) {
  const measured = async () => {
    const all: { at: string; pair: Pair }[] = [];
    for (const { width, percent } of PHONES) {
      await screenIs(tab, width);
      await textAt(tab, percent);
      all.push({ at: `${width}px, ${percent}%`, pair: ((await tab.run(PAIRS)) as Pair[])[index] });
      expect({ at: `${width}px, ${percent}%`, sideways: await tab.run("document.documentElement.scrollWidth") }).toEqual({ at: `${width}px, ${percent}%`, sideways: width });
    }
    return all;
  };
  const before = await measured();
  for (const { at, pair } of before) {
    const half = (pair.column - pair.gap) / 2;
    expect({ at, stacked: pair.stacked }).toEqual({ at, stacked: pair.needs > half });
    for (const [left, , width, height] of [pair.open, pair.copy]) {
      expect(height, at).toBeGreaterThanOrEqual(52);
      expect(Math.abs(width - (pair.stacked ? pair.column : half)), at).toBeLessThanOrEqual(0.2);
      if (pair.stacked) expect(left, at).toBe(0);
    }
    const between = pair.stacked ? pair.copy[1] - pair.open[1] - pair.open[3] : pair.copy[0] - pair.open[2];
    expect(Math.abs(between - pair.gap), at).toBeLessThanOrEqual(0.2);
    if (!pair.stacked) expect(pair.copy[3], at).toBe(pair.open[3]);
  }
  // The words last 2 seconds, so they are held for the measuring.
  await tab.run(`(window.setTimeout = ((real) => (then, ms, ...rest) => (ms === 2000 ? 0 : real(then, ms, ...rest)))(window.setTimeout.bind(window)), true)`);
  for (const works of [true, false]) {
    await copy(tab, index, works);
    expect(await measured(), works ? "Copied" : "Couldn't copy").toEqual(before);
  }
  return before;
}

/** WCAG's contrast between two `rgb()` colours. */
function contrast(a: string, b: string): number {
  const light = (colour: string) => {
    const [r, g, bl] = colour.match(/[\d.]+/g)!.map((value) => Number(value) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

const CHIPS = `[...document.querySelectorAll("main ul li")].filter((one) => one.querySelector("bdi")).map((chip) => {
  const style = getComputedStyle(chip);
  const box = chip.getBoundingClientRect();
  const words = document.createRange();
  words.selectNodeContents(chip.querySelector("bdi"));
  const lines = [...words.getClientRects()];
  return {
    tag: chip.textContent, left: box.left, top: box.top, right: box.right, bottom: box.bottom,
    fill: style.backgroundColor, colour: style.color, size: parseFloat(style.fontSize), weight: style.fontWeight, corner: parseFloat(style.borderTopLeftRadius), border: style.borderTopWidth, cursor: style.cursor,
    inside: lines.every((line) => line.left >= box.left + 11.5 && line.right <= box.right - 11.5 && line.top >= box.top && line.bottom <= box.bottom),
    lines: new Set(lines.map((line) => Math.round(line.top))).size,
  };
})`;
type Chip = { tag: string; left: number; top: number; right: number; bottom: number; fill: string; colour: string; size: number; weight: string; corner: number; border: string; cursor: string; inside: boolean; lines: number };

describe("the item page (USE-321)", () => {
  it("one address: Open link and Copy link are halves or a stack, and hold still while the copy button's words change", async () => {
    const pairs = await pairsHold(await page(link), 0);
    const at = (name: string) => pairs.find((one) => one.at === name)!.pair.stacked;
    expect({ "360px, 100%": at("360px, 100%"), "320px, 200%": at("320px, 200%") }).toEqual({ "360px, 100%": false, "320px, 200%": true });
  }, 60_000);

  it("a link that led elsewhere: each address's pair does the same by its own words", async () => {
    const tab = await page(led);
    const second = await pairsHold(tab, 1);
    // The second host is wider than a phone's half, the first is not.
    expect(second.every(({ pair }) => pair.stacked)).toBe(true);
    await screenIs(tab, 412);
    await textAt(tab, 100);
    expect(((await tab.run(PAIRS)) as Pair[]).map((pair) => pair.stacked)).toEqual([false, true]);
  }, 60_000);

  it("an address that can't be opened: its copy button stands alone, full width, whatever it says", async () => {
    const tab = await page(closed);
    const alone = `[...document.querySelectorAll("main p")].filter((line) => line.textContent === "This address can't be opened from here.").map((line) => {
      const button = line.nextElementSibling.querySelector("button");
      const [above, at, pair, column] = [line, button, button.parentElement, document.querySelector("main h1")].map((element) => element.getBoundingClientRect());
      const style = getComputedStyle(button);
      return { beside: button.parentElement.children.length - 1, below: Math.round((at.top - above.bottom) * 10) / 10, short: Math.round((pair.width - at.width) * 10) / 10, left: Math.round((at.left - column.left) * 10) / 10, height: at.height, border: style.borderTopWidth, fill: style.backgroundColor };
    })`;
    expect(await tab.run(`document.querySelectorAll('main a[target="_blank"]').length`)).toBe(0);
    await tab.run(`(window.setTimeout = ((real) => (then, ms, ...rest) => (ms === 2000 ? 0 : real(then, ms, ...rest)))(window.setTimeout.bind(window)), Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("refused")) } }), true)`);
    for (const said of ["Copy", "Couldn't copy"]) {
      if (said !== "Copy") {
        await tab.run(`([...document.querySelectorAll("main button")].filter((button) => button.textContent.startsWith("Copy")).forEach((button) => button.click()), true)`);
        await tab.waitFor(`[...document.querySelectorAll("main button")].filter((button) => button.textContent === "Couldn't copy").length === 2`, "both copy buttons' answers");
      }
      for (const [width, percent] of [[360, 100], [320, 200], [1024, 100]]) {
        await screenIs(tab, width);
        await textAt(tab, percent);
        const label = `${said}, ${width}px, ${percent}%`;
        const both = (await tab.run(alone)) as { beside: number; below: number; short: number; left: number; height: number; border: string; fill: string }[];
        expect(both, label).toHaveLength(2);
        for (const { height, ...rest } of both) {
          // Lengths in rem grow with the text.
          expect({ label, ...rest }).toEqual({ label, beside: 0, below: (16 * percent) / 100, short: 0, left: 0, border: "1px", fill: "rgba(0, 0, 0, 0)" });
          expect(height, label).toBeGreaterThanOrEqual((52 * percent) / 100);
        }
      }
    }
  }, 60_000);

  it("the title is the largest text, and tags are chips whose words are whole, in both themes at both text sizes", async () => {
    const tab = await page(link);
    for (const theme of ["light", "dark"] as const) {
      await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
      for (const [width, percent] of [[360, 100], [320, 200]]) {
        await screenIs(tab, width);
        await textAt(tab, percent);
        const label = `${width}px, ${percent}%, ${theme}`;
        const scale = percent / 100;
        const [title, others, colours] = (await tab.run(`(() => {
          const h1 = document.querySelector("main h1");
          const rest = [...document.querySelectorAll("main *")].filter((one) => !h1.contains(one) && [...one.childNodes].some((node) => node.nodeType === 3 && node.data.trim()) && one.checkVisibility());
          return [parseFloat(getComputedStyle(h1).fontSize), Math.max(...rest.map((one) => parseFloat(getComputedStyle(one).fontSize))), [getComputedStyle(h1).color, getComputedStyle(document.body).color]];
        })()`)) as [number, number, string[]];
        expect({ label, title, larger: title > others, colour: colours[0] }).toEqual({ label, title: 24 * scale, larger: true, colour: colours[1] });

        const chips = (await tab.run(CHIPS)) as Chip[];
        expect(chips.map((chip) => chip.tag)).toEqual(TAGS);
        for (const chip of chips) {
          expect({ label, tag: chip.tag, fill: chip.fill, size: chip.size, weight: chip.weight, corner: chip.corner, border: chip.border, cursor: chip.cursor, inside: chip.inside }).toEqual({ label, tag: chip.tag, fill: TINT[theme], size: 14 * scale, weight: "400", corner: 16 * scale, border: "0px", cursor: "auto", inside: true });
          expect(chip.colour, label).toBe(colours[1]);
          expect(contrast(chip.colour, chip.fill), `${label}, ${chip.tag}`).toBeGreaterThanOrEqual(4.5);
          const height = chip.bottom - chip.top;
          if (chip.lines === 1) expect(Math.abs(height - 32 * scale), `${label}, ${chip.tag}`).toBeLessThanOrEqual(0.2);
          else expect(height, `${label}, ${chip.tag}`).toBeGreaterThan(32 * scale);
        }
        // 8px apart across a line and between lines.
        for (const [n, chip] of chips.slice(1).entries()) {
          const last = chips[n];
          const space = chip.top === last.top ? chip.left - last.right : chip.top - Math.max(...chips.filter((one) => one.top === last.top).map((one) => one.bottom));
          expect(Math.abs(space - 8 * scale), `${label}, before ${chip.tag}`).toBeLessThanOrEqual(0.2);
        }
        expect(new Set(chips.map((chip) => chip.top)).size, `${label}: lines of chips`).toBeGreaterThan(1);
        expect({ label, sideways: await tab.run("document.documentElement.scrollWidth") }).toEqual({ label, sideways: width });
      }
    }
  }, 60_000);

  it("a tag is words: Tab passes it, a tap changes nothing, and a screen reader is told each one once", async () => {
    const tab = await page(link);
    const reached: string[] = [];
    await tab.run("(document.activeElement?.blur(), true)");
    for (let n = 0; n < 20; n += 1) {
      await tab.pressTab();
      const now = (await tab.run(`(() => { const one = document.activeElement; return one === document.body ? "" : one.closest("li")?.textContent ? "tag " + one.closest("li").textContent : one.textContent.trim(); })()`)) as string;
      if (reached.length > 0 && now === reached[0]) break;
      reached.push(now);
    }
    expect(reached.some((name) => name.startsWith("Copy link"))).toBe(true);
    expect(reached.some((name) => name.startsWith("Delete item"))).toBe(true);
    expect(reached.filter((name) => name.startsWith("tag "))).toEqual([]);

    const state = `[location.href, document.querySelector("main").innerHTML, document.querySelector("dialog:modal") === null, getComputedStyle(document.querySelector("main ul li")).backgroundColor].join("|")`;
    await tab.run(`(document.activeElement?.blur(), document.querySelector("main ul li").scrollIntoView({ block: "center" }), true)`);
    const before = await tab.run(state);
    const point = (await tab.run(`(() => { const { left, top, width, height } = document.querySelector("main ul li").getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 }; })()`)) as { x: number; y: number };
    await tab.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    expect(await tab.run(state)).toBe(before);
    await tab.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await tab.run("new Promise((resolve) => setTimeout(() => resolve(true), 300))");
    expect(await tab.run(state)).toBe(before);

    const { nodes } = await tab.send<{ nodes: { nodeId: string; parentId?: string; ignored?: boolean; role?: { value?: string }; name?: { value?: string } }[] }>("Accessibility.getFullAXTree");
    const told = nodes.filter((node) => !node.ignored);
    const texts = told.filter((node) => node.role?.value === "StaticText").map((node) => (node.name?.value ?? "").trim());
    for (const tag of TAGS) expect({ tag, times: texts.filter((words) => words === tag).length }).toEqual({ tag, times: 1 });
    expect(told.filter((node) => node.role?.value === "list" && node.name?.value === "Tags")).toHaveLength(1);
    expect(told.filter((node) => node.role?.value === "listitem")).toHaveLength(TAGS.length);
    expect(told.filter((node) => /Couldn't copy|Copy address/.test(node.name?.value ?? ""))).toEqual([]);
  }, 60_000);
});
