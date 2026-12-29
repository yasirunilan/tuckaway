import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { WEBP_SAMPLE } from "@/lib/worker/enrichers/image-samples";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createAccount, deleteAccount, keyOf, parkQueuedJobs, PNG, sealedContent, sealedItem, type TestUser } from "../db/helpers";
import { SEALED_LABEL, sealImage, sealSmallImage } from "../db/sealed-files";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Site tiles and 64px pictures (USE-323; docs/DESIGN.md, A3 "Item row", "Site
// tile" and "Thumbnail placeholder"), on the built app in Chrome, 320px wide,
// in light and dark, at 100% and 200% text:
// - every link's row on home, in search and on the share page's saved row has
//   a tile with its site's first letter or digit, or the globe, whatever the
//   item's status, and never the link icon;
// - tiles and pictures are 64px with 10px corners at every text size, 12px
//   from the text and 16px from the row's edges, and nothing in a row moves
//   when its picture arrives;
// - the letter is Newsreader at 24px, at least 4.5 to 1 against its tile;
// - a screen reader is never told the tile, and is told the site once;
// - no title is cut off sideways, no page scrolls sideways, and nothing is
//   asked of another server.
// 200% text is the root at 200%. Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const WIDTH = 320;
const TILE = { light: "rgb(237, 230, 218)", dark: "rgb(46, 41, 36)" } as const;

/** Each link saved for the test: its address, the site its row shows, what its tile holds, and its status. */
const LINKS = [
  { address: "https://www.garden.example/roses", site: "garden.example", holds: "G", status: "ready", title: "A made-up page about keeping roses through a long winter, and hydrationpercentagesexplained" },
  { address: "https://news.example/today", site: "news.example", holds: "N", status: "pending" },
  { address: "https://3d-prints.example/", site: "3d-prints.example", holds: "3", status: "failed" },
  { address: "https://192.0.2.7/notes", site: "192.0.2.7", holds: "1", status: "ready", skip: true },
  { address: "https://b\u00fccher.example/", site: "xn--bcher-kva.example", holds: "globe", status: "ready" },
  { address: "https://[2001:db8::1]/", site: "[2001:db8::1]", holds: "globe", status: "ready" },
] as const;

let app: BuiltApp;
let chrome: Chrome;
let account: string | undefined;
let user: SessionUser;
let picture: string;

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the items sealed here open there.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  const id = (account = await createAccount(`site-tiles-${randomUUID()}@example.com`));
  await keyOf(id);
  // "Don't analyze" by default, so the share page's save queues no job.
  await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${id}, true)`;
  const saved: { id: string; status: string }[] = [];
  for (const link of LINKS) {
    const item = await sealedItem({ user_id: id, kind: "link", source_url: link.address, skip_ai: "skip" in link });
    const { error } = await admin.from("items").insert(item);
    if (error) throw new Error(`a link: ${error.message}`);
    if ("title" in link) {
      const content = await admin.from("item_content").insert(await sealedContent({ user_id: id, item_id: item.id, title: link.title }));
      if (content.error) throw new Error(`its title: ${content.error.message}`);
    }
    saved.push({ id: item.id, status: link.status });
  }
  // A picture with its small copy, stored sealed as a save leaves them.
  picture = randomUUID();
  const [original, small] = [`${id}/${picture}.png`, `${id}/${picture}.small.webp`];
  for (const [name, bytes] of [[original, await sealImage(id, picture, PNG)], [small, await sealSmallImage(id, picture, WEBP_SAMPLE)]] as const) {
    const { error } = await admin.storage.from("items").upload(name, bytes, { contentType: SEALED_LABEL });
    if (error) throw new Error(`a stored file: ${error.message}`);
  }
  const image = await admin.from("items").insert({ id: picture, user_id: id, kind: "image", status: "ready", file_path: original, small_file_path: small, skip_ai: true });
  if (image.error) throw new Error(`the picture: ${image.error.message}`);
  await parkQueuedJobs({ id } as TestUser);
  for (const item of saved) {
    const { error } = await admin.from("items").update({ status: item.status }).eq("id", item.id);
    if (error) throw new Error(`a status: ${error.message}`);
  }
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
  await sql.end();
});

const ROWS = `[...document.querySelectorAll('main li')].filter((row) => row.querySelector('a[href^="/items/"]'))`;

/** A 320px phone, signed in; `before` is run in each page before its own scripts. */
async function phone(before?: string): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.bringToFront();
  await tab.actAsAndroidApp();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: 1600, deviceScaleFactor: 1, mobile: true });
  await tab.emulate({ touch: true, reducedMotion: true });
  if (before) await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: before });
  await tab.setCookies(app.base, user.jar);
  return tab;
}

const home = (tab: ChromeTab) => tab.open(`${app.base}/`, { until: `${ROWS}.length === ${LINKS.length + 1}` });

type Tile = {
  site: string;
  holds: string;
  width: number;
  height: number;
  corner: string;
  fill: string;
  hidden: boolean;
  /** Of the letter; null for the globe. */
  letter: { size: string; weight: string; serif: boolean; colour: string; centred: boolean } | null;
  /** From the tile to the text on its left, and to the row's right edge. */
  gap: number;
  edge: number;
  /** The smallest space above and below the tile in its row. */
  room: number;
  /** Whether the whole title is inside its box sideways. */
  titleFits: boolean;
  /** How often the metadata names the site. */
  named: number;
};

/** Every link row's tile, as drawn. */
const TILES = `${ROWS}.filter((row) => !row.querySelector("img") && !row.textContent.startsWith("Image")).map((row) => {
  const tile = row.querySelector(":scope > .bg-tile");
  if (!tile) return { site: row.textContent, holds: "no tile" };
  const box = tile.getBoundingClientRect();
  const own = row.getBoundingClientRect();
  const style = getComputedStyle(tile);
  const letter = tile.querySelector("span");
  const drawn = letter && getComputedStyle(letter);
  const at = letter?.getBoundingClientRect();
  const sites = [...row.querySelectorAll("bdi.truncate")];
  const title = row.querySelector("p");
  return {
    site: sites[0]?.textContent,
    holds: letter ? tile.textContent : tile.querySelector('path[d="M2.75 10h14.5"]') ? "globe" : "something else",
    width: box.width, height: box.height, corner: style.borderTopLeftRadius, fill: style.backgroundColor, hidden: tile.getAttribute("aria-hidden") === "true",
    letter: letter && { size: drawn.fontSize, weight: drawn.fontWeight, serif: /newsreader/i.test(drawn.fontFamily), colour: drawn.color, centred: Math.abs(at.left + at.width / 2 - box.left - box.width / 2) <= 0.5 && Math.abs(at.top + at.height / 2 - box.top - box.height / 2) <= 0.5 },
    gap: Math.round(box.left - tile.previousElementSibling.getBoundingClientRect().right),
    edge: Math.round(own.right - box.right),
    room: Math.round(Math.min(box.top - own.top, own.bottom - box.bottom)),
    titleFits: title.scrollWidth <= title.clientWidth + 1 && title.getBoundingClientRect().right <= box.left,
    named: sites.length,
  };
})`;

/** WCAG's contrast between two `rgb()` colours. */
function contrast(a: string, b: string): number {
  const light = (colour: string) => {
    const [r, g, bl] = colour.match(/[\d.]+/g)!.map((value) => Number(value) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** The links' tiles are as designed, in both themes at both text sizes: `expected` gives each site's character, or "globe". */
async function tilesAre(tab: ChromeTab, expected: readonly { site: string; holds: string }[]) {
  for (const theme of ["light", "dark"] as const) {
    await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
    for (const percent of [100, 200]) {
      await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => resolve(true)))))`);
      const label = `${theme}, ${percent}%`;
      const tiles = (await tab.run(TILES)) as Tile[];
      const bySite = (a: { site: string }, b: { site: string }) => (a.site < b.site ? -1 : 1);
      expect({ label, tiles: tiles.map(({ site, holds }) => ({ site, holds })).sort(bySite) }).toEqual({ label, tiles: expected.map(({ site, holds }) => ({ site, holds })).sort(bySite) });
      for (const { site, holds, letter, room, ...rest } of tiles) {
        // The row's 16px padding grows with the text; the tile and its corners don't.
        expect({ label, site, ...rest }).toEqual({ label, site, width: 64, height: 64, corner: "10px", fill: TILE[theme], hidden: true, gap: 12 * (percent / 100), edge: 16 * (percent / 100), titleFits: true, named: 1 });
        expect(room, `${label}, ${site}`).toBeGreaterThanOrEqual(16 * (percent / 100));
        if (holds === "globe") continue;
        expect({ label, site, ...letter, colour: null }).toEqual({ label, site, size: "24px", weight: "500", serif: true, centred: true, colour: null });
        expect(contrast(letter!.colour, TILE[theme]), `${label}, ${site}`).toBeGreaterThanOrEqual(4.5);
      }
      expect({ label, sideways: await tab.run("document.documentElement.scrollWidth") }).toEqual({ label, sideways: WIDTH });
    }
  }
}

/** Every request the tab's pages sent went to the app itself. */
function askedOnlyTheApp(tab: ChromeTab) {
  const elsewhere = tab.requests().map(({ url }) => url).filter((url) => !/^(data|blob):/.test(url) && new URL(url).origin !== new URL(app.base).origin);
  expect(elsewhere).toEqual([]);
}

/** What a screen reader is told of the page: the text of each node that Chrome doesn't leave out. */
async function told(tab: ChromeTab): Promise<string[]> {
  const { nodes } = await tab.send<{ nodes: { ignored?: boolean; role?: { value?: string }; name?: { value?: string } }[] }>("Accessibility.getFullAXTree");
  return nodes.filter((node) => !node.ignored && node.role?.value === "StaticText").map((node) => (node.name?.value ?? "").trim());
}

describe("site tiles and 64px pictures (USE-323)", () => {
  it("on home: each link has its site's letter, its digit or the globe, in every status", async () => {
    const tab = await phone();
    await home(tab);
    await tilesAre(tab, LINKS);
    askedOnlyTheApp(tab);
    const heard = await told(tab);
    for (const { site, holds } of LINKS) {
      expect({ site, times: heard.filter((words) => words === site).length }).toEqual({ site, times: 1 });
      expect(heard, site).not.toContain(holds);
    }
  }, 60_000);

  it("in search: the same tiles", async () => {
    const tab = await phone();
    await home(tab);
    // A built test has no AI to match by meaning, so search's answer is home's first page, as in section-labels.test.ts.
    await tab.run(`(() => {
      const real = window.fetch.bind(window);
      window.fetch = (input, init) => String(input) !== "/api/search" ? real(input, init) : real("/api/items", { headers: init?.headers })
        .then((response) => response.json())
        .then((page) => Response.json({ owner: page.owner, more: false, items: page.items.map((item) => ({ ...item, titleFrom: "title", match: { in: ["note"], meaning: false } })) }));
      document.querySelector('[role="search"] input').focus();
      return true;
    })()`);
    await tab.send("Input.insertText", { text: "made-up" });
    await tab.waitFor(`[...document.querySelectorAll("main h2")].some((h) => /^\\d+ matches$/.test(h.textContent.trim())) && ${ROWS}.length === ${LINKS.length + 1}`, "the search's answer");
    await tilesAre(tab, LINKS);
    askedOnlyTheApp(tab);
  }, 60_000);

  it("a picture is 64px, and nothing in its row moves when it arrives", async () => {
    // From the row's first frame on: where the row, its words and its picture's box are, and whether the picture is there.
    const tab = await phone(`(() => {
      window.frames323 = [];
      const look = () => {
        const image = document.querySelector('main li img');
        const row = image?.closest("li");
        if (row) {
          const box = (element) => { const { left, top, width, height } = element.getBoundingClientRect(); return [left, top - row.parentElement.getBoundingClientRect().top, width, height].map(Math.round).join(" "); };
          window.frames323.push({ there: image.complete && image.naturalWidth > 0, at: [row, row.querySelector("p"), image.parentElement].map(box).join(" / "), box: box(image.parentElement).split(" ").slice(2).join(" by "), corner: getComputedStyle(image.parentElement).borderTopLeftRadius });
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    })()`);
    // Slow enough for frames without the picture to be drawn.
    await tab.send("Network.emulateNetworkConditions", { offline: false, latency: 300, downloadThroughput: -1, uploadThroughput: -1 });
    await home(tab);
    await tab.waitFor("window.frames323.some((frame) => frame.there)", "the picture to arrive");
    const frames = (await tab.run("window.frames323")) as { there: boolean; at: string; box: string; corner: string }[];
    expect(frames.some((frame) => !frame.there)).toBe(true);
    expect([...new Set(frames.map((frame) => frame.at))]).toHaveLength(1);
    expect([...new Set(frames.map((frame) => `${frame.box}, ${frame.corner}`))]).toEqual(["64 by 64, 10px"]);
    // At 200% text the box keeps its size.
    expect(await tab.run(`(() => { document.documentElement.style.fontSize = "200%"; const { width, height } = document.querySelector("main li img").parentElement.getBoundingClientRect(); return [width, height]; })()`)).toEqual([64, 64]);
  }, 60_000);

  it("on the share page: the saved row has its tile", async () => {
    const tab = await phone();
    await home(tab);
    await tab.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => Boolean(found?.active))`, "The share worker was not registered and active");
    // Chrome's share sheet posts to the share target from the app's own window; a form on the app's page does the same.
    await tab.run(`(() => {
      const form = document.createElement("form");
      form.method = "post";
      form.enctype = "multipart/form-data";
      form.action = "/share-target";
      const field = document.createElement("input");
      field.type = "hidden";
      field.name = "text";
      field.value = "https://www.shared.example/a-made-up-page";
      form.append(field);
      document.body.append(form);
      form.submit();
    })()`);
    await tab.waitFor(`location.pathname === "/share" && document.querySelector("h1")?.textContent === "Saved to Tuckaway" && ${ROWS}.length === 1`, "The share was not saved");
    await tilesAre(tab, [{ site: "shared.example", holds: "S" }]);
    askedOnlyTheApp(tab);
  }, 60_000);
});
