import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Icons beside words (USE-390; docs/DESIGN.md, Components, "An icon beside
// words"), on the built app in Chrome, on a narrow phone and in a wide window,
// at 100% and 200% text: the middle of each icon is within 1px of the middle
// of the first line of its words, no icon starts above that line, and nothing
// scrolls sideways. Every icon at the start of a line is measured, however it
// is placed. Which icons the rule is for is checked in the code, by
// src/components/beside-line.test.ts. 200% text is the root at 200%. Needs
// `pnpm build`, the local stack, and Google Chrome or Chromium (README, "Checks").

const SCREENS = [
  { width: 320, percent: 100 },
  { width: 320, percent: 200 },
  { width: 1024, percent: 100 },
  { width: 1024, percent: 200 },
] as const;

let app: BuiltApp;
let chrome: Chrome;
let empty: SessionUser;
let owner: SessionUser;
/** The link that couldn't be read. */
let failed: string;

beforeAll(async () => {
  // With this run's made-up main key, so that the rows open.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, PRIVACY_URL: "https://example.com/privacy" });
  const nobody = await createUserWithData("beside-line-empty");
  empty = await signIn(nobody, { secure: true });
  const somebody = await createUserWithData("beside-line");
  owner = await signIn(somebody, { secure: true });
  const emptied = await admin.from("items").delete().eq("user_id", nobody.id);
  if (emptied.error) throw new Error(`empty the library: ${emptied.error.message}`);
  const rows = [
    { status: "failed", item: { id: (failed = randomUUID()), user_id: somebody.id, kind: "link", source_url: "https://www.garden.example/roses", skip_ai: false } },
    { status: "pending", item: { id: randomUUID(), user_id: somebody.id, kind: "link", source_url: "https://www.garden.example/tulips", skip_ai: false } },
    { status: "ready", item: { id: randomUUID(), user_id: somebody.id, kind: "note", user_note: "A made-up note", skip_ai: true } },
  ];
  for (const { item } of rows) {
    const { error } = await admin.from("items").insert(await sealedItem(item));
    if (error) throw new Error(`a row: ${error.message}`);
  }
  await parkQueuedJobs(nobody, somebody);
  for (const { item, status } of rows) {
    const { error } = await admin.from("items").update({ status }).eq("id", item.id).eq("user_id", somebody.id);
    if (error) throw new Error(`a status: ${error.message}`);
  }
  chrome = await launchChrome();
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  for (const account of [empty, owner]) if (account) await deleteUser(account);
});

type Icon = { words: string; below: number; above: boolean };

/**
 * Each icon on the page that stands at the start of a line, with its words:
 * `below`, how far its middle is below the middle of their first line, and
 * `above`, whether it stands above them, as in a narrow column.
 */
const ICONS = `(() => {
  const shown = (one) => one.checkVisibility({ visibilityProperty: true }) && !one.closest(".sr-only");
  const linesOf = (node) => { const range = document.createRange(); range.selectNodeContents(node); return [...range.getClientRects()].filter((line) => line.width > 0); };
  const words = [];
  const walk = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) if (walk.currentNode.data.trim() && shown(walk.currentNode.parentElement) && linesOf(walk.currentNode).length > 0) words.push(walk.currentNode);
  // In a control, a tile, a row's picture or the panel under it, or beside a single number, an icon isn't at the start of a line.
  const icons = [...document.querySelectorAll("main svg")].filter((icon) => shown(icon) && !icon.closest("a, button, label, dd, .bg-sunken, [role='search'], [data-row-delete]") && icon.parentElement.tagName !== "MAIN");
  return icons.map((icon) => {
    const next = words.find((one) => icon.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING);
    const [first] = linesOf(next), box = icon.getBoundingClientRect();
    return { words: next.data, below: (box.top + box.bottom - first.top - first.bottom) / 2, above: first.top >= box.bottom };
  });
})()`;

/** `path` in a window `width` wide, its text at `percent`, once `until` holds and the fonts have loaded. */
async function open(who: SessionUser | null, path: string, until: string, { width, percent }: (typeof SCREENS)[number]): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 });
  await tab.emulate({ touch: width < 768, reducedMotion: true });
  if (who) await tab.setCookies(app.base, who.jar);
  await tab.open(`${app.base}${path}`, { until });
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))))`);
  return tab;
}

/** Every icon on the page is level with the first line of its words; `first` are the words that must be among them, by how they start. */
async function level(tab: ChromeTab, first: readonly RegExp[], stacked = 0) {
  const icons = (await tab.run(ICONS)) as Icon[];
  for (const words of first) expect(icons.map((icon) => icon.words)).toContainEqual(expect.stringMatching(words));
  expect(icons.filter((icon) => !icon.above && Math.abs(icon.below) > 1)).toEqual([]);
  expect(icons.filter((icon) => icon.above)).toHaveLength(stacked);
  expect(await tab.run("document.documentElement.scrollWidth - document.documentElement.clientWidth")).toBe(0);
}

describe.each(SCREENS)("icons beside words, at $width px and $percent% text", (screen) => {
  // The ways to save put their icon above the words where the words would have less than 200px.
  const stacked = screen.width === 320 && screen.percent === 200 ? 3 : 0;

  it.each(["/", "/guide"])("are level with their first line in the guide, on %s", async (path) => {
    const tab = await open(empty, path, `document.querySelectorAll("main li h2, main li h3").length === 3`, screen);
    await level(tab, [/^What's sent to an AI provider/, /^Screenshots you already have/], stacked);
  });

  it("are level with their first line in the list", async () => {
    const tab = await open(owner, "/", `document.querySelectorAll("main li").length >= 4`, screen);
    await level(tab, [/^Page couldn't be read/, /^Reading this page/, /^Not analyzed/]);
  });

  it.each([
    ["/settings", `document.getElementById("setting-skip-ai") !== null`, [/^The files aren't encrypted/]],
    ["/delete-account", `document.querySelector("main ul") !== null`, [/of your items/, /^Your capture tokens/, /^Anything already sent to an AI provider/]],
    ["/import", `document.getElementById("import-skip-ai") !== null`, [/AI provider/]],
    ["/export", `document.body.innerText.includes("Start export")`, [/^Your items, with/, /^Your links as/, /^Every image/, /aren't encrypted/]],
  ])("are level with their first line on %s", async (path, until, first) => {
    await level(await open(owner, path, until, screen), first);
  });

  it("are level with their first line on an item that couldn't be read", async () => {
    const tab = await open(owner, `/items/${failed}`, `document.querySelector("main h1") !== null`, screen);
    await level(tab, [/^Page couldn't be read/]);
  });

  it("are level with their first line in the sign-in page's notice", async () => {
    const tab = await open(null, "/sign-in", `document.getElementById("email") !== null`, screen);
    // What the proxy leaves when it finds a session ended, for the page to read once.
    await tab.run(`(document.cookie = "__Host-tuckaway-session-ended=1; path=/; secure; samesite=lax", true)`);
    await tab.open(`${app.base}/sign-in`, { until: `document.body.innerText.includes("You were signed out on this device.")` });
    await tab.run(`(document.documentElement.style.fontSize = "${screen.percent}%", new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))`);
    await level(tab, [/^You were signed out on this device/]);
  });
});
