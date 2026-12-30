import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { fileKey, metaKey, SHARE_CACHE } from "@/lib/share/inbox";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";

// A share that arrives while a page of the app loads, or while another share
// arrives, is never lost (USE-400). Each page tidies the shares that wait on
// the device as it loads, and so does the worker at each share.
// src/lib/share/arriving.test.ts goes through every order of their steps with
// an in-memory cache; here Chrome runs the built app, its worker and its own
// Cache Storage, and the moments fall as they do.
//
// Signed out, a share ends at the sign-in page, on the way to the share. That
// page leaves the shares on the device and tidies them like any other. So
// each share is looked for as soon as its page is there, before three newer
// ones push it out.
//
// Those moments are a few milliseconds long on a computer. So that enough
// shares meet one, a page in the second tab opens the store up to 40 ms later,
// as on a busy phone, and of two shares at the same moment the first is a
// picture large enough to take a while to read, and the other comes a little
// later each time. Before the fix, both tests lose shares.
//
// Needs `pnpm build` and Google Chrome or Chromium (README, "Checks").

const ON_THE_WAY = `/sign-in?next=${encodeURIComponent("/share")}`;
const PAGE = `document.querySelector("h1") !== null`;
/**
 * Runs in every page of the second tab before the page's own code. It makes
 * opening the store slower, and counts the page's own listings of what the
 * device holds, which its cleaning starts with. The heading alone comes with
 * the server's HTML, before the page has cleaned.
 */
const SLOW_AND_COUNTED = `{
  const open = CacheStorage.prototype.open;
  CacheStorage.prototype.open = async function (...args) {
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 40));
    return open.apply(this, args);
  };
  const keys = Cache.prototype.keys;
  window.cleanings = 0;
  Cache.prototype.keys = function (...args) {
    const listed = keys.apply(this, args);
    listed.then(() => (window.cleanings += 1));
    return listed;
  };
}`;
const CLEANED = "window.cleanings > 0";
const SHARES = 200;
const AT_ONCE = 30;
/**
 * As large as a phone's screenshot, and as a large photo. All pictures of a
 * run stay well under 1 GB together: past that, Chrome 151 hands no more files
 * to the worker, which then notes each as "unreadable".
 */
const SCREENSHOT_BYTES = 1_500_000;
const LARGE_BYTES = 12_000_000;

const app = inject("builtApp");
let chrome: Chrome;
let sharing: ChromeTab;
let beside: ChromeTab;

/** What is shared: a link, or a picture of so many bytes. `number` tells one from another. */
type Share = { number: number; bytes: number | null };

const link = (number: number): Share => ({ number, bytes: null });
const picture = (number: number, bytes: number): Share => ({ number, bytes: bytes + number });
const addressOf = ({ number }: Share) => `https://example.com/made-up/${number}`;

/** Posts a share to the share target from the page in `tab`, as Chrome's share sheet does. */
async function post(tab: ChromeTab, shared: Share): Promise<void> {
  await tab.run(`(() => {
    window.shared = true;
    const form = Object.assign(document.createElement("form"), { method: "POST", action: "/share-target", enctype: "multipart/form-data" });
    const field = (name, type) => form.appendChild(Object.assign(document.createElement("input"), { name, type }));
    if (${shared.bytes === null}) field("text", "text").value = ${JSON.stringify(addressOf(shared))};
    else {
      const chosen = new DataTransfer();
      chosen.items.add(new File([new Uint8Array(${shared.bytes})], "shot.png", { type: "image/png" }));
      field("file", "file").files = chosen.files;
    }
    document.body.append(form);
    form.submit();
  })()`);
}

/** Waits until the page of the share posted from `tab` is there. Returns the share's id. */
async function arrived(tab: ChromeTab): Promise<string> {
  await tab.waitFor(`!window.shared && location.pathname === "/sign-in" && ${PAGE}`, "The share did not end at the sign-in page");
  return (await tab.run(`new URLSearchParams(new URLSearchParams(location.search).get("next").split("?")[1]).get("id")`)) as string;
}

/** What the device holds of a share. */
async function held(tab: ChromeTab, id: string, shared: Share): Promise<string> {
  return (await tab.run(`(async () => {
    const cache = await caches.open("${SHARE_CACHE}");
    const description = await (await cache.match(${JSON.stringify(metaKey(id))}))?.json();
    const file = await (await cache.match(${JSON.stringify(fileKey(id))}))?.blob();
    if (!description) return "nothing";
    if (description.problem) return "refused: " + description.problem;
    if (${shared.bytes === null}) return description.text === ${JSON.stringify(addressOf(shared))} ? "whole" : "another link";
    if (!file) return "no picture";
    return file.size === ${shared.bytes} ? "whole" : "a picture of " + file.size + " bytes";
  })()`)) as string;
}

const count = (all: string[]) => Object.fromEntries([...new Set(all)].sort().map((one) => [one, all.filter((other) => other === one).length]));

beforeAll(async () => {
  chrome = await launchChrome();
  sharing = await chrome.newTab();
  beside = await sharing.besideIt();
  await sharing.load(`${app}${ON_THE_WAY}`, PAGE);
  await sharing.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => Boolean(found?.active))`, "The share worker was not registered and active");
  await beside.send("Page.addScriptToEvaluateOnNewDocument", { source: SLOW_AND_COUNTED });
  await beside.load(`${app}${ON_THE_WAY}`, CLEANED);
}, 60_000);

afterAll(async () => {
  await chrome?.close();
});

describe("a share that arrives while the device is tidied", () => {
  it("is there, whole, for each of 200 made while pages of the app load in a second tab", async () => {
    let sharingIsOver = false;
    let cleanings = 0;
    const loading = (async () => {
      for (; !sharingIsOver; cleanings += 1) await beside.load(`${app}${ON_THE_WAY}`, CLEANED);
    })();
    const found: string[] = [];
    try {
      for (let number = 0; number < SHARES; number += 1) {
        const shared = number % 2 === 0 ? link(number) : picture(number, SCREENSHOT_BYTES);
        await post(sharing, shared);
        found.push(await held(sharing, await arrived(sharing), shared));
      }
    } finally {
      sharingIsOver = true;
      await loading;
    }
    console.info(`[arriving share] ${chrome.version}: ${JSON.stringify(count(found))} of ${SHARES} shares, ${cleanings} cleanings by pages beside them`);
    expect(count(found)).toEqual({ whole: SHARES });
    expect(cleanings).toBeGreaterThan(SHARES / 2);
  }, 180_000);

  it("is there, whole, when it comes in while a large picture is still being read, and so is the picture", async () => {
    const found: string[] = [];
    for (let number = 0; number < AT_ONCE; number += 1) {
      const large = picture(number, LARGE_BYTES);
      const other = number % 2 === 0 ? link(number) : picture(number, SCREENSHOT_BYTES);
      await post(sharing, large);
      await new Promise((resolve) => setTimeout(resolve, number));
      await post(beside, other);
      // Looked for once both are there: the one that ends last may have tidied the other away.
      const ids = [await arrived(sharing), await arrived(beside)];
      found.push(await held(sharing, ids[0], large), await held(sharing, ids[1], other));
    }
    console.info(`[arriving share] ${JSON.stringify(count(found))} of ${2 * AT_ONCE} shares, two at a time`);
    expect(count(found)).toEqual({ whole: 2 * AT_ONCE });
  }, 90_000);
});
