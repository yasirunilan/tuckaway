import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";

import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { ENDED_WHY, FULL_TEXT, KEPT_STATUS, keptView, nowSavedText, waitingLines } from "@/lib/share/kept-words";
import { fileKey, MAX_AGE_MS, metaKey, recordKey, SHARE_CACHE } from "@/lib/share/store";
import { SYNC_END_TAG, SYNC_TAG } from "@/lib/share/worker/keep";

import { shareCheckHandler } from "../../scripts/share-check.mjs";
import { clientWithJar, type SessionUser, signIn } from "../db/app-session";
import { admin, createAccount, deleteAccount, keyOf, type TestUser } from "../db/helpers";
import { openedItem } from "../db/opened";
import { openStoredImage } from "../db/sealed-files";
import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A link or a note shared while the phone is offline is kept on the phone, and
// saved by itself later, once, and only into the account it was shared for
// (USE-404, decision 201, threat 282). The rules one by one are in
// src/lib/share/sw-kept.test.ts and store.test.ts; here the built app and its
// worker run in headless Chrome (./chrome.ts), with Chrome's own Background
// Sync, Cache Storage and page loads, and the server and database say what was
// saved.
//
// Each test has a phone of its own: a browsing context with the installed
// app's window on an Android phone, and a tab that rests on one of the app's
// icons, a page of the app's origin that runs none of its code. "Offline" is
// the worker's own connection: Chrome then holds Background Sync back, and
// starts the worker for it once the connection returns. The app is behind a
// pass-through on this computer, which notes each save that reaches it, and
// can hold a save's reply back, lose it, turn saves away, or answer nothing.
//
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const RESTING = "/icons/icon-192.png";
const NOTES = "/share/state/signed-out/";
const DAY = 24 * 3_600_000;
const LONG = 60_000;
/** The share worker that phones had before this one: what `pnpm build` wrote with USE-403, unchanged. A phone still has it on its first page after the update. It keeps no share, and answers that an account is signed in without writing it down. */
const OLDER_WORKER = readFileSync(new URL("../fixtures/share-worker-before-404.txt", import.meta.url), "utf8");
/** A cache that each worker removes as it takes over. */
const EARLIER_CACHE = "tuckaway-share-v0";
/** The headings that show: the worker's own page has one for each thing it may say. */
const HEADING = `[...document.querySelectorAll("h1")].filter((one) => one.checkVisibility({ visibilityProperty: true })).map((one) => one.textContent).join()`;
const says = (words: string) => `document.body.innerText.includes(${JSON.stringify(words)})`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const OFFLINE = keptView("offline");

let app: BuiltApp;
let front: Server;
let base: string;
let site: string;
let siteServer: Server;
let chrome: Chrome;
const accounts: string[] = [];
type Phone = { app: ChromeTab; rest: ChromeTab; user: SessionUser };
const phones: Phone[] = [];

/** The saves that reached the app: which item, and for whom. */
let saves: { id: string; account: string }[] = [];
/** How many saves were turned away before the app, or got no answer. */
let turnedAway = 0;
/** What becomes of a save's reply, or of the save. */
let savesAre: "answered" | "turned away" | "answered, and the reply is lost" = "answered";
/** While set, a save's reply waits for it. */
let held: Promise<void> | null = null;
/** Each look whether the connection works that the worker sent before a save (src/lib/share/worker/reach.ts): its cookies, and whether it is over. */
let looks: { cookie: string | null; over: boolean }[] = [];
/**
 * While true, neither a look nor a save gets an answer: as while Android still
 * holds the phone's network back. It ends with the answer to the first look
 * from the third on that comes while one before it still hangs. So a slow
 * computer makes it last longer, and changes nothing else.
 */
let heldBack = false;
/** Whether the app still has the older share worker. */
let older = false;
/** While set, today's share worker waits for it on its way to the phone. */
let update: Promise<void> | null = null;

function passThrough(to: URL) {
  return (incoming: IncomingMessage, outgoing: ServerResponse) => {
    if (older && incoming.url === "/sw.js") return void outgoing.writeHead(200, { "content-type": "application/javascript; charset=UTF-8", "cache-control": "public, max-age=0" }).end(OLDER_WORKER);
    const isSave = incoming.method === "POST" && incoming.url === "/api/capture";
    const isLook = incoming.method === "HEAD" && incoming.url === "/manifest.webmanifest";
    const endsIt = heldBack && isLook && looks.length >= 2 && looks.some(({ over }) => !over);
    if (isLook) {
      const look = { cookie: incoming.headers.cookie ?? null, over: false };
      looks.push(look);
      outgoing.on("close", () => (look.over = true));
    }
    if (heldBack && isSave) turnedAway += 1;
    if (heldBack && (isSave || isLook) && !endsIt) return;
    if (isSave && savesAre === "turned away") {
      turnedAway += 1;
      return void incoming.socket.destroy();
    }
    const lost = isSave && savesAre === "answered, and the reply is lost";
    const body: Buffer[] = [];
    if (isSave) {
      incoming.on("data", (chunk: Buffer) => body.push(chunk));
      incoming.on("end", () => saves.push({ id: (JSON.parse(Buffer.concat(body).toString()) as { id: string }).id, account: String(incoming.headers[PAGE_ACCOUNT_HEADER.toLowerCase()]) }));
    }
    const onward = request({ host: to.hostname, port: to.port, method: incoming.method, path: incoming.url, headers: incoming.headers }, (reply) => {
      if (lost) return void reply.resume().on("end", () => incoming.socket.destroy());
      const pass = () => {
        if (endsIt) heldBack = false;
        outgoing.writeHead(reply.statusCode ?? 502, reply.rawHeaders);
        reply.pipe(outgoing);
      };
      const wait = isSave ? held : incoming.url === "/sw.js" ? update : null;
      if (wait) void wait.then(pass);
      else pass();
    });
    onward.on("error", () => outgoing.destroy());
    incoming.pipe(onward);
  };
}

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  front = createServer(passThrough(new URL(app.base)));
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
  siteServer = createServer(shareCheckHandler(base));
  await new Promise<void>((resolve) => siteServer.listen(0, "127.0.0.1", resolve));
  site = `http://localhost:${(siteServer.address() as AddressInfo).port}`;
  chrome = await launchChrome();
}, 90_000);

afterEach(async () => {
  // Nothing may wait on a phone any more: Chrome would have it sent during another test.
  for (const { rest } of phones) {
    await rest.stopWorkers();
    await rest.run(`caches.delete(${JSON.stringify(SHARE_CACHE)}).then(() => true)`);
  }
  saves = [];
  turnedAway = 0;
  savesAre = "answered";
  looks = [];
  heldBack = false;
  held = null;
  older = false;
  update = null;
  for (const phone of phones.splice(0)) for (const tab of [phone.app, phone.rest]) await tab.send("Page.close").catch(() => {});
});

afterAll(async () => {
  await chrome?.close();
  await new Promise((resolve) => (front ? front.close(resolve) : resolve(undefined)));
  app?.stop();
  await new Promise((resolve) => (siteServer ? siteServer.close(resolve) : resolve(undefined)));
  for (const id of accounts) await deleteAccount(id);
  await sql.end();
});

async function newAccount(): Promise<TestUser> {
  const id = await createAccount(`share-offline-${randomUUID()}@example.test`);
  accounts.push(id);
  await keyOf(id);
  // "Don't analyze" by default, so no save queues a job.
  await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${id}, true)`;
  return { id } as TestUser;
}

const itemsOf = async (account: TestUser) => (await sql<{ id: string }[]>`select id from public.items where user_id = ${account.id} order by created_at, id`).map(({ id }) => id);

type Held = { signedIn: string | null; waiting: string[]; ended: Record<string, string | null>; note: unknown };

/** What of shares the phone keeps to be saved later, by their ids, and what became of the others. */
const KEEPS = `(async () => {
  const kept = { signedIn: null, waiting: [], ended: {}, note: null };
  if (!(await caches.has(${JSON.stringify(SHARE_CACHE)}))) return kept;
  const cache = await caches.open(${JSON.stringify(SHARE_CACHE)});
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    // The worker may be at work meanwhile.
    const stored = await (await cache.match(request))?.json();
    if (!stored) continue;
    if (path === "/share/state/account") kept.signedIn = stored.account;
    // One for each time the phone was emptied. The sign-in page adds them up.
    else if (path.startsWith(${JSON.stringify(NOTES)})) kept.note = { count: (kept.note?.count ?? 0) + stored.count, why: stored.why };
    else if (path.startsWith("/share/record/")) kept.ended[stored.id] = stored.state === "saved" ? "saved" : stored.cause;
    else if (stored.waitingSince !== undefined) kept.waiting.push(stored.id);
  }
  kept.waiting.sort();
  return kept;
})()`;
const keptOn = (phone: Phone) => phone.rest.run(KEEPS) as Promise<Held>;
/** Waits until the phone keeps exactly what `kept` says of each part it names. */
const keeps = (phone: Phone, kept: Partial<Held>) =>
  expect.poll(async () => Object.fromEntries(Object.entries(await keptOn(phone)).filter(([part]) => part in kept)), { timeout: 20_000, interval: 100 }).toEqual(kept);

/** Another session, of any account, in place of the one on this phone. */
async function signInOn(phone: Phone, account: TestUser) {
  phone.user = await signIn(account, { secure: true });
  await phone.rest.send("Network.clearBrowserCookies");
  await phone.rest.setCookies(base, phone.user.jar);
}

/** A phone on which `account` is signed in, with home open in the installed app's window: the first page there, unless `before` opens another. */
async function newPhone(account: TestUser, before?: (phone: Phone) => Promise<void>): Promise<Phone> {
  const rest = await chrome.newTab();
  await rest.load(`${base}${RESTING}`, `document.readyState === "complete"`);
  const phone: Phone = { rest, app: await rest.besideIt(), user: await signIn(account, { secure: true }) };
  phones.push(phone);
  await phone.app.actAsAndroidApp();
  await phone.app.bringToFront();
  await before?.(phone);
  await rest.setCookies(base, phone.user.jar);
  await phone.app.open(`${base}/`);
  await rest.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => found?.active?.state === "activated")`, "The share worker was not registered and active");
  await keeps(phone, { signedIn: account.id });
  return phone;
}

/** Shares `fields` into the app's window, as Chrome's share sheet does: a form that its own page posts. */
async function share(phone: Phone, fields: Record<string, string>) {
  await phone.app.run(`(() => {
    const form = document.createElement("form");
    form.method = "post";
    form.enctype = "multipart/form-data";
    form.action = "/share-target";
    for (const [name, value] of ${JSON.stringify(Object.entries(fields))}) form.append(Object.assign(document.createElement("input"), { type: "hidden", name, value }));
    document.body.append(form);
    form.submit();
  })()`);
}

const reaches = (tab: ChromeTab, heading: string) => tab.waitFor(`location.pathname === "/share" && (${HEADING}) === ${JSON.stringify(heading)}`, `The page did not say "${heading}"`);
const idIn = async (tab: ChromeTab) => String(await tab.run(`new URLSearchParams(location.search).get("id")`));

/** Shares a note while the phone is offline, and gives back its id once the phone says that it is kept. */
async function shareOffline(phone: Phone, fields: Record<string, string>): Promise<string> {
  await phone.rest.setWorkerOffline(true);
  await share(phone, fields);
  await reaches(phone.app, OFFLINE.heading);
  return idIn(phone.app);
}

/** Puts notes of `account` on the phone that wait since `at`, which Chrome knows nothing of: as when it has stopped trying. Gives back their ids. */
async function putWaiting(phone: Phone, account: TestUser, count = 1, at = Date.now()): Promise<string[]> {
  const ids = Array.from({ length: count }, () => randomUUID());
  const entries = ids.map((id) => [metaKey(id), { id, receivedAt: at, title: "", text: `A made-up note ${id}`, url: "", problem: null, fileType: null, fileSize: null, fileCount: 0, openedAt: at, autoSave: true, waitingSince: at, account: account.id, kind: "note" }]);
  await phone.rest.run(`caches.open(${JSON.stringify(SHARE_CACHE)}).then((cache) => Promise.all(${JSON.stringify(entries)}.map(([key, value]) => cache.put(key, Response.json(value))))).then(() => true)`);
  return ids.sort();
}

/** The names that Chrome is still to start the worker for, or is running it for now. */
const syncsOn = (phone: Phone) => phone.rest.run(`navigator.serviceWorker.getRegistration("/share").then((found) => found.sync.getTags())`) as Promise<string[]>;

/** What a page of the app asks as it loads, and nothing else that it does. */
const askToSend = (phone: Phone) => phone.rest.run(`navigator.serviceWorker.getRegistration("/share").then((found) => { found.active.postMessage({ type: "send" }); return true; })`);

describe("a share made while the phone is offline", () => {
  it("is kept at once, and saved by itself with its title when the phone is back online, with Tuckaway closed", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    const id = await shareOffline(phone, { title: "Share offline lantern", text: "https://share-offline.invalid/lantern" });
    expect(await phone.app.run(`document.querySelector("section:not([hidden])").innerText.split(/\\n+/)`)).toEqual([KEPT_STATUS, OFFLINE.heading, OFFLINE.paragraph]);
    // The page's own policy let its style and its script run, and nothing else.
    expect(await phone.app.run(`document.activeElement.tagName`)).toBe("H1");
    await keeps(phone, { waiting: [id], ended: {} });
    expect(saves).toEqual([]);
    // The page hears "kept" once Chrome has the first name: the second isn't waited for.
    await expect.poll(() => syncsOn(phone), { timeout: 20_000, interval: 100 }).toEqual([SYNC_TAG, SYNC_END_TAG]);

    await phone.app.send("Page.close");
    await phone.rest.setWorkerOffline(false);
    await keeps(phone, { waiting: [], ended: { [id]: "saved" } });
    // The second name's event ends a second after the first's, and nothing is left to try again.
    await expect.poll(() => syncsOn(phone), { timeout: 20_000, interval: 100 }).toEqual([]);
    expect(await itemsOf(account)).toEqual([id]);
    expect(await openedItem(id)).toMatchObject({ user_id: account.id, kind: "link", source_url: "https://share-offline.invalid/lantern", shared_title: "Share offline lantern", user_note: null });
    expect(saves).toEqual([{ id, account: account.id }]);
  }, LONG);

  // On Android Chrome can start the worker some seconds before a request of an app in the background gets through.
  it("is saved in Chrome's first try though the connection carries nothing at first, with Tuckaway closed", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    const id = await shareOffline(phone, { text: "A made-up note, sent once the connection works" });
    await phone.app.send("Page.close");
    heldBack = true;
    await phone.rest.setWorkerOffline(false);
    // With no look answered, a save would go all the same after 25 seconds. A look that waits for the one before to be given up never ends the silence.
    await expect.poll(() => saves.length + turnedAway, { timeout: 40_000, interval: 50 }).toBeGreaterThan(0);
    expect(turnedAway, "Saves sent before a look was answered").toBe(0);
    // Chrome's next try would be 5 minutes later.
    await keeps(phone, { waiting: [], ended: { [id]: "saved" } });
    expect(saves).toEqual([{ id, account: account.id }]);
    // However many it took, none had a cookie.
    expect(looks.filter(({ cookie }) => cookie !== null)).toEqual([]);
    expect(await itemsOf(account)).toEqual([id]);
  }, LONG);

  it("turns to Saved on the page left open, and home then has it", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    const id = await shareOffline(phone, { text: "A made-up note, kept with its page left open" });
    await phone.rest.setWorkerOffline(false);
    await reaches(phone.app, "Saved to Tuckaway");
    expect(await phone.app.run(says("kept with its page left open"))).toBe(true);
    expect(await idIn(phone.app)).toBe(id);
    await phone.app.open(`${base}/`);
    expect(await phone.app.run(says("kept with its page left open"))).toBe(true);
    expect(saves).toEqual([{ id, account: account.id }]);
  }, LONG);

  it("is kept too from the app's own share page, when the connection goes after that has loaded, and says there what became of it", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    // The page finds no connection. The worker does have one, but no save goes through.
    await phone.app.send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(Navigator.prototype, "onLine", { get: () => false });` });
    savesAre = "turned away";
    await share(phone, { text: "A made-up note, kept by the share page" });
    // Chrome has the worker try at once, and the page says so meanwhile.
    await expect.poll(() => turnedAway, { timeout: 20_000 }).toBeGreaterThan(0);
    await reaches(phone.app, OFFLINE.heading);
    // What was shared is there too, so it is the app's page and not the worker's.
    expect([await phone.app.run(says(KEPT_STATUS)), await phone.app.run(says("kept by the share page"))]).toEqual([true, true]);
    const id = await idIn(phone.app);
    await keeps(phone, { waiting: [id], ended: {} });
    await sleep(500);
    savesAre = "answered";
    await askToSend(phone);
    await reaches(phone.app, "Saved to Tuckaway");
    expect(await itemsOf(account)).toEqual([id]);
  }, LONG);

  it("is kept too after the first page since an update, with the worker from before in charge as that page asks", async () => {
    const account = await newAccount();
    let arrive = () => {};
    const phone = await newPhone(account, async ({ rest }) => {
      older = true;
      // As an earlier visit left it, with no page of today's app yet.
      await rest.run(`navigator.serviceWorker.register("/sw.js", { scope: "/share", updateViaCache: "none" }).then(() => true)`);
      await rest.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => found?.active?.state === "activated")`, "The older worker did not take over");
      await rest.run(`caches.open("${EARLIER_CACHE}").then(() => true)`);
      older = false;
      update = new Promise((resolve) => (arrive = resolve));
    });
    // Home has loaded and the account is remembered, and the older worker is still there.
    expect(await phone.rest.run(`caches.has("${EARLIER_CACHE}")`)).toBe(true);
    arrive();
    await phone.rest.waitFor(`caches.has("${EARLIER_CACHE}").then((there) => !there)`, "Today's worker did not take over");
    const id = await shareOffline(phone, { text: "A made-up note, just after an update" });
    await keeps(phone, { signedIn: account.id, waiting: [id], ended: {} });
  }, LONG);

  it("isn't kept once ten are, says why, and all ten are saved when the phone is back", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    const ten = await putWaiting(phone, account, 10);
    await phone.rest.setWorkerOffline(true);
    await share(phone, { text: "A made-up note, the eleventh" });
    await reaches(phone.app, "This wasn't saved");
    expect(await phone.app.run(says(FULL_TEXT))).toBe(true);
    expect(await phone.app.run(`document.querySelector("section:not([hidden]) a").textContent`)).toBe("Try again");
    const eleventh = await idIn(phone.app);
    await keeps(phone, { waiting: ten });
    await phone.rest.setWorkerOffline(false);
    await askToSend(phone);
    await keeps(phone, { waiting: [], ended: Object.fromEntries(ten.map((id) => [id, "saved"])) });
    expect((await itemsOf(account)).sort()).toEqual(ten);
    // It is still held, and asks: this look at it isn't the first.
    await phone.app.run(`document.querySelector("section:not([hidden]) a").click()`);
    await reaches(phone.app, "Save this to Tuckaway?");
    expect(await idIn(phone.app)).toBe(eleventh);
    expect(saves).toHaveLength(10);
  }, LONG);
});

// Threats 98 and 194: only what decision 187 lets the app save without asking.
describe("another website's share, while the phone is offline", () => {
  it.each<[string, "app" | "tab", string]>([
    ["through its own 307, in the app's window", "app", "b"],
    ["straight to Tuckaway, in a normal tab", "tab", "a"],
  ])("isn't kept: %s", async (_how, where, form) => {
    const account = await newAccount();
    const phone = await newPhone(account);
    const tab = where === "app" ? phone.app : await phone.rest.besideIt();
    await tab.bringToFront();
    await tab.load(`${site}/`, `document.getElementById(${JSON.stringify(form)}) !== null`);
    await phone.rest.setWorkerOffline(true);
    await tab.run(`document.getElementById(${JSON.stringify(form)}).submit()`);
    await reaches(tab, "This wasn't saved");
    // Past the 2 seconds in which the page waits for the worker's answer.
    await sleep(2_500);
    expect(await tab.run(HEADING)).toBe("This wasn't saved");
    expect(await tab.run(`document.querySelector("section:not([hidden])").dataset.state`)).toBe("not_kept");
    await keeps(phone, { waiting: [], ended: {} });
    await phone.rest.setWorkerOffline(false);
    await askToSend(phone);
    await sleep(1_000);
    expect(saves).toEqual([]);
    if (where === "tab") await tab.send("Page.close");
  }, LONG);
});

describe("shares that wait when Chrome has stopped trying", () => {
  it("are saved when Tuckaway is opened: home's notice goes as the items arrive, and it is said once", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    // Until home shows the notice, no save goes through.
    savesAre = "turned away";
    const two = await putWaiting(phone, account, 2);
    await phone.app.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.notices = []; window.linesSaid = [];
        (function drawn() {
          const notice = [...document.querySelectorAll("main p")].find((one) => /kept on this phone (isn't|aren't) saved yet$/.test(one.textContent))?.textContent ?? "";
          if (window.notices.at(-1) !== notice) window.notices.push(notice);
          for (const region of document.querySelectorAll('[role="status"]')) if (region.textContent && region.textContent !== window.linesSaid.at(-1)) window.linesSaid.push(region.textContent);
          requestAnimationFrame(drawn);
        })();`,
    });
    await phone.app.open(`${base}/`, { until: says(waitingLines(2).line1) });
    // The worker tries as home loads and can't: the notice stays as it is, in every frame.
    await sleep(1_500);
    expect(await phone.app.run("window.notices")).toEqual(["", waitingLines(2).line1]);
    await keeps(phone, { waiting: two });

    savesAre = "answered";
    await askToSend(phone);
    await phone.app.waitFor(`window.notices.at(-1) === ""`, "The notice did not go");
    await expect.poll(() => phone.app.run("window.linesSaid.at(-1)"), { timeout: 10_000, interval: 100 }).toBe(nowSavedText(2));
    for (const id of two) expect(await phone.app.run(says(id)), "home has the note").toBe(true);
    expect((await itemsOf(account)).sort()).toEqual(two);
    expect(saves.map(({ id }) => id).sort()).toEqual(two);
  }, LONG);

  it("are saved when the app is only brought to the front, as it was left, and no page loads: what is over goes then too", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    savesAre = "turned away";
    const [id] = await putWaiting(phone, account);
    await phone.app.open(`${base}/`, { until: says(waitingLines(1).line1) });
    await expect.poll(() => turnedAway, { timeout: 20_000 }).toBeGreaterThan(0);
    // Asked by that page, Chrome tries at once too. It has when the second name's event is over, and its next try is 5 minutes later.
    await expect.poll(() => syncsOn(phone), { timeout: 20_000, interval: 100 }).toEqual([SYNC_TAG]);
    await phone.app.run("window.sameDocument = true");
    await phone.rest.bringToFront();
    await phone.app.waitFor(`document.visibilityState === "hidden"`, "The app did not go behind");
    savesAre = "answered";
    await sleep(500);
    // Meanwhile the 24 hours of another have passed, and the time of a record.
    const [late] = await putWaiting(phone, account, 1, Date.now() - DAY - 1_000);
    const over = randomUUID();
    await phone.rest.run(`caches.open(${JSON.stringify(SHARE_CACHE)}).then((cache) => cache.put(${JSON.stringify(recordKey(over))}, Response.json(${JSON.stringify({ id: over, account: account.id, kind: "note", sharedAt: Date.now() - 8 * DAY, state: "ended", cause: "expired", until: Date.now() - 1_000, dismissed: false })}))).then(() => true)`);
    await keeps(phone, { waiting: [id, late].sort(), ended: { [over]: "expired" } });
    await phone.app.bringToFront();
    await phone.app.waitFor(`!${says(waitingLines(1).line1)} && ${says(id)}`, "Home did not get the note");
    await keeps(phone, { waiting: [], ended: { [id]: "saved", [late]: "expired" } });
    await phone.app.waitFor(says(ENDED_WHY.expired), "Home did not say why the other wasn't saved");
    expect(await phone.app.run("window.sameDocument")).toBe(true);
    expect(saves).toEqual([{ id, account: account.id }]);
  }, LONG);

  it("end after 24 hours, unsent, and home says so", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    const [id] = await putWaiting(phone, account, 1, Date.now() - DAY - 1_000);
    await phone.app.open(`${base}/`, { until: says(ENDED_WHY.expired) });
    await keeps(phone, { waiting: [], ended: { [id]: "expired" } });
    // A week from now, not from when it was shared.
    const until = Number(await phone.rest.run(`caches.open(${JSON.stringify(SHARE_CACHE)}).then((cache) => cache.match(${JSON.stringify(recordKey(id))})).then((record) => record.json()).then(({ until }) => until)`));
    expect(Math.abs(until - Date.now() - 7 * DAY)).toBeLessThan(LONG);
    expect(saves).toEqual([]);
    expect(await itemsOf(account)).toEqual([]);
  }, LONG);
});

// Seen again, a page also cleans what waits, and past its 10 minutes a share goes, also the one it shows itself. A link's
// or a note's words are in the page. A picture was read into the page's memory as it opened (`readEntry`), and is saved from there.
describe("a picture that waits for \"Save or Discard\"", () => {
  const [ACROSS, DOWN, CELL] = [8, 6, 200];
  /** Along the bottom edge, in a colour of its own: the last lines that a picture is read from. */
  const STRIP = 16;
  const HEIGHT = DOWN * CELL + STRIP;
  /** The colour of each square of the made-up picture, all different, and of the strip under them, its last row. */
  const colourOf = `((column, row) => (row === ${DOWN} ? [220, 220, 40] : [40 + 20 * column, 40 + 25 * row, 120]))`;

  it("is saved whole after more than 10 minutes, though the phone let go of it as its page was seen again", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    // An ordinary tab always asks.
    const tab = await phone.rest.besideIt();
    await tab.bringToFront();
    await tab.open(`${base}/`);
    // Squares of one colour with noise over them, so that the file is several megabytes, as a photo is.
    const size = await tab.run(`(async () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: ${ACROSS * CELL}, height: ${HEIGHT} });
      const context = canvas.getContext("2d");
      const pixels = context.createImageData(canvas.width, canvas.height);
      for (let at = 0; at < pixels.data.length; at += 4) {
        const x = (at / 4) % canvas.width, y = Math.floor(at / 4 / canvas.width);
        const colour = ${colourOf}(Math.floor(x / ${CELL}), Math.floor(y / ${CELL}));
        for (let part = 0; part < 3; part += 1) pixels.data[at + part] = colour[part] + Math.floor(Math.random() * 32) - 16;
        pixels.data[at + 3] = 255;
      }
      context.putImageData(pixels, 0, 0);
      window.picture = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      return window.picture.size;
    })()`);
    expect(size).toBeGreaterThan(3_000_000);
    await tab.run(`(() => {
      const form = Object.assign(document.createElement("form"), { method: "post", enctype: "multipart/form-data", action: "/share-target" });
      const chosen = new DataTransfer();
      chosen.items.add(new File([window.picture], "made-up.png", { type: "image/png" }));
      form.append(Object.assign(document.createElement("input"), { type: "file", name: "file", files: chosen.files }));
      document.body.append(form);
      form.submit();
    })()`);
    await reaches(tab, "Save this to Tuckaway?");
    const id = await idIn(tab);
    const stored = () => phone.rest.run(`caches.open(${JSON.stringify(SHARE_CACHE)}).then((cache) => cache.keys()).then((keys) => keys.map(({ url }) => new URL(url).pathname).filter((path) => path.includes(${JSON.stringify(id)})).sort())`);
    expect(await stored()).toEqual([fileKey(id), metaKey(id)].sort());

    await phone.rest.bringToFront();
    await tab.waitFor(`document.visibilityState === "hidden"`, "The page did not go behind");
    await phone.rest.run(`caches.open(${JSON.stringify(SHARE_CACHE)}).then(async (cache) => {
      const described = await (await cache.match(${JSON.stringify(metaKey(id))})).json();
      await cache.put(${JSON.stringify(metaKey(id))}, Response.json({ ...described, receivedAt: Date.now() - ${MAX_AGE_MS + 60_000} }));
      return true;
    })`);
    await sleep(500);
    expect(await stored()).toEqual([fileKey(id), metaKey(id)].sort());
    await tab.bringToFront();
    await expect.poll(stored, { timeout: 10_000, interval: 100 }).toEqual([]);
    expect(await tab.run(HEADING)).toBe("Save this to Tuckaway?");

    await tab.run(`[...document.querySelectorAll("button")].find((one) => one.textContent.trim() === "Save").click()`);
    await reaches(tab, "Saved to Tuckaway");
    const { data: item } = await admin.from("items").select("user_id, kind, file_path").eq("id", id).single();
    expect(item).toMatchObject({ user_id: account.id, kind: "image" });
    const { data: file } = await admin.storage.from("items").download(item!.file_path);
    const saved = await openStoredImage(account.id, id, new Uint8Array(await file!.arrayBuffer()));
    // Every square of it is there, and the strip, each in its colour.
    const seen = await phone.rest.run(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(saved.toString("base64"))}), (one) => one.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes]));
      const context = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height }).getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const wrong = [];
      for (let row = 0; row <= ${DOWN}; row += 1) for (let column = 0; column < ${ACROSS}; column += 1) {
        const { data } = context.getImageData(column * ${CELL}, row * ${CELL}, ${CELL}, row === ${DOWN} ? ${STRIP} : ${CELL});
        const mean = [0, 1, 2].map((part) => data.reduce((sum, value, at) => (at % 4 === part ? sum + value : sum), 0) / (data.length / 4));
        if (${colourOf}(column, row).some((value, part) => Math.abs(value - mean[part]) > 6)) wrong.push([column, row, ...mean.map(Math.round)]);
      }
      return { width: bitmap.width, height: bitmap.height, wrong };
    })()`);
    expect(seen).toEqual({ width: ACROSS * CELL, height: HEIGHT, wrong: [] });
    await tab.send("Page.close");
  }, LONG);
});

describe("exactly once:", () => {
  it("a save whose reply is lost is sent again with the same id, and is one item", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    savesAre = "answered, and the reply is lost";
    const [id] = await putWaiting(phone, account);
    await askToSend(phone);
    await expect.poll(() => itemsOf(account), { timeout: 20_000 }).toEqual([id]);
    await keeps(phone, { waiting: [id], ended: {} });
    savesAre = "answered";
    await sleep(500);
    await askToSend(phone);
    await keeps(phone, { waiting: [], ended: { [id]: "saved" } });
    expect(await itemsOf(account)).toEqual([id]);
    expect(new Set(saves.map((save) => save.id))).toEqual(new Set([id]));
  }, LONG);

  it("one that was saved, and its item deleted before the phone heard, doesn't come back", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    savesAre = "answered, and the reply is lost";
    const [id] = await putWaiting(phone, account);
    await askToSend(phone);
    await expect.poll(() => itemsOf(account), { timeout: 20_000 }).toEqual([id]);
    // From another device, as the app does it.
    expect(await clientWithJar(phone.user.jar, phone.user.cookieOptions).rpc("delete_item", { p_item_id: id })).toMatchObject({ data: "deleted", error: null });
    savesAre = "answered";
    await sleep(500);
    await askToSend(phone);
    await keeps(phone, { waiting: [], ended: { [id]: "deleted" } });
    expect(await itemsOf(account)).toEqual([]);
    await phone.app.open(`${base}/`);
    expect(await phone.app.run(`[location.pathname, ${says("wasn't saved")}]`)).toEqual(["/", false]);
  }, LONG);

  it("the connection returns, and Tuckaway and the share's own page are opened, at the same moment", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    const id = await shareOffline(phone, { text: "A made-up note, saved from three sides" });
    const beside = await phone.rest.besideIt();
    // The share page draws nothing while its tab is behind another.
    await phone.app.bringToFront();
    await Promise.all([phone.rest.setWorkerOffline(false), beside.open(`${base}/`), phone.app.open(`${base}/share?id=${id}`)]);
    await reaches(phone.app, "Saved to Tuckaway");
    // Seen again, Tuckaway asks once more.
    await beside.bringToFront();
    await sleep(1_000);
    expect(saves).toEqual([{ id, account: account.id }]);
    expect(await itemsOf(account)).toEqual([id]);
    await beside.send("Page.close");
  }, LONG);
});

describe("only into the account it was shared for:", () => {
  it("it waits while a session has run out, and is saved once the same person signs in again", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    const [id] = await putWaiting(phone, account);
    await phone.rest.send("Network.clearBrowserCookies");
    await phone.app.open(`${base}/`);
    expect(await phone.app.run("location.pathname")).toBe("/sign-in");
    await sleep(1_500);
    await keeps(phone, { waiting: [id], ended: {}, note: null });
    expect(await itemsOf(account)).toEqual([]);
    await signInOn(phone, account);
    await phone.app.open(`${base}/`);
    await keeps(phone, { waiting: [], ended: { [id]: "saved" } });
    expect(await itemsOf(account)).toEqual([id]);
  }, LONG);

  it("it ends when another account signs in, is in neither, and its own person is told", async () => {
    const [alice, bob] = [await newAccount(), await newAccount()];
    const phone = await newPhone(alice);
    const [id] = await putWaiting(phone, alice);
    await signInOn(phone, bob);
    await phone.app.open(`${base}/`);
    await keeps(phone, { signedIn: bob.id, waiting: [], ended: { [id]: "account_changed" } });
    await askToSend(phone);
    await sleep(1_000);
    expect([await itemsOf(alice), await itemsOf(bob)]).toEqual([[], []]);
    expect(await phone.app.run(`[location.pathname, ${says("wasn't saved")}]`)).toEqual(["/", false]);
    await signInOn(phone, alice);
    await phone.app.open(`${base}/`, { until: says(ENDED_WHY.account_changed) });
  }, LONG);

  it("a page left open from the account before, asleep since, doesn't change whom the phone counts as signed in when it is seen again: what waits then is saved for that person", async () => {
    const [alice, bob] = [await newAccount(), await newAccount()];
    const phone = await newPhone(alice);
    const beside = await phone.rest.besideIt();
    await beside.bringToFront();
    await phone.app.waitFor(`document.visibilityState === "hidden"`, "The app did not go behind");
    await phone.app.run("window.sameDocument = true");
    // Awake, it would load itself again as Bob signs in, before anyone sees it.
    await phone.app.send("Page.setWebLifecycleState", { state: "frozen" });
    const [hers] = await putWaiting(phone, alice);
    await signInOn(phone, bob);
    await beside.open(`${base}/`);
    await keeps(phone, { signedIn: bob.id, waiting: [], ended: { [hers]: "account_changed" } });

    // Should the page beside it ask, or Chrome try for it, only now, that saves nothing.
    savesAre = "turned away";
    const [his] = await putWaiting(phone, bob);
    await sleep(1_000);
    await keeps(phone, { waiting: [his] });
    // The server may have refused hers before it was ended.
    const before = saves.length;
    // Woken, it asks whether it is still signed in. Chrome holds that, so the page stays as it was left.
    await phone.app.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/session*" }] });
    savesAre = "answered";
    await phone.app.send("Page.setWebLifecycleState", { state: "active" });
    await phone.app.bringToFront();
    await keeps(phone, { signedIn: bob.id, waiting: [], ended: { [hers]: "account_changed", [his]: "saved" } });
    expect(await phone.app.run("[window.sameDocument, document.visibilityState]")).toEqual([true, "visible"]);
    expect(saves.slice(before)).toEqual([{ id: his, account: bob.id }]);
    expect([await itemsOf(alice), await itemsOf(bob)]).toEqual([[], [his]]);
    await beside.send("Page.close");
  }, LONG);

  it("the server refuses it when the phone doesn't know yet that another account is signed in", async () => {
    const [alice, bob] = [await newAccount(), await newAccount()];
    const phone = await newPhone(alice);
    const [id] = await putWaiting(phone, alice);
    await phone.app.load(`${base}${RESTING}`, `document.readyState === "complete"`);
    await signInOn(phone, bob);
    await askToSend(phone);
    await keeps(phone, { signedIn: alice.id, waiting: [], ended: { [id]: "account_changed" } });
    expect(saves).toEqual([{ id, account: alice.id }]);
    expect([await itemsOf(alice), await itemsOf(bob)]).toEqual([[], []]);
  }, LONG);

  it("a session ended from elsewhere, found by the save itself with no page open, empties the phone", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    await phone.app.send("Page.close");
    const [id] = await putWaiting(phone, account);
    const other = await signIn(account, { secure: true });
    const { error } = await clientWithJar(other.jar, other.cookieOptions).auth.signOut({ scope: "global" });
    expect(error).toBeNull();
    await askToSend(phone);
    await keeps(phone, { signedIn: null, waiting: [], ended: {}, note: { count: 1, why: "ended" } });
    expect(await itemsOf(account)).toEqual([]);
    expect(id).toBeTruthy();
  }, LONG);

  it("a sign-out while one is on its way leaves nothing on the phone, and nothing is saved after it", async () => {
    const account = await newAccount();
    const phone = await newPhone(account);
    let letGo = () => {};
    held = new Promise((resolve) => (letGo = resolve));
    const two = await putWaiting(phone, account, 2);
    await phone.app.open(`${base}/settings`);
    await expect.poll(() => saves.length, { timeout: 20_000, interval: 50 }).toBe(1);
    await phone.app.run(`[...document.querySelectorAll("button")].find((one) => one.textContent.trim() === "Sign out").click()`);
    await phone.app.waitFor(`location.pathname === "/sign-in" && ${says("kept on this phone")}`, "The sign-in page did not say that shares were removed");
    await keeps(phone, { signedIn: null, waiting: [], ended: {}, note: null });
    letGo();
    held = null;
    await sleep(1_500);
    expect(await keptOn(phone)).toEqual({ signedIn: null, waiting: [], ended: {}, note: null });
    // The one whose save had reached the server before the press, and never the other.
    expect(await itemsOf(account)).toEqual([saves[0].id]);
    expect(two).toContain(saves[0].id);
    await askToSend(phone);
    await sleep(500);
    expect(saves).toHaveLength(1);
  }, LONG);
});
