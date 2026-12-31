import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { metaKey, SHARE_CACHE } from "@/lib/share/inbox";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { shareCheckHandler } from "../../scripts/share-check.mjs";
import { signIn, type SessionUser } from "../db/app-session";
import { createAccount, deleteAccount, keyOf, PNG, type TestUser } from "../db/helpers";
import { openedItem } from "../db/opened";
import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A form on another website can't save into Tuckaway without asking
// (USE-212, threats 98, 194 and 270). In phone check 5 another site's form
// posted to /share-target in a Chrome tab, the worker kept the note and
// answered 303, and Chrome gave /share?id=… to the installed app, whose
// window loaded it as a new page and saved it with no tap. The share page now
// saves by itself only when its own load followed the worker's redirect to
// that share's address, in the app's window on Android.
//
// The built app runs in headless Chrome (./chrome.ts) with the worker
// registered and the owner signed in. The other site is health check 50's
// own pages (scripts/share-check.mjs), on localhost while the app is on
// 127.0.0.1, so its forms are another site's. One tab is the phone's
// browser; a second, beside it, plays the installed app's window: an Android
// user agent and the installed window's display mode.
//
// 1. The hand-off. The browser tab sends the other site's form; the worker
//    keeps the share and answers 303, and the tab's load of the share's page
//    stops where the worker passes it on (the worker is offline), so the tab
//    ends at the worker's own page. Its script is held off, as a real hand-off
//    leaves no page there to run one: it would tell the worker that a page has
//    shown the share (USE-404). So the share stays unopened. The app's window
//    then loads /share?id=…, as the app does after a hand-off: it must ask,
//    send no capture and save nothing. For a note, a link and a picture.
// 2. The control. A share posted inside the app's window, from the app's own
//    page as Chrome's share sheet does, saves at once. This shows that Chrome
//    counts the worker's 303 in the page's own load: if an update stops
//    counting it, real shares start asking, and this test fails first.
// 3. The other site's own 307 and 308 in front of the share target, in the
//    app's window, and its form opening a new tab, all ask.
// 4. A normal tab asks, as it always has.
//
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium
// (README, "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const ASK = "Save this to Tuckaway?";
const HEADING = `document.querySelector("h1")?.textContent ?? ""`;
/** The headings that show: the worker's own page has one for each thing it may say. */
const VISIBLE_HEADINGS = `[...document.querySelectorAll("h1")].filter((one) => one.checkVisibility({ visibilityProperty: true })).map((one) => one.textContent)`;
// What the share page does by itself is over: a heading is drawn, and it is not the one shown while saving.
const SETTLED = `(${HEADING}) !== "" && (${HEADING}) !== "Saving to Tuckaway"`;
const PICTURE = PNG.toString("base64");

let app: BuiltApp;
let origin: string;
let site: string;
let siteServer: Server;
let accountId: string | undefined;
let user: SessionUser;
let chrome: Chrome;
/** The phone's browser: a normal tab. */
let browser: ChromeTab;
/** The installed app's window on an Android phone, in the same browser. */
let appWindow: ChromeTab;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  origin = new URL(app.base).origin;
  const id = (accountId = await createAccount(`share-gate-${randomUUID()}@example.com`));
  await keyOf(id);
  // "Don't analyze" by default, so the one save queues no job.
  await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${id}, true)`;
  user = await signIn({ id } as TestUser, { secure: true });

  siteServer = createServer(shareCheckHandler(app.base));
  await new Promise<void>((resolve) => siteServer.listen(0, "127.0.0.1", resolve));
  site = `http://localhost:${(siteServer.address() as AddressInfo).port}`;

  chrome = await launchChrome();
  console.info(`[share gate] ${chrome.version}`);
  browser = await chrome.newTab();
  await browser.setCookies(app.base, user.jar);
  appWindow = await browser.besideIt();
  await appWindow.actAsAndroidApp();
  // Any page of the app registers the worker, for the scope /share.
  await browser.open(`${app.base}/`);
  await browser.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => Boolean(found?.active))`, "The share worker was not registered and active");
  await appWindow.open(`${app.base}/`);
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  await new Promise((resolve) => (siteServer ? siteServer.close(resolve) : resolve(undefined)));
  if (accountId) await deleteAccount(accountId);
  await sql.end();
});

async function itemCount(): Promise<number> {
  const [{ count }] = await sql<{ count: number }[]>`select count(*)::int as count from public.items where user_id = ${user.id}`;
  return count;
}

/** The capture requests a tab has sent since it had sent `since` requests. */
const capturesSince = (tab: ChromeTab, since: number) => tab.requests().slice(since).filter((sent) => new URL(sent.url).pathname.startsWith("/api/capture"));

/** The share page's heading, once it has done what it does by itself. */
async function settledHeading(tab: ChromeTab): Promise<string> {
  try {
    await tab.waitFor(`location.origin === ${JSON.stringify(origin)} && location.pathname === "/share" && ${SETTLED}`, "The share page did not settle");
  } catch (error) {
    // Where the tab is instead: the page's address without its query, and its heading.
    const at = await tab
      .run(
        `({ at: location.origin + location.pathname, heading: ${HEADING}, visibility: document.visibilityState, ready: document.readyState, react: Object.keys(document.body ?? {}).some((key) => key.startsWith("__reactFiber$")) })`,
      )
      .catch(() => null);
    throw new Error(`${(error as Error).message}\nThe tab is at: ${JSON.stringify(at)}`);
  }
  return String(await tab.run(HEADING));
}

/** The share's id, from the share page's own address. */
async function shareIdIn(tab: ChromeTab): Promise<string> {
  return String(await tab.run(`new URLSearchParams(location.search).get("id")`));
}

/** Presses the check screen's Save, and waits for the share to be saved. */
async function saveAfterAsking(tab: ChromeTab) {
  await tab.run(`[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Save").click()`);
  await tab.waitFor(`(${HEADING}) === "Saved to Tuckaway"`, "Save did not save");
}

/** Presses the check screen's Discard, so the share leaves the device. */
async function discard(tab: ChromeTab) {
  await tab.run(`[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Discard").click()`);
  await tab.waitFor(`(${HEADING}) === "Discarded"`, "Discard did not discard");
}

/** Loads the other site's page in `tab` and runs `send` there, as if just after a tap. */
async function fromTheOtherSite(tab: ChromeTab, send: string) {
  // The tab the person is using is the one in front.
  await tab.bringToFront();
  await tab.load(`${site}/`, `document.getElementById("a") !== null`);
  await tab.run(send);
}

const submit = (form: string) => `document.getElementById(${JSON.stringify(form)}).submit()`;

/** Another site's form, sent in the browser tab, whose load of the share's page is stopped as a hand-off stops it. Returns the share's id. */
async function handOff(send: string): Promise<string> {
  // The worker is reached from a page of the app; the app's window stays on one between tests.
  if ((await appWindow.run("location.origin")) !== origin) await appWindow.open(`${app.base}/`);
  await browser.bringToFront();
  await browser.load(`${site}/`, `document.getElementById("a") !== null`);
  await appWindow.setWorkerOffline(true);
  await browser.send("Emulation.setScriptExecutionDisabled", { value: true });
  try {
    await browser.run(send);
    await browser.waitFor(`location.origin === ${JSON.stringify(origin)} && location.pathname === "/share" && ${VISIBLE_HEADINGS}.join() === "This wasn't saved"`, "The browser tab did not end at the worker's offline page");
  } finally {
    await browser.send("Emulation.setScriptExecutionDisabled", { value: false });
    await appWindow.setWorkerOffline(false);
  }
  return shareIdIn(browser);
}

describe("a share page the app opens from a hand-off (USE-212)", () => {
  it.each([
    ["a note: title and text (test A)", submit("a"), `document.body.innerText.includes("health check 50, test A")`],
    ["a link (test E)", submit("e"), `document.body.innerText.includes("health-check-50.invalid")`],
    [
      "a picture (test F)",
      `(() => {
        const bytes = Uint8Array.from(atob(${JSON.stringify(PICTURE)}), (char) => char.charCodeAt(0));
        const files = new DataTransfer();
        files.items.add(new File([bytes], "made-up.png", { type: "image/png" }));
        document.getElementById("f-file").files = files.files;
        document.getElementById("f").submit();
      })()`,
      `document.querySelector("main img") !== null`,
    ],
  ])("%s: asks in the app's window, sends no capture and saves nothing", async (_what, send, shows) => {
    const before = await itemCount();
    const id = await handOff(send);
    const address = `${app.base}/share?id=${id}`;

    // What the app's window would have saved by itself before USE-212: fresh, and never shown.
    const kept = (await browser.run(
      `caches.open(${JSON.stringify(SHARE_CACHE)}).then((cache) => cache.match(${JSON.stringify(metaKey(id))})).then((reply) => reply?.json()).then((meta) => meta && { age: Date.now() - meta.receivedAt, opened: meta.openedAt ?? null })`,
    )) as { age: number; opened: number | null } | null;
    expect(kept, "the worker kept the share").not.toBeNull();
    expect(kept!.opened).toBeNull();
    expect(kept!.age).toBeLessThan(30_000);

    const sent = appWindow.requests().length;
    // Chrome gives the app the address, and the app's window comes to the front with it.
    await appWindow.bringToFront();
    await appWindow.open(address, { until: SETTLED });
    expect(await appWindow.run(HEADING)).toBe(ASK);
    expect(await appWindow.run(shows), "the page shows this share").toBe(true);
    // Every other condition of the rule holds: only the page load is missing.
    expect(await appWindow.run(`matchMedia("(display-mode: standalone)").matches && navigator.userAgent.includes("Android")`)).toBe(true);
    expect(await appWindow.navigation()).toEqual({ type: "navigate", redirectCount: 0, name: address });
    expect(capturesSince(appWindow, sent)).toEqual([]);
    expect(await itemCount()).toBe(before);
    await discard(appWindow);
  });
});

describe("a share made in the app's window (the control)", () => {
  it("follows the worker's redirect in its own page load and saves at once", async () => {
    const before = await itemCount();
    await appWindow.bringToFront();
    await appWindow.open(`${app.base}/`);
    const sent = appWindow.requests().length;
    // Chrome's share sheet posts to the share target from the app's own window; a form on the app's page does the same.
    await appWindow.run(`(() => {
      const form = document.createElement("form");
      form.method = "post";
      form.enctype = "multipart/form-data";
      form.action = "/share-target";
      for (const [name, value] of [["title", "Share gate control"], ["text", "A made-up note, shared inside the app's window"]]) {
        const field = document.createElement("input");
        field.type = "hidden";
        field.name = name;
        field.value = value;
        form.append(field);
      }
      document.body.append(form);
      form.submit();
    })()`);
    expect(await settledHeading(appWindow)).toBe("Saved to Tuckaway");
    const id = await shareIdIn(appWindow);
    expect(await appWindow.navigation()).toEqual({ type: "navigate", redirectCount: 1, name: `${app.base}/share?id=${id}` });
    expect(capturesSince(appWindow, sent).map((request) => `${request.method} ${new URL(request.url).pathname}`)).toEqual(["POST /api/capture"]);
    expect(await itemCount()).toBe(before + 1);
    // The share's id is the item's id.
    expect(await sql`select id from public.items where id = ${id} and user_id = ${user.id}`).toHaveLength(1);
  });

  // USE-209: a link the app's window saves by itself keeps the title Chrome
  // sent with it, sealed, for when its page can't be read.
  it("saves a link with the title its sharing app sent", async () => {
    await appWindow.bringToFront();
    await appWindow.open(`${app.base}/`);
    await appWindow.run(`(() => {
      const form = document.createElement("form");
      form.method = "post";
      form.enctype = "multipart/form-data";
      form.action = "/share-target";
      for (const [name, value] of [["title", "Share gate lantern page"], ["text", "https://share-gate.invalid/lantern"]]) {
        const field = document.createElement("input");
        field.type = "hidden";
        field.name = name;
        field.value = value;
        form.append(field);
      }
      document.body.append(form);
      form.submit();
    })()`);
    expect(await settledHeading(appWindow)).toBe("Saved to Tuckaway");
    const id = await shareIdIn(appWindow);
    expect(await openedItem(id)).toMatchObject({ user_id: user.id, kind: "link", source_url: "https://share-gate.invalid/lantern", shared_title: "Share gate lantern page", user_note: null });
  });
});

describe("a link from another site's form, saved after asking (USE-209)", () => {
  it("keeps no title: only a share the app saves by itself does", async () => {
    const before = await itemCount();
    await fromTheOtherSite(browser, submit("e"));
    expect(await settledHeading(browser)).toBe(ASK);
    const id = await shareIdIn(browser);
    await saveAfterAsking(browser);
    expect(await itemCount()).toBe(before + 1);
    // Saved as the link it is, without the title the form sent with it.
    expect(await openedItem(id)).toMatchObject({ user_id: user.id, kind: "link", source_url: "https://health-check-50.invalid/", shared_title: null, user_note: null });
  });
});

describe("the other site's own ways in", () => {
  it.each([
    ["its own 307 (test B)", "b"],
    ["its own 308 (test C)", "c"],
  ])("a form sent through %s, in the app's window, asks", async (_how, form) => {
    const before = await itemCount();
    const sent = appWindow.requests().length;
    await fromTheOtherSite(appWindow, submit(form));
    expect(await settledHeading(appWindow)).toBe(ASK);
    const id = await shareIdIn(appWindow);
    // A redirect from another origin in the chain: the page's own load counts none.
    expect(await appWindow.navigation()).toEqual({ type: "navigate", redirectCount: 0, name: `${app.base}/share?id=${id}` });
    expect(capturesSince(appWindow, sent)).toEqual([]);
    expect(await itemCount()).toBe(before);
    await discard(appWindow);
  });

  it("a form that opens a new tab (test D) asks there", async () => {
    const before = await itemCount();
    await fromTheOtherSite(browser, submit("d"));
    const opened = await browser.opened();
    expect(await settledHeading(opened)).toBe(ASK);
    expect(capturesSince(opened, 0)).toEqual([]);
    expect(await itemCount()).toBe(before);
    await discard(opened);
  });
});

describe("a normal tab", () => {
  it("asks for another site's form sent straight to the share target, although its load followed the worker's redirect", async () => {
    const before = await itemCount();
    const sent = browser.requests().length;
    await fromTheOtherSite(browser, submit("a"));
    expect(await settledHeading(browser)).toBe(ASK);
    const id = await shareIdIn(browser);
    expect(await browser.navigation()).toEqual({ type: "navigate", redirectCount: 1, name: `${app.base}/share?id=${id}` });
    expect(capturesSince(browser, sent)).toEqual([]);
    expect(await itemCount()).toBe(before);
    await discard(browser);
  });
});
