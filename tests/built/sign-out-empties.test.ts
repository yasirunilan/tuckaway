import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { isChunkLike } from "@supabase/ssr";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";

import { BUSY_HEADING, BUSY_SIGN_OUT } from "@/lib/auth/busy-words";
import { markerNames } from "@/lib/auth/marker-cookies";
import { recordOf } from "@/lib/import/manifest";
import { entryFor, newBatch } from "@/lib/import/state";
import { fileKey, metaKey, SHARE_CACHE } from "@/lib/share/inbox";
import { sessionCookieOptions } from "@/lib/supabase/cookie-options";

import { clientWithJar, signIn } from "../db/app-session";
import { admin, createAccount, deleteAccount, type TestUser } from "../db/helpers";
import { totp } from "../db/totp";
import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { expired } from "./expired-session";
import { startBuiltApp, type BuiltApp, type SignInGate } from "./start-app";

// Signing out empties what this phone keeps for the account, at once, even
// when Tuckaway is closed straight after and when the share worker wasn't
// running; another account signing in does too; and nothing else does
// (USE-389, threats 99, 100, 106 and 185).
//
// The built app runs in headless Chrome (./chrome.ts) with its share worker.
// Each test gets a phone of its own: a browsing context with its own cookies,
// storage and worker, one tab for the app, and one that rests on one of the
// app's icons. The icon is a page of the app's origin that runs none of its
// code and never reaches the proxy, so what the phone keeps is put there and
// read from it with no page of the app acting on it.
//
// The tests put made-up shares in the worker's cache, as src/lib/share/store.ts
// describes them. The one that waits is a picture, which this version keeps
// waiting: a link or a note would be saved as soon as a page of the app loads
// (tests/built/share-offline.test.ts). The app keeps nothing from home for
// later yet, so that is made up too. The import records are the app's own.
//
// "Closed straight after": the app's tab may not load the sign-in page, which
// Chrome holds back, and is closed as soon as the phone has the reply that
// signs it out.
//
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium
// (README, "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const SESSION = sessionCookieOptions(true).name!;
const [ENDED, DELETED] = markerNames(true);
const RESTING = "/icons/icon-192.png";
/** What a sign-out leaves for the sign-in page to say. */
const NOTES = "/share/state/signed-out/";
const PAGE_TEXT = "(document.body?.innerText ?? '')";
// In everything made up that is kept, so a page that showed any of it would hold it.
const WORDS = "MADE-UP-KEPT-389";
const LONG = 90_000;

let app: BuiltApp & { gate: SignInGate };
let base: string;
let otherSite: Server;
let chrome: Chrome;
const accounts: string[] = [];

type Account = TestUser & { email: string };
type Phone = { app: ChromeTab; rest: ChromeTab };
const phones: Phone[] = [];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const says = (words: string) => `${PAGE_TEXT}.includes(${JSON.stringify(words)})`;
/** The first button or link whose whole text is `label`, inside `within`. */
const named = (label: string, within = "document") => `[...${within}.querySelectorAll("button, a")].find((one) => one.textContent.trim() === ${JSON.stringify(label)})`;

async function newAccount(name: string): Promise<Account> {
  const email = `${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  accounts.push(id);
  return { id, email } as Account;
}

beforeAll(async () => {
  app = await startBuiltApp(
    { CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey, GOOGLE_SIGN_IN: "on" },
    { signInGate: true },
  );
  base = app.base;
  otherSite = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Another site</title><p>Another site"));
  await new Promise<void>((resolve) => otherSite.listen(0, "127.0.0.1", resolve));
  chrome = await launchChrome();
}, 90_000);

afterEach(async () => {
  app?.gate.open();
  for (const phone of phones.splice(0)) for (const tab of [phone.app, phone.rest]) await tab.send("Page.close").catch(() => {});
});

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  await new Promise((resolve) => (otherSite ? otherSite.close(resolve) : resolve(undefined)));
  for (const id of accounts) await deleteAccount(id);
  await sql.end();
});

/** Deletes the phone's session cookies, as their time running out does. */
async function dropSession({ rest }: Phone) {
  const { cookies } = await rest.send<{ cookies: { name: string }[] }>("Network.getCookies", { urls: [`${base}/`] });
  for (const { name } of cookies) if (isChunkLike(name, SESSION)) await rest.send("Network.deleteCookies", { name, url: `${base}/` });
}

/** Puts a session of its own for `account` in the phone's cookies, with no page loaded. */
async function signInOn(phone: Phone, account: TestUser) {
  const { jar } = await signIn(account, { secure: true });
  await dropSession(phone);
  await phone.rest.setCookies(base, jar);
  return jar;
}

const WATCHING = `navigator.serviceWorker.getRegistration("/share").then(async (found) => found?.active?.state === "activated" ? (await found.cookies.getSubscriptions()).map(({ name }) => name).sort() : null)`;

/** A new phone with `account` signed in, `path` open in the app's tab, and the share worker watching the two marker cookies. */
async function newPhone(account: TestUser, path = "/"): Promise<Phone> {
  const rest = await chrome.newTab();
  await rest.load(`${base}${RESTING}`, `document.readyState === "complete"`);
  const phone: Phone = { rest, app: await rest.besideIt() };
  phones.push(phone);
  await signInOn(phone, account);
  await phone.app.bringToFront();
  await phone.app.open(`${base}${path}`);
  await expect.poll(() => rest.run(WATCHING), { timeout: 20_000, interval: 250 }).toEqual([ENDED, DELETED].sort());
  return phone;
}

type Kept = { shares: string[]; files: number; records: string[]; home: string[]; signedIn: string | null; asking: number; imports: string[] };
const NOTHING: Kept = { shares: [], files: 0, records: [], home: [], signedIn: null, asking: 0, imports: [] };

const OPEN_IMPORTS = `new Promise((resolve, reject) => {
  const opening = indexedDB.open("tuckaway-imports", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore("imports", { keyPath: "importId" });
  opening.onsuccess = () => resolve(opening.result);
  opening.onerror = () => reject(opening.error);
})`;

/** What the phone keeps: whose each thing is, and how many there are. Never what is in it. */
const KEPT = `(async () => {
  const kept = ${JSON.stringify(NOTHING)};
  if (await caches.has(${JSON.stringify(SHARE_CACHE)})) {
    const cache = await caches.open(${JSON.stringify(SHARE_CACHE)});
    for (const request of await cache.keys()) {
      const reply = await cache.match(request);
      // The worker may be emptying the cache meanwhile.
      if (!reply) continue;
      const path = new URL(request.url).pathname;
      if (path === "/share/state/account") kept.signedIn = (await reply.json()).account;
      else if (path.startsWith("/share/record/")) kept.records.push((await reply.json()).account);
      else if (path.startsWith("/share/home/")) kept.home.push(reply.headers.get("x-tuckaway-account"));
      else if (path.endsWith("/file")) kept.files += 1;
      else if (path.endsWith("/meta")) {
        const share = await reply.json();
        if (share.waitingSince === undefined) kept.asking += 1;
        else kept.shares.push(share.account);
      }
    }
  }
  const db = await ${OPEN_IMPORTS};
  const all = await new Promise((resolve, reject) => {
    const asking = db.transaction("imports").objectStore("imports").getAll();
    asking.onsuccess = () => resolve(asking.result);
    asking.onerror = () => reject(asking.error);
  });
  db.close();
  kept.imports = all.map((record) => record.account);
  for (const list of Object.values(kept)) if (Array.isArray(list)) list.sort();
  return kept;
})()`;

const keptOn = (phone: Phone) => phone.rest.run(KEPT) as Promise<Kept>;

/** Waits until the phone keeps exactly `kept`. */
const keepsOnly = (phone: Phone, kept: Partial<Kept>) => expect.poll(() => keptOn(phone), { timeout: 20_000, interval: 250 }).toEqual({ ...NOTHING, ...kept });

/**
 * Checks that the phone still keeps exactly `kept`, once whatever has just
 * happened has had its time: a while for the browser to tell the worker, and
 * then the worker's answer to a request that comes after it in its queue, and
 * that changes nothing: to dismiss the line of a share there never was.
 */
async function stillKeeps(phone: Phone, kept: Kept) {
  await sleep(1_500);
  const answered = await phone.rest.run(`navigator.serviceWorker.getRegistration("/share").then((found) => new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (event) => resolve(event.data);
    setTimeout(resolve, 10_000, "no answer");
    found.active.postMessage({ type: "dismiss", id: ${JSON.stringify(randomUUID())} }, [port2]);
  }))`);
  expect(answered).toBe(true);
  expect(await keptOn(phone)).toEqual(kept);
}

/** The record of one of `account`'s shares, which holds nothing that was shared. */
function recordEntry(account: TestUser): Entry {
  const id = randomUUID();
  return { key: `/share/record/${id}`, body: JSON.stringify({ id, account: account.id, kind: "note", sharedAt: Date.now(), state: "ended", cause: "refused", until: Date.now() + 7 * 24 * 3_600_000, dismissed: false }) };
}

type Entry = { key: string; body: string; headers?: Record<string, string> };

async function put(phone: Phone, entries: Entry[], records: object[] = []) {
  await phone.rest.run(`(async () => {
    const cache = await caches.open(${JSON.stringify(SHARE_CACHE)});
    for (const { key, body, headers } of ${JSON.stringify(entries)}) await cache.put(key, new Response(body, { headers }));
    const db = await ${OPEN_IMPORTS};
    const writing = db.transaction("imports", "readwrite");
    for (const record of ${JSON.stringify(records)}) writing.objectStore("imports").put(record);
    await new Promise((resolve, reject) => { writing.oncomplete = resolve; writing.onerror = () => reject(writing.error); });
    db.close();
  })()`);
}

/**
 * Puts one of everything that is kept for `account` on the phone, and a share
 * that waits for "Save or Discard", which names no account. Returns all that
 * the phone keeps then, and the kept share's id.
 */
async function keepFor(phone: Phone, account: TestUser): Promise<{ kept: Kept; share: string }> {
  const before = await keptOn(phone);
  const share = randomUUID();
  const asking = randomUUID();
  const now = Date.now();
  const described = { receivedAt: now, title: WORDS, text: `${WORDS} text`, url: "", problem: null, fileType: null, fileSize: null, fileCount: 0 };
  const batch = newBatch(randomUUID(), false, now, [entryFor({ name: `${WORDS}.png`, size: 10, lastModified: now }, randomUUID())]);
  await put(
    phone,
    [
      { key: "/share/state/account", body: JSON.stringify({ account: account.id }) },
      { key: metaKey(share), body: JSON.stringify({ ...described, id: share, fileType: "image/png", fileSize: 1, fileCount: 1, account: account.id, kind: "image", waitingSince: now }) },
      { key: fileKey(share), body: `${WORDS} file` },
      { key: metaKey(asking), body: JSON.stringify({ ...described, id: asking }) },
      { key: `/share/home/${randomUUID()}/item`, body: JSON.stringify({ text: `${WORDS} from home` }), headers: { "x-tuckaway-until": String(now + 3_600_000), "x-tuckaway-account": account.id } },
      recordEntry(account),
    ],
    [recordOf(account.id, batch, now)],
  );
  const plus = (list: string[]) => [...list, account.id].sort();
  const kept: Kept = {
    shares: plus(before.shares),
    files: before.files + 1,
    records: plus(before.records),
    home: plus(before.home),
    signedIn: account.id,
    asking: before.asking + 1,
    imports: plus(before.imports),
  };
  expect(await keptOn(phone)).toEqual(kept);
  return { kept, share };
}

/** "Sign out everywhere" on another device: every session of the account ends. */
async function endEverywhere(account: TestUser) {
  const other = await signIn(account, { secure: true });
  const { error } = await clientWithJar(other.jar, other.cookieOptions).auth.signOut({ scope: "global" });
  if (error) throw new Error(`end every session: status ${error.status}`);
}

/** The code that was just emailed to the account can't be read here, so a new one takes its place. */
async function newCodeFor(account: Account): Promise<string> {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email: account.email });
  if (error || !data.properties?.email_otp) throw new Error(`new code: status ${error?.status}`);
  return data.properties.email_otp;
}

/** As a minute after the account's last code: another may be asked for. */
const minuteLater = (account: TestUser) => sql`update auth.users set recovery_sent_at = now() - interval '2 minutes' where id = ${account.id}`;

async function type(tab: ChromeTab, id: string, words: string) {
  await tab.waitFor(`document.getElementById(${JSON.stringify(id)}) !== null`, `The page had no field ${id}`);
  await tab.run(`(() => { const field = document.getElementById(${JSON.stringify(id)}); field.focus(); field.select(); })()`);
  await tab.send("Input.insertText", { text: words });
}

async function press(tab: ChromeTab, label: string, within?: string) {
  await tab.waitFor(`${named(label, within)} !== undefined`, `The page had no "${label}"`);
  await tab.run(`${named(label, within)}.click()`);
}

/** As when this tab comes back to the front: the page asks whether it is still signed in. */
const comeBack = (tab: ChromeTab) => tab.run(`document.dispatchEvent(new Event("visibilitychange"))`);

/** What the sign-in page says of the two of `keepFor`'s that will never be saved: the share that waited, and the one that couldn't be. */
const REMOVED = "2 shares kept on this phone weren't saved, and were removed when you were signed out.";
const AGAIN = "If you still want them, share them again after you sign in.";

/** `line`: how the sign-in page's notice begins. `note`: why the note that the worker leaves says the session is over, and `removed`, what the page makes of it. */
type Ending = { path: string; act: (phone: Phone, account: Account) => Promise<void>; marker: readonly [string, string]; line: string | null; note: string | null; removed: string };

async function askForDeletion({ app: tab }: Phone, account: Account) {
  await minuteLater(account);
  await press(tab, "Email me a code");
  await tab.waitFor(`document.getElementById("delete-code") !== null`, "The delete page did not ask for the code");
  await type(tab, "delete-code", await newCodeFor(account));
}

const ENDINGS: Record<string, Ending> = {
  "Sign out": {
    path: "/settings",
    act: ({ app: tab }) => press(tab, "Sign out"),
    marker: [ENDED, "out"],
    line: null,
    note: "signed_out",
    removed: `${REMOVED} ${AGAIN}`,
  },
  "Sign out everywhere": {
    path: "/settings",
    async act({ app: tab }) {
      await press(tab, "Sign out everywhere");
      await press(tab, "Sign out everywhere", `document.querySelector("dialog[open]")`);
    },
    marker: [ENDED, "out"],
    line: "Signed out on every device.",
    note: "signed_out",
    removed: `${REMOVED} ${AGAIN}`,
  },
  "the page finding its session ended from elsewhere": {
    path: "/",
    async act({ app: tab }, account) {
      await endEverywhere(account);
      await comeBack(tab);
    },
    marker: [ENDED, "1"],
    line: "You were signed out on this device.",
    note: "ended",
    removed: `${REMOVED} ${AGAIN}`,
  },
  "the page finding its account stopped": {
    path: "/",
    async act({ app: tab }, account) {
      await sql`select private.stop_account(${account.email})`;
      await comeBack(tab);
    },
    marker: [ENDED, "stopped"],
    line: "This account can't sign in.",
    note: "stopped",
    removed: REMOVED,
  },
  "deleting the account": {
    path: "/delete-account",
    async act(phone, account) {
      await askForDeletion(phone, account);
      await press(phone.app, "Delete account");
    },
    marker: [DELETED, "1"],
    line: "Your account is deleted.",
    note: null,
    removed: "",
  },
  "deleting the account, with the reply lost": {
    path: "/delete-account",
    async act(phone, account) {
      await askForDeletion(phone, account);
      // As this phone sees it: the request went, the account is deleted, and the connection was lost before the reply.
      await phone.app.run(`(() => { const send = window.fetch; window.fetch = (input, init) => new Headers(init?.headers).has("next-action") ? Promise.reject(new TypeError("Failed to fetch")) : send(input, init); })()`);
      await deleteAccount(account.id);
      await press(phone.app, "Delete account");
    },
    marker: [DELETED, "unconfirmed"],
    line: "You're signed out.",
    note: null,
    removed: "",
  },
};

const hasMarker = ([name, value]: readonly [string, string]) => `document.cookie.split("; ").includes(${JSON.stringify(`${name}=${value}`)})`;
const NO_MARKER = `![${JSON.stringify(ENDED)}, ${JSON.stringify(DELETED)}].some((name) => document.cookie.includes(name))`;

/** Holds the sign-in page back in the app's tab, runs `act`, and closes the tab as soon as the phone has the marker. */
async function closedStraightAfter(phone: Phone, marker: readonly [string, string], act: () => Promise<void>) {
  await phone.app.send("Fetch.enable", { patterns: [{ urlPattern: `${base}/sign-in*`, resourceType: "Document" }] });
  await act();
  await phone.rest.waitFor(hasMarker(marker), "The phone was not signed out");
  await phone.app.send("Page.close");
  // The sign-in page deletes the marker, so it never ran.
  expect(await phone.rest.run(hasMarker(marker))).toBe(true);
}

/** What the notes for the sign-in page say together: their counts added up and the strongest reason, as that page reads them (`takeNote`). They stay. */
const noteOn = (phone: Phone) =>
  phone.rest.run(`(async () => {
    const cache = await caches.open(${JSON.stringify(SHARE_CACHE)});
    const requests = (await cache.keys()).filter(({ url }) => new URL(url).pathname.startsWith(${JSON.stringify(NOTES)}));
    const notes = (await Promise.all(requests.map(async (request) => (await cache.match(request))?.json()))).filter(Boolean);
    if (notes.length === 0) return null;
    return { count: notes.reduce((sum, { count }) => sum + count, 0), why: ["stopped", "ended", "signed_out"].find((why) => notes.some((note) => note.why === why)) };
  })()`);

/** The sign-in page's two regions: the notice, and what was removed. */
const TOLD = `[...document.querySelectorAll('main [role="status"]')].slice(0, 2).map((region) => region.innerText.trim())`;

describe("everything kept for an account is gone after", () => {
  it.each(Object.entries(ENDINGS))("%s, and another account's record stays", async (_name, { path, act, line, removed }) => {
    const [account, another] = [await newAccount("empties"), await newAccount("empties-another")];
    const phone = await newPhone(account, path);
    await keepFor(phone, account);
    await put(phone, [recordEntry(another)]);
    await act(phone, account);
    await phone.app.waitFor(`location.pathname === "/sign-in" && document.querySelector("h1")?.textContent === "Sign in"`, "The sign-in page did not load");
    // The share that waited for "Save or Discard" goes here, as it always has.
    await keepsOnly(phone, { records: [another.id] });
    // The page's words are as before, and the markers are gone, so they clear nothing later.
    await phone.rest.waitFor(NO_MARKER, "The sign-in page did not delete the marker");
    const status = `document.querySelector("form")?.parentElement.querySelector('[role="status"]')?.innerText ?? null`;
    if (line === null) expect(await phone.app.run(status)).toBe("");
    else await phone.app.waitFor(`(${status})?.startsWith(${JSON.stringify(line)}) === true`, `The sign-in page did not say "${line}"`);
    // How many weren't saved is said with it, once.
    await expect.poll(() => phone.app.run(`(${TOLD})[1]`), { timeout: 20_000, interval: 100 }).toBe(removed);
    expect(await noteOn(phone)).toBeNull();
  }, LONG);

  it.each(Object.entries(ENDINGS))("%s, with the worker not running and Tuckaway closed straight after", async (_name, { path, act, marker, note }) => {
    const [account, another] = [await newAccount("empties"), await newAccount("empties-another")];
    const phone = await newPhone(account, path);
    await keepFor(phone, account);
    await put(phone, [recordEntry(another)]);
    await phone.rest.stopWorkers();
    await closedStraightAfter(phone, marker, () => act(phone, account));
    // The sign-in page never loaded, and it is what clears a share that waits for "Save or Discard".
    await keepsOnly(phone, { records: [another.id], asking: 1 });
    // For the sign-in page, whenever it is opened.
    expect(await noteOn(phone)).toEqual(note && { count: 2, why: note });
  }, LONG);

  it("Sign out, closed straight after, in a browser whose worker can't watch the cookies", async () => {
    const account = await newAccount("empties");
    const phone = await newPhone(account, "/settings");
    await keepFor(phone, account);
    await unsubscribe(phone);
    // The page sees such a browser too, where a service worker has no cookies to ask for.
    await phone.app.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete ServiceWorkerRegistration.prototype.cookies;" });
    await phone.app.open(`${base}/settings`);
    expect(await phone.app.run(`"cookies" in ServiceWorkerRegistration.prototype`)).toBe(false);
    await phone.rest.stopWorkers();
    await closedStraightAfter(phone, [ENDED, "out"], () => press(phone.app, "Sign out"));
    await keepsOnly(phone, { asking: 1 });
  }, LONG);

  // Another tab found the session ended and has the marker; this page was drawn just before, from a token that is still good.
  it("a page drawn for a session with another tab's marker there, which it then deletes, in such a browser", async () => {
    const account = await newAccount("empties");
    const phone = await newPhone(account);
    await keepFor(phone, account);
    await unsubscribe(phone);
    await phone.rest.run(`void (document.cookie = ${JSON.stringify(`${ENDED}=1; Path=/; Max-Age=600; SameSite=Lax; Secure`)})`);
    expect(await phone.rest.run(hasMarker([ENDED, "1"]))).toBe(true);
    await phone.app.open(`${base}/`);
    // The page is drawn for the account, so what is shared from now on is for it.
    await keepsOnly(phone, { asking: 1, signedIn: account.id });
    await phone.rest.waitFor(NO_MARKER, "The page did not delete the marker");
    expect(await phone.app.run("location.pathname")).toBe("/");
  }, LONG);
});

/** Takes the worker's watch away, as in a browser that has none. */
async function unsubscribe({ rest }: Phone) {
  await rest.run(`navigator.serviceWorker.getRegistration("/share").then(async (found) => found.cookies.unsubscribe(await found.cookies.getSubscriptions()))`);
  expect(await rest.run(WATCHING)).toEqual([]);
}

// Here no page of the app runs at all, so only the browser waking the worker for the cookie can empty the phone.
describe("with no page of the app to ask for it", () => {
  // USE-404: the marker cookie lasts ten minutes, and the note until it is read.
  it("the sign-in page says it once, however late it is opened, and what an import wrote meanwhile goes then", async () => {
    const [account, another] = [await newAccount("empties"), await newAccount("empties-another")];
    const phone = await newPhone(account);
    await keepFor(phone, account);
    await put(phone, [recordEntry(another)]);
    await loadHomeAfterItEnded(phone, account);
    await keepsOnly(phone, { records: [another.id], asking: 1 });
    // Its time is over.
    await phone.rest.send("Network.deleteCookies", { name: ENDED, url: `${base}/` });
    expect(await phone.rest.run(NO_MARKER)).toBe(true);
    // A tab that was importing wrote this after the worker had cleared them.
    const now = Date.now();
    await put(phone, [], [recordOf(account.id, newBatch(randomUUID(), false, now, [entryFor({ name: `${WORDS}.png`, size: 10, lastModified: now }, randomUUID())]), now)]);

    phone.app = await phone.rest.besideIt();
    await phone.app.bringToFront();
    await phone.app.open(`${base}/sign-in`);
    await phone.app.waitFor(says(REMOVED), "The sign-in page did not say how many were removed");
    const [notice, removed] = (await phone.app.run(TOLD)) as string[];
    expect([notice.startsWith("You were signed out on this device."), removed]).toEqual([true, `${REMOVED} ${AGAIN}`]);
    // The share that waited for "Save or Discard" goes here, as it always has.
    await keepsOnly(phone, { records: [another.id] });
    expect(await noteOn(phone)).toBeNull();

    await phone.app.open(`${base}/sign-in`);
    await sleep(1_000);
    expect(await phone.app.run(TOLD)).toEqual(["", ""]);
  }, LONG);

  it("a page load that finds the session ended from elsewhere wakes the worker, which empties the phone", async () => {
    const account = await newAccount("empties");
    const phone = await newPhone(account);
    await keepFor(phone, account);
    await loadHomeAfterItEnded(phone, account);
    await keepsOnly(phone, { asking: 1 });
  }, LONG);

  it("the control: without the worker's watch, the same steps leave everything", async () => {
    const account = await newAccount("empties");
    const phone = await newPhone(account);
    const { kept } = await keepFor(phone, account);
    await unsubscribe(phone);
    await loadHomeAfterItEnded(phone, account);
    await stillKeeps(phone, kept);
  }, LONG);

  it("Sign out on the busy page, which has no script, does too", async () => {
    const account = await newAccount("empties");
    const phone = await newPhone(account);
    await keepFor(phone, account);
    await busyOn(phone, account);
    await phone.rest.stopWorkers();
    await closedStraightAfter(phone, [ENDED, "out"], () => press(phone.app, BUSY_SIGN_OUT));
    await keepsOnly(phone, { asking: 1 });
  }, LONG);
});

// As just after "Sign in again" pressed with no connection, or before the script of the first page after it has run.
describe("while the phone remembers no account", () => {
  /** What is kept for two accounts, and nothing that says whose session it is. */
  async function keepUnremembered(phone: Phone, account: Account, another: Account) {
    await keepFor(phone, another);
    await keepFor(phone, account);
    await forget(phone);
  }

  it.each(["in Settings", "on the busy page"])("Sign out %s empties everything kept but the shares' records, with the worker not running and Tuckaway closed straight after", async (where) => {
    const [account, another] = [await newAccount("empties"), await newAccount("empties-another")];
    const phone = await newPhone(account, "/settings");
    if (where === "on the busy page") await busyOn(phone, account);
    await keepUnremembered(phone, account, another);
    await phone.rest.stopWorkers();
    await closedStraightAfter(phone, [ENDED, "out"], () => press(phone.app, where === "in Settings" ? "Sign out" : BUSY_SIGN_OUT));
    await keepsOnly(phone, { records: [account.id, another.id].sort(), asking: 2 });
  }, LONG);

  it("the control: a session ended from elsewhere, which can also be heard of late, leaves it for the same person", async () => {
    const account = await newAccount("stays");
    const phone = await newPhone(account);
    const { kept } = await keepFor(phone, account);
    await forget(phone);
    await loadHomeAfterItEnded(phone, account);
    // The import records go whenever a session is over.
    await keepsOnly(phone, { ...kept, signedIn: null, imports: [] });
    await stillKeeps(phone, { ...kept, signedIn: null, imports: [] });
  }, LONG);
});

/** The phone remembers no account, as "Sign in again" leaves it. */
async function forget({ rest }: Phone) {
  expect(await rest.run(`caches.open(${JSON.stringify(SHARE_CACHE)}).then((cache) => cache.delete("/share/state/account"))`)).toBe(true);
}

/** A load of home that finds the session ended from elsewhere, with the worker not running and Tuckaway closed straight after. */
async function loadHomeAfterItEnded(phone: Phone, account: Account) {
  await endEverywhere(account);
  await phone.app.load(`${base}${RESTING}`, `document.readyState === "complete"`);
  await phone.rest.stopWorkers();
  await closedStraightAfter(phone, [ENDED, "1"], async () => void (await phone.app.run(`location.assign("/")`)));
}

/** The phone's session has run out and can't be renewed: every page is the busy page. */
async function busyOn(phone: Phone, account: TestUser) {
  await phone.app.load(`${base}${RESTING}`, `document.readyState === "complete"`);
  const jar = await signInOn(phone, account);
  await dropSession(phone);
  await phone.rest.setCookies(base, await expired(jar));
  app.gate.refuse();
  await phone.app.load(`${base}/`, `document.querySelector("h1")?.textContent === ${JSON.stringify(BUSY_HEADING)}`);
}

describe("another account on the same phone", () => {
  it.each(["running", "not running"])("its first page lets go of the first account's shares and items from home, with the worker %s, and shows nothing of them; its own sign-out leaves the first account's records", async (worker) => {
    const [alice, bob] = [await newAccount("empties-a"), await newAccount("empties-b")];
    const phone = await newPhone(alice);
    const { share } = await keepFor(phone, alice);
    // Alice's session runs out, with no sign-out seen here, and Bob signs in.
    await phone.app.load(`${base}${RESTING}`, `document.readyState === "complete"`);
    await signInOn(phone, bob);
    if (worker === "not running") await phone.rest.stopWorkers();
    await phone.app.open(`${base}/`);
    // The first account's import records go too, as they did before. The share that waited leaves a record, to tell its own account (USE-404).
    await keepsOnly(phone, { records: [alice.id, alice.id], asking: 1, signedIn: bob.id });

    for (const path of ["/", "/settings", `/share?id=${share}`]) {
      await phone.app.open(`${base}${path}`);
      const page = String(await phone.app.run("document.documentElement.outerHTML"));
      expect(page, path).toContain("<h1");
      for (const one of [WORDS, alice.id, alice.email]) expect(page.includes(one), `${path} shows something of the first account`).toBe(false);
    }

    await keepFor(phone, bob);
    await phone.app.open(`${base}/settings`);
    await press(phone.app, "Sign out");
    await phone.app.waitFor(`location.pathname === "/sign-in" && document.querySelector("h1")?.textContent === "Sign in"`, "The sign-in page did not load");
    await keepsOnly(phone, { records: [alice.id, alice.id] });
  }, LONG);

  it.each(["/import", "/export", "/guide"])("does so too when that first page is %s", async (path) => {
    const [alice, bob] = [await newAccount("empties-a"), await newAccount("empties-b")];
    const phone = await newPhone(alice);
    await keepFor(phone, alice);
    await phone.app.load(`${base}${RESTING}`, `document.readyState === "complete"`);
    await signInOn(phone, bob);
    await phone.app.open(`${base}${path}`);
    // Import records go on the pages where they went before, which these need not be.
    const kept: Omit<Kept, "imports"> = { shares: [], files: 0, records: [alice.id, alice.id], home: [], signedIn: bob.id, asking: 1 };
    await expect.poll(() => keptOn(phone), { timeout: 20_000, interval: 250 }).toMatchObject(kept);
    expect(await phone.app.run("location.pathname")).toBe(path);
  }, LONG);
});

describe("nothing kept is cleared when it is no sign-out:", () => {
  it("a session that only ran out, a visit to the sign-in page, and signing in again as the same person", async () => {
    const account = await newAccount("stays");
    const phone = await newPhone(account);
    const { kept } = await keepFor(phone, account);
    await phone.app.open(`${base}/`);
    await stillKeeps(phone, kept);

    await dropSession(phone);
    await comeBack(phone.app);
    await phone.app.waitFor(`location.pathname === "/sign-in" && document.querySelector("h1")?.textContent === "Sign in"`, "The page did not go to sign-in");
    // A share that waits for "Save or Discard" goes on the sign-in page, as it always has.
    const without = { ...kept, asking: 0 };
    await stillKeeps(phone, without);
    await phone.app.open(`${base}/sign-in`);
    await stillKeeps(phone, without);

    await signInThroughPages(phone.app, account);
    await stillKeeps(phone, without);
  }, LONG);

  it("no connection, and a busy answer", async () => {
    const account = await newAccount("stays");
    const phone = await newPhone(account);
    const { kept } = await keepFor(phone, account);
    // The page left open asks, and gets no answer it can use.
    await offline(phone.app, true);
    await comeBack(phone.app);
    await stillKeeps(phone, kept);
    await offline(phone.app, false);
    await busyOn(phone, account);
    await stillKeeps(phone, kept);
  }, LONG);

  it.each<[string, (tab: ChromeTab, on: boolean) => Promise<unknown>, string]>([
    ["with no connection", offline, `location.protocol === "chrome-error:"`],
    // Node refuses so long a header with an error of its own, before the app has the request.
    ["and answered with an error", (tab, on) => tab.send("Network.setExtraHTTPHeaders", { headers: on ? { "x-made-up": "a".repeat(40_000) } : {} }), `performance.getEntriesByType("navigation")[0]?.responseStatus === 431`],
  ])("Sign out pressed %s: the person is still signed in, and the same press goes through later", async (_what, fails, failed) => {
    const account = await newAccount("stays");
    const phone = await newPhone(account, "/settings");
    const { kept } = await keepFor(phone, account);
    /** Import records go at the press, as they did before, if the page gets to it before it leaves. */
    const still = async () => stillKeeps(phone, { ...kept, imports: (await keptOn(phone)).imports });
    await fails(phone.app, true);
    await press(phone.app, "Sign out");
    await phone.app.waitFor(failed, "The press did not fail");
    await still();
    expect(await phone.rest.run(NO_MARKER)).toBe(true);
    await fails(phone.app, false);
    expect((await phone.app.open(`${base}/settings`)).pathname).toBe("/settings");
    await still();
    await press(phone.app, "Sign out");
    await phone.app.waitFor(`location.pathname === "/sign-in" && document.querySelector("h1")?.textContent === "Sign in"`, "The sign-in page did not load");
    await keepsOnly(phone, {});
  }, LONG);

  it("Sign in again in Settings, which clears the import records as before", async () => {
    const account = await newAccount("stays");
    const phone = await newPhone(account);
    // Eleven minutes on, by the page's clock: turning the authenticator app on asks for a newer sign-in.
    await phone.app.send("Page.addScriptToEvaluateOnNewDocument", { source: `{ const now = Date.now; Date.now = () => now() + 11 * 60_000; }` });
    await phone.app.open(`${base}/settings`);
    const { kept } = await keepFor(phone, account);
    await press(phone.app, "Turn on authenticator app");
    await press(phone.app, "Sign in again");
    await phone.app.waitFor(`location.pathname === "/sign-in" && document.querySelector("h1")?.textContent === "Sign in"`, "Sign in again did not lead to sign-in");
    const waits: Kept = { ...kept, signedIn: null, asking: 0, imports: [] };
    await stillKeeps(phone, waits);
    await signInThroughPages(phone.app, account);
    await keepsOnly(phone, { ...waits, signedIn: account.id });
    await stillKeeps(phone, { ...waits, signedIn: account.id });
  }, LONG);

  it("Sign in again on the delete page, where the session was found gone", async () => {
    const account = await newAccount("stays");
    const phone = await newPhone(account, "/delete-account");
    const { kept } = await keepFor(phone, account);
    await dropSession(phone);
    await press(phone.app, "Email me a code");
    await press(phone.app, "Sign in again");
    await phone.app.waitFor(`location.pathname === "/sign-in" && document.querySelector("h1")?.textContent === "Sign in"`, "Sign in again did not lead to sign-in");
    await stillKeeps(phone, { ...kept, signedIn: null, asking: 0 });
  }, LONG);

  it("Use a different account, on the app-code step", async () => {
    const account = await newAccount("stays");
    const complete = await signIn(account, { secure: true });
    const { auth } = clientWithJar(complete.jar, complete.cookieOptions);
    const enrolled = await auth.mfa.enroll({ factorType: "totp" });
    if (enrolled.error) throw new Error(`enrol: status ${enrolled.error.status}`);
    const verified = await auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
    if (verified.error) throw new Error(`verify: status ${verified.error.status}`);
    const other = await newAccount("stays-first");
    const phone = await newPhone(other);
    await signInOn(phone, account);
    const { kept } = await keepFor(phone, account);
    await phone.app.open(`${base}/`);
    expect(await phone.app.run("location.pathname")).toBe("/sign-in/app-code");
    await press(phone.app, "Use a different account");
    await phone.app.waitFor(`location.pathname === "/sign-in" && document.querySelector("h1")?.textContent === "Sign in"`, "Use a different account did not lead to sign-in");
    await stillKeeps(phone, { ...kept, signedIn: null, asking: 0 });
  }, LONG);

  it("anything another website sends: a message to the app's window, a form to the sign-out address, a link to the sign-in page's words", async () => {
    const account = await newAccount("stays");
    const phone = await newPhone(account);
    const { kept } = await keepFor(phone, account);
    // Another host than the app's, so another site.
    const site = `http://localhost:${(otherSite.address() as AddressInfo).port}/`;
    const visit = () => phone.app.load(site, `document.title === "Another site"`);

    await visit();
    await phone.app.run(`void (window.app = window.open(${JSON.stringify(`${base}/settings`)}, "app"))`);
    const opened = await phone.app.opened();
    await opened.waitFor(`location.pathname === "/settings" && ${says("Sign out everywhere")}`, "The app did not open from the other site");
    await phone.app.run(`for (const message of ${JSON.stringify([{ type: "empty", account: account.id, why: "signed_out" }, { type: "empty", account: null, why: "signed_out" }, { type: "forget" }, "session-changed"])}) window.app.postMessage(message, "*");`);
    await stillKeeps(phone, kept);
    await opened.send("Page.close");

    await visit();
    await phone.app.run(`fetch(${JSON.stringify(`${base}/api/sign-out`)}, { method: "POST", mode: "no-cors", credentials: "include" }).catch(() => {})`);
    await phone.app.run(`(() => { const form = document.createElement("form"); form.method = "post"; form.action = ${JSON.stringify(`${base}/api/sign-out`)}; document.body.append(form); form.submit(); })()`);
    await phone.app.waitFor(`location.origin === ${JSON.stringify(base)}`, "The other site's form did not reach the app");
    await sleep(1_000);
    expect(await phone.rest.run(NO_MARKER)).toBe(true);
    const asks = Number(await phone.rest.run(KEPT).then((now) => (now as Kept).asking));
    await stillKeeps(phone, { ...kept, asking: asks });

    await dropSession(phone);
    for (const words of ["signed_out=everywhere", "google=again", "again=1"]) {
      await visit();
      await phone.app.run(`location.assign(${JSON.stringify(`${base}/sign-in?${words}`)})`);
      await phone.app.waitFor(`location.pathname === "/sign-in" && document.querySelector("h1")?.textContent === "Sign in"`, "The link did not open the sign-in page");
      await stillKeeps(phone, { ...kept, asking: 0 });
    }
  }, LONG);
});

/** Takes the tab's pages off the network, or puts them back. */
function offline(tab: ChromeTab, on: boolean) {
  return tab.send("Network.emulateNetworkConditions", { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
}

/** Signs in on the sign-in page `tab` shows, with the email code, and waits until the app has loaded. */
async function signInThroughPages(tab: ChromeTab, account: Account) {
  await minuteLater(account);
  await tab.waitFor(`Object.keys(document.getElementById("email") ?? {}).some((key) => key.startsWith("__reactProps"))`, "The sign-in page was not ready");
  await type(tab, "email", account.email);
  await press(tab, "Send code");
  await type(tab, "code", await codeOnceAsked(tab, account));
  await press(tab, "Sign in");
  await tab.waitFor(`!location.pathname.startsWith("/sign-in")`, "Signing in did not lead back to the app");
}

async function codeOnceAsked(tab: ChromeTab, account: Account): Promise<string> {
  await tab.waitFor(`document.getElementById("code") !== null`, "The sign-in page did not ask for the code");
  return newCodeFor(account);
}

describe("Continue with Google, pressed before the sign-in page has cleared this phone", () => {
  it("brings the sign-in page back once, with nothing started, and the next press goes through", async () => {
    const account = await newAccount("google");
    const phone = await newPhone(account);
    await dropSession(phone);
    const GOOGLE = `document.querySelector('a[href^="/sign-in/google"]')`;
    // With the page's script held off, the marker is still there at the press, and can't be removed by it.
    await phone.app.send("Emulation.setScriptExecutionDisabled", { value: true });
    await phone.app.send("Page.navigate", { url: `${base}/sign-in?next=%2Fsettings` });
    await phone.app.waitFor(`location.pathname === "/sign-in" && ${GOOGLE} !== null`, "The sign-in page had no Google button");
    expect(await phone.app.run(`${GOOGLE}.getAttribute("href")`)).toBe("/sign-in/google?next=%2Fsettings");
    await phone.rest.run(`void (document.cookie = ${JSON.stringify(`${ENDED}=out; Path=/; Secure; SameSite=Lax; Max-Age=600`)})`);
    await phone.app.run(`${GOOGLE}.click()`);
    await phone.app.waitFor(`location.search === "?next=%2Fsettings&google=again" && ${GOOGLE} !== null`, "The first press did not bring the sign-in page back");
    expect(await phone.app.run(`${GOOGLE}.getAttribute("href")`)).toBe("/sign-in/google?next=%2Fsettings&google=again");
    expect(await phone.rest.run(hasMarker([ENDED, "out"]))).toBe(true);
    // The local sign-in service, which has Google off, is where the next press leads.
    await phone.app.run(`${GOOGLE}.click()`);
    await phone.app.waitFor(`location.origin === ${JSON.stringify(new URL(local.url).origin)}`, "The next press did not go through");
  }, LONG);
});
