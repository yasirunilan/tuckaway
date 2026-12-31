import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";

import { metaKey, SHARE_CACHE } from "@/lib/share/store";

import { clientWithJar, type SessionUser, signIn } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "../db/helpers";
import { totp } from "../db/totp";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// What the sign-in pages say of the shares this phone keeps to be saved later
// (USE-403; docs/DESIGN.md, "Shares kept on the phone, at sign-in"), on the
// built app in Chrome: nothing below a sentence moves when it goes, a screen
// reader doesn't find it then, how many shares a sign-out removed comes in one
// frame with the notice above the heading, and the pages ask the server for
// the same whatever this phone keeps. Which words show when is checked in
// src/app/sign-in/share-line.page.test.ts.
//
// The tests put made-up shares in the share worker's cache, as
// src/lib/share/store.ts describes them, from a tab that rests on one of the
// app's icons, which runs none of its code. The phone remembers no account, so
// the worker sends none of them. Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const RESTING = "/icons/icon-192.png";
// In everything made up that is kept, so a page that showed any of it would hold it.
const WORDS = "MADE-UP-KEPT-403";
/** A sign-out's note, as the worker leaves one. */
const NOTE = "/share/state/signed-out/6a0c4d3f-7e91-4ba2-9fb0-2e3f4a5b6c7d";
const LONG = 60_000;

const SIZES = [
  { width: 360, percent: 100 },
  { width: 320, percent: 200 },
] as const;
type Size = (typeof SIZES)[number];

const ASKS_FIRST = "Nothing is saved until you choose Save.";
const PAGES = {
  "/sign-in": { first: "Sign in to see what was shared.", keeps: true },
  "/sign-in/app-code": { first: "Sign in to see what was shared.", keeps: true },
  // The whole line goes: a new account's first page removes the share.
  "/sign-in/create": { first: "Create an account to see what was shared.", keeps: false },
} as const;
type Page = keyof typeof PAGES;
const EVERY_PAGE = Object.keys(PAGES) as Page[];

let app: BuiltApp;
let chrome: Chrome;
let owner: TestUser;
/** Signed in with the email code, and not yet with the authenticator app's: the only session that sees that step. */
let halfway: SessionUser;
const open: ChromeTab[] = [];

beforeAll(async () => {
  app = await startBuiltApp({ SIGN_UPS: "open", TERMS_URL: "https://example.com/terms", PRIVACY_URL: "https://example.com/privacy", TERMS_VERSION: "2026-12-01", SUPABASE_SECRET_KEY: local.serviceRoleKey, BOT_CHECK: "off", VERCEL_ENV: "" });
  owner = await createUserWithData("sign-in-shares");
  await parkQueuedJobs(owner);
  const complete = await signIn(owner, { secure: true });
  const service = clientWithJar(complete.jar, complete.cookieOptions);
  const enrolled = await service.auth.mfa.enroll({ factorType: "totp" });
  if (enrolled.error) throw new Error(`enrol: ${enrolled.error.message}`);
  const verified = await service.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
  if (verified.error) throw new Error(`verify: ${verified.error.message}`);
  halfway = await signIn(owner, { secure: true });
  chrome = await launchChrome();
}, 90_000);

afterEach(async () => {
  for (const tab of open.splice(0)) await tab.send("Page.close").catch(() => {});
});

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  if (owner) await deleteUser(owner);
});

/** A share as the worker describes it: kept to be saved later, or held for the share page. */
const described = (id: string, kept: boolean) => ({
  id,
  receivedAt: Date.now(),
  title: WORDS,
  text: `${WORDS} text`,
  url: "",
  problem: null,
  fileType: null,
  fileSize: null,
  fileCount: 0,
  ...(kept ? { account: owner.id, kind: "note", waitingSince: Date.now() } : {}),
});

/**
 * A new phone that has `entries`, and a tab for the app beside the one that
 * put them there, for `page`. It is signed out, but for the app-code step:
 * that one shows only to a session that has given the email code, which the
 * app sends there from the other two pages.
 */
async function newPhone(entries: Record<string, object>, page: Page): Promise<ChromeTab> {
  const rest = await chrome.newTab();
  open.push(rest);
  await rest.load(`${app.base}${RESTING}`, `document.readyState === "complete"`);
  if (page === "/sign-in/app-code") await rest.setCookies(app.base, halfway.jar);
  await rest.run(`(async () => {
    const cache = await caches.open(${JSON.stringify(SHARE_CACHE)});
    for (const [key, body] of ${JSON.stringify(Object.entries(entries))}) await cache.put(key, Response.json(body));
  })()`);
  const tab = await rest.besideIt();
  open.push(tab);
  await tab.bringToFront();
  await tab.emulate({ touch: true, reducedMotion: true });
  return tab;
}

/** From the next load on, the page can't look at what this phone keeps until `window.letGo()`. */
const holdStore = (tab: ChromeTab) =>
  tab.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const has = CacheStorage.prototype.has;
      const held = new Promise((done) => { window.letGo = done; });
      CacheStorage.prototype.has = async function (name) { await held; return has.call(this, name); };
    })()`,
  });

const TWO_FRAMES = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";

/** Opens `path` at a size, with its text at `percent` and its fonts loaded. The app must show that page, and not lead to another. */
async function openAt(tab: ChromeTab, path: string, { width, percent }: Size) {
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: true });
  await tab.open(`${app.base}${path}`, { until: `document.querySelector("main h1") !== null && document.querySelector("main input") !== null` });
  expect(await tab.run("location.pathname + location.search")).toBe(path);
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => ${TWO_FRAMES}))`);
}

const toShare = (page: Page, id: string) => `${page}?next=${encodeURIComponent(`/share?id=${id}`)}`;

/** Where everything a person reads or presses is, from the top of the page. */
const PLACES = `[...document.querySelectorAll("main h1, main p, main label, main input:not([type=hidden]), main button, main a")].map((one) => { const box = one.getBoundingClientRect(); return [one.tagName, one.id, Math.round((box.top + scrollY) * 10) / 10, Math.round(box.height * 10) / 10]; })`;

/** The line about the share, as it is drawn. */
const LINE = `[...document.querySelectorAll("main p")].find((one) => one.textContent.includes("to see what was shared"))`;

/** Everything a screen reader finds on the page. */
async function readOut(tab: ChromeTab): Promise<string> {
  const { nodes } = await tab.send<{ nodes: { ignored: boolean; name?: { value: string } }[] }>("Accessibility.getFullAXTree");
  return nodes.filter((one) => !one.ignored).map((one) => String(one.name?.value ?? "")).join("\n");
}

describe.each(SIZES)("on the way to a kept share, at $width px and $percent% text", (size) => {
  it.each(EVERY_PAGE)("nothing on %s moves when its sentence goes, and a screen reader doesn't find it", async (page) => {
    const id = randomUUID();
    const tab = await newPhone({ [metaKey(id)]: described(id, true) }, page);
    await holdStore(tab);
    await openAt(tab, toShare(page, id), size);
    const { first, keeps } = PAGES[page];
    const before = await tab.run(PLACES);
    // Every place the page has is measured: the heading, the line, a field and a button.
    for (const tag of ["H1", "P", "INPUT", "BUTTON"]) expect((before as unknown[][]).map(([name]) => name)).toContain(tag);
    expect(await readOut(tab)).toContain(`${first} ${ASKS_FIRST}`);

    await tab.run("(window.letGo(), true)");
    await tab.waitFor(`${LINE}?.matches(".invisible, :has(.invisible)") === true`, "The sentence did not go");
    await tab.run(TWO_FRAMES);
    expect(await tab.run(PLACES)).toEqual(before);
    const read = await readOut(tab);
    expect(read).not.toContain(ASKS_FIRST);
    expect(read.includes(first)).toBe(keeps);
    // innerText is what can be seen.
    const seen = String(await tab.run("document.body.innerText"));
    expect(seen).not.toContain(ASKS_FIRST);
    expect(seen.includes(first)).toBe(keeps);
    expect(await tab.run("document.documentElement.outerHTML")).not.toContain(WORDS);
  }, LONG);
});

describe("how many shares a sign-out removed", () => {
  // Each state the page is drawn in: the notice's text and the removed shares' text, once a frame.
  const WATCH = `(() => {
    window.drawn = [];
    const look = () => {
      const regions = [...document.querySelectorAll("main [role=status]")];
      if (regions.length > 1) {
        const state = regions.slice(0, 2).map((one) => one.innerText.trim() !== "").join();
        if (window.drawn.at(-1) !== state) window.drawn.push(state);
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  })()`;

  it.each(SIZES)("comes in one frame with the notice, fits, and is gone after a reload, at $width px and $percent% text", async (size) => {
    const gone = randomUUID();
    const tab = await newPhone({ [NOTE]: { count: 3, why: "ended" } }, "/sign-in");
    await holdStore(tab);
    await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: WATCH });
    await openAt(tab, toShare("/sign-in", gone), size);
    // The share in the address may be one of those removed: until that is known, its line is as always.
    expect(await tab.run("window.drawn")).toEqual(["false,false"]);
    expect(await tab.run(`${LINE} !== undefined`)).toBe(true);

    await tab.run("(window.letGo(), true)");
    await tab.waitFor(`document.body.innerText.includes("3 shares kept on this phone weren't saved, and were removed when you were signed out. If you still want them, share them again after you sign in.")`, "The page did not say how many were removed");
    await tab.run(TWO_FRAMES);
    expect(await tab.run("window.drawn")).toEqual(["false,false", "true,true"]);
    expect(await tab.run(`${LINE} === undefined`)).toBe(true);
    const read = await readOut(tab);
    expect(read).toContain("You were signed out on this device.");
    expect(read.indexOf("3 shares kept on this phone")).toBeGreaterThan(read.indexOf("You were signed out on this device."));
    expect(await tab.run("document.documentElement.scrollWidth - document.documentElement.clientWidth")).toBe(0);
    expect(await tab.run(`document.activeElement === document.body`)).toBe(true);

    await openAt(tab, toShare("/sign-in", gone), size);
    await tab.run("(window.letGo(), true)");
    // The page has read the store once it has looked: this look comes after its own.
    await tab.run(`caches.has(${JSON.stringify(SHARE_CACHE)}).then(() => new Promise((done) => setTimeout(done, 500)))`);
    expect(await tab.run("window.drawn")).toEqual(["false,false"]);
    expect(await tab.run(`${LINE} !== undefined`)).toBe(true);
  }, LONG);
});

describe("what the server is asked for", () => {
  it.each(EVERY_PAGE)("is the same on %s for a share that is kept, held or gone, and the address stays", async (page) => {
    const asked: Record<string, string[]> = {};
    for (const [what, entry] of Object.entries({ kept: true, held: false, gone: null })) {
      const id = randomUUID();
      const tab = await newPhone(entry === null ? {} : { [metaKey(id)]: described(id, entry) }, page);
      const since = tab.requests().length;
      await openAt(tab, toShare(page, id), SIZES[0]);
      // Kept, the page has read the store once the sentence is gone. The others show nothing of it, and `open` waits until requests settle.
      if (entry) await tab.waitFor(`${LINE}?.matches(".invisible, :has(.invisible)") === true`, "The sentence did not go");
      expect(await tab.run("location.pathname + location.search")).toBe(toShare(page, id));
      // Without the id, which is made up anew each time, and without the value Next.js adds to a prefetch's address.
      asked[what] = [...new Set(tab.requests().slice(since).map(({ method, url }) => {
        const at = new URL(url);
        at.searchParams.delete("_rsc");
        return `${method} ${at.pathname}${at.search}`.replaceAll(id, "ID");
      }))].sort();
    }
    expect(asked.kept.length).toBeGreaterThan(1);
    expect(asked.kept).toEqual(asked.gone);
    expect(asked.held).toEqual(asked.gone);
  }, LONG);
});
