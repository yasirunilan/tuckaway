import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { fileKey, MAX_AGE_MS, metaKey, SHARE_CACHE } from "@/lib/share/inbox";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";

// Opening any page of the app brings a new share worker to a browser that has
// an old one, with no share made first (USE-388). An installed copy opens at
// home, outside the worker's /share, where Chrome doesn't look for a new
// worker by itself.
//
// The built app runs in headless Chrome (./chrome.ts), signed out, behind a
// pass-through on this computer that counts the requests for /sw.js and at
// first answers them with an older worker. That one takes over at once, as
// ours do, and leaves a mark: a cache of its own, which today's worker
// removes when it takes over. So the mark is gone only where the new worker
// has started. Signed out, every page is the sign-in page. On the way to a
// share it leaves the shares on the device, and otherwise it empties those
// that wait for "Save or Discard".
//
// Needs `pnpm build` and Google Chrome or Chromium (README, "Checks").

const OLD_MARK = "tuckaway-share-v0";
const OLD_WORKER = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.caches.open("${OLD_MARK}")));`;
const MARKED = `caches.has("${OLD_MARK}")`;
const PAGE = `document.querySelector("h1") !== null`;
const SIGN_IN = "/sign-in";
const ON_THE_WAY = `/sign-in?next=${encodeURIComponent("/share?id=0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a")}`;

const HELD = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
const KEPT = "2d7f1a0c-4b6e-4e7f-8c8d-9b0c1d2e3f40";
/** A share that is over. One that has its record waits no more, so this is another than the one that is kept. */
const OVER = "3e8a2b1d-5c7f-4f80-9d9e-0c1d2e3f4a5b";
const AT_HOME = "/share/home/5a6c4d3f-7e91-4ba2-8fb0-2e3f4a5b6c7d/item";

let front: Server;
let base: string;
let older = true;
/** Requests for the worker's file that reached the server. */
let asked = 0;
let chrome: Chrome;
let tab: ChromeTab;

function passThrough(to: URL) {
  return (incoming: IncomingMessage, outgoing: ServerResponse) => {
    if (incoming.url === "/sw.js") {
      asked += 1;
      if (older) return void outgoing.writeHead(200, { "content-type": "application/javascript; charset=UTF-8", "cache-control": "public, max-age=0" }).end(OLD_WORKER);
    }
    const onward = request({ host: to.hostname, port: to.port, method: incoming.method, path: incoming.url, headers: incoming.headers }, (reply) => {
      outgoing.writeHead(reply.statusCode ?? 502, reply.rawHeaders);
      reply.pipe(outgoing);
    });
    onward.on("error", () => outgoing.destroy());
    incoming.pipe(onward);
  };
}

/** Opens a page of the app, and returns how often it asked for the worker's file, a while after it was ready. */
async function open(address: string): Promise<number> {
  const before = asked;
  await tab.load(`${base}${address}`, PAGE);
  // Longer than Chrome waits before a check of its own.
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  return asked - before;
}

beforeAll(async () => {
  front = createServer(passThrough(new URL(inject("builtApp"))));
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
  chrome = await launchChrome();
  tab = await chrome.newTab();
}, 60_000);

afterAll(async () => {
  await chrome?.close();
  await new Promise((resolve) => (front ? front.close(resolve) : resolve(undefined)));
});

describe("a new share worker (USE-388)", () => {
  it("comes with the next page of the app that is opened, for one request a page, and leaves what is on the device", async () => {
    // A first visit fetches the worker once, and doesn't ask again.
    expect(await open(SIGN_IN)).toBe(1);
    await tab.waitFor(MARKED, "The older worker did not take over");

    // While there is nothing newer, a page asks once and the older worker stays.
    expect(await open(SIGN_IN)).toBe(1);
    expect(await tab.run(MARKED)).toBe(true);

    // A share waiting for "Save or Discard", a made-up one kept to be saved later with what goes with it, and a made-up item from home that waits for another hour.
    const now = Date.now();
    const old = now - 10 * MAX_AGE_MS;
    const entries = [
      [metaKey(HELD), { id: HELD, receivedAt: now, title: "", text: "A made-up note", url: "", problem: null, fileType: null, fileSize: null, fileCount: 0 }],
      [metaKey(KEPT), { id: KEPT, receivedAt: old, waitingSince: old }],
      [fileKey(KEPT), "a made-up picture"],
      [`/share/record/${OVER}`, { made: "up" }],
      ["/share/state/account", { made: "up" }],
      [AT_HOME, { made: "up" }],
    ] as const;
    await tab.run(`caches.open("${SHARE_CACHE}").then((cache) => Promise.all(${JSON.stringify(entries)}.map(([key, value]) => cache.put(key, Response.json(value, { headers: { "x-tuckaway-until": "${now + 3_600_000}" } })))))`);

    // The new worker is there after one page load, for one request. No page under /share was opened.
    older = false;
    expect(await open(ON_THE_WAY)).toBe(1);
    await tab.waitFor(`${MARKED}.then((marked) => !marked)`, "The new worker did not take over");
    const keys = `caches.open("${SHARE_CACHE}").then((cache) => cache.keys()).then((keys) => keys.map((key) => new URL(key.url).pathname).sort())`;
    expect(await tab.run(keys)).toEqual(entries.map(([key]) => key).sort());

    // The sign-in page empties the share that waits for "Save or Discard", and leaves the rest.
    expect(await open(SIGN_IN)).toBe(1);
    expect(await tab.run(keys)).toEqual(entries.map(([key]) => key).filter((key) => key !== metaKey(HELD)).sort());
  });
});
