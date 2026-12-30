import { randomUUID } from "node:crypto";

import { isChunkLike } from "@supabase/ssr";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";

import { sessionCookieOptions } from "@/lib/supabase/cookie-options";

import { signIn } from "../db/app-session";
import { admin, createAccount, deleteAccount, parkQueuedJobs, sealedContent, sealedItem, type TestUser } from "../db/helpers";
import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { type BuiltApp, startBuiltApp } from "./start-app";

// After a sign-out, or a sign-in as someone else, in one tab, every other open
// tab of the browser moves on by itself, also one that was opened behind and
// never looked at, and such a tab never shows the first account's items
// (USE-333, threat 53, src/app/(app)/session-watch.tsx).
//
// The built app runs in headless Chrome (./chrome.ts). Each test has a browser
// of its own: a browsing context with its own cookies, one tab in front, in
// which the person signs in and out through the app's own pages, and the tabs
// behind it. A tab behind draws no frame, so what React puts in place at the
// next frame waits in it, as in a person's browser.
//
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium
// (README, "Checks").

const local = inject("supabase");
const SESSION = sessionCookieOptions(true).name!;
const WITHIN_MS = 2_000;
const LONG = 90_000;
const ITEM = "MADE-UP-ITEM-333";

type Account = TestUser & { email: string; note: string };

let app: BuiltApp;
let base: string;
let chrome: Chrome;
let alice: Account;
let bob: Account;
const opened: ChromeTab[] = [];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An account with one finished note, whose words name the account. */
async function accountWithNote(name: string): Promise<Account> {
  const email = `${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  const note = `${ITEM} of ${name}`;
  const item = await sealedItem({ user_id: id, kind: "note", status: "ready", user_note: note, skip_ai: false });
  const stored = await admin.from("items").insert(item);
  if (stored.error) throw new Error(`insert item: ${stored.error.message}`);
  const content = await admin.from("item_content").insert(await sealedContent({ item_id: item.id, user_id: id, title: note }));
  if (content.error) throw new Error(`insert content: ${content.error.message}`);
  const account = { id, email, note, itemId: item.id } as Account;
  await parkQueuedJobs(account);
  return account;
}

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  base = app.base;
  alice = await accountWithNote("alice");
  bob = await accountWithNote("bob");
  chrome = await launchChrome();
}, LONG);

afterEach(async () => {
  for (const tab of opened.splice(0)) await tab.send("Page.close").catch(() => {});
});

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  for (const account of [alice, bob]) if (account) await deleteAccount(account.id);
});

/**
 * Added to every document of a tab before the page's own scripts. In each
 * frame the tab draws, and just after it, it looks for a made-up item's words
 * where a person could see them, and notes them in the tab's own storage, which
 * a reload keeps. It also holds back the answers to the page's session checks
 * while `holdAnswers` is set.
 */
const WATCHER = `(() => {
  if (!location.protocol.startsWith("http")) return;
  window.framesDrawn = 0;
  window.heldAnswers = [];
  const look = () => {
    const walk = document.createTreeWalker(document, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const { data, parentElement } = walk.currentNode;
      if (data.includes(${JSON.stringify(ITEM)}) && parentElement?.checkVisibility({ visibilityProperty: true })) sessionStorage.setItem("showed", data);
    }
  };
  const frame = () => {
    window.framesDrawn += 1;
    look();
    setTimeout(look);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const real = window.fetch;
  window.fetch = async (input, init) => {
    const reply = await real(input, init);
    if (window.holdAnswers && new URL(input instanceof Request ? input.url : input, location.href).pathname === "/api/session") await new Promise((go) => window.heldAnswers.push(go));
    return reply;
  };
})();`;

/** The words of an item that this tab has ever shown, or null. */
const showed = (tab: ChromeTab) => tab.run(`sessionStorage.getItem("showed")`);
const holds = (words: string) => `document.documentElement.textContent.includes(${JSON.stringify(words)})`;
/** The first button or link whose whole text is `label`, on the page that is open: the pages before it are kept in the document, out of the layout. */
const named = (label: string) => `[...document.querySelectorAll("button, a")].find((one) => one.textContent.trim() === ${JSON.stringify(label)} && one.checkVisibility())`;

async function press(tab: ChromeTab, label: string) {
  await tab.waitFor(`${named(label)} !== undefined`, `The page had no "${label}"`);
  await tab.run(`${named(label)}.click()`);
}

async function type(tab: ChromeTab, id: string, words: string) {
  await tab.waitFor(`document.getElementById(${JSON.stringify(id)}) !== null`, `The page had no field ${id}`);
  await tab.run(`document.getElementById(${JSON.stringify(id)}).focus()`);
  await tab.send("Input.insertText", { text: words });
}

async function watched(tab: ChromeTab): Promise<ChromeTab> {
  opened.push(tab);
  await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: WATCHER });
  return tab;
}

/** The browser's own Back or Forward, inside the document: a page whose account changed may have taken its "Back" away. */
async function step(tab: ChromeTab, way: "back" | "forward", path: string) {
  await tab.run(`void history.${way}()`);
  await tab.waitFor(`location.pathname === ${JSON.stringify(path)}`, `The tab did not come to ${path}`);
}

/** Deletes the browser's session cookies, as their time running out does: no page hears of it. */
async function dropSession(tab: ChromeTab) {
  const { cookies } = await tab.send<{ cookies: { name: string }[] }>("Network.getCookies", { urls: [`${base}/`] });
  for (const { name } of cookies) if (isChunkLike(name, SESSION)) await tab.send("Network.deleteCookies", { name, url: `${base}/` });
}

/** A new browser, with the sign-in page in the tab in front and Alice signed in, as if in another tab since. */
async function browser(): Promise<ChromeTab> {
  const front = await watched(await chrome.newTab());
  await front.open(`${base}/sign-in`);
  await front.setCookies(base, (await signIn(alice, { secure: true })).jar);
  return front;
}

type Seen = "never shown" | "shown once";

/** Another tab of the same browser with `path` loaded, left behind the tab in front. */
async function behind(front: ChromeTab, path: string, seen: Seen, words: string | null = null): Promise<ChromeTab> {
  const tab = await watched(await front.besideIt({ behind: seen === "never shown" }));
  await tab.open(`${base}${path}`, words === null ? {} : { until: holds(words) });
  await front.bringToFront();
  expect(await tab.run(`[document.visibilityState, performance.getEntriesByType("visibility-state").some(({ name }) => name === "visible")]`), path).toEqual(["hidden", seen === "shown once"]);
  return tab;
}

const startedAt = async (tab: ChromeTab) => Number(await tab.run(`performance.timeOrigin`));

/** Signs in as Bob on the sign-in page in front, through the page. Alice's session goes first, unheard: with one there, that page only leads home. */
async function signInAsBob(front: ChromeTab): Promise<number> {
  await type(front, "email", bob.email);
  await press(front, "Send code");
  await front.waitFor(`document.getElementById("code") !== null`, "The sign-in page did not ask for the code");
  // The emailed code can't be read here, so a new one takes its place.
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email: bob.email });
  if (error || !data.properties?.email_otp) throw new Error(`new code: status ${error?.status}`);
  await type(front, "code", data.properties.email_otp);
  await dropSession(front);
  await press(front, "Sign in");
  await front.waitFor(`location.pathname === "/" && ${holds(bob.note)}`, "Signing in did not lead to Bob's home");
  return startedAt(front);
}

/** Signs out in Settings in front. Returns when: the press loads the sign-in page. */
async function signOut(front: ChromeTab): Promise<number> {
  await front.open(`${base}/settings`);
  await press(front, "Sign out");
  await front.waitFor(`location.pathname === "/sign-in"`, "Signing out did not lead to the sign-in page");
  return startedAt(front);
}

/**
 * Waits until each tab has loaded again since `changedAt`, when the page that
 * signing in or out leads to began to load, and says how long each took, where
 * it is, and whether it has stayed behind.
 */
async function movedOn(tabs: Record<string, ChromeTab>, changedAt: number) {
  const said: Record<string, unknown> = {};
  for (const [name, tab] of Object.entries(tabs)) {
    await tab.waitFor(`performance.timeOrigin > ${changedAt} && document.readyState === "complete"`, `The tab with ${name} did not load again`);
    const took = (await startedAt(tab)) - changedAt;
    said[name] = {
      inTime: took <= WITHIN_MS || `after ${Math.round(took)} ms`,
      at: await tab.run(`location.pathname`),
      behind: await tab.run(`performance.getEntriesByType("visibility-state").every(({ name }) => name === "hidden")`),
    };
  }
  return said;
}

const PAGES = { home: "/", "an item page": "item", Settings: "/settings", "the delete-account page": "/delete-account" };

/** Alice's pages, each in a tab of its own behind the one in front. */
async function alicesTabs(front: ChromeTab, seen: Seen): Promise<Record<string, ChromeTab>> {
  const tabs: Record<string, ChromeTab> = {};
  for (const [name, path] of Object.entries(PAGES)) {
    const shows = path === "/" || path === "item" ? alice.note : alice.email;
    tabs[name] = await behind(front, path === "item" ? `/items/${alice.itemId}` : path, seen, shows);
  }
  return tabs;
}

describe.each(["never shown", "shown once"] as const)("tabs left behind, %s", (seen) => {
  it("load again by themselves when Alice signs out in another tab", async () => {
    const front = await browser();
    const tabs = await alicesTabs(front, seen);
    const moved = await movedOn(tabs, await signOut(front));
    expect(moved).toEqual(Object.fromEntries(Object.keys(PAGES).map((name) => [name, { inTime: true, at: "/sign-in", behind: true }])));
    for (const [name, tab] of Object.entries(tabs)) {
      await tab.bringToFront();
      await tab.waitFor(`window.framesDrawn > 5`, `The tab with ${name} drew nothing`);
      expect(await tab.run(holds(ITEM)), name).toBe(false);
      if (seen === "never shown") expect(await showed(tab), name).toBeNull();
    }
  }, LONG);

  it("load again by themselves when Bob signs in in another tab, and again when he signs out", async () => {
    const front = await browser();
    const tabs = await alicesTabs(front, seen);
    const asBob = await movedOn(tabs, await signInAsBob(front));
    expect(asBob).toEqual(Object.fromEntries(Object.entries(PAGES).map(([name, path]) => [name, { inTime: true, at: path === "item" ? `/items/${alice.itemId}` : path, behind: true }])));
    for (const [name, tab] of Object.entries(tabs)) {
      if (name === "home") await tab.waitFor(holds(bob.note), "The tab with home did not get Bob's");
      expect(await tab.run(holds(alice.note)), name).toBe(false);
    }
    const signedOut = await movedOn(tabs, await signOut(front));
    expect(signedOut).toEqual(Object.fromEntries(Object.keys(PAGES).map((name) => [name, { inTime: true, at: "/sign-in", behind: true }])));
    for (const [name, tab] of Object.entries(tabs)) {
      await tab.bringToFront();
      await tab.waitFor(`window.framesDrawn > 5`, `The tab with ${name} drew nothing`);
      if (seen === "never shown") expect(await showed(tab), name).toBeNull();
    }
  }, LONG);
});

describe("a tab opened behind and never looked at", () => {
  const OF = [
    ["home", () => "/"],
    ["an item page", () => `/items/${alice.itemId}`],
  ] as const;

  /** Shows the tab while the answer to its question is held back, for some frames, and says what a person saw. The page itself is all there by then. */
  async function shownWhileItAsks(tab: ChromeTab) {
    await tab.bringToFront();
    await tab.waitFor(`document.visibilityState === "visible" && window.heldAnswers.length > 0`, "The tab did not ask");
    // `checkVisibility` alone asks only whether the words have a place on the page.
    await tab.waitFor(
      `[...document.querySelectorAll("main *")].some((one) => one.childElementCount === 0 && one.textContent.includes(${JSON.stringify(ITEM)}) && one.checkVisibility())`,
      "The item was never put in its place",
    );
    const from = Number(await tab.run(`window.framesDrawn`));
    await tab.waitFor(`window.framesDrawn > ${from + 20}`, "The tab drew too few frames to judge");
    return showed(tab);
  }

  it.each(OF)("shows nothing of Alice's, not even for a moment, when it is shown before it has its answer: %s", async (_name, path) => {
    const front = await browser();
    const tab = await behind(front, path(), "never shown", alice.note);
    await tab.run(`void (window.holdAnswers = true)`);
    const changedAt = await signOut(front);
    await tab.waitFor(`window.heldAnswers.length > 0`, "The tab did not ask");
    expect(await shownWhileItAsks(tab)).toBeNull();
    await tab.run(`(window.holdAnswers = false, window.heldAnswers.splice(0).forEach((go) => go()))`);
    await tab.waitFor(`performance.timeOrigin > ${changedAt} && location.pathname === "/sign-in" && window.framesDrawn > 5`, "The tab did not load again");
    expect(await showed(tab)).toBeNull();
  }, LONG);

  it.each(OF)("shows nothing of Alice's either when it was asleep during the change: %s", async (_name, path) => {
    const front = await browser();
    const tab = await behind(front, path(), "never shown", alice.note);
    await tab.run(`void (window.holdAnswers = true)`);
    await tab.send("Page.setWebLifecycleState", { state: "frozen" });
    const changedAt = await signOut(front);
    // Asleep, it can hear of nothing.
    await sleep(1_000);
    expect(await tab.run(`[performance.timeOrigin < ${changedAt}, window.heldAnswers.length]`)).toEqual([true, 0]);
    await tab.send("Page.setWebLifecycleState", { state: "active" });
    expect(await shownWhileItAsks(tab)).toBeNull();
    await tab.run(`(window.holdAnswers = false, window.heldAnswers.splice(0).forEach((go) => go()))`);
    await tab.waitFor(`performance.timeOrigin > ${changedAt} && location.pathname === "/sign-in" && window.framesDrawn > 5`, "The tab did not load again");
    expect(await showed(tab)).toBeNull();
  }, LONG);

  it.each(OF)("moves on when the change came while it was still loading, before it could hear of it: %s", async (_name, path) => {
    const front = await browser();
    const tab = await watched(await front.besideIt({ behind: true }));
    // The page is all there, drawn for Alice, and Chrome holds back the scripts it asks for.
    await tab.send("Fetch.enable", { patterns: [{ urlPattern: "*/_next/static/*", resourceType: "Script" }] });
    await tab.send("Page.navigate", { url: `${base}${path()}` });
    await tab.waitFor(holds(alice.note), "The page did not arrive");
    const changedAt = await signOut(front);
    expect(await tab.run(`[performance.timeOrigin < ${changedAt}, Boolean(window.next?.version)]`)).toEqual([true, false]);
    await tab.send("Fetch.disable");
    await tab.waitFor(`performance.timeOrigin > ${changedAt} && location.pathname === "/sign-in"`, "The tab did not load again");
    expect(await tab.run(`document.visibilityState`)).toBe("hidden");
  }, LONG);

  it.each(OF)("shows its item at once when nothing has changed, awake or woken: %s", async (_name, path) => {
    const front = await browser();
    const [awake, woken] = [await behind(front, path(), "never shown", alice.note), await behind(front, path(), "never shown", alice.note)];
    await woken.send("Page.setWebLifecycleState", { state: "frozen" });
    // Awake, it has had its answer already, so it waits for none now.
    await awake.run(`void (window.holdAnswers = true, window.sameDocument = true)`);
    await awake.bringToFront();
    await awake.waitFor(`sessionStorage.getItem("showed") !== null`, "The tab did not show its item");
    expect(await awake.run(`[window.sameDocument, sessionStorage.getItem("showed")]`)).toEqual([true, alice.note]);
    await woken.run(`void (window.sameDocument = true)`);
    await woken.send("Page.setWebLifecycleState", { state: "active" });
    await woken.bringToFront();
    await woken.waitFor(`sessionStorage.getItem("showed") !== null`, "The tab that was asleep did not show its item");
    expect(await woken.run(`[window.sameDocument, sessionStorage.getItem("showed")]`)).toEqual([true, alice.note]);
  }, LONG);

  it.each([
    ["fails", (tab: ChromeTab) => tab.send("Network.setBlockedURLs", { urls: ["*/api/session*"] })],
    // Chrome holds the request, and nothing lets it go.
    ["gets no answer", (tab: ChromeTab) => tab.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/session*" }] })],
  ])("shows its item in the end when it was asleep and its check %s", async (_how, cut) => {
    const front = await browser();
    const tab = await behind(front, `/items/${alice.itemId}`, "never shown", alice.note);
    await tab.run(`void (window.sameDocument = true)`);
    await tab.send("Page.setWebLifecycleState", { state: "frozen" });
    await tab.send("Network.enable");
    await cut(tab);
    await tab.send("Page.setWebLifecycleState", { state: "active" });
    await tab.bringToFront();
    await tab.waitFor(`sessionStorage.getItem("showed") !== null`, "The tab stayed blank");
    expect(await tab.run(`[window.sameDocument, sessionStorage.getItem("showed")]`)).toEqual([true, alice.note]);
  }, LONG);
});

describe("Back inside the app, from an import or export page that was open during the change", () => {
  const WAYS = [
    ["home", () => "/", "/import"],
    ["an item page", () => `/items/${alice.itemId}`, "/export"],
  ] as const;

  /** A tab of Alice's, left on `through`, which was reached from `path` inside the app: the page at `path` is kept as it was. */
  async function leftOn(front: ChromeTab, path: string, through: string): Promise<ChromeTab> {
    const tab = await behind(front, path, "shown once", alice.note);
    await tab.bringToFront();
    await tab.waitFor(`sessionStorage.getItem("showed") !== null`, "The tab did not show its item");
    await tab.run(`void (window.sameDocument = true, window.next.router.push(${JSON.stringify(through)}))`);
    await tab.waitFor(`location.pathname === ${JSON.stringify(through)} && ${named("Back")} !== undefined && window.framesDrawn > 5`, `The tab did not come to ${through}`);
    await sleep(500);
    await front.bringToFront();
    // From here on, only what is shown after the change counts.
    await tab.run(`sessionStorage.removeItem("showed")`);
    return tab;
  }

  it.each(WAYS)("shows nothing of Alice's once she has signed out: %s", async (_name, path, through) => {
    const front = await browser();
    const tab = await leftOn(front, path(), through);
    const changedAt = await signOut(front);
    await sleep(500);
    expect(await tab.run(`[window.sameDocument, location.pathname]`)).toEqual([true, through]);
    await tab.bringToFront();
    await tab.run(`void history.back()`);
    await sleep(1_000);
    expect(await showed(tab)).toBeNull();
    await tab.waitFor(`performance.timeOrigin > ${changedAt} && location.pathname === "/sign-in" && window.framesDrawn > 5`, "The tab did not load again");
    expect(await showed(tab)).toBeNull();
  }, LONG);

  it.each(WAYS)("shows nothing of Alice's once Bob has signed in: %s", async (_name, path, through) => {
    const front = await browser();
    const tab = await leftOn(front, path(), through);
    const changedAt = await signInAsBob(front);
    await sleep(500);
    expect(await tab.run(`[window.sameDocument, location.pathname]`)).toEqual([true, through]);
    await tab.bringToFront();
    await step(tab, "back", path());
    await sleep(1_000);
    expect(await showed(tab)).not.toBe(alice.note);
    await tab.waitFor(`performance.timeOrigin > ${changedAt} && location.pathname === ${JSON.stringify(path())} && window.framesDrawn > 5`, "The tab did not load again");
    expect(await showed(tab)).not.toBe(alice.note);
    expect(await tab.run(holds(alice.note))).toBe(false);
  }, LONG);

  it.each(WAYS)("shows the page as it was kept when another tab only loaded a page: %s", async (_name, path, through) => {
    const front = await browser();
    const tab = await leftOn(front, path(), through);
    await front.open(`${base}/settings`);
    await sleep(500);
    await tab.bringToFront();
    await press(tab, "Back");
    await tab.waitFor(`location.pathname === ${JSON.stringify(path())} && sessionStorage.getItem("showed") !== null`, "Back did not show the item");
    await sleep(500);
    expect(await tab.run(`[window.sameDocument, sessionStorage.getItem("showed")]`)).toEqual([true, alice.note]);
  }, LONG);
});

describe("Forward inside the app, from a share page that was open during the change", () => {
  /** A tab of Alice's on the share page, stepped back to from home, which "Tuckaway" at its top had opened inside the app. */
  async function backOnShare(front: ChromeTab): Promise<ChromeTab> {
    const tab = await behind(front, "/share", "shown once");
    await tab.bringToFront();
    await tab.run(`void (window.sameDocument = true)`);
    await press(tab, "Tuckaway");
    await tab.waitFor(`location.pathname === "/" && sessionStorage.getItem("showed") !== null`, "Home did not show the item");
    await sleep(500);
    return tab;
  }

  it("shows nothing of Alice's once Bob has signed in", async () => {
    const front = await browser();
    const tab = await backOnShare(front);
    await step(tab, "back", "/share");
    await sleep(500);
    await tab.run(`sessionStorage.removeItem("showed")`);
    await front.bringToFront();
    const changedAt = await signInAsBob(front);
    await sleep(500);
    expect(await tab.run(`[window.sameDocument, location.pathname]`)).toEqual([true, "/share"]);
    await tab.bringToFront();
    await step(tab, "forward", "/");
    await sleep(1_000);
    expect(await showed(tab)).not.toBe(alice.note);
    await tab.waitFor(`performance.timeOrigin > ${changedAt} && location.pathname === "/" && window.framesDrawn > 5`, "Home did not load again");
    expect(await showed(tab)).not.toBe(alice.note);
  }, LONG);

  it("doesn't load the share page again when home's question is answered there, and shows nothing of Alice's after it", async () => {
    const front = await browser();
    const tab = await backOnShare(front);
    await tab.run(`void (window.holdAnswers = true)`);
    const changedAt = await signInAsBob(front);
    await tab.waitFor(`window.heldAnswers.length > 0`, "Home did not ask");
    await tab.bringToFront();
    await step(tab, "back", "/share");
    await sleep(500);
    await tab.run(`(sessionStorage.removeItem("showed"), window.holdAnswers = false, window.heldAnswers.splice(0).forEach((go) => go()))`);
    await sleep(1_000);
    expect(await tab.run(`[window.sameDocument, location.pathname, document.body.checkVisibility({ visibilityProperty: true })]`)).toEqual([true, "/share", true]);
    await step(tab, "forward", "/");
    await tab.waitFor(`performance.timeOrigin > ${changedAt} && location.pathname === "/" && window.framesDrawn > 5`, "Home did not load again");
    expect(await showed(tab)).not.toBe(alice.note);
  }, LONG);
});

describe("import, export and share", () => {
  it.each(["never shown", "shown once"] as const)("go by their own rules: none loads again by itself, %s", async (seen) => {
    const front = await browser();
    const paths = ["/import", "/export", `/share?id=${randomUUID()}`];
    const tabs = [];
    for (const path of paths) tabs.push(await behind(front, path, seen));
    const home = await behind(front, "/", seen, alice.note);
    for (const tab of tabs) await tab.run(`void (window.sameDocument = true)`);
    // Home hears the same signal at the same time, and moves on.
    await movedOn({ home }, await signOut(front));
    await sleep(1_000);
    for (const [at, tab] of tabs.entries()) expect(await tab.run(`[window.sameDocument, location.pathname + location.search]`), paths[at]).toEqual([true, paths[at]]);
  }, LONG);
});
